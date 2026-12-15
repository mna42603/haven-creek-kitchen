import {workerResult} from './result.js'
import {randomUUID, randomBytes, createHash} from 'node:crypto'

const ttlMs=300000, maxAgeMs=30*60*1000
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function jobQueue(db,now,checked) {
  const sql=q=>db.prepare(q)
  db.exec(`CREATE TABLE IF NOT EXISTS capture_jobs(
    id TEXT PRIMARY KEY, capture TEXT, version INTEGER, pipeline TEXT, pages TEXT,
    state TEXT, attempt INTEGER, available INTEGER, lease TEXT, expires INTEGER,
    receipt TEXT, result TEXT, UNIQUE(capture,version,pipeline));
    CREATE TABLE IF NOT EXISTS lease_deadlines(job TEXT PRIMARY KEY, deadline INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS forget_expired_deadline AFTER UPDATE OF state ON capture_jobs
      WHEN NEW.state<>'leased' BEGIN DELETE FROM lease_deadlines WHERE job=NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS forget_deleted_deadline AFTER DELETE ON capture_jobs
      BEGIN DELETE FROM lease_deadlines WHERE job=OLD.id; END;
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
      db.exec('BEGIN IMMEDIATE')
      let claimed
      try{
        const start=now()
        for(const expired of sql("SELECT * FROM capture_jobs WHERE state='leased' AND expires<=?").all(start))
          retry(expired,expired.expires)
        const job=sql(`SELECT j.* FROM capture_jobs j JOIN captures c ON c.id=j.capture AND c.version=j.version
          JOIN members m ON m.id=c.owner AND m.active=1 AND m.home=c.home
          WHERE j.state='queued' AND j.available<=? ORDER BY j.available,j.rowid LIMIT 1`).get(start)
        if(job){
          const lease=randomBytes(32).toString('hex'),expires=start+ttlMs
          const update=sql(`UPDATE capture_jobs SET state='leased',attempt=attempt+1,lease=?,expires=?
            WHERE id=? AND state='queued' AND available<=?`).run(hash(lease),expires,job.id,start)
          if(update.changes===1){
            sql('INSERT OR REPLACE INTO lease_deadlines VALUES(?,?)').run(job.id,start+maxAgeMs)
            claimed={id:job.id,pipeline:job.pipeline,version:job.version,lease,expires,ttlMs,
              attempt:job.attempt+1,pages:JSON.parse(job.pages)}
          }
        }
        db.exec('COMMIT')
      }catch(err){db.exec('ROLLBACK');throw err}
      return claimed?reply(200,claimed):reply(204)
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
      // Leases issued by an older server keep their existing expiry only.
      const deadline=sql('SELECT deadline FROM lease_deadlines WHERE job=?').get(id)?.deadline??job.expires
      const expires=Math.min(time+ttlMs,deadline)
      const update=sql("UPDATE capture_jobs SET expires=? WHERE id=? AND state='leased' AND lease=? AND expires>?")
        .run(expires,id,job.lease,time)
      if(update.changes!==1)return reply(409)
      return reply(200,{expires,ttlMs:expires-time})
    }
    if (b.version!==job.version || (b.pipeline!==undefined && b.pipeline!==job.pipeline) ||
        JSON.stringify(b.hashes)!==JSON.stringify(pages.map(p=>p.sha256))) return reply(409)
    if (b.error===true) {
      retry(job,time,b.retryable===false)
      sql('UPDATE capture_jobs SET receipt=? WHERE id=?').run(hash(b),id)
      return reply(200)
    }
    const result=workerResult(b,pages)
    if(!result)return reply(400)
    sql("UPDATE capture_jobs SET state='done',receipt=?,result=? WHERE id=?").run(hash(b),JSON.stringify(result),id)
    return reply(200)
  }
  return {submit,status,worker}
}
