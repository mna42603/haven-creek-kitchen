window.FamilyKitchen=(()=>{
  const user=JSON.parse(document.getElementById('family-data').textContent)
  const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text||''})
  const status=el('span')
  // Desktop pilot: show which build this phone is on (#96). textContent only, no inline styles.
  function showBuild(){
    const b=user.build
    if(!b||typeof b.sha!=='string')return
    const text=(b.review?'Review build (unreviewed) ':'Build ')+b.sha+(b.pr?' · PR #'+b.pr:b.branch?' · '+b.branch:'')
    for(const host of document.querySelectorAll('.nav-more-panel, footer')){
      const tag=el('small',text)
      tag.className=b.review?'build-tag review-build':'build-tag'
      tag.dataset.build=b.sha
      host.append(tag)
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',showBuild,{once:true})
  else showBuild()
  let rev=user.rev,last=JSON.stringify(user.initial),pending,running,failed=false
  const key=k=>k+'-'+user.id
  let signedOut=false
  // Logout may start on any family page, including one without recipe-sources.js.
  function clearWorkingCopy(){
    return new Promise((resolve,reject)=>{
      const open=indexedDB.open(key('hcf-originals-v1'),1)
      open.onupgradeneeded=()=>open.result.createObjectStore('sources')
      open.onerror=open.onblocked=()=>reject(Error('Cannot open local draft'))
      open.onsuccess=()=>{
        const db=open.result
        try{
          const tx=db.transaction('sources','readwrite')
          tx.oncomplete=()=>resolve()
          tx.onabort=()=>reject(tx.error)
          tx.objectStore('sources').delete('capture-in-progress')
        }catch(err){reject(err)}finally{db.close()}
      }
    })
  }
  async function leave(){
    if(signedOut)return
    signedOut=true
    failed=false
    pending=null
    running=null
    document.documentElement.replaceChildren()
    try{
      await clearWorkingCopy()
      if(window.KitchenIdentity&&typeof window.KitchenIdentity.clearPrivateClientState==='function')
        await window.KitchenIdentity.clearPrivateClientState(user.id)
    }catch{
      alert('Signed out. Could not erase the local draft. Clear site data before sharing this device.')
    }
    location.replace('/')
  }
  async function post(path,body={}){
    const r=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Kitchen-Guard':user.guard},body:JSON.stringify({...body,guard:user.guard})})
    if(r.status===401){leave();throw Error('Please sign in again.')}
    if(!r.ok&&path.match(/^\/(members|households|account)/)){
      let detail=''
      try{detail=(await r.json()).error||''}catch{}
      throw Error(detail|| (r.status===409?'This email cannot be added. Check the address or existing membership.':r.status===403?'You cannot change this membership.':'Check the details and try again.'))
    }
    if(!r.ok)throw Error(r.status===409?'Another save came first. Reload to see it.':'Could not save. Check your connection.')
    return r.json()
  }
  async function flush(){
    try{
      while(pending){
        const data=pending
        pending=null
        rev=(await post('/plan',{space:user.space,rev,data:JSON.parse(data)})).rev
        last=data
      }
      status.textContent='Saved'
    }catch(e){
      failed=true
      status.textContent='Unsaved'
      alert('Changes were not saved. '+e.message+' Copy your changes before reloading.')
    }finally{running=null}
  }
  function save(data){
    // The existing planner serializes a blank week when it first renders.
    // Reading a new shared calendar must not claim the first revision.
    if(!rev&&!running&&last==='{}'){
      const first=JSON.parse(data)
      if(!first.plan.length&&!first.pantry&&!first.optional&&Object.keys(first.weeks).length===1){
        last=data
        return
      }
    }
    if(failed||(!running&&data===last))return
    pending=data
    status.textContent='Saving…'
    if(!running)running=flush()
  }
  addEventListener('beforeunload',e=>{if(running||failed){e.preventDefault();e.returnValue=true}})
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('kitchen-session'):null
  if(channel)channel.onmessage=leave
  addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
  const check=()=>post('/check').catch(()=>{})
  setInterval(check,60000)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)check()})
  function options(select,items){
    for(const item of items)select.add(new Option(item.name,item.id))
  }
  function library(filter){
    const select=el('select'),label=el('label','Contributed by')
    select.id='by-person'
    select.add(new Option('Everyone',''))
    options(select,user.people)
    select.onchange=filter
    label.append(select)
    document.querySelector('.search-controls').append(label)
  }
  function credit(parent,r){
    if(!user.admin)return
    const select=el('select'),label=el('label','Contributed by ')
    select.add(new Option('Choose a contributor',''))
    select.options[0].disabled=true
    options(select,user.people)
    select.value=r.contributorId||''
    select.onchange=async()=>{
      select.disabled=true
      try{
        await post('/credit',{recipe:r.id,person:select.value})
        r.contributorId=select.value
        r.contributor=select.selectedOptions[0].text
        filter()
      }catch(e){select.value=r.contributorId||'';alert(e.message)}
      finally{select.disabled=false}
    }
    label.append(select)
    parent.append(label)
  }
  function contribute(event){
    if(!confirm('Share this recipe text, including notes and memories, with everyone in the family cookbook as a draft from '+user.name+'? Original files stay on this device.'))throw Error('Recipe has not been shared.')
    return post('/draft',{recipe:event.recipeId,after:event.after})
  }
  function impersonationBanner(){
    const info=user.impersonating
    if(!info||!info.user||!info.household)return
    const banner=el('div')
    banner.className='impersonation-banner'
    banner.setAttribute('role','status')
    const text=el('span')
    text.textContent='Viewing as '+info.user.name+' ('+info.household.name+') — '
    const exit=el('button','Exit')
    exit.type='button'
    exit.onclick=async()=>{
      exit.disabled=true
      try{await post('/admin/impersonate/stop');location.reload()}
      catch(e){exit.disabled=false;alert(e.message)}
    }
    banner.append(text,exit)
    document.body.prepend(banner)
  }
  function viewAsPicker(bar,menu){
    if(!user.canImpersonate)return
    const selects=[]
    function makePicker(){
      const wrap=el('label','View as...')
      wrap.className='view-as'
      const select=el('select')
      select.setAttribute('aria-label','View as another household member')
      select.add(new Option('Choose a person',''))
      wrap.append(select)
      selects.push(select)
      select.onchange=()=>start(select)
      return wrap
    }
    async function start(select){
      const id=select.value
      if(!id)return
      const household=select.selectedOptions[0].dataset.household||''
      for(const item of selects)item.disabled=true
      try{
        await post('/admin/impersonate',{user:id,household})
        location.reload()
      }catch(e){
        for(const item of selects){item.disabled=false;item.value=''}
        alert(e.message)
      }
    }
    bar.append(makePicker())
    if(menu)menu.append(makePicker())
    fetch('/admin/users').then(r=>{
      if(r.status===401){leave();return null}
      if(!r.ok)throw Error('Could not load people.')
      return r.json()
    }).then(data=>{
      if(!data||!Array.isArray(data.users))return
      for(const select of selects){
        for(const person of data.users){
          const option=new Option(person.name+' · '+(person.household&&person.household.name||''),person.id)
          option.dataset.household=person.household&&person.household.id||''
          select.add(option)
        }
      }
    }).catch(()=>{})
  }
  function parsePhoneInput(value){
    if(typeof value!=='string')return null
    const trimmed=value.trim()
    if(!trimmed)return null
    if(trimmed.length>32||/[A-Za-z]/.test(trimmed)||/[^\d+\s().-]/.test(trimmed)||trimmed.slice(1).includes('+'))return null
    const digits=trimmed.replace(/\D/g,'')
    if(!digits)return null
    let candidate
    if(trimmed.startsWith('+'))candidate='+'+digits
    else if(digits.length===10)candidate='+1'+digits
    else if(digits.length===11&&digits.startsWith('1'))candidate='+'+digits
    else return null
    return /^\+[1-9]\d{7,14}$/.test(candidate)?candidate:null
  }
  function accountSettings(bar,menu){
    const dialog=el('dialog'),close=el('button','Close'),message=el('p'),form=el('form')
    dialog.className='family-settings account-settings'
    dialog.setAttribute('aria-labelledby','account-settings-title')
    const title=el('h2','Sign-in settings')
    title.id='account-settings-title'
    message.setAttribute('role','status')
    message.tabIndex=-1
    close.type='button'
    close.onclick=()=>dialog.close()
    const phoneLabel=el('label','Phone number')
    const phone=el('input')
    phone.type='tel'
    phone.name='phone'
    phone.autocomplete='tel'
    phone.inputMode='tel'
    phone.maxLength=32
    phone.setAttribute('aria-describedby','phone-help sms-consent')
    const phoneHelp=el('p','Optional unless you choose Text (SMS) or Both. US numbers can use a common format such as (555) 555-0101.')
    phoneHelp.id='phone-help'
    phoneHelp.className='account-help'
    phoneLabel.append(phone)
    const fieldset=el('fieldset')
    fieldset.append(el('legend','Send my sign-in PIN by'))
    const choices=[['email','Email'],['sms','Text (SMS)'],['both','Both']]
    const radios=[]
    for(const [value,label] of choices){
      const wrap=el('label')
      wrap.className='account-choice'
      const input=el('input')
      input.type='radio'
      input.name='pinChannel'
      input.value=value
      input.setAttribute('aria-describedby','sms-consent')
      wrap.append(input,document.createTextNode(' '+label))
      fieldset.append(wrap)
      radios.push(input)
    }
    const consent=el('p','By choosing Text (SMS) or Both, you agree to receive one-time sign-in PIN texts from Haven Creek Farm Kitchen at this number. Message and data rates may apply. You can opt out anytime by choosing Email. These texts are only for sign-in PINs.')
    consent.className='account-consent'
    consent.hidden=true
    consent.id='sms-consent'
    const save=el('button','Save sign-in settings')
    save.type='submit'
    form.noValidate=true
    form.append(phoneLabel,phoneHelp,fieldset,consent,message,save)
    dialog.append(close,title,form)
    document.body.append(dialog)
    function selectedChannel(){
      return radios.find(input=>input.checked)?.value||'email'
    }
    function showMessage(text,invalid){
      message.textContent=text
      phone.setAttribute('aria-invalid',invalid?'true':'false')
      const box=message.getBoundingClientRect()
      const view=dialog.getBoundingClientRect()
      if(box.top<view.top||box.bottom>view.bottom)dialog.scrollTop+=box.top-view.top-12
    }
    function syncConsent(){
      const sms=selectedChannel()==='sms'||selectedChannel()==='both'
      consent.hidden=!sms
      phone.required=sms
      phone.setAttribute('aria-required',sms?'true':'false')
      phone.setAttribute('aria-describedby',sms?'phone-help sms-consent':'phone-help')
      for(const input of radios)input.setAttribute('aria-describedby',sms?'sms-consent':'')
    }
    for(const input of radios)input.onchange=syncConsent
    async function load(){
      const response=await fetch('/account',{credentials:'same-origin'})
      if(response.status===401){leave();throw Error('Please sign in again.')}
      if(!response.ok)throw Error('Could not load sign-in settings.')
      const data=await response.json()
      phone.value=data.phone||''
      for(const input of radios)input.checked=input.value===(data.pinChannel||'email')
      if(!radios.some(input=>input.checked))radios[0].checked=true
      syncConsent()
    }
    form.onsubmit=async e=>{
      e.preventDefault()
      const channel=selectedChannel()
      const raw=phone.value.trim()
      if(raw&&!parsePhoneInput(raw)){
        phone.focus({preventScroll:true})
        showMessage('Enter a valid phone number, including the country code if it is outside the US.',true)
        return
      }
      if((channel==='sms'||channel==='both')&&!parsePhoneInput(raw)){
        phone.focus({preventScroll:true})
        showMessage('Add a valid phone number before choosing Text (SMS) or Both.',true)
        return
      }
      save.disabled=true
      try{
        const saved=await post('/account',{phone:raw,pinChannel:channel})
        phone.value=saved.phone||''
        message.focus({preventScroll:true})
        showMessage(channel==='email'?'Saved. Sign-in PINs will use email.':'Saved. Sign-in PINs can use the channel you chose. Email remains available if a text cannot be sent.',false)
      }catch(err){
        message.focus({preventScroll:true})
        showMessage(err.message,true)
      }
      finally{save.disabled=false}
    }
    for(const target of [bar,menu]){
      if(!target)continue
      const button=el('button','Sign-in settings')
      button.type='button'
      button.onclick=async()=>{
        showMessage('',false)
        dialog.showModal()
        try{await load()}catch(e){showMessage(e.message,false)}
      }
      target.append(button)
    }
  }
  function management(bar,menu){
    if(!user.owner&&!user.admin)return
    const dialog=el('dialog'),close=el('button','Close'),list=el('div'),message=el('p')
    dialog.className='family-settings'
    dialog.setAttribute('aria-label','Household settings')
    message.setAttribute('role','status')
    close.onclick=()=>dialog.close()
    dialog.append(close,el('h2',user.household),message,list)
    document.body.append(dialog)
    function draw({members}){
      list.replaceChildren()
      for(const m of members){
        const row=el('div'),who=el('span',m.name+(m.owner?' · Owner':''))
        who.append(el('small',m.email))
        row.append(who)
        if(!m.owner){
          const remove=el('button','Remove')
          remove.onclick=async()=>{
            if(!confirm('Remove '+m.name+' from '+user.household+'? This ends their access now. Recipes and plans stay.'))return
            try{draw(await post('/members/remove',{id:m.id}));message.textContent='Access removed.'}
            catch(e){message.textContent=e.message}
          }
          row.append(remove)
        }
        list.append(row)
      }
    }
    function form(create){
      const f=el('form'),submit=el('button',create?'Create household':'Add member')
      function field(key,title){
        const label=el('label',title),input=el('input')
        input.name=key
        input.type=key==='email'?'email':'text'
        input.required=true
        input.maxLength=key==='email'?254:80
        label.append(input)
        f.append(label)
      }
      if(create)field('household','New household name')
      field('name',create?'First owner’s name':'Member name')
      field('email',create?'Owner email':'Member email')
      const phoneLabel=el('label','Phone number (optional)'),phone=el('input')
      phone.name='phone'
      phone.type='tel'
      phone.required=false
      phone.maxLength=32
      phone.autocomplete='tel'
      phoneLabel.append(phone)
      f.append(phoneLabel)
      f.append(submit)
      f.onsubmit=async e=>{
        e.preventDefault()
        const body=Object.fromEntries(new FormData(f))
        if(body.phone&&!parsePhoneInput(body.phone)){
          message.textContent='Enter a valid phone number, including the country code if it is outside the US.'
          return
        }
        if(!confirm('Give '+body.email+' access to '+(body.household||user.household)+' and the family cookbook?'))return
        submit.disabled=true
        try{
          const result=await post(create?'/households':'/members/add',body)
          if(!create)draw(result)
          f.reset()
          message.textContent=(create?'Household created. ':'Member added. ')+'They can now request a PIN on the sign-in page.'
        }catch(err){message.textContent=err.message}
        finally{submit.disabled=false;message.scrollIntoView({block:'nearest'})}
      }
      return f
    }
    if(user.owner)dialog.append(form(false))
    if(user.admin){
      const details=el('details')
      details.append(el('summary','Set up another household'),form(true))
      dialog.append(details)
    }
    for(const target of [bar,menu]){
      if(!target)continue
      const button=el('button','Manage household')
      button.onclick=async()=>{
        list.replaceChildren()
        message.textContent=''
        dialog.showModal()
        if(user.owner)try{draw(await post('/members'))}catch(e){message.textContent=e.message}
      }
      target.append(button)
    }
  }
  addEventListener('DOMContentLoaded',()=>{
    impersonationBanner()
    const bar=el('div'),logout=el('button','Sign out')
    logout.type='button'
    bar.className='kitchen-account'
    const style=el('style',`
      dialog.family-settings{width:min(92vw,28rem);max-width:100%;max-height:92dvh;overflow:auto;padding:1.3rem;background:#fffdf6;color:#123333;border:0;border-radius:18px;box-sizing:border-box}
      .family-settings::backdrop{background:#102b2bc0}
      .family-settings>button{float:right}
      .family-settings>div>div{display:flex;align-items:center;justify-content:space-between;gap:.6rem;padding:.65rem 0;border-bottom:1px solid #ddd5c8}
      .family-settings small{display:block;overflow-wrap:anywhere}
      .family-settings form{display:grid;gap:.7rem;padding:1rem 0}
      .family-settings input{display:block;width:100%;min-height:44px;box-sizing:border-box}
      .family-settings summary{cursor:pointer;padding:.7rem 0}
      .family-settings,.account-settings{max-width:100%;overflow:auto}
      .account-settings{max-height:94dvh}
      .account-settings fieldset{border:1px solid #857d6d;border-radius:12px;padding:.6rem .8rem;margin:0}
      .account-settings legend{padding:0 .3rem;font-weight:700}
      .account-choice{display:flex;align-items:center;gap:.6rem;min-height:44px;margin:.15rem 0}
      .account-choice input{width:1.2rem;min-height:1.2rem;margin:0}
      .account-help,.account-consent{margin:.2rem 0 .6rem;font-weight:500}
      .account-settings button[type=submit]{min-height:44px;width:100%}
      .kitchen-account{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;background:#f3efe4;color:#123333;padding:.55rem 3%;font:600 15px system-ui;max-width:100%;overflow-x:visible;box-sizing:border-box}
      .kitchen-account :is(button,select){min-height:44px;max-width:100%;width:auto;margin:0;padding:.5rem .8rem;border:1px solid #ccc4b4;border-radius:12px;background:white;color:#123333;font:inherit}
      .kitchen-account button{margin-left:0;cursor:pointer}
      .kitchen-account button:last-of-type{margin-left:auto}
      .kitchen-account .view-as{display:flex;align-items:center;gap:.4rem;margin:0;font:inherit;min-width:0;max-width:100%}
      .kitchen-account .view-as select{min-height:44px;max-width:100%;width:min(18rem,100%)}
      .nav-more-panel .view-as{display:flex;flex-direction:column;align-items:stretch;gap:.35rem;margin:0;padding:.45rem .7rem;color:#203b2d;font:600 .9rem/1.3 system-ui}
      .nav-more-panel .view-as select{width:100%;max-width:100%;min-height:44px;color:#123333;background:#fff;border:1px solid #ccc4b4;border-radius:12px}
      .impersonation-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:.75rem;position:sticky;top:0;z-index:20;padding:.7rem 3%;background:#7a1f12;color:#fff8e7;font:700 16px/1.3 system-ui;border-bottom:3px solid #e8c36a}
      .impersonation-banner button{min-height:44px;margin:0;padding:.45rem 1rem;border:2px solid #fff8e7;border-radius:12px;background:#fff8e7;color:#7a1f12;font:inherit;cursor:pointer}
      #cookbook .search-controls{display:flex;flex-wrap:wrap}
      #cookbook .search-controls label{flex:1 1 150px}
      @media print{.kitchen-account,.impersonation-banner{display:none!important}}`)
    document.head.append(style)
    status.setAttribute('role','status')
    logout.onclick=async()=>{
      await running
      if(failed&&!confirm('Discard unsaved changes and sign out?'))return
      try{await post('/logout');channel?.postMessage('out');leave()}catch{alert('Sign-out failed. Try again.')}
    }
    const plan=document.getElementById('plan')
    bar.append(el('strong',user.household),el('span',user.name))
    if(plan)bar.append(status)
    bar.append(logout)
    if(plan){
      plan.prepend(bar)
      const menu=document.querySelector('.nav-more-panel')
      const account=el('button',user.name+' · Sign out')
      account.type='button'
      account.onclick=logout.onclick
      accountSettings(bar,menu)
      management(bar,menu)
      viewAsPicker(bar,menu)
      menu?.append(account)
      const home=document.getElementById('home-week')
      if(home)home.before(el('small',user.household+' · '))
    }else{
      document.body.prepend(bar)
      accountSettings(bar,null)
      viewAsPicker(bar,null)
    }
    const contributor=document.getElementById('contributor')
    if(contributor){contributor.value=user.name;contributor.readOnly=true}
  })
  return {...user,save,library,credit,contribute,key,leave,get signedOut(){return signedOut}}
})()
