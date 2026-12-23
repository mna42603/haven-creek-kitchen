import {closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeSync} from 'node:fs'
import {basename, join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createBackup, readPassphrase} from './backup.js'
import {sanitizeError, statusFileName, writeBackupStatus} from './backup-status.js'

const VOLUME_KEYS=['data','originals','manifests','captures','config']
const ARCHIVE_RE=/^kitchen-\d{8}T\d{9}Z(?:-\d+)?\.hckb$/
const LOCK_NAME='backup.lock'
const DEFAULT_RETAIN=7
const DEFAULT_INTERVAL_MS=24*60*60*1000
const MIN_INTERVAL_MS=1000

function usage(){
  return 'Usage: node family/backup-schedule.js once|watch|status --data D --originals O --manifests M --captures C --config C --target DIR [--retain N] [--interval-ms N] [--stale-after-ms N] [--status-file FILE] [--service-stopped]'
}

const FLAGS=new Set(['data','originals','manifests','captures','config','target','retain','interval-ms','stale-after-ms','status-file','service-stopped'])

function flag(argv){
  const out={}
  for(let i=0;i<argv.length;i++){
    const arg=argv[i]
    if(!arg.startsWith('--')) throw Error('Unexpected argument\n'+usage())
    const key=arg.slice(2)
    if(!FLAGS.has(key)) throw Error('Unknown flag --'+key+'\n'+usage())
    if(key==='service-stopped'){out[key]=true;continue}
    const value=argv[i+1]
    if(!value || value.startsWith('--')) throw Error('Missing value for --'+key+'\n'+usage())
    out[key]=value
    i++
  }
  return out
}

function dirsFrom(args){
  for(const key of VOLUME_KEYS) if(!args[key]) throw Error('Missing --'+key)
  return Object.fromEntries(VOLUME_KEYS.map(key=>[key,resolve(args[key])]))
}

function positiveInt(value,fallback,label,{min=1}={}){
  if(value===undefined || value===null || value==='') return fallback
  const n=Number(value)
  if(!Number.isInteger(n) || n<min) throw Error(label+' must be an integer of at least '+min)
  return n
}

function alive(pid){
  if(!Number.isInteger(pid) || pid<=0) return false
  try{process.kill(pid,0);return true}catch(err){return err.code==='EPERM'}
}

function readLockPid(lockPath){
  try{
    const text=readFileSync(lockPath,'utf8').trim()
    if(!/^\d+$/.test(text)) return null
    return Number(text)
  }catch{
    return null
  }
}

export function acquireLock(lockPath){
  mkdirSync(resolve(lockPath,'..'),{recursive:true,mode:0o700})
  for(let attempt=0;attempt<2;attempt++){
    try{
      const fd=openSync(lockPath,'wx',0o600)
      try{
        writeSync(fd,String(process.pid)+'\n')
        fsyncSync(fd)
      }catch(err){
        closeSync(fd)
        rmSync(lockPath,{force:true})
        throw err
      }
      return fd
    }catch(err){
      if(err.code!=='EEXIST') throw err
      const pid=readLockPid(lockPath)
      if(pid && alive(pid)) throw Error('Backup already running')
      try{unlinkSync(lockPath)}catch(unlinkErr){
        if(unlinkErr.code!=='ENOENT') throw Error('Backup already running')
      }
    }
  }
  throw Error('Backup already running')
}

export function releaseLock(fd,lockPath){
  try{if(fd!=null) closeSync(fd)}catch{}
  try{
    const pid=readLockPid(lockPath)
    if(pid===process.pid) unlinkSync(lockPath)
  }catch{}
}

function stampName(now=new Date()){
  return 'kitchen-'+now.toISOString().replace(/[-:]/g,'').replace('.','')
}

function uniqueArchive(target,now=new Date()){
  const stem=stampName(now)
  let dest=join(target,stem+'.hckb')
  let n=2
  while(existsSync(dest) || existsSync(dest+'.partial')){
    dest=join(target,stem+'-'+n+'.hckb')
    n++
  }
  return dest
}

export function listArchives(target){
  if(!existsSync(target)) return []
  return readdirSync(target,{withFileTypes:true})
    .filter(entry=>entry.isFile() && ARCHIVE_RE.test(entry.name))
    .map(entry=>entry.name)
    .sort()
}

export function rotateArchives(target,retain){
  const names=listArchives(target)
  const extra=names.length-retain
  if(extra<=0) return names
  for(const name of names.slice(0,extra)){
    const abs=join(target,name)
    const st=statSync(abs)
    if(!st.isFile()) continue
    rmSync(abs,{force:true})
  }
  return listArchives(target)
}

function clearStalePartials(target){
  if(!existsSync(target)) return
  for(const entry of readdirSync(target,{withFileTypes:true})){
    if(!entry.isFile()) continue
    if(entry.name.endsWith('.hckb.partial') || entry.name===statusFileName()+'.partial'){
      rmSync(join(target,entry.name),{force:true})
    }
  }
}

function currentStatus(target,statusPath,fields){
  const archives=listArchives(target)
  return {
    configured:true,
    lastStatus:fields.lastStatus,
    lastBackupAt:fields.lastSuccessAt||null,
    lastAttemptAt:fields.lastAttemptAt,
    lastSuccessAt:fields.lastSuccessAt||null,
    stale:fields.lastStatus!=='pass',
    retain:fields.retain,
    intervalMs:fields.intervalMs,
    staleAfterMs:fields.staleAfterMs,
    archiveCount:archives.length,
    lastError:fields.lastError||null
  }
}

function previousSuccess(statusPath){
  if(!existsSync(statusPath)) return {lastSuccessAt:null}
  try{
    const raw=JSON.parse(readFileSync(statusPath,'utf8'))
    return {lastSuccessAt:typeof raw.lastSuccessAt==='string'?raw.lastSuccessAt:(typeof raw.lastBackupAt==='string'?raw.lastBackupAt:null)}
  }catch{
    return {lastSuccessAt:null}
  }
}

export function runScheduledBackup({
  dirs,target,passphrase,retain=DEFAULT_RETAIN,intervalMs=DEFAULT_INTERVAL_MS,staleAfterMs,
  statusFile,serviceStopped=false,now=()=>new Date(),procRoot='/proc'
}={}){
  if(!target) throw Error('Missing backup target')
  const destDir=resolve(target)
  mkdirSync(destDir,{recursive:true,mode:0o700})
  const statusPath=resolve(statusFile||join(destDir,statusFileName()))
  const lockPath=join(destDir,LOCK_NAME)
  const keep=positiveInt(retain,DEFAULT_RETAIN,'retain')
  const interval=positiveInt(intervalMs,DEFAULT_INTERVAL_MS,'interval-ms',{min:MIN_INTERVAL_MS})
  const staleAfter=positiveInt(staleAfterMs,interval*2,'stale-after-ms',{min:MIN_INTERVAL_MS})
  const secrets=[passphrase].filter(Boolean)
  let fd
  const attempted=now()
  fd=acquireLock(lockPath)
  try{
    clearStalePartials(destDir)
    const dest=uniqueArchive(destDir,attempted)
    const report=createBackup({dirs,dest,passphrase,serviceStopped,procRoot})
    const kept=rotateArchives(destDir,keep)
    const finished=now().toISOString()
    const status=currentStatus(destDir,statusPath,{
      lastStatus:'pass',
      lastAttemptAt:finished,
      lastSuccessAt:finished,
      retain:keep,
      intervalMs:interval,
      staleAfterMs:staleAfter,
      lastError:null
    })
    writeBackupStatus(statusPath,status)
    return {ok:true,archive:basename(dest),counts:report.counts,hashes:report.hashes,retain:keep,archiveCount:kept.length,status}
  }catch(err){
    const previous=previousSuccess(statusPath)
    const failedAt=now().toISOString()
    const status=currentStatus(destDir,statusPath,{
      lastStatus:'fail',
      lastAttemptAt:failedAt,
      lastSuccessAt:previous.lastSuccessAt,
      retain:keep,
      intervalMs:interval,
      staleAfterMs:staleAfter,
      lastError:sanitizeError(err.message||'Backup failed',secrets)
    })
    try{writeBackupStatus(statusPath,status)}catch{}
    const wrapped=Error(status.lastError)
    wrapped.status=status
    throw wrapped
  }finally{
    releaseLock(fd,lockPath)
  }
}

function sleep(ms){
  return new Promise(resolve=>setTimeout(resolve,ms))
}

async function watchLoop(options){
  let stopped=false
  const stop=()=>{stopped=true}
  process.on('SIGTERM',stop)
  process.on('SIGINT',stop)
  while(!stopped){
    try{
      const result=runScheduledBackup(options)
      process.stdout.write(JSON.stringify({ok:true,archive:result.archive,archiveCount:result.archiveCount,retain:result.retain})+'\n')
    }catch(err){
      process.stderr.write((err.message||'Backup failed')+'\n')
    }
    const wait=positiveInt(options.intervalMs,DEFAULT_INTERVAL_MS,'interval-ms',{min:MIN_INTERVAL_MS})
    const until=Date.now()+wait
    while(!stopped && Date.now()<until) await sleep(Math.min(250,until-Date.now()))
  }
}

function optionsFrom(args){
  const passphrase=readPassphrase()
  return {
    dirs:dirsFrom(args),
    target:args.target,
    passphrase,
    retain:args.retain,
    intervalMs:args['interval-ms'],
    staleAfterMs:args['stale-after-ms'],
    statusFile:args['status-file'],
    serviceStopped:args['service-stopped']===true
  }
}

async function main(){
  const [command,...rest]=process.argv.slice(2)
  try{
    if(!['once','watch','status'].includes(command)) throw Error('Use once, watch, or status\n'+usage())
    const args=flag(rest)
    if(command==='status'){
      const {readBackupStatus}=await import('./backup-status.js')
      const target=args.target?resolve(args.target):null
      const statusPath=resolve(args['status-file']|| (target?join(target,statusFileName()):''))
      if(!statusPath) throw Error('Missing --target or --status-file')
      process.stdout.write(JSON.stringify(readBackupStatus(statusPath,{staleAfterMs:args['stale-after-ms']?Number(args['stale-after-ms']):undefined}))+'\n')
      return
    }
    if(!args.target) throw Error('Missing --target')
    const options=optionsFrom(args)
    if(command==='once'){
      const result=runScheduledBackup(options)
      process.stdout.write(JSON.stringify({ok:true,archive:result.archive,counts:result.counts,hashes:result.hashes,retain:result.retain,archiveCount:result.archiveCount})+'\n')
      return
    }
    await watchLoop(options)
  }catch(err){
    console.error(err.message||'Backup failed')
    process.exit(1)
  }
}

const invoked=process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href
if(invoked) main()
