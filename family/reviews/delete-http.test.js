import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {request} from 'node:http'
import {existsSync,mkdtempSync,rmSync,writeFileSync,symlinkSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'

const origin='https://kitchen.example.invalid'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64')

async function service(t){
  const {kitchen}=await import('../server.js')
  const root=mkdtempSync(join(tmpdir(),'draft-delete-'))
  const users=[
    {id:'cook',name:'COOK',email:'cook@example.invalid'},
    {id:'guest',name:'GUEST',email:'guest@example.invalid'},
    {id:'admin',name:'ADMIN',email:'admin@example.invalid',admin:true},
    {id:'other',name:'OTHER',email:'other@example.invalid'}
  ]
  const groups=[{id:'home',name:'House',members:['cook','guest','admin']},{id:'away',name:'Away',members:['other']}]
  const inbox=new Map()
  const originals=join(root,'originals')
  const app=kitchen({enableReviews:true,enablePublication:true,origin,users,groups,database:join(root,'family.db'),captureDirectory:originals,
    send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    await new Promise(resolve=>app.close(resolve))
    rmSync(root,{recursive:true,force:true})
  })
  async function login(id){
    let cookie='',guard=''
    async function call(path,body,expected=200,method=body===undefined?'GET':'POST',extra={}){
      const headers={Host:new URL(origin).host,Cookie:cookie,'X-Kitchen-Guard':guard}
      if(extra.origin!==null)headers.Origin=extra.origin||origin
      if(method!=='GET'&&method!=='DELETE'&&method!=='PUT')headers['Content-Type']='application/json'
      if(method==='PUT')headers['Content-Type']='image/png'
      if(extra.guard===null)delete headers['X-Kitchen-Guard']
      else if(extra.guard)headers['X-Kitchen-Guard']=extra.guard
      Object.assign(headers,extra.headers||{})
      const req=request({hostname:'127.0.0.1',port:app.address().port,agent:false,path,method,headers})
      const pending=once(req,'response')
      if(method==='PUT')req.end(body)
      else if(method==='DELETE'||body===undefined)req.end()
      else req.end(JSON.stringify(body))
      const [res]=await pending,chunks=[]
      for await(const chunk of res)chunks.push(chunk)
      const data=Buffer.concat(chunks)
      const parsed=res.headers['content-type']?.startsWith('application/json')?JSON.parse(data):data
      if(expected!==undefined)assert.ok([expected].flat().includes(res.statusCode),method+' '+path+' returned '+res.statusCode+' '+data.toString())
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      return {status:res.statusCode,data:parsed,headers:res.headers}
    }
    if(id){
      const email=id+'@example.invalid'
      await call('/pin',{email},202)
      await call('/verify',{email,code:inbox.get(email)})
      const html=(await call('/review.html')).data.toString()
      guard=JSON.parse(html.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1]).guard
    }
    return {
      call,
      guard:()=>guard,
      get:path=>call(path,undefined,200,'GET'),
      del:(path,expected=200,extra={})=>call(path,undefined,expected,'DELETE',extra),
      post:(path,body={},expected=200,extra={})=>call(path,body,expected,'POST',extra)
    }
  }
  return {login,originals,root}
}

async function draft(owner,title='Skillet Buttermilk Biscuits'){
  const created=await owner.call('/api/captures',{})
  const id=created.data.id
  const source=await owner.call('/api/captures/'+id+'/sources/front',png,200,'PUT')
  await owner.call('/api/captures/'+id,{version:1,text:'2 cups flour',fields:{title,yield:'8 biscuits',ingredients:'2 cups flour',instructions:'Bake.'},
    pages:[{id:'p1',sourceId:source.data.id}]},200,'PATCH')
  return {id,sourceId:source.data.id}
}

test('delete draft rejects unauthenticated, unauthorized, CSRF and missing captures',async t=>{
  const {login}=await service(t)
  const cook=await login('cook'),guest=await login('guest'),other=await login('other')
  const anon=await login()
  const {id}=await draft(cook)
  const path='/api/captures/'+id
  assert.equal((await anon.del(path,401)).status,401)
  assert.equal((await other.del(path,403)).status,403)
  assert.equal((await guest.del(path,403)).status,403)
  assert.equal((await cook.del(path,403,{origin:null})).status,403)
  assert.equal((await cook.del(path,403,{origin:'https://evil.example.invalid'})).status,403)
  assert.equal((await cook.del(path,403,{guard:null})).status,403)
  assert.equal((await cook.del(path,403,{guard:'wrong'})).status,403)
  assert.equal((await cook.del('/api/captures/missing-draft',404)).status,404)
  assert.equal((await cook.get(path)).status,200)
})

test('owner deletion removes capture job rows and rejects a stale version',async t=>{
  const {login,root}=await service(t)
  const cook=await login('cook')
  const saved=await draft(cook,'Skillet Buttermilk Biscuits')
  const db=new DatabaseSync(join(root,'family.db'))
  db.prepare(`INSERT INTO capture_jobs(id,capture,version,pipeline,pages,state,attempt,available,lease,expires,receipt,result)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(),saved.id,2,'v1','[]','queued',0,0,null,null,null,null)
  assert.equal(db.prepare('SELECT count(*) n FROM capture_jobs WHERE capture=?').get(saved.id).n,1)
  db.close()
  assert.equal((await cook.post('/api/captures/'+saved.id+'/delete',{version:1},409)).status,409)
  await cook.del('/api/captures/'+saved.id)
  const check=new DatabaseSync(join(root,'family.db'))
  assert.equal(check.prepare('SELECT count(*) n FROM capture_jobs WHERE capture=?').get(saved.id).n,0)
  assert.equal(check.prepare('SELECT 1 FROM captures WHERE id=?').get(saved.id),undefined)
  check.close()
})

test('owner and admin can delete an unpublished draft and stored files',async t=>{
  const {login,originals}=await service(t)
  const cook=await login('cook'),admin=await login('admin')
  const first=await draft(cook,'Skillet Buttermilk Biscuits')
  assert.equal(existsSync(join(originals,first.sourceId)),true)
  const deleted=await cook.del('/api/captures/'+first.id)
  assert.equal(deleted.data.deleted,true)
  assert.equal((await cook.call('/api/captures/'+first.id,undefined,404)).status,404)
  assert.equal(existsSync(join(originals,first.sourceId)),false)

  const second=await draft(cook,'Cinnamon Sugar Toast')
  await cook.del('/api/captures/'+second.id)
  assert.equal((await cook.call('/api/captures/'+second.id,undefined,404)).status,404)

  const third=await draft(cook,'Skillet Buttermilk Biscuits')
  await admin.del('/api/captures/'+third.id)
  assert.equal((await cook.call('/api/captures/'+third.id,undefined,404)).status,404)
})

test('read-only grantees and assigned reviewers cannot delete a draft',async t=>{
  const {login}=await service(t)
  const cook=await login('cook'),guest=await login('guest')
  const granted=await draft(cook,'Skillet Buttermilk Biscuits')
  await cook.post('/api/captures/'+granted.id+'/grants',{reviewer:'guest',expires:Date.now()+86400000})
  assert.equal((await guest.del('/api/captures/'+granted.id,403)).status,403)
  assert.equal((await guest.post('/api/captures/'+granted.id+'/delete',{},403)).status,403)
  assert.equal((await cook.get('/api/captures/'+granted.id)).status,200)

  const assigned=await draft(cook,'Cinnamon Sugar Toast')
  const started=await cook.call('/api/revisions',{captureId:assigned.id,version:2})
  await cook.call('/api/revisions/'+started.data.id+'/assign',{version:started.data.version,reviewer:'guest',expires:Date.now()+86400000})
  assert.equal((await guest.del('/api/captures/'+assigned.id,403)).status,403)
  assert.equal((await guest.post('/api/captures/'+assigned.id+'/delete',{},403)).status,403)
  assert.equal((await cook.get('/api/captures/'+assigned.id)).status,200)
})

test('POST delete enforces the same CSRF Origin, guard and JSON checks',async t=>{
  const {login}=await service(t)
  const cook=await login('cook')
  const {id}=await draft(cook)
  const path='/api/captures/'+id+'/delete'
  assert.equal((await cook.post(path,{},403,{origin:null})).status,403)
  assert.equal((await cook.post(path,{},403,{origin:'https://evil.example.invalid'})).status,403)
  assert.equal((await cook.post(path,{},403,{guard:null})).status,403)
  assert.equal((await cook.post(path,{},403,{guard:'wrong'})).status,403)
  assert.equal((await cook.post(path,{},403,{headers:{'Content-Type':'text/plain'}})).status,403)
  assert.equal((await cook.get('/api/captures/'+id)).status,200)
})

test('published cookbook recipes stay untouched and path escape is refused',async t=>{
  const {login,originals,root}=await service(t)
  const cook=await login('cook')
  const saved=await draft(cook,'Cinnamon Sugar Toast')
  let rev=(await cook.call('/api/revisions',{captureId:saved.id,version:2})).data
  for(const q of rev.questions){
    rev=(await cook.call('/api/revisions/'+rev.id+'/decisions',{version:rev.version,field:q.field,outcome:'yes',
      line:q.kind==='ingredient'?{kind:'manual'}:undefined})).data
  }
  rev=(await cook.call('/api/revisions/'+rev.id+'/approve',{version:rev.version})).data
  await cook.call('/api/revisions/'+rev.id+'/publish',{version:rev.version})
  const blocked=await cook.del('/api/captures/'+saved.id,409)
  assert.equal(blocked.status,409)
  assert.equal((await cook.get('/api/captures/'+saved.id)).status,200)
  assert.equal((await cook.get('/api/captures/'+saved.id)).data.activelyPublished,true)
  const catalog=(await cook.get('/recipes-preview.json')).data
  assert.equal(catalog.some(row=>row.title==='Cinnamon Sugar Toast'&&row.familyRevision),true)
  await cook.call('/api/revisions/'+rev.id+'/unpublish',{version:rev.version})
  const after=await cook.get('/api/captures/'+saved.id)
  assert.equal(after.data.activelyPublished,false)
  const revision=await cook.get('/api/revisions/'+rev.id)
  assert.equal(revision.data.published,true)
  assert.equal(revision.data.activelyPublished,false)
  await cook.del('/api/captures/'+saved.id)
  assert.equal((await cook.call('/api/captures/'+saved.id,undefined,404)).status,404)

  const escape=await cook.del('/api/captures/'+encodeURIComponent('../'+saved.sourceId),404)
  assert.equal(escape.status,404)
  const leftover=await draft(cook,'Skillet Buttermilk Biscuits')
  const outside=join(root,'outside-secret')
  writeFileSync(outside,'keep-me')
  try{symlinkSync(outside,join(originals,'symlink-escape'))}catch{}
  await cook.del('/api/captures/'+leftover.id)
  assert.equal(existsSync(outside),true)
  assert.equal(readdirSync(originals).includes(leftover.sourceId),false)
})
