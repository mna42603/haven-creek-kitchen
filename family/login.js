const form=document.querySelector('form'),email=form.querySelector('#email'),pin=form.querySelector('#pin'),
  statusLine=form.querySelector('p'),submit=form.querySelector('button'),again=form.querySelector('#again')
again.onclick=()=>location.reload()
form.onsubmit=async e=>{
  e.preventDefault()
  submit.disabled=true
  try{
    const response=await fetch(pin.required?'/verify':'/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:email.value,code:pin.value})})
    if(response.status===429)throw Error('Too many requests. Try again in ten minutes.')
    if(!response.ok)throw Error('Check your PIN or request a new one.')
    if(pin.required){
      if(typeof BroadcastChannel==='function')new BroadcastChannel('kitchen-session').postMessage('changed')
      return location.replace('/')
    }
    statusLine.textContent='If your email is on the family list, look for a PIN in your inbox. It expires in ten minutes. Wait one minute before requesting another.'
    email.readOnly=pin.required=true
    pin.parentElement.hidden=again.hidden=false
    submit.textContent='Open my kitchen'
    pin.focus()
  }catch(err){statusLine.textContent=err.message}
  finally{submit.disabled=false}
}
