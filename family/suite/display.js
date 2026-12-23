(function(root){
  const DAYS=/^\d{4}-\d{2}-\d{2}$/
  const FOCUS=/^[a-z][a-z0-9-]{0,47}$/
  const FROM=new Set(['calendar','dashboard','kitchen','display','haven-view','homestead'])
  const RECIPE=/^[a-z0-9][a-z0-9-]{0,80}$/
  const IDLE_MS=5*60*1000

  function safeDay(value){
    return typeof value==='string'&&DAYS.test(value)?value:null
  }
  function parseHint(search){
    const params=new URLSearchParams(search||'')
    for(const key of params.keys()){
      if(!['day','focus','from','recipe','view'].includes(key))return {error:'redirect-rejected'}
    }
    if(params.has('return')||params.has('returnTo')||params.has('redirect')||params.has('next')||params.has('url'))
      return {error:'redirect-rejected'}
    const day=params.get('day')
    const focus=params.get('focus')
    const from=params.get('from')
    const recipe=params.get('recipe')
    if(day&&!safeDay(day))return {error:'invalid-day'}
    if(focus&&!FOCUS.test(focus))return {error:'invalid-focus'}
    if(from&&!FROM.has(from))return {error:'invalid-from'}
    if(recipe&&!RECIPE.test(recipe))return {error:'invalid-recipe'}
    return {hint:{day:day||null,focus:focus||'meal-dinner',from:from||'display',recipe:recipe||null}}
  }
  function hintQuery(hint){
    const params=new URLSearchParams()
    if(hint.day)params.set('day',hint.day)
    if(hint.focus)params.set('focus',hint.focus)
    if(hint.from)params.set('from',hint.from)
    const text=params.toString()
    return text?'?'+text:''
  }
  function clear(host,status,message){
    if(host)host.replaceChildren()
    if(status)status.textContent=message||''
  }
  function fallback(host,status,message){
    clear(host,status,message)
    const note=document.createElement('p')
    note.className='suite-display-fallback'
    note.textContent=message
    host.append(note)
  }
  function api(path){
    const base=(document.body&&document.body.dataset.suiteBase)||''
    if(!base||base==='/')return path
    return (base.endsWith('/')?base.slice(0,-1):base)+path
  }
  async function readJson(path){
    const res=await fetch(path,{credentials:'same-origin',headers:{Accept:'application/json'}})
    let body=null
    try{body=await res.json()}catch{body=null}
    return {status:res.status,body}
  }
  function focusables(scope){
    return [...scope.querySelectorAll('[data-suite-focus], button, a, [tabindex]:not([tabindex="-1"])')]
      .filter(node=>!node.hidden&&node.offsetParent!==null)
  }
  function moveFocus(scope,delta){
    const nodes=focusables(scope)
    if(!nodes.length)return
    const index=Math.max(0,nodes.indexOf(document.activeElement))
    const next=nodes[(index+delta+nodes.length)%nodes.length]
    next.focus()
  }

  function start(options={}){
    const host=document.getElementById(options.rootId||'suite-display-root')
    const status=document.getElementById(options.statusId||'suite-display-status')
    if(!host)return null
    const parsed=parseHint(location.search)
    let hint=parsed.hint||{day:null,focus:'meal-dinner',from:'display',recipe:null}
    let view=parsed.error?'fallback':'calendar'
    let idleTimer=null
    let lastMeal=null
    const idleMs=Number.isFinite(options.idleMs)?options.idleMs:IDLE_MS

    function armIdle(){
      clearTimeout(idleTimer)
      idleTimer=setTimeout(()=>lock('idle'),idleMs)
    }
    function lock(reason){
      view='fallback'
      lastMeal=null
      fallback(host,status,reason==='idle'?'Display locked':'Kitchen display unavailable')
    }
    async function loadCalendar(){
      view='calendar'
      clear(host,status,'Loading meal summary')
      const session=await readJson(api('/api/identity/session'))
      if(session.status===401||session.status===403){
        fallback(host,status,'Sign in to see Kitchen')
        return
      }
      if(session.body&&session.body.display&&session.body.role!=='display'){
        fallback(host,status,'Display access revoked')
        return
      }
      const contract=await readJson(api('/api/identity/contract'))
      const day=hint.day?('&day='+encodeURIComponent(hint.day)):''
      const shared=await readJson(api('/api/suite/status?view=shared'+day))
      if(shared.status===401){
        fallback(host,status,contract.status===200&&contract.body&&contract.body.display===false&&session.body&&session.body.display?'Display access is off':'Sign in to see Kitchen')
        return
      }
      if(shared.status!==200||!shared.body){
        fallback(host,status,'Kitchen status unavailable')
        return
      }
      const now=Date.now()
      const expires=Date.parse(shared.body.expiresAt||'')
      const fresh=Date.parse(shared.body.freshUntil||'')
      if(Number.isFinite(expires)&&now>expires){
        fallback(host,status,'Meal summary expired')
        return
      }
      lastMeal=shared.body
      if(Number.isFinite(fresh)&&now>fresh){
        fallback(host,status,'Meal summary is stale')
        return
      }
      renderCalendar(shared.body)
    }
    function renderCalendar(payload){
      clear(host,status,'')
      const meal=payload.meal||{}
      if(meal.state==='removed'){
        fallback(host,status,'Meal removed')
        return
      }
      if(meal.state==='unavailable'){
        fallback(host,status,'Dinner unavailable')
        return
      }
      const tile=document.createElement('button')
      tile.type='button'
      tile.className='suite-display-tile'
      tile.id=hint.focus||'meal-dinner'
      tile.dataset.suiteFocus='meal-dinner'
      tile.setAttribute('aria-label',meal.state==='planned'&&meal.dinner?meal.dinner.title:'No dinner planned')
      if(meal.state==='planned'&&meal.dinner){
        tile.textContent=meal.dinner.title+(meal.dinner.serves?' · Serves '+meal.dinner.serves:'')
        tile.addEventListener('click',()=>openRecipe(meal.dinner.id))
      }else{
        tile.textContent='No dinner planned'
      }
      host.append(tile)
      status.textContent=meal.day?('Meals for '+meal.day):'Meal summary'
      tile.focus()
    }
    async function openRecipe(id){
      if(!id||!RECIPE.test(id)||String(id).startsWith('local-')){
        fallback(host,status,'Recipe unavailable')
        return
      }
      view='recipe'
      clear(host,status,'Loading recipe')
      const result=await readJson(api('/api/suite/recipe?id='+encodeURIComponent(id)+(hint.day?'&day='+encodeURIComponent(hint.day):'')))
      if(result.status!==200||!result.body||result.body.readOnly!==true){
        fallback(host,status,result.body&&result.body.error==='removed'?'Meal removed':'Recipe unavailable')
        return
      }
      renderRecipe(result.body)
    }
    function renderRecipe(recipe){
      clear(host,status,'Read-only recipe')
      const wrap=document.createElement('article')
      wrap.className='suite-display-recipe'
      const back=document.createElement('button')
      back.type='button'
      back.className='suite-display-back'
      back.dataset.suiteFocus='back'
      back.textContent='Back'
      back.addEventListener('click',restore)
      const title=document.createElement('h2')
      title.textContent=recipe.title
      wrap.append(back,title)
      if(recipe.serves){
        const serves=document.createElement('p')
        serves.className='suite-display-note'
        serves.textContent='Serves '+recipe.serves
        wrap.append(serves)
      }
      const ingredients=document.createElement('ul')
      for(const line of recipe.ingredients||[]){
        const item=document.createElement('li')
        item.textContent=line
        ingredients.append(item)
      }
      wrap.append(ingredients)
      host.append(wrap)
      back.focus()
    }
    function restore(){
      view='calendar'
      const next=hintQuery({day:hint.day,focus:hint.focus||'meal-dinner',from:hint.from})
      history.replaceState(null,'',location.pathname+next)
      if(lastMeal)renderCalendar(lastMeal)
      else loadCalendar()
      const tile=document.getElementById(hint.focus||'meal-dinner')
      if(tile)tile.focus()
    }

    if(parsed.error){
      fallback(host,status,'That return path is not allowed')
    }else if(hint.recipe){
      openRecipe(hint.recipe)
    }else{
      loadCalendar()
    }

    document.addEventListener('keydown',event=>{
      armIdle()
      if(event.key==='ArrowRight'||event.key==='ArrowDown'){event.preventDefault();moveFocus(document,1)}
      else if(event.key==='ArrowLeft'||event.key==='ArrowUp'){event.preventDefault();moveFocus(document,-1)}
      else if(event.key==='Escape'||event.key==='Backspace'&&view==='recipe'){
        if(view==='recipe'){event.preventDefault();restore()}
      }else if(event.key==='Enter'&&document.activeElement&&document.activeElement.dataset.suiteFocus==='meal-dinner'){
        document.activeElement.click()
      }
    })
    document.addEventListener('pointerdown',armIdle)
    window.addEventListener('kitchen-session',()=>lock('sign-out'))
    armIdle()
    return {reload:loadCalendar,restore,lock,parseHint,hintQuery}
  }

  root.SuiteDisplay={start,parseHint}
  if(document.getElementById('suite-display-root'))start()
})(typeof window!=='undefined'?window:globalThis)
