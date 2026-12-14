window.FamilyKitchen=(()=>{
  const user=JSON.parse(document.getElementById('family-data').textContent)
  const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text||''})
  const status=el('span'),picker=el('select')
  let rev=user.rev,last=JSON.stringify(user.initial),pending,running,failed=false
  function leave(){
    failed=false
    pending=null
    running=null
    document.documentElement.replaceChildren()
    location.replace('/')
  }
  async function post(path,body={}){
    const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,guard:user.guard})})
    if(r.status===401){leave();throw Error('Please sign in again.')}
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
  addEventListener('pageshow',e=>{if(e.persisted)leave()})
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
  addEventListener('DOMContentLoaded',()=>{
    const bar=el('div'),logout=el('button','Sign out')
    bar.className='kitchen-account'
    const style=el('style',`
      .kitchen-account{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;background:#f3efe4;color:#123333;padding:.55rem 3%;font:600 15px system-ui}
      .kitchen-account :is(button,select){min-height:44px;max-width:100%;width:auto;margin:0;padding:.5rem .8rem;border:1px solid #ccc4b4;border-radius:12px;background:white;color:#123333;font:inherit}
      .kitchen-account button{margin-left:auto;cursor:pointer}
      #cookbook .search-controls{display:flex;flex-wrap:wrap}
      #cookbook .search-controls label{flex:1 1 150px}
      @media print{.kitchen-account{display:none!important}}`)
    document.head.append(style)
    status.setAttribute('role','status')
    options(picker,user.spaces)
    picker.value=user.space
    picker.setAttribute('aria-label','Planner and shopping list')
    picker.onchange=async()=>{
      const next=picker.value
      picker.value=user.space
      await running
      if(!failed)location.assign('/?space='+encodeURIComponent(next)+'#plan')
    }
    logout.onclick=async()=>{
      await running
      if(failed&&!confirm('Discard unsaved changes and sign out?'))return
      try{await post('/logout');channel?.postMessage('out');leave()}catch{alert('Sign-out failed. Try again.')}
    }
    const plan=document.getElementById('plan')
    bar.append(el('strong',user.name))
    if(plan)bar.append(picker,status)
    bar.append(logout)
    if(plan){
      plan.prepend(bar)
      const menu=document.querySelector('.nav-more-panel')
      const account=el('button',user.name+' · Sign out')
      account.onclick=logout.onclick
      menu?.append(account)
      const home=document.getElementById('home-week')
      if(home)home.before(el('small',picker.selectedOptions[0].text+' · '))
    }else document.body.prepend(bar)
    const contributor=document.getElementById('contributor')
    if(contributor){contributor.value=user.name;contributor.readOnly=true}
  })
  return {...user,save,library,credit,contribute,key:k=>k+'-'+user.id}
})()
