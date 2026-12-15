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
    try{await clearWorkingCopy()}catch{
      alert('Signed out. Could not erase the local draft. Clear site data before sharing this device.')
    }
    location.replace('/')
  }
  async function post(path,body={}){
    const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,guard:user.guard})})
    if(r.status===401){leave();throw Error('Please sign in again.')}
    if(!r.ok&&path.match(/^\/(members|households)/))throw Error(r.status===409?'This email cannot be added. Check the address or existing membership.':r.status===403?'You cannot change this membership.':'Check the details and try again.')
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
      f.append(submit)
      f.onsubmit=async e=>{
        e.preventDefault()
        const body=Object.fromEntries(new FormData(f))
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
    const bar=el('div'),logout=el('button','Sign out')
    bar.className='kitchen-account'
    const style=el('style',`
      dialog.family-settings{width:min(92vw,28rem);max-height:88dvh;overflow:auto;padding:1.3rem;background:#fffdf6;color:#123333;border:0;border-radius:18px}
      .family-settings::backdrop{background:#102b2bc0}
      .family-settings>button{float:right}
      .family-settings>div>div{display:flex;align-items:center;justify-content:space-between;gap:.6rem;padding:.65rem 0;border-bottom:1px solid #ddd5c8}
      .family-settings small{display:block;overflow-wrap:anywhere}
      .family-settings form{display:grid;gap:.7rem;padding:1rem 0}
      .family-settings input{display:block;width:100%;min-height:44px}
      .family-settings summary{cursor:pointer;padding:.7rem 0}
      .kitchen-account{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;background:#f3efe4;color:#123333;padding:.55rem 3%;font:600 15px system-ui}
      .kitchen-account :is(button,select){min-height:44px;max-width:100%;width:auto;margin:0;padding:.5rem .8rem;border:1px solid #ccc4b4;border-radius:12px;background:white;color:#123333;font:inherit}
      .kitchen-account button{margin-left:auto;cursor:pointer}
      #cookbook .search-controls{display:flex;flex-wrap:wrap}
      #cookbook .search-controls label{flex:1 1 150px}
      @media print{.kitchen-account{display:none!important}}`)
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
      account.onclick=logout.onclick
      management(bar,menu)
      menu?.append(account)
      const home=document.getElementById('home-week')
      if(home)home.before(el('small',user.household+' · '))
    }else document.body.prepend(bar)
    const contributor=document.getElementById('contributor')
    if(contributor){contributor.value=user.name;contributor.readOnly=true}
  })
  return {...user,save,library,credit,contribute,key,leave,get signedOut(){return signedOut}}
})()
