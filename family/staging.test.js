import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {request} from 'node:http'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {kitchen} from './server.js'
import {assertEmpty, createBackup, inventory, restoreBackup} from './backup.js'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const node=process.execPath
const users=[
  {id:'a',name:'Member A',email:'a@example.invalid',admin:true},
  {id:'b',name:'Member B',email:'b@example.invalid'},
  {id:'e',name:'Member E',email:'e@example.invalid'}
]
const groups=[
  {id:'house1',name:'Household 1',members:['a','b']},
  {id:'house2',name:'Household 2',members:['e']}
]
const passphrase='synthetic-backup-passphrase'

async function fixture(t,database=':memory:'){
  let time=0
  const inbox=new Map()
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,groups,database,now:()=>time,send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{if(app.listening) app.close()})
  function call(path,body,cookie=''){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:app.address().port,path,method:body?'POST':'GET',headers:{
        Host:new URL(host).host,Cookie:cookie,Origin:host,'Content-Type':'application/json'
      }},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0]||''}))
      })
      req.on('error',reject)
      req.end(body?JSON.stringify(body):undefined)
    })
  }
  async function login(id){
    const email=id+'@example.invalid'
    await call('/pin',{email})
    const response=await call('/verify',{email,code:inbox.get(email)})
    const cookie=response.cookie.split(';')[0]
    const boot=JSON.parse((await call('/',null,cookie)).data.match(/<script id="family-data" type="application\/json">(.+?)<\/script>/)[1])
    return {boot,cookie,post:(path,data={})=>call(path,{guard:boot.guard,...data},cookie),get:path=>call(path,null,cookie)}
  }
  return {app,call,login,inbox,tick:ms=>{time+=ms}}
}

function freePort(){
  return new Promise((resolve,reject)=>{
    const server=createServer()
    server.on('error',reject)
    server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port))})
  })
}

function layout(dir){
  const dirs={data:join(dir,'data'),originals:join(dir,'originals'),manifests:join(dir,'manifests'),config:join(dir,'config')}
  for(const path of Object.values(dirs)) mkdirSync(path,{recursive:true,mode:0o700})
  return dirs
}

function sampleVolume(dir){
  const dirs=layout(dir)
  const db=new DatabaseSync(join(dirs.data,'kitchen.sqlite'))
  db.exec(`CREATE TABLE plans(space TEXT PRIMARY KEY, revision INTEGER, data TEXT);
    CREATE TABLE credits(recipe TEXT PRIMARY KEY, person TEXT);
    CREATE TABLE drafts(recipe TEXT PRIMARY KEY, author TEXT, data TEXT);
    CREATE TABLE members(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, home TEXT NOT NULL, label TEXT NOT NULL, owner INTEGER NOT NULL, active INTEGER DEFAULT 1)`)
  db.prepare('INSERT INTO members(id,email,name,home,label,owner) VALUES(?,?,?,?,?,?)').run('a','a@example.invalid','Member A','group-house1','Household 1',1)
  db.prepare('INSERT INTO plans(space,revision,data) VALUES(?,?,?)').run('group-house1',1,JSON.stringify({pantry:'synthetic-oats'}))
  db.close()
  mkdirSync(join(dirs.originals,'h1'),{recursive:true,mode:0o700})
  writeFileSync(join(dirs.originals,'h1','s1.txt'),'synthetic card front\n1/2 cup oats\n',{mode:0o600})
  writeFileSync(join(dirs.manifests,'h1.json'),'{"source":"s1"}\n',{mode:0o600})
  writeFileSync(join(dirs.config,'kitchen.json'),'{"origin":"https://kitchen.example.invalid"}\n',{mode:0o600})
  return dirs
}

test('PIN expires after ten minutes',async t=>{
  const {call,inbox,tick}=await fixture(t)
  const email='a@example.invalid'
  await call('/pin',{email})
  const code=inbox.get(email)
  tick(599999)
  assert.equal((await call('/verify',{email,code})).status,200)
  tick(61000)
  await call('/pin',{email})
  const next=inbox.get(email)
  assert.notEqual(next,code)
  tick(600000)
  assert.equal((await call('/verify',{email,code:next})).status,401)
})

test('PIN revocation ends the session and rejects the outstanding code',async t=>{
  const {call,login,inbox,tick}=await fixture(t)
  const owner=await login('a')
  const member=await login('b')
  const plan={plan:[],weeks:{},pantry:'synthetic-oats',bought:{}}
  assert.equal((await owner.post('/plan',{space:'group-house1',rev:0,data:plan})).status,200)
  tick(61000)
  await call('/pin',{email:'b@example.invalid'})
  const code=inbox.get('b@example.invalid')
  assert.match(code,/^\d{6}$/)
  assert.equal((await owner.post('/members/remove',{id:'b'})).status,200)
  assert.equal((await member.post('/check')).status,401)
  assert.equal((await call('/verify',{email:'b@example.invalid',code})).status,401)
  const again=await login('a')
  assert.equal(again.boot.initial.pantry,'synthetic-oats')
})

test("one household cannot read another household's plan",async t=>{
  const {login}=await fixture(t)
  const owner=await login('a')
  const other=await login('e')
  const plan={plan:[],weeks:{},pantry:'synthetic-oats',bought:{oats:'1/2 cup'}}
  assert.equal((await owner.post('/plan',{space:'group-house1',rev:0,data:plan})).status,200)
  assert.equal((await other.post('/plan',{space:'group-house1',rev:1,data:plan})).status,403)
  const hidden=await other.get('/')
  assert.equal(hidden.status,200)
  assert.equal(hidden.data.includes('synthetic-oats'),false)
  const own={plan:[],weeks:{},pantry:'synthetic-barley',bought:{}}
  assert.equal((await other.post('/plan',{space:'group-house2',rev:0,data:own})).status,200)
  const ownerPage=await owner.get('/')
  assert.equal(ownerPage.data.includes('synthetic-barley'),false)
  assert.equal((await other.get('/originals/h1/s1.txt')).status,404)
})

test('restart persistence keeps household data',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-restart-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const database=join(dir,'kitchen.sqlite')
  const first=await fixture(t,database)
  const owner=await first.login('a')
  const plan={plan:[],weeks:{},pantry:'synthetic-oats',bought:{oats:'1/2 cup'}}
  assert.equal((await owner.post('/plan',{space:'group-house1',rev:0,data:plan})).status,200)
  assert.equal((await owner.post('/members/remove',{id:'b'})).status,200)
  await new Promise(resolve=>first.app.close(resolve))
  const second=await fixture(t,database)
  const again=await second.login('a')
  assert.equal(again.boot.initial.pantry,'synthetic-oats')
  assert.deepEqual(again.boot.initial.bought,{oats:'1/2 cup'})
  await second.call('/pin',{email:'b@example.invalid'})
  assert.equal(second.inbox.has('b@example.invalid'),false)
  const other=await second.login('e')
  assert.equal((await other.post('/plan',{space:'group-house1',rev:1,data:plan})).status,403)
})

test('encrypted backup refuses a non-empty volume and a wrong passphrase',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-backup-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const archive=join(dir,'kitchen.hckb')
  const before=inventory(source)
  const backed=createBackup({dirs:source,dest:archive,passphrase})
  assert.deepEqual(backed,before)
  const empty=layout(join(dir,'empty'))
  writeFileSync(join(empty.data,'leftover.txt'),'keep',{mode:0o600})
  assert.throws(()=>restoreBackup({archive,dirs:empty,passphrase}),/data volume is not empty/)
  assert.equal(readFileSync(join(empty.data,'leftover.txt'),'utf8'),'keep')
  rmSync(join(empty.data,'leftover.txt'))
  assert.throws(()=>restoreBackup({archive,dirs:empty,passphrase:'wrong-passphrase-value'}),/authenticate|Passphrase|bad decrypt|Unsupported/)
  assert.equal(readFileSync(join(dir,'kitchen.hckb')).length>16,true)
  const bytes=readFileSync(archive)
  bytes[Math.floor(bytes.length/2)]^=0xff
  writeFileSync(archive,bytes)
  assertEmpty(empty)
  assert.throws(()=>restoreBackup({archive,dirs:empty,passphrase}),/authenticate|Truncated|hash|not usable|Unrecognized/)
  for(const path of Object.values(empty)) assert.deepEqual(readdirSync(path),[])
})

test('encrypted backup round trip keeps counts and hashes',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-round-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const archive=join(dir,'kitchen.hckb')
  const before=createBackup({dirs:source,dest:archive,passphrase})
  const empty=layout(join(dir,'empty'))
  const after=restoreBackup({archive,dirs:empty,passphrase})
  assert.deepEqual(after,before)
  assert.equal(after.counts.members,1)
  assert.equal(after.counts.plans,1)
  assert.equal(after.counts.files,4)
  assert.equal(after.hashes.files['originals/h1/s1.txt'],createHash('sha256').update('synthetic card front\n1/2 cup oats\n').digest('hex'))
})

test('container definition stays off host networking, privileged mode, and common ports',()=>{
  const compose=readFileSync(join(root,'family/compose.yaml'),'utf8')
  const docker=readFileSync(join(root,'family/Dockerfile'),'utf8')
  assert.equal(compose.includes('network_mode'),false)
  assert.match(compose,/driver:\s*bridge/)
  assert.match(compose,/privileged:\s*false/)
  assert.doesNotMatch(compose,/privileged:\s*true/)
  assert.match(compose,/restart:\s*unless-stopped/)
  assert.match(compose,/mem_limit:\s*512m/)
  assert.match(compose,/cpus:\s*"1\.0"/)
  assert.match(compose,/KITCHEN_PUBLISH:-127\.0\.0\.1:3080/)
  assert.equal(/["'](?:80|443|5000|5001):/.test(compose),false)
  assert.match(docker,/FROM node:24-bookworm-slim@sha256:[a-f0-9]{64}/)
  assert.match(docker,/^USER node$/m)
  assert.match(docker,/^HEALTHCHECK /m)
  assert.doesNotMatch(docker,/^USER root$/m)
})

function startEntrypoint(configPath,rev){
  const child=spawn(node,['family/start.js'],{
    cwd:root,
    env:{...process.env,KITCHEN_CONFIG:configPath,KITCHEN_BIND:'127.0.0.1',KITCHEN_IMAGE_REV:rev,NODE_ENV:'test'},
    stdio:['ignore','pipe','pipe']
  })
  child.logs=''
  const keep=buf=>{child.logs=(child.logs+buf.toString()).slice(-4000)}
  child.stdout.on('data',keep)
  child.stderr.on('data',keep)
  return child
}

function waitFor(child,text){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Timed out waiting for '+text+'\n'+(child.logs||''))),15000)
    const check=()=>{
      if((child.logs||'').includes(text)){clearTimeout(timer);resolve()}
      else if(child.exitCode!=null){clearTimeout(timer);reject(Error('Server exited\n'+(child.logs||'')))}
    }
    child.stdout.on('data',check)
    child.stderr.on('data',check)
    child.on('exit',check)
    check()
  })
}

function stopChild(child){
  return new Promise(resolve=>{
    if(!child || child.exitCode!=null) return resolve()
    const timer=setTimeout(()=>{if(child.exitCode==null) child.kill('SIGKILL')},3000)
    child.once('exit',()=>{clearTimeout(timer);resolve()})
    child.kill('SIGTERM')
  })
}

function http(port,path,body,cookie=''){
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,method:body?'POST':'GET',headers:{
      Host:'kitchen.example.invalid',Cookie:cookie,Origin:'https://kitchen.example.invalid','Content-Type':'application/json'
    }},res=>{
      let data=''
      res.setEncoding('utf8')
      res.on('data',chunk=>data+=chunk)
      res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0]||''}))
    })
    req.on('error',reject)
    req.end(body?JSON.stringify(body):undefined)
  })
}

async function pinFrom(mail,email,start){
  const {existsSync}=await import('node:fs')
  for(let i=0;i<50;i++){
    if(existsSync(mail)){
      const rows=readFileSync(mail,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
      const code=rows.slice(start).reverse().find(row=>row.to===email)?.text?.match(/PIN is (\d{6})/)?.[1]
      if(code) return code
    }
    await new Promise(resolve=>setTimeout(resolve,20))
  }
  throw Error('PIN was not written to the local mail log')
}

async function entryLogin(port,mail,id){
  const email=id+'@example.invalid'
  const {existsSync}=await import('node:fs')
  const start=existsSync(mail)?readFileSync(mail,'utf8').split('\n').filter(Boolean).length:0
  assert.equal((await http(port,'/pin',{email})).status,202)
  const code=await pinFrom(mail,email,start)
  const verified=await http(port,'/verify',{email,code})
  assert.equal(verified.status,200)
  const cookie=verified.cookie.split(';')[0]
  const home=await http(port,'/',null,cookie)
  const boot=JSON.parse(home.data.match(/<script id="family-data" type="application\/json">(.+?)<\/script>/)[1])
  return {boot,post:(path,data)=>http(port,path,{guard:boot.guard,...data},cookie)}
}

function writeServiceConfig(dirs,port,mail){
  writeFileSync(join(dirs.config,'kitchen.json'),JSON.stringify({
    origin:'https://kitchen.example.invalid',
    database:join(dirs.data,'kitchen.sqlite'),
    port,from:'Farm Kitchen <kitchen@example.invalid>',replyTo:'owner@example.invalid',
    smtp:{transport:'log',file:mail},users,groups
  }),{mode:0o600})
}

test('healthcheck accepts the sign-in page only while the server is listening',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-health-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const dirs=layout(dir)
  const port=await freePort()
  const mail=join(dir,'mail.log')
  writeServiceConfig(dirs,port,mail)
  const configPath=join(dirs.config,'kitchen.json')
  const child=startEntrypoint(configPath,'2')
  t.after(()=>stopChild(child))
  await waitFor(child,'kitchen-listening')
  assert.match(child.logs,/kitchen-mail log/)
  assert.equal(child.logs.includes('kitchen-mail smtp'),false)
  const up=spawnSync(node,['family/healthcheck.js'],{cwd:root,env:{...process.env,KITCHEN_CONFIG:configPath}})
  assert.equal(up.status,0)
  await stopChild(child)
  const down=spawnSync(node,['family/healthcheck.js'],{cwd:root,env:{...process.env,KITCHEN_CONFIG:configPath}})
  assert.equal(down.status,1)
})

test('rollback to the previous image leaves household data intact',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-rollback-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const dirs=layout(dir)
  const port=await freePort()
  const mail=join(dir,'mail.log')
  writeServiceConfig(dirs,port,mail)
  const configPath=join(dirs.config,'kitchen.json')
  const current=startEntrypoint(configPath,'2')
  t.after(()=>stopChild(current))
  await waitFor(current,'kitchen-image-rev 2')
  await waitFor(current,'kitchen-listening')
  const owner=await entryLogin(port,mail,'a')
  const plan={plan:[],weeks:{},pantry:'synthetic-oats',bought:{oats:'1/2 cup'}}
  assert.equal((await owner.post('/plan',{space:'group-house1',rev:0,data:plan})).status,200)
  mkdirSync(join(dirs.originals,'h1'),{recursive:true,mode:0o700})
  writeFileSync(join(dirs.originals,'h1','s1.txt'),'synthetic card front\n1/2 cup oats\n',{mode:0o600})
  await stopChild(current)
  const before=inventory(dirs)
  const previous=startEntrypoint(configPath,'1')
  t.after(()=>stopChild(previous))
  await waitFor(previous,'kitchen-image-rev 1')
  await waitFor(previous,'kitchen-listening')
  const ownerAgain=await entryLogin(port,mail,'a')
  assert.equal(ownerAgain.boot.initial.pantry,'synthetic-oats')
  const other=await entryLogin(port,mail,'e')
  assert.equal((await other.post('/plan',{space:'group-house1',rev:1,data:plan})).status,403)
  await stopChild(previous)
  const after=inventory(dirs)
  assert.deepEqual(after.counts,before.counts)
  assert.deepEqual(after.hashes.tables,before.hashes.tables)
  assert.equal(after.hashes.schema,before.hashes.schema)
  assert.equal(after.hashes.files['originals/h1/s1.txt'],before.hashes.files['originals/h1/s1.txt'])
  assert.equal(after.hashes.files['data/kitchen.sqlite'],before.hashes.files['data/kitchen.sqlite'])
  assert.equal(after.hashes.files['config/kitchen.json'],before.hashes.files['config/kitchen.json'])
  console.log('rollback-mode process '+JSON.stringify({counts:after.counts,hashes:after.hashes}))
})

test('isolated rebuild restores an encrypted backup into an empty volume',{timeout:180000},async ()=>{
  const {proveRestore}=await import('./prove-restore.js')
  const result=await proveRestore({passphrase})
  assert.equal(result.ok,true)
  assert.equal(result.counts.members,3)
  assert.equal(result.counts.plans,2)
  assert.equal(result.counts.drafts,1)
  assert.equal(result.counts.credits,0)
  assert.equal(result.counts.files,4)
  assert.equal(result.mode,'clean-checkout')
  console.log('restore-proof '+JSON.stringify(result))
})
