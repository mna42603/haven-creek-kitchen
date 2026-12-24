import {randomBytes} from 'node:crypto'
import {createInterface} from 'node:readline'
import {spawn} from 'node:child_process'
import {existsSync,mkdirSync,realpathSync,writeSync} from 'node:fs'
import {originFromFile} from './carry-over.mjs'
import {homedir} from 'node:os'
import {join,isAbsolute,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {kitchen} from './server.js'
import {ensurePilotFolder} from './pilot-folder.mjs'
import {loadDesktopAuth,startupLines} from './local-auth.mjs'
import {autoReader,buildLabel,loopbackOrigin,pilotBase,previewFolder,publicOrigin,sessionVersion} from './pilot.js'

// This entry point is separate from start.js and the service image.
// The only private sign-in file it reads is local-auth.json in the pilot data folder, and only outside review builds.
const usage='Use --pilot only for synthetic local tests.'
const flags=new Set()
let originFlag,intervalFlag
for(let i=2;i<process.argv.length;i++){
  const a=process.argv[i]
  if(a==='--origin'||a.startsWith('--origin=')){
    if(originFlag!==undefined)throw Error('Give --origin once.')
    originFlag=a==='--origin'?process.argv[++i]:a.slice(9)
    if(!originFlag)throw Error('--origin needs a URL like https://pilot.example.invalid:8449')
  }else if(a.startsWith('--read-interval=')){
    if(intervalFlag!==undefined)throw Error('Give --read-interval once.')
    intervalFlag=a.slice(16)
  }else if(['--pilot','--reader','--native-pdf','--open','--auto-read','--origin-file'].includes(a))flags.add(a)
  else throw Error(usage)
}
if(!flags.has('--pilot'))throw Error(usage)
const reader=flags.has('--reader')
const auto=flags.has('--auto-read')
if(auto&&!reader)throw Error('--auto-read needs --reader.')
if(intervalFlag!==undefined&&(!auto||!/^[1-9]\d{0,2}$/.test(intervalFlag)||+intervalFlag>300))
  throw Error('--read-interval needs --auto-read and whole seconds from 1 to 300.')
const interval=(+intervalFlag||5)*1000
const build=buildLabel(process.env.KITCHEN_LIVE_BUILD)
// Started by the live launcher (family/live.mjs): report state over IPC and stop when asked
// or when the launcher goes away, so a restart never leaves this process or the reader behind.
const supervised=typeof process.send==='function'
const report=message=>{if(supervised&&process.connected)try{process.send(message)}catch{}}
const workerToken=reader?randomBytes(32).toString('hex'):undefined
const host='127.0.0.1'
const port=43810
const windows=process.platform==='win32'
const base=pilotBase({home:homedir()})
if(!base||!isAbsolute(base)||base.startsWith('\\\\'))throw Error('Local profile directory required')
const repo=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
process.umask(0o077)
// v3: owner-only capture storage (#70) refuses the older DesktopPilot-v2 captures folder.
// A review build from the live launcher uses DesktopPilot-v3-preview and never touches the real data.
const directory=join(base,'FarmKitchen',build?.review?previewFolder:'DesktopPilot-v3')
// Owner-only on Windows when created; extra entries on an existing folder are only warned about (#102).
ensurePilotFolder(directory)
const folder=realpathSync(directory)
const python=windows?join(base,'HavenCreekWorker','venv','Scripts','python.exe'):'python3'
if(reader&&windows&&!existsSync(python))throw Error('Install the desktop worker with worker/setup/setup-windows.ps1 first.')
const rel=relative(repo,folder)
if(folder.startsWith('\\\\')||(!isAbsolute(rel)&&!rel.startsWith('..'+sep)))throw Error('Choose a local profile outside the site')
// Opt-in phone origin, for example a tailnet-only HTTPS proxy to this loopback port.
// Keep the private hostname out of the repository: pass it here, in the environment,
// or in public-origin.txt inside the local profile folder above.
const originFile=join(folder,'public-origin.txt')
// One-time carry-over of the phone address from DesktopPilot-v2. The old folder is only read.
const legacyOriginFile=join(base,'FarmKitchen','DesktopPilot-v2','public-origin.txt')
// The carry-over itself, with its race checks, is in carry-over.mjs (#91, #108, #111).
// Catch here so a refusal is one generic line on stderr, never an uncaught stack with a local path (#91).
const originFileFallback='The phone origin could not be carried over from DesktopPilot-v2. Put the phone origin in public-origin.txt in the local profile folder first.'
function originFileText(){
  try{return originFromFile({originFile,legacyFile:legacyOriginFile,review:!!build?.review})}
  catch(e){
    const raw=e instanceof Error?e.message:''
    const message=raw&&!raw.includes('\n')&&!/[\\/]/.test(raw)?raw:originFileFallback
    writeSync(2,message+'\n')
    process.exit(1)
  }
}
const sources=[
  originFlag,
  process.env.KITCHEN_PILOT_ORIGIN||undefined,
  flags.has('--origin-file')?originFileText():undefined
].filter(s=>s!==undefined)
if(sources.length>1)throw Error('Choose one origin: --origin, --origin-file or KITCHEN_PILOT_ORIGIN.')
const phone=sources.length?publicOrigin(sources[0]):null
const origin=phone||loopbackOrigin
// Optional local-auth.json in this folder. Review builds stay synthetic and never read it.
// A missing file keeps the synthetic accounts and the console PIN. KITCHEN_CONFIG is not read.
// An existing pilot.sqlite is opened as-is and is never deleted or replaced here.
let auth
try{auth=await loadDesktopAuth({file:join(folder,'local-auth.json'),review:!!build?.review})}
catch(e){
  // Write the generic line before exiting. console.error can stay buffered on a pipe.
  writeSync(2,(e&&e.kitchenAuth?e.message:'Desktop pilot could not start.')+'\n')
  process.exit(1)
}
const app=kitchen({
  origin,workerOrigin:phone?loopbackOrigin:undefined,pilot:true,persistSessions:sessionVersion,build,
  onJobResult:summary=>report({type:'job',...summary}),users:auth.users,workerToken,groups:auth.groups,
  database:join(folder,'pilot.sqlite'),captureDirectory:join(folder,'captures'),
  enableReviews:true,enablePublication:true,
  send:auth.send,pinSms:auth.pinSms,smsEnabled:auth.smsEnabled===true,smsAllowlist:auth.smsAllowlist,smsCaps:auth.smsCaps
})
app.on('error',err=>{
  console.error(err.code==='EADDRINUSE'?'Port 43810 is busy. Leave the existing service alone and close this window.':'Desktop pilot could not start.')
  process.exitCode=1
  process.exit(1)
})
// Keep the token in the child environment. Never put it in argv, a file or the console.
// The worker always uses loopback, even when browsers use the phone origin.
let child,input,loop,stopping=false
function readOne(){
  return new Promise(resolve=>{
    if(stopping||child)return resolve('busy')
    if(!auto)console.log('Checking for one request...')
    report({type:'worker',state:'busy'})
    let output='',done=false
    const finish=outcome=>{
      if(done)return
      done=true
      child=null
      report({type:'worker',state:'idle',outcome})
      if(stopping)return resolve('idle')
      if(outcome==='result')console.log('Worker replied. Reopen the saved scan to check its status.')
      else if(outcome==='idle'&&!auto)console.log('No queued request. Submit a scan first.')
      else if(outcome==='error')console.error(auto?'Reader did not finish. Retrying later.':'Reader did not finish. Check the local installation and retry after the lease expires.')
      resolve(outcome)
    }
    child=spawn(python,['-E','-s','-m','hck_worker','once'],{
      cwd:join(repo,'worker'),stdio:['ignore','pipe','inherit'],
      env:{...process.env,HCK_SERVER_URL:loopbackOrigin,HCK_WORKER_TOKEN:workerToken,
        HCK_STATE_DIR:join(folder,'worker-state'),PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK:'True',
        HCK_ENGINES:flags.has('--native-pdf')?'':'paddle,ollama'}
    })
    child.stdout.on('data',s=>{output=(output+s).slice(-256)})
    child.on('error',()=>{console.error('Could not start the local Python worker.');finish('error')})
    child.once('close',code=>{
      const status=output.trim().split(/\r?\n/).at(-1)
      finish(code===0&&status==='result:200'?'result':code===0&&status==='idle'?'idle':'error')
    })
  })
}
app.listen(port,host,()=>{
  for(const line of startupLines({email:auth.email,origin,phone}))console.log(line)
  report({type:'ready',reader,auto})
  if(reader){
    input=createInterface({input:process.stdin})
    input.on('SIGINT',stop)
    if(auto){
      loop=autoReader({run:readOne,interval})
      console.log('Reader enabled. Checking for queued requests every '+interval/1000+' seconds, one at a time.')
      input.on('line',()=>loop.poke())
      loop.start()
    }else{
      console.log('Reader enabled. After requesting a private read, press Enter here for one job.')
      input.on('line',readOne)
    }
  }
  if(windows&&flags.has('--open')){
    const browser=spawn(join(process.env.SystemRoot,'explorer.exe'),[origin],{stdio:'ignore'})
    browser.on('error',()=>console.log('Open the address above in your browser.'))
    browser.unref()
  }
})
function stop(){
  if(stopping)return
  stopping=true
  input?.close()
  loop?.stop()
  child?.kill()
  app.close()
  app.closeAllConnections()
  if(supervised&&process.connected)process.disconnect()
  // Never linger after a stop request; the port must be free for the next build.
  setTimeout(()=>process.exit(0),5000).unref()
}
if(supervised){
  process.on('message',message=>{if(message&&message.type==='stop')stop()})
  process.once('disconnect',stop)
}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop)
