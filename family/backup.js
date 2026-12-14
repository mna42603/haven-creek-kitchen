import {createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync} from 'node:crypto'
import {closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve, sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

const MAGIC=Buffer.from('HCKB')
const VERSION=1
const PREFIXES=['data/','originals/','manifests/','config/']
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
  for(const key of ['data','originals','manifests','config']) if(!dirs[key]) throw Error('Missing '+key+' directory')
  const files=[]
  for(const key of ['data','originals','manifests','config']){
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
  for(const key of ['data','originals','manifests','config']){
    const dir=dirs[key]
    if(!dir) throw Error('Missing '+key+' directory')
    if(!existsSync(dir)) continue
    if(!statSync(dir).isDirectory()) throw Error(key+' volume is not a directory')
    if(readdirSync(dir).length) throw Error(key+' volume is not empty')
  }
}

function passphraseKey(passphrase,salt){
  if(typeof passphrase!=='string' || passphrase.length<12) throw Error('Set KITCHEN_BACKUP_PASSPHRASE to at least 12 characters')
  return scryptSync(passphrase,salt,32,SCRYPT)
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

export function createBackup({dirs,dest,passphrase}){
  if(existsSync(dest)) throw Error('Backup destination already exists')
  mkdirSync(dirname(dest),{recursive:true,mode:0o700})
  checkpoint(join(dirs.data,'kitchen.sqlite'))
  const files=[]
  for(const key of ['data','originals','manifests','config']){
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

export function restoreBackup({archive,dirs,passphrase}){
  for(const key of ['data','originals','manifests','config']) mkdirSync(dirs[key],{recursive:true,mode:0o700})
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
    const staged={
      data:join(stage,'data'),
      originals:join(stage,'originals'),
      manifests:join(stage,'manifests'),
      config:join(stage,'config')
    }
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
    return restored
  }finally{
    rmSync(plainPath,{force:true})
    rmSync(stage,{recursive:true,force:true})
  }
}

function flag(argv){
  const out={}
  for(let i=0;i<argv.length;i++){
    const arg=argv[i]
    if(!arg.startsWith('--')) throw Error('Unexpected argument')
    const key=arg.slice(2)
    const value=argv[++i]
    if(!value || value.startsWith('--')) throw Error('Missing value for --'+key)
    out[key]=value
  }
  return out
}

function dirsFrom(args){
  for(const key of ['data','originals','manifests','config']) if(!args[key]) throw Error('Missing --'+key)
  return {data:resolve(args.data),originals:resolve(args.originals),manifests:resolve(args.manifests),config:resolve(args.config)}
}

function main(){
  const [command,...rest]=process.argv.slice(2)
  try{
    const args=flag(rest)
    const dirs=dirsFrom(args)
    if(command==='inventory'){
      process.stdout.write(JSON.stringify(inventory(dirs))+'\n')
      return
    }
    const passphrase=process.env.KITCHEN_BACKUP_PASSPHRASE
    if(command==='backup'){
      if(!args.out) throw Error('Missing --out')
      const report=createBackup({dirs,dest:resolve(args.out),passphrase})
      process.stdout.write(JSON.stringify({ok:true,...report})+'\n')
      return
    }
    if(command==='restore'){
      if(!args.archive) throw Error('Missing --archive')
      const report=restoreBackup({archive:resolve(args.archive),dirs,passphrase})
      process.stdout.write(JSON.stringify({ok:true,...report})+'\n')
      return
    }
    throw Error('Use inventory, backup, or restore')
  }catch(err){
    console.error(err.message||'Backup failed')
    process.exit(1)
  }
}

const invoked=process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href
if(invoked) main()
