import {createHash} from 'node:crypto'
import {closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {readPassphrase, restoreBackup} from './backup.js'

const MAGIC=Buffer.from('HCKB')
const FORMAT=1
const KIND='kitchen-upgrade-baseline'
const VOLUME_KEYS=['data','originals','manifests','captures','config']

// User-data tables in kitchen.sqlite. Keys are hashed; raw emails, names,
// phones, tokens, session keys and guards never enter the manifest.
// Session tables compare non-expired rows. A full clear is the documented
// production restart sign-out; a partial loss still fails.
export const USER_TABLES=[
  {name:'members',keys:['id']},
  {name:'plans',keys:['space']},
  {name:'drafts',keys:['recipe']},
  {name:'credits',keys:['recipe']},
  {name:'captures',keys:['id']},
  {name:'originals',keys:['id']},
  {name:'capture_grants',keys:['capture','reviewer']},
  {name:'capture_jobs',keys:['id']},
  {name:'family_publications',keys:['revision']},
  {name:'review_revisions',keys:['id']},
  {name:'review_events',keys:['revision','capture','actor','at']},
  {name:'review_assignments',keys:['capture']},
  {name:'suite_theme',keys:['space']},
  {name:'suite_theme_history',keys:['space','revision']},
  {name:'sessions',keys:['key'],active:'until',session:true},
  {name:'pilot_sessions',keys:['key'],active:'until',session:true},
  {name:'identity_links',keys:['kitchen_member_id']},
  {name:'identity_directory',keys:['household_id']},
  {name:'identity_session_meta',keys:['key']},
  {name:'identity_revocations',keys:['id']},
  {name:'identity_collisions',keys:['id']},
  {name:'admin_audit_log',keys:['id']}
]

export function hashFile(abs){
  const hash=createHash('sha256')
  const fd=openSync(abs,'r')
  try{
    const buf=Buffer.alloc(64*1024)
    let n
    while((n=readSync(fd,buf,0,buf.length,null))>0) hash.update(buf.subarray(0,n))
  }finally{closeSync(fd)}
  return hash.digest('hex')
}

export function fingerprint(parts){
  return createHash('sha256').update(JSON.stringify(parts.map(value=>value==null?null:String(value)))).digest('hex')
}

function fail(message){
  const err=Error(message)
  err.guard=true
  throw err
}

function isEncryptedBackup(path){
  const size=statSync(path).size
  if(size<4) return false
  const fd=openSync(path,'r')
  const buf=Buffer.alloc(4)
  try{readSync(fd,buf,0,4,0)}finally{closeSync(fd)}
  return buf.equals(MAGIC)
}

function isSqliteBackup(path){
  const size=statSync(path).size
  if(size<16) return false
  const fd=openSync(path,'r')
  const buf=Buffer.alloc(16)
  try{readSync(fd,buf,0,16,0)}finally{closeSync(fd)}
  return buf.subarray(0,15).toString('utf8')==='SQLite format 3'
}

export function integrityCheck(dbPath){
  if(!existsSync(dbPath)) fail('Database is missing: '+dbPath)
  const st=statSync(dbPath)
  if(!st.isFile() || st.size<=0) fail('Database is empty: '+dbPath)
  let db
  try{db=new DatabaseSync(dbPath,{readOnly:true})}
  catch(err){fail('Database could not be opened: '+(err.message||'unreadable'))}
  try{
    const rows=db.prepare('PRAGMA integrity_check').all()
    const result=rows.map(row=>row.integrity_check??Object.values(row)[0]).join('\n')
    if(result!=='ok') fail('PRAGMA integrity_check failed: '+result)
    return 'ok'
  }catch(err){
    if(err.guard) throw err
    fail('PRAGMA integrity_check failed: '+(err.message||'unreadable'))
  }finally{try{db.close()}catch{}}
}

function tableExists(db,name){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
}

function tableColumns(db,name){
  return new Set(db.prepare('PRAGMA table_info('+name+')').all().map(col=>col.name))
}

export function inspectDatabase(dbPath,{now=Date.now()}={}){
  integrityCheck(dbPath)
  const db=new DatabaseSync(dbPath,{readOnly:true})
  try{
    const tables={}
    for(const spec of USER_TABLES){
      if(!tableExists(db,spec.name)){
        tables[spec.name]={present:false,count:0,fingerprints:[],session:!!spec.session}
        continue
      }
      const columns=tableColumns(db,spec.name)
      const keys=spec.keys.filter(key=>columns.has(key))
      if(keys.length!==spec.keys.length) fail('Table '+spec.name+' is missing a tracked key column')
      let sql='SELECT '+keys.join(',')+' FROM '+spec.name
      const args=[]
      if(spec.active){
        if(!columns.has(spec.active)) fail('Table '+spec.name+' is missing '+spec.active)
        sql+=' WHERE '+spec.active+' > ?'
        args.push(now)
      }
      sql+=' ORDER BY '+keys.join(',')
      const rows=db.prepare(sql).all(...args)
      const fingerprints=rows.map(row=>fingerprint(keys.map(key=>row[key]))).sort()
      tables[spec.name]={present:true,count:rows.length,fingerprints,session:!!spec.session}
    }
    return tables
  }finally{db.close()}
}

function emptyVolume(root){
  const dirs={}
  for(const key of VOLUME_KEYS){
    dirs[key]=join(root,key)
    mkdirSync(dirs[key],{recursive:true,mode:0o700})
  }
  return dirs
}

function verifyEncryptedSqlite(archive,passphrase){
  const work=mkdtempSync(join(tmpdir(),'kitchen-upgrade-'))
  try{
    const dirs=emptyVolume(work)
    restoreBackup({archive,dirs,passphrase})
    return integrityCheck(join(dirs.data,'kitchen.sqlite'))
  }finally{rmSync(work,{recursive:true,force:true})}
}

export function verifyBackup(backupPath,{passphrase}={}){
  if(!backupPath) fail('Missing pre-upgrade backup path')
  if(!existsSync(backupPath)) fail('Pre-upgrade backup is missing: '+backupPath)
  const st=statSync(backupPath)
  if(!st.isFile() || st.size<=0) fail('Pre-upgrade backup is empty: '+backupPath)
  const sha256=hashFile(backupPath)
  if(isEncryptedBackup(backupPath)){
    const report={path:backupPath,size:st.size,sha256,format:'hckb',integrity:'skipped-no-passphrase'}
    if(passphrase){
      report.integrity=verifyEncryptedSqlite(backupPath,passphrase)
    }
    return report
  }
  if(!isSqliteBackup(backupPath)) fail('Pre-upgrade backup is neither a plain SQLite file nor an HCKB archive')
  return {path:backupPath,size:st.size,sha256,format:'sqlite',integrity:integrityCheck(backupPath)}
}

export function writeManifestAtomic(path,data){
  mkdirSync(dirname(path),{recursive:true,mode:0o700})
  const text=JSON.stringify(data,null,2)+'\n'
  const partial=path+'.partial'
  const fd=openSync(partial,'w',0o600)
  try{
    writeSync(fd,text)
    fsyncSync(fd)
  }catch(err){
    closeSync(fd)
    rmSync(partial,{force:true})
    throw err
  }
  closeSync(fd)
  renameSync(partial,path)
}

export function readManifest(path){
  if(!existsSync(path)) fail('Baseline manifest is missing: '+path)
  let data
  try{data=JSON.parse(readFileSync(path,'utf8'))}
  catch{fail('Baseline manifest is not valid JSON')}
  if(data?.format!==FORMAT || data?.kind!==KIND || !data.backup || !data.tables) fail('Baseline manifest is not usable')
  return data
}

export function rollbackInstructions(manifest){
  const backup=manifest?.backup||{}
  const path=backup.path||'<pre-upgrade-backup>'
  const digest=backup.sha256||'<sha256>'
  const encrypted=backup.format==='hckb'
  const lines=[
    'Rollback:',
    '1. Stop the upgraded service. For the container: docker compose -f family/compose.yaml stop. Do not use down -v.',
    '2. Move the current data, originals, manifests, captures, and config directories aside. Keep that copy until the restore is verified.',
    '3. Restore the verified pre-upgrade backup at '+path+' (SHA-256 '+digest+').'
  ]
  if(encrypted){
    lines.push('   Create five empty directories, then run:')
    lines.push('   node family/backup.js restore --data /data --originals /originals --manifests /manifests --captures /captures --config /config --archive '+path)
    lines.push('   Set KITCHEN_BACKUP_PASSPHRASE or KITCHEN_BACKUP_PASSPHRASE_FILE for that command only.')
  }else{
    lines.push('   Copy the plain SQLite backup back over kitchen.sqlite after the service is stopped.')
  }
  lines.push('4. Start the previous image or revision against the restored volume.')
  lines.push('5. Re-run inventory and confirm household plans, captures, and originals match the pre-upgrade backup.')
  return lines.join('\n')
}

function passphraseFrom(env=process.env){
  try{return readPassphrase(env)}
  catch(err){
    if(env.KITCHEN_BACKUP_PASSPHRASE || env.KITCHEN_BACKUP_PASSPHRASE_FILE) throw err
    return undefined
  }
}

export function runPre({database,backup,manifest,passphrase,now=Date.now()}={}){
  if(!database) fail('Missing --database')
  if(!backup) fail('Missing --backup')
  if(!manifest) fail('Missing --manifest')
  const dbPath=resolve(database)
  const backupPath=resolve(backup)
  const manifestPath=resolve(manifest)
  const live=integrityCheck(dbPath)
  const backupReport=verifyBackup(backupPath,{passphrase})
  const tables=inspectDatabase(dbPath,{now})
  const baseline={
    format:FORMAT,
    kind:KIND,
    createdAt:new Date(now).toISOString(),
    database:{path:dbPath,integrity:live},
    backup:backupReport,
    tables
  }
  writeManifestAtomic(manifestPath,baseline)
  return {ok:true,mode:'pre',manifest:manifestPath,backup:backupReport,tables:Object.fromEntries(Object.entries(tables).map(([name,row])=>[name,{present:row.present,count:row.count}]))}
}

function missingFingerprints(pre,post){
  const have=new Set(post)
  return pre.filter(id=>!have.has(id))
}

export function compareTables(preTables,postTables){
  const failures=[]
  const notes=[]
  const names=new Set([...Object.keys(preTables||{}),...Object.keys(postTables||{})])
  for(const name of names){
    const pre=preTables[name]||{present:false,count:0,fingerprints:[],session:false}
    const post=postTables[name]||{present:false,count:0,fingerprints:[],session:false}
    if(pre.present && !post.present){
      failures.push(name+' table is missing after upgrade')
      continue
    }
    if(!pre.present) continue
    if(pre.session){
      if(post.count===0 && pre.count>0){
        notes.push(name+': active sessions cleared (restart sign-out); pre='+pre.count+' post=0')
        continue
      }
      if(post.count<pre.count) failures.push(name+' active session count shrunk: pre='+pre.count+' post='+post.count)
      const missing=missingFingerprints(pre.fingerprints,post.fingerprints)
      if(missing.length) failures.push(name+' lost '+missing.length+' active session fingerprint(s): '+missing.join(','))
      continue
    }
    if(post.count<pre.count) failures.push(name+' row count shrunk: pre='+pre.count+' post='+post.count)
    const missing=missingFingerprints(pre.fingerprints,post.fingerprints)
    if(missing.length) failures.push(name+' lost '+missing.length+' key fingerprint(s): '+missing.join(','))
  }
  return {failures,notes}
}

export function runPost({database,backup,manifest,passphrase,now=Date.now()}={}){
  if(!database) fail('Missing --database')
  if(!manifest) fail('Missing --manifest')
  const dbPath=resolve(database)
  const manifestPath=resolve(manifest)
  const baseline=readManifest(manifestPath)
  const backupPath=resolve(backup||baseline.backup.path)
  const failures=[]
  try{integrityCheck(dbPath)}
  catch(err){failures.push(err.message)}
  let backupReport
  try{
    backupReport=verifyBackup(backupPath,{passphrase})
    if(backupReport.sha256!==baseline.backup.sha256) failures.push('Pre-upgrade backup SHA-256 changed: expected '+baseline.backup.sha256+' got '+backupReport.sha256)
    if(backupReport.size!==baseline.backup.size) failures.push('Pre-upgrade backup size changed: expected '+baseline.backup.size+' got '+backupReport.size)
    if(baseline.backup.format==='sqlite' && backupReport.integrity!=='ok') failures.push('Pre-upgrade SQLite backup failed integrity_check')
  }catch(err){failures.push(err.message)}
  let postTables={}
  try{postTables=inspectDatabase(dbPath,{now})}
  catch(err){if(!failures.includes(err.message)) failures.push(err.message)}
  const compared=compareTables(baseline.tables,postTables)
  failures.push(...compared.failures)
  if(failures.length){
    const err=Error('Upgrade guard failed:\n- '+failures.join('\n- ')+'\n\n'+rollbackInstructions(baseline))
    err.guard=true
    err.failures=failures
    err.rollback=rollbackInstructions(baseline)
    throw err
  }
  return {
    ok:true,
    mode:'post',
    backup:{path:backupPath,sha256:backupReport.sha256,size:backupReport.size,format:backupReport.format,integrity:backupReport.integrity},
    notes:compared.notes,
    tables:Object.fromEntries(Object.entries(postTables).map(([name,row])=>[name,{present:row.present,count:row.count}]))
  }
}

const FLAGS=new Set(['database','backup','manifest'])
function usage(){
  return 'Usage: node family/upgrade-guard.js pre|post --database FILE --backup FILE --manifest FILE\nEncrypted .hckb backups use KITCHEN_BACKUP_PASSPHRASE or KITCHEN_BACKUP_PASSPHRASE_FILE for decrypt and integrity_check.'
}
function flag(argv){
  const out={}
  for(let i=0;i<argv.length;i++){
    const arg=argv[i]
    if(!arg.startsWith('--')) throw Error('Unexpected argument\n'+usage())
    const key=arg.slice(2)
    if(!FLAGS.has(key)) throw Error('Unknown flag --'+key+'\n'+usage())
    const value=argv[i+1]
    if(!value || value.startsWith('--')) throw Error('Missing value for --'+key+'\n'+usage())
    out[key]=value
    i++
  }
  return out
}

function main(){
  const [command,...rest]=process.argv.slice(2)
  try{
    const args=flag(rest)
    const passphrase=passphraseFrom()
    if(command==='pre'){
      const report=runPre({database:args.database,backup:args.backup,manifest:args.manifest,passphrase})
      process.stdout.write(JSON.stringify(report)+'\n')
      return
    }
    if(command==='post'){
      const report=runPost({database:args.database,backup:args.backup,manifest:args.manifest,passphrase})
      process.stdout.write('Upgrade guard passed. User data is intact.\n')
      process.stdout.write(JSON.stringify(report)+'\n')
      return
    }
    throw Error('Use pre or post\n'+usage())
  }catch(err){
    console.error(err.message||'Upgrade guard failed')
    process.exit(1)
  }
}

const invoked=process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href
if(invoked) main()
