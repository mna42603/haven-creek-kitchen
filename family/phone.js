// Phone numbers and PIN delivery preferences. Stored values are E.164.
// User input may use common US or international formatting. Empty input is allowed.

export const pinChannels=['email','sms','both']
const pinChannelSet=new Set(pinChannels)
const e164=/^\+[1-9]\d{7,14}$/

export function normalizePhone(value){
  if(typeof value!=='string')return null
  const trimmed=value.trim()
  return e164.test(trimmed)?trimmed:null
}

export function parsePhoneInput(value){
  if(value===undefined||value===null)return null
  if(typeof value!=='string')return null
  const trimmed=value.trim()
  if(!trimmed)return null
  if(trimmed.length>32)return null
  if(/[A-Za-z]/.test(trimmed))return null
  if(/[^\d+\s().-]/.test(trimmed))return null
  const hasPlus=trimmed.startsWith('+')
  if(trimmed.slice(1).includes('+'))return null
  const digits=trimmed.replace(/\D/g,'')
  if(!digits)return null
  let candidate
  if(hasPlus)candidate='+'+digits
  else if(digits.length===10)candidate='+1'+digits
  else if(digits.length===11&&digits.startsWith('1'))candidate='+'+digits
  else return null
  return normalizePhone(candidate)
}

export function normalizePinChannel(value){
  if(value===undefined||value===null||value==='')return 'email'
  if(typeof value!=='string')return null
  const channel=value.trim().toLowerCase()
  if(channel==='text')return 'sms'
  return pinChannelSet.has(channel)?channel:null
}

export function smsOptIn(channel){
  const normalized=normalizePinChannel(channel)
  return normalized==='sms'||normalized==='both'
}

export function maskPhone(value){
  const phone=normalizePhone(value)
  if(!phone)return 'the phone number saved for this account'
  return '••• ••• '+phone.slice(-4)
}

export const smsConsent='By choosing Text (SMS) or Both, you agree to receive one-time sign-in PIN texts from Haven Creek Farm Kitchen at this number. Message and data rates may apply. You can opt out anytime by choosing Email. These texts are only for sign-in PINs.'
