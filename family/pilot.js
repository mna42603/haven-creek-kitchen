// Desktop pilot helpers: public-origin validation and the auto reader loop.
// Kept free of side effects so family/test.js can cover them in CI.

export const loopbackOrigin='http://127.0.0.1:43810'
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
