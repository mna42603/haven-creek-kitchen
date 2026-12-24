import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync,linkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {privateRoot,writePrivate,readPrivate,assertPrivateFile,PRIVATE_CAPTURE} from './access.js'
import './store-privacy.cases.js'
import './cleanup.test.js'

const windows=process.platform==='win32'
function unlockTree(dir){
  if(windows){
    const icacls=join(process.env.SystemRoot,'System32','icacls.exe')
    try{execFileSync(icacls,[dir,'/reset','/T','/C','/Q'],{stdio:'ignore'})}catch{}
    try{
      const user=execFileSync('whoami',{encoding:'utf8'}).trim()
      execFileSync(icacls,[dir,'/grant:r',user+':(OI)(CI)F','/T','/C','/Q'],{stdio:'ignore'})
    }catch{}
    return
  }
  try{chmodSync(dir,0o700)}catch{}
  try{
    for(const name of readdirSync(dir)){
      try{chmodSync(join(dir,name),0o700)}catch{}
    }
  }catch{}
}
function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'private-test-'))
  t.after(()=>{
    unlockTree(dir)
    rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:50})
  })
  return dir
}
function modeOf(path){
  return statSync(path).mode&0o777
}
function aclText(path){
  return execFileSync(join(process.env.SystemRoot,'System32','icacls.exe'),[path],{encoding:'utf8'})
}
function share(path){
  if(windows)execFileSync(join(process.env.SystemRoot,'System32','icacls.exe'),[path,'/grant','*S-1-1-0:(R)'],{stdio:'ignore'})
  else chmodSync(path,statSync(path).isDirectory()?0o750:0o640)
}
function snapshot(path){
  return windows?aclText(path):String(modeOf(path))
}
function refuses(path){
  const before=existsSync(path)?snapshot(path):null
  assert.throws(()=>privateRoot(path),err=>{
    assert.equal(err.message,PRIVATE_CAPTURE)
    assert.equal(String(err.message).includes(path),false)
    return true
  })
  if(before!==null)assert.equal(snapshot(path),before)
}

test('private root, inherited files, restart and isolated restore',t=>{
  const dir=sandbox(t),root=privateRoot(join(dir,'source'))
  const file=join(root,'example.part')
  writePrivate(file,'sample')
  assert.equal(readPrivate(file).toString(),'sample')
  assert.throws(()=>writePrivate(file,'second'),{message:PRIVATE_CAPTURE})
  assert.equal(readPrivate(file).toString(),'sample')
  assert.equal(privateRoot(root),root)
  if(!windows){
    assert.equal(modeOf(root),0o700)
    assert.equal(modeOf(file),0o600)
  }
  const restored=privateRoot(join(dir,'restored'))
  writePrivate(join(restored,'example'),readPrivate(file))
  assert.equal(privateRoot(restored),restored)
  assert.equal(readPrivate(join(restored,'example')).toString(),'sample')
})

test('accept a pre-existing private directory',t=>{
  const dir=sandbox(t)
  const existing=windows?privateRoot(join(dir,'kept')):join(dir,'kept')
  if(!windows){
    mkdirSync(existing,{mode:0o700})
    chmodSync(existing,0o700)
  }
  assert.equal(privateRoot(existing),existing)
  if(!windows)assert.equal(modeOf(existing),0o700)
})

for(const entry of ['','original','staged.part']){
  test('refuse shared '+(entry||'directory')+' without changing it',t=>{
    const root=privateRoot(join(sandbox(t),'private'))
    if(entry)writePrivate(join(root,entry),'sample')
    assert.equal(privateRoot(root),root)
    share(join(root,entry))
    refuses(root)
    refuses(root)
  })
}

test('refuse a pre-existing permissive directory without tightening it',t=>{
  const dir=sandbox(t),shared=join(dir,'shared')
  mkdirSync(shared,{mode:0o755})
  if(!windows)chmodSync(shared,0o755)
  else share(shared)
  refuses(shared)
  if(!windows)assert.equal(modeOf(shared),0o755)
})

test('refuse a linked root, redirected ancestor and hard-linked original',t=>{
  const base=sandbox(t),root=privateRoot(join(base,'root')),link=join(base,'alias')
  symlinkSync(root,link,windows?'junction':'dir')
  refuses(link)
  refuses(join(link,'child'))
  writeFileSync(join(base,'other'),'sample',{mode:0o600})
  linkSync(join(base,'other'),join(root,'link'))
  refuses(root)
})

test('refuse a symlink or junction original inside a private root',t=>{
  const base=sandbox(t),root=privateRoot(join(base,'root'))
  const outside=join(base,'outside')
  writeFileSync(outside,'secret',{mode:0o600})
  symlinkSync(outside,join(root,'original'),windows?'file':'file')
  refuses(root)
  assert.equal(readFileSync(outside,'utf8'),'secret')
})

test('refuse inaccessible roots and files without disclosing the path',t=>{
  const root=privateRoot(join(sandbox(t),'private'))
  const file=join(root,'original')
  writePrivate(file,'sample')
  if(windows){
    const icacls=join(process.env.SystemRoot,'System32','icacls.exe')
    const user=execFileSync('whoami',{encoding:'utf8'}).trim()
    execFileSync(icacls,[file,'/deny',user+':(R)'],{stdio:'ignore'})
    t.after(()=>{try{execFileSync(icacls,[file,'/remove:d',user],{stdio:'ignore'})}catch{}})
    assert.throws(()=>assertPrivateFile(file),{message:PRIVATE_CAPTURE})
    execFileSync(icacls,[file,'/remove:d',user],{stdio:'ignore'})
    execFileSync(icacls,[root,'/deny',user+':(OI)(CI)(RX)'],{stdio:'ignore'})
    t.after(()=>{try{execFileSync(icacls,[root,'/remove:d',user],{stdio:'ignore'})}catch{}})
    assert.throws(()=>privateRoot(root),err=>{
      assert.equal(err.message,PRIVATE_CAPTURE)
      assert.equal(err.message.includes(root),false)
      return true
    })
    execFileSync(icacls,[root,'/remove:d',user],{stdio:'ignore'})
    return
  }
  chmodSync(file,0)
  assert.throws(()=>assertPrivateFile(file),{message:PRIVATE_CAPTURE})
  chmodSync(file,0o600)
  chmodSync(root,0)
  assert.throws(()=>privateRoot(root),err=>{
    assert.equal(err.message,PRIVATE_CAPTURE)
    assert.equal(err.message.includes(root),false)
    return true
  })
  chmodSync(root,0o700)
})

test('writePrivate refuses a shared root before storing bytes',t=>{
  const root=privateRoot(join(sandbox(t),'private'))
  share(root)
  const target=join(root,'fresh.part')
  assert.throws(()=>writePrivate(target,'secret-bytes'),{message:PRIVATE_CAPTURE})
  if(existsSync(target))assert.equal(readFileSync(target).length,0)
  if(!windows)assert.equal(modeOf(root),0o750)
})

test('errors never include the private path',t=>{
  const root=privateRoot(join(sandbox(t),'private'))
  share(root)
  try{privateRoot(root)}
  catch(err){
    assert.equal(err.message,PRIVATE_CAPTURE)
    assert.equal(err.stack.includes(root),false)
  }
})
