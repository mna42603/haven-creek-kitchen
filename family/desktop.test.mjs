import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'

test('desktop pilot uses isolated local data and console delivery, never production settings',{timeout:25000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kitchen-smoke-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const origin='http://127.0.0.1:43810'
  async function session(save,reader=false){
    const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'--pilot',...(reader?['--reader','--native-pdf']:[])],{
      env:{...process.env,HOME:dir,LOCALAPPDATA:dir,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid',KITCHEN_PILOT_ORIGIN:''}
    })
    const exit=once(child,'exit')
    let output=''
    child.stdout.on('data',s=>output+=s)
    async function wait(re){
      for(let i=0;i<200&&child.exitCode===null;i++){
        const match=output.match(re)
        if(match)return match
        await new Promise(ok=>setTimeout(ok,35))
      }
      throw Error('Pilot did not respond. Check whether the desktop test port is occupied.')
    }
    try{
      await wait(/Ctrl\+C/)
      const email='owner@example.invalid'
      let cookie=''
      const post=(path,body)=>fetch(origin+path,{method:'POST',headers:{origin,cookie,'Content-Type':'application/json'},body:JSON.stringify(body)})
      // A Serve proxy left on the pilot port: empty Host arrives as loopback, with forwarded headers (#86 review).
      const proxied=await fetch(origin+'/pin',{method:'POST',headers:{origin,'Content-Type':'application/json','X-Forwarded-For':'100.64.0.2','X-Forwarded-Host':''},body:JSON.stringify({email})})
      assert.equal(proxied.status,403)
      assert.equal((await post('/pin',{email})).status,202)
      const code=(await wait(/PIN (\d{6})/))[1]
      assert.equal(output.match(/PIN \d{6}/g).length,1)
      const res=await post('/verify',{email,code})
      assert.equal(res.status,200)
      assert.match(res.headers.get('set-cookie'),/^kitchen=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200$/)
      cookie=res.headers.get('set-cookie').split(';')[0]
      const html=await (await fetch(origin+'/',{headers:{cookie}})).text()
      const boot=JSON.parse(html.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1])
      assert.ok(boot.captures&&boot.reviews&&boot.publications)
      assert.equal(boot.recognition,reader)
      if(reader){
        const api=async(path,method='GET',data)=>{
          const pdf=Buffer.isBuffer(data)
          const r=await fetch(origin+'/api/captures'+path,{method,headers:{cookie,origin,
            'X-Kitchen-Guard':boot.guard,'Content-Type':pdf?'application/pdf':'application/json'},
            body:pdf?data:JSON.stringify(data)})
          assert.equal(r.status,200)
          return r.json()
        }
        const c=await api('','POST',{}),path='/'+c.id
        const {readFile}=await import('node:fs/promises')
        const file=await readFile(new URL('../worker/fixtures/clean_print.pdf',import.meta.url))
        const front=await api(path+'/sources/front','PUT',file)
        const saved=await api(path,'PATCH',{version:c.version,text:'Manual copy',pages:[{id:'front',sourceId:front.id}]})
        await api(path+'/submit','POST',{version:saved.version})
        child.stdin.write('\n')
        await wait(/Worker replied/)
        const result=await api(path)
        assert.equal(result.job.state,'done')
        assert.ok(result.job.result.evidence.length>0)
        assert.equal(result.text,'Manual copy')
        assert.doesNotMatch(output,/[a-f0-9]{64}/)
      }
      if(save){
        const data={plan:[],weeks:{},pantry:'test oats'}
        assert.equal((await post('/plan',{space:boot.space,guard:boot.guard,rev:0,data})).status,200)
      }else assert.equal(boot.initial.pantry,'test oats')
    }finally{
      if(child.exitCode===null)child.kill()
      await exit
    }
  }
  await session(true)
  await session(false)
  if(process.env.KITCHEN_TEST_PYTHON==='1')await session(false,true)
})


// Phone origin (tailnet proxy) end to end through desktop.mjs. A Node test double stands in
// for python so CI-free Linux runs check argv, logs and one-at-a-time leasing.
const phone='https://pilot.example.invalid:8449'
const fakeWorker=process.platform==='linux'?false:'needs a POSIX shell and /proc for the python test double'
// In CI a skipped phone-mode run must not pass silently (same rule as the worker symlink helper, #62 N4).
if(fakeWorker&&process.env.CI)test('phone-mode desktop tests run in CI',()=>assert.fail('phone-mode desktop tests cannot run here: '+fakeWorker))
async function pilot(t,args,{env={},python=true}={}){
  const {writeFile,mkdir,chmod,readFile}=await import('node:fs/promises')
  const dir=await mkdtemp(join(tmpdir(),'kitchen-phone-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const log=join(dir,'runs')
  await mkdir(join(dir,'bin'))
  await mkdir(log)
  if(python){
    const script='#!/bin/sh\nexec "'+process.execPath+'" "'+fileURLToPath(new URL('./fixtures/fake-worker.mjs',import.meta.url))+'" "$@"\n'
    await writeFile(join(dir,'bin','python3'),script)
    await chmod(join(dir,'bin','python3'),0o700)
  }
  const base={...process.env}
  delete base.KITCHEN_PILOT_ORIGIN
  const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),...args],{
    env:{...base,HOME:dir,LOCALAPPDATA:dir,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid',
      PATH:join(dir,'bin')+':'+process.env.PATH,FAKE_WORKER_LOG:log,...env}
  })
  const exit=once(child,'exit')
  let output=''
  child.stdout.on('data',s=>output+=s)
  child.stderr.on('data',s=>output+=s)
  t.after(async()=>{if(child.exitCode===null){child.kill();await exit}})
  async function wait(re,tries=400){
    for(let i=0;i<tries&&child.exitCode===null;i++){
      const match=output.match(re)
      if(match)return match
      await new Promise(ok=>setTimeout(ok,35))
    }
    throw Error('Pilot did not respond: '+output.replace(/PIN \d+/g,'PIN ******'))
  }
  const runs=async()=>{
    try{return (await readFile(join(log,'runs.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))}
    catch{return []}
  }
  return {child,dir,exit,wait,runs,output:()=>output,write:s=>child.stdin.write(s)}
}
async function http(path,{method='GET',host,from,cookie='',body,type='application/json',extra={}}){
  const {request}=await import('node:http')
  return new Promise((resolve,reject)=>{
    const req=request({agent:false,hostname:'127.0.0.1',port:43810,path,method,
      headers:{Host:host,Origin:from,Cookie:cookie,'Content-Type':type,...extra}},res=>{
      const parts=[]
      res.on('data',c=>parts.push(c))
      res.on('end',()=>resolve({status:res.statusCode,data:Buffer.concat(parts).toString(),cookie:res.headers['set-cookie']?.[0]}))
    })
    req.on('error',reject)
    req.end(body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body))
  })
}
// Sign in as a phone behind the proxy would: Host and Origin are the phone origin.
async function phoneSession(p,origin=phone){
  const host=new URL(origin).host
  const email='owner@example.invalid'
  const call=(path,opts={})=>http(path,{host,from:origin,...opts})
  await p.wait(/Ctrl\+C/)
  assert.equal((await call('/pin',{method:'POST',body:{email}})).status,202)
  const code=(await p.wait(/PIN (\d{6})/))[1]
  const res=await call('/verify',{method:'POST',body:{email,code}})
  assert.equal(res.status,200)
  assert.match(res.cookie,/^__Host-kitchen=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure$/)
  const cookie=res.cookie.split(';')[0]
  const page=await call('/',{cookie})
  assert.equal(page.status,200)
  const boot=JSON.parse(page.data.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1])
  const api=async(path,method='GET',data,type='application/json')=>{
    const r=await call('/api/captures'+path,{method,cookie,type,body:data,extra:{'X-Kitchen-Guard':boot.guard}})
    assert.equal(r.status,200,r.data)
    return JSON.parse(r.data)
  }
  // Rebinding and wrong-origin requests stay refused in this mode.
  for(const bad of ['attacker.example.invalid:8449','127.0.0.1:43810','localhost:43810'])
    assert.equal((await http('/',{host:bad,from:origin,cookie})).status,403,bad)
  assert.equal((await http('/check',{method:'POST',host,from:'http://127.0.0.1:43810',cookie,body:{guard:boot.guard}})).status,403)
  assert.equal((await http('/check',{method:'POST',host,from:'https://attacker.example.invalid:8449',cookie,body:{guard:boot.guard}})).status,403)
  assert.equal((await call('/check',{method:'POST',cookie,body:{guard:boot.guard}})).status,200)
  async function queue(){
    const {readFile}=await import('node:fs/promises')
    const image=await readFile(new URL('../worker/fixtures/clean_print.jpg',import.meta.url))
    const c=await api('','POST',{}),path='/'+c.id
    const front=await api(path+'/sources/front','PUT',image,'image/jpeg')
    const saved=await api(path,'PATCH',{version:c.version,text:'Manual copy',pages:[{id:'p1',sourceId:front.id}]})
    await api(path+'/submit','POST',{version:saved.version})
    return path
  }
  return {api,queue,boot}
}
function tokenChecks(runs,output){
  assert.ok(runs.length>0)
  for(const r of runs){
    assert.deepEqual(r.argv,['-E','-s','-m','hck_worker','once'])
    assert.equal(r.url,'http://127.0.0.1:43810')
    assert.equal(r.tokenLength,64)
    assert.equal(r.tokenInArgv,false)
    assert.equal(r.tokenInParentArgv,false)
    assert.equal(r.overlap,false)
  }
  assert.doesNotMatch(output,/[a-f0-9]{64}/)
}

test('phone origin with the manual reader: exact Host and Origin, loopback worker, token kept out of argv and logs',{timeout:30000,skip:fakeWorker},async t=>{
  const p=await pilot(t,['--pilot','--reader','--origin',phone])
  await p.wait(/Ctrl\+C/)
  assert.match(p.output(),/^https:\/\/pilot\.example\.invalid:8449$/m)
  assert.match(p.output(),/Phone mode/)
  const s=await phoneSession(p)
  const path=await s.queue()
  p.write('\n')
  await p.wait(/Worker replied/)
  const result=await s.api(path)
  assert.equal(result.job.state,'done')
  assert.equal(result.job.result.evidence.length,7)
  assert.equal(result.text,'Manual copy')
  const runs=await p.runs()
  assert.deepEqual(runs.map(r=>r.outcome),['result:200'])
  tokenChecks(runs,p.output())
})

test('phone origin with the auto reader: polls, one job at a time, token kept out of argv and logs',{timeout:40000,skip:fakeWorker},async t=>{
  const p=await pilot(t,['--pilot','--reader','--auto-read','--read-interval=1'],{env:{KITCHEN_PILOT_ORIGIN:phone}})
  await p.wait(/every 1 seconds/)
  const s=await phoneSession(p)
  const paths=[await s.queue(),await s.queue(),await s.queue()]
  for(let i=0;i<300;i++){
    const states=await Promise.all(paths.map(async path=>(await s.api(path)).job.state))
    if(states.every(x=>x==='done'))break
    await new Promise(ok=>setTimeout(ok,50))
  }
  for(const path of paths)assert.equal((await s.api(path)).job.state,'done')
  // Idle polling keeps going quietly.
  const before=(await p.runs()).length
  await new Promise(ok=>setTimeout(ok,2500))
  const runs=await p.runs()
  assert.ok(runs.length>before)
  assert.equal(runs.filter(r=>r.outcome==='result:200').length,3)
  assert.ok(runs.every(r=>['idle','result:200'].includes(r.outcome)))
  tokenChecks(runs,p.output())
  assert.doesNotMatch(p.output(),/No queued request|Checking for one request|did not finish/)
  // Clean shutdown on Ctrl+C or SIGTERM.
  p.child.kill('SIGTERM')
  const [code,signal]=await p.exit
  assert.equal(code,0)
  assert.equal(signal,null)
})

test('phone origin from the local profile file, and the auto reader backs off when the worker fails',{timeout:30000,skip:fakeWorker},async t=>{
  const {mkdir,writeFile}=await import('node:fs/promises')
  const p0=await mkdtemp(join(tmpdir(),'kitchen-phone-file-'))
  t.after(()=>rm(p0,{recursive:true,force:true}))
  // The broken worker double exits non-zero without contacting the server.
  const p=await pilot(t,['--pilot','--reader','--auto-read','--read-interval=1','--origin-file'],{python:false,env:{HOME:p0,PATH:'/nonexistent'}})
  await p.exit
  assert.match(p.output(),/Put the phone origin in public-origin\.txt/)
  const folder=join(p0,'.local','share','FarmKitchen','DesktopPilot-v3')
  await mkdir(folder,{recursive:true})
  await writeFile(join(folder,'public-origin.txt'),'\uFEFF'+phone+'\r\n')
  const q=await pilot(t,['--pilot','--reader','--auto-read','--read-interval=1','--origin-file'],{python:false,env:{HOME:p0,PATH:'/nonexistent'}})
  await q.wait(/Ctrl\+C/)
  assert.match(q.output(),/^https:\/\/pilot\.example\.invalid:8449$/m)
  await phoneSession(q)
  // No python on PATH: each attempt fails and the next waits longer (1 s, 2 s, 4 s ...).
  await q.wait(/Retrying later[\s\S]*Retrying later/,200)
  await new Promise(ok=>setTimeout(ok,2500))
  const failures=q.output().match(/Retrying later/g).length
  assert.ok(failures>=2&&failures<=3,String(failures))
  assert.doesNotMatch(q.output(),/[a-f0-9]{64}/)
})

test('the phone address carries over once from DesktopPilot-v2 into DesktopPilot-v3, leaving v2 unchanged',{timeout:30000,skip:fakeWorker},async t=>{
  const {mkdir,writeFile,readFile,stat,symlink,rm:remove}=await import('node:fs/promises')
  const home=await mkdtemp(join(tmpdir(),'kitchen-carry-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const share=join(home,'.local','share','FarmKitchen')
  const v2=join(share,'DesktopPilot-v2'),v3=join(share,'DesktopPilot-v3')
  await mkdir(v2,{recursive:true})
  const old=join(v2,'public-origin.txt'),next=join(v3,'public-origin.txt')
  const text='\uFEFF'+phone+'\r\n'
  await writeFile(old,text)
  const before=await stat(old)
  const start=async(args,expectExit=false)=>{
    const p=await pilot(t,['--pilot',...args],{python:false,env:{HOME:home}})
    if(expectExit)await p.exit
    else{await p.wait(/Ctrl\+C/);p.child.kill();await p.exit}
    return p.output()
  }
  // Without --origin-file nothing is copied.
  assert.doesNotMatch(await start([]),/Copied/)
  assert.equal((await stat(next).catch(()=>null)),null)
  // First phone start copies the file once, privately, and uses it.
  let out=await start(['--origin-file'])
  assert.match(out,/Copied public-origin\.txt from DesktopPilot-v2/)
  assert.match(out,/^https:\/\/pilot\.example\.invalid:8449$/m)
  assert.equal(await readFile(next,'utf8'),text)
  assert.equal((await stat(next)).mode&0o777,0o600)
  const after=await stat(old)
  assert.equal(await readFile(old,'utf8'),text)
  assert.equal(after.mtimeMs,before.mtimeMs)
  // Later starts use the v3 file, which wins over v2.
  await writeFile(next,'https://other.example.invalid:8449\n')
  out=await start(['--origin-file'])
  assert.doesNotMatch(out,/Copied/)
  assert.match(out,/^https:\/\/other\.example\.invalid:8449$/m)
  // A linked legacy file is refused, and nothing is created.
  await remove(next)
  await remove(old)
  await symlink(join(home,'elsewhere.txt'),old)
  await writeFile(join(home,'elsewhere.txt'),phone)
  out=await start(['--origin-file'],true)
  assert.match(out,/not a small plain file/)
  assert.equal((await stat(next).catch(()=>null)),null)
})

test('desktop pilot refuses unsafe or ambiguous phone settings without echoing them',async()=>{
  const {spawnSync}=await import('node:child_process')
  const dir=await mkdtemp(join(tmpdir(),'kitchen-args-'))
  try{
    const run=(args,env={})=>{
      const base={...process.env}
      delete base.KITCHEN_PILOT_ORIGIN
      return spawnSync(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),...args],
        {env:{...base,HOME:dir,LOCALAPPDATA:dir,...env},encoding:'utf8',timeout:10000})
    }
    for(const [args,env,message] of [
      [['--pilot','--origin','http://secret-host.example.invalid:8449'],{},/must use https/],
      [['--pilot','--origin=https://secret-host.example.invalid:8449/scan.html'],{},/no path/],
      [['--pilot','--origin','https://*.example.invalid'],{},/DNS name/],
      [['--pilot','--origin'],{},/needs a URL/],
      [['--pilot','--origin',phone,'--origin',phone],{},/once/],
      [['--pilot','--origin',phone],{KITCHEN_PILOT_ORIGIN:phone},/Choose one origin/],
      [['--pilot','--auto-read'],{},/needs --reader/],
      [['--pilot','--reader','--read-interval=5'],{},/--read-interval needs --auto-read/],
      [['--pilot','--reader','--auto-read','--read-interval=0'],{},/whole seconds/],
      [['--pilot','--reader','--auto-read','--read-interval=301'],{},/whole seconds/],
      [['--reader','--origin',phone],{},/--pilot only/],
      [['--pilot','--bind=0.0.0.0'],{},/--pilot only/]
    ]){
      const r=run(args,env)
      assert.notEqual(r.status,0,args.join(' '))
      assert.match(r.stderr,message,args.join(' '))
      assert.doesNotMatch(r.stderr,/secret-host/)
    }
  }finally{await rm(dir,{recursive:true,force:true})}
})


// The desktop pilot asks the worker for the text reader and the private vision reader (#92).
// A stand-in worker records the engine list it was started with, so dropping the vision engine fails here.
test('desktop pilot starts the reader with the text and private vision engines, except with --native-pdf',{timeout:30000},async t=>{
  const {writeFile,readFile,chmod}=await import('node:fs/promises')
  const dir=await mkdtemp(join(tmpdir(),'kitchen-engines-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const record=join(dir,'engines.txt')
  const fake=join(dir,'fake-python.mjs')
  await writeFile(fake,`import {appendFileSync} from 'node:fs'\nappendFileSync(${JSON.stringify(record)}, process.env.HCK_ENGINES+'\\n')\nif(process.env.HCK_ENGINES.includes('ollama'))console.error('Private reader skipped: synthetic stand-in message.')\nconsole.log('idle')\n`)
  const launcher=join(dir,process.platform==='win32'?'python.cmd':'python3')
  if(process.platform==='win32'){
    await writeFile(launcher,`@echo off\r\n"${process.execPath}" "${fake}" %*\r\n`)
    // The pilot looks for the worker Python under LOCALAPPDATA on Windows.
    const {mkdir}=await import('node:fs/promises')
    await mkdir(join(dir,'HavenCreekWorker','venv','Scripts'),{recursive:true})
    await writeFile(join(dir,'HavenCreekWorker','venv','Scripts','python.cmd'),`@echo off\r\n"${process.execPath}" "${fake}" %*\r\n`)
  }else{
    await writeFile(launcher,`#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`)
    await chmod(launcher,0o755)
  }
  const origin='http://127.0.0.1:43810'
  async function pressEnter(extra){
    const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'--pilot','--reader',...extra],{
      env:{...process.env,HOME:dir,LOCALAPPDATA:dir,PATH:dir+(process.platform==='win32'?';':':')+process.env.PATH,KITCHEN_PILOT_ORIGIN:''}
    })
    let output='',errors=''
    child.stdout.on('data',s=>output+=s)
    child.stderr.on('data',s=>errors+=s)
    const exit=once(child,'exit')
    try{
      for(let i=0;i<200&&!/Reader enabled/.test(output);i++)await new Promise(ok=>setTimeout(ok,35))
      assert.match(output,/Reader enabled/,'pilot started')
      child.stdin.write('\n')
      for(let i=0;i<200&&!/No queued request/.test(output);i++)await new Promise(ok=>setTimeout(ok,35))
      assert.match(output,/No queued request/,'stand-in worker ran')
    }finally{child.kill();await exit}
    return {output,errors}
  }
  const normal=await pressEnter([])
  assert.match(normal.errors,/Private reader skipped/,'worker messages on stderr reach the console')
  await pressEnter(['--native-pdf'])
  const lines=(await readFile(record,'utf8')).replace(/\r/g,'').replace(/\n$/,'').split('\n')
  assert.deepEqual(lines,['paddle,ollama',''])
})

// Live pilot launcher (#96): same serial step in CI.
import './live.test.mjs'
// Carry-over race and error paths (#111), with an injected file system: same serial step in CI.
import './carry-over.test.mjs'
// Owner-only pilot data folders on Windows (#102), with a stand-in helper: same serial step in CI.
import './pilot-folder.test.mjs'
// Opt-in local-auth.json. Same serial step in CI (the desktop spawn shares port 43810).
import './local-auth.test.mjs'

// #91: carry-over hardening. These do not need the python test double, so they run on Windows too.
const carryPlatform=process.platform==='win32'||process.platform==='linux'?false:'profile layout not covered on this platform'
async function carryHome(t){
  const {mkdir}=await import('node:fs/promises')
  const home=await mkdtemp(join(tmpdir(),'kitchen-carry91-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const share=process.platform==='win32'?join(home,'FarmKitchen'):join(home,'.local','share','FarmKitchen')
  const v2=join(share,'DesktopPilot-v2'),v3=join(share,'DesktopPilot-v3')
  await mkdir(v2,{recursive:true})
  const run=async()=>{
    const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'--pilot','--origin-file'],{
      env:{...process.env,HOME:home,LOCALAPPDATA:home,KITCHEN_PILOT_ORIGIN:'',KITCHEN_CONFIG:'missing.json'}
    })
    const exit=once(child,'exit')
    let output=''
    child.stdout.on('data',s=>output+=s)
    child.stderr.on('data',s=>output+=s)
    const started=Date.now()
    let timer
    const ended=await Promise.race([
      exit.then(([code])=>({code})),
      new Promise(ok=>{timer=setTimeout(()=>ok(null),8000)})
    ])
    clearTimeout(timer)
    if(!ended){
      // Still running: it started serving, or it hung. Stop it either way.
      child.kill()
      const [code]=await exit
      return {output,code,serving:/Ctrl\+C/.test(output),hung:!/Ctrl\+C/.test(output),ms:Date.now()-started}
    }
    return {output,code:ended.code,serving:false,hung:false,ms:Date.now()-started}
  }
  return {home,v2,v3,old:join(v2,'public-origin.txt'),next:join(v3,'public-origin.txt'),run}
}
function assertPlainRefusal(r,home){
  assert.equal(r.serving,false,r.output)
  assert.equal(r.hung,false,r.output)
  assert.notEqual(r.code,0)
  const text=r.output.replace(/\r/g,'').trim()
  assert.equal(text.includes('\n'),false,'refusal was not one line: '+r.output)
  assert.doesNotMatch(text,/^\s*at /m)
  assert.doesNotMatch(text,/file:\/\//)
  assert.doesNotMatch(text,/Node\.js v/)
  assert.ok(!text.includes(home),'profile path printed: '+r.output)
  assert.ok(!/[\\/]/.test(text),'filesystem path printed: '+r.output)
}

test('#91 carry-over refuses an oversized or non-file v2 public-origin.txt',{timeout:30000,skip:carryPlatform},async t=>{
  const {writeFile,mkdir,stat}=await import('node:fs/promises')
  const h=await carryHome(t)
  // Larger than 1024 bytes, even though the text starts with a valid origin.
  await writeFile(h.old,phone+'\n'+' '.repeat(1100))
  let r=await h.run()
  assertPlainRefusal(r,h.home)
  assert.match(r.output,/not a small plain file/)
  assert.equal(await stat(h.next).catch(()=>null),null)
  // Exactly 1025 bytes is over the cap too.
  await writeFile(h.old,phone+' '.repeat(1025-phone.length))
  r=await h.run()
  assertPlainRefusal(r,h.home)
  assert.equal(await stat(h.next).catch(()=>null),null)
  // A directory in place of the file is refused with the same message, quickly.
  const {rm:remove}=await import('node:fs/promises')
  await remove(h.old)
  await mkdir(h.old)
  r=await h.run()
  assertPlainRefusal(r,h.home)
  assert.match(r.output,/not a small plain file/)
  assert.equal(await stat(h.next).catch(()=>null),null)
})

test('#91 carry-over validates the v2 value before writing v3, and never prints the profile path',{timeout:30000,skip:carryPlatform},async t=>{
  const {writeFile,stat,readFile}=await import('node:fs/promises')
  const h=await carryHome(t)
  for(const bad of ['http://pilot.example.invalid:8449\n',phone+'\nhttps://other.example.invalid\n','not a url\n',phone+'/scan.html\n']){
    await writeFile(h.old,bad)
    const r=await h.run()
    assertPlainRefusal(r,h.home)
    assert.equal(await stat(h.next).catch(()=>null),null,'invalid v2 value was copied: '+JSON.stringify(bad))
    assert.doesNotMatch(r.output,/Copied/)
    assert.doesNotMatch(r.output,/pilot\.example\.invalid|other\.example\.invalid/)
  }
  // A valid value with BOM and CRLF still carries over, byte for byte, owner-only.
  const text='\uFEFF'+phone+'\r\n'
  await writeFile(h.old,text)
  const r=await h.run()
  assert.equal(r.serving,true,r.output)
  assert.equal(await readFile(h.next,'utf8'),text)
  if(process.platform!=='win32')assert.equal((await stat(h.next)).mode&0o777,0o600)
})

test('#91 carry-over refuses a linked v2 file by assertion, not by timeout',{timeout:30000,skip:carryPlatform},async t=>{
  const {writeFile,symlink,stat}=await import('node:fs/promises')
  const h=await carryHome(t)
  await writeFile(join(h.home,'elsewhere.txt'),phone+'\n')
  try{await symlink(join(h.home,'elsewhere.txt'),h.old,'file')}
  catch(e){
    if(process.platform==='win32'&&(e.code==='EPERM'||e.code==='ENOSYS')){t.skip('this Windows account cannot create symlinks');return}
    throw e
  }
  const r=await h.run()
  assertPlainRefusal(r,h.home)
  assert.match(r.output,/not a small plain file/)
  assert.equal(await stat(h.next).catch(()=>null),null)
})

test('#91 carry-over never replaces a link already at the v3 path, and creates the file exclusively and owner-only',{timeout:30000,skip:carryPlatform},async t=>{
  const {writeFile,readFile,symlink,stat,rm:remove,mkdir}=await import('node:fs/promises')
  const h=await carryHome(t)
  await writeFile(h.old,phone+'\n')
  await mkdir(h.v3,{recursive:true})
  // A dangling link at the v3 path counts as present: nothing is written through it.
  const target=join(h.home,'missing-target.txt')
  let linked=true
  try{await symlink(target,h.next,'file')}catch(e){if(e.code==='EPERM')linked=false;else throw e}
  if(linked){
    const r=await h.run()
    assert.doesNotMatch(r.output,/Copied/)
    assert.equal(await stat(target).catch(()=>null),null,'wrote through the v3 link')
    assert.equal((await (await import('node:fs/promises')).lstat(h.next)).isSymbolicLink(),true)
    await remove(h.next)
  }
  // Runtime create-once: a later start must keep the first v3 value even if v2 changes.
  const r=await h.run()
  assert.equal(r.serving,true,r.output)
  assert.equal(await readFile(h.next,'utf8'),phone+'\n')
  if(process.platform!=='win32')assert.equal((await stat(h.next)).mode&0o777,0o600)
  await writeFile(h.old,'https://other.example.invalid:8449\n')
  const again=await h.run()
  assert.equal(again.serving,true,again.output)
  assert.doesNotMatch(again.output,/Copied/)
  assert.equal(await readFile(h.next,'utf8'),phone+'\n')
})
