import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {kitchen} from '../server.js'

const origin='https://kitchen.example.invalid'
const workerToken='synthetic-'.repeat(4)

async function fixture(t, extra={}) {
  const root=mkdtempSync(join(tmpdir(),'cloud-'))
  const inbox=new Map()
  const users=['one','two','three'].map(id=>({id,name:id,email:id+'@example.invalid'}))
  const app=kitchen({
    origin,users,workerToken,database:join(root,'family.db'),captureDirectory:join(root,'originals'),
    groups:[{id:'home',name:'House',members:['one','two']},{id:'solo',name:'Solo',members:['three']}],
    send:(email,code)=>inbox.set(email,code),...extra
  })
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async()=>{
    await new Promise(done=>app.close(done))
    rmSync(root,{recursive:true,force:true})
  })
  const {request}=await import('node:http')
  function call(path,body,cookie='',from=origin,method=body?'POST':'GET',headers={}) {
    return new Promise((resolve,reject)=>{
      const req=request({agent:false,hostname:'127.0.0.1',port:app.address().port,path,method,
        headers:{Host:new URL(origin).host,Cookie:cookie,Origin:from,'Content-Type':'application/json',...headers}},res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',chunk=>data+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data,cookie:res.headers['set-cookie']?.[0]}))
      })
      req.on('error',reject)
      req.end(body===undefined||body===null?'':Buffer.isBuffer(body)?body:JSON.stringify(body))
    })
  }
  async function login(id) {
    const email=id+'@example.invalid'
    await call('/pin',{email})
    const response=await call('/verify',{email,code:inbox.get(email)})
    const cookie=response.cookie.split(';')[0]
    const html=(await call('/review.html',null,cookie)).data
    const boot=JSON.parse(html.match(/application\/json">(.+?)<\/script>/)[1])
    const api=(method,path,body,headers={})=>call(path,body,cookie,origin,method,{'X-Kitchen-Guard':boot.guard,...headers})
    return {cookie,boot,api,call:(path,body,from=origin,headers={})=>call(path,body,cookie,from,'POST',{'X-Kitchen-Guard':boot.guard,...headers})}
  }
  const worker=(part,body)=>call('/internal/jobs/'+part,body,'',origin,body?'POST':'GET',{Authorization:'Bearer '+workerToken})
  return {login,worker,call}
}

async function finishedCapture(owner) {
  const created=JSON.parse((await owner.api('POST','/api/captures',{})).data)
  const path='/api/captures/'+created.id
  const source=JSON.parse((await owner.api('PUT',path+'/sources/front',Buffer.from('synthetic oats'),{'Content-Type':'text/plain'})).data)
  assert.equal((await owner.api('PATCH',path,{version:1,pages:[{id:'p1',sourceId:source.id,side:'front'}],text:'manual'})).status,200)
  assert.equal((await owner.api('POST',path+'/submit',{version:2})).status,200)
  return {path,source,id:created.id}
}

test('cloud re-read stays hidden and blocked while the feature flag is off',async t=>{
  const {login,worker}=await fixture(t)
  const owner=await login('one')
  assert.equal(owner.boot.cloudVision,false)
  const {path}=await finishedCapture(owner)
  const job=JSON.parse((await worker('lease',{pipelines:['v1']})).data)
  const result=await worker(job.id+'/result',{
    lease:job.lease,version:2,hashes:[job.pages[0].sha256],pipeline:'v1',
    evidence:[{pageId:'p1',box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'local/1',uncertain:false,reason:null}]
  })
  assert.equal(result.status,200)
  assert.equal((await owner.api('POST',path+'/cloud-reread',{version:2,confirm:true})).status,404)
  const review=readFileSync(new URL('../../review.js',import.meta.url),'utf8')
  assert.equal(review.includes('innerHTML'),false)
  assert.match(review,/family\.cloudVision/)
  assert.match(review,/Re-read with Cloud AI/)
  assert.match(review,/private recipe photo to the configured external vision provider outside this home network/)
})

test('enabled cloud re-read enforces auth, CSRF, household isolation and queues the job',async t=>{
  const {login,worker,call}=await fixture(t,{cloudVisionEnabled:true})
  const owner=await login('one')
  const housemate=await login('two')
  const stranger=await login('three')
  assert.equal(owner.boot.cloudVision,true)
  const {path,id}=await finishedCapture(owner)
  const job=JSON.parse((await worker('lease',{pipelines:['v1']})).data)
  assert.equal(job.readerMode,'local')
  assert.equal((await worker(job.id+'/result',{
    lease:job.lease,version:2,hashes:[job.pages[0].sha256],pipeline:'v1',
    evidence:[{pageId:'p1',box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'local/1',uncertain:false,reason:null}],
    readerEngine:'local',readerModel:'local-model'
  })).status,200)
  assert.equal((await call(path+'/cloud-reread',{version:2,confirm:true})).status,401)
  assert.equal((await owner.api('POST',path+'/cloud-reread',{version:2,confirm:true},{'X-Kitchen-Guard':'wrong'})).status,403)
  assert.equal((await owner.call(path+'/cloud-reread',{version:2,confirm:true},'https://evil.example.invalid')).status,403)
  assert.equal((await housemate.api('POST',path+'/cloud-reread',{version:2,confirm:true})).status,404)
  assert.equal((await stranger.api('POST',path+'/cloud-reread',{version:2,confirm:true})).status,404)
  assert.equal((await owner.api('POST',path+'/cloud-reread',{version:2})).status,400)
  const queued=await owner.api('POST',path+'/cloud-reread',{version:2,confirm:true})
  assert.equal(queued.status,200)
  const body=JSON.parse(queued.data)
  assert.equal(body.state,'queued')
  assert.equal(body.readerMode,'cloud_fallback')
  const again=JSON.parse((await worker('lease',{pipelines:['v1']})).data)
  assert.equal(again.id,job.id)
  assert.equal(again.readerMode,'cloud_fallback')
  assert.equal((await worker(again.id+'/result',{
    lease:again.lease,version:2,hashes:[again.pages[0].sha256],pipeline:'v1',
    evidence:[{pageId:'p1',box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'cloud_fallback/1',uncertain:false,reason:null}],
    readerEngine:'cloud_fallback',readerModel:'synthetic-vision'
  })).status,200)
  const saved=JSON.parse((await owner.api('GET',path)).data)
  assert.equal(saved.job.readerEngine,'cloud_fallback')
  assert.equal(saved.job.readerModel,'synthetic-vision')
  assert.equal(saved.job.result.readerEngine,'cloud_fallback')
  const started=JSON.parse((await owner.api('POST','/api/revisions',{captureId:id,version:2})).data)
  assert.equal(started.readerEngine,'cloud_fallback')
})

test('review UI source shows the privacy notice before send and keeps markup as text',()=>{
  const review=readFileSync(new URL('../../review.js',import.meta.url),'utf8')
  const client=readFileSync(new URL('./client.js',import.meta.url),'utf8')
  assert.equal(review.includes('innerHTML'),false)
  assert.equal(client.includes('innerHTML'),false)
  assert.match(review,/Send photo to Cloud AI/)
  assert.match(review,/Keep local reading/)
  assert.match(review,/cloudReread/)
  assert.match(review,/Read locally/)
  assert.match(review,/Cloud fallback/)
  assert.doesNotMatch(review,/\son(click|load|error)=["']/)
})
