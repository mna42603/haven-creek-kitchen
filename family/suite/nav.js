// Allowlisted suite navigation and return hints. Query strings never carry open redirects.

import {safePath} from './config.js'

const DAY=/^\d{4}-\d{2}-\d{2}$/
const FOCUS=/^[a-z][a-z0-9-]{0,47}$/
const FROM=new Set(['calendar','dashboard','kitchen','display','haven-view','homestead'])
const RECIPE_ID=/^[a-z0-9][a-z0-9-]{0,80}$/
const RETURN_KEYS=new Set(['day','focus','from','recipe'])

export function safeDay(value){
  if(typeof value!=='string'||!DAY.test(value))return null
  const ms=Date.parse(value+'T12:00:00Z')
  if(!Number.isFinite(ms))return null
  const iso=new Date(ms).toISOString().slice(0,10)
  return iso===value?value:null
}

export function safeFocus(value){
  return typeof value==='string'&&FOCUS.test(value)?value:null
}

export function safeFrom(value){
  return typeof value==='string'&&FROM.has(value)?value:null
}

export function safeRecipeId(value){
  return typeof value==='string'&&RECIPE_ID.test(value)?value:null
}

export function safeTarget(value,suite){
  const path=safePath(typeof value==='string'?value.split('?')[0]:value)
  if(!path)return null
  if(!suite)return path
  const allowed=new Set([suite.homeHref,suite.kitchenHref,...(suite.apps||[]).map(app=>app.href)])
  const kitchenRoot=suite.kitchenHref||'/'
  if(allowed.has(path))return path
  if(path===kitchenRoot||path.startsWith(kitchenRoot)){
    const rest=path.slice(kitchenRoot.length)
    if(!rest||['','index.html','plan','scan.html','review.html','print.html','display.html'].includes(rest))
      return path
  }
  if(['/','/plan','/scan.html','/review.html','/print.html','/display.html'].includes(path))return path
  return null
}

export function parseReturnHint(input){
  const raw=input&&typeof input==='object'&&!Array.isArray(input)?input:{}
  if(raw.returnTo!==undefined||raw.redirect!==undefined||raw.next!==undefined||raw.url!==undefined||raw.href!==undefined)
    return {error:'redirect-rejected'}
  const day=raw.day===undefined||raw.day===null||raw.day===''?null:safeDay(raw.day)
  if(raw.day&&!day)return {error:'invalid-day'}
  const focus=raw.focus===undefined||raw.focus===null||raw.focus===''?null:safeFocus(raw.focus)
  if(raw.focus&&!focus)return {error:'invalid-focus'}
  const from=raw.from===undefined||raw.from===null||raw.from===''?null:safeFrom(raw.from)
  if(raw.from&&!from)return {error:'invalid-from'}
  const recipe=raw.recipe===undefined||raw.recipe===null||raw.recipe===''?null:safeRecipeId(raw.recipe)
  if(raw.recipe&&!recipe)return {error:'invalid-recipe'}
  return {hint:{v:1,day,focus,recipe,from}}
}

export function hintFromSearch(searchParams){
  if(!searchParams)return parseReturnHint({})
  for(const key of searchParams.keys()){
    if(!RETURN_KEYS.has(key)&&key!=='view')return {error:'redirect-rejected'}
  }
  if(searchParams.has('return')||searchParams.has('returnTo')||searchParams.has('redirect')||searchParams.has('next')||searchParams.has('url'))
    return {error:'redirect-rejected'}
  return parseReturnHint({
    day:searchParams.get('day')||undefined,
    focus:searchParams.get('focus')||undefined,
    from:searchParams.get('from')||undefined,
    recipe:searchParams.get('recipe')||undefined
  })
}

export function hintQuery(hint){
  const params=new URLSearchParams()
  if(hint?.day)params.set('day',hint.day)
  if(hint?.focus)params.set('focus',hint.focus)
  if(hint?.from)params.set('from',hint.from)
  if(hint?.recipe)params.set('recipe',hint.recipe)
  const text=params.toString()
  return text?'?'+text:''
}
