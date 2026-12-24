import {privateRoot,writePrivate,readPrivate,PRIVATE_CAPTURE} from './access.js'
import {createHash, randomUUID} from 'node:crypto'
import {renameSync, existsSync, realpathSync, unlinkSync, openSync, closeSync, fsyncSync, lstatSync} from 'node:fs'
import {isAbsolute, join, relative, resolve, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {jobQueue} from './jobs.js'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const key = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value)
const max = 12*1024*1024
const fail = status => { throw Object.assign(new Error('Capture request failed'), {status}) }

function detect(data) {
  const starts = hex => data.subarray(0,hex.length/2).toString('hex') === hex
  if (starts('ffd8ff') && data.subarray(-2).toString('hex')==='ffd9') return 'image/jpeg'
  if (starts('89504e470d0a1a0a') && data.includes(Buffer.from('IEND'))) return 'image/png'
  if (starts('52494646') && data.toString('latin1',8,12)==='WEBP' && data.readUInt32LE(4)+8===data.length) return 'image/webp'
  if (starts('255044462d') && data.includes(Buffer.from('%%EOF'))) return 'application/pdf'
  if (starts('504b0304') && data.includes(Buffer.from('word/document.xml')) &&
      data.includes(Buffer.from('[Content_Types].xml'))) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (data.length && !data.includes(0)) {
    try { new TextDecoder('utf8',{fatal:true}).decode(data); return 'text/plain' } catch {}
  }
  fail(415)
}

function validate(pages,sources) {
  if (!Array.isArray(pages) || pages.length>512) fail(400)
  const seen = new Set()
  return pages.map(p=>{
    if (!p || !key(p.id) || seen.has(p.id) || !sources.some(s=>s.id===p.sourceId)) fail(400)
    seen.add(p.id)
    const {id,sourceId,index=0,side='unspecified',rotation=0,crop=[0,0,1,1],supersedes=null}=p
    if (!Number.isSafeInteger(index) || index<0 || !['front','back','unspecified'].includes(side) ||
        ![0,90,180,270].includes(rotation) || !Array.isArray(crop) || crop.length!==4 ||
        !crop.every(n=>Number.isFinite(n)&&n>=0) || !crop[2] || !crop[3] ||
        crop[0]+crop[2]>1 || crop[1]+crop[3]>1 || (supersedes!==null && !key(supersedes))) fail(400)
    return {id,sourceId,index,side,rotation,crop,supersedes}
  })
}

export function captureStore(db, directory, now=Date.now, onResult, options={}) {
  if (!isAbsolute(directory)) throw Error('Absolute private volume required')
  privateRoot(directory)
  const root=realpathSync(directory)
  const rel=relative(realpathSync(fileURLToPath(new URL('../../',import.meta.url))),root)
  if (!isAbsolute(rel) && !rel.startsWith('..'+sep)) throw Error('Store captures outside site')
  const sql=q=>db.prepare(q)
  db.exec(`
    CREATE TABLE IF NOT EXISTS captures(
      id TEXT PRIMARY KEY, owner TEXT, home TEXT, created INTEGER, updated INTEGER,
      version INTEGER, pages TEXT, text TEXT, fields TEXT DEFAULT '{}',
      client TEXT, UNIQUE(owner,home,client));
    CREATE TABLE IF NOT EXISTS originals(
      id TEXT PRIMARY KEY, capture TEXT, client TEXT, name TEXT, type TEXT,
      size INTEGER, sha256 TEXT, ready INTEGER, UNIQUE(capture, client));
    CREATE TABLE IF NOT EXISTS capture_grants(
      capture TEXT, reviewer TEXT, expires INTEGER, PRIMARY KEY(capture, reviewer));
    CREATE TRIGGER IF NOT EXISTS revoke_capture_access AFTER UPDATE OF active ON members
      WHEN NEW.active=0 BEGIN
        DELETE FROM capture_grants WHERE reviewer=NEW.id OR capture IN
          (SELECT id FROM captures WHERE owner=NEW.id);
      END;
  `)
  function privateFile(file) {
    try {
      const stat=lstatSync(file)
      if (stat.isSymbolicLink() || !stat.isFile()) throw Error(PRIVATE_CAPTURE)
      return true
    } catch (err) {
      if (err.code==='ENOENT') return false
      throw err
    }
  }
  function checked(row,file=join(root,row.id)) {
    privateRoot(root)
    if (!privateFile(file)) fail(503)
    const bytes=readPrivate(file)
    if (bytes.length!==row.size || digest(bytes)!==row.sha256) fail(503)
    return bytes
  }
  // Commit intent before writing. A single service instance owns the volume.
  function recover(row) {
    privateRoot(root)
    const file=join(root,row.id), stage=file+'.part'
    if (!privateFile(file)) {
      if (!privateFile(stage) || digest(readPrivate(stage))!==row.sha256) {
        if (privateFile(stage)) unlinkSync(stage)
        sql('DELETE FROM originals WHERE id=? AND ready=0').run(row.id)
        return
      }
      renameSync(stage,file)
    }
    checked(row)
    // Persist the rename before SQLite confirms the upload on the Linux NAS.
    if (process.platform!=='win32') {
      const fd=openSync(root,'r')
      try { fsyncSync(fd) } finally { closeSync(fd) }
    }
    sql('UPDATE originals SET ready=1 WHERE id=?').run(row.id)
    return true
  }
  for (const row of sql('SELECT * FROM originals WHERE ready=0').all()) recover(row)
  function verify() {
    privateRoot(root)
    for (const row of sql('SELECT * FROM originals').iterate()) checked(row)
  }
  function upload(id,client,type,name,bytes) {
    const sha256=digest(bytes)
    let row=sql('SELECT * FROM originals WHERE capture=? AND client=?').get(id,client)
    if (row && !row.ready) {
      recover(row)
      row=sql('SELECT * FROM originals WHERE id=?').get(row.id)
    }
    if (row) {
      if (sha256!==row.sha256 || type!==row.type) fail(409)
      checked(row)
    } else {
      if (type!==detect(bytes)) fail(415)
      if (bytes.length>max || (type==='text/plain' && bytes.length>2*1024*1024)) fail(413)
      if (sql('SELECT count(*) n FROM originals WHERE capture=?').get(id).n>=8) fail(413)
      row={id:randomUUID(),type,size:bytes.length,sha256}
      sql('INSERT INTO originals VALUES(?,?,?,?,?,?,?,0)').run(row.id,id,client,name.slice(0,255),type,row.size,sha256)
      writePrivate(join(root,row.id+'.part'),bytes)
      if (!recover(row)) fail(503)
    }
    return {id:row.id,type,size:row.size,sha256}
  }
  const jobs=jobQueue(db,now,checked,onResult,options)
  function tableExists(name) {
    return !!sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  }
  function firstSourceId(pagesJson) {
    try {
      const pages=JSON.parse(pagesJson||'[]')
      return Array.isArray(pages) && pages[0] && typeof pages[0].sourceId==='string' ? pages[0].sourceId : null
    } catch { return null }
  }
  function captureTitle(fieldsJson) {
    try {
      const fields=JSON.parse(fieldsJson||'{}')
      return typeof fields.title==='string' ? fields.title : ''
    } catch { return '' }
  }
  function containedOriginal(name) {
    if (typeof name!=='string' || !name || name.includes('\0') || name.includes('/') || name.includes('\\') || name.includes('..')) return null
    const rootWithSep=root.endsWith(sep)?root:root+sep
    const candidate=resolve(root,name)
    if (candidate!==root && !candidate.startsWith(rootWithSep)) return null
    if (!existsSync(candidate)) return candidate
    let stat
    try { stat=lstatSync(candidate) } catch (err) { if (err.code==='ENOENT') return candidate; throw err }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink!==1) return null
    let real
    try { real=realpathSync(candidate) } catch (err) { if (err.code==='ENOENT') return candidate; throw err }
    if (real!==root && !real.startsWith(rootWithSep)) return null
    return real
  }
  function unlinkSafe(file) {
    if (!file) return
    try { unlinkSync(file) } catch (err) { if (err.code!=='ENOENT') throw err }
  }
  function publishedCapture(id) {
    if (!tableExists('family_publications') || !tableExists('review_revisions')) return false
    return !!sql('SELECT 1 FROM family_publications p JOIN review_revisions r ON r.id=p.revision WHERE r.capture=?').get(id)
  }
  function removeDraft(user,home,id,admin,reply) {
    if (!key(id)) fail(404)
    const c=sql('SELECT * FROM captures WHERE id=?').get(id)
    if (!c) fail(404)
    const owner=c.owner===user && c.home===home
    if (!owner && !admin) fail(403)
    const files=sql('SELECT id FROM originals WHERE capture=?').all(id).map(row=>row.id)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (publishedCapture(id)) fail(409)
      if (tableExists('review_events')) sql('DELETE FROM review_events WHERE capture=?').run(id)
      if (tableExists('review_revisions')) sql('DELETE FROM review_revisions WHERE capture=?').run(id)
      if (tableExists('review_assignments')) sql('DELETE FROM review_assignments WHERE capture=?').run(id)
      sql('DELETE FROM capture_grants WHERE capture=?').run(id)
      if (tableExists('capture_jobs')) sql('DELETE FROM capture_jobs WHERE capture=?').run(id)
      sql('DELETE FROM originals WHERE capture=?').run(id)
      sql('DELETE FROM captures WHERE id=?').run(id)
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
    for (const fileId of files) {
      unlinkSafe(containedOriginal(fileId))
      unlinkSafe(containedOriginal(fileId+'.part'))
    }
    return reply(200,{id,deleted:true})
  }
  function request(user,home,method,path,body,headers,reply,actor={}) {
    const [, , ,id,action,item,...extra]=path.split('/')
    if (extra.length) fail(404)
    if (path==='/api/captures' && method==='POST') {
      const client=body.clientId??null
      if (client!==null && !key(client)) fail(400)
      const current=sql('SELECT id FROM captures WHERE owner=? AND home=? AND client=?').get(user,home,client)
      const uid=current?.id??randomUUID()
      if (!current) sql("INSERT INTO captures(id,owner,home,created,updated,version,pages,text,client) VALUES(?,?,?,?,?,1,'[]','',?)")
        .run(uid,user,home,now(),now(),client)
      return request(user,home,'GET',path+'/'+uid,null,headers,reply)
    }
    if (path==='/api/captures' && method==='GET') {
      const captures=sql('SELECT id,version,updated,pages,fields FROM captures WHERE owner=? AND home=? ORDER BY updated DESC').all(user,home)
        .map(row=>({id:row.id,version:row.version,updated:row.updated,job:jobs.summary(row),
          firstSourceId:firstSourceId(row.pages),title:captureTitle(row.fields)}))
      return reply(200,{captures,counts:jobs.countsFor(home)})
    }
    if (!key(id)) fail(404)
    if ((method==='DELETE' && action===undefined) || (method==='POST' && action==='delete' && !item))
      return removeDraft(user,home,id,!!actor.admin,reply)
    const c=sql('SELECT * FROM captures WHERE id=?').get(id)
    if (!c) fail(404)
    const owner=c.owner===user && c.home===home
    if (!owner && (method!=='GET' || !sql('SELECT 1 FROM capture_grants WHERE capture=? AND reviewer=? AND expires>?').get(id,user,now()))) fail(404)
    if (action==='sources' && key(item)) {
      if (method==='PUT') {
        let name
        try { name=decodeURIComponent(headers['x-source-name']||'') } catch { fail(400) }
        return reply(200,upload(id,item,headers['content-type'],name,body))
      }
      if (method!=='GET') fail(405)
      const row=sql('SELECT * FROM originals WHERE id=? AND capture=? AND ready=1').get(item,id)
      if (!row) fail(404)
      return reply(200,checked(row),'application/octet-stream')
    }
    if (action==='grants' && !item && method==='POST') {
      const {reviewer,expires}=body
      if (!owner) fail(404)
      if (!key(reviewer) || !Number.isSafeInteger(expires)) fail(400)
      if (expires!==0 && !sql('SELECT 1 FROM members WHERE id=? AND active=1 AND home=?').get(reviewer,c.home)) fail(400)
      sql('INSERT OR REPLACE INTO capture_grants VALUES(?,?,?)').run(id,reviewer,expires)
      return reply(200)
    }
    const sources=sql('SELECT id,type,name,size,sha256 FROM originals WHERE capture=? AND ready=1 ORDER BY rowid').all(id)
    if (action==='submit' && !item && method==='POST') return jobs.submit(c,sources,body,reply)
    if (action==='cloud-reread' && !item && method==='POST') {
      if (!owner) fail(404)
      return jobs.cloudReread(c,body,reply,actor)
    }
    if (action==='job' && !item && method==='GET') return reply(200,jobs.status(c))
    if (action!==undefined) fail(404)
    if (method==='PATCH') {
      if (body.version!==c.version) fail(409)
      const pages=validate(body.pages??JSON.parse(c.pages),sources)
      const text=body.text===undefined?c.text:body.text
      const fields=body.fields??JSON.parse(c.fields)
      const allowed=['title','yield','source','family','ingredients','instructions','notes','story','type']
      if (typeof fields!=='object' || Array.isArray(fields) ||
          Object.entries(fields).some(([k,v])=>!allowed.includes(k)||typeof v!=='string')) fail(400)
      if (typeof text!=='string' || Buffer.byteLength(text)>2*1024*1024) fail(400)
      if (!sql('UPDATE captures SET version=version+1,updated=?,pages=?,text=?,fields=? WHERE id=? AND version=?')
        .run(now(),JSON.stringify(pages),text,JSON.stringify(fields),id,c.version).changes) fail(409)
      return request(user,home,'GET',path,null,headers,reply)
    }
    if (method!=='GET') fail(405)
    return reply(200,{...c,fields:JSON.parse(c.fields),pages:JSON.parse(c.pages),sources,job:jobs.status(c),
      activelyPublished:publishedCapture(id)})
  }
  return {request,verify,worker:jobs.worker,countsFor:jobs.countsFor,suiteScans:jobs.suiteScans}
}
