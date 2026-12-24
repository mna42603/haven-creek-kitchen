(function(){
  if(!document.body||!document.body.hasAttribute('data-suite'))return
  const KEY='kitchen-suite-a11y'
  const root=document.documentElement
  function readLocal(){
    try{return JSON.parse(localStorage.getItem(KEY)||'{}')||{}}catch{return {}}
  }
  function applyLocal(){
    const local=readLocal()
    if(local.contrast==='more')document.body.setAttribute('data-suite-contrast','more')
    else document.body.removeAttribute('data-suite-contrast')
    if(local.reducedMotion===true)document.body.setAttribute('data-suite-motion','reduce')
    else document.body.removeAttribute('data-suite-motion')
  }
  function applyTokens(tokens){
    if(!tokens||typeof tokens!=='object')return
    const colors=tokens.colors||{}
    const map={
      '--suite-ink':colors.ink,'--suite-muted':colors.muted,'--suite-paper':colors.paper,
      '--suite-cream':colors.cream,'--suite-line':colors.line,'--suite-deep':colors.deep,
      '--suite-evergreen':colors.evergreen,'--suite-gold':colors.gold,'--suite-sage':colors.sage,
      '--suite-rust':colors.rust,'--suite-rail':colors.rail,
      '--suite-accent':tokens.accent&&tokens.accent.kitchen,
      '--suite-focus':tokens.focus&&tokens.focus.color,
      '--suite-focus-halo':tokens.focus&&tokens.focus.halo,
      '--suite-focus-width':tokens.focus&&tokens.focus.width,
      '--suite-target':tokens.spacing&&tokens.spacing.target,
      '--suite-gap':tokens.spacing&&tokens.spacing.gap
    }
    for(const [name,value] of Object.entries(map)){
      if(typeof value==='string'&&value)root.style.setProperty(name,value)
    }
    if(tokens.fonts&&typeof tokens.fonts.body==='string')root.style.setProperty('--suite-font-body',tokens.fonts.body)
    if(tokens.fonts&&typeof tokens.fonts.heading==='string')root.style.setProperty('--suite-font-heading',tokens.fonts.heading)
  }
  applyLocal()
  const base=document.body.dataset.suiteBase||''
  const themePath=(!base||base==='/')?'/api/suite/theme':((base.endsWith('/')?base.slice(0,-1):base)+'/api/suite/theme')
  fetch(themePath,{credentials:'same-origin',headers:{Accept:'application/json'}})
    .then(res=>res.ok?res.json():null)
    .then(payload=>{if(payload&&payload.tokens)applyTokens(payload.tokens)})
    .catch(()=>{})
  root.KitchenSuiteTheme={applyTokens,applyLocal,readLocal,saveLocal(next){
    const clean={contrast:next&&next.contrast==='more'?'more':'default',reducedMotion:!!(next&&next.reducedMotion)}
    try{localStorage.setItem(KEY,JSON.stringify(clean))}catch{}
    applyLocal()
    return clean
  }}
})()
