// #102: owner-only pilot data folders on Windows, with a stand-in for the PowerShell helper.
// The real ACL calls run only on Windows (Bill's desktop steps). Synthetic paths only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,statSync} from 'node:fs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {ensurePilotFolder,folderWarnings} from './pilot-folder.mjs'

const clean={created:false,protected:true,ownerOk:true,link:false,everyone:0,capability:0,builtin:0,account:0,other:0}
const src=name=>readFileSync(fileURLToPath(new URL(name,import.meta.url)),'utf8')

async function home(t){
  const d=await mkdtemp(join(tmpdir(),'kitchen-acl102-'))
  t.after(()=>rm(d,{recursive:true,force:true}))
  return {d,folder:join(d,'FarmKitchen','DesktopPilot-v3')}
}
function fake(report,{create=true}={}){
  const calls=[]
  const fn=env=>{
    calls.push(env)
    if(report instanceof Error)throw report
    if(create)mkdirSync(env.KITCHEN_PILOT_FOLDER,{recursive:true})
    return typeof report==='string'?report:JSON.stringify(report)
  }
  return {fn,calls}
}

test('#102 A1: on Windows a missing pilot folder is created by the owner-only helper, not by mkdir',async t=>{
  const {folder}=await home(t)
  const ps=fake({...clean,created:true})
  const warns=[]
  const r=ensurePilotFolder(folder,{platform:'win32',powershell:ps.fn,warn:w=>warns.push(w)})
  assert.deepEqual(ps.calls,[{KITCHEN_PILOT_FOLDER:folder}])
  assert.equal(r.created,true)
  assert.deepEqual(warns,[])
  assert.ok(existsSync(folder))
})

test('#102 A1: the helper breaks inheritance and grants only the owner, SYSTEM and Administrators',()=>{
  const ps=src('./pilot-folder.ps1')
  const create=ps.slice(ps.indexOf('if (-not $dir.Exists) {'),ps.indexOf('$dir.Refresh()'))
  assert.match(create,/SetAccessRuleProtection\(\$true, \$false\)/)
  assert.match(create,/SetOwner\(\$me\)/)
  assert.match(create,/foreach \(\$sid in @\(\$me, \$system, \$admins\)\)/)
  assert.match(create,/CreateDirectory\(\$dir\.FullName, \$acl\)/)
  assert.match(ps,/SecurityIdentifier\]::new\('S-1-5-18'\)/)
  assert.match(ps,/SecurityIdentifier\]::new\('S-1-5-32-544'\)/)
  assert.equal((ps.match(/AddAccessRule/g)||[]).length,1)
  // The path is passed as data in the environment, never put into the script text.
  assert.match(ps,/\$env:KITCHEN_PILOT_FOLDER/)
  assert.match(src('./pilot-folder.mjs'),/\['-NoProfile','-NonInteractive','-Command',script\]/)
})

test('#102 A2: an existing folder is never rewritten by the helper',()=>{
  const ps=src('./pilot-folder.ps1')
  const after=ps.slice(ps.indexOf('$dir.Refresh()'))
  for(const write of [/SetAccessControl/,/Set-Acl/i,/icacls/i,/AddAccessRule/,/SetAccessRuleProtection/,/SetOwner/,/CreateDirectory/,/Remove/])
    assert.doesNotMatch(after,write)
  assert.doesNotMatch(ps,/SetAccessControl|Set-Acl|icacls/i)
  // Only flags and counts are printed, never identities or paths.
  const out=ps.slice(ps.indexOf('[pscustomobject]'))
  assert.doesNotMatch(out,/IdentityReference|\$v\b|FullName|\$env:/)
  // ownerOk is only a comparison: the owner value itself is never printed.
  assert.match(out,/ownerOk = \(\$owner -eq \$me\.Value -or \$owner -eq \$admins\.Value\)/)
  assert.doesNotMatch(out,/= \$owner\b|= \$me\b/)
})

test('#102 A2: extra entries on an existing folder give one warning with kinds and counts only',async t=>{
  const {d,folder}=await home(t)
  mkdirSync(folder,{recursive:true})
  const ps=fake({...clean,protected:false,capability:2,account:1,everyone:1},{create:false})
  const warns=[]
  ensurePilotFolder(folder,{platform:'win32',powershell:ps.fn,warn:w=>warns.push(w)})
  assert.equal(warns.length,1)
  assert.equal(warns[0],'Warning: DesktopPilot-v3 gives access beyond you, SYSTEM and Administrators (1 Everyone or Authenticated Users entry, 2 app or sandbox capability entries, 1 other account or group entry). The app does not change existing folders; fixing one is a manual step for the owner.')
  for(const w of warns){
    assert.ok(!w.includes(d),'path printed')
    assert.doesNotMatch(w,/S-1-|\\|\//)
  }
  // Inheritance alone (from a parent that grants only you, SYSTEM and Administrators) is not warned about.
  const quiet=[]
  ensurePilotFolder(folder,{platform:'win32',powershell:fake({...clean,protected:false},{create:false}).fn,warn:w=>quiet.push(w)})
  assert.deepEqual(quiet,[])
})

test('#102 A2: link and foreign-owner warnings; odd report values are ignored, not printed',async t=>{
  assert.deepEqual(folderWarnings('DesktopPilot-v3-preview',{...clean,link:true,ownerOk:false}),[
    'Warning: DesktopPilot-v3-preview is a link or junction. The app does not change existing folders; fixing one is a manual step for the owner.',
    'Warning: DesktopPilot-v3-preview is owned by another account. The app does not change existing folders; fixing one is a manual step for the owner.',
  ])
  assert.deepEqual(folderWarnings('DesktopPilot-v3',{...clean,account:'S-1-5-21-1-2-3-1001',other:-1,builtin:1.5,everyone:true}),[])
  assert.deepEqual(folderWarnings('DesktopPilot-v3',null),[])
})

test('#102 A1: if the helper fails, a missing folder is not created another way; an existing one only warns',async t=>{
  const {d,folder}=await home(t)
  const boom=new Error('powershell failed at '+join(d,'secret'))
  assert.throws(()=>ensurePilotFolder(folder,{platform:'win32',powershell:fake(boom).fn,warn:()=>{}}),
    {message:'Could not create DesktopPilot-v3 with owner-only permissions. Nothing was started.'})
  assert.equal(existsSync(folder),false)
  mkdirSync(folder,{recursive:true})
  const warns=[]
  ensurePilotFolder(folder,{platform:'win32',powershell:fake(boom).fn,warn:w=>warns.push(w)})
  assert.deepEqual(warns,['Warning: could not check the permissions on DesktopPilot-v3.'])
  const garbage=[]
  ensurePilotFolder(folder,{platform:'win32',powershell:fake('not json',{create:false}).fn,warn:w=>garbage.push(w)})
  assert.deepEqual(garbage,['Warning: could not check the permissions on DesktopPilot-v3.'])
})

test('#102: check off skips the helper for an existing folder and stays quiet for a new one',async t=>{
  const {folder}=await home(t)
  const ps=fake({...clean,created:true,capability:3})
  const warns=[]
  ensurePilotFolder(folder,{platform:'win32',powershell:ps.fn,warn:w=>warns.push(w),check:false})
  assert.equal(ps.calls.length,1)
  ensurePilotFolder(folder,{platform:'win32',powershell:ps.fn,warn:w=>warns.push(w),check:false})
  assert.equal(ps.calls.length,1)
  assert.deepEqual(warns,[])
})

test('#102: other platforms keep mkdir with mode 0700 and never run the helper',async t=>{
  const {folder}=await home(t)
  const ps=fake(clean)
  assert.equal(ensurePilotFolder(folder,{platform:'linux',powershell:ps.fn}),null)
  assert.equal(ps.calls.length,0)
  if(process.platform!=='win32')assert.equal(statSync(folder).mode&0o777,0o700)
})

test('#102: the pilot and the live launcher create their data folders through ensurePilotFolder',()=>{
  const desktop=src('./desktop.mjs'),live=src('./live.mjs')
  assert.match(desktop,/^ensurePilotFolder\(directory\)$/m)
  assert.doesNotMatch(desktop,/mkdirSync\(directory/)
  assert.match(live,/^if\(!preview\)ensurePilotFolder\(profile,\{check:false\}\)$/m)
  assert.match(live,/^  ensurePilotFolder\(profile,\{check:false\}\)\n  if\(seedPreviewOrigin/m)
  assert.doesNotMatch(live,/mkdirSync\(profile/)
})

test('#102 A3: DESKTOP.md says what the app enforces and that inherited permissions are not trusted',()=>{
  const doc=src('../DESKTOP.md')
  assert.doesNotMatch(doc,/private through the permissions they inherit/)
  assert.match(doc,/does not trust permissions inherited from/)
  assert.match(doc,/never changes an existing folder/)
})
