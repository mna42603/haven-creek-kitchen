import {test} from 'node:test'
import assert from 'node:assert/strict'
import {kitchen,signInRate} from './server.js'
import {once} from 'node:events'
import {gunzipSync} from 'node:zlib'
import './pin-email.test.js'
import './pin-sms.test.js'
import './pin-account.test.js'
import './captures/progress.test.js'
import './captures/cloud-vision.test.js'
import './captures/cleanup.test.js'
import './suite/suite.test.js'
import './identity/identity.test.js'
import './upgrade-guard.test.js'

async function fixture(t,database=':memory:',captureDirectory,workerToken,extra={}){
  let time=0
  const inbox=new Map()
  const users=['one','two','three','four','five','six','seven','eight','nine'].map(id=>({id,name:id,email:id+'@example.invalid',admin:id==='one'}))
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,captureDirectory,workerToken,groups:[{id:'home',name:'House',members:['one','two','four','five']},
    {id:'solo',name:'Solo',members:['three']},
    {id:'pair',name:'Pair',members:['six','seven']},
    {id:'parents',name:'Parents',members:['eight','nine']}],
    legacyContributor:'two',database,now:()=>time,send:(email,code)=>inbox.set(email,code),
    enableReviews:true,enablePublication:true,...extra})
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
  return {app,call,login,inbox,tick:ms=>time+=ms,host}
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
  assert.equal((await api('POST',path+'/grants',{reviewer:'three',expires:500})).status,400)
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
  assert.equal(data(await owner.get('/api/captures')).captures.length,1)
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

async function jobFixture(t,extra){
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const root=mkdtempSync(tmpdir()+'/job-')
  const workerToken='synthetic-'.repeat(4)
  const start=()=>fixture(t,root+'/family.db',root+'/originals',workerToken,extra)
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
    pages:[{pageId:'a',status:'ok',extra:'PRIVATE'}],engines:[{name:'test',version:'1',extra:'PRIVATE'}],
    readerEngine:'cloud_fallback',readerModel:'synthetic-flagship',readerTier:'flagship',readerReason:'manual'}))
  const saved=(await read()).job.result
  assert.deepEqual(saved.evidence,[line])
  assert.equal(saved.readerEngine,'cloud_fallback')
  assert.equal(saved.readerModel,'synthetic-flagship')
  assert.equal(saved.readerTier,'flagship')
  assert.equal(saved.readerReason,'manual')
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE/)
})

test('missing committed originals fail integrity checks and optional modules default off',async t=>{
  const {login,ok,root,worker,lease}=await jobFixture(t,{enableReviews:false,enablePublication:false})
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
  for(let i=0;i<150;i++)assert.equal((await owner.get('/api/captures')).status,200)
  for(let i=0;i<120;i++)assert.equal((await owner.api('POST','/api/captures',{})).status,200)
  assert.equal((await owner.api('POST','/api/captures',{})).status,429)
  assert.equal((await other.api('POST','/api/captures',{})).status,200)
  assert.equal((await lease()).status,204)
  tick(60000)
  assert.equal((await owner.api('POST','/api/captures',{})).status,200)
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

test('review UI renders OCR readings as text',async()=>{
  const {readFileSync}=await import('node:fs')
  const review=readFileSync(new URL('../review.js',import.meta.url),'utf8')
  const scanner=readFileSync(new URL('../scanner.js',import.meta.url),'utf8')
  assert.equal(review.includes('innerHTML'),false)
  assert.equal(scanner.includes('innerHTML'),false)
  assert.match(review,/N\('button',option\)/)
  assert.match(scanner,/element\('span',line\.text/)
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
    assert.deepEqual(saved.job.result,{...payload,readerEngine:'local'})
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

test('live scan progress persists allow-listed stages and reports queue or offline reader',async t=>{
  const {owner,path,ok,worker,lease,read,tick,id}=await queuedCapture(t)
  const queued=await read()
  assert.equal(queued.job.state,'queued')
  assert.equal(queued.job.stage,'queued')
  assert.equal(queued.job.workerOnline,false)
  assert.match(queued.job.availability,/Waiting for desktop reader/)
  assert.equal(queued.job.queuePosition,0)
  assert.equal(queued.job.lease,undefined)
  const listed=ok(await owner.get('/api/captures'))
  assert.equal(listed.captures[0].job.stage,'queued')
  assert.equal(listed.captures[0].job.result,undefined)
  assert.deepEqual(listed.counts,{waiting:1,active:0,readyForReview:0,completed:0})

  const first=ok(await lease())
  const leased=await read()
  assert.equal(leased.job.state,'leased')
  assert.equal(leased.job.stage,'reading_pages')
  assert.equal(leased.job.workerOnline,true)
  assert.equal(leased.job.page,1)
  assert.equal(leased.job.totalPages,2)
  assert.match(leased.job.stageLabel,/Reading page 1 of 2/)

  ok(await worker(id+'/progress',{lease:first.lease,stage:'reading_pages',page:2,totalPages:2,detail:'ignore me'}))
  assert.equal((await read()).job.stageLabel,'Reading page 2 of 2')
  ok(await worker(id+'/heartbeat',{lease:first.lease,stage:'structuring'}))
  assert.equal((await read()).job.stage,'structuring')
  assert.equal((await read()).job.stageLabel,'Structuring recipe…')
  ok(await worker(id+'/heartbeat',{lease:first.lease,stage:'verifying'}))
  assert.equal((await read()).job.progressPct,90)

  const before=await read()
  ok(await worker(id+'/heartbeat',{lease:first.lease,stage:'not-a-stage',page:9,totalPages:9999}))
  const ignored=await read()
  assert.equal(ignored.job.stage,'verifying')
  assert.equal(ignored.job.page,before.job.page)
  ok(await worker(id+'/heartbeat',{lease:first.lease,stage:'x'.repeat(80)}))
  assert.equal((await read()).job.stage,'verifying')

  tick(1000)
  ok(await worker(id+'/result',{lease:first.lease,version:first.version,hashes:first.pages.map(p=>p.sha256),
    evidence:[{pageId:'a',box:[0,0,1,1],raw:'oats',alternatives:[],engine:'synthetic/1',uncertain:false,reason:null}]}))
  const done=await read()
  assert.equal(done.job.state,'done')
  assert.equal(done.job.stage,'ready')
  assert.equal(done.job.stageLabel,'Ready for review')
  assert.equal(done.job.progressPct,100)
})

test('job status exposes household queueCounts and allow-listed stage names',async t=>{
  const {login,ok,worker,lease}=await jobFixture(t)
  const owner=await login('one')
  const otherHome=await login('three')
  const make=async (session,key)=>{
    const path='/api/captures/'+ok(await session.api('POST','/api/captures',{})).id
    const source=ok(await session.api('PUT',path+'/sources/'+key,Buffer.from(key),'text/plain'))
    ok(await session.api('PATCH',path,{version:1,text:'manual',pages:[{id:'p-'+key,sourceId:source.id}]}))
    const job=ok(await session.api('POST',path+'/submit',{version:2}))
    return {path,jobId:job.id}
  }
  const firstCap=await make(owner,'wait')
  const secondCap=await make(owner,'work')
  const thirdCap=await make(owner,'done')
  const foreignCap=await make(otherHome,'away')

  const queued=ok(await owner.get(firstCap.path))
  assert.equal(queued.job.stage,'queued')
  assert.equal(queued.job.stageLabel,'Waiting for the desktop reader')
  assert.deepEqual(queued.job.queueCounts,{waiting:3,processing:0,completed:0})

  const first=ok(await lease())
  const leasedPath=[firstCap,secondCap,thirdCap].find(row=>row.jobId===first.id).path
  const leased=ok(await owner.get(leasedPath))
  assert.equal(leased.job.stage,'reading_pages')
  assert.match(leased.job.stageLabel,/Reading/)
  assert.deepEqual(leased.job.queueCounts,{waiting:2,processing:1,completed:0})

  ok(await worker(first.id+'/progress',{lease:first.lease,stage:'structuring'}))
  assert.equal(ok(await owner.get(leasedPath)).job.stage,'structuring')
  ok(await worker(first.id+'/progress',{lease:first.lease,stage:'verifying'}))
  assert.equal(ok(await owner.get(leasedPath)).job.stageLabel,'Verifying ingredients & quantities…')
  ok(await worker(first.id+'/progress',{lease:first.lease,stage:'zoom_checking'}))
  const zoom=ok(await owner.get(leasedPath))
  assert.equal(zoom.job.stage,'zoom_checking')
  assert.equal(zoom.job.stageLabel,'Checking fractions up close…')
  assert.equal(zoom.job.progressPct,95)

  ok(await worker(first.id+'/result',{lease:first.lease,version:first.version,hashes:first.pages.map(p=>p.sha256),
    evidence:[{pageId:first.pages[0].id,box:[0,0,1,1],raw:'oats',alternatives:[],engine:'synthetic/1',uncertain:false,reason:null}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[{raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Confirm this measurement against the original card']}],steps:['Stir.'],uncertain_spans:[],abstained:false},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:1,flagged_count:1,flagged_ratio:1,pass3_used:true,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,abstained:false,uncertain_spans_count:0}}))

  const finished=ok(await owner.get(leasedPath))
  assert.equal(finished.job.stage,'ready')
  assert.deepEqual(finished.job.queueCounts,{waiting:2,processing:0,completed:1})
  assert.equal(finished.job.result.recipe.ingredients[0].uncertain,true)
  assert.deepEqual(finished.job.result.recipe.ingredients[0].review_reasons,['Confirm this measurement against the original card'])
  assert.equal(finished.job.result.quality.pipeline_version,'four-pass-1')

  const listed=ok(await owner.get('/api/captures'))
  assert.ok(listed.captures.every(row=>row.job.queueCounts && Number.isInteger(row.job.queueCounts.waiting)))
  assert.deepEqual(listed.counts,{waiting:2,active:0,readyForReview:1,completed:0})
  assert.equal(finished.job.flaggedCount,1)
  assert.equal(ok(await owner.get(leasedPath+'/job')).flaggedCount,1)
  assert.equal(ok(await owner.get(secondCap.path+'/job')).flaggedCount,0)
  const foreign=ok(await otherHome.get(foreignCap.path))
  assert.deepEqual(foreign.job.queueCounts,{waiting:1,processing:0,completed:0})
  const remaining=ok(await owner.get(secondCap.path))
  assert.deepEqual(remaining.job.queueCounts,{waiting:2,processing:0,completed:1})
  assert.equal(ok(await owner.get(thirdCap.path)).job.stage,'queued')
  assert.equal((await otherHome.get(leasedPath+'/job')).status,404)
})

test('counts move a reviewed capture from readyForReview to completed',async t=>{
  const {login,ok,worker,lease}=await jobFixture(t)
  const owner=await login('one')
  const other=await login('three')
  const path='/api/captures/'+ok(await owner.api('POST','/api/captures',{})).id
  const source=ok(await owner.api('PUT',path+'/sources/card',Buffer.from('oats'),'text/plain'))
  const saved=ok(await owner.api('PATCH',path,{version:1,text:'1 cup oats',
    fields:{title:'Oat bowl',yield:'1 bowl',ingredients:'1 cup oats',instructions:'Stir.'},
    pages:[{id:'p1',sourceId:source.id}]}))
  ok(await owner.api('POST',path+'/submit',{version:saved.version}))
  const job=ok(await lease())
  ok(await worker(job.id+'/result',{lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:[{pageId:'p1',box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'synthetic/1',uncertain:false,reason:null}],
    recipe:{title:'Oat bowl',ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:true,review_reasons:['Confirm the amount']}],steps:['Stir.']},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:1,flagged_count:1}}))
  const ready=ok(await owner.get(path+'/job'))
  assert.equal(ready.flaggedCount,1)
  assert.deepEqual(ready.counts,{waiting:0,active:0,readyForReview:1,completed:0})
  assert.deepEqual(ok(await other.get('/api/captures')).counts,{waiting:0,active:0,readyForReview:0,completed:0})

  let rev=ok(await owner.api('POST','/api/revisions',{captureId:path.slice('/api/captures/'.length),version:saved.version}))
  for (const q of rev.questions) {
    const line=q.kind==='ingredient'?{kind:'exact',name:'oats',quantity:'1',unit:'cup'}:undefined
    rev=ok(await owner.api('POST','/api/revisions/'+rev.id+'/decisions',{version:rev.version,field:q.field,outcome:'yes',line}))
  }
  rev=ok(await owner.api('POST','/api/revisions/'+rev.id+'/approve',{version:rev.version}))
  assert.equal(rev.approved,true)
  const done=ok(await owner.get('/api/captures'))
  assert.deepEqual(done.counts,{waiting:0,active:0,readyForReview:0,completed:1})
  assert.equal(done.captures[0].job.flaggedCount,1)
})

test('flaggedCount is derived from sanitized uncertain ingredients, not a spoofed worker count',async t=>{
  const {login,ok,worker,lease}=await jobFixture(t)
  const owner=await login('one')
  const path='/api/captures/'+ok(await owner.api('POST','/api/captures',{})).id
  const source=ok(await owner.api('PUT',path+'/sources/card',Buffer.from('oats'),'text/plain'))
  const saved=ok(await owner.api('PATCH',path,{version:1,text:'1 cup oats',
    fields:{title:'Oat bowl',yield:'1 bowl',ingredients:'1 cup oats',instructions:'Stir.'},
    pages:[{id:'p1',sourceId:source.id}]}))
  ok(await owner.api('POST',path+'/submit',{version:saved.version}))
  const job=ok(await lease())
  ok(await worker(job.id+'/result',{lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:[{pageId:'p1',box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'synthetic/1',uncertain:false,reason:null}],
    recipe:{title:'Oat bowl',ingredients:[
      {raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:true,review_reasons:['Confirm the amount']},
      {raw:'1 tsp salt',quantity:'1',unit:'tsp',item:'salt',uncertain:false}
    ],steps:['Stir.']},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:2,flagged_count:99}}))
  const ready=ok(await owner.get(path+'/job'))
  assert.equal(ready.flaggedCount,1)
  assert.equal(ready.result.quality.flagged_count,2)
})

test('queue position, worker offline timeout and lease expiry revert to queued',async t=>{
  const {login,ok,lease,tick}=await jobFixture(t)
  const owner=await login('one')
  const make=async key=>{
    const path='/api/captures/'+ok(await owner.api('POST','/api/captures',{})).id
    const source=ok(await owner.api('PUT',path+'/sources/'+key,Buffer.from(key),'text/plain'))
    ok(await owner.api('PATCH',path,{version:1,text:'manual',pages:[{id:'p-'+key,sourceId:source.id}]}))
    ok(await owner.api('POST',path+'/submit',{version:2}))
    return path
  }
  assert.equal((await lease()).status,204)
  const first=await make('one'), second=await make('two')
  const read=async path=>ok(await owner.get(path))
  assert.equal((await read(first)).job.queuePosition,0)
  assert.equal((await read(second)).job.queuePosition,1)
  assert.equal((await read(second)).job.workerOnline,true)
  assert.equal((await read(second)).job.availability,'1 recipe ahead in queue')
  const leased=ok(await lease())
  tick(90001)
  assert.equal((await read(first)).job.workerOnline,false)
  tick(leased.ttlMs)
  const expired=await read(first)
  assert.equal(expired.job.state,'queued')
  assert.equal(expired.job.stage,'queued')
  assert.match(expired.job.availability,/Waiting for desktop reader|retry shortly|about a minute/)
})


// Desktop pilot phone origin (#38 tailnet). Synthetic hosts only, never a real tailnet name.
const phone='https://pilot.example.invalid:8449'
const loop='http://127.0.0.1:43810'
async function phoneFixture(t,{origin=phone,workerOrigin=loop,pilot=true}={}){
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {request}=await import('node:http')
  const root=mkdtempSync(tmpdir()+'/phone-')
  const workerToken='synthetic-'.repeat(4)
  const inbox=new Map()
  const users=[{id:'owner',name:'Owner',email:'owner@example.invalid',admin:true}]
  const app=kitchen({origin,workerOrigin:workerOrigin??undefined,pilot,users,workerToken,groups:[{id:'demo',name:'Test',members:['owner']}],
    database:root+'/pilot.db',captureDirectory:root+'/originals',send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{if(app.listening)await new Promise(done=>app.close(done));rmSync(root,{recursive:true,force:true})})
  // Send exactly the given headers, as a TLS proxy or a rebinding page would.
  const raw=(path,{method='GET',body,headers={}}={})=>new Promise((resolve,reject)=>{
    const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,headers},res=>{
      const parts=[]
      res.on('data',c=>parts.push(c))
      res.on('end',()=>resolve({status:res.statusCode,data:Buffer.concat(parts).toString(),cookie:res.headers['set-cookie']?.[0]}))
    })
    req.on('error',reject)
    req.end(body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body))
  })
  const browserHost=new URL(origin).host
  const browser=(path,body,{host=browserHost,from=origin,cookie='',method=body===undefined?'GET':'POST',type='application/json',extra={}}={})=>
    raw(path,{method,body,headers:{Host:host,Origin:from,Cookie:cookie,'Content-Type':type,...extra}})
  const worker=(part,body,{host=new URL(workerOrigin||origin).host,extra={}}={})=>
    raw('/internal/jobs/'+part,{method:'POST',body,headers:{Host:host,Authorization:'Bearer '+workerToken,'Content-Type':'application/json',...extra}})
  async function login(){
    const email='owner@example.invalid'
    assert.equal((await browser('/pin',{email})).status,202)
    const res=await browser('/verify',{email,code:inbox.get(email)})
    assert.equal(res.status,200)
    const cookie=res.cookie.split(';')[0]
    const page=await browser('/',undefined,{cookie})
    assert.equal(page.status,200)
    const {guard}=JSON.parse(page.data.match(/application\/json">(.+?)<\/script>/)[1])
    return {set:res.cookie,cookie,guard}
  }
  return {app,raw,browser,worker,login,inbox}
}

test('phone origin validation accepts one exact HTTPS origin and never echoes the value',async()=>{
  const {publicOrigin,loopbackOrigin}=await import('./pilot.js')
  assert.equal(loopbackOrigin,loop)
  assert.equal(publicOrigin(phone),phone)
  assert.equal(publicOrigin('https://pilot.example.invalid'),'https://pilot.example.invalid')
  assert.equal(publicOrigin(loop),null)
  for(const bad of [undefined,'','pilot.example.invalid','http://pilot.example.invalid:8449','http://127.0.0.1:43811',
    'http://localhost:43810','ftp://pilot.example.invalid','https://pilot.example.invalid:8449/','https://pilot.example.invalid:8449/scan.html',
    'https://pilot.example.invalid:8449?next=1','https://pilot.example.invalid:8449#x','https://user@pilot.example.invalid:8449',
    'https://user:pass@pilot.example.invalid:8449','https://*.example.invalid:8449','https://pilot.*.invalid','https://100.64.0.1:8449',
    'https://[::1]:8449','https://pilot:8449','https://Pilot.example.invalid:8449','https://pilot.example.invalid:443',
    'https://pilot.example.invalid.:8449','https://-pilot.example.invalid','https://pilot..example.invalid',' https://pilot.example.invalid']){
    assert.throws(()=>publicOrigin(bad),err=>!String(bad).length||!err.message.includes(String(bad).trim()),String(bad))
  }
  const common={users:[{id:'a',name:'A',email:'a@example.invalid'}],groups:[{id:'g',name:'G',members:['a']}],database:':memory:',send(){}}
  for(const [origin,workerOrigin] of [[loop,loop],[phone,'https://127.0.0.1:43810'],[phone,'http://localhost:43810'],
    [phone,'http://127.0.0.1:43810/'],[phone,'http://10.0.0.2:43810'],[phone,'']])
    assert.throws(()=>kitchen({...common,origin,workerOrigin}),/Worker origin/)
})

test('phone origin: exact Host and Origin, Secure __Host- cookie, rebinding and loopback browser requests refused',async t=>{
  const {browser,login,worker}=await phoneFixture(t)
  const {set,cookie,guard}=await login()
  assert.match(set,/^__Host-kitchen=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure$/)
  assert.equal((await browser('/',undefined,{cookie})).status,200)
  // DNS rebinding: a page on another name reaches the proxy or the port with its own Host.
  for(const host of ['attacker.example.invalid','attacker.example.invalid:8449','pilot.example.invalid','pilot.example.invalid:8450',
    '127.0.0.1:43810','localhost:43810','127.0.0.1','[::1]:43810',''])
    for(const [path,body] of [['/',undefined],['/pin',{email:'owner@example.invalid'}],['/check',{guard}],['/api/captures',undefined]])
      assert.equal((await browser(path,body,{host,cookie})).status,403,host+' '+path)
  // CSRF: the exact phone origin only, and the loopback origin is not a browser origin in this mode.
  for(const from of [loop,'https://pilot.example.invalid','https://attacker.example.invalid:8449','http://pilot.example.invalid:8449','null'])
    assert.equal((await browser('/check',{guard},{cookie,from})).status,403,from)
  assert.equal((await browser('/api/captures',{},{cookie,from:loop,extra:{'X-Kitchen-Guard':guard}})).status,403)
  assert.equal((await browser('/check',{guard},{cookie})).status,200)
  // A public Funnel request is refused even with the right Host.
  assert.equal((await browser('/',undefined,{cookie,extra:{'Tailscale-Funnel-Request':'?1'}})).status,403)
  // Tailscale Serve sets forwarded headers. They are not trusted and not needed for browser routes.
  assert.equal((await browser('/check',{guard},{cookie,extra:{'X-Forwarded-Host':'pilot.example.invalid:8449','X-Forwarded-Proto':'https','X-Forwarded-For':'100.64.0.2'}})).status,200)
  // Worker routes answer only on loopback Host and never through the proxy.
  assert.equal((await worker('lease',{pipelines:['v1']})).status,204)
  assert.equal((await worker('lease',{pipelines:['v1']},{host:'pilot.example.invalid:8449'})).status,403)
  for(const extra of [{'X-Forwarded-Host':'pilot.example.invalid:8449'},{'X-Forwarded-For':'100.64.0.2'},{'X-Forwarded-Proto':'https'},
    {Forwarded:'for=100.64.0.2'},{'Tailscale-User-Login':'someone@example.invalid'},{'Tailscale-Funnel-Request':'?1'}])
    assert.equal((await worker('lease',{pipelines:['v1']},{extra})).status,403,Object.keys(extra)[0])
  assert.equal((await worker('lease',{pipelines:['v1']},{host:'attacker.example.invalid'})).status,403)
})

test('phone origin: the loopback worker completes a job the phone submitted, with the recorded result shape',async t=>{
  const {readFileSync}=await import('node:fs')
  const image=readFileSync(new URL('../worker/fixtures/clean_print.jpg',import.meta.url))
  const recorded=JSON.parse(readFileSync(new URL('./fixtures/worker-result.json',import.meta.url)))
  assert.equal(recorded.evidence.length,7)
  const {browser,login,worker,raw}=await phoneFixture(t)
  const {cookie,guard}=await login()
  const api=(method,path,body,type='application/json')=>browser('/api/captures'+path,body,{cookie,method,type,extra:{'X-Kitchen-Guard':guard}})
  const ok=r=>{assert.equal(r.status,200,r.data);return JSON.parse(r.data||'null')}
  const path='/'+ok(await api('POST','',{})).id
  const source=ok(await api('PUT',path+'/sources/front',image,'image/jpeg'))
  ok(await api('PATCH',path,{version:1,pages:[{id:'p1',sourceId:source.id,side:'front'}],text:'manual'}))
  ok(await api('POST',path+'/submit',{version:2}))
  assert.equal((await worker('lease',{pipelines:['v1']},{host:'pilot.example.invalid:8449'})).status,403)
  const job=ok(await worker('lease',{pipelines:['v1']}))
  const got=await raw('/internal/jobs/'+job.id+'/sources/'+source.id,{headers:{Host:'127.0.0.1:43810',Authorization:'Bearer '+'synthetic-'.repeat(4),'X-Lease':job.lease}})
  assert.equal(got.status,200)
  ok(await worker(job.id+'/result',{lease:job.lease,...recorded}))
  const saved=ok(await api('GET',path))
  assert.equal(saved.job.state,'done')
  assert.deepEqual(saved.job.result,{...recorded,readerEngine:'local'})
  assert.equal(saved.text,'manual')
})

test('normal pilot mode keeps direct loopback behaviour and fails closed behind a proxy',async t=>{
  const {browser,login,worker}=await phoneFixture(t,{origin:loop,workerOrigin:null})
  const {set,cookie,guard}=await login()
  assert.match(set,/^kitchen=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200$/)
  assert.equal((await browser('/check',{guard},{cookie})).status,200)
  assert.equal((await browser('/',undefined,{cookie,host:'pilot.example.invalid:8449'})).status,403)
  assert.equal((await browser('/check',{guard},{cookie,from:phone})).status,403)
  assert.equal((await worker('lease',{pipelines:['v1']})).status,204)
  assert.equal((await worker('lease',{pipelines:['v1']},{host:'pilot.example.invalid:8449'})).status,403)
  // No proxy is expected without a phone origin, so a forwarded request is refused (#86 review).
  assert.equal((await worker('lease',{pipelines:['v1']},{extra:{'X-Forwarded-For':'192.0.2.1'}})).status,403)
})

// What Tailscale Serve sends when a client leaves Host empty: Go falls back to the target host.
const serveEmptyHost={'X-Forwarded-Host':'','X-Forwarded-For':'100.64.0.2','X-Forwarded-Proto':'https'}
const proxyHeaders=[{'X-Forwarded-For':'100.64.0.2'},{'X-Forwarded-Host':''},{'X-Forwarded-Proto':'https'},{Forwarded:'for=100.64.0.2'},
  {'Tailscale-User-Login':'someone@example.invalid'},{'Tailscale-Funnel-Request':'?1'}]
async function noHost(port,path,headers){
  const {connect}=await import('node:net')
  return new Promise((resolve,reject)=>{
    const socket=connect(port,'127.0.0.1',()=>socket.end('GET '+path+' HTTP/1.0\r\n'+Object.entries(headers).map(([k,v])=>k+': '+v+'\r\n').join('')+'\r\n'))
    let data=''
    socket.setEncoding('utf8')
    socket.on('data',c=>data+=c)
    socket.on('end',()=>resolve(Number(data.match(/^HTTP\/1\.[01] (\d{3})/)?.[1])))
    socket.on('error',reject)
  })
}

test('normal pilot mode refuses Funnel and every proxied request on every route, and issues no PIN',async t=>{
  const {app,browser,login,worker,inbox}=await phoneFixture(t,{origin:loop,workerOrigin:null})
  const email='owner@example.invalid'
  // The reviewed attack: empty Host through Serve arrives as the loopback Host with a forged loopback Origin.
  assert.equal((await browser('/pin',{email},{extra:serveEmptyHost})).status,403)
  for(const extra of proxyHeaders){
    const name=Object.keys(extra)[0]
    assert.equal((await browser('/pin',{email},{extra})).status,403,name)
    assert.equal((await browser('/verify',{email,code:'000000'},{extra})).status,403,name)
    assert.equal((await browser('/',undefined,{extra})).status,403,name)
    assert.equal((await browser('/family/login.js',undefined,{extra})).status,403,name)
    assert.equal((await worker('lease',{pipelines:['v1']},{extra})).status,403,name)
  }
  assert.equal(inbox.size,0)
  assert.equal(await noHost(app.address().port,'/',{'X-Forwarded-For':'100.64.0.2'}),403)
  // Signed-in session routes are refused through a proxy too.
  const {cookie,guard}=await login()
  for(const extra of proxyHeaders){
    const name=Object.keys(extra)[0]
    assert.equal((await browser('/',undefined,{cookie,extra})).status,403,name)
    assert.equal((await browser('/check',{guard},{cookie,extra})).status,403,name)
    assert.equal((await browser('/api/captures',undefined,{cookie,extra:{...extra,'X-Kitchen-Guard':guard}})).status,403,name)
  }
  assert.equal((await browser('/check',{guard},{cookie})).status,200)
})

test('phone mode refuses Funnel on every route and an empty-Host proxied request, and accepts the Serve-proxied phone Host',async t=>{
  const {app,browser,login,worker,inbox}=await phoneFixture(t)
  const email='owner@example.invalid'
  const funnel={'Tailscale-Funnel-Request':'?1'}
  assert.equal((await browser('/pin',{email},{extra:funnel})).status,403)
  assert.equal((await browser('/verify',{email,code:'000000'},{extra:funnel})).status,403)
  assert.equal((await browser('/',undefined,{extra:funnel})).status,403)
  assert.equal((await worker('lease',{pipelines:['v1']},{extra:funnel})).status,403)
  assert.equal((await browser('/pin',{email},{host:'127.0.0.1:43810',from:phone,extra:serveEmptyHost})).status,403)
  assert.equal(inbox.size,0)
  assert.equal(await noHost(app.address().port,'/',{'X-Forwarded-For':'100.64.0.2'}),403)
  assert.equal(await noHost(app.address().port,'/internal/jobs/lease',{'X-Forwarded-For':'100.64.0.2'}),403)
  const serve={'X-Forwarded-Host':'pilot.example.invalid:8449','X-Forwarded-For':'100.64.0.2','X-Forwarded-Proto':'https','Tailscale-User-Login':'someone@example.invalid'}
  assert.equal((await browser('/pin',{email},{extra:serve})).status,202)
  assert.equal(inbox.size,1)
  const {cookie}=await login()
  assert.equal((await browser('/',undefined,{cookie,extra:serve})).status,200)
})

test('production settings (no pilot flag) keep the original forwarded-header behaviour',async t=>{
  const {worker}=await phoneFixture(t,{origin:'https://kitchen.example.invalid',workerOrigin:null,pilot:false})
  assert.equal((await worker('lease',{pipelines:['v1']})).status,204)
  assert.equal((await worker('lease',{pipelines:['v1']},{extra:{'X-Forwarded-For':'192.0.2.1'}})).status,204)
  assert.equal((await worker('lease',{pipelines:['v1']},{extra:{'Tailscale-Funnel-Request':'?1'}})).status,204)
})

test('auto reader runs one job at a time, backs off on errors and stops cleanly',async()=>{
  const {autoReader}=await import('./pilot.js')
  for(const interval of [0,999,NaN,400000])assert.throws(()=>autoReader({run(){},interval}),/interval/)
  const pending=[]
  const timers={now:0,queue:[],setTimeout(fn,ms){const e={fn,at:this.now+ms,ms};this.queue.push(e);return e},
    clearTimeout(e){this.queue=this.queue.filter(x=>x!==e)}}
  const fire=async()=>{
    assert.equal(timers.queue.length,1)
    const [e]=timers.queue.splice(0)
    timers.now=e.at
    e.fn()
    await new Promise(r=>setImmediate(r))
    return e.ms
  }
  let active=0,peak=0,calls=0
  const run=()=>new Promise(resolve=>{calls++;active++;peak=Math.max(peak,active);pending.push(v=>{active--;resolve(v)})})
  const loop=autoReader({run,interval:5000,max:60000,timers})
  loop.start()
  assert.equal(await fire(),0)
  assert.equal(loop.running,true)
  loop.poke();loop.poke()
  assert.equal(timers.queue.length,0)
  assert.equal(calls,1)
  const settle=async v=>{pending.shift()(v);await new Promise(r=>setImmediate(r))}
  await settle('result')
  assert.equal(await fire(),250)
  await settle('idle')
  assert.equal(await fire(),5000)
  const waits=[]
  for(let i=0;i<6;i++){await settle('error');waits.push(await fire())}
  assert.deepEqual(waits,[10000,20000,40000,60000,60000,60000])
  assert.equal(loop.failures,6)
  await settle('idle')
  assert.equal(loop.failures,0)
  assert.equal(timers.queue[0].ms,5000)
  await fire()
  const stopped=loop.stop()
  let done=false
  stopped.then(()=>done=true)
  await new Promise(r=>setImmediate(r))
  assert.equal(done,false)
  await settle('result')
  await stopped
  assert.equal(timers.queue.length,0)
  loop.poke()
  assert.equal(timers.queue.length,0)
  assert.equal(peak,1)
  // A throwing run counts as an error instead of stopping the loop.
  const failing=autoReader({run(){throw Error('synthetic')},interval:5000,timers})
  failing.start()
  assert.equal(await fire(),0)
  assert.equal(timers.queue[0].ms,10000)
  await failing.stop()
})



// Desktop pilot sign-ins survive restarts (#96): hashed rows in the owner-only pilot database.
async function persistFixture(t){
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {request}=await import('node:http')
  const root=mkdtempSync(tmpdir()+'/persist-')
  const database=root+'/pilot.sqlite'
  let time=5000000,app
  const inbox=new Map()
  const users=['owner','reviewer'].map(id=>({id,name:id,email:id+'@example.invalid',admin:id==='owner'}))
  const stop=()=>app?.listening?new Promise(done=>{app.close(done);app.closeAllConnections()}):undefined
  async function start(extra={}){
    await stop()
    app=kitchen({origin:phone,workerOrigin:loop,pilot:true,users,groups:[{id:'demo',name:'Test',members:['owner','reviewer']}],
      database,captureDirectory:root+'/originals',now:()=>time,send:(email,code)=>inbox.set(email,code),persistSessions:1,...extra})
    app.listen(0,'127.0.0.1')
    await once(app,'listening')
  }
  t.after(async()=>{await stop();rmSync(root,{recursive:true,force:true})})
  const call=(path,body,cookie='')=>new Promise((resolve,reject)=>{
    const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method:body===undefined?'GET':'POST',
      headers:{Host:new URL(phone).host,Origin:phone,Cookie:cookie,'Content-Type':'application/json'}},res=>{
      let data=''
      res.on('data',c=>data+=c)
      res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0]}))
    })
    req.on('error',reject)
    req.end(body===undefined?undefined:JSON.stringify(body))
  })
  async function login(id){
    const email=id+'@example.invalid'
    await call('/pin',{email})
    const pin=inbox.get(email)
    const res=await call('/verify',{email,code:pin})
    assert.equal(res.status,200)
    const cookie=res.cookie.split(';')[0]
    const boot=JSON.parse((await call('/',undefined,cookie)).data.match(/application\/json">(.+?)<\/script>/)[1])
    return {cookie,guard:boot.guard,pin,boot,check:async()=>(await call('/check',{guard:boot.guard},cookie)).status,
      post:(path,body={})=>call(path,{guard:boot.guard,...body},cookie)}
  }
  return {start,stop,call,login,database,tick:ms=>time+=ms}
}

test('desktop pilot sign-ins survive a restart, keep their 12-hour end, and store no cookie or PIN',async t=>{
  const {DatabaseSync}=await import('node:sqlite')
  const {readFileSync,existsSync}=await import('node:fs')
  const f=await persistFixture(t)
  await f.start()
  const owner=await f.login('owner'),reviewer=await f.login('reviewer')
  await f.start()
  assert.equal(await owner.check(),200,'owner still signed in after restart')
  assert.equal(await reviewer.check(),200,'reviewer still signed in after restart')
  await f.stop()
  const db=new DatabaseSync(f.database,{readOnly:true})
  const rows=db.prepare('SELECT * FROM pilot_sessions').all()
  db.close()
  assert.equal(rows.length,2)
  const raw=c=>decodeURIComponent(c.cookie.split('=').slice(1).join('='))
  const stored=JSON.stringify(rows)
  for(const s of [owner,reviewer]){
    assert.ok(!stored.includes(raw(s)),'no raw cookie')
    assert.ok(!stored.includes(s.pin),'no PIN')
  }
  for(const file of [f.database,f.database+'-wal'])if(existsSync(file)){
    const bytes=readFileSync(file,'latin1')
    for(const s of [owner,reviewer])assert.ok(!bytes.includes(raw(s)),'no raw cookie on disk')
  }
  assert.ok(rows.every(r=>r.version===1&&r.until===5000000+12*60*60*1000&&/^[0-9a-f]{64}$/.test(r.key)))

  // Removing a member and signing out both last across a restart.
  await f.start()
  assert.equal((await owner.post('/members/remove',{id:'reviewer'})).status,200)
  assert.equal(await reviewer.check(),401)
  await f.start()
  assert.equal(await reviewer.check(),401,'removed member stays signed out')
  assert.equal(await owner.check(),200)
  assert.equal((await owner.post('/logout')).status,200)
  await f.start()
  assert.equal(await owner.check(),401,'logout stays logged out')

  // The original end still applies after a restart.
  const again=await f.login('owner')
  f.tick(12*60*60*1000-1)
  await f.start()
  assert.equal(await again.check(),200)
  f.tick(1)
  await f.start()
  assert.equal(await again.check(),401,'expired at the original 12-hour end')
})

test('bumping the pilot session version signs every phone out; without persistence a restart signs out',async t=>{
  const f=await persistFixture(t)
  await f.start()
  const owner=await f.login('owner')
  await f.start({persistSessions:2})
  assert.equal(await owner.check(),401,'version bump invalidates')
  await f.start({persistSessions:1})
  assert.equal(await owner.check(),401,'old rows are deleted, not just ignored')
  const next=await f.login('owner')
  await f.start({persistSessions:undefined})
  assert.equal(await next.check(),401,'production default: sessions are memory only')
  const common={origin:phone,workerOrigin:loop,users:[{id:'a',name:'A',email:'a@example.invalid'}],groups:[{id:'g',name:'G',members:['a']}],database:':memory:',send(){}}
  for(const bad of [0,-1,1.5,'1',null])assert.throws(()=>kitchen({...common,pilot:true,persistSessions:bad}),/Session version/)
  assert.throws(()=>kitchen({...common,persistSessions:1}),/desktop pilot only/)
})

test('build label: boot carries the short SHA and PR or branch; bad labels are refused',async t=>{
  const {buildLabel,pilotBase,sessionVersion}=await import('./pilot.js')
  const sha='0123456789abcdef0123456789abcdef01234567'
  assert.deepEqual(buildLabel(JSON.stringify({sha,pr:96})),{sha:'0123456',pr:96})
  assert.deepEqual(buildLabel(JSON.stringify({sha,branch:'intake/38-loopback-pilot'})),{sha:'0123456',branch:'intake/38-loopback-pilot'})
  assert.deepEqual(buildLabel(JSON.stringify({sha,pr:96,review:true})),{sha:'0123456',pr:96,review:true})
  assert.equal(buildLabel(undefined),undefined)
  assert.equal(buildLabel(''),undefined)
  for(const bad of ['x','{}',JSON.stringify({sha:'abc'}),JSON.stringify({sha,pr:0}),JSON.stringify({sha,pr:'7'}),JSON.stringify({sha,pr:1,branch:'x'}),
    JSON.stringify({sha,branch:'<b>'}),JSON.stringify({sha,branch:'a b'}),JSON.stringify({sha,extra:1}),JSON.stringify({sha,review:false}),JSON.stringify({sha,review:'yes'}),JSON.stringify({sha:sha.toUpperCase()})])
    assert.throws(()=>buildLabel(bad),undefined,bad)
  assert.equal(sessionVersion,1)
  assert.equal(pilotBase({platform:'win32',env:{LOCALAPPDATA:'C:\\Users\\example\\AppData\\Local'}}),'C:\\Users\\example\\AppData\\Local')
  assert.equal(pilotBase({platform:'linux',env:{},home:'/home/example'}),'/home/example/.local/share')

  const f=await persistFixture(t)
  await f.start({build:{sha:'0123456',pr:96}})
  assert.deepEqual((await f.login('owner')).boot.build,{sha:'0123456',pr:96})
  await f.start({build:{sha:'0123456',pr:96,review:true}})
  assert.deepEqual((await f.login('owner')).boot.build,{sha:'0123456',pr:96,review:true})
  await f.start({build:{sha:'0123456',branch:'intake/38-loopback-pilot'}})
  assert.deepEqual((await f.login('owner')).boot.build,{sha:'0123456',branch:'intake/38-loopback-pilot'})
  await f.start()
  assert.equal((await f.login('owner')).boot.build,undefined)
  const common={origin:phone,workerOrigin:loop,pilot:true,users:[{id:'a',name:'A',email:'a@example.invalid'}],groups:[{id:'g',name:'G',members:['a']}],database:':memory:',send(){}}
  for(const build of [null,{},{sha:'xyz1234'},{sha:'0123456',pr:-1},{sha:'0123456',branch:'"><script>'},{sha:'0123456',review:1},{sha:'0123456789abcdef'}])
    assert.throws(()=>kitchen({...common,build}),/build label/,JSON.stringify(build))
})

test('a finished reader job reports only timing, page count and engine names to the desktop status',async t=>{
  const {readFileSync}=await import('node:fs')
  const image=readFileSync(new URL('../worker/fixtures/clean_print.jpg',import.meta.url))
  const recorded=JSON.parse(readFileSync(new URL('./fixtures/worker-result.json',import.meta.url)))
  const summaries=[]
  const {login,ok,worker,lease}=await jobFixture(t,{onJobResult:s=>summaries.push(s)})
  const {api}=await login('one')
  const path='/api/captures/'+ok(await api('POST','/api/captures',{})).id
  const source=ok(await api('PUT',path+'/sources/front',image,'image/jpeg'))
  ok(await api('PATCH',path,{version:1,pages:[{id:'p1',sourceId:source.id,side:'front'}],text:'manual'}))
  ok(await api('POST',path+'/submit',{version:2}))
  const job=ok(await lease())
  assert.equal(summaries.length,0)
  ok(await worker(job.id+'/result',{lease:job.lease,...recorded}))
  assert.deepEqual(summaries,[{timingMs:225,pages:1,engines:[{name:'mock-region',failed:false}]}])
  const text=JSON.stringify(summaries)
  for(const e of recorded.evidence)if(e.raw)assert.ok(!text.includes(e.raw),'no recipe text')
})

test('a valid PIN is refused once that email exceeds the verify limit, and another email still signs in',async t=>{
  assert.deepEqual(signInRate,{pinPerEmail:100,verifyPerEmail:100,globalPerRoute:1000,window:600000,maxEntries:512})
  const {call,inbox,tick,app,host}=await fixture(t)
  const email='one@example.invalid'
  const verify=(address,code,headers)=>call('/verify',{email:address,code},'',host,'POST',headers)
  await call('/pin',{email:'  One@Example.invalid'})
  const wrong=inbox.get(email)==='123456'?'000000':'123456'
  for(let i=0;i<signInRate.verifyPerEmail;i++){
    const presented=i%2?email:' ONE@example.invalid '
    assert.equal((await verify(presented,wrong,{'X-Forwarded-For':'203.0.113.'+(i%200)})).status,401)
  }
  // The per-email ceiling locks this address even after a new PIN. Five tries on a PIN still apply first.
  tick(61000)
  await call('/pin',{email})
  const fresh=inbox.get(email)
  assert.match(fresh,/^\d{6}$/)
  assert.equal((await verify(email,fresh,{'X-Forwarded-For':'198.51.100.20'})).status,429)
  for(let i=signInRate.verifyPerEmail+1;i<signInRate.globalPerRoute+5;i++)
    assert.equal((await call('/verify',{email,code:fresh})).status,429)
  await call('/pin',{email:'two@example.invalid'})
  assert.equal((await call('/verify',{email:'two@example.invalid',code:inbox.get('two@example.invalid')})).status,200)
  assert.equal((await call('/verify',{email,code:fresh})).status,429)
  assert.equal(app.signInLimits.size,6)
  for(const key of app.signInLimits.keys())assert.equal(key.includes('203.0.113')||key.includes('198.51.100'),false)
})

test('pin limit is per email, unknown addresses still get 202, and forwarded headers are not keys',async t=>{
  const {call,inbox,app,host}=await fixture(t)
  const email='one@example.invalid'
  const open=await call('/pin',{email:'two@example.invalid'})
  const anon=await call('/pin',{email:'  Nobody@Example.invalid '})
  assert.equal(open.status,202)
  assert.deepEqual(anon,open)
  assert.equal(inbox.has('two@example.invalid'),true)
  assert.equal(inbox.has('nobody@example.invalid'),false)
  const posted=(address,headers)=>call('/pin',{email:address},'',host,'POST',headers)
  for(let i=0;i<signInRate.pinPerEmail;i++){
    const presented=i%2?email:' ONE@example.invalid '
    assert.equal((await posted(presented,{'X-Forwarded-For':'203.0.113.'+(i%200)})).status,202)
  }
  const code=inbox.get(email)
  assert.match(code,/^\d{6}$/)
  assert.equal(inbox.size,2)
  assert.equal((await posted(email,{'X-Forwarded-For':'198.51.100.8'})).status,429)
  for(let i=signInRate.pinPerEmail+1;i<signInRate.globalPerRoute+5;i++)
    assert.equal((await call('/pin',{email})).status,429)
  assert.equal(inbox.get(email),code)
  assert.equal((await call('/pin',{email:'two@example.invalid'})).status,202)
  assert.deepEqual(await call('/pin',{email:'other@example.invalid'}),await call('/pin',{email:'three@example.invalid'}))
  assert.equal(inbox.has('other@example.invalid'),false)
  assert.equal(inbox.has('three@example.invalid'),true)
  for(const key of app.signInLimits.keys())assert.equal(key.includes('203.0.113')||key.includes('198.51.100'),false)
})

test('rotating unknown emails stay inside the limit map until each route ceiling returns 429',async t=>{
  const {call,inbox,app}=await fixture(t)
  const member='one@example.invalid'
  let pins=0
  const pin=async email=>{
    pins++
    const res=await call('/pin',{email})
    assert.ok(app.signInLimits.size<=signInRate.maxEntries)
    return res
  }
  for(let i=0;i<signInRate.maxEntries+50;i++)assert.equal((await pin(`n${i}@example.invalid`)).status,202)
  assert.equal(app.signInLimits.size,signInRate.maxEntries)
  assert.equal((await pin(member)).status,202)
  assert.equal((await call('/verify',{email:member,code:inbox.get(member)})).status,200)
  assert.equal(app.signInLimits.size,signInRate.maxEntries)
  while(pins<signInRate.globalPerRoute)assert.equal((await pin(`n${pins}@example.invalid`)).status,202)
  assert.equal(pins,signInRate.globalPerRoute)
  assert.equal((await pin('over@example.invalid')).status,429)
  assert.equal((await pin('two@example.invalid')).status,429)
  assert.equal(app.signInLimits.size,signInRate.maxEntries)
  let verifies=1
  while(verifies<signInRate.globalPerRoute){
    verifies++
    const res=await call('/verify',{email:`v${verifies}@example.invalid`,code:'000000'})
    assert.equal(res.status,401,'pin ceiling does not spend the verify ceiling')
    assert.ok(app.signInLimits.size<=signInRate.maxEntries)
  }
  assert.equal(verifies,signInRate.globalPerRoute)
  assert.equal((await call('/verify',{email:'v-over@example.invalid',code:'000000'})).status,429)
  assert.equal((await call('/verify',{email:member,code:inbox.get(member)})).status,429)
  assert.equal(app.signInLimits.size,signInRate.maxEntries)
})

test('a full attempt map evicts member and unknown keys alike, and leaves send cooldowns',async t=>{
  const {call,inbox,tick,app}=await fixture(t)
  const member='one@example.invalid'
  const unknown='nobody@example.invalid'
  async function post(path,email,code='000000'){
    const res=await call(path,{email,code})
    assert.ok(app.signInLimits.size<=signInRate.maxEntries)
    return res.status
  }
  async function exhaust(path,email,open,code){
    for(let i=0;i<signInRate.pinPerEmail;i++)assert.equal(await post(path,email,code),open)
    assert.equal(await post(path,email,code),429)
  }
  async function fill(path,label){
    const open=path==='/pin'?202:401
    for(let i=0;i<signInRate.maxEntries;i++)assert.equal(await post(path,`fill-${label}-${i}@example.invalid`),open)
    assert.equal(app.signInLimits.size,signInRate.maxEntries)
  }
  await exhaust('/pin',member,202)
  const code=inbox.get(member)
  assert.match(code,/^\d{6}$/)
  assert.equal(inbox.size,1)
  await exhaust('/pin',unknown,202)
  assert.equal(inbox.has(unknown),false)
  await fill('/pin','pin')
  const memberPin=await post('/pin',member), unknownPin=await post('/pin',unknown)
  assert.equal(memberPin,unknownPin)
  assert.equal(memberPin,202)
  assert.equal(inbox.get(member),code,'send cooldown survives the flood')
  assert.equal(inbox.size,1)
  const bad=code==='123456'?'000000':'123456'
  await exhaust('/verify',member,401,bad)
  await exhaust('/verify',unknown,401,bad)
  await fill('/verify','verify')
  const memberVerify=await post('/verify',member,bad), unknownVerify=await post('/verify',unknown,bad)
  assert.equal(memberVerify,unknownVerify)
  assert.equal(memberVerify,401)
  for(const key of app.signInLimits.keys())assert.equal(key.startsWith('pin:')||key.startsWith('verify:')||key.startsWith('route:'),true)
  tick(61000)
  assert.equal(await post('/pin',member),202)
  assert.notEqual(inbox.get(member),code)
})

test('public static assets cache safely while private responses stay no-store and gzip works',async t=>{
  const {mkdtempSync,rmSync,readFileSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {request}=await import('node:http')
  const root=mkdtempSync(tmpdir()+'/cache-')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const f=await fixture(t,root+'/family.db',root+'/originals')
  const raw=(path,headers={})=>new Promise((resolve,reject)=>{
    const req=request({agent:false,hostname:'127.0.0.1',port:f.app.address().port,path,method:'GET',
      headers:{Host:new URL(f.host).host,...headers}},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}))
    })
    req.on('error',reject)
    req.end()
  })
  const loginJs=await raw('/family/login.js')
  assert.equal(loginJs.status,200)
  assert.equal(loginJs.headers['cache-control'],'public, max-age=3600')
  const logo=await raw('/assets/haven-creek-logo.png')
  assert.equal(logo.status,200)
  assert.equal(logo.headers['cache-control'],'public, max-age=86400')
  const loginPage=await raw('/review.html')
  assert.equal(loginPage.status,200)
  assert.equal(loginPage.headers['cache-control'],'private, no-store')
  assert.match(loginPage.headers['content-type'],/text\/html/)
  const pin=await f.call('/pin',{email:'one@example.invalid'})
  assert.equal(pin.cache,'private, no-store')
  const owner=await f.login('one')
  const versionedJs=await raw('/review.js?v=31',{Cookie:owner.cookie})
  assert.equal(versionedJs.status,200)
  assert.equal(versionedJs.headers['cache-control'],'public, max-age=86400')
  const versionedCss=await raw('/review.css?v=21',{Cookie:owner.cookie})
  assert.equal(versionedCss.status,200)
  assert.equal(versionedCss.headers['cache-control'],'public, max-age=86400')
  const unversionedCss=await raw('/review.css',{Cookie:owner.cookie})
  assert.equal(unversionedCss.headers['cache-control'],'public, max-age=3600')
  const home=await raw('/review.html',{Cookie:owner.cookie})
  assert.equal(home.headers['cache-control'],'private, no-store')
  const api=await raw('/api/revisions',{Cookie:owner.cookie})
  assert.equal(api.status,200)
  assert.equal(api.headers['cache-control'],'private, no-store')
  const identity=await raw('/api/identity/contract')
  assert.equal(identity.headers['cache-control'],'private, no-store')
  const created=JSON.parse((await owner.api('POST','/api/captures',{})).data)
  const image=readFileSync(new URL('../assets/favicon-64.png',import.meta.url))
  const source=JSON.parse((await owner.api('PUT','/api/captures/'+created.id+'/sources/front',image,'image/png')).data)
  const photo=await raw('/api/captures/'+created.id+'/sources/'+source.id,{Cookie:owner.cookie})
  assert.equal(photo.status,200)
  assert.equal(photo.headers['cache-control'],'private, no-store')
  assert.equal(photo.headers['content-encoding'],undefined)

  const plain=await raw('/family/login.js')
  assert.equal(plain.headers['content-encoding'],undefined)
  assert.equal(plain.body.equals(readFileSync(new URL('./login.js',import.meta.url))),true)
  const zipped=await raw('/family/login.js',{'Accept-Encoding':'gzip'})
  assert.equal(zipped.headers['content-encoding'],'gzip')
  assert.equal(zipped.headers['vary'],'Accept-Encoding')
  assert.equal(Number(zipped.headers['content-length']),zipped.body.length)
  assert.equal(gunzipSync(zipped.body).equals(plain.body),true)
  const refused=await raw('/family/login.js',{'Accept-Encoding':'gzip;q=0'})
  assert.equal(refused.headers['content-encoding'],undefined)
  assert.equal(refused.body.equals(plain.body),true)
  const htmlZip=await raw('/review.html',{'Accept-Encoding':'gzip'})
  assert.equal(htmlZip.headers['content-encoding'],'gzip')
  assert.match(gunzipSync(htmlZip.body).toString(),/<html/)
  const pngZip=await raw('/assets/haven-creek-logo.png',{'Accept-Encoding':'gzip'})
  assert.equal(pngZip.headers['content-encoding'],undefined)
  assert.equal(pngZip.body.equals(logo.body),true)
})

