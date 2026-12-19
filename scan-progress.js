'use strict';
(function(root){
 const pending=job=>job&&(job.state==='queued'||job.state==='leased');
 const STEPS=[
  {id:'uploaded',label:'Uploaded'},
  {id:'queued',label:'Queued'},
  {id:'reading',label:'Reading handwriting'},
  {id:'checking',label:'Checking measurements'},
  {id:'ready',label:'Ready to review'}
 ];
 function view(job){
  if(!job||typeof job!=='object')return null;
  const stage=typeof job.stage==='string'?job.stage:(job.state==='done'?'ready':job.state==='manual'?'manual':job.state==='leased'?'reading_pages':job.state==='queued'?'queued':null);
  const pct=Number.isFinite(job.progressPct)?Math.max(0,Math.min(100,job.progressPct)):
   stage==='ready'||stage==='manual'||stage==='failed'?100:stage==='zoom_checking'?95:stage==='verifying'?90:stage==='structuring'?78:stage==='reading_pages'?40:8;
  const stageLabel=typeof job.stageLabel==='string'&&job.stageLabel?job.stageLabel:
   stage==='reading_pages'&&job.page&&job.totalPages>1?'Reading page '+job.page+' of '+job.totalPages:
   stage==='structuring'?'Structuring recipe…':
   stage==='verifying'?'Verifying ingredients & quantities…':
   stage==='zoom_checking'?'Checking fractions up close…':
   stage==='ready'?'Ready for review':
   stage==='failed'||stage==='manual'?'Type the recipe, or retry the reader':
   job.state==='leased'?'Reading now':'Queued for the reader';
  let availability=typeof job.availability==='string'?job.availability:'';
  if(!availability){
   if(job.workerOnline===false&&pending(job))
    availability='Waiting for scanner — saved safely. It will start by itself when the scanner is back.';
   else if(job.state==='queued'&&job.queuePosition>=1)
    availability=job.queuePosition===1?'1 recipe ahead in queue':job.queuePosition+' recipes ahead in queue';
   else if(pending(job))availability='Usually ready in about a minute';
   else if(stage==='ready')availability='Ready for review';
   else if(stage==='failed'||stage==='manual')availability='The reader could not finish. Type the recipe, or retry when you are ready.';
  }
  const elapsed=Number.isFinite(job.elapsedSec)&&job.elapsedSec>0?' Working for '+job.elapsedSec+'s.':'';
  return {
   pending:pending(job),
   ready:job.state==='done'||stage==='ready',
   failed:job.state==='manual'||stage==='failed'||stage==='manual',
   stage,stageLabel,availability:availability+elapsed,progressPct:pct,
   review:job.state==='done'||stage==='ready'
  };
 }
 function trackerStep(job,opts){
  const uploaded=opts&&opts.uploaded===true;
  if(opts&&opts.uploadFailed)return {index:0,id:'uploaded',failed:false,uploadFailed:true};
  if(!job){
   if(uploaded)return {index:1,id:'queued',failed:false};
   return {index:0,id:'uploaded',failed:false};
  }
  const stage=typeof job.stage==='string'?job.stage:(job.state==='done'?'ready':job.state==='manual'?'manual':job.state==='leased'?'reading_pages':job.state==='queued'?'queued':null);
  if(job.state==='manual'||stage==='failed'||stage==='manual')return {index:2,id:'failed',failed:true};
  if(job.state==='done'||stage==='ready')return {index:4,id:'ready',failed:false};
  if(stage==='structuring'||stage==='verifying'||stage==='zoom_checking')return {index:3,id:'checking',failed:false};
  if(stage==='reading_pages'||job.state==='leased')return {index:2,id:'reading',failed:false};
  if(stage==='queued'||job.state==='queued')return {index:1,id:'queued',failed:false};
  if(uploaded)return {index:1,id:'queued',failed:false};
  return {index:0,id:'uploaded',failed:false};
 }
 function liveLine(job,opts){
  const step=trackerStep(job,opts);
  if(opts&&opts.uploadFailed)return "Couldn't upload yet. We'll retry when you're back online.";
  if(step.failed)return "Couldn't read this one. Your photos are safe.";
  const parts=[];
  if(step.id==='uploaded')parts.push('Uploaded');
  else if(step.id==='queued')parts.push('Queued');
  else if(step.id==='reading')parts.push('Reading handwriting');
  else if(step.id==='checking')parts.push('Checking measurements');
  else if(step.id==='ready')parts.push('Ready to review');
  if(job&&job.stage==='reading_pages'&&job.page&&job.totalPages>1)
   parts.push('Reading page '+job.page+' of '+job.totalPages);
  if(job&&job.workerOnline===false&&pending(job))
   parts.push('Waiting for scanner — saved safely. It will start by itself when the scanner is back.');
  else if(step.id==='ready'){
   const n=Number.isInteger(job&&job.flaggedCount)?job.flaggedCount:0;
   if(n>0)parts.push(n===1?'1 ingredient to double-check':n+' ingredients to double-check');
  }else if(step.id!=='uploaded'&&!(opts&&opts.uploadFailed))
   parts.push('Usually ready in about a minute');
  return parts.join(' · ');
 }
 function tracker(job,opts){
  const step=trackerStep(job,opts);
  const current=step.failed?2:step.index;
  return {
   steps:STEPS.map((s,i)=>({
    ...s,
    state:step.failed&&i===2?'failed':i<current?'done':i===current?'current':'upcoming',
    number:i+1
   })),
   current:current+1,
   total:5,
   failed:!!step.failed,
   uploadFailed:!!(opts&&opts.uploadFailed),
   ready:step.id==='ready',
   label:step.failed?"Couldn't read this one":STEPS[current].label,
   live:liveLine(job,opts),
   compact:'Step '+(current+1)+' of 5 · '+(step.failed?"Couldn't read this one":STEPS[current].label),
   flaggedCount:Number.isInteger(job&&job.flaggedCount)?job.flaggedCount:0,
   captureId:opts&&opts.captureId||null
  };
 }
 function countsOf(data){
  const counts=data&&data.counts?data.counts:data;
  const n=k=>Number.isInteger(counts&&counts[k])&&counts[k]>=0?counts[k]:0;
  return {waiting:n('waiting'),active:n('active'),readyForReview:n('readyForReview'),completed:n('completed')};
 }
 function chipLabels(counts){
  const c=countsOf(counts);
  const chips=[{id:'waiting',label:c.waiting+' waiting'},{id:'readyForReview',label:c.readyForReview+' ready to review'}];
  if(c.completed>0)chips.push({id:'completed',label:c.completed+' completed'});
  return chips;
 }
 function el(tag,text){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  return node;
 }
 function mount(root,state){
  if(!root)return null;
  const job=state&&state.job;
  const viewState=tracker(job,state);
  root.replaceChildren();
  root.classList.add('pizza-tracker');
  root.hidden=false;
  root.dataset.step=String(viewState.current);
  if(viewState.failed)root.dataset.failed='true';
  else delete root.dataset.failed;
  const heading=el('p',viewState.compact);
  heading.className='pizza-tracker-compact';
  const list=el('ol');
  list.className='pizza-tracker-steps';
  list.setAttribute('aria-label','Recipe processing steps');
  for(const step of viewState.steps){
   const item=el('li');
   item.className='pizza-step pizza-step-'+step.state;
   item.dataset.state=step.state;
   const dot=el('span',step.state==='done'?'✓':String(step.number));
   dot.className='pizza-step-dot';
   dot.setAttribute('aria-hidden','true');
   const label=el('span',step.label);
   label.className='pizza-step-label';
   const status=el('span',step.state==='done'?'Done':step.state==='current'?'Current':step.state==='failed'?'Needs attention':'Upcoming');
   status.className='pizza-step-status';
   item.append(dot,label,status);
   if(step.state==='current'||step.state==='failed')item.setAttribute('aria-current','step');
   list.append(item);
  }
  const live=el('p',viewState.live);
  live.className='pizza-tracker-live';
  live.setAttribute('aria-live','polite');
  const leave=el('p',"You can leave this page. We'll keep going.");
  leave.className='pizza-tracker-leave';
  root.append(heading,list,live,leave);
  if(viewState.failed){
   const safe=el('p','Your photos are safe.');
   safe.className='pizza-tracker-safe';
   root.append(safe);
  }
  const chips=el('div');
  chips.className='pizza-batch-chips';
  const counts=countsOf(state&&state.counts);
  for(const chip of chipLabels(counts)){
   const button=el('button',chip.label);
   button.type='button';
   button.className='pizza-chip';
   button.dataset.chip=chip.id;
   button.setAttribute('aria-expanded','false');
   chips.append(button);
  }
  const drawer=el('div');
  drawer.className='pizza-batch-drawer';
  drawer.hidden=true;
  drawer.setAttribute('role','region');
  drawer.setAttribute('aria-label','Recipes in this batch');
  chips.addEventListener('click',event=>{
   const button=event.target.closest('button.pizza-chip');
   if(!button)return;
   const open=drawer.hidden;
   drawer.hidden=!open;
   for(const chip of chips.querySelectorAll('.pizza-chip'))chip.setAttribute('aria-expanded',String(open));
   if(open&&typeof state.onBatch==='function')state.onBatch(drawer);
  });
  root.append(chips,drawer);
  const actions=el('div');
  actions.className='pizza-tracker-actions';
  if(viewState.ready&&state.captureId){
   const review=el('a','Review recipe');
   review.className='button primary';
   review.href='review.html?capture='+encodeURIComponent(state.captureId);
   actions.append(review);
   if(viewState.flaggedCount>0){
    const badge=el('span',viewState.flaggedCount===1?'1 ingredient to double-check':viewState.flaggedCount+' ingredients to double-check');
    badge.className='pizza-flag-badge';
    actions.append(badge);
   }
  }
  if(viewState.failed){
   if(typeof state.onRetry==='function'){
    const retry=el('button','Try again');
    retry.type='button';
    retry.className='primary';
    retry.addEventListener('click',()=>state.onRetry());
    actions.append(retry);
   }
   const type=el('a','Type it instead');
   type.className='button';
   type.href=state.captureId?'scan.html?type=1&capture='+encodeURIComponent(state.captureId):'scan.html?type=1';
   actions.append(type);
  }
  if(state.showAddAnother){
   const add=el('a','Add another recipe');
   add.className='button';
   add.href='scan.html';
   if(typeof state.onAddAnother==='function'){
    add.addEventListener('click',event=>{event.preventDefault();state.onAddAnother();});
   }
   actions.append(add);
  }
  if(actions.childNodes.length)root.append(actions);
  return viewState;
 }
 function fillBatch(drawer,rows){
  if(!drawer)return;
  drawer.replaceChildren();
  const list=el('ul');
  list.className='pizza-batch-list';
  for(const row of Array.isArray(rows)?rows:[]){
   if(!row||!row.id)continue;
   const item=el('li');
   const job=row.job;
   const mapped=tracker(job,{uploaded:true,captureId:row.id});
   const title=el('strong',row.title||('Recipe '+String(row.id).slice(0,6)));
   const status=el('span',mapped.failed?"Couldn't read this one":mapped.label);
   item.append(title,status);
   if(mapped.ready){
    const link=el('a','Review recipe');
    link.href='review.html?capture='+encodeURIComponent(row.id);
    item.append(link);
   }
   list.append(item);
  }
  if(!list.childNodes.length)drawer.append(el('p','No recipes in this batch yet.'));
  else drawer.append(list);
 }
 root.ScanProgress={view,pending,tracker,countsOf,chipLabels,mount,fillBatch,STEPS};
})(globalThis);
