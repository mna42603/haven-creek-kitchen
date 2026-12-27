// Interchangeable PIN delivery. Kitchen generates and stores the PIN; providers only carry it.
// Supported providers: console, email, sms (Rustybee), mock-sms.
// SMS stays off unless the server explicitly enables it.

import {createRustybeePinSms} from './rustybee.js'
import {maskPhone,normalizePhone,parsePhoneInput,normalizePinChannel,smsOptIn,pinChannels} from './phone.js'

export {maskPhone,normalizePhone,parsePhoneInput,normalizePinChannel,smsOptIn,pinChannels}

export const pinProviders=['console','email','sms','mock-sms']
export const deliveryStates=['queued','dispatched','sent','delivered','failed','expired']
export const defaultSmsCaps={phoneHour:5,phoneDay:10,globalHour:30,globalDay:100}
export const pinDeliveryTtl=15*60*1000
export const pinDeliveryMax=256
export const pinReadyCacheMs=8000
export const pinReadyRate={perIp:20,window:10000,maxEntries:512}

const smsOnValues=new Set(['1','true','yes','on'])
const smsOffValues=new Set(['0','false','no','off'])

export function maskEmail(value){
  const email=typeof value==='string'?value.trim():''
  const at=email.indexOf('@')
  if(at<1||at===email.length-1)return 'your email'
  return email[0]+'•••@'+email.slice(at+1).toLowerCase()
}

export function smsHost(origin){
  if(typeof origin!=='string'||!origin)return ''
  try{return new URL(origin).host||''}
  catch{return ''}
}

export function pinSmsText(code,host){
  const pin=String(code??'')
  const lines=[
    'Your Haven Creek Kitchen sign-in code is '+pin+'.',
    'Never share this code. It expires in 10 minutes and works once.'
  ]
  const bound=typeof host==='string'?host.trim():''
  if(bound)lines.push('@'+bound+' #'+pin)
  return lines.join('\n')
}

export function smsEnabledFlag(value,env=process.env){
  const raw=env?.KITCHEN_SMS_ENABLED
  if(typeof raw==='string'){
    const flag=raw.trim().toLowerCase()
    if(flag){
      if(smsOnValues.has(flag))return true
      if(smsOffValues.has(flag))return false
      return false
    }
  }
  return value===true
}

export function normalizeAllowlist(value){
  if(value===undefined||value===null)return null
  if(!Array.isArray(value)||value.length>100)return null
  const list=[]
  for(const item of value){
    const phone=normalizePhone(item)
    if(!phone)return null
    if(!list.includes(phone))list.push(phone)
  }
  return list
}

// Blank or unset means "not provided". A non-empty value must be E.164 numbers
// separated by commas or whitespace. Invalid input returns null.
export function parseSmsAllowedNumbers(value){
  if(value===undefined||value===null)return undefined
  if(typeof value!=='string')return null
  const trimmed=value.trim()
  if(!trimmed)return undefined
  const parts=trimmed.split(/[,\s]+/).filter(Boolean)
  if(!parts.length||parts.length>100)return null
  return normalizeAllowlist(parts)
}

// KITCHEN_SMS_ALLOWED_NUMBERS replaces sms.allowlist when it is set and non-empty.
export function resolveSmsAllowlist(jsonAllowlist,env=process.env){
  const parsed=parseSmsAllowedNumbers(env?.KITCHEN_SMS_ALLOWED_NUMBERS)
  if(parsed===null)return null
  if(parsed!==undefined)return parsed
  if(jsonAllowlist===undefined)return undefined
  return normalizeAllowlist(jsonAllowlist)
}

export function prunePinDeliveries(map,now,ttl=pinDeliveryTtl,max=pinDeliveryMax){
  if(!map||typeof map.delete!=='function')return
  for(const [id,row] of map){
    const stamp=Number(row?.updated||row?.created||0)
    if(!stamp||stamp+ttl<=now)map.delete(id)
  }
  if(map.size<=max)return
  const ordered=[...map.entries()].sort((a,b)=>(a[1]?.created||0)-(b[1]?.created||0))
  for(const [id] of ordered){
    if(map.size<=max)break
    map.delete(id)
  }
}

export function normalizeSmsCaps(value){
  const caps={...defaultSmsCaps}
  if(value===undefined||value===null)return caps
  if(!value||typeof value!=='object'||Array.isArray(value))return null
  for(const key of Object.keys(defaultSmsCaps)){
    if(key in value){
      if(!Number.isInteger(value[key])||value[key]<1||value[key]>1000)return null
      caps[key]=value[key]
    }
  }
  return caps
}

export function createConsoleProvider({log=console.log}={}){
  return {
    name:'console',
    async send({email,code}){
      log('Local sign-in for '+email+'   PIN '+code)
      return {id:null,state:'delivered'}
    }
  }
}

export function createEmailProvider(send){
  if(typeof send!=='function')throw Error('Email delivery is not configured')
  return {
    name:'email',
    async send({email,code}){
      await send(email,code)
      return {id:null,state:'sent'}
    }
  }
}

export function createMockSms({now=Date.now}={}){
  const messages=[]
  let mode='ok'
  let seq=0
  let hold=null
  let device={id:'mock-device',enabled:true,connected:true}
  const api={
    name:'mock-sms',
    messages,
    setMode(next){mode=next},
    setDevice(next){device={...device,...next}},
    holdNext(){
      let release
      hold=new Promise(resolve=>{release=resolve})
      return ()=>{hold=null;release()}
    },
    advance(id,state){
      const row=messages.find(item=>item.id===id)
      if(row&&deliveryStates.includes(state))row.state=state
      return row?{id:row.id,state:row.state}:null
    },
    async ready(){
      if(mode==='offline'||mode==='health-down'||mode==='no-device'||mode==='disabled'||mode==='401')return false
      return device.enabled===true&&device.connected===true
    },
    async send(phone,code){
      if(hold)await hold
      if(!(await api.ready())||mode==='409'||mode==='429'){
        const err=Error('SMS gateway is unavailable')
        err.unavailable=true
        err.status=mode==='409'?409:mode==='429'?429:mode==='401'?401:undefined
        throw err
      }
      if(mode==='timeout'){
        const err=Error('SMS gateway request failed')
        err.ambiguous=true
        err.timeout=true
        throw err
      }
      if(mode==='http500'){
        const err=Error('SMS gateway request failed')
        err.unavailable=true
        err.status=500
        throw err
      }
      const id='mock-'+(++seq)
      messages.push({id,phone,code,state:'queued',created:now()})
      return {id,state:'queued'}
    },
    async status(id){
      const row=messages.find(item=>item.id===id)
      if(!row)return null
      if(mode==='delivered')row.state='delivered'
      return {id:row.id,state:row.state}
    }
  }
  return api
}

export function createSmsProvider(pinSms,host=''){
  if(!pinSms||typeof pinSms.send!=='function')throw Error('SMS delivery is not configured')
  return {
    name:pinSms.name==='mock-sms'?'mock-sms':'sms',
    async ready(){
      if(typeof pinSms.ready!=='function')return true
      try{return !!(await pinSms.ready())}
      catch{return false}
    },
    async send({phone,code,host:sendHost}){
      if(typeof pinSms.ready==='function'&&!(await pinSms.ready())){
        const err=Error('SMS gateway is unavailable')
        err.unavailable=true
        throw err
      }
      const result=await pinSms.send(phone,code,sendHost||host)
      // HTTP 202 and a later "sent" state are not handset delivery.
      const state=result&&result.httpStatus===202?'queued'
        :(result&&deliveryStates.includes(result.state)?result.state:'queued')
      return {id:result&&result.id||null,state:state==='delivered'?'queued':state}
    },
    async status(id){
      if(typeof pinSms.status!=='function'||!id)return null
      const latest=await pinSms.status(id)
      if(!latest)return null
      const state=deliveryStates.includes(latest.state)?latest.state:'queued'
      return {id:latest.id||id,state}
    }
  }
}

export function createPinDelivery({
  emailSend,consoleSend,pinSms,smsConfig,smsEnabled=false,origin
}={}){
  const email=typeof emailSend==='function'?createEmailProvider(emailSend):null
  const consoleProvider=typeof consoleSend==='function'?createConsoleProvider({log:consoleSend}):createConsoleProvider()
  const host=smsHost(origin)
  let sms=null
  if(smsEnabled){
    if(pinSms)sms=createSmsProvider(pinSms,host)
    else if(smsConfig)sms=createSmsProvider(createRustybeePinSms({...smsConfig,origin:smsConfig.origin||origin}),host)
  }
  return {
    email,sms,console:consoleProvider,
    async smsReady(){
      if(!sms)return false
      return sms.ready()
    }
  }
}
