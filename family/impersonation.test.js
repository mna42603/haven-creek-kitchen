import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {kitchen} from './server.js'

async function fixture(t, extra={}){
  const root=mkdtempSync(join(tmpdir(),'impersonate-'))
  const database=join(root,'kitchen.sqlite')
  let time=1_700_000_000_000
  const inbox=new Map()
  const users=[
    {id:'alice',name:'Alice Admin',email:'alice@example.com',admin:true},
    {id:'bob',name:'Bob Baker',email:'bob@example.com'},
    {id:'cara',name:'Cara Cook',email:'cara@example.com'},
    {id:'drew',name:'Drew Diner',email:'drew@example.com'}
  ]
  const host='https://kitchen.example.invalid'
  const app=kitchen({origin:host,users,database,now:()=>time,send:(email,code)=>inbox.set(email,code),
    groups:[{id:'home',name:'Creek House',members:['alice','bob']},{id:'solo',name:'Solo Cabin',members:['cara']},
      {id:'pair',name:'Pair Porch',members:['drew']}],
    ...extra})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    if(app.listening)await new Promise(done=>app.close(done))
    rmSync(root,{recursive:true,force:true})
  })
  const {request}=await import('node:http')
  function call(path,body,cookie='',origin=host,method=body?'POST':'GET',headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(host).host,Cookie:cookie,Origin:origin,'Content-Type':'application/json',...headers}},res=>{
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
    const email=id+'@example.com'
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
  function db(){
    return new DatabaseSync(database,{readOnly:true})
  }
  return {app,call,login,inbox,users,database,db,tick:ms=>time+=ms,host,now:()=>time}
}

function auditRows(db){
  return db.prepare('SELECT * FROM admin_audit_log ORDER BY id').all()
}

test('admin can list, view as another household, and exit back to their own view',async t=>{
  const f=await fixture(t)
  const admin=await f.login('alice')
  const bob=await f.login('bob')
  const cara=await f.login('cara')
  const plan={plan:[],weeks:{},pantry:'cara-oats',bought:{}}
  assert.equal((await cara.post('/plan',{space:'group-solo',rev:0,data:plan})).status,200)
  const listed=JSON.parse((await admin.get('/admin/users')).data)
  assert.equal(listed.users.some(u=>u.id==='alice'),false)
  assert.deepEqual(listed.users.find(u=>u.id==='cara'),{id:'cara',name:'Cara Cook',household:{id:'group-solo',name:'Solo Cabin'}})
  assert.equal((await admin.boot()).canImpersonate,true)
  assert.equal((await admin.boot()).impersonating,null)
  assert.equal((await admin.me()).impersonating,null)
  assert.equal((await admin.post('/admin/impersonate',{user:'cara',household:'group-solo'})).status,200)
  const live=f.db()
  const stored=live.prepare('SELECT user_id,impersonating_user_id,impersonating_household_id FROM sessions').get()
  live.close()
  assert.equal(stored.user_id,'alice')
  assert.equal(stored.impersonating_user_id,'cara')
  assert.equal(stored.impersonating_household_id,'group-solo')
  const viewing=await admin.boot()
  assert.equal(viewing.id,'cara')
  assert.equal(viewing.space,'group-solo')
  assert.equal(viewing.household,'Solo Cabin')
  assert.equal(viewing.admin,false)
  assert.equal(viewing.canImpersonate,false)
  assert.deepEqual(viewing.initial,plan)
  assert.equal(viewing.impersonating.user.name,'Cara Cook')
  assert.equal(viewing.impersonating.household.name,'Solo Cabin')
  assert.equal(viewing.impersonating.realAdmin.id,'alice')
  const me=await admin.me()
  assert.equal(me.id,'cara')
  assert.equal(me.impersonating.user.id,'cara')
  assert.equal((await admin.post('/plan',{space:'group-home',rev:1,data:plan})).status,403)
  assert.equal((await admin.post('/plan',{space:'group-solo',rev:1,data:{...plan,pantry:'admin-help'}})).status,200)
  assert.equal((await cara.boot()).initial.pantry,'admin-help')
  assert.equal((await bob.post('/admin/impersonate',{user:'cara'})).status,403)
  assert.equal((await admin.post('/admin/impersonate/stop')).status,200)
  const back=await admin.boot()
  assert.equal(back.id,'alice')
  assert.equal(back.space,'group-home')
  assert.equal(back.impersonating,null)
  assert.equal((await admin.me()).impersonating,null)
  const html=(await admin.get('/')).data
  assert.match(html,/family\/client\.js/)
})

test('non-admin and forged client fields cannot start or keep impersonation',async t=>{
  const f=await fixture(t)
  const bob=await f.login('bob')
  assert.equal((await bob.get('/admin/users')).status,403)
  assert.equal((await bob.post('/admin/impersonate',{user:'cara',household:'group-solo'})).status,403)
  assert.equal((await bob.post('/admin/impersonate/stop')).status,403)
  assert.equal((await bob.get('/?impersonate=cara&user=cara')).status,200)
  const forged=await bob.boot('/?impersonating_user_id=cara')
  assert.equal(forged.id,'bob')
  assert.equal(forged.space,'group-home')
  assert.equal(forged.impersonating,null)
  const header=await f.call('/me',null,bob.cookie,f.host,'GET',{'X-Impersonate-User':'cara','X-Impersonate-Household':'group-solo'})
  assert.equal(JSON.parse(header.data).id,'bob')
  assert.equal(JSON.parse(header.data).impersonating,null)
  assert.equal((await bob.post('/plan',{space:'group-solo',rev:0,data:{plan:[],weeks:{},pantry:'nope'},impersonating_user_id:'cara'})).status,403)
  assert.equal((await bob.me()).id,'bob')
  const page=(await bob.get('/')).data
  assert.equal(page.includes('View as'),false)
  assert.equal((await bob.boot()).canImpersonate,false)
})

test('unauthenticated impersonation routes return 401',async t=>{
  const {call}=await fixture(t)
  assert.equal((await call('/admin/users',null)).status,401)
  assert.equal((await call('/me',null)).status,401)
  assert.equal((await call('/admin/impersonate',{user:'cara'})).status,401)
  assert.equal((await call('/admin/impersonate/stop',{})).status,401)
})

test('invalid targets, household mismatch, nesting and CSRF checks are rejected',async t=>{
  const f=await fixture(t)
  const admin=await f.login('alice')
  assert.equal((await admin.post('/admin/impersonate',{})).status,400)
  assert.equal((await admin.post('/admin/impersonate',{user:'nobody'})).status,404)
  assert.equal((await admin.post('/admin/impersonate',{user:'alice'})).status,400)
  assert.equal((await admin.post('/admin/impersonate',{user:'cara',household:'group-home'})).status,400)
  assert.equal((await f.call('/admin/impersonate',{guard:admin.guard,user:'cara'},admin.cookie,'https://other.invalid')).status,403)
  assert.equal((await f.call('/admin/impersonate/stop',{guard:admin.guard},admin.cookie,'https://other.invalid')).status,403)
  assert.equal((await admin.post('/members/remove',{id:'bob'})).status,200)
  assert.equal((await admin.post('/admin/impersonate',{user:'bob'})).status,404)
  assert.equal((await admin.post('/admin/impersonate',{user:'cara',household:'group-solo'})).status,200)
  assert.equal((await admin.post('/admin/impersonate',{user:'drew',household:'group-pair'})).status,409)
  assert.equal((await admin.get('/admin/users')).status,200)
})

test('audit log records start and stop with actor, target and time, never raw tokens',async t=>{
  const f=await fixture(t)
  const admin=await f.login('alice')
  const started=f.now()
  assert.equal((await admin.post('/admin/impersonate',{user:'cara',household:'group-solo'})).status,200)
  f.tick(25)
  assert.equal((await admin.post('/admin/impersonate/stop')).status,200)
  const db=f.db()
  const rows=auditRows(db)
  const sessionCols=db.prepare('PRAGMA table_info(sessions)').all().map(c=>c.name)
  db.close()
  assert.ok(sessionCols.includes('impersonating_user_id'))
  assert.ok(sessionCols.includes('impersonating_household_id'))
  assert.equal(rows.length,2)
  assert.equal(rows[0].action,'impersonation.start')
  assert.equal(rows[0].actor_user_id,'alice')
  assert.equal(rows[0].target_user_id,'cara')
  assert.equal(rows[0].target_household_id,'group-solo')
  assert.equal(rows[0].at,started)
  assert.equal(rows[1].action,'impersonation.stop')
  assert.equal(rows[1].actor_user_id,'alice')
  assert.equal(rows[1].target_user_id,'cara')
  assert.equal(rows[1].at,started+25)
  assert.match(rows[0].session_ref,/^[0-9a-f]{16}$/)
  const dumped=JSON.stringify(rows)
  assert.equal(dumped.includes(admin.rawCookie),false)
  assert.equal(dumped.includes(admin.guard),false)
  const pin=f.inbox.get('alice@example.com')
  assert.equal(dumped.includes(pin),false)
})

test('logout clears impersonation and writes a stop audit row',async t=>{
  const f=await fixture(t)
  const admin=await f.login('alice')
  assert.equal((await admin.post('/admin/impersonate',{user:'drew',household:'group-pair'})).status,200)
  assert.equal((await admin.post('/logout')).status,200)
  assert.equal((await admin.get('/me')).status,401)
  const db=f.db()
  const rows=auditRows(db)
  db.close()
  assert.deepEqual(rows.map(r=>r.action),['impersonation.start','impersonation.stop'])
  assert.equal(rows[1].target_user_id,'drew')
})

test('revoking admin status on the real user clears impersonation and refuses admin routes',async t=>{
  const f=await fixture(t)
  const admin=await f.login('alice')
  assert.equal((await admin.post('/admin/impersonate',{user:'cara',household:'group-solo'})).status,200)
  assert.equal((await admin.me()).id,'cara')
  f.users.find(u=>u.id==='alice').admin=false
  const me=await admin.me()
  assert.equal(me.id,'alice')
  assert.equal(me.impersonating,null)
  assert.equal(me.canImpersonate,false)
  assert.equal((await admin.get('/admin/users')).status,403)
  assert.equal((await admin.post('/admin/impersonate',{user:'cara'})).status,403)
  assert.equal((await admin.post('/admin/impersonate/stop')).status,403)
  const db=f.db()
  const rows=auditRows(db)
  db.close()
  assert.equal(rows.at(-1).action,'impersonation.stop')
  assert.equal(rows.at(-1).actor_user_id,'alice')
})

test('whoami exposes banner metadata only while impersonating',async t=>{
  const f=await fixture(t)
  const admin=await f.login('alice')
  const cara=await f.login('cara')
  assert.equal((await cara.me()).impersonating,null)
  assert.equal((await admin.me()).impersonating,null)
  assert.equal((await admin.post('/admin/impersonate',{user:'bob',household:'group-home'})).status,200)
  const payload=await admin.me()
  assert.deepEqual(payload.impersonating,{
    user:{id:'bob',name:'Bob Baker'},
    household:{id:'group-home',name:'Creek House'},
    realAdmin:{id:'alice',name:'Alice Admin'}
  })
  const boot=await admin.boot()
  assert.equal(boot.impersonating.user.name,'Bob Baker')
  assert.equal((await cara.me()).impersonating,null)
  assert.equal((await cara.get('/admin/users')).status,403)
})
