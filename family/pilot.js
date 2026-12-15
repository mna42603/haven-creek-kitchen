// Desktop pilot helpers: public-origin validation and the auto reader loop.
// Kept free of side effects so family/test.js can cover them in CI.

import {join} from 'node:path'

export const loopbackOrigin='http://127.0.0.1:43810'
// Bump to sign every phone out of the desktop pilot (persisted sessions, #96).
export const sessionVersion=1
// Review builds (-PR, -Branch) keep their data here, never in the real DesktopPilot-v3 (#97 F4).
export const previewFolder='DesktopPilot-v3-preview'

// The desktop pilot profile folder. desktop.mjs and the live launcher share it.
export function pilotBase({platform=process.platform,env=process.env,home}={}){
  return platform==='win32'?env.LOCALAPPDATA:home&&join(home,'.local','share')
}

// Build label passed by the live launcher in KITCHEN_LIVE_BUILD. Not secret; validated strictly.
export function buildLabel(text){
  if(text===undefined||text==='')return undefined
  let b
  try{b=JSON.parse(text)}catch{throw Error('KITCHEN_LIVE_BUILD is not valid JSON')}
  if(!b||typeof b!=='object'||!/^[0-9a-f]{40}$/.test(b.sha)||Object.keys(b).some(k=>!['sha','pr','branch','review'].includes(k))||(b.review!==undefined&&b.review!==true)||
    (b.pr!==undefined&&!(Number.isSafeInteger(b.pr)&&b.pr>0))||
    (b.branch!==undefined&&!(typeof b.branch==='string'&&/^[\w./-]{1,100}$/.test(b.branch)))||
    (b.pr!==undefined&&b.branch!==undefined))throw Error('KITCHEN_LIVE_BUILD has unexpected fields')
  return {sha:b.sha.slice(0,7),...(b.pr?{pr:b.pr}:{}),...(b.branch?{branch:b.branch}:{}),...(b.review?{review:true}:{})}
}
const label=/^(?!-)[a-z0-9-]{1,63}(?<!-)$/

// Accept exactly one HTTPS origin for the phone-facing proxy (for example a
// tailnet-only Tailscale Serve name). Returns null for the default loopback
// origin. Never echo the value in errors: it may be a private hostname.
export function publicOrigin(value){
  if(typeof value!=='string'||!value)throw Error('Origin must be a URL like https://pilot.example.invalid:8449')
  if(value===loopbackOrigin)return null
  let url
  try{url=new URL(value)}catch{throw Error('Origin is not a valid URL')}
  if(url.protocol!=='https:')throw Error('Origin must use https (only the default http://127.0.0.1:43810 is allowed over http)')
  if(url.username||url.password)throw Error('Origin must not contain a user name or password')
  // origin drops path, query, fragment, userinfo, a trailing slash and upper case,
  // so an exact match rejects all of them.
  if(url.origin!==value)throw Error('Origin must be scheme, host and optional port only, in lower case, with no path, query or trailing slash')
  const parts=url.hostname.split('.')
  if(parts.length<2||!parts.every(p=>label.test(p))||/^\d+$/.test(parts.at(-1)))
    throw Error('Origin host must be a DNS name (no IP address, wildcard or single label)')
  return value
}

// Polls for queued jobs one at a time. run() resolves 'result', 'idle' or 'error'.
// A result checks again right away, idle waits interval, errors back off up to max.
export function autoReader({run,interval=5000,max=300000,timers=globalThis}){
  if(!Number.isFinite(interval)||interval<1000||interval>max)throw Error('Read interval out of range')
  let timer,busy=null,failures=0,stopped=false
  function schedule(ms){
    if(stopped)return
    timers.clearTimeout(timer)
    timer=timers.setTimeout(tick,ms)
  }
  async function tick(){
    timer=undefined
    if(stopped||busy)return
    let outcome
    busy=Promise.resolve().then(run).catch(()=>'error')
    try{outcome=await busy}finally{busy=null}
    if(outcome==='error')failures++
    else failures=0
    schedule(outcome==='result'?250:outcome==='error'?Math.min(max,interval*2**failures):interval)
  }
  return {
    start(){schedule(0)},
    // Check now unless a job is already running.
    poke(){if(!busy)schedule(0)},
    get running(){return !!busy},
    get failures(){return failures},
    async stop(){
      stopped=true
      timers.clearTimeout(timer)
      await busy
    }
  }
}
