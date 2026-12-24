import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {joinBase,safePath} from './config.js'
import {safeDay} from './nav.js'

const require=createRequire(import.meta.url)
const MealChoices=require('../../meal-choices.js')
const cookbook=JSON.parse(readFileSync(new URL('../../recipes-preview.json',import.meta.url),'utf8'))
const mediaSource=readFileSync(new URL('../../recipe-media.js',import.meta.url),'utf8')
const media=new Map()
for(const match of mediaSource.matchAll(/"([^"]+)": \{\s*"src": "[^"]+",\s*"small": "([^"]+)"/g)){
  if(/^assets\/recipes\/[\w.-]+\.webp$/.test(match[2]))media.set(match[1],match[2])
}

let totals
function kitchenTotals(){
  if(totals)return totals
  const src=readFileSync(new URL('../../ingredients.js',import.meta.url),'utf8')
  const context={}
  vm.createContext(context)
  vm.runInContext(src+'\nthis.KitchenTotals=KitchenTotals;',context)
  totals=context.KitchenTotals
  return totals
}

const DAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
const STAGE_LABEL={
  queued:'Queued',
  reading_pages:'Reading handwriting',
  structuring:'Checking measurements',
  verifying:'Checking measurements',
  zoom_checking:'Checking measurements',
  ready:'Ready to review',
  failed:'Could not finish',
  manual:'Could not finish'
}
const FRESH_MS=5*60*1000
const EXPIRE_MS=15*60*1000

function isoDay(ms){
  const d=new Date(ms)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
function dayMs(day,fallback){
  if(!day)return fallback
  const ms=Date.parse(day+'T12:00:00')
  return Number.isFinite(ms)?ms:fallback
}
function mondayOf(ms){
  const d=new Date(ms)
  d.setHours(12,0,0,0)
  d.setDate(d.getDate()-((d.getDay()+6)%7))
  return isoDay(d.getTime())
}
function mealType(entry){
  return ['Breakfast','Lunch','Dinner','Snack','Prep'].includes(entry.meal)?entry.meal:entry.day?'Dinner':'Prep'
}
function weekPlan(data,ms){
  if(!data||typeof data!=='object')return null
  const monday=mondayOf(ms)
  if(data.weekStart===monday&&Array.isArray(data.plan))return data
  const week=data.weeks&&data.weeks[monday]
  if(week&&Array.isArray(week.plan))return {...data,...week,weekStart:monday}
  if(Array.isArray(data.plan)&&(!data.weekStart||data.weekStart===monday))return data
  return {plan:[],stock:{},bought:{},optional:false,ingredientChoices:{}}
}

function recipesFor(publications){
  return [...cookbook,...(publications?publications.list():[])]
}

function dinnerFor(planData,recipes,basePath,ms){
  const day=isoDay(ms)
  if(!planData)return {day,dinner:null,state:'none'}
  const week=weekPlan(planData,ms)
  if(!week)return {day,dinner:null,state:'unavailable'}
  const weekday=DAYS[new Date(ms).getDay()]
  const entry=(week.plan||[]).find(item=>item&&item.day===weekday&&mealType(item)==='Dinner')
  if(!entry)return {day,dinner:null,state:'none'}
  const recipe=recipes.find(r=>r.id===entry.id)
  if(!recipe)return {day,dinner:null,state:'removed',recipeId:typeof entry.id==='string'?entry.id:null}
  if(!MealChoices.ready(recipe)||typeof recipe.title!=='string'||!recipe.title.trim())
    return {day,dinner:null,state:'unavailable'}
  const serves=Number.isFinite(recipe.servings)?Math.max(1,Math.round(recipe.servings*(entry.batches||1))):null
  const imageRel=media.get(recipe.id)
  const dinner={id:recipe.id,title:recipe.title.trim().slice(0,120)}
  if(serves)dinner.serves=serves
  if(imageRel)dinner.image=joinBase(basePath,imageRel)
  return {day,dinner,state:'planned'}
}

function groceryNeeded(planData,recipes,ms){
  try{
    const week=weekPlan(planData||{},ms)||{plan:[],stock:{},bought:{}}
    const KT=kitchenTotals()
    const entries=MealChoices.shoppingEntries(week.plan||[],recipes,!!week.optional)
    const analyzed=KT.analyze(entries,!!week.optional,week.ingredientChoices||{})
    const rows=KT.shopping(analyzed.groups,week.stock||{})
    const bought=week.bought&&typeof week.bought==='object'?week.bought:{}
    return rows.filter(row=>bought[row.key]!==row.text).length
  }catch{
    return 0
  }
}

function emptyScans(){
  return {counts:{waiting:0,active:0,readyForReview:0,completed:0},activeStage:null,activeStageLabel:null,readerOnline:false}
}

export function parseDay(url,now){
  const raw=url.searchParams.get('day')
  if(raw===null||raw==='')return isoDay(now())
  return safeDay(raw)
}

export function suiteStatus({view,space,user,planRow,suite,now,version,captures,publications,day,backup}){
  const generated=now()
  const when=dayMs(day,generated)
  const basePath=suite?.basePath||'/'
  const recipes=recipesFor(publications)
  let planData=null
  if(planRow?.data){
    try{planData=JSON.parse(planRow.data)}catch{planData=null}
  }
  const meal=planRow&&planData===null?{day:isoDay(when),dinner:null,state:'unavailable'}:dinnerFor(planData,recipes,basePath,when)
  const shared={
    contractVersion:1,
    view:'shared',
    app:{id:'kitchen',name:'Kitchen',href:joinBase(basePath)},
    generatedAt:new Date(generated).toISOString(),
    freshUntil:new Date(generated+FRESH_MS).toISOString(),
    expiresAt:new Date(generated+EXPIRE_MS).toISOString(),
    meal
  }
  if(view==='shared')return shared
  const scans=captures&&typeof captures.suiteScans==='function'?captures.suiteScans(space.id):emptyScans()
  const pending=(scans.counts.waiting||0)+(scans.counts.active||0)>0
  const health=pending&&!scans.readerOnline?'degraded':'ok'
  const actions=[
    {id:'add-recipe',label:'Add Recipe',href:joinBase(basePath,'scan.html')},
    {id:'open',label:'Open Kitchen',href:joinBase(basePath)}
  ]
  if(scans.counts.readyForReview>0)
    actions.splice(1,0,{id:'review',label:'Review '+scans.counts.readyForReview+' recipe'+(scans.counts.readyForReview===1?'':'s'),href:joinBase(basePath,'review.html')})
  for(const action of actions){
    if(!safePath(action.href))action.href=joinBase(basePath)
  }
  const backupView=backup&&typeof backup==='object'?{
    configured:!!backup.configured,
    lastStatus:typeof backup.lastStatus==='string'?backup.lastStatus:'unconfigured',
    stale:!!backup.stale
  }:{configured:false,lastStatus:'unconfigured',stale:false}
  return {
    ...shared,
    view:'management',
    service:{health,version:typeof version==='string'&&version?version.slice(0,40):'1'},
    grocery:{needed:groceryNeeded(planData,recipes,when)},
    scans:{
      counts:{
        waiting:scans.counts.waiting|0,
        active:scans.counts.active|0,
        readyForReview:scans.counts.readyForReview|0,
        completed:scans.counts.completed|0
      },
      activeStage:scans.activeStage,
      activeStageLabel:scans.activeStage?STAGE_LABEL[scans.activeStage]||scans.activeStage:null,
      readerOnline:!!scans.readerOnline
    },
    diagnostics:{
      workerOnline:!!scans.readerOnline,
      backup:backupView
    },
    actions
  }
}

export function canManage(user,identity){
  const role=identity?.role
  if(identity?.mode==='display'||role==='display'||role==='restricted')return false
  if(role==='owner')return true
  return !!(user&&(user.owner||user.admin))
}

export function parseView(url){
  const view=url.searchParams.get('view')
  if(view===null||view==='')return 'shared'
  if(view==='shared'||view==='management')return view
  return null
}

export const unavailableBody={contractVersion:1,service:{health:'unavailable'}}
