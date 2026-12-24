import {execFileSync} from 'node:child_process'
import {constants,openSync,closeSync,writeFileSync,fsyncSync,lstatSync,mkdirSync,readdirSync,readFileSync,unlinkSync,fstatSync} from 'node:fs'
import {dirname,isAbsolute,join,resolve} from 'node:path'

export const PRIVATE_CAPTURE='Private capture storage required. Check ownership, access and links.'

const windows=process.platform==='win32'
const nofollow=constants.O_NOFOLLOW||0

function failPrivate(){
  throw Error(PRIVATE_CAPTURE)
}

function lstat(path){
  try{return lstatSync(path)}
  catch{failPrivate()}
}

function posixPrivate(stat,directory){
  if(stat.uid!==process.getuid())return false
  return (stat.mode&0o777)===(directory?0o700:0o600)
}

function checkNode(path,directory){
  const s=lstat(path)
  if(s.isSymbolicLink())failPrivate()
  if(directory?!s.isDirectory():!s.isFile()||s.nlink!==1)failPrivate()
  if(!windows&&!posixPrivate(s,directory))failPrivate()
}

function walkAncestors(path){
  for(let part=path;part!==dirname(part);part=dirname(part)){
    const s=lstatSync(part,{throwIfNoEntry:false})
    if(!s)continue
    if(s.isSymbolicLink()||!s.isDirectory())failPrivate()
  }
}

function windowsEnv(root,created='',checked=''){
  const env={
    KITCHEN_CAPTURE_ROOT:root,
    KITCHEN_NEW_CAPTURE:created,
    KITCHEN_CHECK_CAPTURE:checked
  }
  for(const key of ['SystemRoot','windir','TEMP','TMP','USERPROFILE','PATHEXT','ComSpec','SystemDrive','PATH','PSModulePath','ALLUSERSPROFILE']){
    if(process.env[key])env[key]=process.env[key]
  }
  return env
}

function windowsAccess(path,created='',checked=''){
  const script=readFileSync(new URL('./private-root.ps1',import.meta.url),'utf8')
  execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{
      env:windowsEnv(path,created,checked),timeout:30000,windowsHide:true,stdio:'ignore'
    })
}

function wrapPrivate(work){
  try{return work()}
  catch(err){
    if(err&&err.message===PRIVATE_CAPTURE)throw err
    failPrivate()
  }
}

// Never tighten a pre-existing folder on the operator's behalf. The caller
// must provision a dedicated root. A new root is private from creation.
export function privateRoot(directory){
  return wrapPrivate(()=>{
    if(!isAbsolute(directory))failPrivate()
    const path=resolve(directory)
    if(windows){
      if(!/^[a-z]:\\/i.test(path))failPrivate()
      windowsAccess(path)
    }else{
      walkAncestors(path)
      mkdirSync(path,{recursive:true,mode:0o700})
    }
    checkNode(path,true)
    for(const entry of readdirSync(path))checkNode(join(path,entry),false)
    return path
  })
}

export function assertPrivateFile(path){
  return wrapPrivate(()=>{
    if(!isAbsolute(path))failPrivate()
    const file=resolve(path)
    const root=dirname(file)
    if(windows)windowsAccess(root,'',file)
    else{
      checkNode(root,true)
      checkNode(file,false)
    }
  })
}

export function readPrivate(path){
  return wrapPrivate(()=>{
    assertPrivateFile(path)
    const fd=openSync(path,constants.O_RDONLY|nofollow)
    try{
      const st=fstatSync(fd)
      if(!st.isFile()||st.nlink!==1)failPrivate()
      if(!windows&&!posixPrivate(st,false))failPrivate()
      return readFileSync(fd)
    }finally{closeSync(fd)}
  })
}

function discardCreated(path,fd){
  if(fd!==undefined)try{closeSync(fd)}catch{}
  try{unlinkSync(path)}catch{}
}

// An elevated Windows process can create a file owned by the Administrators
// group. Pin the owner on our new, still-empty file before writing any bytes.
export function writePrivate(path,bytes){
  return wrapPrivate(()=>{
    let fd
    let created=false
    try{
      fd=openSync(path,'wx',0o600)
      created=true
      if(windows)windowsAccess(dirname(path),path)
      else{
        checkNode(dirname(path),true)
        const st=fstatSync(fd)
        if(!st.isFile()||st.nlink!==1||!posixPrivate(st,false))failPrivate()
      }
      writeFileSync(fd,bytes)
      fsyncSync(fd)
      closeSync(fd)
      fd=undefined
      if(windows)windowsAccess(dirname(path),'',path)
      else checkNode(path,false)
    }catch(err){
      if(created)discardCreated(path,fd)
      else if(fd!==undefined)try{closeSync(fd)}catch{}
      throw err
    }
  })
}
