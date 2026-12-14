import {test} from 'node:test'
import assert from 'node:assert/strict'
import {kitchen} from './server.js'
import {once} from 'node:events'

async function fixture(t,database=':memory:'){
  let time=0
  const inbox=new Map()
  const users=['one','two','three','four','five','six','seven','eight','nine'].map(id=>({id,name:id,email:id+'@example.invalid',admin:id==='one'}))
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,groups:[{id:'home',name:'House',members:['one','two','four','five']},
    {id:'solo',name:'Solo',members:['three']},
    {id:'pair',name:'Pair',members:['six','seven']},
    {id:'parents',name:'Parents',members:['eight','nine']}],
    legacyContributor:'two',database,now:()=>time,send:(email,code)=>inbox.set(email,code)})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{if(app.listening)app.close()})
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
