import {existsSync, fsyncSync, openSync, closeSync, readFileSync, renameSync, rmSync, writeSync} from 'node:fs'
import {dirname} from 'node:path'

const STATUS_NAME='backup-status.json'
const MAX_ERROR=180

export function statusFileName(){
  return STATUS_NAME
}

export function sanitizeError(message,secrets=[]){
  let text=String(message||'Backup failed')
  for(const secret of secrets){
    if(typeof secret==='string' && secret) text=text.split(secret).join('[redacted]')
  }
  text=text.replace(/[A-Za-z]:\\[^\s"'\\]+(?:\\[^\s"'\\]+)*/g,'[path]')
  text=text.replace(/\/(?:[^/\s"']+\/)*[^/\s"']+/g,'[path]')
  text=text.replace(/\b(?:KITCHEN_BACKUP_PASSPHRASE(?:_FILE)?|passphrase)\b(?:\s*[=:]\s*|\s+)\S+/gi,'[redacted]')
  text=text.replace(/\s+/g,' ').trim()
  if(!text) text='Backup failed'
  return text.slice(0,MAX_ERROR)
}

function asIso(value){
  if(typeof value!=='string' || !value) return null
  const ms=Date.parse(value)
  return Number.isFinite(ms)?new Date(ms).toISOString():null
}

function asCount(value){
  return Number.isInteger(value) && value>=0 ? value : null
}

export function emptyStatus({retain=null,intervalMs=null,staleAfterMs=null}={}){
  return {
    configured:true,
    lastStatus:'never',
    lastBackupAt:null,
    lastAttemptAt:null,
    lastSuccessAt:null,
    stale:true,
    retain:asCount(retain),
    intervalMs:asCount(intervalMs),
    staleAfterMs:asCount(staleAfterMs),
    archiveCount:0,
    lastError:null
  }
}

export function publicBackupStatus(raw,{now=Date.now(),configured=true,staleAfterMs}={}){
  if(!configured){
    return {
      configured:false,
      lastStatus:'unconfigured',
      lastBackupAt:null,
      lastAttemptAt:null,
      lastSuccessAt:null,
      stale:false,
      retain:null,
      archiveCount:null,
      lastError:null
    }
  }
  if(!raw || typeof raw!=='object' || Array.isArray(raw)) return emptyStatus({staleAfterMs})
  const lastSuccessAt=asIso(raw.lastSuccessAt)||asIso(raw.lastBackupAt)
  const lastAttemptAt=asIso(raw.lastAttemptAt)||lastSuccessAt
  const lastStatus=raw.lastStatus==='pass'||raw.lastStatus==='fail'||raw.lastStatus==='never'?raw.lastStatus:(lastSuccessAt?'pass':'never')
  const limit=asCount(staleAfterMs)??asCount(raw.staleAfterMs)??(asCount(raw.intervalMs)?raw.intervalMs*2:48*60*60*1000)
  const stamp=lastSuccessAt?Date.parse(lastSuccessAt):NaN
  const stale=lastStatus==='never' || !Number.isFinite(stamp) || (now-stamp)>limit
  return {
    configured:true,
    lastStatus:stale && lastStatus==='pass'?'stale':lastStatus,
    lastBackupAt:lastSuccessAt,
    lastAttemptAt,
    lastSuccessAt,
    stale,
    retain:asCount(raw.retain),
    archiveCount:asCount(raw.archiveCount)??0,
    lastError:lastStatus==='fail'?sanitizeError(raw.lastError||'Backup failed'):null
  }
}

export function readBackupStatus(path,{now=Date.now(),configured=true,staleAfterMs}={}){
  if(!configured) return publicBackupStatus(null,{now,configured:false})
  if(!path || !existsSync(path)) return publicBackupStatus(null,{now,configured:true,staleAfterMs})
  try{
    const raw=JSON.parse(readFileSync(path,'utf8'))
    return publicBackupStatus(raw,{now,configured:true,staleAfterMs})
  }catch{
    return publicBackupStatus({lastStatus:'fail',lastError:'Backup status is unreadable'},{now,configured:true,staleAfterMs})
  }
}

export function writeBackupStatus(path,status){
  const body=JSON.stringify(status)+'\n'
  const partial=path+'.partial'
  mkdirParent(path)
  const fd=openSync(partial,'w',0o600)
  try{
    writeSync(fd,body)
    fsyncSync(fd)
  }catch(err){
    closeSync(fd)
    rmSync(partial,{force:true})
    throw err
  }
  closeSync(fd)
  renameSync(partial,path)
}

function mkdirParent(path){
  const dir=dirname(path)
  if(!existsSync(dir)) throw Error('Backup status directory is missing')
}
