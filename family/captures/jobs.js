import {randomUUID, randomBytes, createHash, timingSafeEqual} from 'node:crypto'
import {allowedWorkerStage, availability, estimatedWait, ONLINE_MS, pageCount,
  progressPct, stageLabel} from './progress.js'
import {sanitizeQuality, sanitizeReader, sanitizeRecipe} from './recipe.js'

const DEFAULT_DAILY_CAP=20
const DEFAULT_MONTHLY_CAP=200

const ttlMs=300000
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
function region(box) {
  return Array.isArray(box) && box.length===4 && box.every(x=>Number.isFinite(x)&&x>=0) &&
    box[2]>0 && box[3]>0 && box[0]+box[2]<=1 && box[1]+box[3]<=1
}
function sameSecret(stored,provided) {
  if (typeof stored!=='string' || typeof provided!=='string') return false
  const left=Buffer.from(stored), right=Buffer.from(hash(provided))
  return left.length===right.length && timingSafeEqual(left,right)
}

export function jobQueue(db,now,checked,onResult,options={}) {
  const cloudVisionEnabled=options.cloudVisionEnabled===true
  const dailyCap=Number.isSafeInteger(options.cloudVisionDailyCap)?options.cloudVisionDailyCap:DEFAULT_DAILY_CAP
  const monthlyCap=Number.isSafeInteger(options.cloudVisionMonthlyCap)?options.cloudVisionMonthlyCap:DEFAULT_MONTHLY_CAP
  const sql=q=>db.prepare(q)
  db.exec(`CREATE TABLE IF NOT EXISTS capture_jobs(
    id TEXT PRIMARY KEY, capture TEXT, version INTEGER, pipeline TEXT, pages TEXT,
    state TEXT, attempt INTEGER, available INTEGER, lease TEXT, expires INTEGER,
    receipt TEXT, result TEXT, UNIQUE(capture,version,pipeline));
    CREATE TRIGGER IF NOT EXISTS revoke_capture_jobs AFTER UPDATE OF active ON members
      WHEN NEW.active=0 BEGIN
        UPDATE capture_jobs SET state='manual',lease=NULL,expires=NULL
          WHERE state IN ('queued','leased') AND capture IN (SELECT id FROM captures WHERE owner=NEW.id);
      END;
    CREATE TABLE IF NOT EXISTS worker_presence(
      id INTEGER PRIMARY KEY CHECK(id=1), last_seen INTEGER);
    CREATE TABLE IF NOT EXISTS cloud_vision_caps(
      id INTEGER PRIMARY KEY CHECK(id=1), day TEXT, day_count INTEGER,
      month TEXT, month_count INTEGER);`)
  const columns=new Set(sql('PRAGMA table_info(capture_jobs)').all().map(c=>c.name))
  for (const [name,type] of [['stage','TEXT'],['stage_page','INTEGER'],['stage_total_pages','INTEGER'],
      ['stage_updated_at','INTEGER'],['started_at','INTEGER'],['reader_mode','TEXT']])
    if (!columns.has(name)) db.exec('ALTER TABLE capture_jobs ADD COLUMN '+name+' '+type)

  function seen(time) {
    sql(`INSERT INTO worker_presence(id,last_seen) VALUES(1,?)
      ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen`).run(time)
  }
  function presence(time) {
    const last=sql('SELECT last_seen FROM worker_presence WHERE id=1').get()?.last_seen
    return {workerLastSeen:Number.isFinite(last)?last:null, workerOnline:Number.isFinite(last) && time-last<=ONLINE_MS}
  }
  function expireStale(time) {
    for (const job of sql("SELECT * FROM capture_jobs WHERE state='leased' AND expires<=?").all(time)) retry(job,job.expires)
  }
  function pageTotal(job) {
    if (Number.isSafeInteger(job.stage_total_pages) && job.stage_total_pages>0) return job.stage_total_pages
    try { return JSON.parse(job.pages||'[]').length || null } catch { return null }
  }
  function queuePosition(job,time) {
    if (job.state!=='queued') return 0
    return sql(`SELECT count(*) n FROM capture_jobs j JOIN captures c ON c.id=j.capture AND c.version=j.version
      JOIN members m ON m.id=c.owner AND m.active=1 AND m.home=c.home
      WHERE j.state='queued' AND j.available<=? AND (j.available<? OR (j.available=? AND j.rowid<?))`)
      .get(time,job.available,job.available,job.rowid).n
  }
  function derivedStage(job) {
    if (job.state==='done') return 'ready'
    if (job.state==='manual') return job.stage==='failed'?'failed':'manual'
    if (job.state==='queued') return 'queued'
    if (job.state==='leased') return allowedWorkerStage(job.stage)?job.stage:'reading_pages'
    return 'queued'
  }
  function present(job,time,{result=false}={}) {
    if (!job) return null
    const stage=derivedStage(job)
    const page=pageCount(job.stage_page)
    const totalPages=pageTotal(job)
    const started=Number.isFinite(job.started_at)?job.started_at:null
    const updated=Number.isFinite(job.stage_updated_at)?job.stage_updated_at:started
    const {workerOnline,workerLastSeen}=presence(time)
    const position=queuePosition(job,time)
    const view={
      id:job.id, state:job.state, attempt:job.attempt, stage,
      stageLabel:stageLabel(stage,page,totalPages),
      page:stage==='reading_pages'?page:null,
      totalPages, progressPct:progressPct(stage,page,totalPages),
      updatedAt:updated, elapsedSec:started==null?0:Math.max(0,Math.floor((time-started)/1000)),
      queuePosition:position, workerOnline, workerLastSeen,
      counts:householdCounts(job.home),
      queueCounts:queueCounts(job.home),
      flaggedCount:flaggedCount(job),
      readerMode:job.reader_mode==='cloud_fallback'?'cloud_fallback':'local',
      readerEngine:readerEngine(job),
      readerModel:readerModel(job),
      readerTier:readerTier(job),
      readerReason:readerReason(job),
      estimatedWait:estimatedWait({state:job.state,stage,workerOnline,queuePosition:position}),
      availability:availability({state:job.state,stage,workerOnline,queuePosition:position,
        retryAt:job.state==='queued'?job.available:null,now:time})
    }
    if (result) view.result=job.result?JSON.parse(job.result):null
    return view
  }
  function tableExists(name) {
    return !!sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  }
  function householdJobs(home) {
    return sql(`SELECT j.capture,j.version,j.state,j.result FROM capture_jobs j
      JOIN captures c ON c.id=j.capture AND c.version=j.version
      JOIN members m ON m.id=c.owner AND m.active=1 AND m.home=c.home
      WHERE c.home=?`).all(home)
  }
  function reviewConfirmed(capture,version) {
    // completed means approved or published when review tables exist.
    if (!tableExists('review_revisions')) return true
    const rev=sql('SELECT id,approver FROM review_revisions WHERE capture=? AND sourceVersion=? ORDER BY rowid DESC LIMIT 1')
      .get(capture,version)
    if (!rev) return false
    if (rev.approver) return true
    if (!tableExists('review_events')) return false
    for (const row of sql('SELECT data FROM review_events WHERE revision=?').iterate(rev.id)) {
      try { if (JSON.parse(row.data).outcome==='published') return true } catch {}
    }
    return false
  }
  function householdCounts(home) {
    const counts={waiting:0,active:0,readyForReview:0,completed:0}
    if (typeof home!=='string' || !home) return counts
    const reviews=tableExists('review_revisions')
    for (const job of householdJobs(home)) {
      if (job.state==='queued') counts.waiting++
      else if (job.state==='leased') counts.active++
      else if (job.state==='done') {
        if (!reviews || reviewConfirmed(job.capture,job.version)) counts.completed++
        else counts.readyForReview++
      }
    }
    return counts
  }
  function queueCounts(home) {
    const counts=householdCounts(home)
    return {waiting:counts.waiting,processing:counts.active,completed:counts.completed+counts.readyForReview}
  }
  function flaggedCount(job) {
    if (!job || job.state!=='done' || !job.result) return 0
    try {
      const result=JSON.parse(job.result)
      const items=result?.recipe?.ingredients
      return Array.isArray(items)?items.filter(item=>item&&item.uncertain===true).length:0
    } catch { return 0 }
  }
  function parsedResult(job) {
    if (!job?.result) return null
    try { return JSON.parse(job.result) } catch { return null }
  }
  function readerEngine(job) {
    const engine=parsedResult(job)?.readerEngine
    return engine==='cloud_fallback'?'cloud_fallback':'local'
  }
  function readerModel(job) {
    const model=parsedResult(job)?.readerModel
    return typeof model==='string'?model.replace(/[^\w.:/-]/g,'').slice(0,80):null
  }
  function readerTier(job) {
    const reader=sanitizeReader(parsedResult(job)||{})
    return reader.readerTier
  }
  function readerReason(job) {
    const reader=sanitizeReader(parsedResult(job)||{})
    return reader.readerReason
  }
  function utcDayMonth(time) {
    const iso=new Date(time).toISOString()
    return {day:iso.slice(0,10),month:iso.slice(0,7)}
  }
  function capState(time) {
    const {day,month}=utcDayMonth(time)
    const row=sql('SELECT * FROM cloud_vision_caps WHERE id=1').get()||{}
    return {
      day, month,
      dayCount:row.day===day?Number(row.day_count)||0:0,
      monthCount:row.month===month?Number(row.month_count)||0:0
    }
  }
  function capsAllow(time) {
    if (dailyCap<=0 || monthlyCap<=0) return false
    const state=capState(time)
    return state.dayCount<dailyCap && state.monthCount<monthlyCap
  }
  function chargeCap(time) {
    const state=capState(time)
    sql(`INSERT INTO cloud_vision_caps(id,day,day_count,month,month_count) VALUES(1,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET day=excluded.day, day_count=excluded.day_count,
      month=excluded.month, month_count=excluded.month_count`)
      .run(state.day,state.dayCount+1,state.month,state.monthCount+1)
  }
  function approvedCapture(capture,version) {
    if (!tableExists('review_revisions')) return false
    const rev=sql('SELECT approver FROM review_revisions WHERE capture=? AND sourceVersion=? ORDER BY rowid DESC LIMIT 1')
      .get(capture,version)
    return !!rev?.approver
  }
  function load(c) {
    return sql(`SELECT j.rowid,j.id,j.capture,j.version,j.state,j.attempt,j.available,j.result,j.pages,j.stage,j.stage_page,j.stage_total_pages,
      j.stage_updated_at,j.started_at,j.reader_mode,c.home FROM capture_jobs j JOIN captures c ON c.id=j.capture
      WHERE j.capture=? AND j.version=? AND j.pipeline='v1'`).get(c.id,c.version)
  }
  function countsFor(home) {
    expireStale(now())
    return householdCounts(home)
  }
  function suiteScans(home) {
    const time=now()
    expireStale(time)
    const counts=householdCounts(home)
    const {workerOnline}=presence(time)
    const active=sql(`SELECT j.state,j.stage FROM capture_jobs j
      JOIN captures c ON c.id=j.capture AND c.version=j.version
      JOIN members m ON m.id=c.owner AND m.active=1 AND m.home=c.home
      WHERE c.home=? AND j.state IN ('leased','queued')
      ORDER BY CASE j.state WHEN 'leased' THEN 0 ELSE 1 END, j.rowid LIMIT 1`).get(home)
    let activeStage=null
    if (counts.active) activeStage=allowedWorkerStage(active?.stage)?active.stage:'reading_pages'
    else if (counts.waiting) activeStage='queued'
    else if (counts.readyForReview) activeStage='ready'
    return {counts,activeStage,readerOnline:workerOnline}
  }

  function submit(c,sources,b,reply) {
    if (c.version!==b.version) return reply(409)
    const pages=JSON.parse(c.pages).map(p=>{
      const {sha256,size,type}=sources.find(s=>s.id===p.sourceId)
      return {...p,sha256,size,type}
    })
    if (!pages.length) return reply(400)
    const time=now()
    sql(`INSERT OR IGNORE INTO capture_jobs(id,capture,version,pipeline,pages,state,attempt,available,
      lease,expires,receipt,result,stage,stage_page,stage_total_pages,stage_updated_at,started_at)
      VALUES(?,?,?,'v1',?,'queued',0,0,NULL,NULL,NULL,NULL,'queued',NULL,?,?,?)`)
      .run(randomUUID(),c.id,c.version,JSON.stringify(pages),pages.length,time,time)
    if (b.retry===true) sql(`UPDATE capture_jobs SET state='queued',attempt=0,available=0,stage='queued',
      stage_page=NULL,stage_updated_at=?,started_at=?,lease=NULL,expires=NULL,reader_mode='local'
      WHERE capture=? AND version=? AND state='manual'`).run(time,time,c.id,c.version)
    return reply(200,status(c))
  }
  function cloudReread(c,b,reply,actor={}) {
    if (!cloudVisionEnabled) return reply(404)
    if (actor.restricted===true || actor.display===true || actor.write===false) return reply(403)
    if (c.version!==b.version) return reply(409)
    if (b.confirm!==true) return reply(400)
    const job=load(c)
    if (!job || !['done','manual'].includes(job.state)) return reply(409)
    if (approvedCapture(c.id,c.version)) return reply(409)
    const time=now()
    if (!capsAllow(time)) return reply(429)
    chargeCap(time)
    sql(`UPDATE capture_jobs SET state='queued',attempt=0,available=0,stage='queued',
      stage_page=NULL,stage_updated_at=?,started_at=?,lease=NULL,expires=NULL,receipt=NULL,reader_mode='cloud_fallback'
      WHERE id=?`).run(time,time,job.id)
    return reply(200,status(c))
  }
  function status(c) {
    const time=now()
    expireStale(time)
    return present(load(c),time,{result:true})
  }
  function summary(c) {
    const time=now()
    expireStale(time)
    return present(load(c),time)
  }
  function retry(job,time,permanent=false) {
    const state=permanent || job.attempt>=3?'manual':'queued'
    sql(`UPDATE capture_jobs SET state=?,available=?,lease=NULL,expires=NULL,stage=?,
      stage_page=NULL,stage_updated_at=? WHERE id=?`)
      .run(state,time+30000*job.attempt,state==='manual'?'manual':'queued',time,job.id)
  }
  function applyProgress(job,b,time) {
    const stage=allowedWorkerStage(b.stage)?b.stage:null
    let page=pageCount(b.page), total=pageCount(b.totalPages) ?? pageTotal(job)
    if (page && total && page>total) page=null
    if (!stage && page==null && pageCount(b.totalPages)==null) return
    total=pageCount(b.totalPages)
    sql(`UPDATE capture_jobs SET stage=COALESCE(?,stage), stage_page=COALESCE(?,stage_page),
      stage_total_pages=COALESCE(?,stage_total_pages), stage_updated_at=? WHERE id=?`)
      .run(stage,page,total,time,job.id)
  }
  function renew(id,b,time) {
    sql('UPDATE capture_jobs SET expires=? WHERE id=?').run(time+ttlMs,id)
    const job=sql('SELECT * FROM capture_jobs WHERE id=?').get(id)
    applyProgress(job,b||{},time)
    return replySafe(time)
  }
  function replySafe(time) {
    return {expires:time+ttlMs,ttlMs}
  }
  function worker(method,path,b,headers,reply) {
    const time=now()
    if (path==='/internal/jobs/lease' && method==='POST') {
      seen(time)
      if (b.pipelines && (!Array.isArray(b.pipelines)||!b.pipelines.includes('v1'))) return reply(204)
      expireStale(time)
      const job=sql(`SELECT j.* FROM capture_jobs j JOIN captures c ON c.id=j.capture AND c.version=j.version
        JOIN members m ON m.id=c.owner AND m.active=1 AND m.home=c.home
        WHERE j.state='queued' AND j.available<=? ORDER BY j.available,j.rowid LIMIT 1`).get(time)
      if (!job) return reply(204)
      const lease=randomBytes(32).toString('hex'), expires=time+ttlMs
      const total=pageTotal(job)
      sql(`UPDATE capture_jobs SET state='leased',attempt=attempt+1,lease=?,expires=?,
        stage='reading_pages',stage_page=1,stage_total_pages=?,stage_updated_at=?,
        started_at=COALESCE(started_at,?) WHERE id=?`).run(hash(lease),expires,total,time,time,job.id)
      return reply(200,{id:job.id,pipeline:job.pipeline,version:job.version,lease,expires,ttlMs,
        attempt:job.attempt+1,pages:JSON.parse(job.pages),
        readerMode:job.reader_mode==='cloud_fallback'?'cloud_fallback':'local'})
    }
    const match=/^\/internal\/jobs\/([\w-]+)\/(sources\/[\w-]+|heartbeat|progress|result)$/.exec(path)
    if (!match) return reply(404)
    const [,id,action]=match
    const job=sql('SELECT * FROM capture_jobs WHERE id=?').get(id)
    const source=action.startsWith('sources/')
    if (method!==(source?'GET':'POST')) return reply(405)
    const lease=source?headers['x-lease']:b.lease
    if (!job || typeof lease!=='string') return reply(409)
    if (action==='result' && job.receipt===hash(b)) return reply(200)
    if (!sameSecret(job.lease,lease)) return reply(409)
    if (job.state!=='leased' || job.expires<=time || !sql(`SELECT 1 FROM captures c JOIN members m
        ON c.owner=m.id AND c.home=m.home AND m.active=1 WHERE c.id=? AND c.version=?`).get(job.capture,job.version)) return reply(409)
    seen(time)
    const pages=JSON.parse(job.pages)
    if (source) {
      const page=pages.find(p=>p.sourceId===action.slice(8))
      if (!page) return reply(404)
      return reply(200,checked({...page,id:page.sourceId}),page.type)
    }
    if (action==='heartbeat' || action==='progress') return reply(200,renew(id,b,time))
    if (b.version!==job.version || (b.pipeline!==undefined && b.pipeline!==job.pipeline) ||
        JSON.stringify(b.hashes)!==JSON.stringify(pages.map(p=>p.sha256))) return reply(409)
    if (b.error===true) {
      if (job.reader_mode==='cloud_fallback' && job.result) {
        sql(`UPDATE capture_jobs SET state='done',receipt=?,stage='ready',
          stage_updated_at=?,lease=NULL,expires=NULL,reader_mode='local' WHERE id=?`)
          .run(hash(b),time,id)
        return reply(200)
      }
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
    if (result.recipe!==undefined) {
      const recipe=sanitizeRecipe(result.recipe)
      if (recipe) result.recipe=recipe
      else delete result.recipe
    }
    if (result.quality!==undefined) {
      const quality=sanitizeQuality(result.quality)
      if (quality) result.quality=quality
      else delete result.quality
    }
    if (typeof result.transcription==='string') result.transcription=result.transcription.slice(0,100000)
    else delete result.transcription
    const reader=sanitizeReader(result)
    result.readerEngine=reader.readerEngine
    if (reader.readerModel) result.readerModel=reader.readerModel
    else delete result.readerModel
    if (reader.readerTier) result.readerTier=reader.readerTier
    else delete result.readerTier
    if (reader.readerReason) result.readerReason=reader.readerReason
    else delete result.readerReason
    sql(`UPDATE capture_jobs SET state='done',receipt=?,result=?,stage='ready',
      stage_updated_at=?,lease=NULL,expires=NULL,reader_mode=? WHERE id=?`)
      .run(hash(b),JSON.stringify(result),time,reader.readerEngine==='cloud_fallback'?'cloud_fallback':'local',id)
    // Desktop pilot status only: engine names, timing and page count. Never recipe text.
    if (onResult) try {
      onResult({timingMs:Number.isFinite(b.timingMs)?b.timingMs:null,pages:pages.length,
        engines:(Array.isArray(b.engines)?b.engines:[]).filter(e=>e&&typeof e.name==='string').slice(0,8)
          .map(e=>({name:e.name.slice(0,40),failed:e.failed===true}))})
    } catch {}
    return reply(200)
  }
  return {submit,status,summary,worker,countsFor,suiteScans,cloudReread}
}
