// Live pilot launcher core (#96). family/live.mjs runs it; family/live.test.mjs tests it.
// It always runs family/desktop.mjs with the same flags. In follow mode that is reviewed code, so the
// guards hold (127.0.0.1 bind, exact Host/Origin, forwarded-header refusal, the worker token only in
// the reader's environment, owner-only capture storage, #70). In review modes (-PR, -Branch) the
// code under test enforces its own guards, so those modes need a per-run confirm, refuse drafts,
// never advance on their own, and use separate preview data (#97).
import {spawn,spawnSync} from 'node:child_process'
import {createServer} from 'node:net'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path,{basename,dirname,join} from 'node:path'

export const repoSlug='mna42603/haven-creek-kitchen'
// Fetches always use this literal URL, never a configurable remote (#97 F7).
export const repoUrl='https://github.com/'+repoSlug+'.git'
// Review modes (-PR, -Branch) use this data folder, never the real DesktopPilot-v3 one (#97 F4).
export const previewFolder='DesktopPilot-v3-preview'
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
    else if(low==='-allowdraft'||low==='--allow-draft'){if(o.allowDraft)throw Error('Give -AllowDraft once.');o.allowDraft=true}
    else throw Error('Unknown option. Use -PR <number> or -Branch <name>, or nothing to follow this checkout.')
  }
  if(o.pr!==undefined&&o.branch!==undefined)throw Error('Use -PR or -Branch, not both.')
  if(o.allowDraft&&o.pr===undefined)throw Error('-AllowDraft only goes with -PR.')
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

// git is resolved to an absolute path outside the checkout (#97 F6): on Windows a bare "git"
// would also find a git.exe committed at the root of the folder it runs in.
let gitBin='git'
export function useGit(file){
  if(typeof file!=='string'||!path.isAbsolute(file))throw Error('git must be an absolute path')
  gitBin=file
}
// No hooks, no fsmonitor, and no GIT_* variables from the environment (#97 F7).
let noHooks
function hooksDir(){
  if(!noHooks||!existsSync(noHooks)){
    noHooks=mkdtempSync(join(tmpdir(),'hck-live-no-hooks-'))
    const made=noHooks
    process.once('exit',()=>{try{rmSync(made,{recursive:true,force:true})}catch{}})
  }
  return noHooks
}
export function gitEnv(env=process.env){
  const out={}
  for(const [k,v] of Object.entries(env))if(!/^GIT_/i.test(k))out[k]=v
  return {...out,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_ASKPASS:'',LC_ALL:'C'}
}
export function git(cwd,args){
  const r=spawnSync(gitBin,['-c','core.hooksPath='+hooksDir(),'-c','core.fsmonitor=false',...args],
    {cwd,encoding:'utf8',windowsHide:true,timeout:180000,env:gitEnv()})
  return {ok:r.status===0,out:(r.stdout||'').trim(),err:(r.stderr||'').trim()}
}

// Find a program on PATH (plus known install folders) as an absolute path. Relative PATH entries
// and anything inside the excluded folders (the checkout and review folder) are skipped.
export function resolveTool(name,{env=process.env,platform=process.platform,exclude=[],known=[]}={}){
  const win=platform==='win32'
  const p=win?path.win32:path.posix
  const pathVar=Object.entries(env).find(([k])=>win?k.toUpperCase()==='PATH':k==='PATH')?.[1]||''
  const file=win?name+'.exe':name
  const inside=dir=>exclude.filter(Boolean).some(x=>{const rel=p.relative(x,dir);return rel===''||(!rel.startsWith('..')&&!p.isAbsolute(rel))})
  for(const raw of [...pathVar.split(win?';':':'),...known]){
    const dir=String(raw||'').replace(/^"(.*)"$/,'$1')
    if(!dir||!p.isAbsolute(dir)||(win&&!/^[a-z]:\\/i.test(dir))||inside(dir))continue
    const full=p.join(dir,file)
    try{if(statSync(full).isFile())return full}catch{}
  }
  return null
}
function must(cwd,args,reason,message){
  const r=git(cwd,args)
  if(!r.ok)throw new Refusal(reason,message)
  return r.out
}

// Fetch one branch of origin and return its commit.
export function fetchBranch(cwd,branch,url=repoUrl){
  validBranch(branch)
  must(cwd,['fetch','--no-tags','--quiet',url,'+refs/heads/'+branch+':refs/remotes/origin/'+branch],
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
  // Commit subjects are printed in the console: clean each line like other shown text (#98 N3).
  const log=git(cwd,['log','--oneline','--no-decorate','-n','20',from+'..'+target]).out.split(/\r?\n/).filter(l=>l.trim()).map(l=>plain(l,200)).join('\n')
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
  return {sha:head.sha,title:plain(pr.title,120),author:plain(pr.user?.login,40),draft:pr.draft===true}
}
// Text from GitHub or git shown in the console: no control or bidi characters, bounded length.
export function plain(text,max=120){
  // Also line/paragraph separators, zero-width characters, the Arabic letter mark and BOM (#98 N3).
  return String(text??'').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g,' ').trim().slice(0,max)||'(none)'
}
// Fetch the PR head and pin it to the commit the API reported. Returns the PR details too.
export async function prTarget(cwd,n,{getJson,url=repoUrl}={}){
  const info=await resolvePR(n,{getJson})
  const {sha}=info
  must(cwd,['fetch','--no-tags','--quiet',url,'+refs/pull/'+n+'/head:refs/hck-live/pr-'+n],'fetch-failed','Could not fetch PR #'+n+'. Will try again.')
  const got=must(cwd,['rev-parse','--verify','--quiet','refs/hck-live/pr-'+n+'^{commit}'],'fetch-failed','Could not read the fetched PR #'+n+'.')
  if(got!==sha)throw new Refusal('sha-mismatch','Fetched '+short(got)+' for PR #'+n+' but GitHub reports '+short(sha)+'. Not running it; will check again.')
  return info
}
// Branch mode details for the confirm: last commit's author and subject, from git.
export function commitInfo(cwd,sha){
  const r=git(cwd,['log','-1','--format=%an%x00%s',sha])
  const [author,title]=r.ok?r.out.split('\0'):[]
  return {author:plain(author,60),title:plain(title,120)}
}

// The per-run confirm for unreviewed code (#97 F2). Only a person typing at the console can
// answer; never an environment variable or a file.
export async function askConfirm(info,{input=process.stdin,output=process.stdout,requireTTY=true}={}){
  const expected=info.kind==='pr'?String(info.pr):info.branch
  const lines=['','==================== UNREVIEWED CODE ====================',
    ...(info.kind==='pr'?['PR:      #'+info.pr+'  '+info.title,'Author:  '+info.author,'Draft:   '+(info.draft?'YES':'no')]
      :['Branch:  '+info.branch,'Last commit author (unverified): '+info.author,'Subject: '+info.title]),
    'Commit:  '+info.sha,
    'This code has not been reviewed. It will run as your Windows user and can read what you can.',
    'It uses the separate '+previewFolder+' data folder, not your real pilot data.',
    '=========================================================','']
  output.write(lines.join('\n'))
  if(requireTTY&&!input.isTTY){output.write('A person must confirm at this console. Nothing ran.\n');return false}
  const {createInterface}=await import('node:readline')
  const rl=createInterface({input,output,terminal:false})
  try{
    const answer=await new Promise(ok=>{
      rl.question('Type '+(info.kind==='pr'?'the PR number ('+expected+')':'the branch name ('+expected+')')+' to run it, or press Enter to cancel: ',ok)
      rl.once('close',()=>ok(''))
    })
    return answer.trim()===expected
  }finally{rl.close()}
}

// The launcher (trusted code) copies the phone address into the preview folder, so preview code
// never needs to read the real folder.
export function seedPreviewOrigin(realFolder,previewDir){
  const from=join(realFolder,'public-origin.txt')
  let st
  try{st=statSync(from)}catch{return false}
  if(!st.isFile()||st.size>1024)return false
  mkdirSync(previewDir,{recursive:true,mode:0o700})
  writeFileSync(join(previewDir,'public-origin.txt'),readFileSync(from),{mode:0o600})
  return true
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
// Windows tools by absolute path under %SystemRoot%\System32, never by bare name, because the
// current folder (the clone) is searched first (#98 N1).
export function winSystem32(exe,env=process.env){
  const root=env.SystemRoot||env.SYSTEMROOT||env.windir||''
  return (/^[A-Za-z]:[\\/]/.test(root)?root.replace(/[\\/]+$/,''):'C:\\Windows')+'\\System32\\'+exe
}
function killTree(pid){
  if(process.platform==='win32')spawnSync(winSystem32('taskkill.exe'),['/PID',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true})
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
  async function stop(grace=graceMs){
    const c=child
    if(c){
      stopping=true
      try{c.send({type:'stop'})}catch{}
      const clean=await Promise.race([exited.then(()=>true),sleep(grace).then(()=>false)])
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
// The folder is created on the first write, so a refused preview leaves no folder behind (#99).
// Rename retries wait with async backoff so the event loop is not blocked for up to about 0.5 s (#98 N6).
export function statusWriter(file){
  return async status=>{
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    const tmp=file+'.'+process.pid+'.tmp'
    writeFileSync(tmp,JSON.stringify(status,null,2)+'\n',{mode:0o600})
    for(let i=0;;i++){
      try{renameSync(tmp,file);return}
      catch(err){if(i>=4||!['EPERM','EBUSY','EACCES'].includes(err.code))throw err}
      await sleep(50*(i+1))
    }
  }
}
export function visionJoined(engines){
  return Array.isArray(engines)&&engines.some(e=>e&&/ollama|vision/i.test(e.name)&&!e.failed)
}

// The watch loop. Returns {check, status, runner, stop()}. All side effects go through the injected functions.
// Follow mode fast-forwards the checkout and restarts unattended. Review modes (-PR, -Branch) run
// one confirmed commit from a separate worktree and data folder and never advance on their own.
export async function runLive({clone,opts,profile,getJson=githubJson,log=console.log,warn=console.error,preparePreview=null,
  confirm=info=>askConfirm(info),setTitle=title=>{process.title=title},url=repoUrl,
  port=pilotPort,graceMs=10000,startTimeoutMs=120000,retryMs=300000,busyWaitMs=180000,env=process.env}){
  const kind=opts.pr?'pr':opts.branch?'branch':'follow'
  const preview=kind!=='follow'
  let branch=opts.branch
  if(!preview){
    branch=git(clone,['symbolic-ref','--short','-q','HEAD']).out
    if(!branch)throw new Refusal('wrong-branch','This checkout is not on a branch. Run the setup script again.')
  }
  if(preview&&basename(profile)!==previewFolder)throw Error('Review modes need the '+previewFolder+' folder')
  const review=preview?reviewPath(clone):null
  const cwd=review||clone
  const what=kind==='pr'?'PR #'+opts.pr:preview?'branch '+branch:'origin/'+branch
  const write=statusWriter(join(profile,'live-status.json'))
  const status={schema:1,updatedAt:null,
    build:{sha:null,short:null,mode:kind==='follow'?'branch':kind,...(opts.pr?{pr:opts.pr}:{branch}),
      checkout:review?'review-worktree':'clone',preview},
    server:{state:'stopped',since:null,exitCode:null},
    worker:{state:'unknown',lastOutcome:null,lastCheckAt:null},
    lastJob:null,vision:{joined:null},
    update:{lastAttemptAt:null,result:null,reason:null,message:null,from:null,to:null}}
  // Writes stay ordered, and callers that await save() see the file match the launcher state.
  let writes=Promise.resolve()
  const save=()=>{
    status.updatedAt=new Date().toISOString()
    const snapshot=structuredClone(status)
    writes=writes.then(()=>write(snapshot)).catch(()=>{warn('Could not write the status file.')})
    return writes
  }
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
      warn('Build '+short(running)+' stopped unexpectedly (exit code '+m.code+'). Still watching; it will be retried.')
    }
    void save()
  }})
  let running=null,lastStart=0,timer=null,closed=false,busy=false,halted=false,noticed=null
  async function target(){
    if(kind==='pr')return prTarget(clone,opts.pr,{getJson,url})
    const sha=fetchBranch(clone,branch,url)
    return {sha,...(preview?commitInfo(clone,sha):{})}
  }
  function buildEnv(sha){
    const label={sha,...(kind==='pr'?{pr:opts.pr}:{branch}),...(preview?{review:true}:{})}
    return {...env,KITCHEN_LIVE_BUILD:JSON.stringify(label)}
  }
  async function launch(){
    const sha=git(cwd,['rev-parse','HEAD']).out
    running=sha
    status.build.sha=sha
    status.build.short=short(sha)
    if(!await runner.stop()){
      status.server={state:'failed',since:new Date().toISOString(),exitCode:null}
      await save()
      warn('Port '+port+' is busy. Close any other Farm Kitchen window. Retrying in a few minutes.')
      lastStart=Date.now()
      return false
    }
    status.server={state:'starting',since:new Date().toISOString(),exitCode:null}
    await save()
    lastStart=Date.now()
    const r=await runner.start(cwd,buildEnv(sha),{timeoutMs:startTimeoutMs})
    if(r.ok){
      status.server={state:'running',since:new Date().toISOString(),exitCode:null}
      log((preview?'Preview running UNREVIEWED build ':'Live pilot running build ')+short(sha)+' ('+what+').')
    }else{
      if(runner.pid)await runner.stop()
      status.server={state:'failed',since:new Date().toISOString(),exitCode:Number.isInteger(r.code)?r.code:null}
      warn('Build '+short(sha)+' did not start ('+(r.reason==='exit'?'exit code '+r.code:r.reason)+'). '+
        (preview?'Retrying the same commit in a few minutes.':'Watching for a fix; retrying in a few minutes.')+
        (runner.lastError?'\nLast error:\n'+runner.lastError:''))
    }
    await save()
    return r.ok
  }
  // Review modes stop the preview when the PR closes, leaves the repo or is rewritten (#97 F8).
  async function halt(reason,message){
    halted=true
    Object.assign(status.update,{result:'refused',reason,message})
    warn(message+' The preview is stopped. Close this window.')
    await runner.stop()
    status.server={state:'stopped',since:new Date().toISOString(),exitCode:null}
    await save()
  }
  async function retryOrReport(){
    if(runner.state==='running')return
    if(Date.now()-lastStart>=retryMs){log('Retrying build '+short(running)+'...');await launch()}
    else warn('Build '+short(running)+' is not running. '+(preview?'':'Watching origin for a fix; ')+'next retry in about '+
      Math.ceil((retryMs-(Date.now()-lastStart))/60000)+' min.'+(runner.lastError?'\nLast error:\n'+runner.lastError:''))
  }
  async function check(){
    if(busy||closed||halted)return
    busy=true
    status.update.lastAttemptAt=new Date().toISOString()
    try{
      const t=await target()
      if(preview){
        // Never advance unattended: tell the person, keep running the confirmed commit.
        if(t.sha===running){Object.assign(status.update,{result:'current',reason:null,message:null,from:short(running),to:short(running)});await retryOrReport();return}
        if(!git(clone,['merge-base','--is-ancestor',running,t.sha]).ok)
          return await halt('not-fast-forward',what+' was rewritten (now '+short(t.sha)+').')
        const who=kind==='pr'?commitInfo(clone,t.sha).author:t.author
        Object.assign(status.update,{result:'pending-restart',reason:null,message:'New commit '+short(t.sha)+'. Restart to review and run it.',from:short(running),to:short(t.sha)})
        if(noticed!==t.sha){noticed=t.sha;log('New commit '+short(t.sha)+' by commit author (unverified) '+who+' on '+what+'. Still running the confirmed '+short(running)+'. Restart this window to review and run it.')}
        await retryOrReport()
        return
      }
      const r=advance(clone,t.sha,{attached:branch,label:what})
      Object.assign(status.update,{result:r.result,reason:null,message:null,from:short(r.from),to:short(r.to)})
      if(r.result==='updated'){
        await save()
        log('Update found: '+short(r.from)+' -> '+short(r.to)+'\n'+r.log)
        if(r.launcherChanged)log('The live launcher itself changed. Close this window and start it again to use the new launcher.')
        const end=Date.now()+busyWaitMs
        while(runner.worker==='busy'&&Date.now()<end&&!closed){log('Waiting for the current reader job to finish before restarting...');await sleep(5000)}
        if(!closed&&await launch())log('Now running '+short(r.to)+'. Changes:\n'+r.log)
      }else await retryOrReport()
    }catch(err){
      if(!(err instanceof Refusal))throw err
      if(preview&&['closed','fork','pr-missing','bad-sha'].includes(err.reason))return await halt(err.reason,err.message)
      Object.assign(status.update,{result:err.reason==='fetch-failed'||err.reason==='api-failed'?'failed':'refused',reason:err.reason,message:err.message})
      warn(err.message)
      if(runner.state!=='running'&&running)warn('Build '+short(running)+' is not running. Still watching.'+(runner.lastError?'\nLast error:\n'+runner.lastError:''))
    }finally{busy=false;await save()}
  }
  async function close(fast=false){
    if(closed)return
    closed=true
    clearInterval(timer)
    while(busy&&!fast)await sleep(100)
    await runner.stop(fast?1000:undefined)
    if(review)closeReview(clone,review)
    status.server={state:'stopped',since:new Date().toISOString(),exitCode:null}
    status.worker.state='unknown'
    await save()
  }

  log('Farm Kitchen live pilot: '+(preview?'reviewing '+what+' (separate review folder and '+previewFolder+' data).':'following '+branch+'. Checks GitHub every '+opts.interval+' s.')+' Ctrl+C stops.')
  status.update.lastAttemptAt=new Date().toISOString()
  try{
    if(preview){
      const t=await target()
      if(kind==='pr'&&t.draft&&!opts.allowDraft)throw new Refusal('draft','PR #'+opts.pr+' is a draft. Start with -AllowDraft to review it anyway. Nothing ran.')
      if(!await confirm({kind,pr:opts.pr,branch,...t}))throw new Refusal('not-confirmed','Not confirmed. Nothing ran.')
      openReview(clone,review,t.sha)
      // Accident guard: older code without the preview folder would use the real pilot data.
      const has=(file,text)=>{try{return readFileSync(join(review,'family',file),'utf8').includes(text)}catch{return false}}
      const supports=has('pilot.js',"'"+previewFolder+"'")&&has('desktop.mjs','previewFolder')
      if(!supports){
        closeReview(clone,review)
        throw new Refusal('no-preview-folder','This code predates the separate '+previewFolder+' data folder, so it would use your real pilot data. Merge intake/38-loopback-pilot into it first. Nothing ran.')
      }
      setTitle('UNREVIEWED CODE: '+what+' '+short(t.sha))
      // Only a confirmed preview may create the preview data folder or copy the phone address (#99).
      await preparePreview?.()
      Object.assign(status.update,{result:'updated',from:null,to:short(t.sha)})
      log('Confirmed. Running '+what+' at '+t.sha+'. New commits will not run until you restart and confirm again.')
    }else{
      setTitle('Farm Kitchen - Live Pilot ('+branch+')')
      const t=await target()
      const r=advance(clone,t.sha,{attached:branch,label:what})
      Object.assign(status.update,{result:r.result,from:short(r.from),to:short(r.to)})
      if(r.result==='updated')log('Updated '+short(r.from)+' -> '+short(r.to)+':\n'+r.log)
    }
  }catch(err){
    if(!(err instanceof Refusal))throw err
    Object.assign(status.update,{result:'refused',reason:err.reason,message:err.message})
    // A refused preview leaves no preview folder or status file behind (#99).
    if(preview)throw err
    await save()
    warn(err.message+' Starting the build already checked out.')
  }
  await launch()
  timer=setInterval(()=>{check().catch(err=>warn('Update check failed: '+err.message))},opts.interval*1000)
  return {check,get status(){return structuredClone(status)},runner,stop:()=>close(false),stopNow:()=>close(true)}
}
