// Live pilot launcher core (#96). family/live.mjs runs it; family/live.test.mjs tests it.
// It runs the desktop pilot (family/desktop.mjs) unchanged, so every guard stays the same in
// every mode: 127.0.0.1 bind, exact Host/Origin, forwarded-header refusal, the worker token
// only in the reader's environment, and owner-only capture storage (#70).
import {spawn,spawnSync} from 'node:child_process'
import {createServer} from 'node:net'
import {existsSync,mkdirSync,renameSync,writeFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'

export const repoSlug='mna42603/haven-creek-kitchen'
export const pilotPort=43810
export const desktopArgs=['--pilot','--reader','--auto-read','--origin-file']
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms))
export const short=sha=>typeof sha==='string'?sha.slice(0,7):'unknown'

// A plain reason the launcher prints and records. No paths, hosts or tokens in "reason".
export class Refusal extends Error{
  constructor(reason,message){super(message);this.reason=reason}
}

export function parseArgs(argv){
  const o={interval:60}
  const seen=new Set()
  for(let i=0;i<argv.length;i++){
    const a=argv[i],low=a.toLowerCase()
    const take=(key,inline)=>{
      if(seen.has(key))throw Error('Give -'+key+' once.')
      seen.add(key)
      const v=inline!==undefined?inline:argv[++i]
      if(v===undefined||v==='')throw Error('-'+key+' needs a value.')
      return v
    }
    if(low==='-pr'||low==='--pr')o.pr=take('PR')
    else if(low.startsWith('--pr='))o.pr=take('PR',a.slice(5))
    else if(low==='-branch'||low==='--branch')o.branch=take('Branch')
    else if(low.startsWith('--branch='))o.branch=take('Branch',a.slice(9))
    else if(low.startsWith('--interval='))o.interval=Number(take('interval',a.slice(11)))
    else throw Error('Unknown option. Use -PR <number> or -Branch <name>, or nothing to follow this checkout.')
  }
  if(o.pr!==undefined&&o.branch!==undefined)throw Error('Use -PR or -Branch, not both.')
  if(o.pr!==undefined){
    if(!/^[1-9]\d{0,6}$/.test(o.pr))throw Error('-PR needs a pull request number.')
    o.pr=Number(o.pr)
  }
  if(o.branch!==undefined)validBranch(o.branch)
  if(!Number.isInteger(o.interval)||o.interval<5||o.interval>3600)throw Error('--interval needs whole seconds from 5 to 3600.')
  return o
}

export function validBranch(name){
  if(typeof name!=='string'||!/^[A-Za-z0-9][\w./-]{0,99}$/.test(name)||/\.\.|\/\/|\/\.|\/$|\.$|\.lock(\/|$)/.test(name))
    throw Error('Branch names may use letters, digits and . _ / - only.')
  return name
}

export function isRepoOrigin(url){
  return typeof url==='string'&&/^https:\/\/github\.com\/mna42603\/haven-creek-kitchen(?:\.git)?\/?$/.test(url.trim())
}

export function git(cwd,args){
  const r=spawnSync('git',args,{cwd,encoding:'utf8',windowsHide:true,timeout:180000,
    env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_ASKPASS:'',LC_ALL:'C'}})
  return {ok:r.status===0,out:(r.stdout||'').trim(),err:(r.stderr||'').trim()}
}
function must(cwd,args,reason,message){
  const r=git(cwd,args)
  if(!r.ok)throw new Refusal(reason,message)
  return r.out
}

// Fetch one branch of origin and return its commit.
export function fetchBranch(cwd,branch){
  validBranch(branch)
  must(cwd,['fetch','--no-tags','--quiet','origin','+refs/heads/'+branch+':refs/remotes/origin/'+branch],
    'fetch-failed','Could not fetch '+branch+' from GitHub. Will try again.')
  return must(cwd,['rev-parse','--verify','--quiet','refs/remotes/origin/'+branch+'^{commit}'],'fetch-failed','Could not read origin/'+branch+'.')
}

// Move a checkout to target, fast-forward only. attached: the branch the checkout must be on
// (main clone), or null for a detached review worktree.
export function advance(cwd,target,{attached=null,label='origin'}={}){
  const from=must(cwd,['rev-parse','--verify','HEAD^{commit}'],'failed','Could not read the current commit.')
  if(from===target)return {result:'current',from,to:target}
  if(attached){
    const on=git(cwd,['symbolic-ref','--short','-q','HEAD']).out
    if(on!==attached)throw new Refusal('wrong-branch','Not updating: this checkout is on '+(on||'a detached commit')+', not '+attached+'. Nothing was changed.')
  }
  const dirty=git(cwd,['status','--porcelain','--untracked-files=no']).out
  if(dirty){
    const files=dirty.split('\n').slice(0,3).map(l=>l.slice(3)).join(', ')
    throw new Refusal('dirty','Not updating: this checkout has local changes ('+files+'). Discard or commit them; the next check will update.')
  }
  if(!git(cwd,['merge-base','--is-ancestor',from,target]).ok)
    throw new Refusal('not-fast-forward','Not updating: '+label+' moved to '+short(target)+', which does not build on the running '+short(from)+' (history was rewritten). Nothing was changed.')
  const applied=attached?git(cwd,['merge','--ff-only','--quiet',target]):git(cwd,['-c','advice.detachedHead=false','checkout','--quiet','--detach',target])
  if(!applied.ok)throw new Refusal('apply-failed','Could not move to '+short(target)+' (a local file may be in the way). Nothing was changed.')
  const log=git(cwd,['log','--oneline','--no-decorate','-n','20',from+'..'+target]).out
  const self=git(cwd,['diff','--name-only',from,target,'--','family/live.mjs','family/live-core.mjs','Start-Farm-Kitchen-Live.cmd']).out
  return {result:'updated',from,to:target,log,launcherChanged:!!self}
}

// Unauthenticated read of the public PR. Only pull requests from this repository may run:
// a fork PR is code from anyone on the internet.
export async function githubJson(path){
  const r=await fetch('https://api.github.com'+path,{signal:AbortSignal.timeout(20000),
    headers:{accept:'application/vnd.github+json','user-agent':'haven-creek-kitchen-live-pilot','x-github-api-version':'2022-11-28'}})
  if(!r.ok)throw new Refusal('api-failed','GitHub API answered '+r.status+'. Will try again.')
  return r.json()
}
export async function resolvePR(n,{getJson=githubJson}={}){
  let pr
  try{pr=await getJson('/repos/'+repoSlug+'/pulls/'+n)}
  catch(err){throw err instanceof Refusal?err:new Refusal('api-failed','Could not read PR #'+n+' from GitHub. Will try again.')}
  if(!pr||pr.number!==n)throw new Refusal('pr-missing','GitHub did not return PR #'+n+'.')
  const head=pr.head||{}
  if(head.repo?.full_name!==repoSlug||pr.base?.repo?.full_name!==repoSlug)
    throw new Refusal('fork','Refusing PR #'+n+': its code comes from another repository (a fork). Only PRs from '+repoSlug+' run here.')
  if(typeof head.sha!=='string'||!/^[0-9a-f]{40}$/.test(head.sha))throw new Refusal('bad-sha','GitHub returned no usable commit for PR #'+n+'.')
  if(pr.state!=='open')throw new Refusal('closed','PR #'+n+' is '+(pr.merged_at?'merged':'closed')+'. Stop and start without -PR.')
  return {sha:head.sha}
}
// Fetch the PR head and pin it to the commit the API reported.
export async function prTarget(cwd,n,{getJson}={}){
  const {sha}=await resolvePR(n,{getJson})
  must(cwd,['fetch','--no-tags','--quiet','origin','+refs/pull/'+n+'/head:refs/hck-live/pr-'+n],'fetch-failed','Could not fetch PR #'+n+'. Will try again.')
  const got=must(cwd,['rev-parse','--verify','--quiet','refs/hck-live/pr-'+n+'^{commit}'],'fetch-failed','Could not read the fetched PR #'+n+'.')
  if(got!==sha)throw new Refusal('sha-mismatch','Fetched '+short(got)+' for PR #'+n+' but GitHub reports '+short(sha)+'. Not running it; will check again.')
  return sha
}

export const reviewPath=clone=>join(dirname(clone),basename(clone)+'-review')
const norm=p=>{const s=p.replace(/\\/g,'/').replace(/\/+$/,'');return process.platform==='win32'?s.toLowerCase():s}
function registered(clone,path){
  return git(clone,['worktree','list','--porcelain']).out.split('\n').some(l=>l.startsWith('worktree ')&&norm(l.slice(9))===norm(path))
}
// A separate worktree for -PR and -Branch, so the main checkout stays on its branch.
export function openReview(clone,path,sha){
  if(existsSync(path)){
    if(!registered(clone,path))throw new Refusal('review-path','The review folder next to the checkout exists but is not this checkout\'s worktree. Move it away and start again.')
    must(clone,['worktree','remove','--force',path],'review-path','Could not clear the previous review folder.')
  }
  git(clone,['worktree','prune'])
  must(clone,['worktree','add','--quiet','--detach',path,sha],'review-path','Could not create the review folder.')
}
export function closeReview(clone,path){
  if(existsSync(path)&&registered(clone,path))git(clone,['worktree','remove','--force',path])
  git(clone,['worktree','prune'])
}

export async function portFree(port,timeoutMs=15000){
  const end=Date.now()+timeoutMs
  for(;;){
    const free=await new Promise(ok=>{
      const s=createServer()
      s.once('error',()=>ok(false))
      s.listen(port,'127.0.0.1',()=>s.close(()=>ok(true)))
    })
    if(free||Date.now()>end)return free
    await sleep(250)
  }
}
function killTree(pid){
  if(process.platform==='win32')spawnSync('taskkill',['/PID',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true})
  else try{process.kill(-pid,'SIGKILL')}catch{}
}

// Runs desktop.mjs from a checkout in this console. stop() asks it to stop over IPC, kills the
// whole process tree if it does not, and waits until the port is free.
export function createRunner({port=pilotPort,graceMs=10000,onEvent=()=>{}}={}){
  let child=null,exited=Promise.resolve(),state='stopped',worker='unknown',stopping=false,tail=''
  function start(cwd,env,{timeoutMs=120000,args=desktopArgs}={}){
    return new Promise(resolve=>{
      const posix=process.platform!=='win32'
      // POSIX: own process group, so a forced stop reaches the reader child too.
      const c=spawn(process.execPath,[join(cwd,'family','desktop.mjs'),...args],
        {cwd,env,stdio:['ignore','inherit','pipe','ipc'],detached:posix,windowsHide:false})
      child=c
      tail=''
      // Errors still reach this console; the last few lines are kept to repeat while a build is broken.
      c.stderr.on('data',d=>{process.stderr.write(d);tail=(tail+d).slice(-4000)})
      state='starting'
      worker='unknown'
      let settled=false
      const done=v=>{if(!settled){settled=true;clearTimeout(timer);resolve(v)}}
      const timer=setTimeout(()=>done({ok:false,reason:'timeout'}),timeoutMs)
      c.on('message',m=>{
        if(!m||typeof m!=='object')return
        if(m.type==='ready'){state='running';done({ok:true})}
        if(m.type==='worker')worker=m.state==='busy'?'busy':'idle'
        onEvent(m)
      })
      exited=new Promise(ok=>c.once('exit',(code,signal)=>{
        if(child===c)child=null
        state=stopping?'stopped':'failed'
        worker='unknown'
        onEvent({type:'exit',code,signal,expected:stopping})
        done({ok:false,reason:'exit',code})
        ok()
      }))
      c.once('error',()=>done({ok:false,reason:'spawn'}))
    })
  }
  async function stop(){
    const c=child
    if(c){
      stopping=true
      try{c.send({type:'stop'})}catch{}
      const clean=await Promise.race([exited.then(()=>true),sleep(graceMs).then(()=>false)])
      if(!clean){killTree(c.pid);await Promise.race([exited,sleep(5000)])}
      // Anything left in the POSIX group (a reader mid-job) goes too.
      if(process.platform!=='win32')try{process.kill(-c.pid,'SIGKILL')}catch{}
      stopping=false
    }
    return portFree(port)
  }
  return {start,stop,
    get state(){return state},get worker(){return worker},get pid(){return child?.pid},
    get lastError(){return tail.split(/\r?\n/).filter(l=>/\S/.test(l)&&!/^\s+at |^Node\.js v/.test(l)).slice(-2).join('\n')}}
}

// Status for Bill and Mike: no tokens, PINs, emails, hosts, paths or recipe text.
export function statusWriter(file){
  mkdirSync(dirname(file),{recursive:true,mode:0o700})
  return status=>{
    const tmp=file+'.'+process.pid+'.tmp'
    writeFileSync(tmp,JSON.stringify(status,null,2)+'\n',{mode:0o600})
    renameSync(tmp,file)
  }
}
export function visionJoined(engines){
  return Array.isArray(engines)&&engines.some(e=>e&&/ollama|vision/i.test(e.name)&&!e.failed)
}

// The watch loop. Returns {stop()}. All side effects go through the injected functions.
export async function runLive({clone,opts,profile,getJson=githubJson,log=console.log,warn=console.error,
  port=pilotPort,graceMs=10000,startTimeoutMs=120000,retryMs=300000,busyWaitMs=180000,env=process.env}){
  const mode=opts.pr?{kind:'pr',pr:opts.pr}:opts.branch?{kind:'branch',branch:opts.branch,review:true}:null
  let branch=opts.branch
  if(!mode){
    branch=git(clone,['symbolic-ref','--short','-q','HEAD']).out
    if(!branch)throw new Refusal('wrong-branch','This checkout is not on a branch. Run the setup script again.')
  }
  const kind=mode?.kind||'branch'
  const review=mode?reviewPath(clone):null
  const cwd=review||clone
  const write=statusWriter(join(profile,'live-status.json'))
  const status={schema:1,updatedAt:null,
    build:{sha:null,short:null,mode:kind,...(opts.pr?{pr:opts.pr}:{branch}),checkout:review?'review-worktree':'clone'},
    server:{state:'stopped',since:null,exitCode:null},
    worker:{state:'unknown',lastOutcome:null,lastCheckAt:null},
    lastJob:null,vision:{joined:null},
    update:{lastAttemptAt:null,result:null,reason:null,message:null,from:null,to:null}}
  const save=()=>{status.updatedAt=new Date().toISOString();try{write(status)}catch{warn('Could not write the status file.')}}
  const runner=createRunner({port,graceMs,onEvent(m){
    if(m.type==='worker'){
      status.worker.state=m.state==='busy'?'busy':'idle'
      if(m.state==='idle'){status.worker.lastOutcome=['result','idle','error'].includes(m.outcome)?m.outcome:null;status.worker.lastCheckAt=new Date().toISOString()}
    }else if(m.type==='job'){
      const engines=(Array.isArray(m.engines)?m.engines:[]).slice(0,8).map(e=>({name:String(e.name).slice(0,40),failed:e.failed===true}))
      status.lastJob={finishedAt:new Date().toISOString(),timingMs:Number.isFinite(m.timingMs)?m.timingMs:null,
        pages:Number.isInteger(m.pages)?m.pages:null,engines}
      status.vision.joined=visionJoined(engines)
    }else if(m.type==='exit'&&!m.expected&&status.server.state==='running'){
      status.server={state:'failed',since:new Date().toISOString(),exitCode:Number.isInteger(m.code)?m.code:null}
      warn('Build '+short(running)+' stopped unexpectedly (exit code '+m.code+'). Still watching for updates; it will be retried.')
    }
    save()
  }})
  let running=null,lastStart=0,timer=null,closed=false,busy=false
  async function target(){
    if(kind==='pr')return prTarget(clone,opts.pr,{getJson})
    return fetchBranch(clone,branch)
  }
  function buildEnv(sha){
    const label={sha,...(kind==='pr'?{pr:opts.pr}:{branch})}
    return {...env,KITCHEN_LIVE_BUILD:JSON.stringify(label)}
  }
  async function launch(){
    const sha=git(cwd,['rev-parse','HEAD']).out
    running=sha
    status.build.sha=sha
    status.build.short=short(sha)
    if(!await runner.stop()){
      status.server={state:'failed',since:new Date().toISOString(),exitCode:null}
      save()
      warn('Port '+port+' is busy. Close any other Farm Kitchen window. Retrying in a few minutes.')
      lastStart=Date.now()
      return false
    }
    status.server={state:'starting',since:new Date().toISOString(),exitCode:null}
    save()
    lastStart=Date.now()
    const r=await runner.start(cwd,buildEnv(sha),{timeoutMs:startTimeoutMs})
    if(r.ok){
      status.server={state:'running',since:new Date().toISOString(),exitCode:null}
      log('Live pilot running build '+short(sha)+(kind==='pr'?' (PR #'+opts.pr+')':' ('+branch+')')+'.')
    }else{
      if(runner.pid)await runner.stop()
      status.server={state:'failed',since:new Date().toISOString(),exitCode:Number.isInteger(r.code)?r.code:null}
      warn('Build '+short(sha)+' did not start ('+(r.reason==='exit'?'exit code '+r.code:r.reason)+'). Watching for a fix; retrying in a few minutes.'+
        (runner.lastError?'\nLast error:\n'+runner.lastError:''))
    }
    save()
    return r.ok
  }
  async function check(){
    if(busy||closed)return
    busy=true
    status.update.lastAttemptAt=new Date().toISOString()
    try{
      const t=await target()
      const r=advance(cwd,t,{attached:review?null:branch,label:kind==='pr'?'PR #'+opts.pr:'origin/'+branch})
      Object.assign(status.update,{result:r.result,reason:null,message:null,from:short(r.from),to:short(r.to)})
      if(r.result==='updated'){
        save()
        log('Update found: '+short(r.from)+' -> '+short(r.to)+'\n'+r.log)
        if(r.launcherChanged)log('The live launcher itself changed. Close this window and start it again to use the new launcher.')
        const end=Date.now()+busyWaitMs
        while(runner.worker==='busy'&&Date.now()<end&&!closed){log('Waiting for the current reader job to finish before restarting...');await sleep(5000)}
        if(!closed&&await launch())log('Now running '+short(r.to)+'. Changes:\n'+r.log)
      }else if(runner.state!=='running'&&Date.now()-lastStart>=retryMs){
        log('Retrying build '+short(running)+'...')
        await launch()
      }else if(runner.state!=='running'){
        warn('Build '+short(running)+' is not running. Watching origin for a fix; next retry in about '+Math.ceil((retryMs-(Date.now()-lastStart))/60000)+' min.'+
          (runner.lastError?'\nLast error:\n'+runner.lastError:''))
      }
    }catch(err){
      if(!(err instanceof Refusal))throw err
      Object.assign(status.update,{result:err.reason==='fetch-failed'||err.reason==='api-failed'?'failed':'refused',reason:err.reason,message:err.message})
      warn(err.message)
      if(runner.state!=='running'&&running)warn('Build '+short(running)+' is not running. Still watching.'+(runner.lastError?'\nLast error:\n'+runner.lastError:''))
    }finally{busy=false;save()}
  }
  // Start: open the review worktree or fast-forward the clone, then run.
  log('Farm Kitchen live pilot: '+(kind==='pr'?'PR #'+opts.pr:review?'branch '+branch+' (review folder)':'following '+branch)+'. Checks GitHub every '+opts.interval+' s. Ctrl+C stops.')
  status.update.lastAttemptAt=new Date().toISOString()
  try{
    const t=await target()
    if(review){
      openReview(clone,review,t)
      Object.assign(status.update,{result:'updated',from:null,to:short(t)})
      if(kind==='pr')log('PR #'+opts.pr+' head pinned to '+t+'.')
    }else{
      const r=advance(clone,t,{attached:branch,label:'origin/'+branch})
      Object.assign(status.update,{result:r.result,from:short(r.from),to:short(r.to)})
      if(r.result==='updated')log('Updated '+short(r.from)+' -> '+short(r.to)+':\n'+r.log)
    }
  }catch(err){
    if(!(err instanceof Refusal))throw err
    Object.assign(status.update,{result:'refused',reason:err.reason,message:err.message})
    save()
    if(review)throw err
    warn(err.message+' Starting the build already checked out.')
  }
  await launch()
  timer=setInterval(()=>{check().catch(err=>warn('Update check failed: '+err.message))},opts.interval*1000)
  return {
    check,get status(){return structuredClone(status)},runner,
    async stop(){
      if(closed)return
      closed=true
      clearInterval(timer)
      while(busy)await sleep(100)
      await runner.stop()
      if(review)closeReview(clone,review)
      status.server={state:'stopped',since:new Date().toISOString(),exitCode:null}
      status.worker.state='unknown'
      save()
    }
  }
}
