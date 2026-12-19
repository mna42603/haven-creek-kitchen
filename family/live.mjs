// Live pilot launcher (#96): Start-Farm-Kitchen-Live.cmd runs this from the setup clone.
// Follow mode tracks the pilot branch, fast-forward only, and restarts the desktop pilot in this
// console. -PR <n> and -Branch <name> run one confirmed, unreviewed commit from a separate folder
// with separate preview data. Status: live-status.json in the data folder in use.
import {realpathSync} from 'node:fs'
import {ensurePilotFolder} from './pilot-folder.mjs'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {git,isRepoOrigin,parseArgs,previewFolder,Refusal,resolveTool,reviewPath,runLive,seedPreviewOrigin,useGit} from './live-core.mjs'
import {pilotBase} from './pilot.js'

function fail(message){
  console.error(message)
  process.exit(1)
}
let opts
try{opts=parseArgs(process.argv.slice(2))}catch(err){fail(err.message)}
const clone=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
// Resolve git to an absolute path outside this checkout and its review folder (#97 F6).
const windows=process.platform==='win32'
const gitPath=resolveTool('git',{exclude:[clone,reviewPath(clone)],
  known:windows?[process.env.ProgramFiles&&join(process.env.ProgramFiles,'Git','cmd')].filter(Boolean):['/usr/bin','/usr/local/bin']})
if(!gitPath)fail('Git for Windows is needed (git.exe on PATH or in Program Files). Nothing was installed or changed.')
useGit(gitPath)
if(!isRepoOrigin(git(clone,['remote','get-url','origin']).out))
  fail('This folder is not a clone of github.com/mna42603/haven-creek-kitchen. Run Setup-Farm-Kitchen-Live.ps1 first.')
const base=pilotBase({home:homedir()})
if(!base||!isAbsolute(base)||base.startsWith('\\\\'))fail('Local profile directory required')
const real=join(base,'FarmKitchen','DesktopPilot-v3')
const preview=!!(opts.pr||opts.branch)
const profile=preview?join(base,'FarmKitchen',previewFolder):real
// Preview data is created only after the draft check and the confirm, inside runLive (#99).
// Created owner-only on Windows (#102). The pilot itself checks the folder at start.
if(!preview)ensurePilotFolder(profile,{check:false})
const preparePreview=()=>{
  ensurePilotFolder(profile,{check:false})
  if(seedPreviewOrigin(real,profile))
    console.log('Copied the phone address into '+previewFolder+'. Your real pilot data is not used in preview.')
}
let live
try{live=await runLive({clone,opts,profile,preparePreview:preview?preparePreview:null})}
catch(err){fail(err instanceof Refusal?err.message:'Live pilot could not start: '+err.message)}
let stopping=false
async function shutdown(signal){
  if(stopping)return
  stopping=true
  console.log('Stopping the live pilot...')
  // Closing the window leaves about 5 seconds, so skip the long grace period then (#97 F10).
  await (signal==='SIGHUP'||signal==='SIGBREAK'?live.stopNow():live.stop())
  console.log('Stopped. The port is free'+(preview?' and the review folder is removed.':'.'))
  process.exit(0)
}
for(const signal of ['SIGINT','SIGTERM','SIGHUP',...(windows?['SIGBREAK']:[])])process.on(signal,()=>shutdown(signal))
