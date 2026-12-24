import {randomUUID} from 'node:crypto'
import {decision,questions,projection,reject} from './decisions.js'
import {fillEmptyFields} from '../captures/recipe.js'

export function reviewService(db,now=Date.now) {
  const sql=q=>db.prepare(q)
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_revisions(
      id TEXT PRIMARY KEY, capture TEXT NOT NULL, sourceVersion INTEGER NOT NULL,
      parent TEXT, snapshot TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      created INTEGER NOT NULL, approver TEXT, approvedAt INTEGER);
    CREATE INDEX IF NOT EXISTS review_source ON review_revisions(capture,sourceVersion);
    CREATE TABLE IF NOT EXISTS review_events(
      revision TEXT NOT NULL, capture TEXT NOT NULL, actor TEXT NOT NULL,
      byName TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS review_history ON review_events(capture);
    CREATE TABLE IF NOT EXISTS review_assignments(
      capture TEXT PRIMARY KEY, reviewer TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS review_unassign AFTER DELETE ON capture_grants
      BEGIN DELETE FROM review_assignments WHERE capture=OLD.capture AND reviewer=OLD.reviewer; END;
    CREATE TRIGGER IF NOT EXISTS review_read_only BEFORE INSERT ON capture_grants
      BEGIN DELETE FROM review_assignments WHERE capture=NEW.capture AND reviewer=NEW.reviewer; END;
    CREATE TRIGGER IF NOT EXISTS review_source_change AFTER UPDATE OF version ON captures
      WHEN NEW.version<>OLD.version BEGIN
        DELETE FROM capture_grants WHERE capture=OLD.id AND reviewer IN
          (SELECT reviewer FROM review_assignments WHERE capture=OLD.id);
      END;
  `)
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result=fn()
      db.exec('COMMIT')
      return result
    } catch(e) {db.exec('ROLLBACK');throw e}
  }
  const latest=id=>sql('SELECT * FROM review_revisions WHERE capture=? ORDER BY rowid DESC LIMIT 1').get(id)
  function assignment(id) {
    return sql(`SELECT a.reviewer,min(a.expires,g.expires) expires FROM review_assignments a
      JOIN capture_grants g USING(capture,reviewer) JOIN members m ON m.id=a.reviewer
      WHERE a.capture=? AND m.active=1 AND min(a.expires,g.expires)>?`).get(id,now())
  }
  function access(c,user,home) {
    if (!c) reject(404)
    if (c.owner===user && c.home===home) return true
    if (assignment(c.id)?.reviewer!==user) reject(404)
    return false
  }
  function list(user,home) {
    const entries=[]
    const visible=sql(`SELECT c.* FROM captures c JOIN members m ON m.id=c.owner AND m.home=c.home AND m.active=1
      WHERE (c.owner=? AND c.home=?) OR c.id IN (SELECT capture FROM review_assignments WHERE reviewer=?)
      ORDER BY c.updated DESC`).all(user,home,user)
    for (const c of visible) {
      const owner=c.owner===user && c.home===home
      if (!owner && assignment(c.id)?.reviewer!==user) continue
      const r=latest(c.id)
      const active=r?.sourceVersion===c.version
      if (!owner && !active) continue
      const fields=active?JSON.parse(r.snapshot).fields:JSON.parse(c.fields)
      entries.push({id:active?r.id:null,captureId:c.id,version:c.version,title:fields.title||'Untitled recipe',
        owner,approved:active && !!r.approver})
    }
    return entries
  }
  function create(c,parent,snapshot) {
    const id=randomUUID()
    sql('INSERT INTO review_revisions(id,capture,sourceVersion,parent,snapshot,created) VALUES(?,?,?,?,?,?)')
      .run(id,c.id,c.version,parent||null,JSON.stringify(snapshot),now())
    return id
  }
  function start(user,home,b) {
    if (typeof b.captureId!=='string') reject()
    const c=sql('SELECT * FROM captures WHERE id=? AND owner=? AND home=?').get(b.captureId,user,home)
    if (!c) reject(404)
    if (c.version!==b.version) reject(409)
    const r=latest(c.id)
    const result=sql("SELECT result FROM capture_jobs WHERE capture=? AND version=? AND state='done' AND pipeline='v1'").get(c.id,c.version)
    const payload=result?JSON.parse(result.result):{}
    const readerEngine=payload.readerEngine==='cloud_fallback'?'cloud_fallback':'local'
    const readerModel=typeof payload.readerModel==='string'?payload.readerModel.replace(/[^\w.:/-]/g,'').slice(0,80)||null:null
    const readerTier=readerEngine==='cloud_fallback'&&(payload.readerTier==='fast'||payload.readerTier==='flagship')?payload.readerTier:null
    const readerReason=readerEngine==='cloud_fallback'&&['manual','missing_fields','parse_failed','uncertainty','quantity_disagreement','nonsensical'].includes(payload.readerReason)?payload.readerReason:null
    if (r?.sourceVersion===c.version) {
      const previous=JSON.parse(r.snapshot)
      if ((previous.readerEngine||'local')===readerEngine) return r.id
      return create(c,r.id,{
        ...previous,
        evidence:payload.evidence||previous.evidence||[],
        recipe:payload.recipe||previous.recipe||null,
        quality:payload.quality||previous.quality||null,
        readerEngine,readerModel,readerTier,readerReason
      })
    }
    const pages=JSON.parse(c.pages).map(p=>{
      const source=sql('SELECT sha256,type,size FROM originals WHERE id=? AND capture=? AND ready=1').get(p.sourceId,c.id)
      if (!source) reject(409)
      return {...p,...source}
    })
    const evidence=payload.evidence||[]
    const recipe=payload.recipe||null
    const quality=payload.quality||null
    const fields=fillEmptyFields(JSON.parse(c.fields),recipe)
    const text=c.text||payload.transcription||''
    return create(c,r?.id,{fields,text,pages,evidence,readings:{},recipe,quality,readerEngine,readerModel,readerTier,readerReason})
  }
  const fieldValue=(snapshot,field)=>{
    if (field==='complete') return 'complete'
    if (field==='ingredients') return snapshot.fields.ingredients||''
    const ingredient=/^ingredient\.(\d+)$/.exec(field)
    if (ingredient) return (snapshot.fields.ingredients||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)[+ingredient[1]]||''
    const reading=/^reading\.(\d+)$/.exec(field)
    if (reading) {
      const i=+reading[1]
      return snapshot.readings?.[i]??snapshot.evidence?.[i]?.raw??''
    }
    return snapshot.fields[field]||''
  }
  function inheritedAnswers(id,snapshot) {
    const answers=new Map()
    const row=sql('SELECT * FROM review_revisions WHERE id=?').get(id)
    if (row?.parent) {
      const parent=sql('SELECT * FROM review_revisions WHERE id=?').get(row.parent)
      if (parent) {
        const parentSnap=JSON.parse(parent.snapshot)
        for (const [field,event] of inheritedAnswers(parent.id,parentSnap)) {
          if (event.outcome==='yes' && fieldValue(parentSnap,field)===fieldValue(snapshot,field))
            answers.set(field,event)
        }
      }
    }
    for (const eventRow of sql('SELECT data FROM review_events WHERE revision=? ORDER BY rowid').iterate(id)) {
      const event=JSON.parse(eventRow.data)
      if (event.field) answers.set(event.field,event)
    }
    return answers
  }
  function load(id,user,home) {
    const r=sql('SELECT * FROM review_revisions WHERE id=?').get(id)
    if (!r) reject(404)
    const c=sql('SELECT * FROM captures WHERE id=?').get(r.capture)
    const owner=access(c,user,home)
    if (r.sourceVersion!==c.version || latest(c.id).id!==id) reject(409)
    const snapshot=JSON.parse(r.snapshot)
    const answers=inheritedAnswers(id,snapshot)
    const history=[]
    for (const row of sql('SELECT * FROM review_events WHERE capture=? ORDER BY rowid').iterate(c.id)) {
      const event=JSON.parse(row.data)
      history.push({...event,by:row.byName,at:row.at,revision:row.revision})
    }
    const checks=questions(snapshot,answers),assigned=assignment(c.id)
    const activelyPublished=!!sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_publications'").get()
      && !!sql('SELECT 1 FROM family_publications p JOIN review_revisions r ON r.id=p.revision WHERE r.capture=?').get(c.id)
    const record={id,captureId:c.id,sourceVersion:c.version,parent:r.parent,version:r.version,owner,
      published:history.some(h=>h.revision===id && h.outcome==='published'),activelyPublished,
      approved:!!r.approver,approvedAt:r.approvedAt,reviewer:assigned?.reviewer||null,expires:assigned?.expires||null,
      ...snapshot,questions:checks,history,openEssential:checks.filter(q=>q.outcome!=='yes').length}
    return {record,c,snapshot}
  }
  function assign(c,b,user) {
    const {reviewer,expires}=b
    if (reviewer!==null && (typeof reviewer!=='string' || reviewer===user ||
      !sql('SELECT 1 FROM members WHERE id=? AND active=1 AND home=?').get(reviewer,c.home) ||
      !Number.isSafeInteger(expires) || expires<=now() || expires>now()+30*86400000)) reject()
    sql('DELETE FROM capture_grants WHERE capture=? AND reviewer IN (SELECT reviewer FROM review_assignments WHERE capture=?)').run(c.id,c.id)
    if (reviewer!==null) {
      sql('INSERT OR REPLACE INTO capture_grants VALUES(?,?,?)').run(c.id,reviewer,expires)
      sql('INSERT OR REPLACE INTO review_assignments VALUES(?,?,?)').run(c.id,reviewer,expires)
    }
    return {outcome:reviewer?'assigned':'revoked',reviewer,expires:reviewer?expires:null}
  }
  function mutate(id,user,home,action,b) {
    const {record,c,snapshot}=load(id,user,home)
    if (record.version!==b.version) reject(409)
    if (!record.owner && (action!=='decisions'||record.approved)) reject(403)
    let event,next=id
    if (action==='assign') event=assign(c,b,user)
    else if (action==='approve') {
      if (record.approved || record.openEssential) reject(409)
      sql('UPDATE review_revisions SET approver=?,approvedAt=? WHERE id=?').run(user,now(),id)
      event={outcome:'approved'}
    } else if (action==='decisions') {
      if (record.approved && b.outcome!=='correct') reject(409)
      let question=record.questions.find(q=>q.field===b.field)
      // Adding a missed line rewrites the ingredient list, then questions regenerate.
      if(!question && b.field==='ingredients' && b.outcome==='correct')
        question={field:'ingredients',label:'Ingredients',value:snapshot.fields.ingredients||'',kind:'text'}
      event=decision(question,b,snapshot)
      if (event.outcome==='correct') {
        next=create(c,id,snapshot)
        event.child=next
      }
    } else reject(404)
    log(record,user,event)
    return next
  }
  function log(record,user,event) {
    const {name}=sql('SELECT name FROM members WHERE id=? AND active=1').get(user)
    sql('INSERT INTO review_events VALUES(?,?,?,?,?,?)').run(record.id,record.captureId,user,name,now(),JSON.stringify(event))
    sql('UPDATE review_revisions SET version=version+1 WHERE id=?').run(record.id)
  }
  function request(user,home,method,path,b,headers,reply) {
    if (path==='/api/revisions') {
      if (method==='GET') return reply(200,list(user,home))
      if (method!=='POST') reject(405)
      const id=transaction(()=>start(user,home,b))
      return reply(200,load(id,user,home).record)
    }
    const match=/^\/api\/revisions\/([\w-]+)(?:\/(assign|approve|decisions))?$/.exec(path)
    if (!match) reject(404)
    const [,id,action]=match
    if (method!==(action?'POST':'GET')) reject(405)
    const current=action?transaction(()=>mutate(id,user,home,action,b)):id
    return reply(200,load(current,user,home).record)
  }
  return {request,load,projection,transaction,
    notePublication:(record,user)=>log(record,user,{outcome:'published'})}
}
