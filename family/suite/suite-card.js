(function(root){
  const STAGES=[
    {id:'uploaded',label:'Uploaded'},
    {id:'queued',label:'Queued'},
    {id:'reading',label:'Reading handwriting'},
    {id:'checking',label:'Checking measurements'},
    {id:'ready',label:'Ready to review'}
  ]
  function el(tag,cls,text){
    const node=document.createElement(tag)
    if(cls)node.className=cls
    if(text!==undefined)node.textContent=text
    return node
  }
  function stageIndex(stage){
    if(stage==='queued')return 1
    if(stage==='reading_pages')return 2
    if(stage==='structuring'||stage==='verifying'||stage==='zoom_checking')return 3
    if(stage==='ready')return 4
    return 0
  }
  function minutesAgo(from,now){
    const delta=Math.max(0,now-from)
    const mins=Math.max(1,Math.round(delta/60000))
    return mins
  }
  function resolveState(input){
    if(input.disabled)return 'disabled'
    if(input.revoked)return 'revoked'
    if(input.locked)return 'locked'
    if(input.signedIn===false||input.allowed===false)return 'signed-out'
    if(input.reachable===false)return 'unreachable'
    const payload=input.payload
    if(!payload)return 'unreachable'
    const now=input.now||Date.now()
    const expires=Date.parse(payload.expiresAt||'')
    if(Number.isFinite(expires)&&now>expires)return 'expired'
    const fresh=Date.parse(payload.freshUntil||'')
    if(Number.isFinite(fresh)&&now>fresh)return 'stale'
    const scans=payload.scans
    if(scans&&scans.readerOnline===false&&((scans.counts?.waiting||0)+(scans.counts?.active||0)>0))return 'offline'
    if(scans&&((scans.counts?.active||0)>0||(scans.counts?.waiting||0)>0))return 'processing'
    return 'normal'
  }
  function pillFor(state,payload,now){
    if(state==='normal')return {text:'Up to date',cls:'suite-card-pill suite-card-pill-ok',icon:'●'}
    if(state==='processing')return {text:'Reading recipes',cls:'suite-card-pill suite-card-pill-busy',icon:'◐'}
    if(state==='offline')return {text:'Scanner offline',cls:'suite-card-pill suite-card-pill-warn',icon:'○'}
    if(state==='stale'){
      const generated=Date.parse(payload?.generatedAt||'')||now
      return {text:'Updated '+minutesAgo(generated,now)+' min ago',cls:'suite-card-pill suite-card-pill-stale',icon:'◷'}
    }
    if(state==='unreachable')return {text:"Can't reach Kitchen",cls:'suite-card-pill suite-card-pill-warn',icon:'!'}
    return {text:'',cls:'',icon:''}
  }
  function mealBlock(payload,shared){
    const wrap=el('div','suite-card-meal')
    wrap.append(el('h3','suite-card-kicker',"Tonight's dinner"))
    const meal=payload&&payload.meal
    if(!meal||meal.state==='unavailable'){
      wrap.append(el('p','suite-card-note','Dinner unavailable'))
      return wrap
    }
    if(meal.state==='removed'){
      wrap.append(el('p','suite-card-note','Meal removed'))
      return wrap
    }
    if(meal.state!=='planned'||!meal.dinner){
      wrap.append(el('p','suite-card-dinner-title','No dinner planned'))
      if(!shared&&payload.app?.href){
        const plan=el('a','suite-card-link','Plan dinner')
        plan.href=payload.app.href
        wrap.append(plan)
      }
      return wrap
    }
    const row=el('div','suite-card-dinner')
    if(meal.dinner.image){
      const img=el('img','suite-card-thumb')
      img.src=meal.dinner.image
      img.alt=''
      row.append(img)
    }
    const copy=el('div','suite-card-dinner-copy')
    copy.append(el('p','suite-card-dinner-title',meal.dinner.title||'Dinner'))
    const serves=meal.dinner.serves?('Serves '+meal.dinner.serves+' · from the meal plan'):'From the meal plan'
    copy.append(el('p','suite-card-note',serves))
    row.append(copy)
    wrap.append(row)
    return wrap
  }
  function tracker(scans){
    const strip=el('ol','suite-card-tracker')
    strip.setAttribute('aria-label','Recipe scan tracker')
    const active=stageIndex(scans?.activeStage)
    const busy=((scans?.counts?.waiting||0)+(scans?.counts?.active||0)+(scans?.counts?.readyForReview||0))>0
    STAGES.forEach((stage,index)=>{
      const item=el('li','suite-card-step')
      const done=busy?index<active:true
      const current=busy&&index===active
      if(done)item.classList.add('is-done')
      if(current)item.classList.add('is-current')
      item.append(el('span','suite-card-step-index',String(index+1)))
      item.append(el('span','suite-card-step-label',stage.label))
      if(done)item.append(el('span','suite-card-step-state','Done'))
      else if(current)item.append(el('span','suite-card-step-state','Current'))
      else item.append(el('span','suite-card-step-state','Upcoming'))
      strip.append(item)
    })
    return strip
  }
  function render(host,input={}){
    if(!host)return
    host.replaceChildren()
    const state=resolveState(input)
    host.dataset.state=state
    host.classList.add('suite-card')
    if(input.compact)host.classList.add('suite-card-compact')
    else host.classList.remove('suite-card-compact')
    if(state==='disabled'){
      host.hidden=true
      return
    }
    host.hidden=false
    if(state==='signed-out'){
      host.append(el('p','suite-card-empty','Sign in to see Kitchen'))
      return
    }
    if(state==='revoked'){
      host.append(el('p','suite-card-empty','Display access revoked'))
      return
    }
    if(state==='locked'){
      host.append(el('p','suite-card-empty','Display locked'))
      return
    }
    if(state==='expired'){
      host.append(el('p','suite-card-empty','Meal summary expired'))
      return
    }
    const payload=(state==='stale'?null:input.payload)||(state==='unreachable'?input.lastKnown:input.payload)||null
    if(state==='stale'){
      host.append(el('p','suite-card-empty','Meal summary is stale'))
      return
    }
    const now=input.now||Date.now()
    const shared=input.view==='shared'
    const header=el('header','suite-card-header')
    const brand=el('div','suite-card-brand')
    const icon=el('span','suite-card-icon','🍲')
    icon.setAttribute('aria-hidden','true')
    brand.append(icon)
    const titles=el('div')
    titles.append(el('strong','suite-card-name','Kitchen'))
    titles.append(el('span','suite-card-sub','The Farm Kitchen'))
    brand.append(titles)
    header.append(brand)
    const pill=pillFor(state,payload,now)
    if(pill.text){
      const badge=el('p',pill.cls)
      badge.append(el('span','suite-card-pill-icon',pill.icon),document.createTextNode(' '+pill.text))
      header.append(badge)
    }
    host.append(header)
    if(state==='unreachable'&&!payload){
      host.append(el('p','suite-card-note','Kitchen status unavailable'))
    }else if(payload){
      if(state==='unreachable')host.append(el('p','suite-card-note','Last known'))
      host.append(mealBlock(payload,shared))
      if(!shared&&!input.compact){
        const counts=el('div','suite-card-counts')
        const grocery=el('div','suite-card-count')
        grocery.append(el('strong',null,String(payload.grocery?.needed??0)),el('span',null,'grocery items needed'))
        const ready=el('div','suite-card-count')
        ready.append(el('strong',null,String(payload.scans?.counts?.readyForReview??0)),el('span',null,'recipes ready to review'))
        counts.append(grocery,ready)
        host.append(counts)
        if(state==='offline'){
          host.append(el('p','suite-card-note','Waiting for the scanner · Starts by itself'))
          host.append(el('p','suite-card-note','Photos are saved. Reading starts again when the scanner is back.'))
        }else if(state==='processing'){
          host.append(tracker(payload.scans))
          host.append(el('p','suite-card-note',(payload.scans?.activeStageLabel||'Reading recipes')+' · '+(payload.scans?.counts?.waiting||0)+' waiting'))
        }else{
          host.append(tracker(payload.scans))
          host.append(el('p','suite-card-note','All caught up'))
        }
      }else if(!shared&&input.compact){
        const chips=el('p','suite-card-chips')
        chips.textContent=(payload.grocery?.needed??0)+' grocery · '+(payload.scans?.counts?.readyForReview??0)+' to review · '+(payload.scans?.counts?.waiting??0)+' waiting'
        host.append(chips)
      }
    }
    const actions=el('div','suite-card-actions')
    const openHref=payload?.app?.href||input.openHref||'/'
    if(state!=='unreachable'&&!shared&&!input.compact&&payload?.actions){
      const ready=payload.scans?.counts?.readyForReview||0
      const primary=ready>0?payload.actions.find(a=>a.id==='review'):payload.actions.find(a=>a.id==='add-recipe')
      if(primary){
        const a=el('a','suite-card-primary',primary.label)
        a.href=primary.href
        actions.append(a)
      }
    }
    const open=el('a',state==='unreachable'||input.compact?'suite-card-primary':'suite-card-link',input.compact?'Open Kitchen →':'Open Kitchen')
    open.href=openHref
    actions.append(open)
    host.append(actions)
    if(payload?.generatedAt&&state!=='signed-out'){
      const generated=Date.parse(payload.generatedAt)
      host.append(el('p','suite-card-fresh','Updated '+minutesAgo(generated,now)+' min ago'))
    }
  }
  root.SuiteCard={render,resolveState}
})(globalThis)
