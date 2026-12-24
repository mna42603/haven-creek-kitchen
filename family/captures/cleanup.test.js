import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {
  chmodSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,
  readdirSync,realpathSync,rmSync,symlinkSync,unlinkSync,writeFileSync
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {captureStore} from './store.js'
import {captureCleanup,refuseUnsafeCaptureFile} from './cleanup.js'
import {privateRoot,writePrivate} from './access.js'

const windows=process.platform==='win32'
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')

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
}

function discard(dir){
  const originals=join(dir,'originals')
  if(existsSync(originals)){
    for(const name of readdirSync(originals)){
      const path=join(originals,name)
      try{
        const stat=lstatSync(path)
        if(stat.isSymbolicLink()||(!stat.isFile()&&!stat.isDirectory())) unlinkSync(path)
      }catch{}
    }
  }
  unlockTree(dir)
  rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100})
}

function sandbox(){
  return realpathSync(mkdtempSync(join(tmpdir(),'cleanup-')))
}

function receiptStore(t){
  const dir=sandbox()
  const root=privateRoot(join(dir,'originals'))
  const db=new DatabaseSync(join(dir,'family.db'))
  t.after(()=>{
    try{db.close()}catch{}
    discard(dir)
  })
  db.exec(`CREATE TABLE originals(
    id TEXT PRIMARY KEY, capture TEXT, client TEXT, name TEXT, type TEXT,
    size INTEGER, sha256 TEXT, ready INTEGER)`)
  const cleanup=captureCleanup(db,root)
  return {db,root,cleanup,dir}
}

function ownedFile(root,bytes='sample-bytes'){
  const id=randomUUID()
  writePrivate(join(root,id),bytes)
  return {id,sha256:digest(bytes),path:join(root,id),bytes}
}

function pendingReceipt(db,file,capture=randomUUID()){
  db.prepare('INSERT INTO capture_cleanup(id,capture,sha256) VALUES(?,?,?)').run(file.id,capture,file.sha256)
  return capture
}

function memberStore(t){
  const dir=sandbox()
  const root=join(dir,'originals')
  const db=new DatabaseSync(join(dir,'family.db'))
  t.after(()=>{
    try{db.close()}catch{}
    discard(dir)
  })
  db.exec(`CREATE TABLE members(
    id TEXT PRIMARY KEY, email TEXT, name TEXT, home TEXT, label TEXT, owner INTEGER, active INTEGER DEFAULT 1)`)
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,active) VALUES(?,?,?,?,?,?,1)')
    .run('cook','cook@example.invalid','COOK','home','House',1)
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,active) VALUES(?,?,?,?,?,?,1)')
    .run('guest','guest@example.invalid','GUEST','home','House',0)
  const store=captureStore(db,root)
  return {db,root:realpathSync(root),store,dir}
}

function call(store,user,home,method,path,body={},actor={}){
  let result
  try{
    store.request(user,home,method,path,body,{'content-type':'text/plain','x-source-name':'scan.txt'},(status,payload)=>{
      result={status,payload}
    },actor)
  }catch(err){
    if(!err.status)throw err
    result={status:err.status}
  }
  return result
}

test('mocked junction and symlink stats are refused before unlink',()=>{
  const junction={isSymbolicLink:()=>true,isDirectory:()=>true,isFile:()=>false,nlink:1,size:0}
  const symlink={isSymbolicLink:()=>true,isDirectory:()=>false,isFile:()=>false,nlink:1,size:12}
  const hardlink={isSymbolicLink:()=>false,isDirectory:()=>false,isFile:()=>true,nlink:2,size:12}
  const regular={isSymbolicLink:()=>false,isDirectory:()=>false,isFile:()=>true,nlink:1,size:12}
  assert.equal(refuseUnsafeCaptureFile(junction),true)
  assert.equal(refuseUnsafeCaptureFile(symlink),true)
  assert.equal(refuseUnsafeCaptureFile(hardlink),true)
  assert.equal(refuseUnsafeCaptureFile(regular),false)
})

test('cleanup refuses a symlink in place of a store file and leaves the target untouched',t=>{
  const {db,root,cleanup}=receiptStore(t)
  const file=ownedFile(root)
  const target=join(root,'..','outside-target')
  writeFileSync(target,file.bytes,{mode:0o600})
  pendingReceipt(db,file)
  rmSync(file.path)
  symlinkSync(target,file.path)
  assert.equal(cleanup.sweep()>0,true)
  assert.equal(readFileSync(target,'utf8'),file.bytes)
  assert.equal(lstatSync(file.path).isSymbolicLink(),true)
  assert.equal(db.prepare('SELECT 1 FROM capture_cleanup WHERE id=?').get(file.id)!=null,true)
})

test('cleanup refuses a hardlink and leaves the other name untouched',t=>{
  const {db,root,cleanup}=receiptStore(t)
  const file=ownedFile(root)
  const other=join(root,'..','other-name')
  linkSync(file.path,other)
  pendingReceipt(db,file)
  assert.equal(lstatSync(file.path).nlink>1,true)
  assert.equal(cleanup.sweep()>0,true)
  assert.equal(readFileSync(file.path,'utf8'),file.bytes)
  assert.equal(readFileSync(other,'utf8'),file.bytes)
  assert.equal(db.prepare('SELECT 1 FROM capture_cleanup WHERE id=?').get(file.id)!=null,true)
})

test('cleanup refuses a Windows junction or directory link in place of a store file',t=>{
  const {db,root,cleanup}=receiptStore(t)
  const file=ownedFile(root)
  const target=join(root,'..','junction-target')
  mkdirSync(target,{mode:0o700})
  writeFileSync(join(target,'keep.txt'),file.bytes,{mode:0o600})
  pendingReceipt(db,file)
  rmSync(file.path)
  symlinkSync(target,file.path,windows?'junction':'dir')
  const placed=lstatSync(file.path)
  assert.equal(placed.isSymbolicLink()||placed.isDirectory(),true)
  const warnings=[]
  const original=console.warn
  console.warn=message=>warnings.push(String(message))
  try{
    assert.equal(cleanup.sweep()>0,true)
  }finally{console.warn=original}
  // Guard refusal throws Error() with no code. Without the guard, hashing a
  // junction/directory link fails later with EISDIR and this assertion fails.
  assert.match(warnings.join('\n'),/UNKNOWN/)
  assert.equal(warnings.join('\n').includes('EISDIR'),false)
  assert.equal(readFileSync(join(target,'keep.txt'),'utf8'),file.bytes)
  assert.equal(existsSync(file.path),true)
  assert.equal(db.prepare('SELECT 1 FROM capture_cleanup WHERE id=?').get(file.id)!=null,true)
})

test('recovery sweep removes only receipt-matched regular files',t=>{
  const {db,root,cleanup}=receiptStore(t)
  const owned=ownedFile(root,'same-bytes')
  const sibling=ownedFile(root,'same-bytes')
  const unknown=join(root,randomUUID())
  writePrivate(unknown,'same-bytes')
  pendingReceipt(db,owned)
  assert.equal(cleanup.sweep(),0)
  assert.equal(existsSync(owned.path),false)
  assert.equal(readFileSync(sibling.path,'utf8'),'same-bytes')
  assert.equal(readFileSync(unknown,'utf8'),'same-bytes')
})

test('cleanup failure logs the error code without paths or ids',t=>{
  const {db,root,cleanup}=receiptStore(t)
  const file=ownedFile(root)
  pendingReceipt(db,file)
  const warnings=[]
  const original=console.warn
  console.warn=message=>warnings.push(String(message))
  t.after(()=>{console.warn=original})
  if(!windows && process.getuid?.()!==0) chmodSync(file.path,0)
  else writeFileSync(file.path,'substituted')
  try{
    assert.equal(cleanup.sweep()>0,true)
  }finally{
    try{chmodSync(file.path,0o600)}catch{}
    console.warn=original
  }
  assert.equal(warnings.length>0,true)
  const text=warnings.join('\n')
  assert.match(text,/count=\d+/)
  assert.match(text,windows||process.getuid?.()===0?/UNKNOWN/:/EACCES|EPERM/)
  assert.equal(text.includes(file.id),false)
  assert.equal(text.includes(root),false)
  assert.equal(text.includes(file.path),false)
})

test('owner deletion removes capture jobs and refuses a deactivated member',t=>{
  const {db,root,store}=memberStore(t)
  const created=call(store,'cook','home','POST','/api/captures',{clientId:'cleanup-job'})
  assert.equal(created.status,200)
  const id=created.payload.id
  const uploaded=call(store,'cook','home','PUT','/api/captures/'+id+'/sources/front',Buffer.from('scan-bytes'))
  assert.equal(uploaded.status,200)
  db.prepare(`INSERT INTO capture_jobs(id,capture,version,pipeline,pages,state,attempt,available,lease,expires,receipt,result)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(),id,1,'v1','[]','queued',0,0,null,null,null,null)
  assert.equal(db.prepare('SELECT count(*) n FROM capture_jobs WHERE capture=?').get(id).n,1)
  db.prepare('UPDATE members SET active=0 WHERE id=?').run('cook')
  const denied=call(store,'cook','home','DELETE','/api/captures/'+id,{})
  assert.equal(denied.status,403)
  assert.equal(db.prepare('SELECT 1 FROM captures WHERE id=?').get(id)!=null,true)
  db.prepare('UPDATE members SET active=1 WHERE id=?').run('cook')
  const stale=call(store,'cook','home','DELETE','/api/captures/'+id,{version:99})
  assert.equal(stale.status,409)
  const removed=call(store,'cook','home','DELETE','/api/captures/'+id,{version:1})
  assert.equal(removed.status,200)
  assert.equal(removed.payload.deleted,true)
  assert.equal(db.prepare('SELECT count(*) n FROM capture_jobs WHERE capture=?').get(id).n,0)
  assert.equal(db.prepare('SELECT 1 FROM captures WHERE id=?').get(id),undefined)
  assert.equal(existsSync(join(root,uploaded.payload.id)),false)
})
