// Live pilot launcher tests (#96). Imported by desktop.test.mjs so the CI "Desktop tests" step runs them.
// Temp git repos only; the GitHub API is mocked; synthetic data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {advance,closeReview,createRunner,desktopArgs,fetchBranch,isRepoOrigin,openReview,parseArgs,
  pilotPort,portFree,prTarget,Refusal,repoSlug,resolvePR,reviewPath,runLive,visionJoined} from './live-core.mjs'

const sleep=ms=>new Promise(ok=>setTimeout(ok,ms))
const posix=process.platform==='linux'?false:'needs POSIX process groups and /proc'
if(posix&&process.env.CI)test('live launcher process tests run in CI',()=>assert.fail('cannot run here: '+posix))

function G(cwd,...args){
  const r=spawnSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false',...args],
    {cwd,encoding:'utf8',env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})
  if(r.status!==0)throw Error('git '+args.join(' ')+': '+r.stderr)
  return r.stdout.trim()
}
// origin.git (bare), seed (where "GitHub" changes are made), live (the launcher clone).
function repos(t,files={'README.md':'one\n'}){
  const root=mkdtempSync(join(tmpdir(),'kitchen-live-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const origin=join(root,'origin.git'),seed=join(root,'seed'),clone=join(root,'live')
  G(root,'init','-q','--bare',origin)
  G(root,'init','-q',seed)
  G(seed,'checkout','-q','-b','pilot')
  const commit=(message,changes)=>{
    for(const [name,body] of Object.entries(changes)){
      mkdirSync(join(seed,name,'..'),{recursive:true})
      writeFileSync(join(seed,name),body)
    }
    G(seed,'add','-A')
    G(seed,'commit','-q','-m',message)
    G(seed,'push','-q','origin','HEAD:refs/heads/pilot')
    return G(seed,'rev-parse','HEAD')
  }
  G(seed,'remote','add','origin',origin)
  const first=commit('Start',files)
  G(root,'clone','-q','--branch','pilot',origin,clone)
  return {root,origin,seed,clone,commit,first}
}
async function refused(p,reason){
  await assert.rejects(p,e=>{assert.ok(e instanceof Refusal,e.message);assert.equal(e.reason,reason);return true})
}
const alive=pid=>{try{process.kill(pid,0);return true}catch{return false}}
async function gone(pids,ms=8000){
  const end=Date.now()+ms
  while(pids.some(alive)&&Date.now()<end)await sleep(50)
  return pids.filter(alive)
}

test('live launcher options: -PR, -Branch and interval are strict',()=>{
  assert.deepEqual(parseArgs([]),{interval:60})
  assert.deepEqual(parseArgs(['-PR','97']),{interval:60,pr:97})
  assert.deepEqual(parseArgs(['--pr=97','--interval=30']),{interval:30,pr:97})
  assert.deepEqual(parseArgs(['-Branch','intake/97-x']),{interval:60,branch:'intake/97-x'})
  for(const bad of [['-PR','0'],['-PR','7;calc'],['-PR'],['-PR','1','-PR','2'],['-PR','1','-Branch','x'],
    ['-Branch','../x'],['-Branch','-x'],['-Branch','a b'],['-Branch','x.lock'],['--interval=1'],['--interval=2.5'],['--other']])
    assert.throws(()=>parseArgs(bad),undefined,bad.join(' '))
  assert.ok(isRepoOrigin('https://github.com/mna42603/haven-creek-kitchen.git'))
  assert.ok(isRepoOrigin('https://github.com/mna42603/haven-creek-kitchen'))
  for(const url of ['https://github.com/someone/haven-creek-kitchen.git','git@github.com:mna42603/haven-creek-kitchen.git',
    'https://github.com.example.invalid/mna42603/haven-creek-kitchen','http://github.com/mna42603/haven-creek-kitchen'])
    assert.equal(isRepoOrigin(url),false,url)
  assert.deepEqual(desktopArgs,['--pilot','--reader','--auto-read','--origin-file'])
  assert.equal(pilotPort,43810)
})

test('watch: fast-forwards only, prints the log, and refuses dirty, wrong-branch and rewritten history',async t=>{
  const r=repos(t)
  assert.deepEqual(advance(r.clone,fetchBranch(r.clone,'pilot'),{attached:'pilot'}),{result:'current',from:r.first,to:r.first})
  const second=r.commit('Second change',{'README.md':'two\n'})
  const third=r.commit('Third change',{'family/live.mjs':'// launcher\n'})
  const up=advance(r.clone,fetchBranch(r.clone,'pilot'),{attached:'pilot'})
  assert.equal(up.result,'updated')
  assert.equal(up.from,r.first)
  assert.equal(up.to,third)
  assert.match(up.log,/^[0-9a-f]{7,} Third change\n[0-9a-f]{7,} Second change$/)
  assert.equal(up.launcherChanged,true,'a launcher change is reported so Mike restarts the window')
  assert.equal(G(r.clone,'rev-parse','HEAD'),third)
  assert.equal(G(r.clone,'symbolic-ref','--short','HEAD'),'pilot','stays on the branch')
  assert.notEqual(second,third)

  // Dirty tracked file: refused, nothing moves, the edit is kept.
  const fourth=r.commit('Fourth',{'README.md':'four\n'})
  writeFileSync(join(r.clone,'README.md'),'local edit\n')
  await refused(async()=>advance(r.clone,fetchBranch(r.clone,'pilot'),{attached:'pilot'}),'dirty')
  assert.equal(G(r.clone,'rev-parse','HEAD'),third)
  assert.equal(readFileSync(join(r.clone,'README.md'),'utf8'),'local edit\n')
  G(r.clone,'checkout','--','README.md')
  // Untracked files (a local note) do not block an update.
  writeFileSync(join(r.clone,'notes.txt'),'mine\n')
  const ok=advance(r.clone,fetchBranch(r.clone,'pilot'),{attached:'pilot'})
  assert.equal(ok.result,'updated')
  assert.equal(ok.launcherChanged,false)
  assert.equal(G(r.clone,'rev-parse','HEAD'),fourth)

  // Rewritten history: refused, nothing moves.
  G(r.seed,'reset','-q','--hard','HEAD~1')
  writeFileSync(join(r.seed,'README.md'),'rewritten\n')
  G(r.seed,'commit','-q','-am','Rewritten')
  G(r.seed,'push','-q','--force','origin','HEAD:refs/heads/pilot')
  await refused(async()=>advance(r.clone,fetchBranch(r.clone,'pilot'),{attached:'pilot'}),'not-fast-forward')
  assert.equal(G(r.clone,'rev-parse','HEAD'),fourth)

  // Wrong branch: refused.
  G(r.clone,'checkout','-q','-b','mine')
  await refused(async()=>advance(r.clone,G(r.clone,'rev-parse','origin/pilot'),{attached:'pilot'}),'wrong-branch')
  assert.equal(G(r.clone,'rev-parse','HEAD'),fourth)

  // Unreachable origin: a plain fetch failure.
  G(r.clone,'remote','set-url','origin',join(r.root,'missing.git'))
  await refused(async()=>fetchBranch(r.clone,'pilot'),'fetch-failed')
})

function pull({sha='a'.repeat(40),head=repoSlug,base=repoSlug,state='open',number=7}={}){
  return async path=>{
    assert.equal(path,'/repos/'+repoSlug+'/pulls/7')
    return {number,state,head:{sha,ref:'intake/7-x',repo:head===null?null:{full_name:head}},base:{repo:{full_name:base}}}
  }
}
test('-PR refuses forks, deleted head repos, closed PRs and bad answers from GitHub',async()=>{
  assert.deepEqual(await resolvePR(7,{getJson:pull()}),{sha:'a'.repeat(40)})
  await refused(resolvePR(7,{getJson:pull({head:'someone/haven-creek-kitchen'})}),'fork')
  await refused(resolvePR(7,{getJson:pull({head:'MNA42603/haven-creek-kitchen-copy'})}),'fork')
  await refused(resolvePR(7,{getJson:pull({head:null})}),'fork')
  await refused(resolvePR(7,{getJson:pull({base:'someone/haven-creek-kitchen'})}),'fork')
  await refused(resolvePR(7,{getJson:pull({state:'closed'})}),'closed')
  await refused(resolvePR(7,{getJson:pull({sha:'not-a-sha'})}),'bad-sha')
  await refused(resolvePR(7,{getJson:pull({number:8})}),'pr-missing')
  await refused(resolvePR(7,{getJson:async()=>{throw Error('offline')}}),'api-failed')
})

test('-PR pins the commit GitHub reports and refuses a mismatch; the review folder is a separate worktree',async t=>{
  const r=repos(t)
  const head=r.commit('PR change',{'README.md':'pr\n'})
  G(r.seed,'push','-q','origin','HEAD:refs/pull/7/head')
  G(r.seed,'reset','-q','--hard',r.first)
  G(r.seed,'push','-q','--force','origin','HEAD:refs/heads/pilot')
  G(r.clone,'fetch','-q','origin')
  G(r.clone,'reset','-q','--hard','origin/pilot')
  assert.equal(await prTarget(r.clone,7,{getJson:pull({sha:head})}),head)
  await refused(prTarget(r.clone,7,{getJson:pull({sha:r.first})}),'sha-mismatch')
  await refused(prTarget(r.clone,7,{getJson:pull({sha:head,head:'someone/haven-creek-kitchen'})}),'fork')

  const review=reviewPath(r.clone)
  assert.equal(review,r.clone+'-review')
  mkdirSync(review)
  writeFileSync(join(review,'keep.txt'),'not ours\n')
  assert.throws(()=>openReview(r.clone,review,head),e=>e.reason==='review-path')
  assert.equal(readFileSync(join(review,'keep.txt'),'utf8'),'not ours\n','an unknown folder is never removed')
  rmSync(review,{recursive:true})
  openReview(r.clone,review,head)
  assert.equal(G(review,'rev-parse','HEAD'),head)
  assert.equal(G(r.clone,'symbolic-ref','--short','HEAD'),'pilot','the main checkout stays on its branch')
  assert.equal(G(r.clone,'rev-parse','HEAD'),r.first)
  openReview(r.clone,review,r.first)
  assert.equal(G(review,'rev-parse','HEAD'),r.first,'reopening replaces the previous review worktree')
  closeReview(r.clone,review)
  assert.equal(existsSync(review),false)
})

// A stand-in desktop.mjs for the runner: reports over IPC like the real one.
const fakeDesktop=String.raw`import {createServer} from 'node:net'
import {spawn} from 'node:child_process'
import {appendFileSync,readFileSync} from 'node:fs'
const mode=readFileSync(new URL('./mode.txt',import.meta.url),'utf8').trim()
const log=process.env.FAKE_LIVE_LOG
if(mode==='broken'){console.error('Synthetic build error: missing export');process.exit(3)}
const grandchild=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})
appendFileSync(log,JSON.stringify({pid:process.pid,grandchild:grandchild.pid,build:process.env.KITCHEN_LIVE_BUILD||null,
  args:process.argv.slice(2)})+'\n')
const server=createServer().listen(Number(process.env.FAKE_LIVE_PORT),'127.0.0.1',()=>{
  process.send({type:'ready',reader:true,auto:true})
  process.send({type:'worker',state:'busy'})
  process.send({type:'job',timingMs:1500,pages:2,engines:[{name:'tesseract'},{name:'ollama-vision',failed:false}]})
  process.send({type:'worker',state:'idle',outcome:'result'})
})
process.on('message',m=>{
  if(m.type!=='stop'||mode==='stubborn')return
  grandchild.kill()
  server.close()
  process.disconnect()
})
`
let nextPort=43870
async function liveRepo(t){
  // Runs are logged outside the repo folders, and this hook is registered first, so a failed
  // assertion never leaves a stand-in build behind (it would hold the test process open).
  const logs=mkdtempSync(join(tmpdir(),'kitchen-live-log-'))
  const log=join(logs,'runs.jsonl')
  const runs=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(l=>JSON.parse(l)):[]
  t.after(()=>{
    for(const run of runs())for(const pid of [run.pid,run.grandchild])try{process.kill(pid,'SIGKILL')}catch{}
    rmSync(logs,{recursive:true,force:true})
  })
  const r=repos(t,{'family/desktop.mjs':fakeDesktop,'family/mode.txt':'ok\n'})
  const port=nextPort++
  return {...r,port,log,runs,env:{...process.env,FAKE_LIVE_PORT:String(port),FAKE_LIVE_LOG:log}}
}

test('runner restart leaves no orphan processes and frees the port, even when a build ignores stop',{timeout:30000,skip:posix},async t=>{
  const r=await liveRepo(t)
  const runner=createRunner({port:r.port,graceMs:1500})
  t.after(()=>runner.stop())
  assert.deepEqual(await runner.start(r.clone,r.env,{timeoutMs:10000}),{ok:true})
  assert.equal(runner.state,'running')
  const [one]=r.runs()
  assert.deepEqual(one.args,desktopArgs)
  assert.ok(alive(one.pid)&&alive(one.grandchild))
  assert.equal(await runner.stop(),true,'port free after a clean stop')
  assert.deepEqual(await gone([one.pid,one.grandchild]),[],'no orphans after a clean stop')
  // A build that ignores the stop request: the whole tree is killed after the grace period.
  writeFileSync(join(r.clone,'family','mode.txt'),'stubborn\n')
  assert.deepEqual(await runner.start(r.clone,r.env,{timeoutMs:10000}),{ok:true})
  const two=r.runs()[1]
  assert.equal(await runner.stop(),true,'port free after a forced stop')
  assert.deepEqual(await gone([two.pid,two.grandchild]),[],'no orphans after a forced stop')
  assert.equal(await portFree(r.port,0),true)
  // A build that crashes on start reports the exit and leaves nothing running.
  writeFileSync(join(r.clone,'family','mode.txt'),'broken\n')
  const bad=await runner.start(r.clone,r.env,{timeoutMs:10000})
  assert.deepEqual(bad,{ok:false,reason:'exit',code:3})
  assert.equal(runner.state,'failed')
})

const statusKeys={schema:0,updatedAt:0,build:['sha','short','mode','pr','branch','checkout'],
  server:['state','since','exitCode'],worker:['state','lastOutcome','lastCheckAt'],
  lastJob:['finishedAt','timingMs','pages','engines'],vision:['joined'],
  update:['lastAttemptAt','result','reason','message','from','to']}
function checkStatus(status,root){
  const text=JSON.stringify(status)
  assert.deepEqual(Object.keys(status).sort(),Object.keys(statusKeys).sort())
  for(const [k,allowed] of Object.entries(statusKeys))
    if(Array.isArray(allowed)&&status[k])for(const key of Object.keys(status[k]))assert.ok(allowed.includes(key),k+'.'+key)
  assert.doesNotMatch(text,/[0-9a-f]{64}/i,'no worker token or hashes')
  assert.doesNotMatch(text,/@|PIN|token|cookie|password/i,'no emails, PINs or secrets')
  assert.ok(!text.includes(root)&&!text.includes(tmpdir()),'no local paths')
  assert.doesNotMatch(text,/oats|cup|recipe/i,'no recipe content')
}

test('live loop: follows the branch, restarts on update with the log, survives a broken build, and writes a safe status',{timeout:60000,skip:posix},async t=>{
  const r=await liveRepo(t)
  const profile=join(r.root,'profile')
  const logs=[],warns=[]
  const live=await runLive({clone:r.clone,opts:{interval:3600},profile,port:r.port,graceMs:1500,startTimeoutMs:10000,
    retryMs:0,busyWaitMs:0,env:r.env,log:s=>logs.push(s),warn:s=>warns.push(s)})
  t.after(()=>live.stop())
  const statusFile=join(profile,'live-status.json')
  const read=()=>JSON.parse(readFileSync(statusFile,'utf8'))
  await sleep(200)
  let s=read()
  assert.equal(s.build.sha,r.first)
  assert.equal(s.build.short,r.first.slice(0,7))
  assert.deepEqual([s.build.mode,s.build.branch,s.build.checkout],['branch','pilot','clone'])
  assert.equal(s.server.state,'running')
  assert.equal(s.vision.joined,true)
  assert.deepEqual(s.lastJob.engines,[{name:'tesseract',failed:false},{name:'ollama-vision',failed:false}])
  assert.equal(s.lastJob.timingMs,1500)
  assert.equal(s.worker.lastOutcome,'result')
  assert.deepEqual(JSON.parse(r.runs()[0].build),{sha:r.first,branch:'pilot'})
  checkStatus(s,r.root)
  if(process.platform!=='win32')assert.equal(spawnSync('stat',['-c','%a',statusFile],{encoding:'utf8'}).stdout.trim(),'600')

  // A pushed change: fetched, fast-forwarded, restarted, log printed.
  const second=r.commit('Tweak the footer',{'README.md':'two\n'})
  await live.check()
  const [first]=r.runs()
  assert.deepEqual(await gone([first.pid,first.grandchild]),[],'old build fully stopped')
  assert.equal(r.runs().length,2)
  assert.deepEqual(JSON.parse(r.runs()[1].build),{sha:second,branch:'pilot'})
  assert.ok(logs.some(l=>l.startsWith('Now running '+second.slice(0,7))&&/Tweak the footer/.test(l)),logs.join('\n'))
  s=read()
  assert.deepEqual([s.build.short,s.server.state,s.update.result,s.update.from,s.update.to],
    [second.slice(0,7),'running','updated',r.first.slice(0,7),second.slice(0,7)])
  await live.check()
  assert.equal(read().update.result,'current')
  assert.equal(r.runs().length,2,'no restart without a change')

  // A broken build: error printed, still watching, retried; the fix brings it back.
  r.commit('Broken build',{'family/mode.txt':'broken\n'})
  await live.check()
  s=read()
  assert.equal(s.server.state,'failed')
  assert.equal(s.server.exitCode,3)
  assert.ok(warns.some(w=>/did not start \(exit code 3\)/.test(w)),warns.join('\n'))
  const before=warns.length
  await live.check()
  assert.ok(warns.length>before,'keeps reporting while broken')
  assert.match(warns.at(-1),/Last error:\nSynthetic build error: missing export$/,'repeats the build error')
  assert.equal(read().server.state,'failed')
  const fixed=r.commit('Fix the build',{'family/mode.txt':'ok\n'})
  await live.check()
  s=read()
  assert.deepEqual([s.server.state,s.build.sha],['running',fixed])

  // A dirty checkout refuses the update and keeps the running build.
  writeFileSync(join(r.clone,'README.md'),'local edit\n')
  r.commit('Another',{'README.md':'three\n'})
  await live.check()
  s=read()
  assert.deepEqual([s.update.result,s.update.reason,s.server.state,s.build.sha],['refused','dirty','running',fixed])
  checkStatus(s,r.root)

  await live.stop()
  s=read()
  assert.equal(s.server.state,'stopped')
  assert.equal(await portFree(r.port,0),true)
  const last=r.runs().at(-1)
  assert.deepEqual(await gone([last.pid,last.grandchild]),[])
})

test('live loop -PR runs the pinned head in a review worktree and refuses forks before running anything',{timeout:40000,skip:posix},async t=>{
  const r=await liveRepo(t)
  const head=r.commit('PR work',{'README.md':'pr\n'})
  G(r.seed,'push','-q','origin','HEAD:refs/pull/7/head')
  G(r.seed,'reset','-q','--hard',r.first)
  G(r.seed,'push','-q','--force','origin','HEAD:refs/heads/pilot')
  const base={clone:r.clone,profile:join(r.root,'profile'),port:r.port,graceMs:1500,startTimeoutMs:10000,env:r.env,log:()=>{},warn:()=>{}}
  await refused(runLive({...base,opts:{pr:7,interval:3600},getJson:pull({sha:head,head:'someone/haven-creek-kitchen'})}),'fork')
  await refused(runLive({...base,opts:{pr:7,interval:3600},getJson:pull({sha:r.first})}),'sha-mismatch')
  assert.equal(r.runs().length,0,'nothing ran')
  const live=await runLive({...base,opts:{pr:7,interval:3600},getJson:pull({sha:head})})
  t.after(()=>live.stop())
  const review=reviewPath(r.clone)
  assert.equal(G(review,'rev-parse','HEAD'),head)
  assert.equal(G(r.clone,'symbolic-ref','--short','HEAD'),'pilot')
  assert.deepEqual(JSON.parse(r.runs()[0].build),{sha:head,pr:7})
  const s=live.status
  assert.deepEqual([s.build.mode,s.build.pr,s.build.checkout,s.server.state],['pr',7,'review-worktree','running'])
  checkStatus(s,r.root)
  await live.stop()
  assert.equal(existsSync(review),false,'stopping returns to the branch checkout and removes the review folder')
})

test('vision counts as joined only when a vision engine ran without failing',()=>{
  assert.equal(visionJoined([{name:'tesseract'},{name:'ollama-vision'}]),true)
  assert.equal(visionJoined([{name:'tesseract'},{name:'ollama-vision',failed:true}]),false)
  assert.equal(visionJoined([]),false)
})

// The real desktop.mjs under the runner: the reader child (hung mid-job) goes with it, the port is freed.
test('runner stops the real desktop pilot and a hung reader with no orphans, then restarts it',{timeout:40000,skip:posix},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-live-real-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  mkdirSync(join(dir,'bin'))
  const pids=join(dir,'reader-pids')
  writeFileSync(join(dir,'bin','python3'),'#!/bin/sh\necho $$ >> "'+pids+'"\nexec sleep 300\n')
  chmodSync(join(dir,'bin','python3'),0o700)
  const env={...process.env,HOME:dir,LOCALAPPDATA:dir,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid',
    PATH:join(dir,'bin')+':'+process.env.PATH,KITCHEN_LIVE_BUILD:JSON.stringify({sha:'b'.repeat(40),pr:5})}
  delete env.KITCHEN_PILOT_ORIGIN
  const repo=fileURLToPath(new URL('..',import.meta.url))
  const events=[]
  const runner=createRunner({graceMs:4000,onEvent:m=>events.push(m)})
  t.after(()=>runner.stop())
  for(let round=0;round<2;round++){
    const r=await runner.start(repo,env,{timeoutMs:15000,args:['--pilot','--reader','--auto-read','--read-interval=1']})
    assert.deepEqual(r,{ok:true})
    const desktop=runner.pid
    const end=Date.now()+8000
    while(!existsSync(pids)||readFileSync(pids,'utf8').trim().split('\n').length<round+1){
      assert.ok(Date.now()<end,'reader did not start');await sleep(50)
    }
    const reader=Number(readFileSync(pids,'utf8').trim().split('\n')[round])
    t.after(()=>{for(const pid of [desktop,reader])try{process.kill(pid,'SIGKILL')}catch{}})
    assert.ok(alive(reader))
    assert.ok(events.some(e=>e.type==='worker'&&e.state==='busy'))
    assert.equal(await runner.stop(),true,'port 43810 is free')
    assert.deepEqual(await gone([desktop,reader]),[],'no orphan desktop or reader')
    assert.ok(events.some(e=>e.type==='exit'&&e.expected===true))
  }
})

test('if the launcher itself dies, the desktop pilot stops too and frees the port',{timeout:30000,skip:posix},async t=>{
  const {spawn}=await import('node:child_process')
  const dir=mkdtempSync(join(tmpdir(),'kitchen-live-orphan-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const repo=fileURLToPath(new URL('..',import.meta.url))
  const core=new URL('./live-core.mjs',import.meta.url).href
  const env={...process.env,HOME:dir,LOCALAPPDATA:dir,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid'}
  delete env.KITCHEN_PILOT_ORIGIN
  const script='const m=await import('+JSON.stringify(core)+');const r=m.createRunner();'+
    'const s=await r.start('+JSON.stringify(repo)+',process.env,{timeoutMs:15000,args:["--pilot"]});console.log(s.ok?"pid "+r.pid:"failed")'
  const launcher=spawn(process.execPath,['--input-type=module','-e',script],{env,stdio:['ignore','pipe','inherit']})
  let out=''
  launcher.stdout.on('data',s=>out+=s)
  const end=Date.now()+15000
  while(!/pid \d+/.test(out)){assert.ok(Date.now()<end&&!/failed/.test(out),out);await sleep(50)}
  const desktop=Number(out.match(/pid (\d+)/)[1])
  t.after(()=>{try{process.kill(desktop,'SIGKILL')}catch{}})
  assert.ok(alive(desktop))
  launcher.kill('SIGKILL')
  assert.deepEqual(await gone([desktop],10000),[],'desktop pilot exits when its launcher disappears')
  assert.equal(await portFree(pilotPort,5000),true)
})

