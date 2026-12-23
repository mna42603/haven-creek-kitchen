// Sanitize four-pass worker recipe and quality metadata. Treat every field as data.

const text=(value,max=500)=>typeof value==='string'?value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').trim().slice(0,max):''
const flagReasons=value=>Array.isArray(value)?value.filter(v=>typeof v==='string').map(v=>text(v,160)).filter(Boolean).slice(0,8):[]

export function sanitizeIngredient(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const item={
    raw:text(raw.raw,500),
    quantity:raw.quantity==null?null:text(String(raw.quantity),32)||null,
    unit:raw.unit==null?null:text(String(raw.unit),32)||null,
    item:text(raw.item,150),
    notes:raw.notes==null?null:text(String(raw.notes),200)||null,
    component:text(raw.component,40)||'main',
    uncertain:raw.uncertain===true,
    review_reasons:flagReasons(raw.review_reasons)
  }
  if(!item.item)item.item=item.raw
  item.raw=ingredientLine(item)
  if(!item.item)item.item=item.raw
  if(item.uncertain&&!item.review_reasons.length)item.review_reasons=['Confirm this measurement against the original card']
  if(!item.raw&&!item.item)return null
  return item
}

export function sanitizeRecipe(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const ingredients=(Array.isArray(raw.ingredients)?raw.ingredients:[]).map(sanitizeIngredient).filter(Boolean).slice(0,200)
  const steps=(Array.isArray(raw.steps)?raw.steps:[]).map(s=>text(s,500)).filter(Boolean).slice(0,200)
  const spans=(Array.isArray(raw.uncertain_spans)?raw.uncertain_spans:[]).map(s=>text(s,160)).filter(Boolean).slice(0,50)
  const oven=Number.isInteger(raw.oven_temp_f)?raw.oven_temp_f:null
  return {
    title:text(raw.title,200)||null,
    yield:raw.yield==null?null:text(String(raw.yield),80)||null,
    oven_temp_f:oven,
    ingredients,steps,
    uncertain_spans:spans,
    abstained:raw.abstained===true
  }
}

const READER_TIERS=new Set(['fast','flagship'])
const READER_REASONS=new Set(['manual','missing_fields','parse_failed','uncertainty','quantity_disagreement','nonsensical'])

export function sanitizeReader(raw){
  const engine=raw?.readerEngine==='cloud_fallback'?'cloud_fallback':'local'
  const model=typeof raw?.readerModel==='string'?raw.readerModel.replace(/[^\w.:/-]/g,'').slice(0,80):''
  const tier=engine==='cloud_fallback'&&READER_TIERS.has(raw?.readerTier)?raw.readerTier:null
  const reason=engine==='cloud_fallback'&&READER_REASONS.has(raw?.readerReason)?raw.readerReason:null
  return {readerEngine:engine,readerModel:model||null,readerTier:tier,readerReason:reason}
}

export function sanitizeQuality(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const status=['ok','repaired','failed'].includes(raw.pass2_json_status)?raw.pass2_json_status:'failed'
  const num=(v,fallback=0)=>Number.isFinite(v)?v:fallback
  const count=Math.max(0,Math.min(500,Math.trunc(num(raw.ingredient_count))))
  const flagged=Math.max(0,Math.min(count,Math.trunc(num(raw.flagged_count))))
  return {
    pipeline_version:text(raw.pipeline_version,40)||'four-pass-1',
    pass2_json_status:status,
    ingredient_count:count,
    flagged_count:flagged,
    flagged_ratio:count?Math.round((flagged/count)*1000)/1000:0,
    pass3_used:raw.pass3_used===true,
    pass4_triggered:raw.pass4_triggered===true,
    pass4_checked_count:Math.max(0,Math.trunc(num(raw.pass4_checked_count))),
    pass4_added_flags:Math.max(0,Math.trunc(num(raw.pass4_added_flags))),
    abstained:raw.abstained===true,
    uncertain_spans_count:Math.max(0,Math.trunc(num(raw.uncertain_spans_count)))
  }
}

export function ingredientLine(ing){
  if(!ing||typeof ing!=='object')return ''
  const quantity=ing.quantity==null?'':String(ing.quantity).trim()
  const unit=ing.unit==null?'':String(ing.unit).trim()
  const item=ing.item==null?'':String(ing.item).trim()
  const composed=[quantity,unit,item].filter(Boolean).join(' ')
  const raw=typeof ing.raw==='string'?ing.raw.trim():''
  if(!raw)return composed
  if(!composed)return raw
  const lower=raw.toLowerCase()
  const hasQuantity=!quantity||lower.includes(quantity.toLowerCase())
  const hasItem=!item||lower.includes(item.toLowerCase())
  if(hasQuantity&&hasItem)return raw
  if(!hasQuantity||lower===item.toLowerCase())return composed
  return raw
}

export function ingredientLines(recipe){
  return (recipe?.ingredients||[]).map(ingredientLine).filter(Boolean)
}

function repairIngredientFields(fields,recipe){
  const lines=String(fields.ingredients||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
  const items=recipe?.ingredients||[]
  if(!lines.length||!items.length)return fields.ingredients||''
  return lines.map((line,i)=>{
    const ing=items[i]
    if(!ing)return line
    const item=String(ing.item||'').trim()
    const raw=String(ing.raw||'').trim()
    if(item && line.toLowerCase()===item.toLowerCase())return ingredientLine(ing)||line
    if(raw && line.toLowerCase()===raw.toLowerCase())return ingredientLine(ing)||line
    return line
  }).join('\n')
}

export function fillEmptyFields(fields,recipe){
  const next={...fields}
  if(!recipe)return next
  if(!String(next.title||'').trim()&&recipe.title)next.title=recipe.title
  if(!String(next.yield||'').trim()&&recipe.yield)next.yield=recipe.yield
  if(!String(next.ingredients||'').trim()){
    const lines=ingredientLines(recipe)
    if(lines.length)next.ingredients=lines.join('\n')
  }else next.ingredients=repairIngredientFields(next,recipe)
  if(!String(next.instructions||'').trim()&&recipe.steps?.length)next.instructions=recipe.steps.join('\n')
  return next
}

export function matchIngredientFlag(recipe,index,value){
  const items=recipe?.ingredients||[]
  if(items[index]&&(!value||items[index].raw===value||items[index].item&&value.includes(items[index].item)))return items[index]
  const needle=String(value||'').toLowerCase()
  return items.find(ing=>ing.raw&&needle&&(needle===ing.raw.toLowerCase()||needle.includes((ing.item||'').toLowerCase())))||items[index]||null
}
