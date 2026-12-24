import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {reviewService} from './index.js'

// Synthetic version of the required #21 tables for independent branch checks.
function fixture(t) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    CREATE TABLE members(id TEXT,home TEXT,active INTEGER,name TEXT);
    INSERT INTO members VALUES('a','h',1,'Cook'),('b','h',1,'Guest'),('c','other',1,'Relative');
    CREATE TABLE captures(id TEXT,owner TEXT,home TEXT,updated INTEGER,version INTEGER,fields TEXT,pages TEXT,text TEXT);
    CREATE TABLE originals(id TEXT,capture TEXT,ready INTEGER,type TEXT,sha256 TEXT,size INTEGER);
    INSERT INTO originals VALUES('s','card',1,'image/png','hash',10);
    CREATE TABLE capture_grants(capture TEXT,reviewer TEXT,expires INTEGER,PRIMARY KEY(capture,reviewer));
    CREATE TABLE capture_jobs(capture TEXT,version INTEGER,state TEXT,pipeline TEXT,result TEXT);
  `)
  const fields={title:'Oats',yield:'1 bowl',ingredients:'1/2 cup oats\nSalt to taste',instructions:'Stir.'}
  const pages=[{id:'p',sourceId:'s',rotation:90,crop:[0,0,1,1]}]
  const evidence=[{pageId:'p',box:[.2,.1,.3,.4],raw:null,engine:'test/1',alternatives:['1/2'],abstain:true,uncertain:true}]
  db.prepare("INSERT INTO captures VALUES('card','a','h',1,2,?,?,'Unchanged')").run(JSON.stringify(fields),JSON.stringify(pages))
  db.prepare("INSERT INTO capture_jobs VALUES('card',2,'done','v1',?)").run(JSON.stringify({evidence}))
  const service=reviewService(db,()=>10)
  const call=(user,path,body)=>service.request(user,user==='c'?'other':'h',body?'POST':'GET','/api/revisions'+path,body,{},(_,r)=>r)
  const start=()=>call('a','',{captureId:'card',version:2})
  const post=(r,verb,b,user='a')=>call(user,'/'+r.id+'/'+verb,{version:r.version,...b})
  return {db,service,call,start,post}
}
test('review freezes evidence and derives the #24 projection only from exact-revision decisions',t=>{
  const {service,start,post}=fixture(t)
  let r=start()
  assert.equal(start().id,r.id)
  assert.equal(r.pages[0].sha256,'hash')
  const q=r.questions.find(x=>x.kind==='evidence')
  assert.deepEqual(q.box,[.2,.1,.3,.4])
  assert.throws(()=>post(r,'decisions',{field:q.field,outcome:'yes'}),{status:400})
  r=post(r,'decisions',{field:q.field,outcome:'correct',value:'1/2'})
  assert.equal(r.evidence[0].raw,null)
  assert.equal(r.readings[0],'1/2')
  assert.equal(r.history[0].index,0)
  const exact={kind:'exact',name:'oats',unit:'cup',quantity:'1/2'}
  for (const change of [{unit:'T'},{quantity:'1/0'},{quantity:'1-2'},{unit:'can'}])
    assert.throws(()=>post(r,'decisions',{field:'ingredient.0',outcome:'yes',line:{...exact,...change}}),{status:400})
  for (const question of r.questions) {
    r=post(r,'decisions',{field:question.field,outcome:'yes',line:question.field==='ingredient.0'?exact:{kind:'manual'},by:'fake'})
  }
  assert.equal(service.projection(r).approved,null)
  r=post(r,'approve')
  const projected=service.projection(r)
  assert.equal(projected.approved,r.id)
  assert.equal(projected.lines[0].quantity,'1/2')
  assert.equal(projected.lines[1].kind,'manual')
  assert.ok(r.history.every(h=>h.by==='Cook'))
  const next=post(r,'decisions',{field:'ingredient.0',outcome:'correct',value:'3/4 cup oats'})
  assert.equal(next.parent,r.id)
  assert.ok(!next.approved && next.openEssential===1)
  assert.equal(next.questions.find(q=>q.field==='ingredient.0').outcome,null)
  assert.equal(next.questions.find(q=>q.field==='title').outcome,'yes')
  assert.throws(()=>post(r,'approve'),{status:409})
})

test('blank yield and directions can be confirmed as not on the card',t=>{
  const {db,start,post}=fixture(t)
  db.prepare("UPDATE captures SET fields=? WHERE id='card'").run(JSON.stringify({title:'Oats',yield:'',ingredients:'1/2 cup oats',instructions:''}))
  let r=start()
  assert.equal(r.questions.find(q=>q.field==='yield').value,'')
  r=post(r,'decisions',{field:'yield',outcome:'yes'})
  r=post(r,'decisions',{field:'instructions',outcome:'yes'})
  assert.equal(r.questions.find(q=>q.field==='yield').outcome,'yes')
  assert.equal(r.questions.find(q=>q.field==='instructions').outcome,'yes')
})

test('unsure answers stay open and keep approval blocked',t=>{
  const {start,post}=fixture(t)
  let r=start()
  r=post(r,'decisions',{field:'title',outcome:'unsure'})
  assert.equal(r.questions.find(q=>q.field==='title').outcome,'unsure')
  assert.ok(r.openEssential>0)
  assert.throws(()=>post(r,'approve'),{status:409})
})
test('a read grant cannot write, reassignment revokes and capture changes invalidate access',t=>{
  const {db,start,post,call}=fixture(t)
  let r=start()
  const path='/'+r.id
  const grant=db.prepare("INSERT OR REPLACE INTO capture_grants VALUES('card','b',99)")
  grant.run()
  assert.throws(()=>call('b',path),{status:404})
  r=post(r,'assign',{reviewer:'b',expires:99})
  assert.throws(()=>post(r,'approve',{},'b'),{status:403})
  grant.run()
  assert.throws(()=>call('b',path),{status:404})
  r=post(r,'assign',{reviewer:'b',expires:99})
  assert.throws(()=>post(r,'assign',{reviewer:'c',expires:99}),{status:400})
  r=post(r,'assign',{reviewer:'b',expires:99})
  assert.equal(call('b',path).owner,false)
  db.exec("UPDATE captures SET version=3 WHERE id='card'")
  assert.equal(db.prepare('SELECT count(*) n FROM capture_grants').get().n,0)
  assert.throws(()=>call('b',path),{status:404})
  assert.throws(()=>call('a',path),{status:409})
})

test('review API keeps per-ingredient uncertain flags, reasons and quality metadata',t=>{
  const {db,start}=fixture(t)
  db.prepare("UPDATE captures SET fields=?, text='' WHERE id='card'").run(JSON.stringify({title:'',yield:'',ingredients:'',instructions:''}))
  db.prepare("UPDATE capture_jobs SET result=? WHERE capture='card'").run(JSON.stringify({
    evidence:[{pageId:'p',box:[.2,.1,.3,.4],raw:'1/2 cup oats',engine:'four-pass/1',alternatives:[],uncertain:true,reason:'quantity_uncertain',review_reasons:['Confirm the amount']}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[{raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['<img src=x onerror=alert(1)>']}],steps:['Stir.'],uncertain_spans:[],abstained:false},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:1,flagged_count:1,flagged_ratio:1,pass3_used:true,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,abstained:false,uncertain_spans_count:0}
  }))
  const r=start()
  assert.equal(r.fields.title,'Oat bowl')
  assert.equal(r.fields.ingredients,'1/2 cup oats')
  assert.equal(r.recipe.ingredients[0].uncertain,true)
  assert.equal(r.quality.flagged_count,1)
  assert.equal(r.readerEngine,'local')
  const q=r.questions.find(x=>x.kind==='ingredient')
  assert.equal(q.uncertain,true)
  assert.deepEqual(q.review_reasons,['<img src=x onerror=alert(1)>'])
})
test('a cloud fallback result opens a new review revision with engine metadata',t=>{
  const {db,start}=fixture(t)
  const first=start()
  assert.equal(first.readerEngine,'local')
  db.prepare("UPDATE capture_jobs SET result=? WHERE capture='card'").run(JSON.stringify({
    evidence:[{pageId:'p',box:[.2,.1,.3,.4],raw:'1 cup oats',engine:'cloud_fallback/1',alternatives:[],uncertain:false,reason:null}],
    readerEngine:'cloud_fallback',readerModel:'synthetic-vision',readerTier:'flagship',readerReason:'manual'
  }))
  const second=start()
  assert.notEqual(second.id,first.id)
  assert.equal(second.readerEngine,'cloud_fallback')
  assert.equal(second.readerModel,'synthetic-vision')
  assert.equal(second.readerTier,'flagship')
  assert.equal(second.readerReason,'manual')
  assert.equal(start().id,second.id)
})
test('refreshing a cloud revision keeps deliberate field edits',t=>{
  const {db,start,post}=fixture(t)
  let first=start()
  first=post(first,'decisions',{field:'title',outcome:'correct',value:'Edited oat bowl'})
  assert.equal(first.fields.title,'Edited oat bowl')
  db.prepare("UPDATE capture_jobs SET result=? WHERE capture='card'").run(JSON.stringify({
    evidence:[{pageId:'p',box:[.2,.1,.3,.4],raw:'1 cup oats',engine:'cloud_fallback/1',alternatives:[],uncertain:false,reason:null}],
    recipe:{title:'Cloud oats',yield:'1 bowl',ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats'}],steps:['Stir.']},
    readerEngine:'cloud_fallback',readerModel:'synthetic-vision',readerTier:'flagship',readerReason:'manual'
  }))
  const second=start()
  assert.notEqual(second.id,first.id)
  assert.equal(second.readerEngine,'cloud_fallback')
  assert.equal(second.fields.title,'Edited oat bowl')
  assert.equal(second.parent,first.id)
})
test('a multipage ingredient uses the selected original and server crop across revisions',t=>{
  const {db,start,post}=fixture(t)
  const pages=[{id:'front',sourceId:'s',crop:[0,0,1,1]},{id:'back',sourceId:'s',crop:[0,.5,1,.5]}]
  db.prepare('UPDATE captures SET pages=?').run(JSON.stringify(pages))
  const r=start(),field='ingredient.0'
  const item=record=>record.questions.find(q=>q.field===field)
  assert.equal(item(r).pageId,undefined)
  const yes={field,outcome:'yes',line:{kind:'exact',name:'oats',quantity:'1/2',unit:'cup'}}
  for(const pageId of [undefined,'missing'])
    assert.throws(()=>post(r,'decisions',{...yes,pageId}),{status:400})
  const saved=post(r,'decisions',{...yes,pageId:'back',box:[0,0,1,1]})
  assert.equal(item(saved).pageId,'back')
  assert.deepEqual(saved.history.at(-1).box,pages[1].crop)
  const next=post(saved,'decisions',{field,outcome:'correct',value:'1 cup oats'})
  assert.equal(item(next).pageId,'back')
  assert.equal(item(next).outcome,null)
})
test('adding a missed ingredient line regenerates questions and keeps publish blocked until checked',t=>{
  const {start,post}=fixture(t)
  let r=start()
  const evidence=r.questions.find(q=>q.kind==='evidence')
  if(evidence)r=post(r,'decisions',{field:evidence.field,outcome:'correct',value:'1/2'})
  for (const question of r.questions)
    r=post(r,'decisions',{field:question.field,outcome:'yes',line:question.kind==='ingredient'?{kind:'manual'}:undefined})
  assert.equal(r.openEssential,0)
  r=post(r,'approve')
  assert.equal(r.approved,true)
  const next=post(r,'decisions',{field:'ingredients',outcome:'correct',value:'1/2 cup oats\nSalt to taste\n1 tsp vanilla'})
  assert.equal(next.fields.ingredients,'1/2 cup oats\nSalt to taste\n1 tsp vanilla')
  assert.equal(next.questions.find(q=>q.field==='ingredient.2').value,'1 tsp vanilla')
  assert.equal(next.questions.find(q=>q.field==='ingredient.0').outcome,'yes')
  assert.equal(next.questions.find(q=>q.field==='ingredient.2').outcome,null)
  assert.ok(!next.approved && next.openEssential>=1)
  assert.throws(()=>post(next,'approve'),{status:409})
})
test('removing a flagged ingredient drops that question and empty ingredients stay unpublished',t=>{
  const {db,start,post}=fixture(t)
  db.prepare("UPDATE captures SET fields=?, text='' WHERE id='card'").run(JSON.stringify({title:'',yield:'',ingredients:'',instructions:''}))
  db.prepare("UPDATE capture_jobs SET result=? WHERE capture='card'").run(JSON.stringify({
    evidence:[{pageId:'p',box:[.2,.1,.3,.4],raw:'1/2 cup oats',engine:'four-pass/1',alternatives:[],uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[
      {raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']},
      {raw:'1 pinch salt',quantity:'1',unit:'count',item:'salt',uncertain:false}
    ],steps:['Stir.','Serve.'],uncertain_spans:[],abstained:false}
  }))
  let r=start()
  const flagged=r.questions.find(q=>q.field==='ingredient.0')
  assert.equal(flagged.uncertain,true)
  assert.ok(r.openEssential>0)
  r=post(r,'decisions',{field:'ingredients',outcome:'correct',value:'1 pinch salt'})
  assert.equal(r.fields.ingredients,'1 pinch salt')
  assert.equal(r.questions.filter(q=>q.kind==='ingredient').length,1)
  assert.equal(r.questions.find(q=>q.kind==='ingredient').value,'1 pinch salt')
  assert.equal(r.questions.some(q=>q.kind==='ingredient'&&q.value==='1/2 cup oats'),false)
  assert.equal(r.questions.find(q=>q.field==='ingredient.0').uncertain,undefined)
  r=post(r,'decisions',{field:'instructions',outcome:'correct',value:'Serve.'})
  assert.equal(r.fields.instructions,'Serve.')
  const empty=post(r,'decisions',{field:'ingredients',outcome:'correct',value:''})
  assert.equal(empty.fields.ingredients,'')
  assert.equal(empty.questions.find(q=>q.field==='ingredients').value,'')
  assert.ok(empty.openEssential>0)
  assert.throws(()=>post(empty,'decisions',{field:'ingredients',outcome:'yes'}),{status:400})
  assert.throws(()=>post(empty,'approve'),{status:409})
})
