import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {chmodSync,cpSync,mkdirSync,mkdtempSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {once} from 'node:events'
import {captureStore} from './store.js'
import {privateRoot,writePrivate,readPrivate,PRIVATE_CAPTURE} from './access.js'
import {kitchen} from '../server.js'

const windows=process.platform==='win32'
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')

function unlockTree(dir){
  if(!windows){
    try{chmodSync(dir,0o700)}catch{}
    return
  }
  const icacls=join(process.env.SystemRoot,'System32','icacls.exe')
  try{execFileSync(icacls,[dir,'/reset','/T','/C','/Q'],{stdio:'ignore'})}catch{}
  try{
    const user=execFileSync('whoami',{encoding:'utf8'}).trim()
    execFileSync(icacls,[dir,'/grant:r',user+':(OI)(CI)F','/T','/C','/Q'],{stdio:'ignore'})
  }catch{}
}
function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'capture-priv-'))
  t.after(()=>{
    unlockTree(dir)
    rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:50})
  })
  return dir
}

function modeOf(path){
  return statSync(path).mode&0o777
}

function share(path){
  if(windows)execFileSync(join(process.env.SystemRoot,'System32','icacls.exe'),[path,'/grant','*S-1-1-0:(R)'],{stdio:'ignore'})
  else chmodSync(path,statSync(path).isDirectory()?0o750:0o640)
}

async function fixture(t,database,captureDirectory){
  const inbox=new Map()
  const users=[{id:'one',name:'one',email:'one@example.invalid',admin:true}]
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,captureDirectory,groups:[{id:'home',name:'House',members:['one']}],
    database,send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{if(app.listening)app.close()})
  const {request}=await import('node:http')
  function call(path,body,cookie='',method=body?'POST':'GET',headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(host).host,Cookie:cookie,Origin:host,'Content-Type':'application/json',...headers}},res=>{
        const chunks=[]
        res.on('data',chunk=>chunks.push(chunk))
        res.on('end',()=>resolve({status:res.statusCode,data:Buffer.concat(chunks),cookie:res.headers['set-cookie']?.[0]}))
      })
      req.on('error',reject)
      req.end(Buffer.isBuffer(body)?body:body===undefined?'':JSON.stringify(body??{}))
    })
  }
  async function login(){
    await call('/pin',{email:'one@example.invalid'})
    const response=await call('/verify',{email:'one@example.invalid',code:inbox.get('one@example.invalid')})
    const cookie=response.cookie.split(';')[0]
    const boot=JSON.parse((await call('/',undefined,cookie,'GET')).data.toString().match(/application\/json">(.+?)<\/script>/)[1])
    const api=(method,path,body,type='application/json')=>call(path,body,cookie,method,{'X-Kitchen-Guard':boot.guard,'Content-Type':type})
    return {api,get:path=>call(path,undefined,cookie,'GET')}
  }
  return {app,login,stop:async()=>{if(!app.listening)return;const closed=once(app,'close');app.close();await closed}}
}

test('capture store refuses a pre-existing shared root before reconciliation',t=>{
  const dir=sandbox(t)
  const root=join(dir,'originals')
  mkdirSync(root,{recursive:true,mode:0o755})
  if(!windows)chmodSync(root,0o755)
  else share(root)
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('CREATE TABLE members(id TEXT PRIMARY KEY, active INTEGER)')
  assert.throws(()=>captureStore(db,root),err=>{
    assert.equal(err.message,PRIVATE_CAPTURE)
    assert.equal(err.message.includes(root),false)
    return true
  })
  if(!windows)assert.equal(modeOf(root),0o755)
})

test('store checks originals and partial files before recover, reopen and verify',t=>{
  const dir=sandbox(t)
  const root=privateRoot(join(dir,'originals'))
  const db=new DatabaseSync(join(dir,'family.db'))
  t.after(()=>{try{db.close()}catch{}})
  db.exec('CREATE TABLE members(id TEXT PRIMARY KEY, active INTEGER)')
  captureStore(db,root)
  db.exec(`INSERT INTO captures(id,owner,home,created,updated,version,pages,text,client)
    VALUES('cap1','one','home',1,1,1,'[]','','c1')`)
  const id='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const bytes=Buffer.from('1/2 cup oats')
  db.prepare('INSERT INTO originals VALUES(?,?,?,?,?,?,?,0)').run(id,'cap1','front','card.txt','text/plain',bytes.length,digest(bytes))
  writePrivate(join(root,id+'.part'),bytes)
  const restarted=captureStore(db,root)
  restarted.verify()
  assert.equal(readPrivate(join(root,id)).toString(),'1/2 cup oats')
  share(join(root,id))
  assert.throws(()=>restarted.verify(),{message:PRIVATE_CAPTURE})
  db.close()
})

test('HTTP reopen refuses a shared original and does not leak the path',async t=>{
  const dir=sandbox(t)
  const live=join(dir,'live')
  mkdirSync(live)
  const originals=privateRoot(join(live,'originals'))
  const f=await fixture(t,join(live,'family.db'),originals)
  const owner=await f.login()
  const draft=JSON.parse((await owner.api('POST','/api/captures',{clientId:'priv-1'})).data.toString())
  const uploaded=JSON.parse((await owner.api('PUT','/api/captures/'+draft.id+'/sources/front',Buffer.from('synthetic oats'),'text/plain')).data.toString())
  const source='/api/captures/'+draft.id+'/sources/'+uploaded.id
  assert.equal((await owner.get(source)).data.toString(),'synthetic oats')
  share(join(originals,uploaded.id))
  const denied=await owner.get(source)
  assert.equal(denied.status,500)
  assert.equal(denied.data.toString().includes(originals),false)
  assert.equal(denied.data.toString().includes('synthetic oats'),false)
  await f.stop()
})

test('backup, isolated restore and rollback keep private originals intact',async t=>{
  const dir=sandbox(t)
  const live=join(dir,'live'),backup=join(dir,'backup'),restored=join(dir,'restored')
  mkdirSync(live)
  const liveOriginals=privateRoot(join(live,'originals'))
  const f=await fixture(t,join(live,'family.db'),liveOriginals)
  const owner=await f.login()
  const draft=JSON.parse((await owner.api('POST','/api/captures',{clientId:'restore-1'})).data.toString())
  const uploaded=JSON.parse((await owner.api('PUT','/api/captures/'+draft.id+'/sources/front',Buffer.from('restore oats'),'text/plain')).data.toString())
  await f.stop()

  mkdirSync(backup)
  cpSync(join(live,'family.db'),join(backup,'family.db'))
  const backupOriginals=privateRoot(join(backup,'originals'))
  for(const name of readdirSync(liveOriginals)) writePrivate(join(backupOriginals,name),readPrivate(join(liveOriginals,name)))

  mkdirSync(restored)
  cpSync(join(backup,'family.db'),join(restored,'family.db'))
  const restoredOriginals=privateRoot(join(restored,'originals'))
  for(const name of readdirSync(backupOriginals)) writePrivate(join(restoredOriginals,name),readPrivate(join(backupOriginals,name)))

  const isolated=await fixture(t,join(restored,'family.db'),restoredOriginals)
  const restoredOwner=await isolated.login()
  const source='/api/captures/'+draft.id+'/sources/'+uploaded.id
  assert.equal((await restoredOwner.get(source)).data.toString(),'restore oats')
  await isolated.stop()

  const check=new DatabaseSync(join(restored,'family.db'))
  const store=captureStore(check,restoredOriginals)
  store.verify()
  writeFileSync(join(restoredOriginals,uploaded.id),'corrupt')
  if(!windows)chmodSync(join(restoredOriginals,uploaded.id),0o600)
  assert.throws(()=>store.verify())
  check.close()

  const liveCheck=new DatabaseSync(join(live,'family.db'))
  captureStore(liveCheck,liveOriginals).verify()
  liveCheck.close()
  assert.equal(readPrivate(join(liveOriginals,uploaded.id)).toString(),'restore oats')

  const rollback=await fixture(t,join(live,'family.db'),liveOriginals)
  const again=await rollback.login()
  assert.equal((await again.get(source)).data.toString(),'restore oats')
  await rollback.stop()
})

test('another unprivileged Windows account cannot read a new or restored original',{skip:!windows},async t=>{
  const dir=sandbox(t)
  const root=privateRoot(join(dir,'originals'))
  const file=join(root,'original')
  writePrivate(file,'windows-private')
  const restored=privateRoot(join(dir,'restored'))
  writePrivate(join(restored,'original'),readPrivate(file))
  const user='hck67'+randomBytes(3).toString('hex')
  const password='Aa1!'+randomBytes(8).toString('hex')
  const created=execFileSync('net',['user',user,password,'/add','/y'],{encoding:'utf8',stdio:['ignore','pipe','pipe']})
  t.after(()=>{try{execFileSync('net',['user',user,'/delete'],{stdio:'ignore'})}catch{}})
  assert.match(created,/successfully|command completed/i)
  privateRoot(root)
  privateRoot(restored)
  const script=`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class KitchenImpersonate {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool LogonUser(string user, string domain, string pass, int type, int provider, out IntPtr token);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool CloseHandle(IntPtr handle);
}
"@
$token = [IntPtr]::Zero
if (-not [KitchenImpersonate]::LogonUser($env:KITCHEN_TEST_USER, $env:COMPUTERNAME, $env:KITCHEN_TEST_PASS, 2, 0, [ref]$token)) {
  throw 'logon'
}
try {
  $id = New-Object Security.Principal.WindowsIdentity($token)
  $ctx = $id.Impersonate()
  try {
    foreach ($path in @($env:KITCHEN_TEST_NEW, $env:KITCHEN_TEST_RESTORED)) {
      $readable = $false
      try { [void][IO.File]::ReadAllBytes($path); $readable = $true } catch {}
      if ($readable) { throw 'readable' }
    }
  } finally { $ctx.Undo() }
} finally { [void][KitchenImpersonate]::CloseHandle($token) }
`
  execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,KITCHEN_TEST_USER:user,KITCHEN_TEST_PASS:password,
        KITCHEN_TEST_NEW:file,KITCHEN_TEST_RESTORED:join(restored,'original')},
      timeout:60000,windowsHide:true,stdio:'ignore'
    })
})
