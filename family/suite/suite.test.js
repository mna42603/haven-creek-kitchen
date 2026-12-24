import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {kitchen} from '../server.js'
import {resolveSuite,safePath} from './config.js'
import './contract.test.js'

const HOST='https://kitchen.example.invalid'
const SUITE={
  enabled:true,
  homeHref:'/',
  basePath:'/',
  apps:[
    {id:'pantry',label:'Pantry',href:'/pantry/'},
    {id:'garden',label:'Garden',href:'/garden/'},
    {id:'haven-view',label:'Haven View',href:'/haven-view/'}
  ]
}

async function fixture(t,extra={}){
  const root=mkdtempSync(join(tmpdir(),'suite-'))
  let time=Date.parse('2026-12-19T18:00:00')
  const inbox=new Map()
  const users=['one','two','three','four'].map(id=>({id,name:'Member '+id,email:id+'@example.invalid',admin:id==='one'}))
  const app=kitchen({
    origin:HOST,users,database:join(root,'kitchen.sqlite'),now:()=>time,
    send:(email,code)=>inbox.set(email,code),
    groups:[
      {id:'home',name:'House',members:['one','two']},
      {id:'solo',name:'Solo',members:['three']},
      {id:'pair',name:'Pair',members:['four']}
    ],
    captureDirectory:join(root,'captures'),
    workerToken:'w'.repeat(32),
    ...extra
  })
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    if(app.listening)await new Promise(done=>app.close(done))
    rmSync(root,{recursive:true,force:true})
  })
  const {request}=await import('node:http')
  function call(path,body,cookie='',method=body?'POST':'GET',headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(HOST).host,Cookie:cookie,Origin:HOST,'Content-Type':headers['Content-Type']||'application/json',...headers}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0],
          cache:res.headers['cache-control'],csp:res.headers['content-security-policy']}))
      })
      req.on('error',reject)
      req.end(body===undefined||body===null?'':Buffer.isBuffer(body)?body:JSON.stringify(body))
    })
  }
  async function login(id){
    const email=id+'@example.invalid'
    await call('/pin',{email})
    const response=await call('/verify',{email,code:inbox.get(email)})
    const cookie=response.cookie.split(';')[0]
    const boot=JSON.parse((await call('/',null,cookie)).data.match(/application\/json">(.+?)<\/script>/)[1])
    return {cookie,guard:boot.guard,space:boot.space,
      get:path=>call(path,null,cookie),
      post:(path,data={})=>call(path,{guard:boot.guard,...data},cookie),
      api:(method,path,body,type='application/json')=>call(path,body,cookie,method,{'X-Kitchen-Guard':boot.guard,'Content-Type':type})}
  }
  return {app,call,login,tick:ms=>time+=ms,now:()=>time,root}
}

function parse(res){
  return res.data?JSON.parse(res.data):null
}

function assertNoSecrets(payload,extra=[]){
  const text=JSON.stringify(payload)
  for(const leak of ['draft','source photo','oats','Member one','Member two','example.invalid','kitchen.sqlite','workerToken','Bearer ','/tmp/','captures/',...extra])
    assert.equal(text.includes(leak),false,leak)
}

test('suite config allowlist rejects external and script URLs',()=>{
  assert.equal(safePath('http://evil.example/'),null)
  assert.equal(safePath('//evil.example/'),null)
  assert.equal(safePath('javascript:alert(1)'),null)
  assert.equal(safePath('data:text/html,hi'),null)
  assert.equal(safePath('/kitchen/'),'/kitchen/')
  assert.equal(resolveSuite({enabled:true,homeHref:'https://evil.example/',apps:[]}),null)
  assert.equal(resolveSuite({enabled:false,homeHref:'/',apps:[]}),null)
  const suite=resolveSuite({enabled:true,homeHref:'/',basePath:'/kitchen/',apps:[
    {id:'bad',label:'Bad',href:'http://evil.example/'},
    {id:'also',label:'Also',href:'//evil.example/x'},
    {id:'js',label:'Js',href:'javascript:alert(1)'},
    {id:'pantry',label:'Pantry',href:'/pantry/'}
  ]})
  assert.equal(suite.basePath,'/kitchen/')
  assert.deepEqual(suite.apps.map(app=>app.id),['kitchen','pantry'])
})

test('standalone default leaves HTML without a suite rail and ignores query, cookie and Referer',async t=>{
  const {call,login}=await fixture(t)
  const owner=await login('one')
  const baseline=await owner.get('/')
  assert.equal(baseline.status,200)
  assert.equal(baseline.data.includes('data-suite'),false)
  assert.equal(baseline.data.includes('suite-rail'),false)
  assert.equal(baseline.data.includes('suite-rail.css'),false)
  assert.equal(baseline.data.includes('Skip to Kitchen content'),false)
  assert.match(baseline.csp,/frame-ancestors 'none'/)
  for(const path of ['/scan.html','/review.html']){
    const page=await owner.get(path)
    assert.equal(page.data.includes('suite-rail'),false)
    assert.equal(page.data.includes('data-suite'),false)
  }
  const probed=await owner.get('/?suite=1&homeHref=https://evil.example/')
  assert.equal(probed.data,baseline.data)
  const cookied=await call('/',null,owner.cookie+'; suite=1; suite.enabled=true')
  assert.equal(cookied.data.includes('suite-rail'),false)
  const referred=await call('/',null,owner.cookie,'GET',{Referer:'https://evil.example/suite'})
  assert.equal(referred.data.includes('suite-rail'),false)
  assert.equal(referred.data.includes('evil.example'),false)
})

test('invalid suite config falls back to standalone',async t=>{
  const {login}=await fixture(t,{suite:{enabled:true,homeHref:'http://evil.example/',apps:[{id:'x',label:'X',href:'javascript:alert(1)'}]}})
  const owner=await login('one')
  const page=await owner.get('/')
  assert.equal(page.data.includes('data-suite'),false)
  assert.equal(page.data.includes('suite-rail'),false)
})

test('suite mode renders the rail from server config on Kitchen pages',async t=>{
  const {login}=await fixture(t,{suite:SUITE})
  const owner=await login('one')
  for(const path of ['/','/index.html','/scan.html','/review.html']){
    const page=await owner.get(path)
    assert.equal(page.status,200)
    assert.match(page.data,/data-suite="homestead"/)
    assert.match(page.data,/suite-rail\.css/)
    assert.match(page.data,/Skip to Kitchen content/)
    assert.match(page.data,/<nav class="suite-rail" aria-label="Homestead OS suite">/)
    assert.ok(page.data.indexOf('<nav class="suite-rail"')<page.data.indexOf('<header class="farm-masthead">'))
    assert.match(page.data,/aria-label="Kitchen"/)
    assert.match(page.csp,/frame-ancestors 'none'/)
  }
  const print=await owner.get('/print.html')
  assert.equal(print.data.includes('suite-rail'),false)
})

test('GET /api/suite/status enforces auth, views, cache and schema',async t=>{
  const {call,login}=await fixture(t,{suite:{...SUITE,basePath:'/kitchen/'}})
  const unauth=await call('/api/suite/status?view=shared')
  assert.equal(unauth.status,401)
  assert.equal(unauth.cache,'private, no-store')
  assert.equal(unauth.data.includes('meal'),false)
  const owner=await login('one')
  const member=await login('two')
  const other=await login('three')
  const plan={
    plan:[{id:'classic-pot-roast-with-carrots-and-onions',batches:1,day:'Saturday',meal:'Dinner'}],
    weeks:{},pantry:'flour',stock:{},bought:{}
  }
  assert.equal((await owner.post('/plan',{space:owner.space,rev:0,data:plan})).status,200)
  const otherPlan={
    plan:[{id:'maple-cinnamon-apple-crisp',batches:1,day:'Saturday',meal:'Dinner'}],
    weeks:{},pantry:'sugar',stock:{},bought:{}
  }
  assert.equal((await other.post('/plan',{space:other.space,rev:0,data:otherPlan})).status,200)
  assert.equal((await owner.post('/draft',{recipe:'local-11111111-1111-4111-8111-111111111111',after:{title:'Secret draft oats',attribution:'Member two',state:'done',directions:'Stir'}})).status,201)

  const shared=await owner.get('/api/suite/status?view=shared')
  assert.equal(shared.status,200)
  assert.equal(shared.cache,'private, no-store')
  const sharedBody=parse(shared)
  assert.deepEqual(Object.keys(sharedBody).sort(),['app','contractVersion','expiresAt','freshUntil','generatedAt','meal','view'])
  assert.equal(sharedBody.contractVersion,1)
  assert.equal(sharedBody.view,'shared')
  assert.deepEqual(sharedBody.app,{id:'kitchen',name:'Kitchen',href:'/kitchen/'})
  assert.equal(sharedBody.meal.state,'planned')
  assert.equal(sharedBody.meal.dinner.id,'classic-pot-roast-with-carrots-and-onions')
  assert.equal(sharedBody.meal.dinner.title,'Classic Pot Roast with Carrots and Onions')
  assert.equal(sharedBody.meal.dinner.serves,6)
  assert.equal(sharedBody.meal.dinner.image,'/kitchen/assets/recipes/classic-pot-roast-with-carrots-and-onions-640.webp')
  assert.equal(sharedBody.scans,undefined)
  assert.equal(sharedBody.grocery,undefined)
  assertNoSecrets(sharedBody,['Secret draft oats','flour','Classic Pot Roast with Carrots and Onions'].filter(x=>x!=='Classic Pot Roast with Carrots and Onions'))

  const denied=await member.get('/api/suite/status?view=management')
  assert.equal(denied.status,403)
  assert.equal(denied.cache,'private, no-store')
  assert.equal(denied.data.includes('meal'),false)
  assert.equal(denied.data.includes('scans'),false)

  const management=await owner.get('/api/suite/status?view=management')
  assert.equal(management.status,200)
  assert.equal(management.cache,'private, no-store')
  const body=parse(management)
  assert.equal(body.contractVersion,1)
  assert.equal(body.service.health,'ok')
  assert.equal(typeof body.grocery.needed,'number')
  assert.equal(Number.isInteger(body.grocery.needed),true)
  assert.deepEqual(Object.keys(body.scans.counts).sort(),['active','completed','readyForReview','waiting'])
  assert.equal(body.actions.every(action=>action.href.startsWith('/kitchen/')),true)
  assert.equal(body.actions.some(action=>/^https?:/.test(action.href)),false)
  assertNoSecrets(body,['Secret draft oats','flour','sugar'])
  assert.equal(JSON.stringify(body).includes('maple-cinnamon-apple-crisp'),false)

  const isolated=parse(await other.get('/api/suite/status?view=shared'))
  assert.equal(isolated.meal.dinner.title,'Maple Cinnamon Apple Crisp')
  assert.notEqual(isolated.meal.dinner.title,sharedBody.meal.dinner.title)

  const unknown=await owner.get('/api/suite/status?view=admin')
  assert.equal(unknown.status,400)
  const def=parse(await owner.get('/api/suite/status'))
  assert.equal(def.scans,undefined)
  assert.equal((await owner.post('/api/suite/status',{})).status,405)
})

test('management scan counts stay household-scoped and omit private capture text',async t=>{
  const {login}=await fixture(t,{suite:SUITE})
  const owner=await login('one')
  const other=await login('three')
  const created=parse(await owner.api('POST','/api/captures',{clientId:'suite-scan'}))
  const path='/api/captures/'+created.id
  const source=parse(await owner.api('PUT',path+'/sources/front',Buffer.from('secret scan text oats'),'text/plain'))
  assert.equal((await owner.api('PATCH',path,{version:1,pages:[{id:'p1',sourceId:source.id,side:'front'}],text:'secret scan text oats',fields:{title:'Secret oats'}})).status,200)
  assert.equal((await owner.api('POST',path+'/submit',{version:2})).status,200)
  const management=parse(await owner.get('/api/suite/status?view=management'))
  assert.equal(management.scans.counts.waiting,1)
  assert.equal(management.scans.readerOnline,false)
  assert.equal(management.service.health,'degraded')
  assert.equal(management.scans.activeStage,'queued')
  assertNoSecrets(management,['secret scan text oats','Secret oats'])
  const foreign=parse(await other.get('/api/suite/status?view=management'))
  assert.deepEqual(foreign.scans.counts,{waiting:0,active:0,readyForReview:0,completed:0})
})
