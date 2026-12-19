// Interchangeable PIN delivery. Kitchen generates and stores the PIN; providers only carry it.
// Supported providers: console, email, sms (Rustybee), mock-sms.
// SMS stays off unless the server explicitly enables it.

import {createRustybeePinSms} from './rustybee.js'

export const pinProviders=['console','email','sms','mock-sms']
export const deliveryStates=['queued','dispatched','sent','delivered','failed','expired']
export const defaultSmsCaps={phoneHour:5,phoneDay:10,globalHour:30,globalDay:100}

const phoneRe=/^\+[1-9]\d{7,14}$/

export function normalizePhone(value){
  if(typeof value!=='string')return null
  const trimmed=value.trim()
  return phoneRe.test(trimmed)?trimmed:null
}

export function maskEmail(value){
  const email=typeof value==='string'?value.trim():''
  const at=email.indexOf('@')
  if(at<1||at===email.length-1)return 'your email'
  return email[0]+'•••@'+email.slice(at+1).toLowerCase()
}

export function maskPhone(value){
  const phone=normalizePhone(value)
  if(!phone)return 'the phone number saved for this account'
  return '••• ••• '+phone.slice(-4)
}

export function pinSmsText(code){
  return 'Your Haven Creek Farm Kitchen PIN is '+String(code)+'. It expires in 10 minutes and works once. Never share this code.'
}

export function smsEnabledFlag(value,env=process.env){
  if(value===true)return true
  const flag=typeof env?.KITCHEN_SMS_ENABLED==='string'?env.KITCHEN_SMS_ENABLED.trim().toLowerCase():''
  return flag==='1'||flag==='true'||flag==='yes'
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

export function createSmsProvider(pinSms){
  if(!pinSms||typeof pinSms.send!=='function')throw Error('SMS delivery is not configured')
  return {
    name:pinSms.name==='mock-sms'?'mock-sms':'sms',
    async ready(){
      if(typeof pinSms.ready!=='function')return true
      try{return !!(await pinSms.ready())}
      catch{return false}
    },
    async send({phone,code}){
      if(typeof pinSms.ready==='function'&&!(await pinSms.ready())){
        const err=Error('SMS gateway is unavailable')
        err.unavailable=true
        throw err
      }
      const result=await pinSms.send(phone,code)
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
  emailSend,consoleSend,pinSms,smsConfig,smsEnabled=false
}={}){
  const email=typeof emailSend==='function'?createEmailProvider(emailSend):null
  const consoleProvider=typeof consoleSend==='function'?createConsoleProvider({log:consoleSend}):createConsoleProvider()
  let sms=null
  if(smsEnabled){
    if(pinSms)sms=createSmsProvider(pinSms)
    else if(smsConfig)sms=createSmsProvider(createRustybeePinSms(smsConfig))
  }
  return {
    email,sms,console:consoleProvider,
    async smsReady(){
      if(!sms)return false
      return sms.ready()
    }
  }
}
