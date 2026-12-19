// Public scan-progress labels. Never include recipe text, leases or worker tokens.

export const STAGES=new Set(['queued','reading_pages','structuring','verifying','zoom_checking','ready','failed','manual'])
export const WORKER_STAGES=new Set(['reading_pages','structuring','verifying','zoom_checking','failed'])
export const ONLINE_MS=90000
export const PAGE_LIMIT=512

const LABELS={
  queued:'Waiting for the desktop reader',
  reading_pages:'Reading recipe page…',
  structuring:'Structuring recipe…',
  verifying:'Verifying ingredients & quantities…',
  zoom_checking:'Checking fractions up close…',
  ready:'Ready for review',
  failed:'The reader could not finish. Type the recipe, or retry.',
  manual:'Type the recipe, or retry the reader'
}

export function allowedStage(value) {
  return typeof value==='string' && value.length<=32 && STAGES.has(value)
}

export function allowedWorkerStage(value) {
  return typeof value==='string' && value.length<=32 && WORKER_STAGES.has(value)
}

export function pageCount(value) {
  return Number.isSafeInteger(value) && value>=1 && value<=PAGE_LIMIT ? value : null
}

export function stageLabel(stage,page,totalPages) {
  if (stage==='reading_pages') {
    if (page && totalPages>1) return 'Reading page '+page+' of '+totalPages
    if (page && totalPages===1) return 'Reading recipe page…'
    return LABELS.reading_pages
  }
  return LABELS[stage] || 'Waiting for reader'
}

export function progressPct(stage,page,totalPages) {
  if (stage==='ready' || stage==='failed' || stage==='manual') return 100
  if (stage==='queued') return 8
  if (stage==='structuring') return 78
  if (stage==='verifying') return 90
  if (stage==='zoom_checking') return 95
  if (stage==='reading_pages') {
    const total=totalPages||1, current=Math.min(Math.max(page||1,1),total)
    return Math.min(72, 12+Math.round(60*(current-1)/total)+Math.round(60/total/2))
  }
  return 8
}

export function availability({state,stage,workerOnline,queuePosition,retryAt,now}) {
  if (stage==='ready' || state==='done') return 'Ready for review'
  if (stage==='failed' || stage==='manual' || state==='manual')
    return 'The reader could not finish. Type the recipe, or retry when you are ready.'
  if (!workerOnline)
    return 'Waiting for desktop reader — your scan is safely saved and will start automatically when the desktop reader comes online'
  if (state==='queued' && Number.isFinite(retryAt) && retryAt>now)
    return 'The reader will retry shortly. Your photos are saved safely.'
  if (state==='queued' && queuePosition>=1)
    return queuePosition===1 ? '1 recipe ahead in queue' : queuePosition+' recipes ahead in queue'
  if (state==='queued') return 'Usually ready in about a minute'
  if (stage==='reading_pages' || stage==='structuring' || stage==='verifying' || stage==='zoom_checking' || state==='leased')
    return 'Usually ready in about a minute'
  return 'Usually ready in about a minute'
}

export function estimatedWait({state,stage,workerOnline,queuePosition}) {
  if (stage==='ready' || state==='done' || state==='manual') return null
  if (!workerOnline) return 'when the desktop reader is online'
  if (state==='queued' && queuePosition>=1) return 'about '+(queuePosition+1)+' minutes'
  return 'about a minute'
}
