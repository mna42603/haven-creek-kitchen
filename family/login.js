import {inboxAction,openDetectedWebmail} from './webmail.js'

function maskEmail(value){
  const email=typeof value==='string'?value.trim():''
  const at=email.indexOf('@')
  if(at<1||at===email.length-1)return 'your email'
  return email[0]+'•••@'+email.slice(at+1).toLowerCase()
}

export function bindLogin({
  form,email,pin,statusLine,submit,again,openMail,openMailLink,
  smsButton,emailFallback,
  fetchImpl=globalThis.fetch,openWindow,reload,replace,
  BroadcastChannelImpl=globalThis.BroadcastChannel,smsDelayMs=120000,
  setTimeoutImpl=globalThis.setTimeout
}={}){
  if(!form||!email||!pin||!statusLine||!submit||!again)return
  const open=typeof openWindow==='function'?openWindow:(...args)=>globalThis.open?.(...args)
  const goReload=typeof reload==='function'?reload:()=>globalThis.location.reload()
  const goReplace=typeof replace==='function'?replace:url=>globalThis.location.replace(url)
  let channel='email'
  again.onclick=()=>goReload()
  function showPinStep(nextChannel){
    channel=nextChannel
    email.readOnly=pin.required=true
    pin.parentElement.hidden=again.hidden=false
    submit.hidden=true
    if(smsButton)smsButton.hidden=true
    submit.textContent='Open my kitchen'
    submit.hidden=false
    submit.type='submit'
    if(nextChannel==='sms'){
      statusLine.textContent='If a code was sent, look for a text on the phone number saved for this account. It expires in ten minutes. Wait one minute before requesting another.'
      if(openMail)openMail.hidden=true
      if(emailFallback)emailFallback.hidden=false
      if(typeof setTimeoutImpl==='function'){
        const timer=setTimeoutImpl(()=>{
          if(pin.required&&channel==='sms')statusLine.textContent='If a code was sent, look for a text on the phone number saved for this account. If the text is delayed, use Email me a code. The PIN still expires in ten minutes.'
        },smsDelayMs)
        if(timer&&typeof timer.unref==='function')timer.unref()
      }
    }else{
      statusLine.textContent='If your email is on the family list, look for a PIN at '+maskEmail(email.value)+'. It expires in ten minutes. Wait one minute before requesting another.'
      showInboxLink(email.value,openMail,openMailLink)
      if(emailFallback)emailFallback.hidden=true
    }
    pin.focus()
  }
  async function requestPin(nextChannel){
    submit.disabled=true
    if(smsButton)smsButton.disabled=true
    if(emailFallback)emailFallback.disabled=true
    try{
      const response=await fetchImpl('/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:email.value,channel:nextChannel})})
      if(response.status===429)throw Error('Too many requests. Try again in ten minutes.')
      if(!response.ok)throw Error('Check your PIN or request a new one.')
      showPinStep(nextChannel)
    }catch(err){statusLine.textContent=err.message}
    finally{
      submit.disabled=false
      if(smsButton)smsButton.disabled=false
      if(emailFallback)emailFallback.disabled=false
    }
  }
  async function refreshSms(){
    if(!smsButton)return
    try{
      const response=await fetchImpl('/pin/ready',{method:'GET'})
      const data=response.ok?await response.json():{sms:false}
      smsButton.hidden=!data.sms
    }catch{
      smsButton.hidden=true
    }
  }
  if(smsButton){
    smsButton.onclick=async()=>{
      if(pin.required)return
      try{
        const ready=await fetchImpl('/pin/ready',{method:'GET'})
        const data=ready.ok?await ready.json():{sms:false}
        if(!data.sms){
          smsButton.hidden=true
          statusLine.textContent='Text messages are unavailable right now. Use Email me a code instead.'
          if(emailFallback)emailFallback.hidden=false
          return
        }
      }catch{
        smsButton.hidden=true
        statusLine.textContent='Text messages are unavailable right now. Use Email me a code instead.'
        if(emailFallback)emailFallback.hidden=false
        return
      }
      await requestPin('sms')
    }
  }
  if(emailFallback){
    emailFallback.onclick=async()=>{
      channel='email'
      pin.required=false
      await requestPin('email')
      if(!pin.required)openDetectedWebmail(email.value,open)
    }
  }
  form.onsubmit=async e=>{
    e.preventDefault()
    if(pin.required){
      submit.disabled=true
      try{
        const response=await fetchImpl('/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:email.value,code:pin.value})})
        if(response.status===429)throw Error('Too many requests. Try again in ten minutes.')
        if(!response.ok)throw Error('Check your PIN or request a new one.')
        if(typeof BroadcastChannelImpl==='function')new BroadcastChannelImpl('kitchen-session').postMessage('changed')
        return goReplace('/')
      }catch(err){statusLine.textContent=err.message}
      finally{submit.disabled=false}
      return
    }
    if(channel!=='sms')openDetectedWebmail(email.value,open)
    await requestPin('email')
  }
  refreshSms()
}

export function showInboxLink(address,openMail,openMailLink){
  if(!openMail||!openMailLink)return
  const action=inboxAction(address)
  openMailLink.href=action.href
  openMailLink.target='_blank'
  openMailLink.rel='noopener noreferrer'
  openMailLink.textContent=action.label
  openMail.hidden=false
}

if(typeof document!=='undefined'){
  const form=document.querySelector('form')
  if(form)bindLogin({
    form,
    email:form.querySelector('#email'),
    pin:form.querySelector('#pin'),
    statusLine:form.querySelector('[role=status]'),
    submit:form.querySelector('button'),
    again:form.querySelector('#again'),
    openMail:form.querySelector('#open-mail'),
    openMailLink:form.querySelector('#open-mail-link'),
    smsButton:form.querySelector('#sms-pin'),
    emailFallback:form.querySelector('#email-fallback')
  })
}
