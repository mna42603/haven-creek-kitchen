// Opt-in private sign-in for the desktop pilot. local-auth.json lives in the pilot data
// folder, outside git. Review builds never read it. A missing file keeps the synthetic
// roster and the console PIN, and does not load nodemailer.
//
// The file is opened once, without following a link and without blocking where the
// platform supports it, then checked with fstat on that handle (#91, #108, #111).
// Group and other access is refused on POSIX. Extra hard links are refused: another
// name would expose the same secret (the phone-origin carry-over still allows them).
// On Windows a link, another owner, or Everyone, account, or capability access refuses startup.
// Built-in and other entries are only a count, never an account name or SID (#102).
// Errors stay generic: no profile path, address, or mail secret. This module does not
// open, delete, or replace pilot.sqlite.
import {execFileSync} from 'node:child_process'
import * as nodeFs from 'node:fs'
import {join} from 'node:path'
import {loopbackOrigin} from './pilot.js'
import {pinMail} from './pin-mail.js'
import {normalizePhone} from './pin-delivery.js'
import {createRustybeePinSms,rustybeeApiKey,rustybeeBaseUrl,rustybeeDeviceId} from './rustybee.js'
import {normalizeAllowlist,normalizeSmsCaps,resolveSmsAllowlist,smsEnabledFlag} from './pin-delivery.js'

export const maxAuthBytes=64*1024
export const authMessages={
  file:'Local sign-in settings are not a small private file. Nothing was started.',
  access:'Local sign-in settings allow access by other accounts. Nothing was started.',
  unreadable:'Local sign-in settings could not be read. Nothing was started.',
  invalid:'Local sign-in settings are not valid. Nothing was started.',
  mail:'Email sign-in needs the nodemailer package. Nothing was started.',
  verify:'Email sign-in could not be checked. Nothing was started.',
}
const blockedSmtp=['transport','sendmail','streamTransport','jsonTransport','direct','url','path','debug','logger','transactionLog','send','json','stream']
const smtpKeys=new Set(['host','port','secure','auth','tls','name','connectionTimeout','greetingTimeout','socketTimeout','authMethod','requireTLS','ignoreTLS','disableFileAccess','disableUrlAccess','pool','maxConnections','maxMessages'])
const tlsKeys=new Set(['rejectUnauthorized','servername','minVersion','maxVersion'])
const tlsVersions=new Set(['TLSv1.2','TLSv1.3'])
const emailRe=/^[a-z0-9_+.'-]+@[a-z0-9.-]+\.[a-z]{2,}$/
const idRe=/^[a-z0-9_-]{1,64}$/

export const syntheticUsers=['owner','reviewer','neighbor'].map(id=>({
  id,name:id[0].toUpperCase()+id.slice(1),admin:id==='owner',email:id+'@example.invalid'
}))
export const syntheticGroups=[
  {id:'demo',name:'Test Kitchen',members:['owner','reviewer']},
  {id:'second',name:'Second Kitchen',members:['neighbor']}
]

const warnCheck='Warning: could not check the permissions on local-auth.json.'
const count=(report,key)=>Number.isSafeInteger(report?.[key])&&report[key]>0?report[key]:0

function refusal(message){
  const e=new Error(message)
  e.kitchenAuth=true
  return e
}
function sameFile(a,b){
  return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs
}
function isPlain(v){
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype
}
function clean(v,max){
  return typeof v==='string'&&v.length>=1&&v.length<=max&&v===v.trim()&&!/[\u0000-\u001f]/.test(v)
}
function normEmail(v){
  if(!clean(v,254))return null
  const n=v.toLowerCase()
  return emailRe.test(n)?n:null
}
// An address, or a display name plus an address, safe to put in a mail header.
function sender(v){
  if(!clean(v,320)||!v.includes('@'))return null
  const m=v.match(/^(.*) <([^<>]+)>$/)
  // A comma, semicolon, or quote would let the mail parser split one header into several addresses.
  if(m)return m[1]&&!/[<>,"';]/.test(m[1])&&normEmail(m[2])?v:null
  if(/[<>]/.test(v))return null
  return normEmail(v)?v:null
}
function hostName(v){
  if(!clean(v,253))return null
  if(/[:/@\\\s]/.test(v))return null
  return v
}
function integer(v,min,max){
  return Number.isInteger(v)&&v>=min&&v<=max
}

function syntheticSignIn(){
  return {
    email:false,
    users:syntheticUsers.map(u=>({...u})),
    groups:syntheticGroups.map(g=>({id:g.id,name:g.name,members:[...g.members]})),
    async send(email,code){console.log('Local sign-in for '+email+'   PIN '+code)},
  }
}

export function startupLines({email,origin,phone}){
  const lines=[email
    ?'Farm Kitchen desktop pilot. Email sign-in is enabled.'
    :'Farm Kitchen desktop test only. Use sample data. No email is sent.',
    origin]
  if(phone)lines.push('Phone mode: browsers must use the address above. '+loopbackOrigin+' only serves the local reader.')
  if(!email)lines.push('Sign in as owner@example.invalid and read the PIN here.')
  lines.push('Keep this window open. Ctrl+C stops the pilot.')
  return lines
}

// A normal user-owned file under the pilot folder has only the user, SYSTEM, and Administrators:
// link is false, ownerOk is true, and everyone, account, and capability are 0. Those are refused.
// Built-in groups and other entries stay warnings. A check that cannot run is also only a warning.
export function windowsAuthRefusal(report){
  if(report?.link===true)return authMessages.file
  if(report?.ownerOk===false||count(report,'everyone')||count(report,'account')||count(report,'capability'))return authMessages.access
  return null
}

// Warning lines for the Windows entries that do not refuse startup. Never a path, SID, or account.
export function authFileWarnings(report){
  const lines=[]
  const tail=' The app does not change this file; fixing access is a manual step for the owner.'
  const parts=[['builtin','other built-in group'],['other','other']].map(([key,label])=>[count(report,key),label]).filter(([n])=>n)
    .map(([n,label])=>n+' '+label+(n===1?' entry':' entries'))
  if(parts.length)lines.push('Warning: local-auth.json gives access beyond you, SYSTEM and Administrators ('+parts.join(', ')+').'+tail)
  return lines
}

export function runAuthAcl(env){
  const script=nodeFs.readFileSync(new URL('./local-auth.ps1',import.meta.url),'utf8')
  return execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,...env},timeout:30000,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']
    })
}

export function windowsAuthReport(file,run=runAuthAcl){
  const report=JSON.parse(run({KITCHEN_AUTH_FILE:file}))
  if(!isPlain(report))throw Error()
  return report
}

// Reads the private file through one handle. Returns null when the file is absent (ENOENT).
export function readAuthFile(file,{fs=nodeFs,platform=process.platform,getuid=()=>typeof process.getuid==='function'?process.getuid():undefined}={}){
  const noFollow=nodeFs.constants.O_NOFOLLOW||0
  const noBlock=nodeFs.constants.O_NONBLOCK||0
  let before
  try{before=fs.lstatSync(file,{throwIfNoEntry:false})}
  catch(e){
    if(e&&e.code==='ENOENT')return null
    throw refusal(authMessages.unreadable)
  }
  if(!before)return null
  if(before.isSymbolicLink()||!before.isFile())throw refusal(authMessages.file)
  let fd
  try{fd=fs.openSync(file,nodeFs.constants.O_RDONLY|noFollow|noBlock)}
  catch(e){
    // lstat already saw the file. A later ENOENT is a swap, not a missing config.
    if(e&&e.code==='ELOOP')throw refusal(authMessages.file)
    throw refusal(authMessages.unreadable)
  }
  try{
    let st
    try{st=fs.fstatSync(fd)}
    catch{throw refusal(authMessages.unreadable)}
    if(!st.isFile()||st.size>maxAuthBytes||!sameFile(before,st))throw refusal(authMessages.file)
    if(platform!=='win32'){
      const uid=typeof getuid==='function'?getuid():undefined
      if(typeof st.uid!=='number'||uid===undefined||st.uid!==uid||(st.mode&0o077))throw refusal(authMessages.access)
    }
    if(st.nlink>1)throw refusal(authMessages.file)
    const buf=Buffer.alloc(maxAuthBytes+1)
    let n=0
    try{
      while(n<buf.length){
        const got=fs.readSync(fd,buf,n,buf.length-n,n)
        if(!got)break
        n+=got
      }
    }catch{throw refusal(authMessages.unreadable)}
    if(n>maxAuthBytes)throw refusal(authMessages.file)
    return buf.subarray(0,n)
  }finally{fs.closeSync(fd)}
}

function validateSmtp(smtp){
  if(!isPlain(smtp))throw refusal(authMessages.invalid)
  const keys=Object.keys(smtp)
  if(keys.some(k=>!smtpKeys.has(k))||blockedSmtp.some(k=>k in smtp))throw refusal(authMessages.invalid)
  if(!hostName(smtp.host))throw refusal(authMessages.invalid)
  if('port' in smtp&&!integer(smtp.port,1,65535))throw refusal(authMessages.invalid)
  if('secure' in smtp&&typeof smtp.secure!=='boolean')throw refusal(authMessages.invalid)
  for(const key of ['requireTLS','ignoreTLS','disableFileAccess','disableUrlAccess','pool'])
    if(key in smtp&&typeof smtp[key]!=='boolean')throw refusal(authMessages.invalid)
  if('name' in smtp&&!hostName(smtp.name))throw refusal(authMessages.invalid)
  if('authMethod' in smtp&&smtp.authMethod!=='PLAIN'&&smtp.authMethod!=='LOGIN')throw refusal(authMessages.invalid)
  for(const [key,max] of [['connectionTimeout',120000],['greetingTimeout',120000],['socketTimeout',120000]])
    if(key in smtp&&!integer(smtp[key],1,max))throw refusal(authMessages.invalid)
  if('maxConnections' in smtp&&!integer(smtp.maxConnections,1,20))throw refusal(authMessages.invalid)
  if('maxMessages' in smtp&&!integer(smtp.maxMessages,1,1000))throw refusal(authMessages.invalid)
  if('auth' in smtp){
    const a=smtp.auth
    if(!isPlain(a)||Object.keys(a).some(k=>k!=='user'&&k!=='pass'))throw refusal(authMessages.invalid)
    if(!clean(a.user,320)||typeof a.pass!=='string'||!a.pass||a.pass.length>1024||/[\u0000-\u001f]/.test(a.pass))throw refusal(authMessages.invalid)
  }
  if('tls' in smtp){
    const tls=smtp.tls
    if(!isPlain(tls)||Object.keys(tls).some(k=>!tlsKeys.has(k)))throw refusal(authMessages.invalid)
    if('rejectUnauthorized' in tls&&typeof tls.rejectUnauthorized!=='boolean')throw refusal(authMessages.invalid)
    if('servername' in tls&&!hostName(tls.servername))throw refusal(authMessages.invalid)
    if('minVersion' in tls&&!tlsVersions.has(tls.minVersion))throw refusal(authMessages.invalid)
    if('maxVersion' in tls&&!tlsVersions.has(tls.maxVersion))throw refusal(authMessages.invalid)
  }
  return smtp
}

export function validateAuth(data){
  if(!isPlain(data))throw refusal(authMessages.invalid)
  const top=Object.keys(data)
  if(top.some(k=>!['users','groups','from','replyTo','smtp','sms'].includes(k)))throw refusal(authMessages.invalid)
  if(!('users' in data)||!('groups' in data)||!('from' in data)||!('smtp' in data))throw refusal(authMessages.invalid)
  const from=sender(data.from)
  if(!from)throw refusal(authMessages.invalid)
  let replyTo
  if('replyTo' in data){
    replyTo=sender(data.replyTo)
    if(!replyTo)throw refusal(authMessages.invalid)
  }
  if(!Array.isArray(data.users)||data.users.length<1||data.users.length>100)throw refusal(authMessages.invalid)
  if(!Array.isArray(data.groups)||data.groups.length<1||data.groups.length>100)throw refusal(authMessages.invalid)
  const users=[]
  const byId=new Map()
  const byMail=new Set()
  for(const u of data.users){
    if(!isPlain(u)||Object.keys(u).some(k=>!['id','name','email','admin','phone'].includes(k)))throw refusal(authMessages.invalid)
    if(!idRe.test(u.id)||!clean(u.name,200)||('admin' in u&&typeof u.admin!=='boolean'))throw refusal(authMessages.invalid)
    const email=normEmail(u.email)
    if(!email||byId.has(u.id)||byMail.has(email))throw refusal(authMessages.invalid)
    const user={id:u.id,name:u.name,email,admin:u.admin===true}
    if('phone' in u){
      const phone=normalizePhone(u.phone)
      if(!phone)throw refusal(authMessages.invalid)
      user.phone=phone
    }
    byId.set(u.id,user)
    byMail.add(email)
    users.push(user)
  }
  if(!users.some(u=>u.admin))throw refusal(authMessages.invalid)
  const seen=new Set()
  const groups=[]
  const groupIds=new Set()
  for(const g of data.groups){
    if(!isPlain(g)||Object.keys(g).some(k=>!['id','name','members'].includes(k)))throw refusal(authMessages.invalid)
    if(!idRe.test(g.id)||groupIds.has(g.id)||!clean(g.name,200)||!Array.isArray(g.members)||!g.members.length)throw refusal(authMessages.invalid)
    groupIds.add(g.id)
    const members=[]
    for(const id of g.members){
      if(typeof id!=='string'||!byId.has(id)||seen.has(id))throw refusal(authMessages.invalid)
      seen.add(id)
      members.push(id)
    }
    groups.push({id:g.id,name:g.name,members})
  }
  if(seen.size!==users.length)throw refusal(authMessages.invalid)
  let sms
  if('sms' in data)sms=validateSms(data.sms)
  return {users,groups,from,replyTo,smtp:validateSmtp(data.smtp),sms}
}

function validateSms(sms){
  if(!isPlain(sms))throw refusal(authMessages.invalid)
  if(Object.keys(sms).some(k=>!['provider','baseUrl','apiKey','timeoutMs','enabled','deviceId','allowlist','caps'].includes(k)))throw refusal(authMessages.invalid)
  if(sms.provider!==undefined&&sms.provider!=='rustybee')throw refusal(authMessages.invalid)
  if('enabled' in sms&&typeof sms.enabled!=='boolean')throw refusal(authMessages.invalid)
  const baseUrl=rustybeeBaseUrl(sms.baseUrl)
  const apiKey=rustybeeApiKey(sms.apiKey)
  if(!baseUrl||!apiKey)throw refusal(authMessages.invalid)
  if('timeoutMs' in sms&&!(Number.isInteger(sms.timeoutMs)&&sms.timeoutMs>=100&&sms.timeoutMs<=30000))throw refusal(authMessages.invalid)
  let deviceId
  if('deviceId' in sms){
    deviceId=rustybeeDeviceId(sms.deviceId)
    if(!deviceId)throw refusal(authMessages.invalid)
  }
  let allowlist
  if('allowlist' in sms){
    allowlist=normalizeAllowlist(sms.allowlist)
    if(!allowlist)throw refusal(authMessages.invalid)
  }
  let caps
  if('caps' in sms){
    caps=normalizeSmsCaps(sms.caps)
    if(!caps)throw refusal(authMessages.invalid)
  }
  return {provider:'rustybee',enabled:sms.enabled===true,baseUrl,apiKey,timeoutMs:sms.timeoutMs,deviceId,allowlist,caps}
}

function parseAuth(bytes){
  let data
  try{
    const text=Buffer.isBuffer(bytes)?bytes.toString('utf8').replace(/^\uFEFF/,''):''
    data=JSON.parse(text)
  }catch{throw refusal(authMessages.invalid)}
  return validateAuth(data)
}

// Hardened after the spread, so a private file cannot turn TLS, file access, or URL access off.
// ignoreTLS is forced off as well: nodemailer would otherwise skip STARTTLS while requireTLS is set.
export function mailTransportOptions(smtp){
  const tlsIn=smtp&&smtp.tls&&typeof smtp.tls==='object'&&!Array.isArray(smtp.tls)?smtp.tls:{}
  const rest={...smtp}
  delete rest.tls
  for(const k of blockedSmtp)delete rest[k]
  // minVersion is set after the spread so a process-wide TLS floor cannot lower it.
  return {...rest,requireTLS:true,ignoreTLS:false,
    connectionTimeout:Number.isInteger(rest.connectionTimeout)?rest.connectionTimeout:15000,
    tls:{...tlsIn,rejectUnauthorized:true,minVersion:tlsIn.minVersion==='TLSv1.3'?'TLSv1.3':'TLSv1.2'},
    disableFileAccess:true,disableUrlAccess:true}
}

async function nodemailerFactory(importMail){
  let mod
  try{mod=importMail?await importMail():await import('nodemailer')}
  catch{throw refusal(authMessages.mail)}
  const factory=mod&&(typeof mod.createTransport==='function'?mod.createTransport:mod.default&&mod.default.createTransport)
  if(typeof factory!=='function')throw refusal(authMessages.mail)
  return factory
}

export async function loadDesktopAuth({
  file,review=false,fs=nodeFs,platform=process.platform,warn=console.error,
  getuid=()=>typeof process.getuid==='function'?process.getuid():undefined,
  createTransport,importMail,windowsCheck,
}={}){
  if(review)return syntheticSignIn()
  const bytes=readAuthFile(file,{fs,platform,getuid})
  if(bytes===null)return syntheticSignIn()
  if(platform==='win32'){
    let report
    try{
      report=windowsCheck?windowsCheck(file):windowsAuthReport(file)
      if(!isPlain(report))throw Error()
    }catch{warn(warnCheck);report=null}
    if(report){
      const denied=windowsAuthRefusal(report)
      if(denied)throw refusal(denied)
      for(const line of authFileWarnings(report))warn(line)
    }
  }
  const config=parseAuth(bytes)
  const factory=createTransport||await nodemailerFactory(importMail)
  let mail
  try{mail=factory(mailTransportOptions(config.smtp))}
  catch{throw refusal(authMessages.verify)}
  if(!mail||typeof mail.verify!=='function'||typeof mail.sendMail!=='function')throw refusal(authMessages.verify)
  try{await mail.verify()}
  catch{throw refusal(authMessages.verify)}
  const from=config.from
  const replyTo=config.replyTo
  let pinSms
  const smsEnabled=smsEnabledFlag(config.sms?.enabled===true)
  const smsAllowlist=resolveSmsAllowlist(config.sms?.allowlist)
  if(smsAllowlist===null)throw refusal(authMessages.invalid)
  if(smsEnabled){
    if(!config.sms)throw refusal(authMessages.invalid)
    try{pinSms=createRustybeePinSms({baseUrl:config.sms.baseUrl,apiKey:config.sms.apiKey,deviceId:config.sms.deviceId,timeoutMs:config.sms.timeoutMs})}
    catch{throw refusal(authMessages.invalid)}
  }
  return {
    email:true,users:config.users,groups:config.groups,pinSms,smsEnabled,
    smsAllowlist,smsCaps:config.sms?.caps,
    async send(to,code){
      await mail.sendMail({
        from,replyTo,to,...pinMail(code),
      })
    },
  }
}
