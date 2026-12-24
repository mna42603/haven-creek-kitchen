// Pilot data folders: DesktopPilot-v3 and DesktopPilot-v3-preview (#102).
// On Windows, Node ignores the 0o700 mode, so a new folder would inherit whatever its parent
// grants. A missing folder is created with explicit owner-only permissions instead (pilot-folder.ps1):
// inheritance off, full control for the current user, SYSTEM and Administrators only.
// An existing folder is never changed: extra entries are reported as one warning line with
// counts and kinds only, never account names, SIDs or paths. Fixing one stays a manual step.
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'

export function runPowerShell(env){
  const script=readFileSync(new URL('./pilot-folder.ps1',import.meta.url),'utf8')
  return execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,...env},timeout:30000,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']
    })
}

const kinds=[
  ['everyone','Everyone or Authenticated Users'],
  ['capability','app or sandbox capability'],
  ['builtin','other built-in group'],
  ['account','other account or group'],
  ['other','other'],
]
const count=(report,key)=>Number.isSafeInteger(report?.[key])&&report[key]>0?report[key]:0

// Warning lines for a folder report. Only the folder's own name is shown, never its full path.
export function folderWarnings(name,report){
  const lines=[]
  const tail=' The app does not change existing folders; fixing one is a manual step for the owner.'
  if(report?.link===true)lines.push('Warning: '+name+' is a link or junction.'+tail)
  if(report?.ownerOk===false)lines.push('Warning: '+name+' is owned by another account.'+tail)
  const parts=kinds.map(([key,label])=>[count(report,key),label]).filter(([n])=>n)
    .map(([n,label])=>n+' '+label+(n===1?' entry':' entries'))
  if(parts.length)lines.push('Warning: '+name+' gives access beyond you, SYSTEM and Administrators ('+parts.join(', ')+').'+tail)
  return lines
}

// Creates the folder if missing (owner-only on Windows) and, when check is on, warns about
// extra entries on Windows. Returns the report on Windows, or null.
export function ensurePilotFolder(path,{platform=process.platform,powershell=runPowerShell,warn=console.error,check=true}={}){
  if(platform!=='win32'){
    mkdirSync(path,{recursive:true,mode:0o700})
    return null
  }
  const name=basename(path)
  if(!check&&existsSync(path))return null
  mkdirSync(dirname(path),{recursive:true})
  let report
  try{
    report=JSON.parse(powershell({KITCHEN_PILOT_FOLDER:path}))
    if(!report||typeof report!=='object')throw Error()
  }catch{
    // A folder that could not be created owner-only is never created another way.
    if(!existsSync(path))throw Error('Could not create '+name+' with owner-only permissions. Nothing was started.')
    if(check)warn('Warning: could not check the permissions on '+name+'.')
    return null
  }
  if(check)for(const line of folderWarnings(name,report))warn(line)
  return report
}
