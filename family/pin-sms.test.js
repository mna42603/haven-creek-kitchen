import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createServer as createHttpServer} from 'node:http'
import {createServer as createNetServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {kitchen} from './server.js'
import {
  createMockSms,maskEmail,maskPhone,normalizePhone,parseSmsAllowedNumbers,pinDeliveryMax,
  pinDeliveryTtl,pinReadyCacheMs,pinReadyRate,pinSmsText,prunePinDeliveries,resolveSmsAllowlist,smsHost,
  smsEnabledFlag
} from './pin-delivery.js'
import {createRustybee,createRustybeePinSms,normalizeRustybeeState} from './rustybee.js'
import {bindLogin} from './login.js'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')

const host='https://kitchen.example.invalid'
const phoneA='+15555550101'
const phoneB='+15555550102'
const apiKey='rb_test_example_key'
const loginHtml=readFileSync(new URL('./login.html',import.meta.url),'utf8')
const loginJs=readFileSync(new URL('./login.js',import.meta.url),'utf8')
const dockerfile=readFileSync(new URL('./Dockerfile',import.meta.url),'utf8')
const serverJs=readFileSync(new URL('./server.js',import.meta.url),'utf8')

async function waitFor(fn,tries=50){
  for(let i=0;i<tries;i++){
    const value=await fn()
    if(value)return value
    await new Promise(resolve=>setTimeout(resolve,20))
  }
  throw Error('timed out')
}

async function fixture(t,extra={}){
  let time=extra.time??1_700_000_000_000
  const inbox=new Map()
  const sms=extra.sms||createMockSms({now:()=>time})
  const users=extra.users||[
    {id:'owner',name:'Owner',email:'owner@example.invalid',admin:true,phone:phoneA,pinChannel:'sms'},
    {id:'cook',name:'Cook',email:'cook@example.invalid',phone:phoneB,pinChannel:'sms'},
    {id:'nophone',name:'NoPhone',email:'nophone@example.invalid'},
    {id:'neighbor',name:'Neighbor',email:'neighbor@example.invalid',phone:'+15555550103',pinChannel:'sms'}
  ]
  const groups=extra.groups||[
    {id:'home',name:'House',members:['owner','cook','nophone']},
    {id:'other',name:'Other',members:['neighbor']}
  ]
  const app=kitchen({
    origin:host,users,groups,database:':memory:',now:()=>time,
    send:(email,code)=>inbox.set(email,code),
    pinSms:sms,smsEnabled:extra.smsEnabled!==false,...extra.kitchen
  })
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{if(app.listening)app.close()})
  const {request}=await import('node:http')
  function call(path,body,cookie='',method=body?'POST':'GET'){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(host).host,Cookie:cookie,Origin:host,'Content-Type':'application/json'}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0],
          json(){return data?JSON.parse(data):{}}}))
      })
      req.on('error',reject)
      req.end(body?JSON.stringify(body):undefined)
    })
  }
  return {app,call,inbox,sms,tick:ms=>time+=ms,now:()=>time}
}

function lastSms(sms){
  return sms.messages.at(-1)
}

test('1. correct SMS PIN verification creates a session',async t=>{
  const {call,sms}=await fixture(t)
  assert.equal((await call('/pin',{email:'owner@example.invalid',channel:'sms'})).status,202)
  const row=await waitFor(()=>lastSms(sms))
  assert.equal(row.phone,phoneA)
  assert.match(row.code,/^\d{6}$/)
  assert.equal(row.state,'queued')
  const verified=await call('/verify',{email:'owner@example.invalid',code:row.code})
  assert.equal(verified.status,200)
  assert.match(verified.cookie,/HttpOnly; SameSite=Strict/)
  const me=await call('/me',null,verified.cookie.split(';')[0],'GET')
  assert.equal(me.status,200)
  assert.equal(JSON.parse(me.data).id,'owner')
  assert.equal(JSON.parse(me.data).household,'House')
})

test('2. incorrect SMS PIN is rejected',async t=>{
  const {call,sms}=await fixture(t)
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  const wrong=row.code==='123456'?'000000':'123456'
  assert.equal((await call('/verify',{email:'cook@example.invalid',code:wrong})).status,401)
  assert.equal((await call('/verify',{email:'cook@example.invalid',code:row.code})).status,200)
})

test('3. expired SMS PIN is rejected, including late gateway delivery',async t=>{
  const {call,sms,tick}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  sms.advance(row.id,'delivered')
  tick(600001)
  sms.advance(row.id,'delivered')
  assert.equal((await call('/verify',{email:'owner@example.invalid',code:row.code})).status,401)
})

test('4. reused SMS PIN is rejected',async t=>{
  const {call,sms}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  assert.equal((await call('/verify',{email:'owner@example.invalid',code:row.code})).status,200)
  assert.equal((await call('/verify',{email:'owner@example.invalid',code:row.code})).status,401)
})

test('5. five failed SMS PIN attempts lock the code',async t=>{
  const {call,sms}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  const wrong=row.code==='123456'?'000000':'123456'
  for(let i=0;i<5;i++)assert.equal((await call('/verify',{email:'owner@example.invalid',code:wrong})).status,401)
  assert.equal((await call('/verify',{email:'owner@example.invalid',code:row.code})).status,401)
})

test('6. duplicate SMS requests honor cooldown and timeouts are not retried',async t=>{
  const {call,sms,tick}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const first=await waitFor(()=>lastSms(sms))
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,1)
  assert.equal(lastSms(sms).code,first.code)
  tick(61000)
  sms.setMode('timeout')
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,1)
  tick(61000)
  sms.setMode('ok')
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const second=await waitFor(()=>sms.messages.length===2&&lastSms(sms))
  assert.notEqual(second.code,first.code)
})

test('7. offline gateway, 5xx, and HTTP 202 stay queued rather than delivered',async t=>{
  const sms=createMockSms()
  const {call}=await fixture(t,{sms})
  sms.setMode('offline')
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,false)
  assert.equal((await call('/pin',{email:'owner@example.invalid',channel:'sms'})).status,202)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,0)

  sms.setMode('http500')
  const fail=await fixture(t,{sms:createMockSms()})
  fail.sms.setMode('http500')
  await fail.call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(fail.sms.messages.length,0)
  assert.equal((await fail.call('/verify',{email:'owner@example.invalid',code:'123456'})).status,401)

  const queued=createMockSms()
  const ready=await fixture(t,{sms:queued})
  assert.equal((await ready.call('/pin/ready',null,'','GET')).json().sms,true)
  await ready.call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(queued))
  assert.equal(row.state,'queued')
  assert.notEqual(row.state,'delivered')
  queued.advance(row.id,'dispatched')
  assert.equal(queued.advance(row.id,'sent').state,'sent')
  queued.advance(row.id,'delivered')
  assert.equal((await queued.status(row.id)).state,'delivered')
  assert.equal(normalizeRustybeeState('delivered',202),'queued')
  assert.equal(normalizeRustybeeState('queued',202),'queued')
})

test('8. unauthorized SMS recipients are rejected without sending',async t=>{
  const {call,sms,tick}=await fixture(t)
  const unknown=await call('/pin',{email:'unknown@example.invalid',channel:'sms',phone:'+15555550999'})
  const known=await call('/pin',{email:'owner@example.invalid',channel:'sms',phone:'+15555550999',to:'+15555550999'})
  assert.equal(unknown.status,202)
  assert.equal(known.status,202)
  assert.equal(unknown.data,known.data)
  const row=await waitFor(()=>lastSms(sms))
  assert.equal(row.phone,phoneA)
  assert.equal(sms.messages.length,1)
  assert.equal(sms.messages.some(item=>item.phone==='+15555550999'),false)

  tick(61000)
  await call('/pin',{email:'nophone@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,1)

  const owner=await (async()=>{
    await call('/pin',{email:'owner@example.invalid',channel:'email'})
    return null
  })()
  void owner
})

test('8b. revoked membership cannot receive or use an SMS PIN',async t=>{
  const {call,sms,inbox,tick}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'email'})
  await waitFor(()=>inbox.get('owner@example.invalid'))
  const admin=await call('/verify',{email:'owner@example.invalid',code:inbox.get('owner@example.invalid')})
  const cookie=admin.cookie.split(';')[0]
  const boot=JSON.parse((await call('/',null,cookie,'GET')).data.match(/application\/json">(.+?)<\/script>/)[1])
  tick(61000)
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  const removed=await call('/members/remove',{guard:boot.guard,id:'cook'},cookie)
  assert.equal(removed.status,200)
  assert.equal((await call('/verify',{email:'cook@example.invalid',code:row.code})).status,401)
  tick(61000)
  const before=sms.messages.length
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,before)
})

test('9. email fallback works when SMS is unavailable',async t=>{
  const sms=createMockSms()
  sms.setMode('offline')
  const {call,inbox}=await fixture(t,{sms})
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,false)
  assert.equal((await call('/pin',{email:'owner@example.invalid',channel:'sms'})).status,202)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,0)
  assert.equal((await call('/pin',{email:'owner@example.invalid',channel:'email'})).status,202)
  const code=await waitFor(()=>inbox.get('owner@example.invalid'))
  assert.equal((await call('/verify',{email:'owner@example.invalid',code})).status,200)
})

test('login markup offers text or email without inline handlers or raw destinations',()=>{
  assert.match(loginHtml,/Text me a code/)
  assert.match(loginHtml,/Email me a code/)
  assert.equal(/on(click|submit|load)=/i.test(loginHtml),false)
  assert.equal(loginHtml.includes('<script>'),false)
  assert.equal(loginJs.includes('innerHTML'),false)
  assert.equal(serverJs.includes('innerHTML'),false)
  assert.match(dockerfile,/family\/pin-delivery\.js/)
  assert.match(dockerfile,/family\/phone\.js/)
  assert.match(dockerfile,/family\/rustybee\.js/)
  assert.equal(normalizePhone(phoneA),phoneA)
  assert.equal(maskEmail('owner@example.invalid'),'o•••@example.invalid')
  assert.equal(maskPhone(phoneA),'••• ••• 0101')
  const smsText=pinSmsText('246810',smsHost(host))
  assert.equal(smsText.split('\n')[0],'Your Haven Creek Kitchen sign-in code is 246810.')
  assert.match(smsText,/sign-in code is 246810/)
  assert.equal(smsText.split('\n').at(-1),'@kitchen.example.invalid #246810')
  assert.deepEqual([...new Set(smsText.match(/\d{4,8}/g)||[])],['246810'])
})

test('sign-in client requests SMS without sending a phone number and falls back to email',async()=>{
  const pinParent={hidden:true}
  const ui={
    form:{onsubmit:null},
    email:{value:'owner@example.invalid',readOnly:false},
    pin:{value:'',required:false,parentElement:pinParent,focus(){}},
    statusLine:{textContent:''},
    submit:{disabled:false,textContent:'Email me a code',hidden:false,type:'submit'},
    again:{hidden:true,onclick:null},
    openMail:{hidden:true},
    openMailLink:{href:'mailto:',target:'',rel:'',textContent:''},
    smsButton:{hidden:true,disabled:false,onclick:null},
    emailFallback:{hidden:true,disabled:false,onclick:null}
  }
  const calls=[]
  bindLogin({
    ...ui,
    fetchImpl:async(path,opts={})=>{
      calls.push({path,method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):null})
      if(path==='/pin/ready')return {ok:true,status:200,json:async()=>({sms:true})}
      return {ok:true,status:202,json:async()=>({})}
    },
    openWindow(){return {}},
    reload(){},
    replace(){},
    BroadcastChannelImpl:null
  })
  await new Promise(resolve=>setTimeout(resolve,20))
  assert.equal(ui.smsButton.hidden,false)
  await ui.smsButton.onclick()
  const smsCall=calls.find(item=>item.path==='/pin')
  assert.deepEqual(smsCall.body,{email:'owner@example.invalid',channel:'sms'})
  assert.equal('phone' in smsCall.body,false)
  assert.match(ui.statusLine.textContent,/email or phone saved for this account/)
  assert.equal(ui.statusLine.textContent.includes(phoneA),false)
  assert.equal(ui.emailFallback.hidden,false)
})

test('Rustybee client uses bearer auth, treats 202 as queued, and never returns PIN bodies',async t=>{
  const seen=[]
  const gatewayBodies=[]
  const server=createHttpServer((req,res)=>{
    const auth=req.headers.authorization||''
    seen.push({url:req.url,auth,method:req.method})
    if(req.url==='/api/v1/health'){
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify({ok:true,version:'test'}))
    }
    if(auth!=='Bearer '+apiKey){
      res.writeHead(401,{'Content-Type':'application/json'})
      return res.end(JSON.stringify({error:{code:'unauthorized'}}))
    }
    if(req.url==='/api/v1/devices'){
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify([{id:'device-1',enabled:true,connected:true,default:true}]))
    }
    if(req.method==='POST'&&req.url==='/api/v1/messages'){
      let body=''
      req.on('data',chunk=>body+=chunk)
      req.on('end',()=>{
        const parsed=JSON.parse(body)
        assert.deepEqual(parsed.to,[phoneA])
        gatewayBodies.push(parsed.body)
        res.writeHead(202,{'Content-Type':'application/json'})
        res.end(JSON.stringify({messages:[{id:'msg_1',state:'queued',peer:phoneA,body:parsed.body}]}))
      })
      return
    }
    if(req.url==='/api/v1/messages/msg_1'){
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify({id:'msg_1',state:'sent',peer:phoneA,body:'Your Haven Creek Farm Kitchen PIN is 246810.'}))
    }
    res.writeHead(404)
    res.end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const baseUrl='http://127.0.0.1:'+server.address().port
  const client=createRustybee({baseUrl,apiKey})
  assert.equal((await client.health()).ok,true)
  assert.equal((await client.devices())[0].connected,true)
  assert.equal((await client.devices())[0].enabled,true)
  const sent=await client.sendMessage({to:phoneA,body:pinSmsText('246810')})
  assert.equal(sent.state,'queued')
  assert.equal(sent.id,'msg_1')
  assert.equal('body' in sent,false)
  assert.equal('peer' in sent,false)
  const latest=await client.getMessage('msg_1')
  assert.equal(latest.state,'sent')
  assert.equal('body' in latest,false)
  const sms=createRustybeePinSms({baseUrl,apiKey,origin:host})
  assert.equal(await sms.ready(),true)
  const delivered=await sms.send(phoneA,'246810')
  assert.equal(delivered.state,'queued')
  assert.equal(gatewayBodies.at(-1),pinSmsText('246810','kitchen.example.invalid'))
  assert.equal(seen.some(item=>item.auth.includes(apiKey)===false&&item.url!=='/api/v1/health'),false)
  assert.equal(seen.filter(item=>item.url!=='/api/v1/health').every(item=>item.auth==='Bearer '+apiKey),true)
})

test('Rustybee timeout is ambiguous and is not retried by the client',async t=>{
  let posts=0
  const server=createHttpServer((req,res)=>{
    if(req.method==='POST')posts++
    setTimeout(()=>{res.writeHead(202);res.end('{}')},400)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const client=createRustybee({
    baseUrl:'http://127.0.0.1:'+server.address().port,
    apiKey,timeoutMs:100
  })
  await assert.rejects(()=>client.sendMessage({to:phoneA,body:'ping'}),err=>err.ambiguous===true)
  assert.equal(posts,1)
})

test('household isolation keeps SMS PINs inside the requesting account',async t=>{
  const {call,sms}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  assert.equal((await call('/verify',{email:'neighbor@example.invalid',code:row.code})).status,401)
  assert.equal((await call('/verify',{email:'owner@example.invalid',code:row.code})).status,200)
})

test('SMS stays off by default and email still signs in',async t=>{
  const sms=createMockSms()
  const {call,inbox}=await fixture(t,{sms,smsEnabled:false})
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,false)
  assert.equal((await call('/pin',{email:'owner@example.invalid',channel:'sms'})).status,202)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,0)
  await call('/pin',{email:'owner@example.invalid',channel:'email'})
  const code=await waitFor(()=>inbox.get('owner@example.invalid'))
  assert.equal((await call('/verify',{email:'owner@example.invalid',code})).status,200)
})

test('offline, disabled, 409, 429, and 401 do not queue SMS and keep email fallback',async t=>{
  for(const mode of ['offline','disabled','409','429','401','http500']){
    const sms=createMockSms()
    if(mode==='disabled')sms.setDevice({enabled:false,connected:true})
    else sms.setMode(mode)
    const {call,inbox}=await fixture(t,{sms})
    const smsAttempt=await call('/pin',{email:'owner@example.invalid',channel:'sms',phone:'+15555550999'})
    const unknown=await call('/pin',{email:'unknown@example.invalid',channel:'sms'})
    assert.equal(smsAttempt.status,202,mode)
    assert.equal(smsAttempt.data,unknown.data,mode)
    await new Promise(resolve=>setTimeout(resolve,40))
    assert.equal(sms.messages.length,0,mode)
    await call('/pin',{email:'owner@example.invalid',channel:'email'})
    const code=await waitFor(()=>inbox.get('owner@example.invalid'))
    assert.equal((await call('/verify',{email:'owner@example.invalid',code})).status,200,mode)
  }
})

test('allowlist and missing phone refuse SMS without leaking the destination',async t=>{
  const sms=createMockSms()
  const denied=await fixture(t,{sms,kitchen:{smsAllowlist:['+15555550102']}})
  const blocked=await denied.call('/pin',{email:'owner@example.invalid',channel:'sms',phone:phoneB})
  assert.equal(blocked.status,202)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,0)
  assert.equal(blocked.data.includes(phoneA),false)
  await denied.call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  assert.equal(row.phone,phoneB)
})

test('per-phone and global SMS caps stop extra texts and leave email available',async t=>{
  const sms=createMockSms()
  const {call,inbox,tick}=await fixture(t,{sms,kitchen:{smsCaps:{phoneHour:1,phoneDay:1,globalHour:1,globalDay:2}}})
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await waitFor(()=>lastSms(sms))
  tick(61000)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,1)
  await call('/pin',{email:'owner@example.invalid',channel:'email'})
  const code=await waitFor(()=>inbox.get('owner@example.invalid'))
  assert.equal((await call('/verify',{email:'owner@example.invalid',code})).status,200)
})

test('in-flight SMS sends are not duplicated',async t=>{
  const sms=createMockSms()
  const release=sms.holdNext()
  const {call}=await fixture(t,{sms})
  const first=call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,20))
  const second=await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  assert.equal(second.status,202)
  release()
  assert.equal((await first).status,202)
  await waitFor(()=>sms.messages.length===1)
  assert.equal(sms.messages.length,1)
})

test('logs, errors, and client responses redact keys, phones, PINs, and provider bodies',async t=>{
  const sms=createMockSms()
  sms.setMode('http500')
  const leaked=[]
  const orig=console.error
  console.error=(...args)=>leaked.push(args.map(String).join(' '))
  try{
    const {call}=await fixture(t,{sms})
    const ready=await call('/pin/ready',null,'','GET')
    const pin=await call('/pin',{email:'owner@example.invalid',channel:'sms',phone:'+15555550999'})
    await new Promise(resolve=>setTimeout(resolve,40))
    const blob=ready.data+pin.data+leaked.join('\n')
    assert.equal(blob.includes(apiKey),false)
    assert.equal(blob.includes(phoneA),false)
    assert.equal(blob.includes('+15555550999'),false)
    assert.equal(/PIN is \d{6}/.test(blob),false)
    assert.equal(blob.includes('rb_test_example_key'),false)
    assert.match(leaked.join('\n'),/Kitchen PIN delivery failed/)
  }finally{console.error=orig}
})

test('Rustybee refuses redirects, oversized bodies, disabled devices, and non-202 sends',async t=>{
  const seen=[]
  const server=createHttpServer((req,res)=>{
    seen.push({url:req.url,redirect:req.headers.location||null})
    if(req.url==='/api/v1/devices'){
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify([{id:'device-1',enabled:false,connected:true}]))
    }
    if(req.url==='/redirect'){
      res.writeHead(302,{Location:'http://127.0.0.1:9/api/v1/devices'})
      return res.end()
    }
    if(req.url==='/api/v1/health'){
      res.writeHead(302,{Location:'http://example.invalid/steal'})
      return res.end()
    }
    if(req.method==='POST'&&req.url==='/api/v1/messages'){
      res.writeHead(409,{'Content-Type':'application/json'})
      return res.end(JSON.stringify({error:{code:'device_disabled'},body:'PIN is 246810','peer':phoneA}))
    }
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end('{"ok":true,"pad":"'+'x'.repeat(70000)+'"}')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const baseUrl='http://127.0.0.1:'+server.address().port
  const client=createRustybee({baseUrl,apiKey})
  await assert.rejects(()=>client.health(),err=>err.unavailable===true)
  assert.equal(await client.deviceReady(),false)
  const sms=createRustybeePinSms({baseUrl,apiKey})
  await assert.rejects(()=>sms.send(phoneA,'246810'),err=>err.unavailable===true)
  assert.equal(seen.some(item=>item.url==='/api/v1/messages'),false)
  await assert.rejects(()=>client.getMessage('msg_1'),err=>err.unavailable===true)
  assert.equal(normalizeRustybeeState('sent',200),'sent')
  assert.equal(normalizeRustybeeState('delivered',202),'queued')
})

test('KITCHEN_SMS_ENABLED overrides JSON sms.enabled when the env var is set',()=>{
  assert.equal(smsEnabledFlag(true,{}),true)
  assert.equal(smsEnabledFlag(false,{}),false)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:'0'}),false)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:'false'}),false)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:'no'}),false)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:'off'}),false)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:' FALSE '}),false)
  assert.equal(smsEnabledFlag(false,{KITCHEN_SMS_ENABLED:'true'}),true)
  assert.equal(smsEnabledFlag(false,{KITCHEN_SMS_ENABLED:'1'}),true)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:''}),true)
  assert.equal(smsEnabledFlag(true,{KITCHEN_SMS_ENABLED:'maybe'}),false)
})

test('explicit smsEnabled false keeps SMS off even when JSON sms.enabled is true',async t=>{
  const sms=createMockSms()
  const {call}=await fixture(t,{sms,smsEnabled:false,kitchen:{sms:{enabled:true}}})
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,false)
  assert.equal((await call('/pin',{email:'owner@example.invalid',channel:'sms'})).status,202)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,0)
})

test('KITCHEN_SMS_ALLOWED_NUMBERS parses E.164 lists and replaces JSON allowlist',()=>{
  assert.equal(parseSmsAllowedNumbers(undefined),undefined)
  assert.equal(parseSmsAllowedNumbers(''),undefined)
  assert.equal(parseSmsAllowedNumbers('   '),undefined)
  assert.deepEqual(parseSmsAllowedNumbers('+15555550101, +15555550102'),['+15555550101','+15555550102'])
  assert.deepEqual(parseSmsAllowedNumbers('+15555550101 +15555550102'),['+15555550101','+15555550102'])
  assert.equal(parseSmsAllowedNumbers('555-0101'),null)
  assert.deepEqual(resolveSmsAllowlist(['+15555550101'],{}),['+15555550101'])
  assert.deepEqual(resolveSmsAllowlist(['+15555550101'],{KITCHEN_SMS_ALLOWED_NUMBERS:'+15555550102'}),['+15555550102'])
  assert.equal(resolveSmsAllowlist(['+15555550101'],{KITCHEN_SMS_ALLOWED_NUMBERS:'not-a-phone'}),null)
  assert.equal(resolveSmsAllowlist(undefined,{}),undefined)
})

test('env allowlist from KITCHEN_SMS_ALLOWED_NUMBERS restricts stored numbers',async t=>{
  const sms=createMockSms()
  const allowlist=resolveSmsAllowlist(['+15555550101'],{KITCHEN_SMS_ALLOWED_NUMBERS:phoneB})
  const denied=await fixture(t,{sms,kitchen:{smsAllowlist:allowlist}})
  await denied.call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,0)
  await denied.call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>lastSms(sms))
  assert.equal(row.phone,phoneB)
})

test('cooldown is checked before SMS caps so duplicate requests cannot exhaust the global budget',async t=>{
  const sms=createMockSms()
  const {call,tick}=await fixture(t,{sms,kitchen:{smsCaps:{phoneHour:5,phoneDay:10,globalHour:2,globalDay:10}}})
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await waitFor(()=>lastSms(sms))
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(sms.messages.length,1)
  tick(61000)
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>sms.messages.length===2&&lastSms(sms))
  assert.equal(row.phone,phoneB)
})

test('GET /pin/ready caches the gateway probe and rate-limits unauthenticated callers',async t=>{
  const sms=createMockSms()
  let probes=0
  const ready=sms.ready.bind(sms)
  sms.ready=async()=>{probes++;return ready()}
  const {call,tick}=await fixture(t,{sms})
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,true)
  assert.equal(probes,1)
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,true)
  assert.equal(probes,1)
  tick(pinReadyCacheMs)
  sms.setMode('offline')
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,false)
  assert.equal(probes,2)
  sms.setMode('ok')
  tick(pinReadyRate.window)
  for(let i=0;i<pinReadyRate.perIp;i++){
    const next=await call('/pin/ready',null,'','GET')
    assert.equal(next.status,200)
  }
  const limited=await call('/pin/ready',null,'','GET')
  assert.equal(limited.status,429)
  tick(pinReadyRate.window)
  assert.equal((await call('/pin/ready',null,'','GET')).status,200)
})

test('pinDeliveries records are pruned by age and capped',async t=>{
  const map=new Map()
  map.set('old',{created:1,updated:1})
  map.set('fresh',{created:pinDeliveryTtl,updated:pinDeliveryTtl})
  prunePinDeliveries(map,pinDeliveryTtl+1)
  assert.equal(map.has('old'),false)
  assert.equal(map.has('fresh'),true)
  const capped=new Map()
  for(let i=0;i<pinDeliveryMax+5;i++)capped.set('id'+i,{created:i+1,updated:i+1})
  prunePinDeliveries(capped,pinDeliveryMax+10,pinDeliveryTtl*10,pinDeliveryMax)
  assert.equal(capped.size,pinDeliveryMax)
  assert.equal(capped.has('id0'),false)
  assert.equal(capped.has('id'+(pinDeliveryMax+4)),true)

  const {app,call,tick}=await fixture(t)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await waitFor(()=>app.pinDeliveryCount>=1)
  tick(pinDeliveryTtl+1)
  await call('/family/login.js',null,'','GET')
  assert.equal(app.pinDeliveryCount,0)
})

test('signed-in browsers cannot load /family/pin-delivery.js',async t=>{
  const {call,inbox}=await fixture(t)
  assert.equal((await call('/family/pin-delivery.js',null,'','GET')).status,401)
  await call('/pin',{email:'owner@example.invalid',channel:'email'})
  const code=await waitFor(()=>inbox.get('owner@example.invalid'))
  const verified=await call('/verify',{email:'owner@example.invalid',code})
  const cookie=verified.cookie.split(';')[0]
  const hidden=await call('/family/pin-delivery.js',null,cookie,'GET')
  assert.equal(hidden.status,404)
  assert.equal(hidden.data.includes('createPinDelivery'),false)
  assert.equal((await call('/family/client.js',null,cookie,'GET')).status,200)
  assert.match(dockerfile,/family\/pin-delivery\.js/)
  assert.equal(/family\\\/pin-delivery\)\\\.js/.test(serverJs),false)
})

async function freePort(){
  const server=createNetServer()
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=server.address().port
  await new Promise(resolve=>server.close(resolve))
  return port
}

async function spawnStart(t,config,extraEnv={}){
  const dir=mkdtempSync(join(tmpdir(),'kitchen-sms-start-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const data=join(dir,'data')
  mkdirSync(data,{recursive:true,mode:0o700})
  const port=await freePort()
  const mail=join(dir,'mail.log')
  const configPath=join(dir,'kitchen.json')
  writeFileSync(configPath,JSON.stringify({
    origin:host,database:join(data,'kitchen.sqlite'),port,
    from:'Farm Kitchen <kitchen@example.invalid>',replyTo:'owner@example.invalid',
    smtp:{transport:'log',file:mail},
    users:[
      {id:'owner',name:'Owner',email:'owner@example.invalid',admin:true,phone:phoneA,pinChannel:'sms'},
      {id:'cook',name:'Cook',email:'cook@example.invalid',phone:phoneB,pinChannel:'sms'}
    ],
    groups:[{id:'home',name:'House',members:['owner','cook']}],
    ...config
  }),{mode:0o600})
  const env={...process.env,KITCHEN_CONFIG:configPath,KITCHEN_BIND:'127.0.0.1',KITCHEN_IMAGE_REV:'sms-followup',NODE_ENV:'test',...extraEnv}
  for(const key of ['KITCHEN_SMS_ENABLED','KITCHEN_SMS_BASE_URL','KITCHEN_SMS_API_KEY','KITCHEN_SMS_DEVICE_ID','KITCHEN_SMS_ALLOWED_NUMBERS']){
    if(!(key in extraEnv))delete env[key]
  }
  const child=spawn(process.execPath,['family/start.js'],{cwd:root,env,stdio:['ignore','pipe','pipe']})
  let logs=''
  child.stdout.on('data',buf=>{logs+=buf})
  child.stderr.on('data',buf=>{logs+=buf})
  t.after(()=>{if(child.exitCode==null)child.kill('SIGTERM')})
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('start.js did not listen\n'+logs)),15000)
    const check=()=>{
      if(logs.includes('kitchen-listening')){clearTimeout(timer);resolve()}
      else if(child.exitCode!=null){clearTimeout(timer);reject(Error('start.js exited\n'+logs))}
    }
    child.stdout.on('data',check)
    child.stderr.on('data',check)
    child.on('exit',check)
    check()
  })
  const {request}=await import('node:http')
  function call(path,body,method=body?'POST':'GET'){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port,path,method,
        headers:{Host:new URL(host).host,Origin:host,'Content-Type':'application/json'}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,json(){return data?JSON.parse(data):{}}}))
      })
      req.on('error',reject)
      req.end(body?JSON.stringify(body):undefined)
    })
  }
  return {call,logs:()=>logs,mail}
}

test('start.js honors KITCHEN_SMS_ENABLED=0 over JSON sms.enabled true',async t=>{
  const started=await spawnStart(t,{
    sms:{enabled:true,provider:'rustybee',baseUrl:'https://sms.example.invalid',apiKey}
  },{KITCHEN_SMS_ENABLED:'0'})
  assert.match(started.logs(),/kitchen-sms off/)
  assert.equal((await started.call('/pin/ready',null,'GET')).json().sms,false)
  assert.equal((await started.call('/pin',{email:'owner@example.invalid',channel:'sms'})).status,202)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal((await started.call('/pin',{email:'owner@example.invalid',channel:'email'})).status,202)
  const mailText=await waitFor(()=>{
    try{return readFileSync(started.mail,'utf8')}catch{return ''}
  })
  const code=mailText.match(/verification code is (\d{6})/)?.[1]
  assert.equal((await started.call('/verify',{email:'owner@example.invalid',code})).status,200)
})

test('start.js uses KITCHEN_SMS_ALLOWED_NUMBERS in place of JSON sms.allowlist',async t=>{
  const gateway=createHttpServer((req,res)=>{
    if(req.url==='/api/v1/devices'){
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify([{id:'device-1',enabled:true,connected:true,default:true}]))
    }
    if(req.method==='POST'&&req.url==='/api/v1/messages'){
      let body=''
      req.on('data',chunk=>body+=chunk)
      req.on('end',()=>{
        const parsed=JSON.parse(body)
        gateway.sent.push(parsed.to[0])
        res.writeHead(202,{'Content-Type':'application/json'})
        res.end(JSON.stringify({messages:[{id:'msg_1',state:'queued'}]}))
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  gateway.sent=[]
  gateway.listen(0,'127.0.0.1')
  await once(gateway,'listening')
  t.after(()=>gateway.close())
  const started=await spawnStart(t,{
    sms:{enabled:true,provider:'rustybee',baseUrl:'http://127.0.0.1:'+gateway.address().port,apiKey,allowlist:[phoneA]}
  },{KITCHEN_SMS_ALLOWED_NUMBERS:phoneB})
  assert.match(started.logs(),/kitchen-sms configured/)
  await started.call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await new Promise(resolve=>setTimeout(resolve,80))
  assert.deepEqual(gateway.sent,[])
  await started.call('/pin',{email:'cook@example.invalid',channel:'sms'})
  await waitFor(()=>gateway.sent.length===1)
  assert.deepEqual(gateway.sent,[phoneB])
})
