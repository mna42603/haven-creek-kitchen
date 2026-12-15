import {randomUUID, randomBytes, createHash} from 'node:crypto'

const ttlMs=300000
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
function region(box) {
  return Array.isArray(box) && box.length===4 && box.every(x=>Number.isFinite(x)&&x>=0) &&
    box[2]>0 && box[3]>0 && box[0]+box[2]<=1 && box[1]+box[3]<=1
}

export function jobQueue(db,now,checked,onResult) {
  const sql=q=>db.prepare(q)
  db.exec(`CREATE TABLE IF NOT EXISTS capture_jobs(
    id TEXT PRIMARY KEY, capture TEXT, version INTEGER, pipeline TEXT, pages TEXT,
    state TEXT, attempt INTEGER, available INTEGER, lease TEXT, expires INTEGER,
    receipt TEXT, result TEXT, UNIQUE(capture,version,pipeline));
    CREATE TRIGGER IF NOT EXISTS revoke_capture_jobs AFTER UPDATE OF active ON members
      WHEN NEW.active=0 BEGIN
        UPDATE capture_jobs SET state='manual',lease=NULL,expires=NULL
          WHERE state IN ('queued','leased') AND capture IN (SELECT id FROM captures WHERE owner=NEW.id);
      END;`)

  function submit(c,sources,b,reply) {
    if (c.version!==b.version) return reply(409)
    const pages=JSON.parse(c.pages).map(p=>{
      const {sha256,size,type}=sources.find(s=>s.id===p.sourceId)
      return {...p,sha256,size,type}
    })
    if (!pages.length) return reply(400)
    sql(`INSERT OR IGNORE INTO capture_jobs VALUES(?,?,?,'v1',?,'queued',0,0,NULL,NULL,NULL,NULL)`)
      .run(randomUUID(),c.id,c.version,JSON.stringify(pages))
    if (b.retry===true) sql("UPDATE capture_jobs SET state='queued',attempt=0,available=0 WHERE capture=? AND version=? AND state='manual'").run(c.id,c.version)
    return reply(200,status(c))
  }
  function status(c) {
    const job=sql("SELECT id,state,attempt,result FROM capture_jobs WHERE capture=? AND version=? AND pipeline='v1'").get(c.id,c.version)
    if (job) job.result=JSON.parse(job.result)
    return job
  }
  function retry(job,time,permanent=false) {
    const state=permanent || job.attempt>=3?'manual':'queued'
    sql('UPDATE capture_jobs SET state=?,available=?,lease=NULL,expires=NULL WHERE id=?')
      .run(state,time+30000*job.attempt,job.id)
  }
  function worker(method,path,b,headers,reply) {
    const time=now()
    if (path==='/internal/jobs/lease' && method==='POST') {
      if (b.pipelines && (!Array.isArray(b.pipelines)||!b.pipelines.includes('v1'))) return reply(204)
      for (const job of sql("SELECT * FROM capture_jobs WHERE state='leased' AND expires<=?").all(time)) retry(job,job.expires)
      const job=sql(`SELECT j.* FROM capture_jobs j JOIN captures c ON c.id=j.capture AND c.version=j.version
        JOIN members m ON m.id=c.owner AND m.active=1 AND m.home=c.home
        WHERE j.state='queued' AND j.available<=? ORDER BY j.available,j.rowid LIMIT 1`).get(time)
      if (!job) return reply(204)
      const lease=randomBytes(32).toString('hex'), expires=time+ttlMs
      sql("UPDATE capture_jobs SET state='leased',attempt=attempt+1,lease=?,expires=? WHERE id=?").run(hash(lease),expires,job.id)
      return reply(200,{id:job.id,pipeline:job.pipeline,version:job.version,lease,expires,ttlMs,
        attempt:job.attempt+1,pages:JSON.parse(job.pages)})
    }
    const match=/^\/internal\/jobs\/([\w-]+)\/(sources\/[\w-]+|heartbeat|result)$/.exec(path)
    if (!match) return reply(404)
    const [,id,action]=match
    const job=sql('SELECT * FROM capture_jobs WHERE id=?').get(id)
    const source=action.startsWith('sources/')
    if (method!==(source?'GET':'POST')) return reply(405)
    const lease=source?headers['x-lease']:b.lease
    if (!job || typeof lease!=='string') return reply(409)
    if (action==='result' && job.receipt===hash(b)) return reply(200)
    if (job.lease!==hash(lease)) return reply(409)
    if (job.state!=='leased' || job.expires<=time || !sql(`SELECT 1 FROM captures c JOIN members m
        ON c.owner=m.id AND c.home=m.home AND m.active=1 WHERE c.id=? AND c.version=?`).get(job.capture,job.version)) return reply(409)
    const pages=JSON.parse(job.pages)
    if (source) {
      const page=pages.find(p=>p.sourceId===action.slice(8))
      if (!page) return reply(404)
      return reply(200,checked({...page,id:page.sourceId}),page.type)
    }
    if (action==='heartbeat') {
      sql('UPDATE capture_jobs SET expires=? WHERE id=?').run(time+ttlMs,id)
      return reply(200,{expires:time+ttlMs,ttlMs})
    }
    if (b.version!==job.version || (b.pipeline!==undefined && b.pipeline!==job.pipeline) ||
        JSON.stringify(b.hashes)!==JSON.stringify(pages.map(p=>p.sha256))) return reply(409)
    if (b.error===true) {
      retry(job,time,b.retryable===false)
      sql('UPDATE capture_jobs SET receipt=? WHERE id=?').run(hash(b),id)
      return reply(200)
    }
    const known=new Set(pages.map(p=>p.id))
    if (!Array.isArray(b.evidence) || !b.evidence.every(e=>e && known.has(e.pageId) && region(e.box) &&
      typeof e.engine==='string' && typeof e.uncertain==='boolean' &&
      (typeof e.reason==='string' || (!e.uncertain && e.reason==null)) &&
      Array.isArray(e.alternatives) && e.alternatives.every(a=>typeof a==='string') &&
      (e.abstain===true ? e.raw===null && e.uncertain : typeof e.raw==='string'))) return reply(400)
    const {lease:unused,...result}=b
    sql("UPDATE capture_jobs SET state='done',receipt=?,result=? WHERE id=?").run(hash(b),JSON.stringify(result),id)
    // Desktop pilot status only: engine names, timing and page count. Never recipe text.
    if (onResult) try {
      onResult({timingMs:Number.isFinite(b.timingMs)?b.timingMs:null,pages:pages.length,
        engines:(Array.isArray(b.engines)?b.engines:[]).filter(e=>e&&typeof e.name==='string').slice(0,8)
          .map(e=>({name:e.name.slice(0,40),failed:e.failed===true}))})
    } catch {}
    return reply(200)
  }
  return {submit,status,worker}
}
