// One-time carry-over of the phone address from DesktopPilot-v2 into the v3 profile (#91, #108, #111).
// The old folder is only read. The file system is passed in so the race checks can be tested.
//
// What is accepted on purpose (#111 F3): a v2 file with more than one hard link, and a v2 or v3
// folder reached through a symlinked or junction parent. Both need the same user (or an admin)
// to set up, and the carry-over only reads the v2 file: one handle, opened without following a
// final link, capped at 1024 bytes, checked as a regular file that is still the one lstat saw,
// and validated as a phone origin before anything is written. The v3 file is created
// exclusively and owner-only, so nothing is ever written through a link.
import * as nodeFs from 'node:fs'
import {publicOrigin} from './pilot.js'

const fix=' Put the phone origin in public-origin.txt in the local profile folder first.'
export const legacyMessage='The DesktopPilot-v2 public-origin.txt is not a small plain file.'+fix

// The file opened is the one lstat saw: same device, inode, size, and change and modify times.
// Checked on every platform, not only where O_NOFOLLOW is missing (#111 F1). The times catch a
// same-size replacement on a file system that hands the old inode number straight to a new file.
function sameFile(a,b){
  return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs
}

// Reads the v2 file through one handle: opened without following a link and without blocking
// where the platform supports it, checked with fstat on that handle, and read from the same
// handle with a cap (#91). Returns null when there is no v2 file.
export function readLegacyOrigin(file,fs=nodeFs){
  const noFollow=nodeFs.constants.O_NOFOLLOW||0
  // A named pipe swapped in after the lstat would block a plain open forever. With O_NONBLOCK
  // the open returns at once and the fstat check below refuses it (#111 F4). Windows has neither flag.
  const noBlock=nodeFs.constants.O_NONBLOCK||0
  let before
  try{before=fs.lstatSync(file,{throwIfNoEntry:false})}
  catch{throw Error('The DesktopPilot-v2 public-origin.txt could not be checked.'+fix)}
  if(!before)return null
  if(before.isSymbolicLink()||!before.isFile())throw Error(legacyMessage)
  let fd
  try{fd=fs.openSync(file,nodeFs.constants.O_RDONLY|noFollow|noBlock)}
  catch(e){
    if(e.code==='ENOENT')return null
    if(e.code==='ELOOP')throw Error(legacyMessage)
    throw Error('The DesktopPilot-v2 public-origin.txt could not be read.'+fix)
  }
  try{
    const st=fs.fstatSync(fd)
    if(!st.isFile()||st.size>1024)throw Error(legacyMessage)
    if(!sameFile(before,st))throw Error(legacyMessage)
    const buf=Buffer.alloc(1025)
    let n=0
    while(n<buf.length){
      const got=fs.readSync(fd,buf,n,buf.length-n,n)
      if(!got)break
      n+=got
    }
    if(n>1024)throw Error(legacyMessage)
    return buf.subarray(0,n)
  }finally{fs.closeSync(fd)}
}

// Copies the v2 value into originFile once, when originFile does not exist yet (not even as a link).
export function carryOver({originFile,legacyFile,fs=nodeFs,log=console.log}){
  if(fs.lstatSync(originFile,{throwIfNoEntry:false}))return
  const bytes=readLegacyOrigin(legacyFile,fs)
  if(bytes===null)return
  // Validate before writing, so an invalid v2 value is never copied into v3 (#91).
  const text=bytes.toString('utf8').replace(/^\uFEFF/,'').trim()
  if(/[\r\n]/.test(text))throw Error('The DesktopPilot-v2 public-origin.txt has more than one line.'+fix)
  try{publicOrigin(text)}
  catch{throw Error('The DesktopPilot-v2 public-origin.txt is not a valid phone origin.'+fix)}
  try{fs.writeFileSync(originFile,bytes,{flag:'wx',mode:0o600})}
  catch(e){
    // Another start created the v3 file first: keep it. Any other error stays generic, with no path.
    if(e.code==='EEXIST')return
    throw Error('The phone origin could not be copied from DesktopPilot-v2.'+fix)
  }
  log('Copied public-origin.txt from DesktopPilot-v2. That folder is left unchanged.')
}

// Returns the phone origin text from originFile, carrying it over from v2 first when needed.
// A review build never carries over. Errors are one generic line, never a raw error with a path (#91).
export function originFromFile({originFile,legacyFile,review=false,fs=nodeFs,log=console.log}){
  try{if(!review)carryOver({originFile,legacyFile,fs,log})}
  catch(e){
    if(e instanceof Error&&!e.code&&/public-origin|phone origin/.test(e.message))throw e
    throw Error('The phone origin could not be carried over from DesktopPilot-v2.'+fix)
  }
  try{return fs.readFileSync(originFile,'utf8').replace(/^\uFEFF/,'').trim()}
  catch{throw Error('Put the phone origin in public-origin.txt in the local profile folder first.')}
}
