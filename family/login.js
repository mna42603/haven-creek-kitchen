import {inboxAction,openDetectedWebmail} from './webmail.js'

export function bindLogin({
  form,email,pin,statusLine,submit,again,openMail,openMailLink,
  fetchImpl=globalThis.fetch,openWindow,reload,replace,
  BroadcastChannelImpl=globalThis.BroadcastChannel
}={}){
  if(!form||!email||!pin||!statusLine||!submit||!again)return
  const open=typeof openWindow==='function'?openWindow:(...args)=>globalThis.open?.(...args)
  const goReload=typeof reload==='function'?reload:()=>globalThis.location.reload()
  const goReplace=typeof replace==='function'?replace:url=>globalThis.location.replace(url)
  again.onclick=()=>goReload()
  form.onsubmit=async e=>{
    e.preventDefault()
    if(!pin.required)openDetectedWebmail(email.value,open)
    submit.disabled=true
    try{
      const response=await fetchImpl(pin.required?'/verify':'/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:email.value,code:pin.value})})
      if(response.status===429)throw Error('Too many requests. Try again in ten minutes.')
      if(!response.ok)throw Error('Check your PIN or request a new one.')
      if(pin.required){
        if(typeof BroadcastChannelImpl==='function')new BroadcastChannelImpl('kitchen-session').postMessage('changed')
        return goReplace('/')
      }
      statusLine.textContent='If your email is on the family list, look for a PIN in your inbox. It expires in ten minutes. Wait one minute before requesting another.'
      email.readOnly=pin.required=true
      pin.parentElement.hidden=again.hidden=false
      submit.textContent='Open my kitchen'
      showInboxLink(email.value,openMail,openMailLink)
      pin.focus()
    }catch(err){statusLine.textContent=err.message}
    finally{submit.disabled=false}
  }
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
    openMailLink:form.querySelector('#open-mail-link')
  })
}
