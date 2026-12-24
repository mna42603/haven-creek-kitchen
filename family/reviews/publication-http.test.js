import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {once} from 'node:events'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const integrated=['../captures/store.js','./index.js'].every(file=>existsSync(new URL(file,import.meta.url)))
const origin='https://kitchen.example.invalid'

async function households(t){
  const {kitchen}=await import('../server.js')
  const root=mkdtempSync(join(tmpdir(),'publication-'))
  const users=['cook','guest','other'].map(id=>({id,name:id.toUpperCase(),email:id+'@example.invalid'}))
  const groups=[{id:'one',name:'One',members:['cook','guest']},{id:'two',name:'Two',members:['other']}]
  const inbox=new Map()
  const app=kitchen({enableReviews:true,enablePublication:true,origin,users,groups,database:join(root,'test.db'),captureDirectory:join(root,'originals'),
    send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    await new Promise(resolve=>app.close(resolve))
    rmSync(root,{recursive:true,force:true})
  })
  async function login({email}){
    let cookie='',guard=''
    async function call(path,body,expected=200,method=body?'POST':'GET'){
      const headers={Host:new URL(origin).host,Origin:origin,Cookie:cookie,'X-Kitchen-Guard':guard,
        'Content-Type':method==='PUT'?'text/plain':'application/json'}
      const req=request({hostname:'127.0.0.1',port:app.address().port,agent:false,path,method,headers})
      const pending=once(req,'response')
      req.end(method==='PUT'?body:JSON.stringify(body))
      const [res]=await pending
      res.setEncoding('utf8')
      let text=''
      for await(const chunk of res)text+=chunk
      assert.ok([expected].flat().includes(res.statusCode),method+' '+path+' returned '+res.statusCode)
      assert.match(res.headers['cache-control'],/no-store/)
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      return path==='/'?JSON.parse(text.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]):JSON.parse(text)
    }
    await call('/pin',{email},202)
    await call('/verify',{email,code:inbox.get(email)})
    const boot=await call('/')
    guard=boot.guard
    return {
      call,space:boot.space,
      edit:(r,verb,changes={},status)=>call('/api/revisions/'+r.id+'/'+verb,{version:r.version,...changes},status),
      catalog:async()=> (await call('/recipes-preview.json')).filter(r=>r.familyRevision),
      plan:(data,space=boot.space,status,rev=0)=>call('/plan',{guard,space,rev,data},status)
    }
  }
  return Promise.all(users.map(login))
}

test('publication requires approval and the owner, then preserves two independent household plans',
  {skip:integrated?false:'Requires #31 capture and #35 review services'},async t=>{
  const [cook,guest,other]=await households(t)
  const {id:captureId}=await cook.call('/api/captures',{})
  const path='/api/captures/'+captureId
  const original=await cook.call(path+'/sources/sheet','PRIVATE_ORIGINAL',200,'PUT')
  const fields={title:'Oat bowl',source:'Synthetic collection',yield:'1 serving',ingredients:'1 cup oats',instructions:'Stir.',
    notes:'PRIVATE_NOTE',story:'PRIVATE_STORY'}
  const {version}=await cook.call(path,{version:1,text:'PRIVATE_TRANSCRIPT',fields,
    pages:[{id:'p',sourceId:original.id}]},200,'PATCH')
  let rev=await cook.call('/api/revisions',{captureId,version})
  await cook.edit(rev,'publish',{},409)
  const pending={plan:[{id:'family-'+rev.id,day:'Monday',meal:'Dinner',batches:1}],pantry:'',weeks:{}}
  await cook.plan(pending,cook.space,409)
  await cook.plan({plan:[],pantry:'',weeks:{'2026-12-14':pending}},cook.space,409)
  assert.deepEqual(await other.catalog(),[])
  rev=await cook.edit(rev,'assign',{reviewer:'guest',expires:Date.now()+600000})
  for(const q of rev.questions){
    const line=q.kind==='ingredient'?{kind:'exact',name:'oats',quantity:'1',unit:'cup'}:undefined
    rev=await guest.edit(rev,'decisions',{field:q.field,outcome:'yes',line,memory:'PRIVATE_MEMORY'})
  }
  const approved=await cook.edit(rev,'approve')
  await cook.plan(pending,cook.space,409)
  await guest.edit(approved,'publish',{},[403,404])
  await other.edit(approved,'publish',{},[403,404])
  await cook.edit(rev,'publish',{},409)
  assert.deepEqual(await other.catalog(),[])
  const {id,revisionId}=await cook.edit(approved,'publish')
  assert.equal(revisionId,approved.id)
  assert.equal(id,'family-'+approved.id)
  const catalog=await other.catalog()
  assert.equal(catalog.length,1)
  const [recipe]=catalog
  assert.equal(recipe.id,id)
  assert.equal(recipe.familyRevision,true)
  assert.equal(recipe.familyPhoto,null)
  assert.equal(recipe.planning.eligible,true)
  assert.equal(recipe.planning.approved,approved.id)
  assert.equal(recipe.planning.published,approved.id)
  assert.equal(recipe.contributor,'COOK')
  assert.equal(recipe.attribution,fields.source)
  assert.doesNotMatch(JSON.stringify(recipe),/PRIVATE_|"history"|"pages"|"evidence"/)
  for(const secret of [captureId,original.id,original.sha256])assert.ok(!JSON.stringify(recipe).includes(secret))
  await other.call(path+'/sources/'+original.id,undefined,404)

  const key=JSON.stringify(['oats','us-volume']),weekStart='2026-01-05'
  function week(batches,baseAmount,bought){
    const snapshot={plan:[{id,day:'Monday',meal:'Dinner',batches}],stock:{[key]:{baseAmount}},bought,optional:false,ingredientChoices:{}}
    return {ingredientVersion:2,calendarVersion:1,...snapshot,weekStart,weeks:{[weekStart]:snapshot},pantry:''}
  }
  const first=week(1,0,{[key]:'1 cup oats'}),second=week(3,48,{})
  await cook.plan(first,other.space,403)
  await cook.plan(first)
  await other.plan(second)
  assert.deepEqual((await guest.call('/')).initial,first)
  assert.deepEqual((await other.call('/')).initial,second)

  const current=await cook.call('/api/revisions/'+approved.id)
  assert.equal(current.published,true)
  await cook.edit(current,'publish',{},409)
  const child=await cook.edit(current,'decisions',{field:'ingredient.0',outcome:'correct',value:'1/2 cup oats'})
  assert.notEqual(child.id,approved.id)
  assert.equal(child.parent,approved.id)
  assert.ok(!child.approved&&child.openEssential>0)
  assert.equal(child.published,false)
  await cook.edit(child,'publish',{},409)
  // A previously published parent must not make the corrected child plannable.
  const next={...pending,plan:[{...pending.plan[0],id:'family-'+child.id}]}
  await cook.plan(next,cook.space,409,1)
  await cook.plan({...first,weeks:{[weekStart]:next}},cook.space,409,1)
  await cook.edit(current,'publish',{},409)
  assert.deepEqual(await other.catalog(),catalog)
  assert.deepEqual((await cook.call('/')).initial,first)
  assert.deepEqual((await other.call('/')).initial,second)
})

test('republish migrates other households meal plans onto the new family recipe id',
  {skip:integrated?false:'Requires #31 capture and #35 review services'},async t=>{
  const [cook,,other]=await households(t)
  const {id:captureId}=await cook.call('/api/captures',{})
  const path='/api/captures/'+captureId
  const original=await cook.call(path+'/sources/sheet','PRIVATE_ORIGINAL',200,'PUT')
  const fields={title:'Sample Plan Keep',source:'Synthetic collection',yield:'1 serving',ingredients:'1 cup oats',instructions:'Stir.'}
  const {version}=await cook.call(path,{version:1,text:'1 cup oats',fields,pages:[{id:'p',sourceId:original.id}]},200,'PATCH')
  let rev=await cook.call('/api/revisions',{captureId,version})
  for(const q of rev.questions){
    const line=q.kind==='ingredient'?{kind:'exact',name:'oats',quantity:'1',unit:'cup'}:undefined
    rev=await cook.edit(rev,'decisions',{field:q.field,outcome:'yes',line})
  }
  const approved=await cook.edit(rev,'approve')
  const published=await cook.edit(approved,'publish')
  const current=await cook.call('/api/revisions/'+approved.id)
  const weekStart='2026-01-05'
  const planned={plan:[{id:published.id,day:'Monday',meal:'Dinner',batches:1}],pantry:'',optional:false,stock:{},bought:{},ingredientChoices:{},
    ingredientVersion:2,calendarVersion:1,weekStart,weeks:{}}
  planned.weeks[weekStart]={plan:planned.plan,pantry:'',optional:false,stock:{},bought:{},ingredientChoices:{}}
  await other.plan(planned)
  const child=await cook.edit(current,'decisions',{field:'yield',outcome:'correct',value:'2 servings'})
  let next=child
  for(const q of next.questions){
    if(q.outcome==='yes')continue
    const line=q.kind==='ingredient'?{kind:'exact',name:'oats',quantity:'1',unit:'cup'}:undefined
    next=await cook.edit(next,'decisions',{field:q.field,outcome:'yes',line})
  }
  const republished=await cook.edit(await cook.edit(next,'approve'),'publish')
  assert.notEqual(republished.id,published.id)
  const catalog=await other.catalog()
  assert.equal(catalog.length,1)
  assert.equal(catalog[0].id,republished.id)
  const boot=await other.call('/')
  assert.equal(boot.initial.plan[0].id,republished.id)
  assert.equal(boot.initial.weeks[weekStart].plan[0].id,republished.id)
  assert.equal(boot.rev>1,true)
})
