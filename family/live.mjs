// Live pilot launcher (#96): Start-Farm-Kitchen-Live.cmd runs this from the setup clone.
// It follows the pilot branch (or one same-repo PR or branch), fast-forwards only, and restarts
// the desktop pilot in this console. Status: live-status.json in the DesktopPilot-v3 profile.
import {mkdirSync,realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {git,isRepoOrigin,parseArgs,Refusal,runLive} from './live-core.mjs'
import {pilotBase} from './pilot.js'

function fail(message){
  console.error(message)
  process.exit(1)
}
let opts
try{opts=parseArgs(process.argv.slice(2))}catch(err){fail(err.message)}
const clone=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
if(!isRepoOrigin(git(clone,['remote','get-url','origin']).out))
  fail('This folder is not a clone of github.com/mna42603/haven-creek-kitchen. Run Setup-Farm-Kitchen-Live.ps1 first.')
const base=pilotBase({home:homedir()})
if(!base||!isAbsolute(base)||base.startsWith('\\\\'))fail('Local profile directory required')
const profile=join(base,'FarmKitchen','DesktopPilot-v3')
mkdirSync(profile,{recursive:true,mode:0o700})
let live
try{live=await runLive({clone,opts,profile})}
catch(err){fail(err instanceof Refusal?err.message:'Live pilot could not start: '+err.message)}
let stopping=false
async function shutdown(){
  if(stopping)return
  stopping=true
  console.log('Stopping the live pilot...')
  await live.stop()
  console.log('Stopped. The port is free'+(opts.pr||opts.branch?' and the review folder is removed.':'.'))
  process.exit(0)
}
for(const signal of ['SIGINT','SIGTERM','SIGHUP',...(process.platform==='win32'?['SIGBREAK']:[])])process.on(signal,shutdown)
