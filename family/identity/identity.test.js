import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import vm from 'node:vm'
import {kitchen} from '../server.js'
import {
  AUDIENCE,CONTRACT_VERSION,PROTOCOL_VERSION,entitlementsFor,parseGrant,signPayload,
  validateContractDocument,verifySigned
} from './contract.js'
import {mintGrant} from './service.js'

const HOST='https://kitchen.example.invalid'
const MAC='synthetic-mac-key-for-tests-only-0001'
const IDENTITY={sso:{enabled:true,issuer:'homestead-os',macKey:MAC},display:{enabled:false}}
const DISPLAY_ON={sso:{enabled:true,issuer:'homestead-os',macKey:MAC},display:{enabled:true}}

function fixtureDoc(name){
  return JSON.parse(readFileSync(new URL('./fixtures/'+name,import.meta.url),'utf8'))
}

async function fixture(t,extra={}){
  const root=mkdtempSync(join(tmpdir(),'identity-'))
  const database=join(root,'kitchen.sqlite')
  let time=1_700_000_000_000
  const inbox=new Map()
  const users=[
    {id:'ada',name:'Ada Owner',email:'ada@example.invalid',admin:true},
    {id:'bea',name:'Bea Parent',email:'bea@example.invalid'},
    {id:'cam',name:'Cam Member',email:'cam@example.invalid'},
    {id:'dee',name:'Dee Restricted',email:'dee@example.invalid'},
    {id:'eve',name:'Eve Owner',email:'eve@example.invalid'},
    {id:'fay',name:'Fay Member',email:'fay@example.invalid'},
    {id:'overlap-cedar',name:'Overlap Cedar',email:'overlap.cedar@example.invalid'},
    {id:'overlap-maple',name:'Overlap Maple',email:'overlap.maple@example.invalid'},
    {id:'twin',name:'Twin Email',email:'shared@example.invalid'}
  ]
  const app=kitchen({
    origin:HOST,users,database,now:()=>time,send:(email,code)=>inbox.set(email,code),
    groups:[
      {id:'cedar',name:'Cedar House',members:['ada','bea','cam','dee','overlap-cedar','twin']},
      {id:'maple',name:'Maple House',members:['eve','fay','overlap-maple']}
    ],
    identity:IDENTITY,
    suite:{enabled:true,homeHref:'/',basePath:'/',apps:[{id:'haven-view',label:'Haven View',href:'/haven-view/'}]},
    ...extra
  })
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    if(app.listening)await new Promise(done=>app.close(done))
    rmSync(root,{recursive:true,force:true})
  })
  const {request}=await import('node:http')
  function call(path,body,cookie='',origin=HOST,method=body?'POST':'GET',headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(HOST).host,Cookie:cookie,Origin:origin,'Content-Type':'application/json',...headers}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0],
          type:res.headers['content-type']}))
      })
      req.on('error',reject)
      req.end(body===undefined||body===null?'':Buffer.isBuffer(body)?body:JSON.stringify(body))
    })
  }
  async function login(id){
    const email=users.find(u=>u.id===id).email
    await call('/pin',{email})
    const response=await call('/verify',{email,code:inbox.get(email)})
    assert.equal(response.status,200)
    const cookie=response.cookie.split(';')[0]
    const boot=async (path='/')=>JSON.parse((await call(path,null,cookie)).data.match(/application\/json">(.+?)<\/script>/)[1])
    const {guard}=await boot()
    const post=(path,data={})=>call(path,{guard,...data},cookie)
    return {boot,post,cookie,guard,get:path=>call(path,null,cookie),
      me:async()=>JSON.parse((await call('/me',null,cookie)).data),
      rawCookie:cookie.split('=').slice(1).join('=')}
  }
  async function directory(household,extraDir={}){
    const houses=fixtureDoc('households.json').households
    const base=houses.find(h=>h.householdId===household)
    const notice=signPayload({
      v:PROTOCOL_VERSION,iss:'homestead-os',aud:AUDIENCE,householdId:base.householdId,
      revision:extraDir.revision||base.revision,iat:time,kitchenEnabled:extraDir.kitchenEnabled??base.kitchenEnabled,
      locked:extraDir.locked??base.locked,displayApproved:extraDir.displayApproved??base.displayApproved,
      members:(extraDir.members||base.members).map(({memberId,role,active,entitled})=>({memberId,role,active,entitled}))
    },MAC)
    return call('/api/identity/directory',{notice},'',HOST,'POST',{Origin:''})
  }
  function grant(fields){
    return mintGrant(MAC,{iat:time,exp:time+60_000,revision:1,deviceId:'phone-a',sessionId:'hs-session-a',...fields},time)
  }
  async function exchange(fields,body={}){
    return call('/api/identity/exchange',{grant:grant(fields),deviceId:fields.deviceId||'phone-a',...body})
  }
  async function sessionFrom(response){
    assert.equal(response.status,200,response.data)
    const cookie=response.cookie.split(';')[0]
    const boot=async (path='/')=>{
      const page=await call(path,null,cookie)
      const match=page.data.match(/application\/json">(.+?)<\/script>/)
      if(!match)throw Error('no boot')
      return JSON.parse(match[1])
    }
    const me=async()=>JSON.parse((await call('/me',null,cookie)).data)
    let guard
    try{guard=(await boot()).guard}catch{guard=null}
    const post=(path,data={})=>call(path,{guard,...data},cookie)
    return {cookie,boot,me,post,guard,get:path=>call(path,null,cookie)}
  }
  return {app,call,login,inbox,users,database,tick:ms=>time+=ms,now:()=>time,directory,grant,exchange,sessionFrom,root}
}

test('contract document and synthetic fixtures stay versioned and renderer-independent',()=>{
  const positive=fixtureDoc('positive.json')
  const negative=fixtureDoc('negative.json')
  const households=fixtureDoc('households.json')
  assert.deepEqual(validateContractDocument(positive),[])
  assert.equal(households.households.length,2)
  assert.equal(positive.audience,AUDIENCE)
  assert.equal(CONTRACT_VERSION,1)
  const now=1_700_000_000_000
  for(const row of positive.cases){
    const grant={...row.grant,iat:now,exp:now+60_000}
    if(grant.memberId===null)delete grant.memberId
    const parsed=parseGrant(grant,now)
    assert.equal(parsed.error,undefined,row.id)
  }
  const base={v:1,iss:'homestead-os',aud:AUDIENCE,jti:'grant-owner-a',iat:now,exp:now+60_000,typ:'personal',
    householdId:'cedar',memberId:'owner-a',role:'owner',deviceId:'phone-a',sessionId:'hs-session-a',
    entitlements:entitlementsFor('owner'),revision:1}
  for(const row of negative.cases){
    const grant={...base,...row.patch}
    if(row.patch.expOffset)grant.exp=now+row.patch.expOffset
    const parsed=parseGrant(grant,now)
    assert.equal(parsed.error,row.error,row.id)
  }
})

test('standalone email and PIN still work and SSO stays off by default',async t=>{
  const f=await fixture(t,{identity:undefined})
  const ada=await f.login('ada')
  assert.equal((await ada.me()).id,'ada')
  assert.equal((await f.call('/api/identity/exchange',{grant:'nope'})).status,404)
  const contract=JSON.parse((await f.call('/api/identity/contract',null)).data)
  assert.equal(contract.sso,false)
  assert.equal(contract.display,false)
})

test('valid SSO handoff needs no PIN and rejects replay, expiry, audience, issuer, version, CSRF and redirects',async t=>{
  const f=await fixture(t)
  assert.equal((await f.directory('cedar')).status,200)
  const first=await f.exchange({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-ok-1'})
  const session=await f.sessionFrom(first)
  assert.equal((await session.me()).id.startsWith('hs-')||(await session.me()).id==='ada',true)
  const replay=await f.call('/api/identity/exchange',{grant:f.grant({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-ok-1'})})
  assert.equal(replay.status,401)
  assert.match(replay.data,/replay/)
  f.tick(61_000)
  const expired=await f.exchange({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-exp',exp:f.now()-1,iat:f.now()-60_000})
  assert.equal(expired.status,401)
  const badAud=await f.call('/api/identity/exchange',{grant:mintGrant(MAC,{aud:'haven-view',householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-aud',iat:f.now(),exp:f.now()+60_000},f.now())})
  assert.equal(badAud.status,400)
  const badIss=await f.call('/api/identity/exchange',{grant:mintGrant(MAC,{iss:'other-issuer',householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-iss',iat:f.now(),exp:f.now()+60_000},f.now())})
  assert.equal(badIss.status,401)
  const badVer=await f.call('/api/identity/exchange',{grant:mintGrant(MAC,{v:2,householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-ver',iat:f.now(),exp:f.now()+60_000},f.now())})
  assert.equal(badVer.status,400)
  assert.equal((await f.call('/api/identity/exchange',{grant:f.grant({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-csrf'})},'', 'https://other.invalid')).status,403)
  assert.equal((await f.call('/api/identity/exchange',{grant:f.grant({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-redir'}),redirect:'https://evil.example.invalid'})).status,400)
  assert.equal((await f.call('/api/identity/exchange?grant=abc',null)).status,400)
  const token=f.grant({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-mac'})
  assert.equal(verifySigned(token,MAC).householdId,'cedar')
  assert.equal(verifySigned(token,'wrong-mac-key-wrong-mac-key-wrong!!'),null)
})

test('explicit linking refuses email-only merge, supports unlink and recovery, and keeps standalone PIN',async t=>{
  const f=await fixture(t)
  assert.equal((await f.directory('cedar')).status,200)
  const ada=await f.login('ada')
  const twin=await f.login('twin')
  assert.equal((await ada.post('/api/identity/link',{email:'ada@example.invalid'})).status,400)
  assert.equal((await ada.post('/api/identity/link',{householdId:'cedar',memberId:'owner-a',email:'ada@example.invalid'})).status,409)
  assert.equal((await ada.post('/api/identity/link',{householdId:'cedar',memberId:'owner-a'})).status,200)
  assert.equal((await twin.post('/api/identity/link',{householdId:'cedar',memberId:'owner-a'})).status,409)
  const plan={plan:[],weeks:{},pantry:'cedar-oats',bought:{}}
  assert.equal((await ada.post('/plan',{space:'group-cedar',rev:0,data:plan})).status,200)
  assert.equal((await ada.post('/draft',{recipe:'local-11111111-1111-4111-8111-111111111111',after:{title:'Jam',attribution:'Ada',state:'done',directions:'Stir'}})).status,201)
  assert.equal((await ada.post('/api/identity/unlink')).status,200)
  f.tick(61_000)
  const again=await f.login('ada')
  assert.equal((await again.boot()).initial.pantry,'cedar-oats')
  const recipes=JSON.parse((await again.get('/recipes-preview.json')).data)
  assert.equal(recipes.at(-1).author,'ada')
  assert.equal((await again.post('/api/identity/recover',{householdId:'cedar',memberId:'owner-a'})).status,200)
  const linked=await f.exchange({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'grant-linked'})
  const sso=await f.sessionFrom(linked)
  assert.equal((await sso.me()).id,'ada')
})

test('overlapping memberships, restricted roles, denied deep links and household isolation',async t=>{
  const f=await fixture(t)
  assert.equal((await f.directory('cedar')).status,200)
  assert.equal((await f.directory('maple')).status,200)
  const cedar=await f.login('overlap-cedar')
  const maple=await f.login('overlap-maple')
  assert.equal((await cedar.post('/api/identity/link',{householdId:'cedar',memberId:'overlap-a'})).status,200)
  assert.equal((await maple.post('/api/identity/link',{householdId:'maple',memberId:'overlap-a'})).status,200)
  const cedarSso=await f.sessionFrom(await f.exchange({householdId:'cedar',memberId:'overlap-a',role:'member',jti:'ov-cedar',sessionId:'sess-cedar'}))
  const mapleSso=await f.sessionFrom(await f.exchange({householdId:'maple',memberId:'overlap-a',role:'parent',jti:'ov-maple',sessionId:'sess-maple',deviceId:'phone-b'}))
  assert.equal((await cedarSso.me()).id,'overlap-cedar')
  assert.equal((await mapleSso.me()).id,'overlap-maple')
  const plan={plan:[],weeks:{},pantry:'maple-oats',bought:{}}
  assert.equal((await mapleSso.post('/plan',{space:'group-maple',rev:0,data:plan})).status,200)
  assert.equal((await cedarSso.post('/plan',{space:'group-maple',rev:1,data:plan})).status,403)
  const dee=await f.login('dee')
  assert.equal((await dee.post('/api/identity/link',{householdId:'cedar',memberId:'restricted-a'})).status,200)
  const restricted=await f.sessionFrom(await f.exchange({householdId:'cedar',memberId:'restricted-a',role:'restricted',jti:'rest-1'}))
  assert.equal((await restricted.get('/')).status,200)
  assert.equal((await restricted.post('/plan',{space:'group-cedar',rev:0,data:plan})).status,403)
  assert.equal((await restricted.get('/scan.html')).status,403)
  assert.equal((await restricted.get('/review.html')).status,403)
})

test('role downgrade, app opt-out, display lock, revocation during outage and reconnect',async t=>{
  const f=await fixture(t,{identity:DISPLAY_ON})
  assert.equal((await f.directory('cedar')).status,200)
  const member=await f.sessionFrom(await f.exchange({householdId:'cedar',memberId:'member-a',role:'member',jti:'role-1'}))
  const plan={plan:[],weeks:{},pantry:'role-oats',bought:{}}
  assert.equal((await member.post('/plan',{space:'group-cedar',rev:0,data:plan})).status,200)
  const houses=fixtureDoc('households.json').households[0]
  assert.equal((await f.directory('cedar',{revision:2,members:houses.members.map(row=>row.memberId==='member-a'?{...row,role:'restricted'}:row)})).status,200)
  assert.equal((await member.post('/plan',{space:'group-cedar',rev:1,data:{...plan,pantry:'nope'}})).status,403)
  assert.equal((await f.directory('cedar',{revision:3,kitchenEnabled:false})).status,200)
  assert.equal((await member.get('/me')).status,401)
  assert.equal((await f.directory('cedar',{revision:4,kitchenEnabled:true,locked:true,displayApproved:true})).status,200)
  const locked=await f.exchange({typ:'display',role:'display',householdId:'cedar',displayId:'wall-a',memberId:null,jti:'disp-lock',deviceId:'panel-a',sessionId:'disp-session'})
  assert.equal(locked.status,403)
  assert.equal((await f.directory('cedar',{revision:5,kitchenEnabled:true,locked:false,displayApproved:true})).status,200)
  const display=await f.exchange({typ:'display',role:'display',householdId:'cedar',displayId:'wall-a',jti:'disp-ok',deviceId:'panel-a',sessionId:'disp-session'})
  const panel=await f.sessionFrom(display)
  assert.equal((await panel.get('/api/suite/status?view=shared')).status,200)
  assert.equal((await panel.get('/')).status,403)
  assert.equal((await panel.get('/recipes-preview.json')).status,403)
  const notice=signPayload({
    v:PROTOCOL_VERSION,iss:'homestead-os',aud:AUDIENCE,jti:'rev-1',iat:f.now(),revision:6,
    householdId:'cedar',deviceId:'panel-a',sessionId:'disp-session',displayId:'wall-a',reason:'outage-revoke'
  },MAC)
  assert.equal((await f.call('/api/identity/revoke',{notice},'','','POST',{Origin:''})).status,200)
  assert.equal((await panel.get('/api/suite/status?view=shared')).status,401)
  const personal=await f.sessionFrom(await f.exchange({householdId:'cedar',memberId:'owner-a',role:'owner',jti:'owner-live',sessionId:'owner-session'}))
  assert.equal((await personal.get('/me')).status,200)
})

test('display stays disabled by default and never inherits owner access',async t=>{
  const f=await fixture(t)
  assert.equal((await f.directory('cedar',{displayApproved:true})).status,200)
  const denied=await f.exchange({typ:'display',role:'display',householdId:'cedar',displayId:'wall-a',jti:'disp-off',deviceId:'panel-a',sessionId:'disp-session'})
  assert.equal(denied.status,403)
  assert.match(denied.data,/display-disabled/)
})

test('CSRF guard, sign-out across tabs contract, View As audit attribution and cache helper',async t=>{
  const f=await fixture(t)
  assert.equal((await f.directory('cedar')).status,200)
  const ada=await f.login('ada')
  assert.equal((await ada.post('/api/identity/link',{householdId:'cedar',memberId:'owner-a'})).status,200)
  const cam=await f.login('cam')
  assert.equal((await cam.post('/api/identity/link',{householdId:'cedar',memberId:'member-a'})).status,200)
  assert.equal((await f.call('/plan',{space:'group-cedar',rev:0,data:{plan:[],weeks:{},pantry:'x'}},ada.cookie)).status,401)
  assert.equal((await f.call('/api/identity/link',{guard:ada.guard,householdId:'cedar',memberId:'owner-a'},ada.cookie,HOST,'POST',{'Content-Type':'text/plain'})).status,403)
  assert.equal((await ada.post('/admin/impersonate',{user:'cam',household:'group-cedar'})).status,200)
  const db=new DatabaseSync(f.database,{readOnly:true})
  const rows=db.prepare('SELECT * FROM admin_audit_log ORDER BY id').all()
  db.close()
  const start=rows.find(row=>row.action==='impersonation.start')
  assert.equal(start.actor_user_id,'ada')
  assert.equal(start.target_user_id,'cam')
  const dumped=JSON.stringify(rows)
  assert.equal(dumped.includes(ada.rawCookie),false)
  const client=readFileSync(new URL('./client.js',import.meta.url),'utf8')
  assert.match(client,/clearPrivateClientState/)
  assert.match(client,/hcf-review-focus/)
  assert.equal(/\bexport\b/.test(client),false)
  assert.doesNotThrow(()=>new vm.Script(client,{filename:'family/identity/client.js'}))
  const served=await f.call('/family/identity/client.js',null)
  assert.equal(served.status,200)
  assert.equal(/\bexport\b/.test(served.data),false)
  assert.equal((await ada.post('/logout')).status,200)
  assert.equal((await ada.get('/me')).status,401)
  const family=readFileSync(new URL('../client.js',import.meta.url),'utf8')
  assert.match(family,/kitchen-session/)
  assert.match(family,/clearPrivateClientState/)
})

test('fresh verification is required for account changes after trust expires',async t=>{
  const f=await fixture(t)
  const ada=await f.login('ada')
  f.tick(11*60_000)
  assert.equal((await ada.post('/members/add',{name:'New Cook',email:'newcook@example.invalid'})).status,403)
  const fresh=await f.login('ada')
  assert.equal((await fresh.post('/members/add',{name:'New Cook',email:'newcook@example.invalid'})).status,200)
})
