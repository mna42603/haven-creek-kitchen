// Rustybee HTTP client. Kitchen stays the identity provider; this module is transport only.
// The API key stays on the server. Responses that may contain a PIN or phone number are
// reduced to an id and a delivery state before they leave this module.
// The base URL is fixed at construction from server config. Callers cannot change host,
// scheme, port, or path. Redirects are not followed.

export const rustybeeStates=['queued','dispatched','sent','delivered','failed','expired']
const stateSet=new Set(rustybeeStates)
const defaultTimeout=5000
const devicesTimeout=3000
const maxBody=64*1024
const idRe=/^[A-Za-z0-9._:-]{1,128}$/

function fail(message,extra={}){
  const err=Error(message)
  Object.assign(err,extra)
  return err
}

function unavailable(status){
  return fail('SMS gateway is unavailable',{unavailable:true,status,ambiguous:false})
}

export function normalizeRustybeeState(value,httpStatus){
  if(httpStatus===202)return 'queued'
  const state=typeof value==='string'?value.trim().toLowerCase():''
  if(state==='delivered')return 'delivered'
  return stateSet.has(state)?state:'queued'
}

export function rustybeeBaseUrl(value){
  if(typeof value!=='string'||!value||value!==value.trim())return null
  let url
  try{url=new URL(value)}
  catch{return null}
  if(url.username||url.password||url.search||url.hash)return null
  if(url.protocol!=='https:'&&url.protocol!=='http:')return null
  if(url.pathname && url.pathname!=='/')return null
  return url.origin
}

export function rustybeeApiKey(value){
  return typeof value==='string'&&value.length>=8&&value.length<=256&&value===value.trim()&&!/[\u0000-\u001f]/.test(value)?value:null
}

export function rustybeeDeviceId(value){
  return typeof value==='string'&&idRe.test(value)?value:null
}

function publicMessage(httpStatus,payload){
  const row=payload&&typeof payload==='object'&&!Array.isArray(payload)
    ?(Array.isArray(payload.messages)?payload.messages[0]:payload)
    :null
  const id=row&&typeof row.id==='string'&&idRe.test(row.id)?row.id:null
  const state=normalizeRustybeeState(row&&row.state,httpStatus)
  return {id,state,httpStatus}
}

function publicDevice(device){
  if(!device||typeof device!=='object')return null
  const id=typeof device.id==='string'&&idRe.test(device.id)?device.id
    :typeof device.device_id==='string'&&idRe.test(device.device_id)?device.device_id
    :null
  return {
    id,
    enabled:device.enabled===true,
    connected:device.connected===true,
    isDefault:device.default===true||device.is_default===true||device.isDefault===true
  }
}

async function readBounded(response){
  const reader=response.body&&typeof response.body.getReader==='function'?response.body.getReader():null
  if(!reader){
    const text=await response.text()
    if(text.length>maxBody)throw unavailable(response.status)
    return text
  }
  const chunks=[]
  let size=0
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    size+=value.byteLength
    if(size>maxBody){
      try{await reader.cancel()}catch{}
      throw unavailable(response.status)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map(chunk=>Buffer.from(chunk))).toString('utf8')
}

export function createRustybee({
  baseUrl,apiKey,deviceId,fetchImpl=globalThis.fetch,timeoutMs=defaultTimeout
}={}){
  const origin=rustybeeBaseUrl(baseUrl)
  const key=rustybeeApiKey(apiKey)
  const configuredDevice=deviceId===undefined||deviceId===null||deviceId===''?null:rustybeeDeviceId(deviceId)
  if(!origin||!key)throw fail('SMS gateway settings are not valid.')
  if(deviceId&&!configuredDevice)throw fail('SMS gateway settings are not valid.')
  if(typeof fetchImpl!=='function')throw fail('SMS gateway settings are not valid.')
  const timeout=Number.isInteger(timeoutMs)&&timeoutMs>=100&&timeoutMs<=30000?timeoutMs:defaultTimeout

  async function request(method,path,{body,auth=true,timeoutMs:limit=timeout}={}){
    if(typeof path!=='string'||!path.startsWith('/api/v1/')||path.includes('://')||path.includes('..'))
      throw fail('SMS gateway request failed')
    const headers={Accept:'application/json'}
    if(auth)headers.Authorization='Bearer '+key
    if(body!==undefined)headers['Content-Type']='application/json'
    let response
    try{
      response=await fetchImpl(origin+path,{
        method,headers,body:body!==undefined?JSON.stringify(body):undefined,
        redirect:'manual',
        signal:AbortSignal.timeout(limit)
      })
    }catch(err){
      const timeoutLike=err&&(err.name==='TimeoutError'||err.name==='AbortError'||err.code==='ABORT_ERR')
      throw fail('SMS gateway request failed',{ambiguous:!!timeoutLike,timeout:!!timeoutLike,unavailable:!timeoutLike,cause:undefined})
    }
    const status=response.status
    if(status>=300&&status<400)throw unavailable(status)
    let payload=null
    try{
      const text=await readBounded(response)
      payload=text?JSON.parse(text):null
    }catch(err){
      if(err&&err.unavailable)throw err
      payload=null
    }
    return {status,payload,ok:status>=200&&status<300}
  }

  function pickDevice(devices){
    if(configuredDevice)return devices.find(device=>device.id===configuredDevice)||null
    const marked=devices.find(device=>device.isDefault)
    if(marked)return marked
    return devices.length===1?devices[0]:null
  }

  return {
    origin,
    async health(){
      const {status,payload,ok}=await request('GET','/api/v1/health',{auth:false})
      if(!ok||status>=500)throw unavailable(status)
      return {ok:payload&&payload.ok===true,status}
    },
    async devices(){
      const {status,payload}=await request('GET','/api/v1/devices',{timeoutMs:devicesTimeout})
      if(status===401||status===403||status===409||status===429)throw unavailable(status)
      if(status<200||status>=300)throw unavailable(status)
      const list=Array.isArray(payload)?payload:Array.isArray(payload?.devices)?payload.devices:[]
      return list.map(publicDevice).filter(Boolean)
    },
    async deviceReady(){
      const devices=await this.devices()
      const device=pickDevice(devices)
      return !!(device&&device.enabled===true&&device.connected===true)
    },
    async sendMessage({to,body}={}){
      if(typeof to!=='string'||typeof body!=='string'||!body)throw fail('SMS gateway request failed')
      const payload={to:[to],body}
      if(configuredDevice)payload.device_id=configuredDevice
      const {status,payload:response}=await request('POST','/api/v1/messages',{body:payload})
      if(status===202)return publicMessage(202,response)
      if(status===408)throw fail('SMS gateway request failed',{status,ambiguous:true,timeout:true})
      throw unavailable(status)
    },
    async getMessage(id){
      if(typeof id!=='string'||!idRe.test(id))throw fail('SMS gateway request failed')
      const {status,payload,ok}=await request('GET','/api/v1/messages/'+encodeURIComponent(id))
      if(!ok)throw unavailable(status)
      return publicMessage(status,payload)
    }
  }
}

function rustybeeHost(options){
  if(typeof options?.host==='string'&&options.host.trim())return options.host.trim()
  if(typeof options?.origin!=='string'||!options.origin)return ''
  try{return new URL(options.origin).host||''}
  catch{return ''}
}

export function createRustybeePinSms(options){
  const client=createRustybee(options)
  const defaultHost=rustybeeHost(options)
  return {
    name:'sms',
    client,
    async ready(){
      try{return await client.deviceReady()}
      catch{return false}
    },
    async send(phone,code,host){
      // Check the configured device immediately before every send so an offline
      // gateway cannot queue a 10-minute PIN for later delivery.
      let ready=false
      try{ready=await client.deviceReady()}
      catch(err){
        if(err&&err.ambiguous)throw err
        throw unavailable(err&&err.status)
      }
      if(!ready)throw unavailable()
      const {pinSmsText}=await import('./pin-delivery.js')
      const result=await client.sendMessage({
        to:phone,
        body:pinSmsText(code,host||defaultHost)
      })
      return {id:result.id,state:result.httpStatus===202?'queued':normalizeRustybeeState(result.state,result.httpStatus)}
    },
    async status(id){
      const result=await client.getMessage(id)
      return {id:result.id||id,state:result.state}
    }
  }
}
