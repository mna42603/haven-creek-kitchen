import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const origin='https://kitchen.example.invalid'

async function households(t){
  const {kitchen}=await import('../server.js')
  const root=mkdtempSync(join(tmpdir(),'unpublish-'))
  const users=[
    {id:'cook',name:'COOK',email:'cook@example.invalid'},
    {id:'guest',name:'GUEST',email:'guest@example.invalid'},
    {id:'admin',name:'ADMIN',email:'admin@example.invalid',admin:true},
    {id:'other',name:'OTHER',email:'other@example.invalid'}
  ]
  const groups=[
    {id:'one',name:'One',members:['cook','guest','admin']},
    {id:'two',name:'Two',members:['other']}
  ]
  const inbox=new Map()
  const app=kitchen({enableReviews:true,enablePublication:true,origin,users,groups,database:join(root,'test.db'),captureDirectory:join(root,'originals'),
    send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    await new Promise(resolve=>app.close(resolve))
    rmSync(root,{recursive:true,force:true})
  })
  async function login(id){
    let cookie='',guard=''
    async function call(path,body,expected=200,method=body?'POST':'GET',extra={}){
      const headers={Host:new URL(origin).host,Origin:extra.origin||origin,Cookie:cookie,'X-Kitchen-Guard':guard,
        'Content-Type':method==='PUT'?'text/plain':'application/json',...extra.headers}
      const req=request({hostname:'127.0.0.1',port:app.address().port,agent:false,path,method,headers})
      const pending=once(req,'response')
      req.end(method==='PUT'?body:body===undefined?undefined:JSON.stringify(body))
      const [res]=await pending
      const chunks=[]
      for await(const chunk of res)chunks.push(chunk)
      const text=Buffer.concat(chunks).toString('utf8')
      assert.ok([expected].flat().includes(res.statusCode),method+' '+path+' returned '+res.statusCode+' '+text)
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      const type=res.headers['content-type']||''
      if(method==='GET'&&(path==='/'||path==='/plan'||path==='/index.html'))return text
      return type.includes('application/json')?JSON.parse(text):text
    }
    if(id){
      await call('/pin',{email:id+'@example.invalid'},202)
      await call('/verify',{email:id+'@example.invalid',code:inbox.get(id+'@example.invalid')})
      const html=await call('/')
      guard=JSON.parse(html.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]).guard
    }
    return {
      call,guard,cookie:()=>cookie,
      edit:(r,verb,changes={},status=200)=>call('/api/revisions/'+r.id+'/'+verb,{version:r.version,...changes},status),
      catalog:async()=> (await call('/recipes-preview.json')).filter(r=>r.familyRevision)
    }
  }
  return {login,anon:()=>login(null),port:()=>app.address().port}
}

async function publishToast(cook){
  const {id:captureId}=await cook.call('/api/captures',{})
  const path='/api/captures/'+captureId
  const original=await cook.call(path+'/sources/sheet','synthetic toast card',200,'PUT')
  const fields={title:'Cinnamon Toast',source:'Synthetic collection',yield:'1 serving',
    ingredients:'2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar',instructions:'Toast and spread.'}
  const {version}=await cook.call(path,{version:1,text:fields.ingredients,fields,
    pages:[{id:'p',sourceId:original.id}]},200,'PATCH')
  let rev=await cook.call('/api/revisions',{captureId,version})
  const exact=[
    {kind:'exact',name:'bread',quantity:'2',unit:'slice'},
    {kind:'exact',name:'butter',quantity:'1',unit:'tbsp'},
    {kind:'exact',name:'cinnamon sugar',quantity:'1',unit:'tsp'}
  ]
  for(const q of rev.questions){
    const line=q.kind==='ingredient'?exact[+q.field.split('.')[1]]:undefined
    rev=await cook.edit(rev,'decisions',{field:q.field,outcome:'yes',line})
  }
  const approved=await cook.edit(rev,'approve')
  const published=await cook.edit(approved,'publish')
  return {approved,published,captureId}
}

test('unpublish and delete are permission gated and clear meal-plan references',async t=>{
  const {login,anon}=await households(t)
  const cook=await login('cook'),guest=await login('guest'),admin=await login('admin'),other=await login('other')
  const visitor=await anon()
  const {approved,published}=await publishToast(cook)
  const week={plan:[{id:published.id,day:'Monday',meal:'Breakfast',batches:1}],pantry:'',weeks:{}}
  await cook.call('/plan',{guard:cook.guard,space:'group-one',rev:0,data:week})
  await other.call('/plan',{guard:other.guard,space:'group-two',rev:0,data:week})

  await visitor.call('/api/revisions/'+approved.id+'/unpublish',{version:approved.version},401)
  await visitor.call('/api/revisions/'+approved.id+'/delete',{version:approved.version},401)
  await guest.edit(approved,'unpublish',{},403)
  await other.edit(approved,'delete',{},403)
  await cook.call('/api/revisions/'+approved.id+'/unpublish',{version:approved.version},403,'POST',{origin:'https://other.invalid'})

  assert.equal((await other.catalog()).length,1)
  const removed=await cook.edit(approved,'unpublish')
  assert.equal(removed.removed,true)
  assert.deepEqual(await cook.catalog(),[])
  assert.deepEqual(await other.catalog(),[])
  const cookPlan=JSON.parse((await cook.call('/')).match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]).initial
  const otherPlan=JSON.parse((await other.call('/')).match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]).initial
  assert.deepEqual(cookPlan.plan,[])
  assert.deepEqual(otherPlan.plan,[])

  const again=await publishToast(cook)
  await admin.edit(again.approved,'delete')
  assert.deepEqual(await admin.catalog(),[])
})

test('GET /plan serves the meal-plan page and logout clears an active session',async t=>{
  const {login,anon}=await households(t)
  const cook=await login('cook')
  const visitor=await anon()
  const guestPage=await visitor.call('/plan')
  assert.match(guestPage,/Family sign-in/)
  const planPage=await cook.call('/plan')
  assert.match(planPage,/Weekly Meal Plan/)
  assert.match(planPage,/family-data/)
  assert.equal((await cook.call('/plan',undefined,200,'GET')).includes('404'),false)

  await cook.call('/logout',{guard:cook.guard},403,'POST',{origin:'https://other.invalid'})
  const stillIn=await cook.call('/')
  assert.match(stillIn,/family-data/)
  await cook.call('/logout',{guard:cook.guard})
  await cook.call('/recipes-preview.json',undefined,401)
  await cook.call('/logout',{guard:cook.guard},401)
})
