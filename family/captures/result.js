// v1 worker output is untrusted. Project into an explicit shape, retaining the
// full request only as an idempotency digest in the queue.
import {sanitizeQuality, sanitizeReader, sanitizeRecipe} from './recipe.js'

const text=(value,max)=>typeof value==='string' && value.length<=max
const optional=(value,test)=>value===undefined||test(value)
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]))
const bool=x=>typeof x==='boolean'
function region(box) {
  return Array.isArray(box) && box.length===4 && box.every(x=>Number.isFinite(x)&&x>=0) &&
    box[2]>0 && box[3]>0 && box[0]+box[2]<=1 && box[1]+box[3]<=1
}

export function workerResult(b,pages){
  const known=new Set(pages.map(p=>p.id))
  if(!optional(b.worker,x=>text(x,128)) || !optional(b.resultId,x=>text(x,128)) ||
    !optional(b.timingMs,x=>Number.isSafeInteger(x)&&x>=0) ||
    !Array.isArray(b.evidence)||b.evidence.length>4096)return null
  const result=pick(b,['version','pipeline','hashes','worker','resultId','timingMs'])
  if(b.engines!==undefined){
    if(!Array.isArray(b.engines)||b.engines.length>16||
      !b.engines.every(e=>e&&text(e.name,128)&&text(e.version,128)&&optional(e.failed,bool)))return null
    result.engines=b.engines.map(e=>pick(e,['name','version','failed']))
  }
  if(b.pages!==undefined){
    if(!Array.isArray(b.pages)||b.pages.length>pages.length||
      !b.pages.every(p=>p&&known.has(p.pageId)&&['ok','noisy','retake'].includes(p.status)&&
        optional(p.reason,r=>r===null||text(r,500))))return null
    result.pages=b.pages.map(p=>pick(p,['pageId','status','reason']))
  }
  result.evidence=[]
  for(const e of b.evidence){
    if(!e||!known.has(e.pageId)||!region(e.box)||!text(e.engine,256)||!bool(e.uncertain)||
      !(text(e.reason,128)||(!e.uncertain&&e.reason==null))||
      !optional(e.abstain,bool)||!optional(e.struck,bool)||
      !optional(e.confidence,x=>x===null||(Number.isFinite(x)&&x>=0&&x<=1))||
      !optional(e.kind,x=>text(x,32))||!optional(e.cropRef,x=>x===null||text(x,192))||
      !Array.isArray(e.alternatives)||e.alternatives.length>5||!e.alternatives.every(a=>text(a,500))||
      !(e.abstain?e.raw===null&&e.uncertain:text(e.raw,500)))return null
    result.evidence.push(pick(e,['pageId','box','engine','raw','alternatives','uncertain','reason',
      'confidence','kind','struck','abstain','cropRef']))
  }
  if(b.recipe!==undefined){
    const recipe=sanitizeRecipe(b.recipe)
    if(recipe)result.recipe=recipe
  }
  if(b.quality!==undefined){
    const quality=sanitizeQuality(b.quality)
    if(quality)result.quality=quality
  }
  if(typeof b.transcription==='string')result.transcription=b.transcription.slice(0,100000)
  const reader=sanitizeReader(b)
  result.readerEngine=reader.readerEngine
  if(reader.readerModel)result.readerModel=reader.readerModel
  if(reader.readerTier)result.readerTier=reader.readerTier
  if(reader.readerReason)result.readerReason=reader.readerReason
  return result
}
