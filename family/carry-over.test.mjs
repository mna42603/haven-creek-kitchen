// #111: the DesktopPilot-v2 carry-over's race checks and error paths, through carry-over.mjs with
// an injected file system. Synthetic values only. Imported by desktop.test.mjs so CI runs it.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {carryOver,legacyMessage,originFromFile,readLegacyOrigin} from './carry-over.mjs'

const phone='https://pilot.example.invalid:8449'
const posix=process.platform==='win32'?'needs POSIX file types':false

async function dir(t){
  const d=await mkdtemp(join(tmpdir(),'kitchen-carry111-'))
  t.after(()=>rm(d,{recursive:true,force:true}))
  return {d,old:join(d,'v2-origin.txt'),next:join(d,'v3-origin.txt')}
}
// A file system that runs swap() right after the first lstat of the v2 file: the race window.
function racing(file,swap,overrides={}){
  let done=false
  return {...fs,...overrides,lstatSync(p,o){
    const r=fs.lstatSync(p,o)
    if(p===file&&!done){done=true;swap()}
    return r
  }}
}

test('#111 F4: a named pipe swapped in after the lstat is refused at once, not waited on',{skip:posix,timeout:20000},async t=>{
  const {d,old}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  // Run in a child so a blocking open fails this test by timeout instead of hanging the suite.
  const script=[
    "import * as fs from 'node:fs'",
    "import {spawnSync} from 'node:child_process'",
    "import {readLegacyOrigin} from "+JSON.stringify(new URL('./carry-over.mjs',import.meta.url).href),
    "const file=process.argv[1];let done=false",
    "const f={...fs,lstatSync(p,o){const r=fs.lstatSync(p,o);if(!done){done=true;fs.rmSync(p);if(spawnSync('mkfifo',[p]).status!==0)process.exit(9)}return r}}",
    "try{readLegacyOrigin(file,f);console.log('READ')}catch(e){console.log('REFUSED '+e.message)}",
  ].join('\n')
  const r=spawnSync(process.execPath,['--input-type=module','-e',script,old],{encoding:'utf8',timeout:5000})
  if(r.status===9){t.skip('mkfifo is not available');return}
  assert.equal(r.signal,null,'the open blocked on the named pipe')
  assert.equal(r.stdout.trim(),'REFUSED '+legacyMessage)
  assert.ok(fs.lstatSync(old).isFIFO())
  void d
})

test('#111 F2: a link swapped in after the lstat is refused (O_NOFOLLOW or the identity check)',{skip:posix},async t=>{
  const {d,old,next}=await dir(t)
  const elsewhere=join(d,'elsewhere.txt')
  fs.writeFileSync(elsewhere,phone+'\n')
  fs.writeFileSync(old,phone+'\n')
  const f=racing(old,()=>{fs.rmSync(old);fs.symlinkSync(elsewhere,old)})
  assert.throws(()=>carryOver({originFile:next,legacyFile:old,fs:f,log:()=>{}}),{message:legacyMessage})
  assert.equal(fs.existsSync(next),false)
})

test('#111 F2: O_NOFOLLOW alone refuses a link to the very file lstat saw',{skip:posix},async t=>{
  const {d,old,next}=await dir(t)
  const target=join(d,'target.txt')
  fs.writeFileSync(target,phone+'\n')
  fs.symlinkSync(target,old)
  // lstat reports the target's own stats, so the identity check matches; only the no-follow open refuses.
  const f={...fs,lstatSync(p,o){return p===old?fs.lstatSync(target,o):fs.lstatSync(p,o)}}
  assert.throws(()=>carryOver({originFile:next,legacyFile:old,fs:f,log:()=>{}}),{message:legacyMessage})
  assert.equal(fs.existsSync(next),false)
})

test('#111 F1/F2: a regular file swapped in after the lstat is refused by the identity check on every platform',async t=>{
  const {old,next}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  const real=fs.lstatSync(old)
  // Stub the stats: lstat saw a file with another inode, as after a swap.
  const swapped={...fs,lstatSync(p,o){
    if(p!==old)return fs.lstatSync(p,o)
    return Object.assign(Object.create(Object.getPrototypeOf(real)),real,{ino:real.ino+1})
  }}
  assert.throws(()=>carryOver({originFile:next,legacyFile:old,fs:swapped,log:()=>{}}),{message:legacyMessage})
  assert.equal(fs.existsSync(next),false)
  // Same device, inode and size but a different change time (inode reuse) is refused too.
  const reused={...fs,lstatSync(p,o){
    if(p!==old)return fs.lstatSync(p,o)
    return Object.assign(Object.create(Object.getPrototypeOf(real)),real,{ctimeMs:real.ctimeMs-1000})
  }}
  assert.throws(()=>readLegacyOrigin(old,reused),{message:legacyMessage})
  // The unchanged file still carries over.
  carryOver({originFile:next,legacyFile:old,log:()=>{}})
  assert.equal(fs.readFileSync(next,'utf8'),phone+'\n')
})

test('#91: a 1025-byte v2 file is refused and nothing is written to v3',async t=>{
  const {old,next}=await dir(t)
  fs.writeFileSync(old,phone+' '.repeat(1025-phone.length))
  assert.equal(fs.statSync(old).size,1025)
  assert.throws(()=>carryOver({originFile:next,legacyFile:old,log:()=>{}}),{message:legacyMessage})
  assert.equal(fs.existsSync(next),false)
  // 1024 bytes that still parse as a phone origin after trim is accepted.
  fs.writeFileSync(old,phone+' '.repeat(1024-phone.length))
  assert.equal(fs.statSync(old).size,1024)
  carryOver({originFile:next,legacyFile:old,log:()=>{}})
  assert.equal(fs.readFileSync(next,'utf8'),phone+' '.repeat(1024-phone.length))
})

test('#91: carry-over creates v3 once; a later call keeps the first value',async t=>{
  const {old,next}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  carryOver({originFile:next,legacyFile:old,log:()=>{}})
  fs.writeFileSync(old,'https://other.example.invalid:8449\n')
  const logs=[]
  carryOver({originFile:next,legacyFile:old,log:s=>logs.push(s)})
  assert.equal(fs.readFileSync(next,'utf8'),phone+'\n')
  assert.deepEqual(logs,[])
})

test('#111 F2: the v3 file is created exclusively; if another start wins the race, its file is kept',async t=>{
  const {old,next}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  const logs=[]
  // lstat of the v3 path says "missing", then another start writes it before our create.
  const f={...fs,lstatSync(p,o){
    if(p===next){const r=fs.lstatSync(p,o);fs.writeFileSync(next,'https://first.example.invalid:8449\n');return r}
    return fs.lstatSync(p,o)
  }}
  carryOver({originFile:next,legacyFile:old,fs:f,log:s=>logs.push(s)})
  assert.equal(fs.readFileSync(next,'utf8'),'https://first.example.invalid:8449\n')
  assert.deepEqual(logs,[])
  // And through originFromFile: no error, the winner's value is used.
  fs.rmSync(next)
  assert.equal(originFromFile({originFile:next,legacyFile:old,fs:f,log:()=>{}}),'https://first.example.invalid:8449')
})

test('#111 F2: the v3 file is created owner-only (mode 0600), checked on the file, not the source',{skip:posix},async t=>{
  const {old,next}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  const mask=process.umask(0o022)
  try{carryOver({originFile:next,legacyFile:old,log:()=>{}})}
  finally{process.umask(mask)}
  assert.equal(fs.statSync(next).mode&0o777,0o600)
})

test('#111 F2: unexpected raw errors become one plain line with no path',async t=>{
  const {d,old,next}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  const raw=(code)=>{const e=new Error(code+': permission denied, open '+join(d,'private'));e.code=code;e.path=d;return e}
  const cases=[
    {name:'lstat of v2',fs:{...fs,lstatSync(p,o){if(p===old)throw raw('EACCES');return fs.lstatSync(p,o)}},message:/could not be checked/},
    {name:'open of v2',fs:{...fs,openSync(){throw raw('EACCES')}},message:/could not be read/},
    {name:'fstat of v2',fs:{...fs,fstatSync(){throw raw('EIO')}},message:/could not be carried over/},
    {name:'read of v2',fs:{...fs,readSync(){throw raw('EIO')}},message:/could not be carried over/},
    {name:'create of v3',fs:{...fs,writeFileSync(){throw raw('EACCES')}},message:/could not be copied/},
    {name:'lstat of v3',fs:{...fs,lstatSync(p,o){if(p===next)throw raw('EPERM');return fs.lstatSync(p,o)}},message:/could not be carried over/},
  ]
  for(const c of cases){
    let err
    try{originFromFile({originFile:next,legacyFile:old,fs:c.fs,log:()=>{}})}catch(e){err=e}
    assert.ok(err,c.name+': no error')
    assert.match(err.message,c.message,c.name)
    assert.equal(err.code,undefined,c.name+': raw error code leaked')
    assert.ok(!err.message.includes(d),c.name+': path printed')
    assert.equal(err.message.includes('\n'),false,c.name)
    assert.match(err.message,/Put the phone origin in public-origin\.txt in the local profile folder first\.$/,c.name)
    assert.equal(fs.existsSync(next),false,c.name+': v3 written')
  }
})

test('#111 F3: a hard-linked v2 file is accepted as documented (read only, capped and validated)',{skip:posix},async t=>{
  const {d,old,next}=await dir(t)
  const other=join(d,'other-name.txt')
  fs.writeFileSync(other,phone+'\n')
  fs.linkSync(other,old)
  assert.equal(fs.lstatSync(old).nlink,2)
  carryOver({originFile:next,legacyFile:old,log:()=>{}})
  assert.equal(fs.readFileSync(next,'utf8'),phone+'\n')
  assert.equal(fs.readFileSync(other,'utf8'),phone+'\n','v2 left unchanged')
  const src=fs.readFileSync(fileURLToPath(new URL('./carry-over.mjs',import.meta.url)),'utf8')
  assert.match(src,/What is accepted on purpose \(#111 F3\)/)
})

test('#111: a review build never carries over',async t=>{
  const {old,next}=await dir(t)
  fs.writeFileSync(old,phone+'\n')
  assert.throws(()=>originFromFile({originFile:next,legacyFile:old,review:true,log:()=>{}}),/Put the phone origin/)
  assert.equal(fs.existsSync(next),false)
})
