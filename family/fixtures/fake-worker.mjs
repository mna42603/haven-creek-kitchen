// Test double for "python -m hck_worker once" in family/desktop.test.mjs. Synthetic only.
// Records how it was started (never the token itself) and completes one job over loopback
// with the recorded worker result shape.
import {appendFileSync,closeSync,openSync,readFileSync,unlinkSync} from 'node:fs'

const log=process.env.FAKE_WORKER_LOG
const url=process.env.HCK_SERVER_URL
const token=process.env.HCK_WORKER_TOKEN||''
let parentArgv=''
try{parentArgv=readFileSync('/proc/'+process.ppid+'/cmdline','utf8')}catch{}
const record={argv:process.argv.slice(2),url,tokenLength:token.length,
  tokenInArgv:!token||process.argv.some(a=>a.includes(token)),
  tokenInParentArgv:!parentArgv||parentArgv.includes(token),overlap:false}
let lock
try{lock=openSync(log+'/lock','wx')}catch{record.overlap=true}
try{
  const call=(path,body)=>fetch(url+path,{method:'POST',body:JSON.stringify(body),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'}})
  const lease=await call('/internal/jobs/lease',{pipelines:['v1']})
  if(lease.status===204)record.outcome='idle'
  else if(lease.status===200){
    const job=await lease.json()
    // Hold the lease briefly so an overlapping second run would be caught.
    await new Promise(ok=>setTimeout(ok,600))
    const result=JSON.parse(readFileSync(new URL('./worker-result.json',import.meta.url)))
    result.version=job.version
    result.hashes=job.pages.map(p=>p.sha256)
    for(const e of result.evidence)e.pageId=job.pages[0].id
    const done=await call('/internal/jobs/'+job.id+'/result',{lease:job.lease,...result})
    record.outcome='result:'+done.status
  }else record.outcome='lease:'+lease.status
}finally{
  if(lock!==undefined){closeSync(lock);unlinkSync(log+'/lock')}
  appendFileSync(log+'/runs.jsonl',JSON.stringify(record)+'\n')
}
console.log(record.outcome)
if(!['idle','result:200'].includes(record.outcome))process.exitCode=1
