import {randomBytes} from 'node:crypto'
import {createInterface} from 'node:readline'
import {spawn} from 'node:child_process'
import {existsSync,mkdirSync,realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,isAbsolute,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {kitchen} from './server.js'

// This entry point is separate from start.js, the service image and private config.
const args=process.argv.slice(2)
if(!args.includes('--pilot')||args.some(a=>!['--pilot','--reader','--native-pdf','--open'].includes(a)))
  throw Error('Use --pilot only for synthetic local tests.')
const reader=args.includes('--reader')
const workerToken=reader?randomBytes(32).toString('hex'):undefined
const host='127.0.0.1'
const port=43810
const origin='http://'+host+':'+port
const windows=process.platform==='win32'
const base=windows?process.env.LOCALAPPDATA:join(homedir(),'.local','share')
if(!base||!isAbsolute(base)||base.startsWith('\\\\'))throw Error('Local profile directory required')
const repo=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
process.umask(0o077)
const directory=join(base,'FarmKitchen','DesktopPilot-v2')
mkdirSync(directory,{recursive:true,mode:0o700})
const folder=realpathSync(directory)
const python=windows?join(base,'HavenCreekWorker','venv','Scripts','python.exe'):'python3'
if(reader&&windows&&!existsSync(python))throw Error('Install the desktop worker with worker/setup/setup-windows.ps1 first.')
const rel=relative(repo,folder)
if(folder.startsWith('\\\\')||(!isAbsolute(rel)&&!rel.startsWith('..'+sep)))throw Error('Choose a local profile outside the site')
const users=['owner','reviewer','neighbor'].map(id=>({
  id,name:id[0].toUpperCase()+id.slice(1),admin:id==='owner',email:id+'@example.invalid'
}))
// Never load production config, SMTP credentials, or a remote worker token.
const app=kitchen({enableReviews:true,enablePublication:true,
  origin,users,workerToken,groups:[
    {id:'demo',name:'Test Kitchen',members:['owner','reviewer']},
    {id:'second',name:'Second Kitchen',members:['neighbor']}
  ],
  database:join(folder,'pilot.sqlite'),captureDirectory:join(folder,'captures'),
  send:async (email,code)=>console.log('Local sign-in for '+email+'   PIN '+code)
})
app.on('error',err=>{
  console.error(err.code==='EADDRINUSE'?'Port 43810 is busy. Leave the existing service alone and close this window.':'Desktop pilot could not start.')
  process.exitCode=1
  process.exit(1)
})
// Keep the token in the child environment. Never put it in argv, a file or the console.
let child,input,stopping=false
function readOne(){
  if(stopping||child)return
  console.log('Checking for one request...')
  child=spawn(python,['-E','-s','-m','hck_worker','once'],{
    cwd:join(repo,'worker'),stdio:['ignore','pipe','ignore'],
    env:{...process.env,HCK_SERVER_URL:origin,HCK_WORKER_TOKEN:workerToken,
      HCK_STATE_DIR:join(folder,'worker-state'),PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK:'True',
      HCK_ENGINES:args.includes('--native-pdf')?'':'paddle'}
  })
  let output=''
  child.stdout.on('data',s=>{output=(output+s).slice(-256)})
  child.on('error',()=>console.error('Could not start the local Python worker.'))
  child.once('close',code=>{
    child=null
    if(stopping)return
    const status=output.trim().split(/\r?\n/).at(-1)
    if(code===0&&status==='result:200')console.log('Worker replied. Reopen the saved scan to check its status.')
    else if(code===0&&status==='idle')console.log('No queued request. Submit a scan first.')
    else console.error('Reader did not finish. Check the local installation and retry after the lease expires.')
  })
}
app.listen(port,host,()=>{
  console.log('Farm Kitchen desktop test only. Use sample data. No email is sent.')
  console.log(origin)
  console.log('Sign in as owner@example.invalid and read the PIN here.')
  console.log('Keep this window open. Ctrl+C stops the pilot.')
  if(reader){
    console.log('Reader enabled. After requesting a private read, press Enter here for one job.')
    input=createInterface({input:process.stdin})
    input.on('line',readOne)
    input.on('SIGINT',stop)
  }
  if(windows&&args.includes('--open')){
    const browser=spawn(join(process.env.SystemRoot,'explorer.exe'),[origin],{stdio:'ignore'})
    browser.on('error',()=>console.log('Open the local address above in your browser.'))
    browser.unref()
  }
})
function stop(){
  if(stopping)return
  stopping=true
  input?.close()
  child?.kill()
  app.close()
}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop)
