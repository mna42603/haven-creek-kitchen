import {execFileSync} from 'node:child_process'
import {openSync,closeSync,writeFileSync,fsyncSync,lstatSync,mkdirSync,readdirSync,readFileSync} from 'node:fs'
import {dirname,isAbsolute,join,resolve} from 'node:path'

function checkNode(path,directory){
  const s=lstatSync(path)
  if(directory?!s.isDirectory():!s.isFile()||s.nlink!==1)throw Error()
  if(process.platform!=='win32'&&(s.uid!==process.getuid()||(s.mode&0o077)))throw Error()
}

// Never tighten a pre-existing folder on the operator's behalf. The caller
// must provision a dedicated root. A new root is private from creation.
export function privateRoot(directory){
  try{
    if(!isAbsolute(directory))throw Error()
    const path=resolve(directory)
    if(process.platform==='win32'){
      if(!/^[a-z]:\\/i.test(path))throw Error()
      windowsAccess(path)
    }else{
      for(let part=path;part!==dirname(part);part=dirname(part)){
        const s=lstatSync(part,{throwIfNoEntry:false})
        if(s&&!s.isDirectory())throw Error()
      }
      mkdirSync(path,{recursive:true,mode:0o700})
    }
    checkNode(path,true)
    for(const entry of readdirSync(path))checkNode(join(path,entry),false)
    return path
  }catch{throw Error('Private capture storage required. Check ownership, access and links.')}
}

function windowsAccess(path,file=''){
  const script=readFileSync(new URL('./private-root.ps1',import.meta.url),'utf8')
  execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,KITCHEN_CAPTURE_ROOT:path,KITCHEN_NEW_CAPTURE:file},timeout:30000,windowsHide:true,stdio:'ignore'
    })
}

// An elevated Windows process can create a file owned by the Administrators
// group. Pin the owner on our new, still-empty file before writing any bytes.
export function writePrivate(path,bytes){
  const fd=openSync(path,'wx',0o600)
  try{
    if(process.platform==='win32')windowsAccess(dirname(path),path)
    writeFileSync(fd,bytes)
    fsyncSync(fd)
  }finally{closeSync(fd)}
}
