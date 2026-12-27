import {spawn, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {request} from 'node:http'
import {pathToFileURL, fileURLToPath} from 'node:url'

const repoRoot=join(dirname(fileURLToPath(import.meta.url)),'..')
const required=['family/start.js','family/server.js','family/backup.js','family/backup-schedule.js','family/backup-status.js','family/upgrade-guard.js','family/healthcheck.js','family/package.json','family/package-lock.json','family/pin-mail.js','family/pin-delivery.js','family/phone.js','family/rustybee.js','family/login.js','family/login.html','family/webmail.js','family/identity/contract.js','family/identity/service.js','family/identity/client.js','family/suite/config.js','family/suite/html.js','family/suite/status.js','family/suite/theme.js','family/suite/nav.js','family/suite/recipe.js','family/suite/display.html','family/suite/display.js','family/suite/display.css','family/suite/theme.css','family/suite/theme-client.js','family/suite/suite-rail.css','family/suite/suite-rail.js','family/suite/suite-card.css','family/suite/suite-card.js','family/captures/store.js','family/captures/cleanup.js','family/captures/jobs.js','family/captures/result.js','family/captures/recipe.js','family/captures/progress.js','family/captures/access.js']

function materialize(root,dest){
  mkdirSync(dest,{recursive:true})
  const git=spawnSync('git',['archive','--format=tar','HEAD'],{cwd:root,maxBuffer:256*1024*1024})
  if(git.status!==0) throw Error(git.stderr?.toString()||'git archive failed')
  const extract=spawnSync('tar',['-x','-C',dest],{input:git.stdout,maxBuffer:256*1024*1024})
  if(extract.status!==0) throw Error(extract.stderr?.toString()||'extract failed')
  for(const rel of required){
    const from=join(root,rel)
    if(!existsSync(from)) throw Error('Missing '+rel)
    mkdirSync(dirname(join(dest,rel)),{recursive:true})
    cpSync(from,join(dest,rel))
  }
}

function layout(root){
  const dirs={data:join(root,'data'),originals:join(root,'originals'),manifests:join(root,'manifests'),captures:join(root,'captures'),config:join(root,'config')}
  for(const dir of Object.values(dirs)) mkdirSync(dir,{recursive:true,mode:0o700})
  return dirs
}

function freePort(){
  return new Promise((resolve,reject)=>{
    const server=createServer()
    server.on('error',reject)
    server.listen(0,'127.0.0.1',()=>{
      const {port}=server.address()
      server.close(()=>resolve(port))
    })
  })
}

function writeConfig(dirs,port,mail){
  const config={
    origin:'https://kitchen.example.invalid',
    database:join(dirs.data,'kitchen.sqlite'),
    port,
    from:'Farm Kitchen <kitchen@example.invalid>',
    replyTo:'owner@example.invalid',
    smtp:{transport:'log',file:mail},
    users:[
      {id:'a',name:'Member A',email:'a@example.invalid',admin:true},
      {id:'b',name:'Member B',email:'b@example.invalid'},
      {id:'e',name:'Member E',email:'e@example.invalid'}
    ],
    groups:[
      {id:'house1',name:'Household 1',members:['a','b']},
      {id:'house2',name:'Household 2',members:['e']}
    ]
  }
  writeFileSync(join(dirs.config,'kitchen.json'),JSON.stringify(config),{mode:0o600})
  return config
}

function startServer(checkout,configPath,rev){
  const child=spawn(process.execPath,['family/start.js'],{
    cwd:checkout,
    env:{...process.env,KITCHEN_CONFIG:configPath,KITCHEN_BIND:'127.0.0.1',KITCHEN_IMAGE_REV:rev},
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

function stopServer(child){
  return new Promise(resolve=>{
    if(!child || child.exitCode!=null) return resolve()
    const timer=setTimeout(()=>{if(child.exitCode==null) child.kill('SIGKILL')},3000)
    child.once('exit',()=>{clearTimeout(timer);resolve()})
    child.kill('SIGTERM')
  })
}

function call(port,path,body,cookie=''){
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

function mailRows(mail){
  if(!existsSync(mail)) return []
  const text=readFileSync(mail,'utf8')
  const lines=text.split('\n')
  // A concurrent append can leave the last line incomplete. Keep only finished rows.
  if(!text.endsWith('\n')) lines.pop()
  const rows=[]
  for(const line of lines){
    if(!line) continue
    try{rows.push(JSON.parse(line))}catch{/* wait for the writer to finish the line */}
  }
  return rows
}

function logLines(mail){
  return mailRows(mail).length
}

async function pinFor(mail,email,start){
  for(let i=0;i<50;i++){
    const rows=mailRows(mail)
    const row=rows.slice(start).reverse().find(item=>item.to===email)
    const code=row?.text?.match(/verification code is (\d{6})/)?.[1]
    if(code) return code
    await new Promise(resolve=>setTimeout(resolve,20))
  }
  throw Error('PIN was not written to the local mail log')
}

async function login(port,mail,id){
  const email=id+'@example.invalid'
  const start=logLines(mail)
  const sent=await call(port,'/pin',{email})
  if(sent.status!==202) throw Error('PIN request failed')
  const code=await pinFor(mail,email,start)
  const verified=await call(port,'/verify',{email,code})
  if(verified.status!==200) throw Error('PIN verify failed')
  const cookie=verified.cookie.split(';')[0]
  const home=await call(port,'/',null,cookie)
  const boot=JSON.parse(home.data.match(/<script id="family-data" type="application\/json">(.+?)<\/script>/)[1])
  return {boot,post:(path,data)=>call(port,path,{guard:boot.guard,...data},cookie),get:path=>call(port,path,null,cookie)}
}

function writeCaptures(dirs){
  const committed='synthetic capture\n1/2 cup oats\n'
  const partial='synthetic partial upload\n'
  const id='11111111-1111-4111-8111-111111111111'
  writeFileSync(join(dirs.captures,id),committed,{mode:0o600})
  writeFileSync(join(dirs.captures,id+'.part'),partial,{mode:0o600})
  return {
    [id]:createHash('sha256').update(committed).digest('hex'),
    [id+'.part']:createHash('sha256').update(partial).digest('hex')
  }
}

function writeOriginals(dirs){
  const body='synthetic card front\n1/2 cup oats\n'
  const file=join(dirs.originals,'h1','s1.txt')
  mkdirSync(dirname(file),{recursive:true,mode:0o700})
  writeFileSync(file,body,{mode:0o600})
  const sha256=createHash('sha256').update(body).digest('hex')
  writeFileSync(join(dirs.manifests,'h1.json'),JSON.stringify({source:'s1',sha256,bytes:Buffer.byteLength(body)})+'\n',{mode:0o600})
  return sha256
}

function runCli(checkout,scriptName,args,passphrase,{asRoot=false}={}){
  const env={...process.env,KITCHEN_BACKUP_PASSPHRASE:passphrase,KITCHEN_UID:String(process.getuid()),KITCHEN_GID:String(process.getgid())}
  const script=join(checkout,'family',scriptName)
  const root=asRoot && process.getuid()!==0
  const result=root
    ? spawnSync('sudo',['-n','--preserve-env=KITCHEN_BACKUP_PASSPHRASE,KITCHEN_UID,KITCHEN_GID',process.execPath,script,...args],{cwd:checkout,env,encoding:'utf8'})
    : spawnSync(process.execPath,[script,...args],{cwd:checkout,env,encoding:'utf8'})
  if(result.status!==0) throw Error(result.stderr||result.stdout||'backup command failed')
  return JSON.parse(result.stdout)
}

async function seed(port,mail){
  const owner=await login(port,mail,'a')
  const plan={plan:[],weeks:{},pantry:'synthetic-oats',bought:{oats:'1/2 cup'}}
  const saved=await owner.post('/plan',{space:'group-house1',rev:0,data:plan})
  if(saved.status!==200) throw Error('Household 1 plan was not saved')
  const draft=await owner.post('/draft',{
    recipe:'local-11111111-1111-4111-8111-111111111111',
    after:{title:'Synthetic oats',ingredients:'1/2 cup oats',directions:'Stir',notes:'fixture',yield:'2',attribution:'Fixture',family:'',story:''}
  })
  if(draft.status!==201) throw Error('Synthetic draft was not saved')
  const other=await login(port,mail,'e')
  const otherPlan={plan:[],weeks:{},pantry:'synthetic-barley',bought:{}}
  const otherSaved=await other.post('/plan',{space:'group-house2',rev:0,data:otherPlan})
  if(otherSaved.status!==200) throw Error('Household 2 plan was not saved')
  const denied=await other.post('/plan',{space:'group-house1',rev:1,data:otherPlan})
  if(denied.status!==403) throw Error('Household 2 could write Household 1')
  const hidden=await other.get('/')
  if(hidden.data.includes('synthetic-oats')) throw Error('Household 2 could read Household 1')
  return {house1:plan.pantry,house2:otherPlan.pantry}
}

async function confirm(port,mail,expected){
  const owner=await login(port,mail,'a')
  if(owner.boot.initial.pantry!==expected.house1) throw Error('Restored Household 1 plan does not match')
  const other=await login(port,mail,'e')
  if(other.boot.initial.pantry!==expected.house2) throw Error('Restored Household 2 plan does not match')
  const denied=await other.post('/plan',{space:'group-house1',rev:1,data:{plan:[],weeks:{},pantry:'nope',bought:{}}})
  if(denied.status!==403) throw Error('Restored service allowed a cross-household write')
  const hidden=await other.get('/')
  if(hidden.data.includes('synthetic-oats')) throw Error('Restored service leaked Household 1')
  const missing=await owner.get('/originals/h1/s1.txt')
  if(missing.status!==404) throw Error('Original bytes were exposed on the web root')
}

export async function proveRestore({passphrase=process.env.KITCHEN_BACKUP_PASSPHRASE}={}){
  if(!passphrase) throw Error('Set KITCHEN_BACKUP_PASSPHRASE')
  const work=mkdtempSync(join(tmpdir(),'kitchen-prove-'))
  const children=[]
  try{
    const checkout=join(work,'checkout')
    materialize(repoRoot,checkout)
    const install=spawnSync('npm',['ci','--omit=dev','--ignore-scripts'],{cwd:join(checkout,'family'),encoding:'utf8'})
    if(install.status!==0) throw Error(install.stderr||'npm ci failed')
    const dirs=layout(join(work,'volume'))
    const port=await freePort()
    const mail=join(work,'mail.log')
    writeConfig(dirs,port,mail)
    const configPath=join(dirs.config,'kitchen.json')
    const first=startServer(checkout,configPath,'2')
    children.push(first)
    await waitFor(first,'kitchen-listening')
    if(!first.logs.includes('kitchen-mail log')) throw Error('Entrypoint did not use the local mail log')
    const expected=await seed(port,mail)
    const original=writeOriginals(dirs)
    const captures=writeCaptures(dirs)
    if(!first.logs.includes('kitchen-captures off') || !first.logs.includes('kitchen-worker off')) throw Error('Capture storage or the worker was enabled')
    await stopServer(first)
    const backupDir=join(work,'backups')
    mkdirSync(backupDir,{recursive:true,mode:0o700})
    // Root can open the database, and a non-root process cannot read root
    // descriptor directories, so the live check has to run as root. This does
    // not pass --service-stopped. The archive comes from the scheduled runner.
    const backed=runCli(checkout,'backup-schedule.js',[
      'once','--data',dirs.data,'--originals',dirs.originals,'--manifests',dirs.manifests,'--captures',dirs.captures,'--config',dirs.config,'--target',backupDir,'--retain','3'
    ],passphrase,{asRoot:true})
    const archive=join(backupDir,backed.archive)
    if(!backed.archive || !existsSync(archive)) throw Error('Scheduled backup did not write an archive')
    if(process.getuid()!==0){
      const owned=spawnSync('sudo',['-n','chown','-R',process.getuid()+':'+process.getgid(),backupDir],{encoding:'utf8'})
      if(owned.status!==0) throw Error(owned.stderr||'Could not return the archive to the operator')
    }
    const status=JSON.parse(readFileSync(join(backupDir,'backup-status.json'),'utf8'))
    if(status.lastStatus!=='pass' || !status.lastBackupAt) throw Error('Scheduled backup status was not a pass')
    for(const dir of Object.values(dirs)){
      rmSync(dir,{recursive:true,force:true})
      mkdirSync(dir,{mode:0o700})
    }
    for(const dir of Object.values(dirs)) if(readdirSync(dir).length) throw Error('Volume was not empty before restore')
    const restored=runCli(checkout,'backup.js',[
      'restore','--data',dirs.data,'--originals',dirs.originals,'--manifests',dirs.manifests,'--captures',dirs.captures,'--config',dirs.config,'--archive',archive
    ],passphrase)
    if(JSON.stringify({counts:backed.counts,hashes:backed.hashes})!==JSON.stringify({counts:restored.counts,hashes:restored.hashes})) throw Error('Restore counts or hashes differ')
    if(!String(restored.chown).startsWith('chown -R '+process.getuid()+':'+process.getgid())) throw Error('Restore did not print the chown command')
    for(const dir of Object.values(dirs)) if(!restored.chown.includes(dir)) throw Error('Chown command is missing a restored path')
    if(restored.hashes.files['originals/h1/s1.txt']!==original) throw Error('Original hash mismatch')
    for(const [name,sha] of Object.entries(captures)) if(restored.hashes.files['captures/'+name]!==sha) throw Error('Capture hash mismatch')
    const second=startServer(checkout,configPath,'1')
    children.push(second)
    await waitFor(second,'kitchen-image-rev 1')
    await waitFor(second,'kitchen-listening')
    await confirm(port,mail,expected)
    await stopServer(second)
    return {ok:true,counts:restored.counts,hashes:restored.hashes,archiveBytes:statSync(archive).size,mode:'scheduled-clean-checkout'}
  }finally{
    await Promise.all(children.map(stopServer))
    rmSync(work,{recursive:true,force:true})
  }
}

async function main(){
  const result=await proveRestore()
  process.stdout.write(JSON.stringify(result,null,2)+'\n')
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(err=>{console.error(err.message||'Restore proof failed');process.exit(1)})
}
