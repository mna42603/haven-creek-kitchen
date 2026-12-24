import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {request} from 'node:http'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const integrated=existsSync(new URL('../captures/store.js',import.meta.url))
const origin='https://kitchen.example.invalid'
const revisions='/api/revisions'

// Exercise the actual session, request guard and revocation paths through a loopback proxy fixture.
async function service(t){
  const {kitchen}=await import('../server.js')
  const root=mkdtempSync(join(tmpdir(),'review-'))
  const users=['owner','reviewer','other'].map(id=>({id,name:id.toUpperCase(),email:id+'@example.invalid'}))
  const groups=[{id:'home',name:'House',members:['owner','reviewer']},{id:'away',name:'Other',members:['other']}]
  const inbox=new Map()
  let time=100000
  const app=kitchen({enableReviews:true,enablePublication:true,origin,users,groups,database:join(root,'family.db'),captureDirectory:join(root,'originals'),
    now:()=>time,send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    await new Promise(resolve=>app.close(resolve))
    rmSync(root,{recursive:true,force:true})
  })
  async function login(id){
    let cookie='',guard=''
    async function call(path,body,expected=200,method=body?'POST':'GET'){
      const type=Buffer.isBuffer(body)?'image/png':'application/json'
      const headers={Host:new URL(origin).host,Origin:origin,Cookie:cookie,'X-Kitchen-Guard':guard,'Content-Type':type}
      const req=request({hostname:'127.0.0.1',port:app.address().port,agent:false,path,method,headers})
      const pending=once(req,'response')
      req.end(Buffer.isBuffer(body)?body:JSON.stringify(body))
      const [res]=await pending,chunks=[]
      for await(const chunk of res)chunks.push(chunk)
      assert.ok([expected].flat().includes(res.statusCode),method+' '+path+' returned '+res.statusCode)
      assert.match(res.headers['cache-control'],/no-store/)
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      const data=Buffer.concat(chunks)
      return res.headers['content-type'].startsWith('application/json')?JSON.parse(data):data
    }
    const email=id+'@example.invalid'
    await call('/pin',{email},202)
    await call('/verify',{email,code:inbox.get(email)})
    const html=(await call('/review.html')).toString()
    guard=JSON.parse(html.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]).guard
    return {
      call,
      edit:(rev,action,changes={},status)=>call(revisions+'/'+rev.id+'/'+action,{version:rev.version,...changes},status),
      remove:id=>call('/members/remove',{id,guard})
    }
  }
  return {login,tick:ms=>time+=ms}
}

test('private review across accounts, conflicts, grant removal and exact revision approval',
  {skip:integrated?false:'Requires the capture API from #31'},async t=>{
  const {login,tick}=await service(t)
  const owner=await login('owner'),reviewer=await login('reviewer'),other=await login('other')
  const {id:captureId}=await owner.call('/api/captures',{})
  const capture='/api/captures/'+captureId
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64')
  const {id:sourceId}=await owner.call(capture+'/sources/front',png,200,'PUT')
  const source=capture+'/sources/'+sourceId
  const fields={title:'Test oat bowl',yield:'1 serving',ingredients:'1 cup oats',instructions:'Stir.'}
  const {version}=await owner.call(capture,{version:1,text:'1 cup oats',fields,pages:[{id:'p1',sourceId}]},200,'PATCH')
  const started=await owner.call(revisions,{captureId,version},[200,201])
  const path=revisions+'/'+started.id
  for(const person of [reviewer,other]){
    assert.deepEqual(await person.call(revisions),[])
    await person.call(path,undefined,404)
    await person.call(source,undefined,404)
  }
  const grant={reviewer:'reviewer',expires:200000}
  let rev=await owner.edit(started,'assign',grant)
  assert.deepEqual(await reviewer.call(source),png)
  assert.equal((await reviewer.call(path)).owner,false)
  await reviewer.edit(rev,'assign',{...grant,reviewer:'other'},[403,404])
  await other.call(source,undefined,404)
  await other.edit(rev,'decisions',{field:'title',outcome:'yes'},404)
  tick(100001)
  await reviewer.call(source,undefined,404)
  await reviewer.call(path,undefined,404)
  grant.expires=400000
  rev=await owner.edit(await owner.call(path),'assign',grant)
  rev=await owner.edit(rev,'assign',{reviewer:null})
  await reviewer.call(source,undefined,404)
  await reviewer.call(path,undefined,404)
  rev=await owner.edit(rev,'assign',grant)
  const {field}=rev.questions.find(q=>q.kind==='ingredient')
  for(const q of rev.questions.filter(q=>q.field!==field))
    rev=await owner.edit(rev,'decisions',{field:q.field,outcome:'yes'})
  const unsure=await reviewer.edit(rev,'decisions',{field,outcome:'unsure'})
  assert.equal(unsure.openEssential,1)
  assert.equal(unsure.approved,false)
  await owner.edit(unsure,'approve',{},[400,409,422])
  const correction={field,outcome:'correct',value:'1/2 cup oats',memory:'Sunday breakfast'}
  const corrected=await reviewer.edit(unsure,'decisions',correction)
  assert.notEqual(corrected.id,rev.id)
  await owner.edit(unsure,'decisions',{...correction,value:'2 cups oats'},409)
  assert.equal(corrected.approved,false)
  assert.equal(corrected.questions.find(q=>q.field===field).outcome,null)
  assert.ok(corrected.questions.filter(q=>q.field!==field).every(q=>q.outcome==='yes'))
  assert.ok(corrected.openEssential>=1)
  const current=revisions+'/'+corrected.id
  rev=await owner.call(current)
  assert.equal(rev.fields.ingredients,'1/2 cup oats')
  assert.equal(rev.text,'1 cup oats')
  assert.ok(rev.history.some(h=>h.by==='REVIEWER'&&h.outcome==='correct'&&h.memory===correction.memory))
  await owner.remove('reviewer')
  await reviewer.call(current,undefined,401)
  await reviewer.call(source,undefined,401)
  rev=await owner.call(current)
  for(const q of rev.questions){
    const line=q.kind==='ingredient'?{kind:'exact',name:'oats',quantity:'1/2',unit:'cup'}:undefined
    rev=await owner.edit(rev,'decisions',{field:q.field,outcome:'yes',line})
  }
  assert.equal(rev.openEssential,0)
  const approved=await owner.edit(rev,'approve')
  assert.equal(approved.approved,true)
  assert.equal(approved.id,corrected.id)
  assert.ok(!(await other.call('/recipes-preview.json')).some(r=>r.title===fields.title))
})
