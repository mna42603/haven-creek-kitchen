import {test} from 'node:test'
import assert from 'node:assert/strict'
import {kitchen} from './server.js'
import {once} from 'node:events'

async function fixture(t,database=':memory:',captureDirectory,workerToken){
  let time=0
  const inbox=new Map()
  const users=['one','two','three','four','five','six','seven','eight','nine'].map(id=>({id,name:id,email:id+'@example.invalid',admin:id==='one'}))
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,captureDirectory,workerToken,groups:[{id:'home',name:'House',members:['one','two','four','five']},
    {id:'solo',name:'Solo',members:['three']},
    {id:'pair',name:'Pair',members:['six','seven']},
    {id:'parents',name:'Parents',members:['eight','nine']}],
    legacyContributor:'two',database,now:()=>time,send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{if(app.listening)app.close()})
  // Node fetch controls Host, so use the HTTP client to simulate the TLS proxy.
  const {request}=await import('node:http')
  function call(path,body,cookie='',origin=host,method=body?'POST':'GET',headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(host).host,Cookie:cookie,Origin:origin,'Content-Type':'application/json',...headers}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0],
          type:res.headers['content-type'],cache:res.headers['cache-control']}))
      })
      req.on('error',reject)
      req.end(method==='GET'?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body))
    })
  }
  async function login(id){
    const email=id+'@example.invalid'
    await call('/pin',{email})
    const response=await call('/verify',{email,code:inbox.get(email)})
    assert.match(response.cookie,/HttpOnly; SameSite=Strict; Max-Age=43200; Secure/)
    const cookie=response.cookie.split(';')[0]
    const boot=async (path='/')=>JSON.parse((await call(path,null,cookie)).data.match(/application\/json">(.+?)<\/script>/)[1])
    const {guard}=await boot()
    const post=(path,data={})=>call(path,{guard,...data},cookie)
    const api=(method,path,body,type='application/json')=>call(path,body,cookie,host,method,{'X-Kitchen-Guard':guard,'Content-Type':type})
    return {boot,post,cookie,guard,api,get:path=>call(path,null,cookie)}
  }
  return {app,call,login,inbox,tick:ms=>time+=ms}
}

test('unknown email, cooldown, attempt cap, expiry, replay and session expiry',async t=>{
  const {call,inbox,tick,login}=await fixture(t)
  const email='one@example.invalid'
  assert.deepEqual(await call('/pin',{email:'unknown@example.invalid'}),await call('/pin',{email}))
  assert.equal(inbox.size,1)
  const code=inbox.get(email)
  assert.match(code,/^\d{6}$/)
  await call('/pin',{email})
  assert.equal(inbox.get(email),code)
  for(let i=0;i<5;i++)assert.equal((await call('/verify',{email,code:code==='123456'?'000000':'123456'})).status,401)
  assert.equal((await call('/verify',{email,code})).status,401)
  tick(61000)
  await call('/pin',{email})
  tick(600001)
  assert.equal((await call('/verify',{email,code:inbox.get(email)})).status,401)
  const a=await login('one')
  assert.equal((await call('/verify',{email,code:inbox.get(email)})).status,401)
  tick(43200001)
  assert.equal((await a.post('/check')).status,401)
})

test('household plans, stale edits, origin, tab switch and logout',async t=>{
  const {call,login}=await fixture(t)
  const [a,b,c]=await Promise.all(['one','two','three','four','five','six','seven','eight','nine'].map(login))
  const data={plan:[],weeks:{},bought:{eggs:'6 eggs'},pantry:'flour'}
  const shared={space:'group-home',rev:0,data}
  assert.equal((await a.post('/plan',{...shared,space:'me-one'})).status,403)
  assert.equal((await a.post('/plan',{...shared,space:'group-solo'})).status,403)
  assert.equal((await a.post('/plan',shared)).status,200)
  assert.equal((await b.post('/plan',shared)).status,409)
  assert.deepEqual((await b.boot()).initial,data)
  assert.equal((await b.post('/plan',{...shared,rev:1})).status,200)
  assert.equal((await c.post('/plan',shared)).status,403)
  assert.deepEqual((await c.boot('/?space=group-home')).initial,{})
  assert.equal((await b.post('/check',{guard:a.guard})).status,401)
  assert.equal((await call('/logout',{guard:a.guard},a.cookie,'https://other.invalid')).status,403)
  assert.equal((await a.get('/family/server.js')).status,404)
  assert.equal((await a.post('/logout')).status,200)
  assert.equal((await a.get('/recipes-preview.json')).status,401)
})

test('credit is authenticated, distinct from original source, and editable only by an admin',async t=>{
  const {login}=await fixture(t)
  const a=await login('one'),b=await login('two')
  const recipe='local-11111111-1111-4111-8111-111111111111'
  const after={title:'Jam',attribution:'Grandma',state:'done',directions:'Stir'}
  assert.equal((await b.post('/draft',{recipe,after,author:'one'})).status,201)
  const list=async()=>JSON.parse((await a.get('/recipes-preview.json')).data)
  const rows=await list()
  assert.equal(rows[0].contributor,'two')
  assert.equal(rows.at(-1).contributor,'two')
  assert.equal(rows.at(-1).status,'draft')
  assert.equal((await b.post('/credit',{recipe,person:'one'})).status,403)
  assert.equal((await a.post('/credit',{recipe,person:'one'})).status,200)
  const edited=(await list()).at(-1)
  assert.equal(edited.contributor,'one')
  assert.equal(edited.attribution,'Grandma')
  assert.equal(edited.author,'two')
})

test('nine separate sign-ins share exactly four household plans',async t=>{
  const {login}=await fixture(t)
  const roster={home:['one','two','four','five'],solo:['three'],pair:['six','seven'],parents:['eight','nine']}
  for(const [house,ids] of Object.entries(roster)){
    const space='group-'+house
    const data={plan:[],weeks:{},pantry:house,bought:{milk:house}}
    const first=await login(ids[0])
    assert.deepEqual((await first.boot()).initial,{})
    assert.equal((await first.post('/plan',{space,rev:0,data})).status,200)
    for(const id of ids){
      const member=id===ids[0]?first:await login(id)
      const boot=await member.boot('/?space=group-home')
      assert.equal(boot.id,id)
      assert.equal(boot.space,space)
      assert.deepEqual(boot.initial,data)
      for(const other of Object.keys(roster))if(other!==house)
        assert.equal((await member.post('/plan',{space:'group-'+other,rev:1,data})).status,403)
    }
  }
})

test('roster rejects missing or ambiguous membership',()=>{
  const config={origin:'https://example.invalid',users:[{id:'a',name:'A',email:'a@example.invalid'}],database:':memory:'}
  assert.throws(()=>kitchen(config),/roster/)
  assert.throws(()=>kitchen({...config,groups:['first','second'].map(id=>({id,name:id,members:['a']}))}),/membership/)
})

test('admin seeds an owner who manages only their home and revokes sessions and PINs',async t=>{
  const {login,inbox,call,tick}=await fixture(t)
  const admin=await login('one'),other=await login('three')
  const home={household:'Garden',name:'Owner',email:'new@example.invalid'}
  assert.equal((await other.post('/households',home)).status,403)
  assert.equal((await admin.post('/households',home)).status,201)
  const owner=await login('new')
  const boot=await owner.boot()
  assert.equal(boot.household,'Garden')
  assert.equal(boot.owner,true)
  assert.equal(boot.admin,false)
  const member={email:'child@example.invalid',name:'Child',admin:true,owner:true,space:'group-solo'}
  assert.equal((await owner.post('/members/add',member)).status,200)
  assert.equal((await other.post('/members/add',member)).status,409)
  const child=await login('child'),account=await child.boot()
  assert.equal(account.space,boot.space)
  assert.equal(account.owner,false)
  assert.equal(account.admin,false)
  assert.equal((await child.post('/members')).status,403)
  assert.equal((await child.post('/members/add',member)).status,403)
  assert.equal((await owner.post('/members/remove',{id:boot.id})).status,403)
  assert.equal((await admin.post('/members/remove',{id:account.id})).status,403)
  const data={plan:[],pantry:'tomatoes',weeks:{}}
  await child.post('/plan',{space:boot.space,rev:0,data})
  await child.post('/draft',{recipe:'local-11111111-1111-4111-8111-111111111111',after:{title:'Soup'}})
  tick(61000)
  await call('/pin',member)
  assert.equal((await owner.post('/members/remove',{id:account.id})).status,200)
  assert.equal((await child.post('/check')).status,401)
  assert.equal((await call('/verify',{...member,code:inbox.get(member.email)})).status,401)
  assert.deepEqual((await owner.boot()).initial,data)
  assert.equal(JSON.parse((await owner.get('/recipes-preview.json')).data).at(-1).contributor,'Child')
})

test('restart preserves membership changes instead of reseeding removed users',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const dir=mkdtempSync(tmpdir()+'/kitchen-')
  try{
    const path=dir+'/kitchen.db'
    const first=await fixture(t,path)
    const owner=await first.login('one')
    assert.equal((await owner.post('/members/remove',{id:'two'})).status,200)
    assert.equal((await owner.post('/members/add',{email:'new@example.invalid',name:'New'})).status,200)
    await new Promise(done=>first.app.close(done))
    const second=await fixture(t,path)
    assert.equal((await (await second.login('new')).boot()).space,'group-home')
    await second.call('/pin',{email:'two@example.invalid'})
    assert.equal(second.inbox.has('two@example.invalid'),false)
    await new Promise(done=>second.app.close(done))
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('private capture recovery, revision conflicts, grants, restore and rollback',async t=>{
  const {mkdtempSync,cpSync,renameSync,rmSync,writeFileSync}=await import('node:fs')
  const {join}=await import('node:path')
  const {tmpdir}=await import('node:os')
  const {DatabaseSync}=await import('node:sqlite')
  const {captureStore}=await import('./captures/store.js')
  const root=mkdtempSync(join(tmpdir(),'capture-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const live=join(root,'live'), backup=join(root,'backup'), restored=join(root,'restored')
  const db=dir=>join(dir,'family.db'), originals=dir=>join(dir,'originals')
  const {mkdirSync}=await import('node:fs')
  mkdirSync(live)
  const f=await fixture(t,db(live),originals(live))
  const owner=await f.login('one'), sibling=await f.login('two'), other=await f.login('three')
  const api=owner.api
  const data=r=>{assert.equal(r.status,200);return JSON.parse(r.data)}
  const create=()=>api('POST','/api/captures',{clientId:'retry-key'})
  const draft=data(await create())
  assert.equal(data(await create()).id,draft.id)
  assert.equal((await owner.boot('/scan.html')).captures,true)
  assert.equal((await owner.boot('/scan.html')).recognition,false)
  assert.equal((await owner.get('/family/captures/client.js')).status,200)
  const path='/api/captures/'+draft.id
  assert.equal((await owner.post('/api/captures')).status,403)
  const put=(key,text)=>api('PUT',path+'/sources/'+key,Buffer.from(text),'text/plain')
  const front=data(await put('front','1/2 cup oats'))
  assert.deepEqual(data(await put('front','1/2 cup oats')),front)
  assert.equal((await put('front','other')).status,409)
  assert.equal((await put('bad','\0')).status,415)
  const back=data(await put('back','mix'))
  const pages=[{id:'a',sourceId:front.id,side:'front'},{id:'b',sourceId:back.id,side:'back'}]
  const edit={version:1,text:'manual',fields:{title:'Synthetic oats'},pages}
  assert.equal((await api('PATCH',path,{...edit,fields:{approved:true}})).status,400)
  assert.equal(data(await api('PATCH',path,edit)).version,2)
  assert.equal((await api('PATCH',path,{...edit,text:'late'})).status,409)
  assert.equal((await api('PATCH',path,{version:2,pages:[pages[0],pages[0]]})).status,400)
  data(await api('PATCH',path,{version:2,pages:pages.reverse()}))
  const source=path+'/sources/'+front.id
  for(const person of [sibling,other]){
    assert.equal((await person.get(source)).status,404)
    assert.equal((await person.api('PATCH',path,edit)).status,404)
  }
  const grant=expires=>api('POST',path+'/grants',{reviewer:'two',expires})
  data(await grant(100))
  assert.equal((await sibling.get(source)).data,'1/2 cup oats')
  f.tick(101)
  assert.equal((await sibling.get(source)).status,404)
  data(await grant(500))
  data(await grant(0))
  assert.equal((await sibling.get(path)).status,404)
  data(await grant(500))
  data(await owner.post('/members/remove',{id:'two'}))
  assert.equal((await sibling.get(source)).status,401)
  assert.equal(data(await owner.get('/api/captures')).length,1)
  assert.ok(!(await owner.get('/recipes-preview.json')).data.includes(draft.id))
  const stop=async app=>{const closed=once(app,'close');app.close();await closed}
  await stop(f.app)
  // Model crashes after staging and after rename but before marking ready.
  const interrupted=new DatabaseSync(db(live))
  interrupted.exec('UPDATE originals SET ready=0')
  interrupted.close()
  renameSync(join(originals(live),front.id),join(originals(live),front.id+'.part'))
  const restart=await fixture(t,db(live),originals(live))
  const resumed=await restart.login('one')
  assert.equal((await resumed.get(source)).data,'1/2 cup oats')
  assert.equal((await resumed.get(path+'/sources/'+back.id)).data,'mix')
  await stop(restart.app)
  cpSync(live,backup,{recursive:true})
  cpSync(backup,restored,{recursive:true})
  const isolated=await fixture(t,db(restored),originals(restored))
  const read=await isolated.login('one')
  const manifest=data(await read.get(path))
  assert.equal(manifest.text,'manual')
  assert.equal(manifest.fields.title,'Synthetic oats')
  assert.deepEqual(manifest.pages.map(p=>p.id),['b','a'])
  await stop(isolated.app)
  const check=new DatabaseSync(db(restored))
  const store=captureStore(check,originals(restored))
  store.verify()
  writeFileSync(join(originals(restored),front.id),'corrupt')
  assert.throws(()=>store.verify())
  check.close()
  const rollback=await fixture(t,db(live))
  const legacy=await rollback.login('one')
  assert.equal((await legacy.get(path)).status,404)
  assert.equal((await legacy.get('/recipes-preview.json')).status,200)
  await stop(rollback.app)
})

async function jobFixture(t){
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const root=mkdtempSync(tmpdir()+'/job-')
  const workerToken='synthetic-'.repeat(4)
  const start=()=>fixture(t,root+'/family.db',root+'/originals',workerToken)
  let f
  const stop=()=>new Promise(done=>f.app.close(done))
  t.after(async()=>{if(f?.app.listening)await stop();rmSync(root,{recursive:true,force:true})})
  f=await start()
  const ok=r=>{assert.equal(r.status,200);return JSON.parse(r.data)}
  const worker=(part,body,headers={})=>f.call('/internal/jobs/'+part,body,'',undefined,body?'POST':'GET',
    {Authorization:'Bearer '+workerToken,...headers})
  const lease=()=>worker('lease',{pipelines:['v1']})
  const restart=async()=>{await stop();f=await start();return f}
  return {...f,ok,worker,lease,restart,root}
}

test('claim once and stop heartbeats at the absolute lease deadline',async t=>{
  const {ok,lease,worker,tick}=await queuedCapture(t)
  const claims=await Promise.all([lease(),lease(),lease(),lease()])
  assert.deepEqual(claims.map(r=>r.status).sort(),[200,204,204,204])
  const job=ok(claims.find(r=>r.status===200))
  const beat=()=>worker(job.id+'/heartbeat',{lease:job.lease})
  let renewal
  for(let i=0;i<7;i++){
    tick(4*60000)
    renewal=ok(await beat())
  }
  assert.equal(renewal.expires,30*60000)
  assert.equal(renewal.ttlMs,2*60000)
  tick(2*60000)
  assert.equal((await beat()).status,409)
  assert.equal((await lease()).status,204)
  tick(30000)
  assert.equal(ok(await lease()).attempt,2)
})

test('untrusted result keys are discarded and evidence fields have limits',async t=>{
  const {ok,lease,result,read}=await queuedCapture(t)
  const job=ok(await lease())
  const line={pageId:'a',box:[0,0,1,1],engine:'synthetic',uncertain:false,reason:null,raw:'oats',alternatives:[]}
  for(const invalid of [{raw:'a'.repeat(501)},{reason:'b'.repeat(129)},{confidence:2},{alternatives:Array(6).fill('x')}])
    assert.equal((await result(job,{evidence:[{...line,...invalid}]})).status,400)
  assert.equal((await result(job,{evidence:Array(4097).fill(line)})).status,400)
  ok(await result(job,{ignored:'PRIVATE',evidence:[{...line,hidden:'PRIVATE'}],
    pages:[{pageId:'a',status:'ok',extra:'PRIVATE'}],engines:[{name:'test',version:'1',extra:'PRIVATE'}]}))
  const saved=(await read()).job.result
  assert.deepEqual(saved.evidence,[line])
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE/)
})

test('missing committed originals fail integrity checks and optional modules default off',async t=>{
  const {login,ok,root,worker,lease}=await jobFixture(t)
  const owner=await login('one')
  const boot=await owner.boot()
  assert.equal(boot.reviews,false)
  assert.equal(boot.publications,false)
  const path='/api/captures/'+ok(await owner.api('POST','/api/captures',{})).id
  const source=ok(await owner.api('PUT',path+'/sources/front',Buffer.from('sample'),'text/plain'))
  ok(await owner.api('PATCH',path,{version:1,pages:[{id:'p',sourceId:source.id}]}))
  ok(await owner.api('POST',path+'/submit',{version:2}))
  const job=ok(await lease())
  const {unlinkSync}=await import('node:fs')
  unlinkSync(root+'/originals/'+source.id)
  assert.equal((await owner.get(path+'/sources/'+source.id)).status,503)
  assert.equal((await worker(job.id+'/sources/'+source.id,null,{'X-Lease':job.lease})).status,503)
})

test('rate limit is scoped to the authenticated actor and resets',async t=>{
  const {login,lease,tick}=await jobFixture(t)
  const owner=await login('one'),other=await login('two')
  for(let i=0;i<120;i++)assert.equal((await owner.get('/api/captures')).status,200)
  assert.equal((await owner.get('/api/captures')).status,429)
  assert.equal((await other.get('/api/captures')).status,200)
  assert.equal((await lease()).status,204)
  tick(60000)
  assert.equal((await owner.get('/api/captures')).status,200)
})

test('concurrent worker uploads are bounded before body buffering',async t=>{
  const {request}=await import('node:http')
  const {app,lease}=await jobFixture(t)
  const held=[]
  try{
    for(let i=0;i<4;i++){
      const entered=once(app,'request')
      const req=request({hostname:'127.0.0.1',port:app.address().port,path:'/internal/jobs/lease',method:'POST',
        headers:{Host:'kitchen.example.invalid',Authorization:'Bearer '+'synthetic-'.repeat(4),'Content-Type':'application/json'}})
      req.on('error',()=>{})
      req.write('{')
      held.push(req)
      await entered
    }
    assert.equal((await lease()).status,429)
  }finally{
    await Promise.all(held.map(req=>new Promise(resolve=>{
      req.on('response',r=>{r.on('end',resolve);r.resume()})
      req.end('}')
    })))
  }
  assert.equal((await lease()).status,204)
})

test('worker rejection drains the request before sending 401 or 403',async t=>{
  const {app,worker}=await jobFixture(t)
  for(const [headers,code] of [[{Authorization:'Bearer invalid'},401],[{Host:'wrong.invalid'},403]]){
    let drained
    app.once('request',(req,res)=>res.once('finish',()=>{drained=req.readableEnded}))
    // Even an invalid body must be consumed without being parsed on an auth failure.
    assert.equal((await worker('lease',Buffer.alloc(65536,65),headers)).status,code)
    assert.equal(drained,true)
  }
})

test('capture accepts the recorded Python worker result and preserves its evidence',async t=>{
  const {readFileSync}=await import('node:fs')
  const image=readFileSync(new URL('../worker/fixtures/clean_print.jpg',import.meta.url))
  // Generated by fixtures/record-worker-result.py using Worker.run_once and Evidence.to_dict.
  const recorded=JSON.parse(readFileSync(new URL('./fixtures/worker-result.json',import.meta.url)))
  assert.ok(recorded.evidence.some(e=>e.reason===null && !e.uncertain && !e.abstain))
  const {login,ok,worker,lease}=await jobFixture(t)
  const {api,get}=await login('one')
  for(const omitReason of [false,true]){
    const path='/api/captures/'+ok(await api('POST','/api/captures',{})).id
    const source=ok(await api('PUT',path+'/sources/front',image,'image/jpeg'))
    assert.deepEqual(recorded.hashes,[source.sha256])
    const pages=[{id:'p1',sourceId:source.id,side:'front'}]
    ok(await api('PATCH',path,{version:1,pages,text:'manual'}))
    ok(await api('POST',path+'/submit',{version:2}))
    const job=ok(await lease())
    const payload=structuredClone(recorded)
    if(omitReason)for(const item of payload.evidence)if(item.reason===null)delete item.reason
    const post=body=>worker(job.id+'/result',{lease:job.lease,...body})
    for(const reason of [false,1,{},[]]){
      const invalid=structuredClone(payload)
      invalid.evidence[0].reason=reason
      assert.equal((await post(invalid)).status,400)
    }
    ok(await post(payload))
    ok(await post(payload))
    const saved=ok(await get(path))
    assert.equal(saved.job.state,'done')
    assert.equal(saved.text,'manual')
    assert.deepEqual(saved.job.result,payload)
  }
})

async function queuedCapture(t){
  const {login,ok,worker,lease,restart}=await jobFixture(t)
  const {api}=await login('one')
  const path='/api/captures/'+ok(await api('POST','/api/captures',{})).id
  const put=async key=>ok(await api('PUT',path+'/sources/'+key,Buffer.from(key),'text/plain'))
  const front=await put('front'),back=await put('back'),unused=await put('unused')
  const pages=[{id:'a',sourceId:back.id},{id:'b',sourceId:front.id}]
  ok(await api('PATCH',path,{version:1,text:'manual',pages}))
  const submit=()=>api('POST',path+'/submit',{version:2})
  const {id}=ok(await submit())
  assert.equal(ok(await submit()).id,id)
  const f=await restart()
  const owner=await f.login('one')
  const source=(token,item=front)=>worker(id+'/sources/'+item.id,null,{'X-Lease':token})
  const result=(job,extra)=>worker(job.id+'/result',{lease:job.lease,version:job.version,
    hashes:[back.sha256,front.sha256],pipeline:'v1',...extra})
  const read=async()=>ok(await owner.get(path))
  return {owner,path,ok,worker,lease,result,read,source,tick:f.tick,id,front,back,unused}
}

test('queued jobs survive restart, scope leased originals and accept only one result',async t=>{
  const {owner,ok,worker,lease,result,read,source,id,front,back,unused}=await queuedCapture(t)
  assert.equal((await owner.post('/internal/jobs/lease')).status,401)
  assert.equal((await worker('lease',{},{Authorization:'Bearer invalid'})).status,401)
  assert.equal((await worker('lease',{pipelines:['other']})).status,204)
  const job=ok(await lease())
  assert.equal(job.id,id)
  assert.equal((await lease()).status,204)
  assert.deepEqual(job.pages.map(p=>p.sha256),[back.sha256,front.sha256])
  assert.equal((await source('wrong')).status,409)
  assert.equal((await source(job.lease,unused)).status,404)
  const file=await source(job.lease)
  assert.equal(file.data,'front')
  assert.equal(file.type,'text/plain')
  assert.match(file.cache,/no-store/)
  const item={pageId:'a',box:[0,0,1,1],raw:null,abstain:true,alternatives:[],uncertain:true,
    reason:'unreadable_fraction',engine:'synthetic/1'}
  const body={resultId:crypto.randomUUID(),evidence:[item]}
  assert.equal((await result(job,{...body,hashes:[front.sha256,back.sha256]})).status,409)
  assert.equal((await result(job,{...body,version:1})).status,409)
  assert.equal((await result(job,{evidence:[{...item,uncertain:false}]})).status,400)
  assert.equal((await result(job,{evidence:[{...item,reason:null}]})).status,400)
  ok(await result(job,body))
  ok(await result(job,body))
  assert.equal((await result(job,{...body,evidence:[]})).status,409)
  assert.equal((await source(job.lease)).status,409)
  const saved=await read()
  assert.equal(saved.text,'manual')
  assert.deepEqual(saved.job.result.evidence,[item])
  assert.equal(saved.job.result.lease,undefined)
})

test('heartbeat, expiry, bounded retry, manual restart and stale recognition',async t=>{
  const {owner,path,ok,worker,lease,result,read,source,tick,id}=await queuedCapture(t)
  const first=ok(await lease())
  tick(1000)
  const renewed=ok(await worker(id+'/heartbeat',{lease:first.lease}))
  assert.equal(renewed.expires,first.expires+1000)
  tick(first.ttlMs-1000)
  assert.equal((await source(first.lease)).status,200)
  tick(1000)
  assert.equal((await result(first,{evidence:[]})).status,409)
  for(const delay of [30000,60000]){
    tick(delay-1)
    assert.equal((await lease()).status,204)
    tick(1)
    const next=ok(await lease())
    assert.notEqual(next.lease,first.lease)
    ok(await result(next,{error:true,code:'timeout',retryable:true}))
  }
  tick(600000)
  assert.equal((await lease()).status,204)
  assert.equal((await read()).job.state,'manual')
  const retry=async()=>{ok(await owner.api('POST',path+'/submit',{version:2,retry:true}));return ok(await lease())}
  const failed=await retry()
  assert.equal(failed.attempt,1)
  ok(await result(failed,{error:true,code:'decode_failed',retryable:false}))
  ok(await result(failed,{error:true,code:'decode_failed',retryable:false}))
  assert.equal((await read()).job.state,'manual')
  const stale=await retry()
  ok(await owner.api('PATCH',path,{version:2,text:'human correction'}))
  assert.equal((await source(stale.lease)).status,409)
  assert.equal((await result(stale,{evidence:[]})).status,409)
  assert.equal((await read()).text,'human correction')
})
