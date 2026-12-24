import {createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, isAbsolute, join, resolve, sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

const MAGIC=Buffer.from('HCKB')
const VERSION=1
const VOLUME_KEYS=['data','originals','manifests','captures','config']
const PREFIXES=VOLUME_KEYS.map(key=>key+'/')
const TABLES=[['members','id'],['plans','space'],['drafts','recipe'],['credits','recipe']]
const SCRYPT={N:16384,r:8,p:1,maxmem:64*1024*1024}

export function checkpoint(dbPath){
  const db=new DatabaseSync(dbPath)
  try{db.exec('PRAGMA wal_checkpoint(TRUNCATE)')}finally{db.close()}
}

function walk(dir,prefix){
  if(!existsSync(dir)) return []
  const out=[]
  for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(entry.name==='.' || entry.name==='..') continue
    const abs=join(dir,entry.name)
    const rel=prefix+entry.name
    if(entry.isSymbolicLink()) throw Error('Refusing to archive a symlink')
    if(entry.isDirectory()) out.push(...walk(abs,rel+'/'))
    else if(entry.isFile()) out.push({rel,abs,size:statSync(abs).size})
    else throw Error('Unsupported file in the backup set')
  }
  return out
}

function hashFile(abs){
  const hash=createHash('sha256')
  const fd=openSync(abs,'r')
  try{
    const buf=Buffer.alloc(64*1024)
    let n
    while((n=readSync(fd,buf,0,buf.length,null))>0) hash.update(buf.subarray(0,n))
  }finally{closeSync(fd)}
  return hash.digest('hex')
}

function canonical(rows){
  return JSON.stringify(rows.map(row=>{
    const out={}
    for(const key of Object.keys(row).sort()) out[key]=row[key]
    return out
  }))
}

function tableReport(dbPath){
  const db=new DatabaseSync(dbPath,{readOnly:true})
  try{
    const tables={}
    for(const [name,pk] of TABLES){
      const rows=db.prepare(`SELECT * FROM ${name} ORDER BY ${pk}`).all()
      tables[name]={count:rows.length,sha256:createHash('sha256').update(canonical(rows)).digest('hex')}
    }
    const schema=db.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all()
    return {tables,schema:createHash('sha256').update(canonical(schema)).digest('hex')}
  }finally{db.close()}
}

export function inventory(dirs){
  for(const key of VOLUME_KEYS) if(!dirs[key]) throw Error('Missing '+key+' directory')
  const files=[]
  for(const key of VOLUME_KEYS){
    for(const file of walk(dirs[key],key+'/')) files.push({path:file.rel,size:file.size,sha256:hashFile(file.abs)})
  }
  if(!files.some(file=>file.path==='data/kitchen.sqlite')) throw Error('Database missing from data directory')
  const report=tableReport(join(dirs.data,'kitchen.sqlite'))
  return {
    counts:{
      files:files.length,
      members:report.tables.members.count,
      plans:report.tables.plans.count,
      drafts:report.tables.drafts.count,
      credits:report.tables.credits.count
    },
    hashes:{
      files:Object.fromEntries(files.map(file=>[file.path,file.sha256])),
      tables:Object.fromEntries(Object.entries(report.tables).map(([name,row])=>[name,row.sha256])),
      schema:report.schema
    }
  }
}

export function assertEmpty(dirs){
  for(const key of VOLUME_KEYS){
    const dir=dirs[key]
    if(!dir) throw Error('Missing '+key+' directory')
    if(!existsSync(dir)) continue
    if(!statSync(dir).isDirectory()) throw Error(key+' volume is not a directory')
    if(readdirSync(dir).length) throw Error(key+' volume is not empty')
  }
}

function passphraseKey(passphrase,salt){
  if(typeof passphrase!=='string' || passphrase.length<12) throw Error('Set KITCHEN_BACKUP_PASSPHRASE or KITCHEN_BACKUP_PASSPHRASE_FILE to at least 12 characters')
  return scryptSync(passphrase,salt,32,SCRYPT)
}

export function readPassphrase(env=process.env){
  const file=env.KITCHEN_BACKUP_PASSPHRASE_FILE
  const inline=env.KITCHEN_BACKUP_PASSPHRASE
  if(file && inline) throw Error('Set only one of KITCHEN_BACKUP_PASSPHRASE or KITCHEN_BACKUP_PASSPHRASE_FILE')
  if(file){
    if(typeof file!=='string' || !isAbsolute(file)) throw Error('KITCHEN_BACKUP_PASSPHRASE_FILE must be an absolute path')
    let st
    try{st=statSync(file)}catch{throw Error('Passphrase file is missing')}
    if(!st.isFile()) throw Error('Passphrase file is not a regular file')
    if(process.platform!=='win32' && (st.mode & 0o077)) throw Error('Passphrase file must not be readable by group or others')
    const text=readFileSync(file,'utf8').replace(/^\uFEFF/,'').replace(/\r?\n$/,'')
    if(text.length<12) throw Error('Set KITCHEN_BACKUP_PASSPHRASE or KITCHEN_BACKUP_PASSPHRASE_FILE to at least 12 characters')
    return text
  }
  return inline
}

function safeRel(value){
  if(typeof value!=='string' || value.includes('\\') || value.includes('\0')) throw Error('Bad archive path')
  const norm=value.replace(/\/+/g,'/').replace(/^\.\//,'')
  if(norm.startsWith('/') || norm.split('/').includes('..') || norm.endsWith('/')) throw Error('Bad archive path')
  if(!PREFIXES.some(prefix=>norm.startsWith(prefix))) throw Error('Archive path is outside the backup set')
  return norm
}

function contained(root,rel){
  const abs=resolve(root,rel)
  const base=resolve(root)+sep
  if(abs!==resolve(root) && !abs.startsWith(base)) throw Error('Archive path escapes the volume')
  return abs
}

function fileIds(path){
  const ids=new Set()
  for(const suffix of ['','-wal','-shm']){
    const candidate=path+suffix
    if(!existsSync(candidate)) continue
    const st=statSync(candidate)
    ids.add(st.dev+':'+st.ino)
  }
  return ids
}

const ROOT_REQUIRED='This backup is not running as root on the host, so it cannot tell whether the service still has the database open. Re-run with sudo, or stop the service and pass --service-stopped only after it has stopped.'
const PROC_UNREADABLE='Some process information could not be read, so it is unknown whether the service still has the database open. Re-run as root with sudo on the host, or stop the service and pass --service-stopped only after it has stopped.'
const denied=code=>code==='EACCES' || code==='EPERM'
const gone=code=>code==='ENOENT' || code==='ESRCH'

function readProcText(path){
  try{return readFileSync(path,'utf8')}catch{return null}
}

function parseUidMap(text){
  if(typeof text!=='string' || text.includes('\0')) return null
  const lines=text.split('\n').map(line=>line.trim()).filter(Boolean)
  if(!lines.length) return null
  const rows=[]
  for(const line of lines){
    const fields=line.split(/\s+/)
    if(fields.length!==3 || fields.some(field=>!/^(0|[1-9][0-9]*)$/.test(field))) return null
    rows.push(fields)
  }
  return rows
}

// euid 0 inside a user namespace is not root over /proc. CapEff there
// includes CAP_SYS_PTRACE locally and is not the initial namespace's set,
// so it is not consulted. That capability belongs only to a process in
// the initial user namespace, whose uid_map is the single identity extent
// 0 0 4294967295. Any other map fails both alternatives. A child given
// that exact extent also passes the map clause; writing it takes privilege
// in the parent. A uid_map that cannot be read or parsed is neither
// condition and fails closed.
export function hasInitialProcAccess(procRoot='/proc'){
  const rows=parseUidMap(readProcText(join(procRoot,'self','uid_map')))
  if(!rows || rows.length!==1) return false
  return rows[0][0]==='0' && rows[0][1]==='0' && rows[0][2]==='4294967295'
}

// stat() of a /proc fd entry follows the open file, including across a bind mount.
// A thread can keep its own descriptor table after unshare(CLONE_FILES), so the
// scan covers /proc/<pid>/fd and /proc/<pid>/task/<tid>/fd. One unreadable
// directory or link marks that process unknown. A process that vanishes
// (ENOENT or ESRCH) is not a holder.
function scanFdDirectory(fdDir,pid,targets,holders,unknown){
  if(holders.includes(pid)) return
  let fds
  try{fds=readdirSync(fdDir)}catch(err){
    if(denied(err.code)) unknown.add(pid)
    else if(!gone(err.code)) throw err
    return
  }
  for(const fd of fds){
    try{
      const st=statSync(join(fdDir,fd))
      if(targets.has(st.dev+':'+st.ino)){holders.push(pid);return}
    }catch(err){
      if(denied(err.code)){unknown.add(pid);return}
      if(!gone(err.code)) throw err
    }
  }
}

function targetInodes(targets){
  const inodes=new Set()
  for(const id of targets) inodes.add(id.slice(id.indexOf(':')+1))
  return inodes
}

// A mapping with no open descriptor still holds the file: close() does not
// unmap it, and a shared mapping can keep reading or writing. SQLite and
// node:sqlite normally keep the fd open, but the live check still treats a
// mapped database, wal, or shm file as a holder. /proc/<pid>/map_files is
// scanned by device and inode, the same way descriptors are. Listing or
// stating map_files needs ptrace permission, so a denied or absent
// map_files falls back to /proc/<pid>/maps. An unreadable maps marks the
// process unknown.
function scanMappedFiles(pid,procRoot,targets,holders,unknown){
  if(holders.includes(pid)) return
  const mapDir=join(procRoot,pid,'map_files')
  let entries
  try{entries=readdirSync(mapDir)}catch(err){
    if(denied(err.code) || gone(err.code)){
      if(gone(err.code) && !existsSync(join(procRoot,pid))) return
      scanMapsFile(pid,procRoot,targets,holders,unknown)
      return
    }
    throw err
  }
  for(const name of entries){
    try{
      const st=statSync(join(mapDir,name))
      if(targets.has(st.dev+':'+st.ino)){holders.push(pid);return}
    }catch(err){
      if(denied(err.code)){
        scanMapsFile(pid,procRoot,targets,holders,unknown)
        return
      }
      if(!gone(err.code)) throw err
    }
  }
}

function scanMapsFile(pid,procRoot,targets,holders,unknown){
  if(holders.includes(pid)) return
  const text=readProcText(join(procRoot,pid,'maps'))
  if(text===null){
    try{statSync(join(procRoot,pid,'maps'))}catch(err){
      if(denied(err.code)) unknown.add(pid)
      else if(!gone(err.code)) throw err
      return
    }
    unknown.add(pid)
    return
  }
  const inodes=targetInodes(targets)
  for(const line of text.split('\n')){
    const match=/^[0-9a-f]+-[0-9a-f]+\s+\S+\s+\S+\s+\S+\s+(\d+)(?:\s+(.*))?$/i.exec(line)
    if(!match || match[1]==='0') continue
    const inode=match[1]
    const mapped=(match[2]||'').replace(/ \(deleted\)$/,'')
    if(mapped && mapped[0]==='/'){
      try{
        const st=statSync(mapped)
        if(targets.has(st.dev+':'+st.ino)){holders.push(pid);return}
        continue
      }catch(err){
        if(denied(err.code)){unknown.add(pid);return}
        if(!gone(err.code) && err.code!=='ENOTDIR') throw err
      }
    }
    if(inodes.has(inode)){holders.push(pid);return}
  }
}

export function databaseHolders(dbPath, procRoot='/proc'){
  const targets=fileIds(dbPath)
  if(!existsSync(dbPath)) return {holders:[],unknown:false}
  let pids
  try{pids=readdirSync(procRoot)}catch(err){
    if(err.code==='ENOENT' || err.code==='EACCES' || err.code==='EPERM' || err.code==='ENOTDIR') return {holders:[],unknown:true}
    throw err
  }
  const holders=[]
  const unknown=new Set()
  for(const pid of pids){
    if(!/^\d+$/.test(pid) || pid===String(process.pid)) continue
    scanFdDirectory(join(procRoot,pid,'fd'),pid,targets,holders,unknown)
    scanMappedFiles(pid,procRoot,targets,holders,unknown)
    const taskRoot=join(procRoot,pid,'task')
    let tasks
    try{tasks=readdirSync(taskRoot)}catch(err){
      if(denied(err.code)) unknown.add(pid)
      else if(!gone(err.code)) throw err
      continue
    }
    for(const tid of tasks){
      if(!/^\d+$/.test(tid)) continue
      scanFdDirectory(join(taskRoot,tid,'fd'),pid,targets,holders,unknown)
      if(holders.includes(pid)) break
    }
  }
  return {holders,unknown:unknown.size>0}
}

function activeLease(dbPath){
  const db=new DatabaseSync(dbPath,{readOnly:true})
  try{
    const table=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='capture_jobs'").get()
    if(!table) return false
    return !!db.prepare("SELECT 1 FROM capture_jobs WHERE state='leased' AND expires>?").get(Date.now())
  }finally{db.close()}
}

export function assertServiceQuiet(dirs,{serviceStopped=false,procRoot='/proc'}={}){
  if(serviceStopped) return
  if(typeof process.geteuid==='function' && process.geteuid()!==0) throw Error(ROOT_REQUIRED)
  if(!hasInitialProcAccess(procRoot)) throw Error(ROOT_REQUIRED)
  const dbPath=join(dirs.data,'kitchen.sqlite')
  if(!existsSync(dbPath)) return
  const scan=databaseHolders(dbPath,procRoot)
  if(scan.holders.length) throw Error('The service still has the database open (pid '+scan.holders.join(', ')+'). Stop it, or pass --service-stopped only after it has stopped.')
  if(activeLease(dbPath)) throw Error('A recognition lease is still active. Stop leasing and wait for it to expire, or pass --service-stopped only after the service has stopped.')
  if(scan.unknown) throw Error(PROC_UNREADABLE)
}

export function chownCommand(dirs,uid,gid){
  return 'chown -R '+uid+':'+gid+' '+VOLUME_KEYS.map(key=>dirs[key]).join(' ')
}

function mismatches(dirs,uid,gid){
  const bad=[]
  for(const key of VOLUME_KEYS){
    const dir=dirs[key]
    const own=path=>statSync(path).uid===uid && statSync(path).gid===gid
    if(!own(dir)) bad.push(dir)
    for(const file of walk(dir,key+'/')) if(!own(file.abs)) bad.push(file.abs)
  }
  return bad
}

export function enforceOwnership(dirs,uid,gid){
  const command=chownCommand(dirs,uid,gid)
  const euid=typeof process.getuid==='function'?process.getuid():uid
  if(euid===0 && mismatches(dirs,uid,gid).length){
    const result=spawnSync('chown',['-R',uid+':'+gid,...VOLUME_KEYS.map(key=>dirs[key])],{encoding:'utf8'})
    if(result.status!==0) throw Error((result.stderr||'chown failed')+'\nRun: '+command)
  }
  if(mismatches(dirs,uid,gid).length) throw Error('Restored paths are not owned by '+uid+':'+gid+'. The files are already restored. Do not retry restore. Run: '+command+' Then re-run verification with: node family/backup.js verify-owner')
  return command
}

export function createBackup({dirs,dest,passphrase,serviceStopped=false,procRoot='/proc'}){
  assertServiceQuiet(dirs,{serviceStopped,procRoot})
  if(existsSync(dest)) throw Error('Backup destination already exists')
  mkdirSync(dirname(dest),{recursive:true,mode:0o700})
  checkpoint(join(dirs.data,'kitchen.sqlite'))
  const files=[]
  for(const key of VOLUME_KEYS){
    for(const file of walk(dirs[key],key+'/')) files.push({...file,sha256:hashFile(file.abs)})
  }
  const report=inventory(dirs)
  for(const file of files) if(report.hashes.files[file.rel]!==file.sha256) throw Error('Backup inventory changed while reading')
  const header={format:1,files:files.map(file=>({path:file.rel,size:file.size,sha256:file.sha256})),inventory:report}
  const headerBytes=Buffer.from(JSON.stringify(header))
  const salt=randomBytes(16)
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',passphraseKey(passphrase,salt),iv)
  const partial=dest+'.partial'
  const fd=openSync(partial,'w',0o600)
  try{
    writeSync(fd,MAGIC)
    writeSync(fd,Buffer.from([VERSION]))
    writeSync(fd,salt)
    writeSync(fd,iv)
    const writeEnc=buf=>{const out=cipher.update(buf); if(out.length) writeSync(fd,out)}
    const len=Buffer.alloc(4)
    len.writeUInt32BE(headerBytes.length)
    writeEnc(len)
    writeEnc(headerBytes)
    const buf=Buffer.alloc(64*1024)
    for(const file of files){
      const inFd=openSync(file.abs,'r')
      try{
        let n
        while((n=readSync(inFd,buf,0,buf.length,null))>0) writeEnc(buf.subarray(0,n))
      }finally{closeSync(inFd)}
    }
    const tail=cipher.final()
    if(tail.length) writeSync(fd,tail)
    writeSync(fd,cipher.getAuthTag())
    fsyncSync(fd)
  }catch(err){
    closeSync(fd)
    rmSync(partial,{force:true})
    throw err
  }
  closeSync(fd)
  renameSync(partial,dest)
  return report
}

function readFull(fd,buf,position){
  let off=0
  while(off<buf.length){
    const n=readSync(fd,buf,off,buf.length-off,position+off)
    if(n<=0) throw Error('Truncated backup')
    off+=n
  }
}

function decryptArchive(archive,passphrase){
  const size=statSync(archive).size
  const prefixLen=4+1+16+12
  if(size<prefixLen+16+4) throw Error('Truncated backup')
  const fd=openSync(archive,'r')
  const prefix=Buffer.alloc(prefixLen)
  const tag=Buffer.alloc(16)
  try{
    readFull(fd,prefix,0)
    readFull(fd,tag,size-16)
  }finally{closeSync(fd)}
  if(!prefix.subarray(0,4).equals(MAGIC) || prefix[4]!==VERSION) throw Error('Unrecognized backup')
  const salt=prefix.subarray(5,21)
  const iv=prefix.subarray(21,33)
  const decipher=createDecipheriv('aes-256-gcm',passphraseKey(passphrase,salt),iv)
  decipher.setAuthTag(tag)
  const inFd=openSync(archive,'r')
  const plainPath=join(tmpdir(),'kitchen-plain-'+randomBytes(8).toString('hex'))
  const outFd=openSync(plainPath,'w',0o600)
  try{
    const buf=Buffer.alloc(64*1024)
    let pos=prefixLen
    let remaining=size-prefixLen-16
    while(remaining>0){
      const n=readSync(inFd,buf,0,Math.min(buf.length,remaining),pos)
      if(n<=0) throw Error('Truncated backup')
      pos+=n
      remaining-=n
      const plain=decipher.update(buf.subarray(0,n))
      if(plain.length) writeSync(outFd,plain)
    }
    const tail=decipher.final()
    if(tail.length) writeSync(outFd,tail)
    fsyncSync(outFd)
  }catch(err){
    closeSync(outFd)
    rmSync(plainPath,{force:true})
    throw err
  }finally{closeSync(inFd)}
  closeSync(outFd)
  return plainPath
}

export function restoreBackup({archive,dirs,passphrase,uid,gid}={}){
  for(const key of VOLUME_KEYS) mkdirSync(dirs[key],{recursive:true,mode:0o700})
  assertEmpty(dirs)
  const plainPath=decryptArchive(archive,passphrase)
  const stage=join(tmpdir(),'kitchen-stage-'+randomBytes(8).toString('hex'))
  mkdirSync(stage,{mode:0o700})
  try{
    const fd=openSync(plainPath,'r')
    let header
    try{
      const lenBuf=Buffer.alloc(4)
      readFull(fd,lenBuf,0)
      const len=lenBuf.readUInt32BE()
      if(len<2 || len>1_000_000) throw Error('Backup header is not usable')
      const headerBuf=Buffer.alloc(len)
      readFull(fd,headerBuf,4)
      header=JSON.parse(headerBuf.toString('utf8'))
      if(header.format!==1 || !Array.isArray(header.files)) throw Error('Backup header is not usable')
      let pos=4+len
      const seen=new Set()
      for(const file of header.files){
        const rel=safeRel(file.path)
        if(seen.has(rel) || !Number.isInteger(file.size) || file.size<0 || file.size>512*1024*1024) throw Error('Bad archive entry')
        seen.add(rel)
        const abs=contained(stage,rel)
        mkdirSync(dirname(abs),{recursive:true,mode:0o700})
        const out=openSync(abs,'w',0o600)
        const hash=createHash('sha256')
        try{
          let left=file.size
          const buf=Buffer.alloc(64*1024)
          while(left>0){
            const n=readSync(fd,buf,0,Math.min(buf.length,left),pos)
            if(n<=0) throw Error('Truncated backup')
            hash.update(buf.subarray(0,n))
            writeSync(out,buf.subarray(0,n))
            pos+=n
            left-=n
          }
        }finally{closeSync(out)}
        if(hash.digest('hex')!==file.sha256) throw Error('Backup entry hash mismatch')
      }
    }finally{closeSync(fd)}
    const staged=Object.fromEntries(VOLUME_KEYS.map(key=>[key,join(stage,key)]))
    for(const key of Object.keys(staged)) mkdirSync(staged[key],{recursive:true,mode:0o700})
    const got=inventory(staged)
    if(JSON.stringify(got)!==JSON.stringify(header.inventory)) throw Error('Restored inventory does not match the backup')
    for(const file of header.files){
      const rel=safeRel(file.path)
      const from=contained(stage,rel)
      const top=rel.slice(0,rel.indexOf('/'))
      const abs=contained(dirs[top],rel.slice(top.length+1))
      mkdirSync(dirname(abs),{recursive:true,mode:0o700})
      const bytes=readFileSync(from)
      const out=openSync(abs,'w',0o600)
      try{writeSync(out,bytes);fsyncSync(out)}finally{closeSync(out)}
    }
    const restored=inventory(dirs)
    if(JSON.stringify(restored)!==JSON.stringify(header.inventory)) throw Error('Volume inventory does not match the backup')
    const ownerUid=uid??(typeof process.getuid==='function'?process.getuid():1000)
    const ownerGid=gid??(typeof process.getgid==='function'?process.getgid():ownerUid)
    restored.chown=enforceOwnership(dirs,ownerUid,ownerGid)
    return restored
  }finally{
    rmSync(plainPath,{force:true})
    rmSync(stage,{recursive:true,force:true})
  }
}

const FLAGS=new Set(['data','originals','manifests','captures','config','out','archive','service-stopped'])
function usage(){
  return 'Usage: node family/backup.js inventory|backup|restore|verify-owner --data D --originals O --manifests M --captures C --config C [--out FILE|--archive FILE]\nbackup only: [--service-stopped]'
}
function flag(argv,command){
  const out={}
  for(let i=0;i<argv.length;i++){
    const arg=argv[i]
    if(!arg.startsWith('--')) throw Error('Unexpected argument\n'+usage())
    const key=arg.slice(2)
    if(!FLAGS.has(key) || (key==='service-stopped' && command!=='backup')) throw Error('Unknown flag --'+key+'\n'+usage())
    const value=argv[i+1]
    if(!value || value.startsWith('--')) out[key]=true
    else {out[key]=value;i++}
  }
  return out
}

function dirsFrom(args){
  for(const key of VOLUME_KEYS) if(!args[key]) throw Error('Missing --'+key)
  return Object.fromEntries(VOLUME_KEYS.map(key=>[key,resolve(args[key])]))
}

function main(){
  const [command,...rest]=process.argv.slice(2)
  try{
    const args=flag(rest,command)
    const dirs=dirsFrom(args)
    const uid=Number(process.env.KITCHEN_UID??1000)
    const gid=Number(process.env.KITCHEN_GID??uid)
    if(!Number.isInteger(uid) || !Number.isInteger(gid)) throw Error('KITCHEN_UID and KITCHEN_GID must be integers')
    if(command==='inventory' || command==='verify-owner'){
      if(command==='verify-owner'){
        const commandText=enforceOwnership(dirs,uid,gid)
        process.stderr.write(commandText+'\n')
        process.stdout.write(JSON.stringify({ok:true,chown:commandText})+'\n')
        return
      }
      process.stdout.write(JSON.stringify(inventory(dirs))+'\n')
      return
    }
    const passphrase=readPassphrase()
    if(command==='backup'){
      if(!args.out) throw Error('Missing --out')
      const report=createBackup({dirs,dest:resolve(args.out),passphrase,serviceStopped:args['service-stopped']===true})
      process.stdout.write(JSON.stringify({ok:true,...report})+'\n')
      return
    }
    if(command==='restore'){
      if(!args.archive) throw Error('Missing --archive')
      const report=restoreBackup({archive:resolve(args.archive),dirs,passphrase,uid,gid})
      process.stderr.write(report.chown+'\n')
      process.stdout.write(JSON.stringify({ok:true,...report})+'\n')
      return
    }
    throw Error('Use inventory, backup, restore, or verify-owner\n'+usage())
  }catch(err){
    console.error(err.message||'Backup failed')
    process.exit(1)
  }
}

const invoked=process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href
if(invoked) main()
