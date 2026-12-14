import {test} from 'node:test'
import assert from 'node:assert/strict'
import {kitchen} from './server.js'
import {once} from 'node:events'

async function fixture(t){
  let time=0
  const inbox=new Map()
  const users=['one','two','three'].map(id=>({id,name:id,email:id+'@example.invalid',admin:id==='one'}))
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,groups:[{id:'home',name:'House',members:['one','two']}],
    legacyContributor:'two',database:':memory:',now:()=>time,send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  // Node fetch controls Host, so use the HTTP client to simulate the TLS proxy.
  const {request}=await import('node:http')
  function call(path,body,cookie='',origin=host){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:app.address().port,path,method:body?'POST':'GET',
        headers:{Host:new URL(host).host,Cookie:cookie,Origin:origin,'Content-Type':'application/json'}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0]}))
      })
      req.on('error',reject)
      req.end(JSON.stringify(body))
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
    return {boot,post,cookie,guard,get:path=>call(path,null,cookie)}
  }
  return {call,login,inbox,tick:ms=>time+=ms}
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

test('private plans, assigned groups, stale edits, origin, tab switch and logout',async t=>{
  const {call,login}=await fixture(t)
  const [a,b,c]=await Promise.all(['one','two','three'].map(login))
  const data={plan:[],weeks:{},bought:{eggs:'6 eggs'},pantry:'flour'}
  const personal={space:'me-one',rev:0,data}
  assert.equal((await a.post('/plan',personal)).status,200)
  assert.deepEqual((await a.boot()).initial,data)
  assert.deepEqual((await b.boot('/?space=me-one')).initial,{})
  assert.equal((await b.post('/plan',personal)).status,403)
  const shared={...personal,space:'group-home'}
  assert.equal((await a.post('/plan',shared)).status,200)
  assert.equal((await b.post('/plan',shared)).status,409)
  assert.deepEqual((await b.boot('/?space=group-home')).initial,data)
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
