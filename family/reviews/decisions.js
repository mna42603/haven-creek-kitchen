import {agrees} from './measurement.js'
import {matchIngredientFlag} from '../captures/recipe.js'
// Decisions belong to one immutable content snapshot. Never import a client's
// approval flags, reviewer identity, evidence coordinates or normalized totals.
export function reject(status=400) {
  throw Object.assign(Error('Review request rejected'),{status})
}

const units=new Set(['cup','tsp','tbsp','g','kg','oz','lb','ml','l','qt','count','slice'])
const rows=s=>(s||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
const valid=(s,max)=>typeof s==='string' && s.trim() && s.length<=max

export function quantity(s) {
  if (!valid(s,32)) return false
  const m=s.match(/^(?:(\d+) )?(\d+)\/(\d+)$/)
  if (m) return +m[3]>0 && (+m[1]>0 || +m[2]>0)
  return /^\d+(?:\.\d+)?$/.test(s) && +s>0
}

function ingredient(line) {
  if (line?.kind==='manual') return {kind:'manual'}
  if (line?.kind==='component' && valid(line.ref,64) && quantity(line.batches))
    return {kind:'component',ref:line.ref,batches:line.batches}
  if (line?.kind!=='exact' || !valid(line.name,150) || !units.has(line.unit) || !quantity(line.quantity)) reject()
  return {kind:'exact',name:line.name.trim(),quantity:line.quantity,unit:line.unit}
}

export function questions(snapshot,answers) {
  const {fields,pages,evidence,readings}=snapshot
  const list=[]
  function add(field,label,value,kind='text',index=null) {
    const e=evidence[index]
    const answer=answers.get(field)
    // A field is not evidence for page one simply because it came first.
    const pageId=e?.pageId ?? answer?.pageId ?? snapshot.pageLinks?.[field]
    const p=pages.find(p=>p.id===pageId) || (pages.length===1?pages[0]:undefined)
    list.push({field,label,value:value||'',kind,pageId:p?.id,box:e?.box||p?.crop,index,
      alternatives:e?.alternatives,reason:e?.reason,outcome:answer?.outcome||null,line:answer?.line})
  }
  add('title','Recipe name',fields.title)
  add('yield','Yield as written',fields.yield)
  const items=rows(fields.ingredients)
  if (!items.length) add('ingredients','Add ingredients, one per line','')
  items.forEach((value,i)=>{
    add('ingredient.'+i,'Ingredient '+(i+1),value,'ingredient')
    const flag=matchIngredientFlag(snapshot.recipe,i,value)
    if(flag?.uncertain){
      const q=list[list.length-1]
      q.uncertain=true
      q.review_reasons=Array.isArray(flag.review_reasons)?flag.review_reasons:[]
    }
  })
  add('instructions','Directions, times and temperatures',fields.instructions)
  for (const [key,label] of [['source','Recipe source'],['notes','Notes'],['story','Family story']])
    if (fields[key]?.trim()) add(key,label,fields[key])
  evidence.forEach((e,i)=>{
    if (e.abstain || e.struck || e.uncertain || !e.raw || e.alternatives?.length)
      add('reading.'+i,'Compare this reading with the original',readings[i]??e.raw,'evidence',i)
  })
  add('complete','Are all pages, choices, amounts and components accounted for?',
    'Check for duplicates, missing steps and unresolved readings before confirming.','complete')
  return list
}

export function decision(q,body,snapshot) {
  const {outcome,value,memory=''}=body
  if (!q || !['yes','correct','unsure'].includes(outcome) || typeof memory!=='string' || memory.length>4000) reject()
  const event={field:q.field,outcome,previous:q.value,memory:memory.trim(),pageId:q.pageId,box:q.box,index:q.index}
  if (q.kind==='ingredient' && snapshot.pages?.length>1) {
    const page=snapshot.pages.find(p=>p.id===(body.pageId??q.pageId))
    if (!page && (outcome!=='unsure' || body.pageId!==undefined)) reject()
    if (page) {
      event.pageId=page.id
      event.box=page.crop
      if (outcome==='correct') (snapshot.pageLinks??={})[q.field]=page.id
    }
  }
  if (outcome==='yes') {
    const blankOk=(q.field==='yield'||q.field==='instructions') && !String(q.value||'').trim()
    if ((!q.value.trim() && !blankOk) || /\[check\b/i.test(q.value)) reject()
    if (q.kind==='ingredient') event.line=ingredient(body.line)
    if (event.line?.kind==='exact' && !agrees(q.value,event.line)) reject()
  }
  if (outcome==='correct') {
    if (q.kind==='complete' || typeof value!=='string' || value.length>100000) reject()
    const next=value.trim()
    const blankOk=q.field==='yield'||q.field==='instructions'||q.field==='ingredients'
    if ((!next && !blankOk) || next===q.value) reject()
    event.value=next
    if (q.kind==='evidence') snapshot.readings[q.index]=event.value
    else if (q.kind==='ingredient') {
      const items=rows(snapshot.fields.ingredients)
      items[Number(q.field.split('.')[1])]=event.value
      snapshot.fields.ingredients=items.join('\n')
    } else snapshot.fields[q.field]=event.value
  }
  return event
}

// Input to #24's evaluate(). Publication must supply its own exact revision ID.
export function projection(record) {
  return {
    approved:record.approved?record.id:null,openEssential:record.openEssential,
    lines:record.questions.filter(q=>q.kind==='ingredient').map(q=>({
      ...q.line,key:record.id+'/'+q.field,raw:q.value,
      confirmed:q.outcome==='yes',resolved:record.openEssential===0
    }))
  }
}
