import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {kitchen} from './server.js'
import {createMockSms} from './pin-delivery.js'
import {normalizePhone,parsePhoneInput,normalizePinChannel,smsOptIn,maskPhone} from './phone.js'
import {readFileSync} from 'node:fs'

const host='https://kitchen.example.invalid'
const phoneA='+15555550101'
const phoneB='+15555550102'
const clientJs=readFileSync(new URL('./client.js',import.meta.url),'utf8')
const loginHtml=readFileSync(new URL('./login.html',import.meta.url),'utf8')
const dockerfile=readFileSync(new URL('./Dockerfile',import.meta.url),'utf8')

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
    {id:'owner',name:'Owner',email:'owner@example.invalid',admin:true,phone:phoneA},
    {id:'cook',name:'Cook',email:'cook@example.invalid'},
    {id:'nophone',name:'NoPhone',email:'nophone@example.invalid'}
  ]
  const groups=extra.groups||[{id:'home',name:'House',members:users.map(user=>user.id)}]
  const app=kitchen({
    origin:host,users,groups,database:extra.database||':memory:',now:()=>time,
    send:(email,code)=>inbox.set(email,code),
    pinSms:sms,smsEnabled:extra.smsEnabled!==false,...extra.kitchen
  })
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{if(app.listening)app.close()})
  const {request}=await import('node:http')
  function call(path,body,cookie='',method=body?'POST':'GET',origin=host){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(host).host,Cookie:cookie,Origin:origin,'Content-Type':'application/json'}},res=>{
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
  async function login(email){
    await call('/pin',{email,channel:'email'})
    const code=await waitFor(()=>inbox.get(email))
    const verified=await call('/verify',{email,code})
    assert.equal(verified.status,200)
    const cookie=verified.cookie.split(';')[0]
    const boot=JSON.parse((await call('/',null,cookie,'GET')).data.match(/application\/json">(.+?)<\/script>/)[1])
    return {cookie,guard:boot.guard,post:(path,body={})=>call(path,{guard:boot.guard,...body},cookie)}
  }
  return {app,call,inbox,sms,login,tick:ms=>time+=ms}
}

test('parsePhoneInput accepts common US and international formatting and stores E.164',()=>{
  assert.equal(parsePhoneInput('+15555550101'),phoneA)
  assert.equal(parsePhoneInput('(555) 555-0101'),phoneA)
  assert.equal(parsePhoneInput('555-555-0101'),phoneA)
  assert.equal(parsePhoneInput('555.555.0101'),phoneA)
  assert.equal(parsePhoneInput('1 555 555 0101'),phoneA)
  assert.equal(parsePhoneInput('+1 (555) 555-0101'),phoneA)
  assert.equal(parsePhoneInput('+44 20 7946 0958'),'+442079460958')
  assert.equal(parsePhoneInput(''),null)
  assert.equal(parsePhoneInput('555-0101'),null)
  assert.equal(parsePhoneInput('not-a-phone'),null)
  assert.equal(parsePhoneInput('+0123'),null)
  assert.equal(normalizePhone(phoneA),phoneA)
  assert.equal(normalizePhone('(555) 555-0101'),null)
  assert.equal(normalizePinChannel(undefined),'email')
  assert.equal(normalizePinChannel('SMS'),'sms')
  assert.equal(normalizePinChannel('both'),'both')
  assert.equal(normalizePinChannel('pager'),null)
  assert.equal(smsOptIn('email'),false)
  assert.equal(smsOptIn('sms'),true)
  assert.equal(smsOptIn('both'),true)
  assert.equal(maskPhone(phoneA),'••• ••• 0101')
})

test('account settings save, update, and clear a phone number and default to email',async t=>{
  const {login,call}=await fixture(t)
  const cook=await login('cook@example.invalid')
  const initial=await call('/account',null,cook.cookie,'GET')
  assert.equal(initial.status,200)
  assert.deepEqual(initial.json(),{phone:'',pinChannel:'email',sms:false})
  const saved=await cook.post('/account',{phone:'(555) 555-0102',pinChannel:'email'})
  assert.equal(saved.status,200)
  assert.deepEqual(saved.json(),{phone:phoneB,pinChannel:'email',sms:false})
  const updated=await cook.post('/account',{phone:'+1 555 555 0104',pinChannel:'email'})
  assert.equal(updated.json().phone,'+15555550104')
  const cleared=await cook.post('/account',{phone:'',pinChannel:'email'})
  assert.deepEqual(cleared.json(),{phone:'',pinChannel:'email',sms:false})
  assert.equal((await cook.post('/account',{phone:phoneA,pinChannel:'email'})).status,400)
})

test('SMS or Both requires a valid phone and members can opt out without lockout',async t=>{
  const {login,call,inbox,sms,tick}=await fixture(t)
  const cook=await login('cook@example.invalid')
  assert.equal((await cook.post('/account',{pinChannel:'sms'})).status,400)
  assert.equal((await cook.post('/account',{phone:'555',pinChannel:'both'})).status,400)
  const opted=await cook.post('/account',{phone:'555-555-0102',pinChannel:'both'})
  assert.equal(opted.status,200)
  assert.deepEqual(opted.json(),{phone:phoneB,pinChannel:'both',sms:true})
  await cook.post('/logout')
  tick(61000)
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>sms.messages.at(-1))
  assert.equal(row.phone,phoneB)
  tick(61000)
  const again=await login('cook@example.invalid')
  const out=await again.post('/account',{pinChannel:'email'})
  assert.equal(out.json().pinChannel,'email')
  await again.post('/logout')
  tick(61000)
  const before=sms.messages.length
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  await waitFor(()=>inbox.get('cook@example.invalid'))
  assert.equal(sms.messages.length,before)
  assert.equal((await call('/verify',{email:'cook@example.invalid',code:inbox.get('cook@example.invalid')})).status,200)
})

test('existing members with a stored phone stay on email until they opt in',async t=>{
  const {call,sms,inbox,login,tick}=await fixture(t)
  const session=await login('owner@example.invalid')
  const owner=await call('/account',null,session.cookie,'GET')
  assert.deepEqual(owner.json(),{phone:phoneA,pinChannel:'email',sms:false})
  await session.post('/logout')
  inbox.delete('owner@example.invalid')
  tick(61000)
  await call('/pin',{email:'owner@example.invalid',channel:'sms'})
  await waitFor(()=>inbox.get('owner@example.invalid'))
  assert.equal(sms.messages.length,0)
})

test('PIN request ignores client SMS channel unless the member opted in, and responses stay generic',async t=>{
  const {call,sms,inbox,login,tick}=await fixture(t)
  const unknown=await call('/pin',{email:'unknown@example.invalid',channel:'sms',phone:'+15555550999'})
  const known=await call('/pin',{email:'owner@example.invalid',channel:'sms',phone:'+15555550999'})
  assert.equal(unknown.status,202)
  assert.equal(known.status,202)
  assert.equal(unknown.data,known.data)
  await waitFor(()=>inbox.get('owner@example.invalid'))
  assert.equal(sms.messages.length,0)
  assert.equal(unknown.data.includes(phoneA),false)
  assert.equal(known.data.includes('owner@example.invalid'),false)
  const cook=await login('cook@example.invalid')
  await cook.post('/account',{phone:phoneB,pinChannel:'sms'})
  await cook.post('/logout')
  tick(61000)
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const row=await waitFor(()=>sms.messages.at(-1))
  assert.equal(row.phone,phoneB)
})

test('account updates require a session, CSRF origin, and guard, and unauthenticated callers cannot read phones',async t=>{
  const {call,login}=await fixture(t)
  assert.equal((await call('/account',null,'','GET')).status,401)
  assert.equal((await call('/account',{phone:phoneA,pinChannel:'sms'})).status,401)
  const cook=await login('cook@example.invalid')
  assert.equal((await call('/account',{guard:cook.guard,phone:phoneB,pinChannel:'email'},cook.cookie,'POST','https://evil.example.invalid')).status,403)
  assert.equal((await call('/account',{phone:phoneB,pinChannel:'email'},cook.cookie)).status,401)
  const page=await call('/',null,cook.cookie,'GET')
  assert.equal(page.data.includes(phoneA),false)
  const client=await call('/family/client.js',null,cook.cookie,'GET')
  assert.equal(client.status,200)
  assert.match(client.data,/Sign-in settings/)
})

test('email fallback still signs in when SMS is opted in but the gateway is unavailable',async t=>{
  const sms=createMockSms()
  sms.setMode('offline')
  const {call,inbox,login,tick}=await fixture(t,{sms})
  const cook=await login('cook@example.invalid')
  await cook.post('/account',{phone:phoneB,pinChannel:'sms'})
  await cook.post('/logout')
  tick(61000)
  assert.equal((await call('/pin/ready',null,'','GET')).json().sms,false)
  await call('/pin',{email:'cook@example.invalid',channel:'sms'})
  const code=await waitFor(()=>inbox.get('cook@example.invalid'))
  assert.equal(sms.messages.length,0)
  assert.equal((await call('/verify',{email:'cook@example.invalid',code})).status,200)
})

test('additive pin_channel migration preserves existing member rows and stays idempotent',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-pin-account-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const database=join(dir,'kitchen.sqlite')
  const db=new DatabaseSync(database)
  db.exec(`CREATE TABLE members(
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    home TEXT NOT NULL, label TEXT NOT NULL, owner INTEGER NOT NULL, active INTEGER DEFAULT 1, phone TEXT)`)
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,active,phone) VALUES(?,?,?,?,?,?,?,?)')
    .run('owner','owner@example.invalid','Owner','group-home','House',1,1,phoneA)
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,active,phone) VALUES(?,?,?,?,?,?,?,?)')
    .run('cook','cook@example.invalid','Cook','group-home','House',0,1,null)
  db.close()
  const first=await fixture(t,{database,users:[
    {id:'owner',name:'Owner',email:'owner@example.invalid',admin:true,phone:phoneA},
    {id:'cook',name:'Cook',email:'cook@example.invalid'}
  ]})
  const check=new DatabaseSync(database,{readOnly:true})
  const rows=check.prepare('SELECT id,email,name,phone,pin_channel,active FROM members ORDER BY id').all()
  check.close()
  assert.equal(rows.length,2)
  assert.equal(rows.find(row=>row.id==='owner').phone,phoneA)
  assert.equal(rows.find(row=>row.id==='owner').name,'Owner')
  assert.equal(rows.find(row=>row.id==='cook').email,'cook@example.invalid')
  assert.equal(rows.every(row=>row.pin_channel==='email'),true)
  assert.equal(rows.every(row=>row.active===1),true)
  first.app.close()
  await once(first.app,'close')
  const second=await fixture(t,{database,users:[
    {id:'owner',name:'Owner',email:'owner@example.invalid',admin:true,phone:phoneA},
    {id:'cook',name:'Cook',email:'cook@example.invalid'}
  ]})
  const again=new DatabaseSync(database,{readOnly:true})
  const next=again.prepare('SELECT id,pin_channel,phone FROM members ORDER BY id').all()
  again.close()
  assert.deepEqual(next.map(row=>row.pin_channel),['email','email'])
  assert.equal(next.find(row=>row.id==='owner').phone,phoneA)
  const cook=await second.login('cook@example.invalid')
  assert.equal((await cook.post('/account',{phone:phoneB,pinChannel:'sms'})).status,200)
})

test('settings and sign-in markup keep consent, labels, and runtime files',()=>{
  assert.match(clientJs,/Sign-in settings/)
  assert.match(clientJs,/Send my sign-in PIN by/)
  assert.match(clientJs,/Message and data rates may apply/)
  assert.match(clientJs,/fieldset/)
  assert.match(clientJs,/min-height:44px/)
  assert.match(loginHtml,/min-height:44px/)
  assert.match(loginHtml,/overflow-x:hidden/)
  assert.equal(/html\{font-size:16px\}/.test(loginHtml),false)
  assert.match(loginHtml,/border:1px solid #857d6d/)
  assert.match(clientJs,/dialog\.scrollTop/)
  assert.match(clientJs,/message\.tabIndex=-1/)
  assert.match(clientJs,/aria-invalid/)
  assert.match(clientJs,/sms-consent/)
  assert.match(clientJs,/account-settings fieldset\{border:1px solid #857d6d/)
  assert.match(dockerfile,/family\/phone\.js/)
  assert.equal(clientJs.includes('innerHTML'),false)
})
