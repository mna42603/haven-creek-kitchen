import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import vm from 'node:vm'
import {fillEmptyFields,sanitizeRecipe} from '../captures/recipe.js'

const require=createRequire(import.meta.url)
const MealChoices=require('../../meal-choices.js')
const totalsContext={}
vm.createContext(totalsContext)
vm.runInContext(readFileSync(new URL('../../ingredients.js',import.meta.url),'utf8')+'\nthis.KitchenTotals=KitchenTotals;',totalsContext)
const KitchenTotals=totalsContext.KitchenTotals

const origin='https://kitchen.example.invalid'
const workerToken='synthetic-'.repeat(4)
const recipe={
  title:'Cinnamon Toast',yield:'1 serving',
  ingredients:[
    {raw:'bread',quantity:'2',unit:'slices',item:'bread',uncertain:false},
    {raw:'butter',quantity:'1',unit:'tbsp',item:'butter',uncertain:false},
    {raw:'cinnamon sugar',quantity:'1',unit:'tsp',item:'cinnamon sugar',uncertain:false}
  ],
  steps:['Toast the bread, then spread the butter and cinnamon sugar.'],
  uncertain_spans:[],abstained:false
}

test('structured reader lines keep quantities when raw text is only the item name',()=>{
  const clean=sanitizeRecipe(recipe)
  assert.deepEqual(clean.ingredients.map(ing=>ing.raw),[
    '2 slices bread','1 tbsp butter','1 tsp cinnamon sugar'
  ])
  assert.equal(fillEmptyFields({ingredients:''},clean).ingredients,
    '2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar')
  assert.equal(fillEmptyFields({ingredients:'bread\nbutter\ncinnamon sugar'},clean).ingredients,
    '2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar')
  assert.equal(fillEmptyFields({ingredients:'2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar'},clean).ingredients,
    '2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar')
  const pinch=sanitizeRecipe({title:'Oats',ingredients:[{raw:'1 pinch salt',quantity:'1',unit:'count',item:'salt'}],steps:['Stir.']})
  assert.equal(pinch.ingredients[0].raw,'1 pinch salt')
})

async function kitchenApp(t){
  const {kitchen}=await import('../server.js')
  const root=mkdtempSync(join(tmpdir(),'quantities-'))
  const users=['cook','guest'].map(id=>({id,name:id.toUpperCase(),email:id+'@example.invalid'}))
  const inbox=new Map()
  const app=kitchen({origin,users,groups:[{id:'one',name:'One',members:['cook','guest']}],
    database:join(root,'test.db'),captureDirectory:join(root,'originals'),workerToken,
    enableReviews:true,enablePublication:true,
    send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    await new Promise(resolve=>app.close(resolve))
    rmSync(root,{recursive:true,force:true})
  })
  async function login(id){
    let cookie='',guard=''
    async function call(path,body,expected=200,method=body?'POST':'GET'){
      const headers={Host:new URL(origin).host,Origin:origin,Cookie:cookie,'X-Kitchen-Guard':guard,
        'Content-Type':method==='PUT'?'text/plain':'application/json'}
      const req=request({hostname:'127.0.0.1',port:app.address().port,agent:false,path,method,headers})
      const pending=once(req,'response')
      req.end(method==='PUT'?body:body===undefined?undefined:JSON.stringify(body))
      const [res]=await pending
      const chunks=[]
      for await(const chunk of res)chunks.push(chunk)
      const text=Buffer.concat(chunks).toString('utf8')
      assert.equal(res.statusCode,expected,method+' '+path+' returned '+res.statusCode+' '+text)
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      return path==='/'||path==='/plan'?text:JSON.parse(text)
    }
    await call('/pin',{email:id+'@example.invalid'},202)
    await call('/verify',{email:id+'@example.invalid',code:inbox.get(id+'@example.invalid')})
    const html=await call('/')
    guard=JSON.parse(html.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]).guard
    return {call,guard}
  }
  function worker(path,body){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:app.address().port,agent:false,path:'/internal/jobs/'+path,method:'POST',
        headers:{Host:new URL(origin).host,Authorization:'Bearer '+workerToken,'Content-Type':'application/json'}})
      const pending=once(req,'response')
      req.end(JSON.stringify(body))
      pending.then(async([res])=>{
        const chunks=[]
        for await(const chunk of res)chunks.push(chunk)
        const text=Buffer.concat(chunks).toString('utf8')
        resolve({status:res.statusCode,data:res.statusCode===204?null:JSON.parse(text||'null')})
      },reject)
    })
  }
  return {login,worker}
}

function shopLines(catalog,recipeId){
  const entries=MealChoices.shoppingEntries([{id:recipeId,batches:1}],catalog,false)
  const analyzed=KitchenTotals.analyze(entries,false,{})
  return KitchenTotals.shopping(analyzed.groups,{}).map(row=>row.text)
}

test('reader quantities survive draft, review, publish, republish and shopping',async t=>{
  const {login,worker}=await kitchenApp(t)
  const cook=await login('cook')
  const {id:captureId}=await cook.call('/api/captures',{})
  const path='/api/captures/'+captureId
  const original=await cook.call(path+'/sources/sheet','synthetic cinnamon toast card',200,'PUT')
  const empty={title:'',yield:'',ingredients:'',instructions:''}
  let capture=await cook.call(path,{version:1,text:'Cinnamon Toast\n2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar',
    fields:empty,pages:[{id:'p',sourceId:original.id}]},200,'PATCH')
  await cook.call(path+'/submit',{version:capture.version})
  const leased=await worker('lease',{pipelines:['v1']})
  assert.equal(leased.status,200)
  const job=leased.data
  const posted=await worker(job.id+'/result',{
    lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:recipe.ingredients.map(ing=>({pageId:job.pages[0].id,box:[0,0,1,1],raw:ing.raw,alternatives:[],
      engine:'four-pass/1',uncertain:false,reason:null})),
    recipe,quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:3,flagged_count:0,
      flagged_ratio:0,pass3_used:false,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,
      abstained:false,uncertain_spans_count:0},
    transcription:'Cinnamon Toast\n2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar'
  })
  assert.equal(posted.status,200)
  capture=await cook.call(path)
  assert.deepEqual(capture.job.result.recipe.ingredients.map(ing=>ing.raw),[
    '2 slices bread','1 tbsp butter','1 tsp cinnamon sugar'
  ])
  let rev=await cook.call('/api/revisions',{captureId,version:capture.version})
  assert.equal(rev.fields.ingredients,'2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar')
  const exact=[
    {kind:'exact',name:'bread',quantity:'2',unit:'slice'},
    {kind:'exact',name:'butter',quantity:'1',unit:'tbsp'},
    {kind:'exact',name:'cinnamon sugar',quantity:'1',unit:'tsp'}
  ]
  for(const q of rev.questions){
    const line=q.kind==='ingredient'?exact[+q.field.split('.')[1]]:undefined
    rev=await cook.call('/api/revisions/'+rev.id+'/decisions',{version:rev.version,field:q.field,outcome:'yes',line})
  }
  const approved=await cook.call('/api/revisions/'+rev.id+'/approve',{version:rev.version})
  const published=await cook.call('/api/revisions/'+approved.id+'/publish',{version:approved.version})
  let catalog=await cook.call('/recipes-preview.json')
  let publishedRecipe=catalog.find(r=>r.id===published.id)
  assert.deepEqual(publishedRecipe.ingredients.map(row=>row.text),[
    '2 slices bread','1 tbsp butter','1 tsp cinnamon sugar'
  ])
  assert.equal(publishedRecipe.ingredients[1].quantity_text,'1')
  assert.equal(publishedRecipe.ingredients[1].unit,'tbsp')
  assert.equal(publishedRecipe.ingredients[2].unit,'tsp')
  const shopping=shopLines(catalog,published.id)
  assert.ok(shopping.some(line=>/butter/.test(line)&&/tbsp/.test(line)),shopping.join(' | '))
  assert.ok(shopping.some(line=>/cinnamon sugar/.test(line)&&/tsp/.test(line)),shopping.join(' | '))
  assert.ok(shopping.some(line=>/bread/.test(line)&&/2/.test(line)),shopping.join(' | '))
  assert.equal(shopping.some(line=>line==='CHECK: bread'||line==='CHECK: butter'||line==='CHECK: cinnamon sugar'),false)

  const current=await cook.call('/api/revisions/'+approved.id)
  let child=await cook.call('/api/revisions/'+current.id+'/decisions',{
    version:current.version,field:'yield',outcome:'correct',value:'2 servings'
  })
  for(const q of child.questions){
    if(q.outcome==='yes')continue
    const line=q.kind==='ingredient'?exact[+q.field.split('.')[1]]:undefined
    child=await cook.call('/api/revisions/'+child.id+'/decisions',{version:child.version,field:q.field,outcome:'yes',line})
  }
  const republished=await cook.call('/api/revisions/'+(await cook.call('/api/revisions/'+child.id+'/approve',{version:child.version})).id+'/publish',{
    version:(await cook.call('/api/revisions/'+child.id)).version
  })
  catalog=await cook.call('/recipes-preview.json')
  publishedRecipe=catalog.find(r=>r.id===republished.id)
  assert.equal(publishedRecipe.ingredients[0].text,'2 slices bread')
  assert.equal(publishedRecipe.ingredients[1].quantity_text,'1')
  assert.equal(publishedRecipe.ingredients[1].unit,'tbsp')
  const again=shopLines(catalog,republished.id)
  assert.ok(again.some(line=>/tbsp/.test(line)&&/butter/.test(line)),again.join(' | '))
})
