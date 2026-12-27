import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chmodSync, existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {request} from 'node:http'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {kitchen} from './server.js'
import {assertEmpty, assertServiceQuiet, createBackup, databaseHolders, hasInitialProcAccess, inventory, restoreBackup} from './backup.js'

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

async function fixture(t,database=':memory:',extra={}){
  let time=0
  const inbox=new Map()
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,groups,database,now:()=>time,send:(email,code)=>inbox.set(email,code),...extra})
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
  return {app,call,login,inbox,tick:ms=>{time+=ms},now:()=>time}
}

function freePort(){
  return new Promise((resolve,reject)=>{
    const server=createServer()
    server.on('error',reject)
    server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port))})
  })
}

function layout(dir){
  const dirs={data:join(dir,'data'),originals:join(dir,'originals'),manifests:join(dir,'manifests'),captures:join(dir,'captures'),config:join(dir,'config')}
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
  const committed='synthetic capture\n1/2 cup oats\n'
  const id='11111111-1111-4111-8111-111111111111'
  writeFileSync(join(dirs.captures,id),committed,{mode:0o600})
  writeFileSync(join(dirs.captures,id+'.part'),'synthetic partial upload\n',{mode:0o600})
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
  const backed=createBackup({dirs:source,dest:archive,passphrase,serviceStopped:true})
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
  const before=createBackup({dirs:source,dest:archive,passphrase,serviceStopped:true})
  const empty=layout(join(dir,'empty'))
  const after=restoreBackup({archive,dirs:empty,passphrase,uid:process.getuid(),gid:process.getgid()})
  assert.equal(after.chown.startsWith('chown -R '+process.getuid()+':'+process.getgid()),true)
  for(const key of ['data','originals','manifests','captures','config']) assert.equal(after.chown.includes(empty[key]),true)
  assert.deepEqual(after.counts,before.counts)
  assert.deepEqual(after.hashes,before.hashes)
  assert.equal(after.counts.members,1)
  assert.equal(after.counts.plans,1)
  assert.equal(after.counts.files,6)
  assert.equal(after.hashes.files['captures/11111111-1111-4111-8111-111111111111'],createHash('sha256').update('synthetic capture\n1/2 cup oats\n').digest('hex'))
  assert.equal(after.hashes.files['originals/h1/s1.txt'],createHash('sha256').update('synthetic card front\n1/2 cup oats\n').digest('hex'))
})

test('backup refuses an open database or a live lease unless the operator stopped the service',async t=>{
  if(typeof process.getuid==='function' && process.getuid()===0){
    t.skip('already running as root; CI runs this as non-root with passwordless sudo')
    return
  }
  const {spawn}=await import('node:child_process')
  const dir=mkdtempSync(join(tmpdir(),'kitchen-quiet-'))
  const source=sampleVolume(join(dir,'source'))
  const archive=join(dir,'kitchen.hckb')
  const child=spawn(process.execPath,['-e',"const fs=require('node:fs'); const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1]); db.exec('select 1'); fs.writeSync(1,'open\\n'); setInterval(()=>{},1000)",join(source.data,'kitchen.sqlite')],{stdio:['ignore','pipe','pipe']})
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('holder did not open')),5000)
      child.stdout.on('data',chunk=>{if(String(chunk).includes('open')){clearTimeout(timer);resolve()}})
      child.on('exit',()=>{clearTimeout(timer);reject(Error('holder exited'))})
    })
    assert.ok(databaseHolders(join(source.data,'kitchen.sqlite')).holders.length>0)
    assert.throws(()=>createBackup({dirs:source,dest:archive,passphrase}),/not running as root on the host/)
    assert.equal(createBackup({dirs:source,dest:archive,passphrase,serviceStopped:true}).counts.files>0,true)
  }finally{
    child.kill('SIGKILL')
    rmSync(dir,{recursive:true,force:true})
  }
  const leased=mkdtempSync(join(tmpdir(),'kitchen-lease-'))
  try{
    const dirs=sampleVolume(join(leased,'source'))
    const db=new DatabaseSync(join(dirs.data,'kitchen.sqlite'))
    db.exec(`CREATE TABLE capture_jobs(
      id TEXT PRIMARY KEY, capture TEXT, version INTEGER, pipeline TEXT, pages TEXT,
      state TEXT, attempt INTEGER, available INTEGER, lease TEXT, expires INTEGER,
      receipt TEXT, result TEXT)`)
    db.prepare('INSERT INTO capture_jobs(id,capture,version,pipeline,pages,state,attempt,available,lease,expires) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('j1','c1',1,'v1','[]','leased',1,0,'opaque',Date.now()+60000)
    db.close()
    assert.throws(()=>createBackup({dirs,dest:join(leased,'live.hckb'),passphrase}),/not running as root on the host/)
    const asRoot=spawnSync('sudo',['-n','--preserve-env=KITCHEN_BACKUP_PASSPHRASE',process.execPath,'--input-type=module','-e',
      'import {createBackup} from '+JSON.stringify(join(root,'family/backup.js'))+'\ntry{createBackup({dirs:'+JSON.stringify(dirs)+',dest:'+JSON.stringify(join(leased,'root-live.hckb'))+',passphrase:process.env.KITCHEN_BACKUP_PASSPHRASE})}catch(err){console.error(err.message);process.exit(1)}'
    ],{cwd:root,env:{...process.env,KITCHEN_BACKUP_PASSPHRASE:passphrase},encoding:'utf8'})
    if(asRoot.error || asRoot.status===null) throw asRoot.error||Error('sudo did not run')
    if(asRoot.status===0) throw Error('root backup ignored a live lease\n'+asRoot.stderr)
    assert.match(asRoot.stderr,/lease is still active/)
    const again=new DatabaseSync(join(dirs.data,'kitchen.sqlite'))
    again.prepare('UPDATE capture_jobs SET expires=?').run(Date.now()-1000)
    again.close()
    assert.throws(()=>createBackup({dirs,dest:join(leased,'expired.hckb'),passphrase}),/not running as root on the host/)
    const live=new DatabaseSync(join(dirs.data,'kitchen.sqlite'))
    live.prepare('UPDATE capture_jobs SET expires=?').run(Date.now()+60000)
    live.close()
    assert.equal(createBackup({dirs,dest:join(leased,'forced.hckb'),passphrase,serviceStopped:true}).counts.members,1)
  }finally{rmSync(leased,{recursive:true,force:true})}
})

test('backup detects a database opened through a hard link and refuses unreadable process information',async ()=>{
  const {linkSync,chmodSync}=await import('node:fs')
  const {spawn}=await import('node:child_process')
  const dir=mkdtempSync(join(tmpdir(),'kitchen-link-'))
  const source=sampleVolume(join(dir,'source'))
  const alias=join(dir,'alias.sqlite')
  linkSync(join(source.data,'kitchen.sqlite'),alias)
  const child=spawn(process.execPath,['-e',"const fs=require('node:fs'); const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1]); db.exec('select 1'); fs.writeSync(1,'open\\n'); setInterval(()=>{},1000)",alias],{stdio:['ignore','pipe','pipe']})
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('holder did not open')),5000)
      child.stdout.on('data',chunk=>{if(String(chunk).includes('open')){clearTimeout(timer);resolve()}})
      child.on('exit',()=>{clearTimeout(timer);reject(Error('holder exited'))})
    })
    const seen=databaseHolders(join(source.data,'kitchen.sqlite'))
    assert.ok(seen.holders.length>0)
    assert.throws(()=>createBackup({dirs:source,dest:join(dir,'held.hckb'),passphrase}),/not running as root on the host/)
  }finally{child.kill('SIGKILL')}
  const hidden=join(dir,'hidden','9','fd')
  try{
    assert.equal(databaseHolders(join(source.data,'kitchen.sqlite'),join(dir,'missing-proc')).unknown,true)
    mkdirSync(hidden,{recursive:true})
    chmodSync(hidden,0)
    assert.equal(databaseHolders(join(source.data,'kitchen.sqlite'),join(dir,'hidden')).unknown,true)
    assert.throws(()=>createBackup({dirs:source,dest:join(dir,'denied.hckb'),passphrase}),/not running as root on the host/)
  }finally{
    try{chmodSync(hidden,0o755)}catch{}
    rmSync(dir,{recursive:true,force:true})
  }
})

test('backup rejects unknown flags',()=>{
  const result=spawnSync(process.execPath,['family/backup.js','backup','--servcie-stopped'],{cwd:root,encoding:'utf8'})
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/Unknown flag --servcie-stopped/)
  assert.match(result.stderr,/Usage:/)
  const inventory=spawnSync(process.execPath,['family/backup.js','inventory','--service-stopped'],{cwd:root,encoding:'utf8'})
  assert.notEqual(inventory.status,0)
  assert.match(inventory.stderr,/Unknown flag --service-stopped/)
  const restore=spawnSync(process.execPath,['family/backup.js','restore','--service-stopped'],{cwd:root,encoding:'utf8'})
  assert.notEqual(restore.status,0)
  assert.match(restore.stderr,/Unknown flag --service-stopped/)
})

function volumeArgs(dirs,extra){
  return ['--data',dirs.data,'--originals',dirs.originals,'--manifests',dirs.manifests,'--captures',dirs.captures,'--config',dirs.config,...extra]
}

test('non-root backup against the real process list refuses, and root completes the live check',t=>{
  if(typeof process.getuid==='function' && process.getuid()===0){
    t.skip('already running as root; CI runs this as non-root with passwordless sudo')
    return
  }
  const sudo=spawnSync('sudo',['-n','true'],{encoding:'utf8'})
  if(sudo.status!==0){
    t.skip('passwordless sudo is not available; CI is the enforcing run')
    return
  }
  const dir=mkdtempSync(join(tmpdir(),'kitchen-root-check-'))
  try{
    const source=sampleVolume(join(dir,'source'))
    chmodSync(join(source.data,'kitchen.sqlite'),0o600)
    const env={...process.env,KITCHEN_BACKUP_PASSPHRASE:passphrase}
    const archive=join(dir,'kitchen.hckb')
    const denied=spawnSync(process.execPath,['family/backup.js','backup',...volumeArgs(source,['--out',archive])],{cwd:root,env,encoding:'utf8'})
    assert.notEqual(denied.status,0)
    assert.match(denied.stderr,/not running as root on the host/)
    assert.match(denied.stderr,/Re-run with sudo/)
    assert.match(denied.stderr,/--service-stopped/)
    assert.equal(existsSync(archive),false)
    const allowed=spawnSync('sudo',['-n','--preserve-env=KITCHEN_BACKUP_PASSPHRASE',process.execPath,'family/backup.js','backup',...volumeArgs(source,['--out',archive])],{cwd:root,env,encoding:'utf8'})
    assert.equal(allowed.status,0,allowed.stderr)
    assert.match(allowed.stdout,/\{"ok":true/)
    assert.equal(existsSync(archive),true)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

function kernelUidMap(first,lower,count){
  return String(first).padStart(10,' ')+' '+String(lower).padStart(10,' ')+' '+String(count).padStart(10,' ')+'\n'
}

function writeProcUidMap(proc,body){
  mkdirSync(join(proc,'self'),{recursive:true})
  writeFileSync(join(proc,'self','uid_map'),body)
}

test('uid map gate accepts only the identity extent',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-uid-map-'))
  const proc=join(dir,'proc')
  const fullCaps='Name:\tfake\nCapEff:\t000001ffffffffff\n'
  try{
    assert.equal((BigInt('0x000001ffffffffff') & (1n<<19n))!==0n,true)
    writeProcUidMap(proc,kernelUidMap(0,0,4294967295))
    writeFileSync(join(proc,'self','status'),'CapEff:\t0000000000000000\n')
    assert.equal(hasInitialProcAccess(proc),true)
    writeProcUidMap(proc,kernelUidMap(0,1000,1))
    writeFileSync(join(proc,'self','status'),fullCaps)
    assert.equal(hasInitialProcAccess(proc),false)
    writeProcUidMap(proc,kernelUidMap(0,0,1))
    writeFileSync(join(proc,'self','status'),'CapEff:\t0000000000080000\n')
    assert.equal((BigInt('0x80000') & (1n<<19n))!==0n,true)
    assert.equal(hasInitialProcAccess(proc),false)
    writeProcUidMap(proc,kernelUidMap(0,0,1)+kernelUidMap(1,1,4294967294))
    assert.equal(hasInitialProcAccess(proc),false)
    writeProcUidMap(proc,kernelUidMap(0,0,4294967295)+kernelUidMap(0,0,1))
    assert.equal(hasInitialProcAccess(proc),false)
    for(const body of [
      '',
      '\n',
      '   \n',
      kernelUidMap(0,0,4294967294),
      kernelUidMap(0,0,4294967296),
      kernelUidMap(1,1,4294967295),
      kernelUidMap(0,1,4294967295),
      '0 0\n',
      '0 0 4294967295 extra\n',
      '00 0 4294967295\n',
      '0 0 -1\n',
      'not a map\n',
      '0 0 4294967295\0\n'
    ]){
      writeProcUidMap(proc,body)
      assert.equal(hasInitialProcAccess(proc),false,JSON.stringify(body))
    }
    rmSync(join(proc,'self','uid_map'))
    assert.equal(hasInitialProcAccess(proc),false)
    const blocked=join(dir,'not-a-directory')
    writeFileSync(blocked,'uid map')
    assert.equal(hasInitialProcAccess(blocked),false)
    mkdirSync(join(proc,'self','uid_map'))
    assert.equal(hasInitialProcAccess(proc),false)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('readable host uid_map matches the identity rule',t=>{
  let text
  try{text=readFileSync('/proc/self/uid_map','utf8')}catch(err){
    t.skip('no readable /proc/self/uid_map ('+(err.code||err.message)+')')
    return
  }
  const lines=text.split('\n').map(line=>line.trim()).filter(Boolean)
  const fields=lines.length===1?lines[0].split(/\s+/):null
  const identity=!!fields && fields.length===3 && fields[0]==='0' && fields[1]==='0' && fields[2]==='4294967295'
  assert.equal(hasInitialProcAccess('/proc'),identity)
})

test('unreadable uid_map fails closed',t=>{
  if(typeof process.geteuid==='function' && process.geteuid()===0){
    t.skip('running as root; mode 000 does not hide uid_map from root')
    return
  }
  const dir=mkdtempSync(join(tmpdir(),'kitchen-uid-hide-'))
  const map=join(dir,'self','uid_map')
  try{
    writeProcUidMap(dir,kernelUidMap(0,0,4294967295))
    chmodSync(map,0)
    assert.equal(hasInitialProcAccess(dir),false)
  }finally{
    try{chmodSync(map,0o644)}catch{}
    rmSync(dir,{recursive:true,force:true})
  }
})

test('non-root live check still refuses an identity uid map',t=>{
  if(typeof process.geteuid!=='function'){
    t.skip('no geteuid; the non-root refusal is a POSIX check')
    return
  }
  if(process.geteuid()===0){
    t.skip('running as root; CI covers the non-root refusal with passwordless sudo')
    return
  }
  const dir=mkdtempSync(join(tmpdir(),'kitchen-uid-nonroot-'))
  try{
    writeProcUidMap(dir,kernelUidMap(0,0,4294967295))
    assert.throws(()=>assertServiceQuiet({data:join(dir,'missing')},{procRoot:dir}),/not running as root on the host/)
    assert.throws(()=>assertServiceQuiet({data:join(dir,'missing')},{procRoot:dir}),/Re-run with sudo/)
    assert.equal(existsSync(join(dir,'missing')),false)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('service-stopped bypasses the uid map gate',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-uid-bypass-'))
  try{
    writeProcUidMap(dir,'not a map\n')
    assertServiceQuiet({data:join(dir,'missing')},{serviceStopped:true,procRoot:dir})
    rmSync(join(dir,'self','uid_map'))
    assertServiceQuiet({data:join(dir,'missing')},{serviceStopped:true,procRoot:dir})
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('mapped user namespace that looks like root is refused',t=>{
  const probe=spawnSync('unshare',['-Ur','true'],{encoding:'utf8'})
  if(probe.error){
    t.skip('unshare is not available ('+probe.error.code+')')
    return
  }
  if(probe.status!==0){
    const detail=(probe.stderr||'').trim()||'exit '+probe.status
    t.skip('cannot create a mapped user namespace with unshare -Ur: '+detail)
    return
  }
  const dir=mkdtempSync(join(tmpdir(),'kitchen-userns-'))
  const script=join(dir,'check.mjs')
  const backupJs=JSON.stringify(join(root,'family/backup.js'))
  writeFileSync(script,[
    "import {mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'",
    "import {join} from 'node:path'",
    'import {assertServiceQuiet, hasInitialProcAccess} from '+backupJs,
    'if(typeof process.geteuid!=="function" || process.geteuid()!==0){console.error("expected euid 0 inside unshare -Ur, got "+process.geteuid()); process.exit(2)}',
    'const map=readFileSync("/proc/self/uid_map","utf8")',
    'const lines=map.split("\\n").map(line=>line.trim()).filter(Boolean)',
    'const fields=lines.length===1?lines[0].split(/\\s+/):[]',
    'const identity=fields.length===3 && fields[0]==="0" && fields[1]==="0" && fields[2]==="4294967295"',
    'if(identity){console.error("unshare -Ur kept the identity uid map"); process.exit(3)}',
    'const status=readFileSync("/proc/self/status","utf8")',
    'const caps=/^CapEff:\\s*([0-9a-fA-F]+)/m.exec(status)',
    'if(!caps || (BigInt("0x"+caps[1]) & (1n<<19n))===0n){console.error("unshare -Ur did not set namespace-local CAP_SYS_PTRACE"); process.exit(4)}',
    'if(hasInitialProcAccess("/proc")){console.error("mapped uid map was accepted"); process.exit(5)}',
    'let refused=false',
    'try{assertServiceQuiet({data:"/no/such/kitchen"})}catch(err){',
    '  refused=/not running as root on the host/.test(err.message) && /Re-run with sudo/.test(err.message) && /--service-stopped/.test(err.message)',
    '  if(!refused){console.error(err.message); process.exit(6)}',
    '}',
    'if(!refused){console.error("userns root was accepted"); process.exit(7)}',
    'assertServiceQuiet({data:"/no/such/kitchen"},{serviceStopped:true})',
    'const proc=join('+JSON.stringify(dir)+',"proc")',
    'mkdirSync(join(proc,"self"),{recursive:true})',
    'writeFileSync(join(proc,"self","uid_map"),"         0          0 4294967295\\n")',
    'writeFileSync(join(proc,"self","status"),"CapEff:\\t000001ffffffffff\\n")',
    'if(!hasInitialProcAccess(proc)){console.error("identity extent was refused"); process.exit(8)}',
    'assertServiceQuiet({data:join('+JSON.stringify(dir)+',"missing")},{procRoot:proc})',
    'writeFileSync(join(proc,"self","uid_map"),"not a map\\n")',
    'let malformed=false',
    'try{assertServiceQuiet({data:join('+JSON.stringify(dir)+',"missing")},{procRoot:proc})}catch(err){',
    '  malformed=/not running as root on the host/.test(err.message)',
    '  if(!malformed){console.error(err.message); process.exit(9)}',
    '}',
    'if(!malformed){console.error("malformed uid_map was accepted"); process.exit(10)}',
    'rmSync(join(proc,"self","uid_map"))',
    'let missing=false',
    'try{assertServiceQuiet({data:join('+JSON.stringify(dir)+',"missing")},{procRoot:proc})}catch(err){missing=/not running as root on the host/.test(err.message)}',
    'if(!missing){console.error("missing uid_map was accepted"); process.exit(11)}',
    'writeFileSync(join(proc,"self","uid_map"),"         0       1000          1\\n")',
    'let mapped=false',
    'try{assertServiceQuiet({data:join('+JSON.stringify(dir)+',"missing")},{procRoot:proc})}catch(err){mapped=/not running as root on the host/.test(err.message)}',
    'if(!mapped){console.error("mapped uid_map was accepted from euid 0"); process.exit(12)}',
    'assertServiceQuiet({data:join('+JSON.stringify(dir)+',"missing")},{serviceStopped:true,procRoot:proc})',
    'console.log("refused")'
  ].join('\n'))
  try{
    const child=spawnSync('unshare',['-Ur','--',process.execPath,script],{cwd:root,encoding:'utf8'})
    if(child.error){
      t.skip('unshare could not run node ('+child.error.code+')')
      return
    }
    if(child.status===3){
      t.skip('unshare -Ur kept the identity uid map, so it did not create a distinct mapped user namespace')
      return
    }
    if(child.status===4){
      t.skip('unshare -Ur did not set namespace-local CAP_SYS_PTRACE, so it does not reproduce a capability that looks like host ptrace')
      return
    }
    assert.equal(child.status,0,(child.stderr||'')+(child.stdout||''))
    assert.match(child.stdout,/refused/)
    const source=sampleVolume(join(dir,'source'))
    const archive=join(dir,'kitchen.hckb')
    const env={...process.env,KITCHEN_BACKUP_PASSPHRASE:passphrase}
    const denied=spawnSync('unshare',['-Ur','--',process.execPath,'family/backup.js','backup',...volumeArgs(source,['--out',archive])],{cwd:root,env,encoding:'utf8'})
    assert.notEqual(denied.status,0,denied.stderr)
    assert.match(denied.stderr,/not running as root on the host/)
    assert.match(denied.stderr,/Re-run with sudo/)
    assert.equal(existsSync(archive),false)
    const bypass=spawnSync('unshare',['-Ur','--',process.execPath,'family/backup.js','backup',...volumeArgs(source,['--out',archive,'--service-stopped'])],{cwd:root,env,encoding:'utf8'})
    assert.equal(bypass.status,0,bypass.stderr)
    assert.match(bypass.stdout,/\{"ok":true/)
    assert.equal(existsSync(archive),true)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('backup refuses when a holder remains after chmod and its descriptors cannot be read',async t=>{
  if(typeof process.getuid==='function' && process.getuid()===0){
    t.skip('running as root; mode 000 does not hide descriptor directories from root. CI runs this as non-root')
    return
  }
  const {spawn}=await import('node:child_process')
  const dir=mkdtempSync(join(tmpdir(),'kitchen-chmod-fd-'))
  const source=sampleVolume(join(dir,'source'))
  const dbPath=join(source.data,'kitchen.sqlite')
  chmodSync(dbPath,0o644)
  const child=spawn(process.execPath,['-e',"const fs=require('node:fs'); const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1]); db.exec('select 1'); fs.writeSync(1,'open\\n'); setInterval(()=>{},1000)",dbPath],{stdio:['ignore','pipe','pipe']})
  const hidden=join(dir,'proc',String(child.pid),'fd')
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('holder did not open')),5000)
      child.stdout.on('data',chunk=>{if(String(chunk).includes('open')){clearTimeout(timer);resolve()}})
      child.on('exit',()=>{clearTimeout(timer);reject(Error('holder exited'))})
    })
    chmodSync(dbPath,0o600)
    assert.ok(databaseHolders(dbPath).holders.includes(String(child.pid)))
    assert.throws(()=>createBackup({dirs:source,dest:join(dir,'seen.hckb'),passphrase}),/not running as root on the host/)
    mkdirSync(hidden,{recursive:true})
    chmodSync(hidden,0)
    const scan=databaseHolders(dbPath,join(dir,'proc'))
    assert.equal(scan.unknown,true)
    assert.deepEqual(scan.holders,[])
  }finally{
    child.kill('SIGKILL')
    try{chmodSync(hidden,0o755)}catch{}
    rmSync(dir,{recursive:true,force:true})
  }
})

test('backup sees a database held only as a mapping with no open descriptor',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-map-files-'))
  const source=sampleVolume(join(dir,'source'))
  const dbPath=join(source.data,'kitchen.sqlite')
  const proc=join(dir,'proc')
  const mapped=join(proc,'8','map_files')
  const mapsOnly=join(dir,'maps-only')
  const blocked=join(proc,'9','map_files')
  try{
    mkdirSync(join(proc,'8','fd'),{recursive:true})
    mkdirSync(mapped,{recursive:true})
    linkSync(dbPath,join(mapped,'7f00-7f01'))
    const hit=databaseHolders(dbPath,proc)
    assert.deepEqual(hit.holders,['8'])
    assert.equal(hit.unknown,false)
    const st=statSync(dbPath)
    mkdirSync(join(mapsOnly,'11','fd'),{recursive:true})
    writeFileSync(join(mapsOnly,'11','maps'),'7f00-7f01 r--s 00000000 00:00 '+st.ino+' '+dbPath+'\n')
    const fallback=databaseHolders(dbPath,mapsOnly)
    assert.deepEqual(fallback.holders,['11'])
    assert.equal(fallback.unknown,false)
    mkdirSync(join(proc,'9','fd'),{recursive:true})
    mkdirSync(blocked,{recursive:true})
    writeFileSync(join(proc,'9','maps'),'')
    if(typeof process.getuid!=='function' || process.getuid()!==0){
      chmodSync(blocked,0)
      chmodSync(join(proc,'9','maps'),0)
      const unseen=databaseHolders(dbPath,proc)
      assert.equal(unseen.unknown,true)
      assert.ok(unseen.holders.includes('8'))
      chmodSync(join(proc,'9','maps'),0o644)
      writeFileSync(join(proc,'9','maps'),'7f00-7f01 r--s 00000000 00:00 '+st.ino+' '+dbPath+'\n')
      const recovered=databaseHolders(dbPath,proc)
      assert.ok(recovered.holders.includes('9'))
    }
    const quiet=join(dir,'quiet')
    mkdirSync(join(quiet,'6','fd'),{recursive:true})
    mkdirSync(join(quiet,'6','map_files'),{recursive:true})
    const clean=databaseHolders(dbPath,quiet)
    assert.equal(clean.unknown,false)
    assert.deepEqual(clean.holders,[])
  }finally{
    try{chmodSync(blocked,0o755)}catch{}
    try{chmodSync(join(proc,'9','maps'),0o644)}catch{}
    rmSync(dir,{recursive:true,force:true})
  }
})

test('backup treats a live mapping with no open descriptor as a holder',async t=>{
  if(process.platform!=='linux'){
    t.skip('memory-mapped holder detection uses Linux /proc')
    return
  }
  const python=spawnSync('python3',['-c','import ctypes,os,sys'],{encoding:'utf8'})
  if(python.status!==0){
    t.skip('python3 with ctypes is required to map a file and close its descriptor')
    return
  }
  const {spawn}=await import('node:child_process')
  const dir=mkdtempSync(join(tmpdir(),'kitchen-mmap-'))
  const source=sampleVolume(join(dir,'source'))
  const dbPath=join(source.data,'kitchen.sqlite')
  const mapper=join(dir,'map-only.py')
  writeFileSync(mapper,[
    'import ctypes, os, sys, time',
    'libc=ctypes.CDLL("libc.so.6", use_errno=True)',
    'libc.mmap.restype=ctypes.c_void_p',
    'path=sys.argv[1]',
    'fd=os.open(path, os.O_RDONLY)',
    'size=os.fstat(fd).st_size or 4096',
    'addr=libc.mmap(None, size, 1, 1, fd, 0)',
    'if not addr or addr==ctypes.c_void_p(-1).value: raise SystemExit("mmap failed")',
    'os.close(fd)',
    'for name in os.listdir("/proc/self/fd"):',
    '    try:',
    '        if os.path.samefile("/proc/self/fd/"+name, path): raise SystemExit("descriptor still open")',
    '    except FileNotFoundError:',
    '        pass',
    '    except OSError:',
    '        pass',
    'sys.stdout.write("mapped\\n")',
    'sys.stdout.flush()',
    'time.sleep(30)'
  ].join('\n'))
  const child=spawn('python3',[mapper,dbPath],{stdio:['ignore','pipe','pipe']})
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('mapper did not start')),5000)
      child.stdout.on('data',chunk=>{if(String(chunk).includes('mapped')){clearTimeout(timer);resolve()}})
      child.stderr.on('data',chunk=>{})
      child.on('exit',code=>{clearTimeout(timer);reject(Error('mapper exited '+code))})
    })
    const seen=databaseHolders(dbPath)
    assert.ok(seen.holders.includes(String(child.pid)),'mapped database was not reported as a holder')
    if(typeof process.geteuid==='function' && process.geteuid()!==0){
      assert.throws(()=>createBackup({dirs:source,dest:join(dir,'mapped.hckb'),passphrase}),/not running as root on the host/)
      const sudo=spawnSync('sudo',['-n','true'],{encoding:'utf8'})
      if(sudo.status===0){
        const asRoot=spawnSync('sudo',['-n','--preserve-env=KITCHEN_BACKUP_PASSPHRASE',process.execPath,'--input-type=module','-e',
          'import {createBackup} from '+JSON.stringify(join(root,'family/backup.js'))+'\ntry{createBackup({dirs:'+JSON.stringify(source)+',dest:'+JSON.stringify(join(dir,'root-mapped.hckb'))+',passphrase:process.env.KITCHEN_BACKUP_PASSPHRASE})}catch(err){console.error(err.message);process.exit(1)}'
        ],{cwd:root,env:{...process.env,KITCHEN_BACKUP_PASSPHRASE:passphrase},encoding:'utf8'})
        if(asRoot.error || asRoot.status===null) throw asRoot.error||Error('sudo did not run')
        if(asRoot.status===0) throw Error('root backup ignored a mapped database\n'+asRoot.stderr)
        assert.match(asRoot.stderr,/still has the database open/)
      }
    }else{
      assert.throws(()=>createBackup({dirs:source,dest:join(dir,'mapped.hckb'),passphrase}),/still has the database open/)
    }
    assert.equal(createBackup({dirs:source,dest:join(dir,'forced.hckb'),passphrase,serviceStopped:true}).counts.members,1)
  }finally{
    child.kill('SIGKILL')
    rmSync(dir,{recursive:true,force:true})
  }
})

test('backup sees a database held only in a thread descriptor table',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-task-fd-'))
  const source=sampleVolume(join(dir,'source'))
  const dbPath=join(source.data,'kitchen.sqlite')
  const proc=join(dir,'proc')
  const threadFd=join(proc,'4','task','9','fd')
  const blocked=join(proc,'5','task','7','fd')
  try{
    mkdirSync(join(proc,'4','fd'),{recursive:true})
    mkdirSync(threadFd,{recursive:true})
    linkSync(dbPath,join(threadFd,'3'))
    const hit=databaseHolders(dbPath,proc)
    assert.deepEqual(hit.holders,['4'])
    assert.equal(hit.unknown,false)
    mkdirSync(join(proc,'5','fd'),{recursive:true})
    mkdirSync(blocked,{recursive:true})
    chmodSync(blocked,0)
    const unseen=databaseHolders(dbPath,proc)
    assert.equal(unseen.unknown,true)
    assert.ok(unseen.holders.includes('4'))
    const quiet=join(dir,'quiet')
    mkdirSync(join(quiet,'6','fd'),{recursive:true})
    const clean=databaseHolders(dbPath,quiet)
    assert.equal(clean.unknown,false)
    assert.deepEqual(clean.holders,[])
  }finally{
    try{chmodSync(blocked,0o755)}catch{}
    rmSync(dir,{recursive:true,force:true})
  }
})

test('restore names the chown command and rejects a different owner',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-owner-'))
  try{
    const source=sampleVolume(join(dir,'source'))
    const archive=join(dir,'kitchen.hckb')
    createBackup({dirs:source,dest:archive,passphrase,serviceStopped:true})
    const empty=layout(join(dir,'empty'))
    assert.throws(()=>restoreBackup({archive,dirs:empty,passphrase,uid:process.getuid()+1,gid:process.getgid()}),/chown -R/)
  }finally{rmSync(dir,{recursive:true,force:true})}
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
  assert.match(docker,/COPY family\/captures\/ \.\/captures\//)
  assert.match(docker,/family\/pin-delivery\.js/)
  assert.match(docker,/family\/rustybee\.js/)
  assert.match(compose,/KITCHEN_CAPTURE_VOLUME:-kitchen_captures\}:\/captures/)
  assert.equal(compose.includes('workerToken'),false)
  assert.equal(docker.includes('workerToken'),false)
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
      const code=rows.slice(start).reverse().find(row=>row.to===email)?.text?.match(/verification code is (\d{6})/)?.[1]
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

test('healthcheck accepts /health only while the server is listening',async t=>{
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
  assert.match(child.logs,/kitchen-captures off/)
  assert.match(child.logs,/kitchen-worker off/)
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
  const captureId='11111111-1111-4111-8111-111111111111'
  const captureBody='synthetic capture\n1/2 cup oats\n'
  writeFileSync(join(dirs.captures,captureId),captureBody,{mode:0o600})
  writeFileSync(join(dirs.captures,captureId+'.part'),'synthetic partial upload\n',{mode:0o600})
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
  assert.equal(after.hashes.files['captures/'+captureId],createHash('sha256').update(captureBody).digest('hex'))
  assert.equal(after.hashes.files['captures/'+captureId+'.part'],before.hashes.files['captures/'+captureId+'.part'])
  assert.equal(after.hashes.files['data/kitchen.sqlite'],before.hashes.files['data/kitchen.sqlite'])
  assert.equal(after.hashes.files['config/kitchen.json'],before.hashes.files['config/kitchen.json'])
  console.log('rollback-mode process '+JSON.stringify({counts:after.counts,hashes:after.hashes}))
})

function containerBin(){
  for(const bin of ['docker','podman']) if(spawnSync(bin,['info'],{encoding:'utf8'}).status===0) return bin
  return ''
}

function runtimeText(bin,args){
  const result=spawnSync(bin,args,{encoding:'utf8',cwd:root,maxBuffer:32*1024*1024})
  if(result.status!==0) throw Error((result.stderr||result.stdout||bin+' failed').slice(-2000))
  return result.stdout
}

async function waitContainer(bin,name,text){
  const deadline=Date.now()+30000
  let logs=''
  while(Date.now()<deadline){
    const result=spawnSync(bin,['logs',name],{encoding:'utf8'})
    logs=(result.stdout||'')+(result.stderr||'')
    if(logs.includes(text)) return logs
    const state=spawnSync(bin,['inspect','-f','{{.State.Status}}',name],{encoding:'utf8'}).stdout.trim()
    if(state==='exited') throw Error('container exited\n'+logs.slice(-2000))
    await new Promise(resolve=>setTimeout(resolve,200))
  }
  throw Error('container timed out\n'+logs.slice(-2000))
}

function imageInventory(bin,tag,dirs){
  const args=['run','--rm']
  if(bin==='podman') args.push('--userns=keep-id')
  args.push(
    '-v',dirs.data+':/data:ro','-v',dirs.originals+':/originals:ro','-v',dirs.manifests+':/manifests:ro',
    '-v',dirs.captures+':/captures:ro','-v',dirs.config+':/config:ro',
    tag,'node','family/backup.js','inventory','--data','/data','--originals','/originals',
    '--manifests','/manifests','--captures','/captures','--config','/config'
  )
  return JSON.parse(runtimeText(bin,args))
}

const containerRuntime=containerBin()
test('container image tag rollback leaves capture data intact',{timeout:900000,skip:containerRuntime?false:'no container runtime'},async t=>{
  const bin=containerRuntime
  const dir=mkdtempSync(join(tmpdir(),'kitchen-image-'))
  const names=[]
  const remove=()=>{for(const name of names) spawnSync(bin,['rm','-f',name],{encoding:'utf8'})}
  t.after(()=>{remove();rmSync(dir,{recursive:true,force:true})})
  for(const rev of ['1','2']){
    const buildArgs=['build']
    if(bin==='podman') buildArgs.push('--format','docker')
    buildArgs.push('-f','family/Dockerfile','--build-arg','IMAGE_REV='+rev,'-t','haven-creek-kitchen:'+(rev==='1'?'previous':'current'),'.')
    const built=spawnSync(bin,buildArgs,{cwd:root,stdio:'inherit'})
    if(built.status!==0) throw Error('image build '+rev+' failed')
  }
  const dirs=layout(dir)
  const mailDir=join(dir,'mail')
  mkdirSync(mailDir,{recursive:true})
  // The image runs as uid 1000. On a rootful daemon that is not the host user, so the mounts must be writable by that uid.
  const mode=spawnSync('chmod',['0777',mailDir,...Object.values(dirs)],{encoding:'utf8'})
  if(mode.status!==0) throw Error(mode.stderr||'chmod failed')
  const configPath=join(dirs.config,'kitchen.json')
  writeFileSync(configPath,JSON.stringify({
    origin:'https://kitchen.example.invalid',database:'/data/kitchen.sqlite',port:3080,
    from:'Farm Kitchen <kitchen@example.invalid>',replyTo:'owner@example.invalid',
    smtp:{transport:'log',file:'/maillog/mail.log'},users,groups
  }),{mode:0o644})
  const mounts=[
    dirs.data+':/data',dirs.originals+':/originals',dirs.manifests+':/manifests',dirs.captures+':/captures',
    configPath+':/run/secrets/kitchen.json:ro',mailDir+':/maillog'
  ]
  function start(tag,name){
    const args=['run','-d','--name',name,'--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--pids-limit','256','-p','127.0.0.1::3080','-e','KITCHEN_BIND=0.0.0.0','--tmpfs','/tmp:mode=1777,size=67108864']
    if(bin==='podman') args.push('--userns=keep-id')
    for(const mount of mounts) args.push('-v',mount)
    args.push(tag)
    names.push(name)
    runtimeText(bin,args)
  }
  const currentName='kitchen-current-'+process.pid
  start('haven-creek-kitchen:current',currentName)
  const currentLogs=await waitContainer(bin,currentName,'kitchen-listening')
  assert.match(currentLogs,/kitchen-image-rev 2/)
  assert.match(currentLogs,/kitchen-captures off/)
  assert.match(currentLogs,/kitchen-worker off/)
  const writer=runtimeText(bin,['exec',currentName,'node','-e',"process.stdout.write(String(require('node:fs').statSync('/data/kitchen.sqlite').uid))"]).trim()
  assert.equal(writer,'1000')
  const volume='kitchen-cap-'+process.pid
  t.after(()=>spawnSync(bin,['volume','rm','-f',volume],{encoding:'utf8'}))
  runtimeText(bin,['volume','create',volume])
  const probeArgs=['run','--rm']
  if(bin==='podman') probeArgs.push('--userns=keep-id')
  probeArgs.push('-v',volume+':/captures','haven-creek-kitchen:current','node','-e',"const fs=require('node:fs'); const st=fs.statSync('/captures'); fs.writeFileSync('/captures/probe.txt','synthetic'); if(st.uid!==1000) process.exit(2); process.stdout.write(String(st.uid))")
  assert.equal(runtimeText(bin,probeArgs).trim(),'1000')
  const port=Number(runtimeText(bin,['port',currentName,'3080']).trim().split(':').pop())
  async function pinVia(name,email,start){
    for(let i=0;i<50;i++){
      const result=spawnSync(bin,['exec',name,'cat','/maillog/mail.log'],{encoding:'utf8'})
      if(result.status===0){
        const rows=result.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line))
        const code=rows.slice(start).reverse().find(row=>row.to===email)?.text?.match(/verification code is (\d{6})/)?.[1]
        if(code) return code
      }
      await new Promise(resolve=>setTimeout(resolve,40))
    }
    throw Error('PIN was not in the container mail log')
  }
  async function signIn(name,hostPort,id){
    const email=id+'@example.invalid'
    const before=spawnSync(bin,['exec',name,'cat','/maillog/mail.log'],{encoding:'utf8'})
    const startAt=before.status===0?before.stdout.split('\n').filter(Boolean).length:0
    assert.equal((await http(hostPort,'/pin',{email})).status,202)
    const code=await pinVia(name,email,startAt)
    const verified=await http(hostPort,'/verify',{email,code})
    assert.equal(verified.status,200)
    const cookie=verified.cookie.split(';')[0]
    const home=await http(hostPort,'/',null,cookie)
    const boot=JSON.parse(home.data.match(/<script id="family-data" type="application\/json">(.+?)<\/script>/)[1])
    return {boot,post:(path,data)=>http(hostPort,path,{guard:boot.guard,...data},cookie)}
  }
  const owner=await signIn(currentName,port,'a')
  const plan={plan:[],weeks:{},pantry:'synthetic-oats',bought:{oats:'1/2 cup'}}
  assert.equal((await owner.post('/plan',{space:'group-house1',rev:0,data:plan})).status,200)
  const captureId='11111111-1111-4111-8111-111111111111'
  const captureBody='synthetic capture\n1/2 cup oats\n'
  writeFileSync(join(dirs.captures,captureId),captureBody,{mode:0o644})
  writeFileSync(join(dirs.captures,captureId+'.part'),'synthetic partial upload\n',{mode:0o644})
  spawnSync(bin,['stop','-t','8',currentName],{encoding:'utf8'})
  const before=imageInventory(bin,'haven-creek-kitchen:current',dirs)
  const previousName='kitchen-previous-'+process.pid
  start('haven-creek-kitchen:previous',previousName)
  const previousLogs=await waitContainer(bin,previousName,'kitchen-listening')
  assert.match(previousLogs,/kitchen-image-rev 1/)
  assert.match(previousLogs,/kitchen-worker off/)
  const previousPort=Number(runtimeText(bin,['port',previousName,'3080']).trim().split(':').pop())
  const again=await signIn(previousName,previousPort,'a')
  assert.equal(again.boot.initial.pantry,'synthetic-oats')
  spawnSync(bin,['stop','-t','8',previousName],{encoding:'utf8'})
  const after=imageInventory(bin,'haven-creek-kitchen:previous',dirs)
  assert.deepEqual(after.counts,before.counts)
  assert.deepEqual(after.hashes,before.hashes)
  assert.equal(after.hashes.files['captures/'+captureId],createHash('sha256').update(captureBody).digest('hex'))
  console.log('rollback-mode '+bin+' '+JSON.stringify({counts:after.counts,hashes:after.hashes}))
})

test('isolated rebuild restores an encrypted backup into an empty volume',{timeout:180000},async ()=>{
  const {proveRestore}=await import('./prove-restore.js')
  const result=await proveRestore({passphrase})
  assert.equal(result.ok,true)
  assert.equal(result.counts.members,3)
  assert.equal(result.counts.plans,2)
  assert.equal(result.counts.drafts,1)
  assert.equal(result.counts.credits,0)
  assert.equal(result.counts.files,6)
  assert.equal(result.hashes.files['captures/11111111-1111-4111-8111-111111111111'],createHash('sha256').update('synthetic capture\n1/2 cup oats\n').digest('hex'))
  assert.equal(result.mode,'scheduled-clean-checkout')
  console.log('restore-proof '+JSON.stringify(result))
})

function scheduleArgs(dirs,target,extra=[]){
  return ['--data',dirs.data,'--originals',dirs.originals,'--manifests',dirs.manifests,'--captures',dirs.captures,'--config',dirs.config,'--target',target,...extra]
}

function scheduleEnv(extra={}){
  const env={...process.env,...extra}
  if(!Object.prototype.hasOwnProperty.call(extra,'KITCHEN_BACKUP_PASSPHRASE') && !extra.KITCHEN_BACKUP_PASSPHRASE_FILE)
    env.KITCHEN_BACKUP_PASSPHRASE=passphrase
  return env
}

test('scheduled backup writes an encrypted archive, rotates retention, and records a pass',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-schedule-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const target=join(dir,'backups')
  mkdirSync(target,{mode:0o700})
  const first=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--retain','2','--service-stopped'])],{cwd:root,env:scheduleEnv(),encoding:'utf8'})
  assert.equal(first.status,0,first.stderr)
  assert.equal(first.stdout.includes(passphrase),false)
  assert.equal(first.stderr.includes(passphrase),false)
  const one=JSON.parse(first.stdout)
  assert.equal(one.ok,true)
  assert.match(one.archive,/^kitchen-\d{8}T\d{9}Z(?:-\d+)?\.hckb$/)
  const second=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--retain','2','--service-stopped'])],{cwd:root,env:scheduleEnv(),encoding:'utf8'})
  assert.equal(second.status,0,second.stderr)
  const third=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--retain','2','--service-stopped'])],{cwd:root,env:scheduleEnv(),encoding:'utf8'})
  assert.equal(third.status,0,third.stderr)
  const archives=readdirSync(target).filter(name=>name.endsWith('.hckb')).sort()
  assert.equal(archives.length,2)
  const status=JSON.parse(readFileSync(join(target,'backup-status.json'),'utf8'))
  assert.equal(status.lastStatus,'pass')
  assert.equal(status.retain,2)
  assert.equal(status.archiveCount,2)
  assert.equal(typeof status.lastBackupAt,'string')
  assert.equal(JSON.stringify(status).includes(passphrase),false)
  assert.equal(JSON.stringify(status).includes(dir),false)
  const empty=layout(join(dir,'empty'))
  const restored=restoreBackup({archive:join(target,archives.at(-1)),dirs:empty,passphrase,uid:process.getuid(),gid:process.getgid()})
  assert.equal(restored.counts.members,1)
  assert.equal(restored.hashes.files['originals/h1/s1.txt'],createHash('sha256').update('synthetic card front\n1/2 cup oats\n').digest('hex'))
})

test('scheduled backup reads the passphrase from a private file and refuses argv secrets',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-passfile-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const target=join(dir,'backups')
  const secret=join(dir,'backup.pass')
  writeFileSync(secret,passphrase+'\n',{mode:0o600})
  chmodSync(secret,0o600)
  const env=scheduleEnv({KITCHEN_BACKUP_PASSPHRASE:undefined,KITCHEN_BACKUP_PASSPHRASE_FILE:secret})
  delete env.KITCHEN_BACKUP_PASSPHRASE
  const ran=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--service-stopped'])],{cwd:root,env,encoding:'utf8'})
  assert.equal(ran.status,0,ran.stderr)
  assert.equal((ran.stdout+ran.stderr).includes(passphrase),false)
  const denied=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--passphrase',passphrase,'--service-stopped'])],{cwd:root,env,encoding:'utf8'})
  assert.notEqual(denied.status,0)
  assert.match(denied.stderr,/Unknown flag --passphrase/)
  assert.equal((denied.stdout+denied.stderr).includes(passphrase),false)
})

test('scheduled backup lock rejects overlap and a live concurrent run',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-lock-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const target=join(dir,'backups')
  mkdirSync(target,{mode:0o700})
  writeFileSync(join(target,'backup.lock'),String(process.pid)+'\n',{mode:0o600})
  const blocked=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--service-stopped'])],{cwd:root,env:scheduleEnv(),encoding:'utf8'})
  assert.notEqual(blocked.status,0)
  assert.match(blocked.stderr,/already running/)
  assert.equal(readdirSync(target).some(name=>name.endsWith('.hckb')),false)
  rmSync(join(target,'backup.lock'))
  const first=spawn(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--service-stopped'])],{cwd:root,env:scheduleEnv(),stdio:['ignore','pipe','pipe']})
  const second=spawn(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--service-stopped'])],{cwd:root,env:scheduleEnv(),stdio:['ignore','pipe','pipe']})
  const results=await Promise.all([first,second].map(child=>new Promise(resolve=>{
    let stdout='',stderr=''
    child.stdout.on('data',chunk=>stdout+=chunk)
    child.stderr.on('data',chunk=>stderr+=chunk)
    child.on('exit',code=>resolve({code,stdout,stderr}))
  })))
  const wins=results.filter(row=>row.code===0)
  const losses=results.filter(row=>row.code!==0)
  assert.equal(wins.length>=1,true)
  if(losses.length) assert.match(losses[0].stderr,/already running/)
  const archives=readdirSync(target).filter(name=>name.endsWith('.hckb'))
  assert.equal(archives.length,wins.length)
  for(const name of archives) assert.equal(statSyncSafe(join(target,name))>16,true)
})

function statSyncSafe(path){
  return readFileSync(path).length
}

test('failed scheduled backup records a sanitized fail status and keeps the last success time',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-sched-fail-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const target=join(dir,'backups')
  const ok=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--service-stopped'])],{cwd:root,env:scheduleEnv(),encoding:'utf8'})
  assert.equal(ok.status,0,ok.stderr)
  const before=JSON.parse(readFileSync(join(target,'backup-status.json'),'utf8'))
  const failed=spawnSync(node,['family/backup-schedule.js','once',...scheduleArgs(source,target,['--service-stopped'])],{cwd:root,env:scheduleEnv({KITCHEN_BACKUP_PASSPHRASE:'short'}),encoding:'utf8'})
  assert.notEqual(failed.status,0)
  assert.equal((failed.stdout+failed.stderr).includes('short'),false)
  const status=JSON.parse(readFileSync(join(target,'backup-status.json'),'utf8'))
  assert.equal(status.lastStatus,'fail')
  assert.equal(status.lastSuccessAt,before.lastSuccessAt)
  assert.equal(typeof status.lastError,'string')
  assert.equal(status.lastError.includes(dir),false)
  assert.equal(status.lastError.includes('short'),false)
})

test('unauthenticated /health stays free of backup internals and admin backup status is gated',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-backup-health-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const statusFile=join(dir,'backup-status.json')
  const {call,login}=await fixture(t,':memory:',{backupStatusFile:statusFile,backupStaleAfterMs:1000})
  const health=await call('/health')
  assert.equal(health.status,200)
  assert.deepEqual(JSON.parse(health.data),{ok:true})
  assert.equal(health.data.includes('lastBackup'),false)
  assert.equal((await call('/admin/backup-status')).status,401)
  const member=await login('b')
  assert.equal((await member.get('/admin/backup-status')).status,403)
  const admin=await login('a')
  const never=JSON.parse((await admin.get('/admin/backup-status')).data)
  assert.equal(never.lastStatus,'never')
  assert.equal(never.stale,true)
  assert.equal(never.lastBackupAt,null)
  writeFileSync(statusFile,JSON.stringify({
    lastStatus:'pass',
    lastBackupAt:new Date().toISOString(),
    lastAttemptAt:new Date().toISOString(),
    lastSuccessAt:new Date().toISOString(),
    retain:7,
    archiveCount:1,
    lastError:null
  })+'\n',{mode:0o600})
  const pass=JSON.parse((await admin.get('/admin/backup-status')).data)
  assert.equal(pass.lastStatus,'pass')
  assert.equal(pass.stale,false)
  assert.equal(pass.retain,7)
  writeFileSync(statusFile,JSON.stringify({
    lastStatus:'fail',
    lastSuccessAt:new Date().toISOString(),
    lastAttemptAt:new Date().toISOString(),
    retain:7,
    archiveCount:1,
    lastError:'Backup failed at '+dir+' passphrase '+passphrase
  })+'\n',{mode:0o600})
  const fail=JSON.parse((await admin.get('/admin/backup-status')).data)
  assert.equal(fail.lastStatus,'fail')
  assert.equal(fail.lastError.includes(dir),false)
  assert.equal(fail.lastError.includes(passphrase),false)
  writeFileSync(statusFile,JSON.stringify({
    lastStatus:'pass',
    lastSuccessAt:new Date(Date.now()-5000).toISOString(),
    lastAttemptAt:new Date(Date.now()-5000).toISOString(),
    retain:7,
    archiveCount:1
  })+'\n',{mode:0o600})
  const stale=JSON.parse((await admin.get('/admin/backup-status')).data)
  assert.equal(stale.stale,true)
  assert.equal(stale.lastStatus,'stale')
})

test('watch mode writes a scheduled archive and stops on SIGTERM',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-watch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=sampleVolume(join(dir,'source'))
  const target=join(dir,'backups')
  const child=spawn(node,['family/backup-schedule.js','watch',...scheduleArgs(source,target,['--retain','2','--interval-ms','1000','--service-stopped'])],{cwd:root,env:scheduleEnv(),stdio:['ignore','pipe','pipe']})
  t.after(()=>{if(child.exitCode==null) child.kill('SIGKILL')})
  const started=Date.now()
  while(Date.now()-started<8000){
    if(existsSync(target) && readdirSync(target).some(name=>name.endsWith('.hckb'))) break
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  child.kill('SIGTERM')
  await once(child,'exit')
  assert.equal(readdirSync(target).some(name=>name.endsWith('.hckb')),true)
  const status=JSON.parse(readFileSync(join(target,'backup-status.json'),'utf8'))
  assert.equal(status.lastStatus,'pass')
})
