import {spawn} from 'node:child_process'
import {mkdirSync,realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,isAbsolute,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {kitchen} from './server.js'

const host='127.0.0.1'
const port=43810
const origin='http://'+host+':'+port
const windows=process.platform==='win32'
const base=windows?process.env.LOCALAPPDATA:join(homedir(),'.local','share')
if(!base||!isAbsolute(base)||base.startsWith('\\\\'))throw Error('Local profile directory required')
const repo=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
process.umask(0o077)
const directory=join(base,'FarmKitchen','DesktopPilot-v1')
mkdirSync(directory,{recursive:true,mode:0o700})
const folder=realpathSync(directory)
const rel=relative(repo,folder)
if(folder.startsWith('\\\\')||(!isAbsolute(rel)&&!rel.startsWith('..'+sep)))throw Error('Choose a local profile outside the site')
const users=['owner','reviewer','neighbor'].map(id=>({
  id,name:id[0].toUpperCase()+id.slice(1),admin:id==='owner',email:id+'@example.invalid'
}))
// Never load production config, SMTP credentials, or a remote worker token.
const app=kitchen({
  origin,users,groups:[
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
app.listen(port,host,()=>{
  console.log('Farm Kitchen desktop test only. Use sample data. No email is sent.')
  console.log(origin)
  console.log('Sign in as owner@example.invalid and read the PIN here.')
  console.log('Keep this window open. Ctrl+C stops the pilot.')
  if(windows&&process.argv.includes('--open')){
    const browser=spawn(join(process.env.SystemRoot,'explorer.exe'),[origin],{stdio:'ignore'})
    browser.on('error',()=>console.log('Open the local address above in your browser.'))
    browser.unref()
  }
})
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close())
