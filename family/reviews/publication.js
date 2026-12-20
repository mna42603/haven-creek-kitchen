import {createHash} from 'node:crypto'
import MealChoices from '../../meal-choices.js'

function reject(status) {throw Object.assign(Error('Publication rejected'),{status})}

// Accept the baseline JPEG canvas thumbnail, never original files, EXIF,
// comments, embedded thumbnails, arbitrary URLs or a second image.
export function thumbnail(photo,by,at) {
  if (photo===undefined) return null
  const prefix='data:image/jpeg;base64,'
  if (photo?.approved!==true || typeof photo.credit!=='string' || !photo.credit.trim() ||
      photo.credit.length>100 || typeof photo.data!=='string' ||
      photo.data.length>900000 || !photo.data.startsWith(prefix)) reject(400)
  const bytes=Buffer.from(photo.data.slice(prefix.length),'base64')
  if (bytes.length<100 || prefix+bytes.toString('base64')!==photo.data ||
      bytes.readUInt16BE(0)!==0xffd8 || bytes.readUInt16BE(bytes.length-2)!==0xffd9) reject(400)
  let frame=false,scan=false
  for (let pos=2;pos+4<bytes.length;) {
    const marker=bytes.readUInt16BE(pos),size=bytes.readUInt16BE(pos+2)
    if (size<2 || pos+2+size>=bytes.length-2) reject(400)
    if (marker===0xffe0) {
      if (size!==16 || bytes.toString('latin1',pos+4,pos+9)!=='JFIF\0') reject(400)
    } else if (marker===0xffc0) {
      if (frame || size!==17 || bytes.readUInt16BE(pos+5)!==480 || bytes.readUInt16BE(pos+7)!==640) reject(400)
      frame=true
    } else if (marker===0xffda) {
      if (!frame) reject(400)
      for (let i=pos+2+size;i<bytes.length-2;i++) {
        if (bytes[i]===255 && bytes[i+1]!==0 && (bytes[i+1]<208 || bytes[i+1]>215)) reject(400)
      }
      scan=true
      break
    } else if (![0xffdb,0xffc4,0xffdd].includes(marker)) reject(400)
    pos+=2+size
  }
  if (!scan) reject(400)
  return {data:photo.data,credit:photo.credit.trim(),by,at,sha256:createHash('sha256').update(bytes).digest('hex')}
}

export function publicationService(db,now,reviews) {
  const sql=q=>db.prepare(q)
  db.exec('CREATE TABLE IF NOT EXISTS family_publications(revision TEXT PRIMARY KEY, author TEXT, publishedAt INTEGER, recipe TEXT NOT NULL)')
  const list=()=>sql('SELECT recipe FROM family_publications ORDER BY rowid').all().map(r=>JSON.parse(r.recipe))
  function publish(id,user,home,b) {
    const {record:r,c}=reviews.load(id,user,home)
    if (!r.owner) reject(403)
    if (r.version!==b.version || !r.approved || r.openEssential!==0 ||
        sql('SELECT 1 FROM family_publications WHERE revision=?').get(id)) reject(409)
    const planning={...reviews.projection(r),published:id}
    const catalog=new Map(list().map(recipe=>[recipe.revisionId,recipe.planning]))
    catalog.set(id,planning)
    // Validate optional components too, even if the first household omits them.
    const result=MealChoices.evaluate(id,catalog,'1',true)
    if (!result.eligible || result.lines.some(line=>Object.hasOwn(Object.prototype,line.ingredient.toLowerCase()))) reject(409)
    planning.eligible=true
    const contributor=sql('SELECT name FROM members WHERE id=? AND active=1').get(user).name
    const at=now()
    const previous=sql(`SELECT p.revision,p.recipe FROM family_publications p
      JOIN review_revisions r ON r.id=p.revision
      WHERE r.capture=? AND p.revision<>? ORDER BY p.rowid DESC`).all(c.id,id)
      .map(row=>({revision:row.revision,recipe:JSON.parse(row.recipe)}))
    let familyPhoto=thumbnail(b.photo,contributor,at)
    if (familyPhoto && sql('SELECT 1 FROM originals WHERE capture=? AND sha256=?').get(c.id,familyPhoto.sha256)) reject(400)
    if (!familyPhoto && b.photo===undefined) familyPhoto=previous[0]?.recipe.familyPhoto||null
    // Deliberate allowlist. Raw scans, evidence, private notes, memories and
    // access grants are never part of the cross-household cookbook.
    const recipe={
      id:'family-'+id,revisionId:id,familyRevision:true,status:'reviewed',planning,
      title:r.fields.title,yield:r.fields.yield,category:'Family recipe',
      meal_types:['Breakfast','Lunch','Dinner','Snack'],contributorId:user,contributor,
      attribution:r.fields.source||'',familyPhoto,publishedAt:at,
      instructions:r.fields.instructions.split(/\r?\n/).filter(s=>s.trim()),
      ingredients:planning.lines.map(line=>({text:line.raw,ingredient:line.name||null})),notes:[]
    }
    sql('INSERT INTO family_publications VALUES(?,?,?,?)').run(id,user,at,JSON.stringify(recipe))
    for (const row of previous) {
      migratePlanIds('family-'+row.revision,'family-'+id)
      sql('DELETE FROM family_publications WHERE revision=?').run(row.revision)
    }
    reviews.notePublication(r,user)
    return {id:recipe.id,revisionId:id}
  }
  function request(user,home,method,path,b,headers,reply) {
    const match=/^\/api\/revisions\/([\w-]+)\/publish$/.exec(path)
    if (!match) reject(404)
    if (method!=='POST') reject(405)
    return reply(200,reviews.transaction(()=>publish(match[1],user,home,b)))
  }
  function rewritePlanIds(data,fromId,toId) {
    let changed=false
    const rewrite=week=>{
      if (!week || !Array.isArray(week.plan)) return
      for (const meal of week.plan) {
        if (meal.id===fromId) { meal.id=toId; changed=true }
      }
    }
    rewrite(data)
    if (data?.weeks && typeof data.weeks==='object')
      for (const week of Object.values(data.weeks)) rewrite(week)
    return changed
  }
  function migratePlanIds(fromId,toId) {
    if (!sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='plans'").get()) return
    for (const row of sql('SELECT space,data FROM plans').all()) {
      const data=JSON.parse(row.data)
      if (rewritePlanIds(data,fromId,toId))
        sql('UPDATE plans SET revision=revision+1,data=? WHERE space=?').run(JSON.stringify(data),row.space)
    }
  }
  function validPlan(data) {
    const published=sql('SELECT 1 FROM family_publications WHERE revision=?')
    return [data,...Object.values(data.weeks)].every(w=>w.plan.every(p=>
      !/^family-[a-f0-9-]{36}$/.test(p.id)||!!published.get(p.id.slice(7))))
  }
  return {list,request,validPlan}
}
