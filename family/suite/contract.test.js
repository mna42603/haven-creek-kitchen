import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {kitchen} from '../server.js'
import {mintGrant} from '../identity/service.js'
import {signPayload,PROTOCOL_VERSION,AUDIENCE} from '../identity/contract.js'
import {parseReturnHint,safeTarget,hintFromSearch} from './nav.js'
import {validateTokens,DEFAULT_TOKENS} from './theme.js'
import {resolveSuite,stripBasePath} from './config.js'
import {canManage} from './status.js'

const HOST='https://kitchen.example.invalid'
const MAC='synthetic-mac-key-for-tests-only-0001'
const SUITE={
  enabled:true,homeHref:'/',basePath:'/',
  apps:[{id:'haven-view',label:'Haven View',href:'/haven-view/'}]
}
const IDENTITY={sso:{enabled:true,issuer:'homestead-os',macKey:MAC},display:{enabled:false}}
const DISPLAY_ON={sso:{enabled:true,issuer:'homestead-os',macKey:MAC},display:{enabled:true}}

async function fixture(t,extra={}){
  const root=mkdtempSync(join(tmpdir(),'suite-contract-'))
  let time=Date.parse('2026-12-19T18:00:00')
  const inbox=new Map()
  const users=[
    {id:'ada',name:'Member Ada',email:'ada@example.invalid',admin:true},
    {id:'cam',name:'Member Cam',email:'cam@example.invalid'},
    {id:'dee',name:'Member Dee',email:'dee@example.invalid'}
  ]
  const app=kitchen({
    origin:HOST,users,database:join(root,'kitchen.sqlite'),now:()=>time,
    send:(email,code)=>inbox.set(email,code),
    groups:[{id:'cedar',name:'Cedar House',members:['ada','cam','dee']}],
    suite:SUITE,
    identity:IDENTITY,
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
        headers:{Host:new URL(HOST).host,Cookie:cookie,Origin:HOST,'Content-Type':'application/json',...headers}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0],cache:res.headers['cache-control']}))
      })
      req.on('error',reject)
      req.end(body===undefined||body===null?'':JSON.stringify(body))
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
      post:(path,data={})=>call(path,{guard:boot.guard,...data},cookie)}
  }
  async function directory(extraDir={}){
    const notice=signPayload({
      v:PROTOCOL_VERSION,iss:'homestead-os',aud:AUDIENCE,householdId:'cedar',
      revision:extraDir.revision||1,iat:time,kitchenEnabled:extraDir.kitchenEnabled??true,
      locked:extraDir.locked??false,displayApproved:extraDir.displayApproved??true,
      members:[
        {memberId:'owner-a',role:'owner',active:true,entitled:true},
        {memberId:'member-a',role:'member',active:true,entitled:true},
        {memberId:'restricted-a',role:'restricted',active:true,entitled:true}
      ]
    },MAC)
    return call('/api/identity/directory',{notice},'','POST',{Origin:''})
  }
  async function exchange(fields){
    const grant=mintGrant(MAC,{iat:time,exp:time+60_000,revision:1,deviceId:'phone-a',sessionId:'hs-session-a',householdId:'cedar',...fields},time)
    return call('/api/identity/exchange',{grant,deviceId:fields.deviceId||'phone-a'})
  }
  async function sessionFrom(response){
    assert.equal(response.status,200,response.data)
    const cookie=response.cookie.split(';')[0]
    let guard=null
    try{
      const page=await call('/',null,cookie)
      const match=page.data.match(/application\/json">(.+?)<\/script>/)
      if(match)guard=JSON.parse(match[1]).guard
    }catch{}
    return {cookie,guard,get:path=>call(path,null,cookie),post:(path,data={})=>call(path,{guard,...data},cookie)}
  }
  return {call,login,directory,exchange,sessionFrom,tick:ms=>time+=ms,now:()=>time}
}

function parse(res){return res.data?JSON.parse(res.data):null}

test('navigation targets and return hints reject external URLs and keep day plus focus',()=>{
  const suite=resolveSuite(SUITE)
  assert.equal(safeTarget('https://evil.example/',suite),null)
  assert.equal(safeTarget('//evil.example/',suite),null)
  assert.equal(safeTarget('/haven-view/',suite),'/haven-view/')
  assert.equal(safeTarget('/display.html',suite),'/display.html')
  assert.equal(parseReturnHint({returnTo:'https://evil.example/'}).error,'redirect-rejected')
  assert.equal(parseReturnHint({day:'2026-12-19',focus:'meal-dinner',from:'calendar'}).hint.focus,'meal-dinner')
  assert.equal(hintFromSearch(new URLSearchParams('day=2026-12-19&focus=meal-dinner&from=calendar')).hint.day,'2026-12-19')
  assert.equal(hintFromSearch(new URLSearchParams('next=https://evil.example/')).error,'redirect-rejected')
  assert.equal(stripBasePath('/kitchen/api/suite/status','/kitchen/'),'/api/suite/status')
  assert.equal(canManage({owner:true},{mode:'display',role:'display'}),false)
  assert.equal(canManage({owner:false},{role:'restricted'}),false)
  assert.equal(canManage({owner:true},{role:'owner'}),true)
})

test('theme tokens reject executable styles and unapproved fonts',()=>{
  assert.equal(validateTokens({...DEFAULT_TOKENS,colors:{...DEFAULT_TOKENS.colors,ink:'red'}}).error,'invalid-color')
  assert.equal(validateTokens({...DEFAULT_TOKENS,fonts:{body:'Comic Sans',heading:DEFAULT_TOKENS.fonts.heading}}).error,'unapproved-font')
  assert.equal(validateTokens({...DEFAULT_TOKENS,logo:{src:'https://evil.example/logo.png',alt:'x'}}).error,'invalid-logo')
  assert.equal(validateTokens({...DEFAULT_TOKENS,colors:{...DEFAULT_TOKENS.colors,paper:'#fffaf0',ink:'#342c24'}}).tokens.colors.ink,'#342c24')
})

test('standalone Kitchen hides display adapter and theme writes',async t=>{
  const {login,call}=await fixture(t,{suite:undefined,identity:undefined})
  const owner=await login('ada')
  assert.equal((await owner.get('/display.html')).status,404)
  assert.equal((await owner.get('/api/suite/theme')).status,404)
  const home=await owner.get('/')
  assert.equal(home.data.includes('suite-rail'),false)
  assert.equal(home.data.includes('theme-client.js'),false)
  const plan=await owner.post('/plan',{space:owner.space,rev:0,data:{plan:[],weeks:{},pantry:'oats',stock:{},bought:{}}})
  assert.equal(plan.status,200)
  assert.equal((await call('/health')).status,200)
})

test('shared display filters drafts, photos, lists and diagnostics; day query stays household scoped',async t=>{
  const {login}=await fixture(t)
  const owner=await login('ada')
  const plan={
    plan:[{id:'classic-pot-roast-with-carrots-and-onions',batches:1,day:'Saturday',meal:'Dinner'}],
    weeks:{},pantry:'secret-flour',stock:{},bought:{}
  }
  assert.equal((await owner.post('/plan',{space:owner.space,rev:0,data:plan})).status,200)
  assert.equal((await owner.post('/draft',{recipe:'local-11111111-1111-4111-8111-111111111111',after:{title:'Secret draft oats',attribution:'Member Cam',state:'done',directions:'Stir'}})).status,201)
  const shared=parse(await owner.get('/api/suite/status?view=shared&day=2026-12-19'))
  const text=JSON.stringify(shared)
  assert.equal(shared.view,'shared')
  assert.equal(shared.meal.day,'2026-12-19')
  assert.equal(shared.scans,undefined)
  assert.equal(shared.grocery,undefined)
  assert.equal(shared.diagnostics,undefined)
  assert.equal(text.includes('Secret draft oats'),false)
  assert.equal(text.includes('secret-flour'),false)
  assert.equal(text.includes('Member Cam'),false)
  assert.equal(text.includes('contributor'),false)
  const recipe=parse(await owner.get('/api/suite/recipe?id=classic-pot-roast-with-carrots-and-onions&day=2026-12-19'))
  assert.equal(recipe.readOnly,true)
  assert.equal(recipe.title,'Classic Pot Roast with Carrots and Onions')
  assert.equal(JSON.stringify(recipe).includes('attribution'),false)
  assert.equal(JSON.stringify(recipe).includes('contributor'),false)
  assert.equal((await owner.get('/api/suite/recipe?id=local-11111111-1111-4111-8111-111111111111')).status,403)
  const removedPlan={plan:[{id:'missing-family-recipe',batches:1,day:'Saturday',meal:'Dinner'}],weeks:{},pantry:'',stock:{},bought:{}}
  assert.equal((await owner.post('/plan',{space:owner.space,rev:1,data:removedPlan})).status,200)
  const removed=parse(await owner.get('/api/suite/status?view=shared&day=2026-12-19'))
  assert.equal(removed.meal.state,'removed')
  assert.equal(removed.meal.dinner,null)
  assert.equal((await owner.get('/api/suite/status?view=shared&day=19-12-2026')).status,400)
  assert.equal((await owner.get('/display.html?returnTo=https://evil.example/')).status,400)
  const page=await owner.get('/display.html?day=2026-12-19&focus=meal-dinner&from=calendar')
  assert.equal(page.status,200)
  assert.match(page.data,/suite-display-root/)
  assert.equal(page.data.includes('Scan'),false)
})

test('management diagnostics stay owner/admin only',async t=>{
  const {login}=await fixture(t)
  const owner=await login('ada')
  const member=await login('cam')
  const management=parse(await owner.get('/api/suite/status?view=management'))
  assert.equal(management.view,'management')
  assert.equal(typeof management.diagnostics.workerOnline,'boolean')
  assert.equal(management.diagnostics.backup.configured,false)
  assert.equal(JSON.stringify(management).includes('backup-status.json'),false)
  assert.equal((await member.get('/api/suite/status?view=management')).status,403)
  const shared=parse(await member.get('/api/suite/status?view=shared'))
  assert.equal(shared.diagnostics,undefined)
  assert.equal(shared.scans,undefined)
})

test('theme revision conflicts, rollback and household writes',async t=>{
  const {login}=await fixture(t)
  const owner=await login('ada')
  const member=await login('cam')
  const first=parse(await owner.get('/api/suite/theme'))
  assert.equal(first.revision,1)
  assert.equal(first.tokens.accent.kitchen,'#9a4320')
  const denied=await member.post('/api/suite/theme',{expectedRevision:1,tokens:{...first.tokens,accent:{kitchen:'#123333'}}})
  assert.equal(denied.status,403)
  const saved=await owner.post('/api/suite/theme',{expectedRevision:1,tokens:{...first.tokens,accent:{kitchen:'#123333'}}})
  assert.equal(saved.status,200)
  assert.equal(parse(saved).revision,2)
  assert.equal(parse(saved).tokens.accent.kitchen,'#123333')
  const conflict=await owner.post('/api/suite/theme',{expectedRevision:1,tokens:first.tokens})
  assert.equal(conflict.status,409)
  assert.equal(parse(conflict).error,'revision-conflict')
  const rolled=await owner.post('/api/suite/theme/rollback',{expectedRevision:2,toRevision:1})
  assert.equal(rolled.status,200)
  assert.equal(parse(rolled).tokens.accent.kitchen,'#9a4320')
  const bad=await owner.post('/api/suite/theme',{expectedRevision:parse(rolled).revision,tokens:{...first.tokens,fonts:{body:'Comic Sans',heading:first.tokens.fonts.heading}}})
  assert.equal(bad.status,400)
})

test('display grants stay default-off; enabled display sees shared meal only',async t=>{
  const off=await fixture(t)
  assert.equal((await off.directory()).status,200)
  const denied=await off.exchange({typ:'display',role:'display',displayId:'wall-a',memberId:null,jti:'disp-off',deviceId:'panel-a',sessionId:'disp-session'})
  assert.equal(denied.status,403)
  assert.match(denied.data,/display-disabled/)

  const on=await fixture(t,{identity:DISPLAY_ON})
  assert.equal((await on.directory({displayApproved:true})).status,200)
  const owner=await on.sessionFrom(await on.exchange({memberId:'owner-a',role:'owner',jti:'own-1'}))
  assert.equal((await owner.post('/plan',{space:'group-cedar',rev:0,data:{
    plan:[{id:'classic-pot-roast-with-carrots-and-onions',batches:1,day:'Saturday',meal:'Dinner'}],
    weeks:{},pantry:'flour',stock:{},bought:{}
  }})).status,200)
  const panel=await on.sessionFrom(await on.exchange({typ:'display',role:'display',displayId:'wall-a',jti:'disp-ok',deviceId:'panel-a',sessionId:'disp-session'}))
  const shared=await panel.get('/api/suite/status?view=shared')
  assert.equal(shared.status,200)
  const body=parse(shared)
  assert.equal(body.meal.dinner.title,'Classic Pot Roast with Carrots and Onions')
  assert.equal(body.scans,undefined)
  assert.equal(body.diagnostics,undefined)
  assert.equal((await panel.get('/api/suite/status?view=management')).status,403)
  assert.equal((await panel.get('/')).status,403)
  assert.equal((await panel.get('/recipes-preview.json')).status,403)
  assert.equal((await panel.get('/display.html?day=2026-12-19&focus=meal-dinner&from=calendar')).status,200)
  const recipe=parse(await panel.get('/api/suite/recipe?id=classic-pot-roast-with-carrots-and-onions'))
  assert.equal(recipe.readOnly,true)
  assert.equal((await panel.post('/api/suite/theme',{expectedRevision:1,tokens:DEFAULT_TOKENS})).status,403)

  const restricted=await on.sessionFrom(await on.exchange({memberId:'restricted-a',role:'restricted',jti:'rest-1',sessionId:'rest-session'}))
  assert.equal((await restricted.get('/api/suite/status?view=shared')).status,200)
  assert.equal((await restricted.get('/api/suite/status?view=management')).status,403)

  assert.equal((await on.directory({revision:2,kitchenEnabled:true,locked:true,displayApproved:true})).status,200)
  assert.equal((await panel.get('/api/suite/status?view=shared')).status,401)
})

test('reverse-proxy base path serves suite routes without changing /health',async t=>{
  const {login,call}=await fixture(t,{suite:{...SUITE,basePath:'/kitchen/'}})
  const owner=await login('ada')
  const page=await owner.get('/kitchen/')
  assert.equal(page.status,200)
  assert.match(page.data,/data-suite="homestead"/)
  assert.match(page.data,/\/kitchen\/family\/suite\/suite-rail.css/)
  const shared=await owner.get('/kitchen/api/suite/status?view=shared')
  assert.equal(shared.status,200)
  assert.equal(parse(shared).app.href,'/kitchen/')
  assert.equal((await call('/health')).status,200)
  assert.equal((await owner.get('/kitchen/display.html')).status,200)
})
