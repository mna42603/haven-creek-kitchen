// Live pilot launcher tests (#96). Imported by desktop.test.mjs so the CI "Desktop tests" step runs them.
// Temp git repos only; the GitHub API is mocked; synthetic data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {advance,askConfirm,closeReview,createRunner,desktopArgs,fetchBranch,gitEnv,isRepoOrigin,openReview,parseArgs,pilotPort,plain,
  portFree,previewFolder,prTarget,Refusal,repoSlug,resolvePR,resolveTool,reviewPath,runLive,seedPreviewOrigin,statusWriter,useGit,visionJoined} from './live-core.mjs'

// Dummy phone-mode origin for fixtures. The live loopback port stays 43810 (#98 N5).
const fixturePhoneOrigin='https://pilot.example.invalid:9443'

const sleep=ms=>new Promise(ok=>setTimeout(ok,ms))
const posix=process.platform==='linux'?false:'needs POSIX process groups and /proc'
if(posix&&process.env.CI)test('live launcher process tests run in CI',()=>assert.fail('cannot run here: '+posix))

function G(cwd,...args){
  const r=spawnSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false',...args],
    {cwd,encoding:'utf8',env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k))),GIT_TERMINAL_PROMPT:'0'}})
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
  // push: the ref to update on origin, or null to only commit.
  const commit=(message,changes,push='refs/heads/pilot')=>{
    for(const [name,body] of Object.entries(changes)){
      mkdirSync(join(seed,name,'..'),{recursive:true})
      writeFileSync(join(seed,name),body)
    }
    G(seed,'add','-A')
    G(seed,'commit','-q','-m',message)
    if(push)G(seed,'push','-q','origin','HEAD:'+push)
    return G(seed,'rev-parse','HEAD')
  }
  G(seed,'remote','add','origin',origin)
  const first=commit('Start',files)
  G(root,'clone','-q','--branch','pilot',origin,clone)
  return {root,origin,seed,clone,commit,first}
}
// Like refused(), but a run that starts by mistake is stopped, so a failure never hangs the suite.
async function refusedLive(p,reason){
  let live
  try{live=await p}catch(e){
    if(reason instanceof RegExp)assert.match(e.message,reason)
    else{assert.ok(e instanceof Refusal,e.message);assert.equal(e.reason,reason)}
    return
  }
  await live.stop()
  assert.fail('expected a refusal: '+reason)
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
  assert.deepEqual(parseArgs(['-PR','97','-AllowDraft']),{interval:60,pr:97,allowDraft:true})
  assert.deepEqual(parseArgs(['--allow-draft','--pr=97']),{interval:60,pr:97,allowDraft:true})
  for(const bad of [['-AllowDraft'],['-Branch','x','-AllowDraft'],['-PR','7','-AllowDraft','-AllowDraft'],['-AllowDraft=yes']])
    assert.throws(()=>parseArgs(bad),undefined,bad.join(' '))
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
  assert.deepEqual(advance(r.clone,fetchBranch(r.clone,'pilot',r.origin),{attached:'pilot'}),{result:'current',from:r.first,to:r.first})
  // A local hook in the clone never runs, and GIT_* settings in the environment are ignored.
  const marker=join(r.root,'hook-ran')
  writeFileSync(join(r.clone,'.git','hooks','post-merge'),'#!/bin/sh\ntouch "'+marker+'"\n')
  chmodSync(join(r.clone,'.git','hooks','post-merge'),0o700)
  process.env.GIT_DIR=join(r.root,'not-a-repo')
  t.after(()=>{delete process.env.GIT_DIR})
  const second=r.commit('Second change',{'README.md':'two\n'})
  const third=r.commit('Third change',{'family/live.mjs':'// launcher\n'})
  const up=advance(r.clone,fetchBranch(r.clone,'pilot',r.origin),{attached:'pilot'})
  assert.equal(up.result,'updated')
  assert.equal(up.from,r.first)
  assert.equal(up.to,third)
  assert.match(up.log,/^[0-9a-f]{7,} Third change\n[0-9a-f]{7,} Second change$/)
  assert.equal(up.launcherChanged,true,'a launcher change is reported so Mike restarts the window')
  assert.equal(existsSync(marker),false,'no hook ran')
  delete process.env.GIT_DIR
  assert.equal(G(r.clone,'rev-parse','HEAD'),third)
  assert.equal(G(r.clone,'symbolic-ref','--short','HEAD'),'pilot','stays on the branch')
  assert.notEqual(second,third)

  // Dirty tracked file: refused, nothing moves, the edit is kept.
  const fourth=r.commit('Fourth',{'README.md':'four\n'})
  writeFileSync(join(r.clone,'README.md'),'local edit\n')
  await refused(async()=>advance(r.clone,fetchBranch(r.clone,'pilot',r.origin),{attached:'pilot'}),'dirty')
  assert.equal(G(r.clone,'rev-parse','HEAD'),third)
  assert.equal(readFileSync(join(r.clone,'README.md'),'utf8'),'local edit\n')
  G(r.clone,'checkout','--','README.md')
  // Untracked files (a local note) do not block an update.
  writeFileSync(join(r.clone,'notes.txt'),'mine\n')
  const ok=advance(r.clone,fetchBranch(r.clone,'pilot',r.origin),{attached:'pilot'})
  assert.equal(ok.result,'updated')
  assert.equal(ok.launcherChanged,false)
  assert.equal(G(r.clone,'rev-parse','HEAD'),fourth)

  // Rewritten history: refused, nothing moves.
  G(r.seed,'reset','-q','--hard','HEAD~1')
  writeFileSync(join(r.seed,'README.md'),'rewritten\n')
  G(r.seed,'commit','-q','-am','Rewritten')
  G(r.seed,'push','-q','--force','origin','HEAD:refs/heads/pilot')
  await refused(async()=>advance(r.clone,fetchBranch(r.clone,'pilot',r.origin),{attached:'pilot'}),'not-fast-forward')
  assert.equal(G(r.clone,'rev-parse','HEAD'),fourth)

  // Wrong branch: refused.
  G(r.clone,'checkout','-q','-b','mine')
  await refused(async()=>advance(r.clone,G(r.clone,'rev-parse','origin/pilot'),{attached:'pilot'}),'wrong-branch')
  assert.equal(G(r.clone,'rev-parse','HEAD'),fourth)

  // Fetches use the given URL, never whatever the "origin" remote was changed to (#97 F7).
  G(r.clone,'remote','set-url','origin',join(r.root,'missing.git'))
  assert.equal(fetchBranch(r.clone,'pilot',r.origin),G(r.seed,'rev-parse','HEAD'))
  // Unreachable URL: a plain fetch failure.
  await refused(async()=>fetchBranch(r.clone,'pilot',join(r.root,'missing.git')),'fetch-failed')
})

function pull({sha='a'.repeat(40),head=repoSlug,base=repoSlug,state='open',number=7,draft=false}={}){
  return async path=>{
    assert.equal(path,'/repos/'+repoSlug+'/pulls/7')
    return {number,state,draft,title:'Synthetic\u0007 title',user:{login:'synthetic-author'},head:{sha,ref:'intake/7-x',repo:head===null?null:{full_name:head}},base:{repo:{full_name:base}}}
  }
}
test('-PR refuses forks, deleted head repos, closed PRs and bad answers from GitHub',async()=>{
  assert.deepEqual(await resolvePR(7,{getJson:pull()}),{sha:'a'.repeat(40),title:'Synthetic  title',author:'synthetic-author',draft:false})
  assert.equal((await resolvePR(7,{getJson:pull({draft:true})})).draft,true)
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
  assert.equal((await prTarget(r.clone,7,{getJson:pull({sha:head}),url:r.origin})).sha,head)
  await refused(prTarget(r.clone,7,{getJson:pull({sha:r.first}),url:r.origin}),'sha-mismatch')
  await refused(prTarget(r.clone,7,{getJson:pull({sha:head,head:'someone/haven-creek-kitchen'}),url:r.origin}),'fork')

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
const fakeDesktop=String.raw`// Stand-in: honours previewFolder like the real one.
import {createServer} from 'node:net'
import {spawn} from 'node:child_process'
import {appendFileSync,readFileSync} from 'node:fs'
const mode=readFileSync(new URL('./mode.txt',import.meta.url),'utf8').trim()
const log=process.env.FAKE_LIVE_LOG
if(mode==='broken'){console.error('Synthetic build error: missing export');process.exit(3)}
const grandchild=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})
appendFileSync(log,JSON.stringify({pid:process.pid,grandchild:grandchild.pid,build:process.env.KITCHEN_LIVE_BUILD||null,
  args:process.argv.slice(2)})+'\n')
const server=createServer()
server.on('error',err=>{try{grandchild.kill()}catch{}console.error(err);process.exit(1)})
server.listen(Number(process.env.FAKE_LIVE_PORT),'127.0.0.1',()=>{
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
async function claimPort(){
  for(let i=0;i<20;i++){
    const port=await new Promise((ok,fail)=>{
      const server=createServer()
      server.once('error',fail)
      server.listen(0,'127.0.0.1',()=>{
        const assigned=server.address().port
        server.close(err=>err?fail(err):ok(assigned))
      })
    })
    if(port!==43810&&await portFree(port,0))return port
  }
  throw Error('No free loopback port for the live launcher stand-in')
}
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
  const r=repos(t,{'family/desktop.mjs':fakeDesktop,'family/mode.txt':'ok\n',
    'family/pilot.js':"export const previewFolder='DesktopPilot-v3-preview'\n"})
  const port=await claimPort()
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

const statusKeys={schema:0,updatedAt:0,build:['sha','short','mode','pr','branch','checkout','preview'],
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
  const titles=[]
  const live=await runLive({clone:r.clone,opts:{interval:3600},profile,url:r.origin,port:r.port,graceMs:1500,startTimeoutMs:10000,
    retryMs:0,busyWaitMs:0,env:r.env,log:s=>logs.push(s),warn:s=>warns.push(s),setTitle:s=>titles.push(s),
    confirm:()=>assert.fail('follow mode never asks')})
  assert.deepEqual(titles,['Farm Kitchen - Live Pilot (pilot)'])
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

function prApi(state){
  return async path=>{
    assert.equal(path,'/repos/'+repoSlug+'/pulls/7')
    return {number:7,state:state.state,draft:state.draft,title:'Synthetic PR title',user:{login:'synthetic-author'},
      head:{sha:state.sha,ref:'intake/7-x',repo:{full_name:state.head}},base:{repo:{full_name:repoSlug}}}
  }
}
test('live loop -PR: refuses forks, drafts and unconfirmed runs; runs only the confirmed head, with preview data',{timeout:60000,skip:posix},async t=>{
  const r=await liveRepo(t)
  const head=r.commit('PR work',{'README.md':'pr\n'})
  G(r.seed,'push','-q','origin','HEAD:refs/pull/7/head')
  G(r.seed,'reset','-q','--hard',r.first)
  G(r.seed,'push','-q','--force','origin','HEAD:refs/heads/pilot')
  const profile=join(r.root,previewFolder)
  const logs=[],warns=[],titles=[],asked=[]
  const pr={sha:head,state:'open',draft:false,head:repoSlug}
  const base={clone:r.clone,profile,url:r.origin,port:r.port,graceMs:1500,startTimeoutMs:10000,retryMs:3600000,env:r.env,
    getJson:prApi(pr),log:s=>logs.push(s),warn:s=>warns.push(s),setTitle:s=>titles.push(s),confirm:async info=>{asked.push(info);return true}}
  const opts={pr:7,interval:3600}
  await refusedLive(runLive({...base,profile:join(r.root,'DesktopPilot-v3'),opts}),/DesktopPilot-v3-preview/)
  pr.head='someone/haven-creek-kitchen'
  await refusedLive(runLive({...base,opts}),'fork')
  pr.head=repoSlug
  await refusedLive(runLive({...base,opts,getJson:pull({sha:r.first})}),'sha-mismatch')
  pr.draft=true
  await refusedLive(runLive({...base,opts}),'draft')
  assert.equal(asked.length,0,'nothing is offered before the fork, SHA and draft checks')
  pr.draft=false
  await refusedLive(runLive({...base,opts,confirm:async info=>{asked.push(info);return false}}),'not-confirmed')
  assert.deepEqual(asked,[{kind:'pr',pr:7,branch:undefined,sha:head,title:'Synthetic PR title',author:'synthetic-author',draft:false}])
  assert.equal(r.runs().length,0,'nothing ran')
  assert.equal(existsSync(reviewPath(r.clone)),false)
  assert.deepEqual(titles,[],'no banner before a confirmed run')

  pr.draft=true
  const live=await runLive({...base,opts:{...opts,allowDraft:true}})
  t.after(()=>live.stop())
  const review=reviewPath(r.clone)
  assert.equal(G(review,'rev-parse','HEAD'),head)
  assert.equal(G(r.clone,'symbolic-ref','--short','HEAD'),'pilot')
  assert.deepEqual(JSON.parse(r.runs()[0].build),{sha:head,pr:7,review:true},'desktop.mjs gets the review flag and so uses the preview folder')
  assert.deepEqual(titles,['UNREVIEWED CODE: PR #7 '+head.slice(0,7)])
  let s=live.status
  assert.deepEqual([s.build.mode,s.build.pr,s.build.checkout,s.build.preview,s.server.state],['pr',7,'review-worktree',true,'running'])
  checkStatus(s,r.root)
  assert.ok(existsSync(join(profile,'live-status.json')))

  // A new commit on the PR is announced once and never run without a new confirm.
  G(r.seed,'checkout','-q',head)
  const next=r.commit('Pushed while running',{'README.md':'pr2\n'},null)
  G(r.seed,'push','-q','origin','HEAD:refs/pull/7/head')
  pr.sha=next
  await live.check()
  await live.check()
  assert.equal(logs.filter(l=>l.startsWith('New commit '+next.slice(0,7)+' by commit author (unverified) Test on PR #7.')).length,1,logs.join('\n'))
  assert.equal(r.runs().length,1,'no restart')
  assert.equal(G(review,'rev-parse','HEAD'),head,'still the confirmed commit')
  s=live.status
  assert.deepEqual([s.update.result,s.update.to,s.build.sha,s.server.state],['pending-restart',next.slice(0,7),head,'running'])
  checkStatus(s,r.root)

  // Rewritten PR history stops the preview.
  G(r.seed,'checkout','-q',r.first)
  const rewritten=r.commit('Rewritten',{'README.md':'other\n'},null)
  G(r.seed,'push','-q','--force','origin','HEAD:refs/pull/7/head')
  pr.sha=rewritten
  await live.check()
  s=live.status
  assert.deepEqual([s.server.state,s.update.reason],['stopped','not-fast-forward'])
  assert.ok(warns.some(w=>/PR #7 was rewritten/.test(w)),warns.join('\n'))
  assert.deepEqual(await gone([r.runs()[0].pid]),[])
  assert.equal(await portFree(r.port,0),true)
  await live.stop()
  assert.equal(existsSync(review),false,'stopping returns to the branch checkout and removes the review folder')

  // A PR closed while it runs stops the preview too.
  Object.assign(pr,{sha:head,state:'open',draft:false})
  G(r.seed,'push','-q','--force','origin',head+':refs/pull/7/head')
  const again=await runLive({...base,opts})
  t.after(()=>again.stop())
  pr.state='closed'
  await again.check()
  assert.deepEqual([again.status.server.state,again.status.update.reason],['stopped','closed'])
  assert.equal(await portFree(r.port,0),true)
  await again.stop()
})

test('live loop -Branch: confirm by branch name, preview data, and older code without the preview folder is refused',{timeout:40000,skip:posix},async t=>{
  const r=await liveRepo(t)
  r.commit('Feature work',{'README.md':'feature\n'},null)
  G(r.seed,'push','-q','origin','HEAD:refs/heads/feature')
  G(r.seed,'checkout','-q','-b','old',r.first)
  r.commit('Old base',{'family/pilot.js':'// before the preview folder\n'},null)
  G(r.seed,'push','-q','origin','HEAD:refs/heads/old')
  const profile=join(r.root,previewFolder)
  const asked=[],titles=[]
  const base={clone:r.clone,profile,url:r.origin,port:r.port,graceMs:1500,startTimeoutMs:10000,env:r.env,log:()=>{},warn:()=>{},
    setTitle:s=>titles.push(s),confirm:async info=>{asked.push(info);return true},getJson:async()=>assert.fail('no API in branch mode')}
  await refusedLive(runLive({...base,opts:{branch:'old',interval:3600}}),'no-preview-folder')
  assert.equal(r.runs().length,0,'nothing ran')
  assert.equal(existsSync(reviewPath(r.clone)),false,'the review folder is removed again')
  const live=await runLive({...base,opts:{branch:'feature',interval:3600}})
  t.after(()=>live.stop())
  const feature=G(r.clone,'rev-parse','refs/remotes/origin/feature')
  assert.deepEqual(asked[1],{kind:'branch',pr:undefined,branch:'feature',sha:feature,author:'Test',title:'Feature work'})
  assert.deepEqual(JSON.parse(r.runs()[0].build),{sha:feature,branch:'feature',review:true})
  assert.deepEqual(titles,['UNREVIEWED CODE: branch feature '+feature.slice(0,7)])
  assert.equal(G(r.clone,'symbolic-ref','--short','HEAD'),'pilot')
  await live.stop()
})

test('the confirm needs the PR number or branch name typed at a console, and shows the details plainly',async()=>{
  const {PassThrough}=await import('node:stream')
  const sha='d'.repeat(40)
  async function ask(answer,info,tty=true){
    const input=new PassThrough(),output=new PassThrough()
    input.isTTY=tty
    let text=''
    output.on('data',d=>text+=d)
    const pending=askConfirm(info,{input,output})
    input.end(answer)
    return {ok:await pending,text}
  }
  const pr={kind:'pr',pr:7,sha,title:plain('Fix \u001b[31mred\u202e text'),author:'synthetic-author',draft:true}
  const yes=await ask('7\n',pr)
  assert.equal(yes.ok,true)
  for(const part of ['UNREVIEWED CODE','PR:      #7  Fix  [31mred  text','Author:  synthetic-author','Draft:   YES','Commit:  '+sha,
    'will run as your Windows user',previewFolder,'Type the PR number (7)'])assert.ok(yes.text.includes(part),part)
  assert.doesNotMatch(yes.text,/[\u001b\u202e]/,'no terminal or bidi control characters from GitHub')
  assert.equal((await ask(' 7 \n',pr)).ok,true)
  for(const wrong of ['07\n','y\n','yes\n','\n','','8\n'])assert.equal((await ask(wrong,pr)).ok,false,JSON.stringify(wrong))
  const off=await ask('7\n',pr,false)
  assert.equal(off.ok,false,'no console, no run')
  assert.match(off.text,/A person must confirm/)
  const br={kind:'branch',branch:'intake/97-x',sha,title:'Subject',author:'Test'}
  assert.equal((await ask('intake/97-x\n',br)).ok,true)
  assert.equal((await ask('INTAKE/97-x\n',br)).ok,false)
  assert.equal((await ask('97\n',br)).ok,false)
})

test('git and node are found by absolute path outside the checkout; git runs with no hooks and no GIT_* settings',async t=>{
  const root=mkdtempSync(join(tmpdir(),'kitchen-live-tools-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const clone=join(root,'live'),inside=join(clone,'bin'),review=join(root,'live-review'),outside=join(root,'tools')
  for(const dir of [inside,review,outside]){mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'git'),'#!/bin/sh\n');chmodSync(join(dir,'git'),0o700)}
  const opts=PATH=>({env:{PATH},platform:'linux',exclude:[clone,review]})
  assert.equal(resolveTool('git',opts([inside,review,clone,'.','bin','',outside].join(':'))),join(outside,'git'))
  assert.equal(resolveTool('git',opts([inside,review,'.'].join(':'))),null,'never the checkout, the review folder or a relative entry')
  assert.equal(resolveTool('git',{...opts(inside),known:[outside]}),join(outside,'git'))
  assert.equal(resolveTool('git',{env:{Path:'C:\\Tools;relative'},platform:'win32',exclude:['C:\\hck\\live']}),null)
  assert.throws(()=>useGit('git'),/absolute/)
  const env=gitEnv({GIT_DIR:'/elsewhere',git_config_global:'/x',GIT_CONFIG_COUNT:'1',PATH:'/usr/bin',HOME:'/h'})
  assert.deepEqual(Object.keys(env).filter(k=>/^git_/i.test(k)).sort(),['GIT_ASKPASS','GIT_TERMINAL_PROMPT'])
  assert.equal(env.PATH,'/usr/bin')
})

test('seeding the preview folder copies only a small phone address file',async t=>{
  const root=mkdtempSync(join(tmpdir(),'kitchen-live-seed-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const real=join(root,'DesktopPilot-v3'),preview=join(root,previewFolder)
  assert.equal(seedPreviewOrigin(real,preview),false)
  mkdirSync(real)
  writeFileSync(join(real,'public-origin.txt'),fixturePhoneOrigin+'\n')
  writeFileSync(join(real,'pilot.sqlite'),'real data')
  assert.equal(seedPreviewOrigin(real,preview),true)
  assert.equal(readFileSync(join(preview,'public-origin.txt'),'utf8'),fixturePhoneOrigin+'\n')
  assert.equal(existsSync(join(preview,'pilot.sqlite')),false,'nothing else is copied')
  writeFileSync(join(real,'public-origin.txt'),'x'.repeat(2000))
  assert.equal(seedPreviewOrigin(real,join(root,'other')),false)
})

test('setup and start scripts: fast-forward only, absolute git and node, no tool from the checkout (static checks; not run on Windows)',()=>{
  const ps=readFileSync(new URL('../Setup-Farm-Kitchen-Live.ps1',import.meta.url),'utf8')
  assert.doesNotMatch(ps,/checkout\s+(--quiet\s+)?-B\b/,'no checkout -B')
  assert.doesNotMatch(ps,/reset\s+--hard|clean\s+-|checkout\s+-f|--force\b/i)
  assert.match(ps,/merge-base --is-ancestor \$localTip \$target/)
  assert.ok(ps.indexOf('merge-base --is-ancestor $localTip $target')<ps.indexOf('checkout --quiet $Branch'),
    'ancestry is checked before switching to the target branch')
  assert.match(ps,/merge --ff-only --quiet \$target/)
  assert.doesNotMatch(ps,/If this clone was on another branch, it is now on/)
  assert.match(ps,/function Invoke-Git \{ & \$gitExe -c "core\.hooksPath=\$noHooks"/)
  assert.doesNotMatch(ps,/(^|[\s(&])git(\.exe)?\s+(-C|clone|fetch)/im,'every git call goes through Invoke-Git and the absolute path')
  const cmd=readFileSync(new URL('../Start-Farm-Kitchen-Live.cmd',import.meta.url),'utf8')
  assert.ok(!/runtime\\node\.exe/i.test(cmd),'no node.exe from the checkout')
  assert.ok(cmd.indexOf('%SystemRoot%\\System32\\where.exe" $PATH:node.exe')>=0&&cmd.indexOf('%SystemRoot%\\System32\\where.exe" $PATH:node.exe')<cmd.indexOf('cd /d'),'node resolved before entering the checkout')
  assert.match(cmd,/^"%NODE%" "%~dp0family\\live\.mjs" %\* & set "code=!ERRORLEVEL!" & pause & exit \/b !code!\r?$/m)
  const attributes=readFileSync(new URL('../.gitattributes',import.meta.url),'utf8')
  for(const rule of ['*.cmd text eol=crlf','*.ps1 text eol=crlf','* text=auto eol=lf'])assert.ok(attributes.includes(rule),rule)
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


test('a review build of the real desktop pilot keeps its data in DesktopPilot-v3-preview and never touches DesktopPilot-v3',{timeout:30000,skip:posix},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-live-preview-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const share=join(dir,'.local','share','FarmKitchen')
  // A phone address only in the older v2 folder must not be carried into a preview either.
  mkdirSync(join(share,'DesktopPilot-v2'),{recursive:true})
  writeFileSync(join(share,'DesktopPilot-v2','public-origin.txt'),fixturePhoneOrigin+'\n')
  const env={...process.env,HOME:dir,LOCALAPPDATA:dir,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid',
    KITCHEN_LIVE_BUILD:JSON.stringify({sha:'c'.repeat(40),pr:5,review:true})}
  delete env.KITCHEN_PILOT_ORIGIN
  const repo=fileURLToPath(new URL('..',import.meta.url))
  const runner=createRunner({graceMs:4000})
  t.after(()=>runner.stop())
  assert.deepEqual(await runner.start(repo,env,{timeoutMs:15000,args:['--pilot']}),{ok:true})
  assert.ok(existsSync(join(share,previewFolder,'pilot.sqlite')),'preview database')
  assert.equal(existsSync(join(share,'DesktopPilot-v3')),false,'the real folder is not created or read')
  assert.equal(await runner.stop(),true)
  // With --origin-file a preview reads only its own folder: no v2 carry-over, so it refuses to start.
  const errors=[]
  const strict=createRunner({graceMs:4000,onEvent:m=>errors.push(m)})
  t.after(()=>strict.stop())
  const r=await strict.start(repo,env,{timeoutMs:15000,args:['--pilot','--origin-file']})
  assert.equal(r.ok,false)
  assert.match(strict.lastError,/public-origin\.txt/)
  assert.equal(existsSync(join(share,previewFolder,'public-origin.txt')),false)
  assert.equal(existsSync(join(share,'DesktopPilot-v3')),false)
})

// #99: a refused preview must leave no DesktopPilot-v3-preview folder and copy nothing.
async function refusedPreview(t,args,{draft=false}={}){
  const {spawn}=await import('node:child_process')
  const r=repos(t)
  const home=mkdtempSync(join(tmpdir(),'kitchen-live-home-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const share=join(home,'.local','share','FarmKitchen')
  mkdirSync(join(share,'DesktopPilot-v3'),{recursive:true})
  writeFileSync(join(share,'DesktopPilot-v3','public-origin.txt'),fixturePhoneOrigin+'\n')
  const repo=fileURLToPath(new URL('..',import.meta.url))
  mkdirSync(join(r.clone,'family'),{recursive:true})
  for(const f of ['live.mjs','live-core.mjs','pilot.js','pilot-folder.mjs','pilot-folder.ps1'])writeFileSync(join(r.clone,'family',f),readFileSync(join(repo,'family',f)))
  // Only change in the copy: fetches go to the temp origin instead of GitHub.
  const core=join(r.clone,'family','live-core.mjs')
  const src=readFileSync(core,'utf8')
  assert.equal(src.split("export const repoUrl='https://github.com/'+repoSlug+'.git'").length,2)
  writeFileSync(core,src.replace("export const repoUrl='https://github.com/'+repoSlug+'.git'","export const repoUrl="+JSON.stringify(r.origin)))
  G(r.clone,'remote','set-url','origin','https://github.com/mna42603/haven-creek-kitchen.git')
  G(r.seed,'push','-q','origin',r.first+':refs/pull/7/head')
  const shim=join(r.root,'api-shim.mjs')
  writeFileSync(shim,"globalThis.fetch=async url=>{\n  if(!/\\/repos\\/mna42603\\/haven-creek-kitchen\\/pulls\\/7$/.test(String(url)))throw Error('unexpected request')\n  return new Response(JSON.stringify({number:7,state:'open',draft:"+draft+",title:'Synthetic',user:{login:'synthetic-author'},"+
    "head:{sha:"+JSON.stringify(r.first)+",repo:{full_name:'mna42603/haven-creek-kitchen'}},base:{repo:{full_name:'mna42603/haven-creek-kitchen'}}}),{status:200,headers:{'content-type':'application/json'}})\n}\n")
  const env={...process.env,HOME:home,LOCALAPPDATA:home}
  const child=spawn(process.execPath,['--import',shim,join(r.clone,'family','live.mjs'),...args],{env,stdio:['ignore','pipe','pipe']})
  let out=''
  child.stdout.on('data',d=>out+=d)
  child.stderr.on('data',d=>out+=d)
  const [code]=await once(child,'exit')
  return {code,out,share,preview:join(share,previewFolder),review:reviewPath(r.clone)}
}

test('a preview refused at the confirm leaves no preview folder and copies nothing (#99)',{timeout:40000,skip:posix},async t=>{
  const x=await refusedPreview(t,['-PR','7'])
  assert.equal(x.code,1,x.out)
  assert.match(x.out,/Not confirmed\. Nothing ran\./)
  assert.equal(existsSync(x.preview),false,'no DesktopPilot-v3-preview folder')
  assert.equal(existsSync(x.review),false,'no review folder')
})

test('a draft preview refused without -AllowDraft leaves no preview folder and copies nothing (#99)',{timeout:40000,skip:posix},async t=>{
  const x=await refusedPreview(t,['-PR','7'],{draft:true})
  assert.equal(x.code,1,x.out)
  assert.match(x.out,/is a draft/)
  assert.equal(existsSync(x.preview),false,'no DesktopPilot-v3-preview folder')
})

test('runLive: refused previews never prepare preview data; a confirmed preview prepares it once, after the confirm (#99)',{timeout:40000,skip:posix},async t=>{
  const r=await liveRepo(t)
  const head=r.commit('PR work',{'README.md':'pr\n'},null)
  G(r.seed,'push','-q','origin',head+':refs/pull/7/head')
  const profile=join(r.root,previewFolder)
  let prepared=0
  const pr={sha:head,state:'open',draft:false,head:repoSlug}
  const base={clone:r.clone,profile,url:r.origin,port:r.port,graceMs:1500,startTimeoutMs:10000,env:r.env,log:()=>{},warn:()=>{},
    setTitle:()=>{},getJson:prApi(pr),preparePreview:()=>{prepared++;mkdirSync(profile,{recursive:true})}}
  await refusedLive(runLive({...base,opts:{pr:7,interval:3600},confirm:async()=>false}),'not-confirmed')
  pr.draft=true
  await refusedLive(runLive({...base,opts:{pr:7,interval:3600},confirm:async()=>true}),'draft')
  pr.draft=false
  pr.head='someone/haven-creek-kitchen'
  await refusedLive(runLive({...base,opts:{pr:7,interval:3600},confirm:async()=>true}),'fork')
  assert.equal(prepared,0)
  assert.equal(existsSync(profile),false,'no preview folder or status file')
  pr.head=repoSlug
  const live=await runLive({...base,opts:{pr:7,interval:3600},confirm:async()=>{assert.equal(prepared,0,'not before the confirm');return true}})
  t.after(()=>live.stop())
  assert.equal(prepared,1)
  assert.ok(existsSync(join(profile,'live-status.json')))
  await live.stop()
})

test('Start-Farm-Kitchen-Live.cmd keeps node\'s exit code through pause (#99; static check, not run on Windows)',()=>{
  const cmd=readFileSync(new URL('../Start-Farm-Kitchen-Live.cmd',import.meta.url),'utf8')
  assert.match(cmd,/^setlocal EnableDelayedExpansion\r?$/m,'delayed expansion, so !code! is read when the line runs')
  const line=cmd.split(/\r?\n/).find(l=>l.includes('family\\live.mjs'))
  assert.ok(line,'launch line')
  assert.match(line,/^"%NODE%" "%~dp0family\\live\.mjs" %\* & set "code=!ERRORLEVEL!" & pause & exit \/b !code!$/,
    'node, then save ERRORLEVEL, then pause, then exit with the saved code, all on one line')
  assert.doesNotMatch(cmd,/%code%/i,'%code% would be expanded before node runs')
  assert.doesNotMatch(cmd,/live\.mjs" %\* & pause/,'pause must not run between node and saving the code')
})

// #98: launcher P3 hardening from the #97 review.
test('#98 N1: taskkill is called by its absolute System32 path',async ()=>{
  const src=readFileSync(new URL('./live-core.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(src,/spawnSync\('taskkill'/)
  assert.match(src,/spawnSync\(winSystem32\('taskkill\.exe'\)/)
  assert.equal((await import('./live-core.mjs')).winSystem32('taskkill.exe',{SystemRoot:'D:\\WinRoot'}),'D:\\WinRoot\\System32\\taskkill.exe')
  assert.equal((await import('./live-core.mjs')).winSystem32('taskkill.exe',{}),'C:\\Windows\\System32\\taskkill.exe')
  assert.equal((await import('./live-core.mjs')).winSystem32('taskkill.exe',{SystemRoot:'relative'}),'C:\\Windows\\System32\\taskkill.exe')
})

test('#98 N2: the .cmd calls where.exe from System32 and skips relative results (static check)',()=>{
  const cmd=readFileSync(new URL('../Start-Farm-Kitchen-Live.cmd',import.meta.url),'utf8')
  assert.doesNotMatch(cmd,/\('where\s/i,'no bare where')
  assert.match(cmd,/"%SystemRoot%\\System32\\where\.exe" \$PATH:node\.exe/)
  assert.match(cmd,/do if not defined NODE call :pick_node "%%N"/,'each where.exe result is checked in the subroutine')
  assert.match(cmd,/^:pick_node\r?\nset "CANDIDATE=%~1"\r?\nif "%CANDIDATE:~1,2%"==":\\" set "NODE=%CANDIDATE%"\r?\nexit \/b 0\r?$/m,'only drive-letter absolute results are used, without delayed expansion')
  assert.match(cmd,/^goto :main\r?$/m,'normal flow skips the subroutine')
})

test('#98 N3: plain() removes line separators, zero-width characters, the Arabic letter mark and BOM',()=>{
  for(const ch of ['\u2028','\u2029','\u200b','\u200c','\u200d','\u061c','\ufeff'])
    assert.equal(plain('Safe'+ch+'title'),'Safe title',JSON.stringify(ch))
  assert.equal(plain('Still\u001b[31m cleaned'),'Still [31m cleaned')
})

test('#98 N3: update log lines from git are cleaned before printing',async t=>{
  if(posix){t.skip(posix);return}
  const r=repos(t)
  writeFileSync(join(r.clone,'README.md'),'evil\n')
  G(r.clone,'commit','-q','-am','Bad \u001b[2Jsubject\u2028split')
  const evil=G(r.clone,'rev-parse','HEAD')
  G(r.clone,'reset','-q','--hard','HEAD~1')
  const result=advance(r.clone,evil,{attached:'pilot',label:'origin/pilot'})
  assert.equal(result.result,'updated')
  assert.doesNotMatch(result.log,/[\u001b\u2028]/,JSON.stringify(result.log))
  assert.match(result.log,/Bad +\[2Jsubject split/)
})

test('#98 N4: branch mode labels the git author as unverified',async()=>{
  let shown=''
  const output={write:s=>{shown+=s}}
  const input={isTTY:true}
  // No TTY answer is needed: the prompt text is written before the answer is read, and no TTY cancels.
  input.isTTY=false
  await askConfirm({kind:'branch',branch:'review-branch',sha:'a'.repeat(40),author:'Someone',title:'Subject'},{input,output,requireTTY:true})
  assert.match(shown,/Last commit author \(unverified\): Someone/)
  assert.doesNotMatch(shown,/Last commit by:/)
  const core=readFileSync(new URL('./live-core.mjs',import.meta.url),'utf8')
  assert.match(core,/New commit '\+short\(t\.sha\)\+' by commit author \(unverified\) '/)
})

test('#98 N5: live launcher fixtures use a dummy phone-mode port and keep loopback 43810',()=>{
  const src=readFileSync(new URL('./live.test.mjs',import.meta.url),'utf8')
  assert.equal(src.includes('https://pilot.example.invalid:'+8449),false)
  assert.equal(src.includes(fixturePhoneOrigin),true)
  assert.equal(pilotPort,43810)
})

test('#98 N6: status rename retries use async backoff, not a busy-wait or Atomics.wait',async t=>{
  const src=readFileSync(new URL('./live-core.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(src,/while\(Date\.now\(\)<until\)\{\}/)
  assert.doesNotMatch(src,/Atomics\.wait/)
  assert.match(src,/await sleep\(50\*\(i\+1\)\)/)
  const dir=mkdtempSync(join(tmpdir(),'kitchen-live-status-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'live-status.json')
  const pending=statusWriter(file)({schema:1,build:{short:'abc1234'}})
  assert.equal(typeof pending?.then,'function','statusWriter returns a promise')
  await pending
  assert.equal(JSON.parse(readFileSync(file,'utf8')).schema,1)
  if(process.platform!=='win32')assert.equal(spawnSync('stat',['-c','%a',file],{encoding:'utf8'}).stdout.trim(),'600')
})

// #101: launcher P3 follow-ups from the #100 review (static checks; not run on Windows).
test('#101 N1: the launch line is the last non-empty line of Start-Farm-Kitchen-Live.cmd and ends with exit /b',()=>{
  const cmd=readFileSync(new URL('../Start-Farm-Kitchen-Live.cmd',import.meta.url),'utf8')
  const lines=cmd.split(/\r?\n/).filter(l=>l.trim())
  const last=lines.at(-1).trim()
  assert.match(last,/^"%NODE%" "%~dp0family\\live\.mjs" %\*/,'the last line launches the launcher')
  assert.match(last,/exit \/b !code!$|\bexit \/b [^&]*$/,'the last line ends with exit /b')
  assert.equal(lines.filter(l=>l.includes('family\\live.mjs')).length,1,'only one launch line')
})

test('#101 N2: the .cmd refuses a path or argument containing ! before delayed expansion is turned on',()=>{
  const cmd=readFileSync(new URL('../Start-Farm-Kitchen-Live.cmd',import.meta.url),'utf8')
  const off=cmd.indexOf('setlocal DisableDelayedExpansion')
  const on=cmd.indexOf('setlocal EnableDelayedExpansion')
  assert.ok(off>=0&&on>off,'delayed expansion is off while paths are checked')
  for(const v of ['%~dp0','%NODE%','%ProgramFiles%','%*'])
    assert.ok(cmd.includes('set "CHECK='+v+'"'),'checks '+v)
  const checks=[...cmd.matchAll(/if (?:defined CHECK )?if not "%CHECK%"=="%CHECK:!=%" set "BANG_FOUND=1"|if not "%CHECK%"=="%CHECK:!=%" set "BANG_FOUND=1"/g)].map(m=>m.index)
  assert.equal(checks.length,4)
  assert.ok(checks.every(i=>i>off&&i<on),'checks run with delayed expansion off')
  assert.match(cmd,/if defined BANG_FOUND \(\r?\n\s+echo The live launcher cannot start because [^\r\n]*"!"/)
  assert.ok(cmd.indexOf('if defined BANG_FOUND')<cmd.indexOf('family\\live.mjs" %*'),'refusal happens before the launch')
})

test('#101 N3: DESKTOP.md uses a <phone-port> placeholder for the phone-mode HTTPS port',()=>{
  const doc=readFileSync(new URL('../DESKTOP.md',import.meta.url),'utf8')
  assert.doesNotMatch(doc,/:8449\b|port 8449\b/)
  assert.match(doc,/<phone-port>/)
})

// #109 F4: after #110, delayed expansion is off until just before the launch line. A !variable!
// used before that point is read literally and silently breaks, as !CANDIDATE:~1,2! did.
// Literal ! characters are allowed only in these known places, where they are text, not variables:
//  - rem comment lines (never executed);
//  - the #101 refusal checks, %CHECK:!=%, where ! is the character being removed;
//  - the refusal message's echo lines, which show "!" in quotes.
// Anything else of the form !name! or !name:~n,m! before setlocal EnableDelayedExpansion fails.
test('#109 F4: no delayed-expansion variable use before delayed expansion is enabled in the .cmd',()=>{
  const cmd=readFileSync(new URL('../Start-Farm-Kitchen-Live.cmd',import.meta.url),'utf8')
  const lines=cmd.split(/\r?\n/)
  const enable=lines.findIndex(l=>/^setlocal EnableDelayedExpansion\s*$/i.test(l))
  assert.ok(enable>0,'delayed expansion is enabled somewhere')
  assert.equal(lines.filter(l=>/^setlocal EnableDelayedExpansion\s*$/i.test(l)).length,1,'enabled once')
  const launch=lines.findIndex(l=>l.includes('family\\live.mjs" %*'))
  assert.equal(enable,launch-1,'delayed expansion is enabled on the line right before the launch line')
  const bangVar=/![A-Za-z_][A-Za-z0-9_]*(?::[~,]?[-\w,]*)?!|![A-Za-z_][\w]*:[^!\r\n]*!/
  const allowed=l=>/^\s*rem\b/i.test(l)||/%CHECK:!=%/.test(l)||/^\s*echo .*"!"/.test(l)
  const bad=[]
  lines.slice(0,enable).forEach((l,i)=>{
    if(!l.includes('!'))return
    // rem lines are never executed, so any ! in them is harmless text.
    if(/^\s*rem\b/i.test(l))return
    if(bangVar.test(l)){bad.push((i+1)+': '+l);return}
    if(!allowed(l))bad.push((i+1)+': '+l)
  })
  assert.deepEqual(bad,[],'literal or delayed ! before delayed expansion is enabled')
  // The enabled region uses delayed expansion only on the launch line.
  assert.match(lines[launch],/set "code=!ERRORLEVEL!" & pause & exit \/b !code!$/)
})
