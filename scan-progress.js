'use strict';
(function(root){
 const pending=job=>job&&(job.state==='queued'||job.state==='leased');
 const STEPS=[
  {id:'uploaded',label:'Uploaded',theme:'Saved'},
  {id:'queued',label:'Queued',theme:'Tucked In'},
  {id:'reading',label:'Reading handwriting',theme:'Deciphering Script'},
  {id:'checking',label:'Checking measurements',theme:'Typesetting Card'},
  {id:'ready',label:'Ready to review',theme:'Fresh Off the Press!'}
 ];
 const HEADINGS={
  uploaded:'Saving your card…',
  saved:'Saved on this device',
  queued:'Waiting for the reader',
  reading:'Reading handwriting',
  structuring:'Organizing the recipe',
  verifying:'Verifying amounts',
  zoom_checking:'Checking handwriting up close',
  checking:'Checking measurements',
  ready:'Ready to review',
  failed:'Could not read this recipe',
  uploadFailed:"Couldn't upload yet",
  interrupted:'Upload was interrupted',
  offline:'Reader is offline'
 };
 const SVG_NS='http://www.w3.org/2000/svg';
 const mounts=new WeakMap();
 const ART_BASE='assets/scan-153/';
 let artPromise=null;
 function validCount(value){
  return Number.isSafeInteger(value)&&value>=1?value:null;
 }
 function jobStage(job){
  if(!job||typeof job!=='object')return null;
  return typeof job.stage==='string'?job.stage:(job.state==='done'?'ready':job.state==='manual'?'manual':job.state==='leased'?'reading_pages':job.state==='queued'?'queued':null);
 }
 function view(job){
  if(!job||typeof job!=='object')return null;
  const stage=jobStage(job);
  const pct=Number.isFinite(job.progressPct)?Math.max(0,Math.min(100,job.progressPct)):
   stage==='ready'||stage==='manual'||stage==='failed'?100:stage==='zoom_checking'?95:stage==='verifying'?90:stage==='structuring'?78:stage==='reading_pages'?40:8;
  const page=validCount(job.page),total=validCount(job.totalPages);
  const stageLabel=typeof job.stageLabel==='string'&&job.stageLabel?job.stageLabel:
   stage==='reading_pages'&&page&&total?(total>1?'Reading page '+page+' of '+total:'Reading page '+page):
   stage==='structuring'?'Organizing the recipe':
   stage==='verifying'?'Verifying amounts':
   stage==='zoom_checking'?'Checking handwriting up close':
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
   if(uploaded)return {index:0,id:'saved',failed:false,saved:true};
   return {index:0,id:'uploaded',failed:false};
  }
  const stage=jobStage(job);
  if(job.state==='manual'||stage==='failed'||stage==='manual')return {index:2,id:'failed',failed:true};
  if(job.state==='done'||stage==='ready')return {index:4,id:'ready',failed:false};
  if(stage==='structuring'||stage==='verifying'||stage==='zoom_checking')return {index:3,id:'checking',failed:false,stage};
  if(stage==='reading_pages'||job.state==='leased')return {index:2,id:'reading',failed:false};
  if(stage==='queued'||job.state==='queued')return {index:1,id:'queued',failed:false};
  if(uploaded)return {index:0,id:'saved',failed:false,saved:true};
  return {index:0,id:'uploaded',failed:false};
 }
 function pagePhrase(job){
  const page=validCount(job&&job.page),total=validCount(job&&job.totalPages);
  if(jobStage(job)!=='reading_pages'||!page||!total)return '';
  return total>1?'Reading page '+page+' of '+total:'Reading page '+page;
 }
 function liveLine(job,opts){
  const step=trackerStep(job,opts);
  if(opts&&opts.uploadFailed)return opts.interrupted?"Upload was interrupted. Your photos are still on this device.":"Couldn't upload yet. We'll retry when you're back online.";
  if(step.failed)return "Couldn't read this one. Your photos are safe.";
  if(step.saved)return 'Saved on this device. The reader has not started.';
  const parts=[];
  if(step.id==='uploaded')parts.push('Uploading');
  else if(step.id==='queued')parts.push(job&&job.workerOnline===false?'Waiting':'Queued');
  else if(step.id==='reading')parts.push('Reading handwriting');
  else if(jobStage(job)==='structuring')parts.push('Organizing the recipe');
  else if(jobStage(job)==='verifying')parts.push('Verifying amounts');
  else if(jobStage(job)==='zoom_checking')parts.push('Checking handwriting up close');
  else if(step.id==='checking')parts.push('Checking measurements');
  else if(step.id==='ready')parts.push('Ready to review');
  const pages=pagePhrase(job);
  if(pages)parts.push(pages);
  if(job&&job.workerOnline===false&&pending(job))
   parts.push('Waiting for scanner — saved safely. It will start by itself when the scanner is back.');
  else if(step.id==='ready'){
   const n=Number.isInteger(job&&job.flaggedCount)?job.flaggedCount:0;
   if(n>0)parts.push(n===1?'1 ingredient to double-check':n+' ingredients to double-check');
  }
  return parts.join(' · ');
 }
 function tracker(job,opts){
  const step=trackerStep(job,opts);
  const current=step.failed?2:step.saved?0:step.index;
  const theme=step.failed?'An ink blot over this line':step.saved?'Saved':STEPS[current].theme;
  const stage=jobStage(job);
  let heading=HEADINGS.uploaded;
  if(step.uploadFailed)heading=opts&&opts.interrupted?HEADINGS.interrupted:HEADINGS.uploadFailed;
  else if(step.failed)heading=HEADINGS.failed;
  else if(job&&job.workerOnline===false&&pending(job))heading=HEADINGS.offline;
  else if(step.saved)heading=HEADINGS.saved;
  else if(stage==='structuring')heading=HEADINGS.structuring;
  else if(stage==='verifying')heading=HEADINGS.verifying;
  else if(stage==='zoom_checking')heading=HEADINGS.zoom_checking;
  else heading=HEADINGS[step.id]||HEADINGS.uploaded;
  return {
   steps:STEPS.map((s,i)=>({
    ...s,
    state:step.failed&&i===2?'failed':step.saved&&i===0?'current':i<current?'done':i===current?'current':'upcoming',
    number:i+1
   })),
   current:current+1,
   total:5,
   failed:!!step.failed,
   uploadFailed:!!(opts&&opts.uploadFailed),
   saved:!!step.saved,
   ready:step.id==='ready',
   id:step.id,
   label:step.failed?"Couldn't read this one":step.saved?'Saved':STEPS[current].label,
   theme,
   heading,
   live:liveLine(job,opts),
   compact:'Step '+(current+1)+' of 5 · '+(step.failed?"Couldn't read this one":step.saved?'Saved':STEPS[current].label),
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
  const chips=[];
  if(c.waiting>0)chips.push({id:'waiting',label:c.waiting===1?'1 waiting':c.waiting+' waiting'});
  if(c.active>0)chips.push({id:'active',label:c.active===1?'1 reading now':c.active+' reading now'});
  if(c.readyForReview>0)chips.push({id:'readyForReview',label:c.readyForReview+' ready to review'});
  if(c.completed>0)chips.push({id:'completed',label:c.completed+' completed'});
  return chips;
 }
 function sceneMode(viewState,step,job){
  if(viewState.uploadFailed)return 'uploadFailed';
  if(viewState.failed)return 'attention';
  if(viewState.ready)return 'ready';
  if(job&&job.workerOnline===false&&pending(job))return 'offline';
  if(viewState.saved)return 'saved';
  if(step.id==='queued')return 'queued';
  if(step.id==='uploaded')return 'upload';
  const stage=jobStage(job);
  if(stage==='zoom_checking')return 'zoom';
  if(stage==='structuring')return 'structuring';
  if(stage==='verifying')return 'verifying';
  if(stage==='reading_pages'||step.id==='reading')return 'reading';
  return 'reading';
 }
 function reducedMotion(){
  try{return !!(root.matchMedia&&root.matchMedia('(prefers-reduced-motion: reduce)').matches);}
  catch{return false;}
 }
 function lensMotion(job,opts,mode){
  const zooming=mode==='zoom'||jobStage(job)==='zoom_checking';
  if(!zooming)return 'off';
  if(reducedMotion())return 'still';
  if(opts&&(opts.paused||opts.uploadFailed))return 'still';
  if(!job||job.workerOnline===false||job.state!=='leased')return 'still';
  if(typeof document!=='undefined'&&document.hidden)return 'still';
  return 'active';
 }
 function recipeTitle(job,state){
  const raw=(state&&typeof state.title==='string'&&state.title.trim())||(job&&typeof job.title==='string'&&job.title.trim())||'';
  return raw||'Family Recipe';
 }
 function draftLines(job,state){
  if(state&&Array.isArray(state.lines)&&state.lines.length)return state.lines.filter(Boolean).slice(0,5);
  const recipe=job&&job.result&&job.result.recipe;
  const items=recipe&&Array.isArray(recipe.ingredients)?recipe.ingredients:[];
  return items.map(ing=>ing&& (ing.raw||[ing.quantity,ing.unit,ing.item].filter(Boolean).join(' '))).filter(Boolean).slice(0,5);
 }
 function flagIndexOf(job){
  const recipe=job&&job.result&&job.result.recipe;
  const items=recipe&&Array.isArray(recipe.ingredients)?recipe.ingredients:[];
  const index=items.findIndex(ing=>ing&&ing.uncertain);
  return index>=0?index:null;
 }
 function verifiedPoint(job,state){
  if(state&&state.point&&[state.point.x,state.point.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1))return state.point;
  const api=root.FractionReview;
  if(!api||!job)return null;
  const pages=state&&Array.isArray(state.pages)?state.pages:[];
  const plan=api.reviewPlan(job,pages);
  const hit=plan.regions.find(row=>row.region&&api.measuredBox(row.region.box));
  if(!hit||!hit.region)return null;
  const box=hit.region.box;
  return {x:box[0]+box[2]/2,y:box[1]+box[3]/2};
 }
 function statusSentence(job,state,viewState,step){
  if(viewState.uploadFailed)return viewState.live;
  if(viewState.failed)return "Couldn't read this one. Your photos are safe.";
  if(viewState.saved)return 'Saved on this device. The reader has not started.';
  if(step.id==='queued'|| (job&&job.workerOnline===false&&pending(job))){
   if(job&&job.workerOnline===false)
    return 'Waiting for scanner — saved safely. It will start by itself when the scanner is back.';
   const n=job&&Number.isInteger(job.queuePosition)?job.queuePosition:0;
   if(n>=1)return (n===1?'1 recipe ahead in queue':n+' recipes ahead in queue')+' · your card is marked and waiting its turn.';
   return 'Your card is marked and waiting its turn.';
  }
  const mapped=view(job);
  if(mapped&&mapped.stageLabel)return mapped.stageLabel;
  if(mapped&&mapped.availability)return mapped.availability;
  return viewState.live;
 }
 function metaLine(job,state,viewState){
  const title=recipeTitle(job,state);
  const bits=[title];
  const pages=pagePhrase(job);
  if(pages)bits.push(pages);
  else if(job&&job.state==='queued'&&job.queuePosition>=1)
   bits.push(job.queuePosition===1?'1 recipe ahead in queue':job.queuePosition+' recipes ahead in queue');
  else if(viewState.ready&&viewState.flaggedCount>0)
   bits.push(viewState.flaggedCount===1?'1 ingredient to double-check':viewState.flaggedCount+' ingredients to double-check');
  else if(viewState.failed)bits.push('Photos are safe');
  else if(viewState.saved)bits.push('No reader job yet');
  else if(viewState.ready)bits.push('Ready to review');
  else if(jobStage(job)==='structuring')bits.push('Organizing the recipe');
  else if(jobStage(job)==='verifying')bits.push('Verifying amounts');
  else if(jobStage(job)==='zoom_checking')bits.push('Checking handwriting up close');
  return bits.join(' · ');
 }
 function el(tag,text){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  return node;
 }
 function svgEl(tag,attrs){
  const node=document.createElementNS(SVG_NS,tag);
  if(attrs)for(const key of Object.keys(attrs))node.setAttribute(key,attrs[key]);
  return node;
 }
 function setText(node,text){
  if(node&&node.textContent!==text)node.textContent=text;
 }
 function setAttr(node,name,value){
  if(!node)return;
  if(value==null||value===false){
   if(node.hasAttribute(name))node.removeAttribute(name);
  }else if(node.getAttribute(name)!==String(value))node.setAttribute(name,String(value));
 }
 function toggleClass(node,name,on){
  if(node)node.classList.toggle(name,!!on);
 }
 function iconCheck(){
  const svg=svgEl('svg',{viewBox:'0 0 24 24','aria-hidden':'true',focusable:'false'});
  svg.append(svgEl('path',{d:'M5 12.5 10 17.5 19 7',fill:'none',stroke:'currentColor','stroke-width':'2.4','stroke-linecap':'round','stroke-linejoin':'round'}));
  return svg;
 }
 function iconPen(){
  const svg=svgEl('svg',{viewBox:'0 0 24 24','aria-hidden':'true',focusable:'false'});
  svg.append(
   svgEl('path',{d:'M14 4.5 19.5 10 9 20.5H3.5V15z',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linejoin':'round'}),
   svgEl('path',{d:'M12.2 6.3 17.7 11.8',fill:'none',stroke:'currentColor','stroke-width':'1.8'})
  );
  return svg;
 }
 function iconLines(){
  const svg=svgEl('svg',{viewBox:'0 0 24 24','aria-hidden':'true',focusable:'false'});
  svg.append(
   svgEl('path',{d:'M5 7h14M5 12h14M5 17h10',fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round'})
  );
  return svg;
 }
 function iconBook(){
  const svg=svgEl('svg',{viewBox:'0 0 24 24','aria-hidden':'true',focusable:'false'});
  svg.append(svgEl('path',{d:'M4 5.5c2.4-1 5-.8 8 1 3-1.8 5.6-2 8-1v13c-2.4-1-5-.8-8 1-3-1.8-5.6-2-8-1z',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linejoin':'round'}));
  return svg;
 }
 function ribbonIcon(step){
  if(step.state==='done')return iconCheck();
  if(step.id==='reading'||step.state==='failed'||step.state==='current'&&step.id==='reading')return iconPen();
  if(step.id==='checking')return iconLines();
  if(step.id==='ready')return iconBook();
  if(step.id==='queued')return iconBook();
  return iconPen();
 }
 function linenCover(){
  return [
   svgEl('rect',{x:'8',y:'18',width:'314',height:'268',rx:'10',fill:'#203b2d'}),
   svgEl('rect',{x:'14',y:'24',width:'302',height:'256',rx:'8',fill:'#3b5a45'}),
   svgEl('path',{d:'M22 36h286M22 52h286M22 68h286',stroke:'#2c4a38','stroke-width':'1.2',opacity:'0.55'})
  ];
 }
 function pageStack(){
  return [
   svgEl('rect',{x:'28',y:'34',width:'132',height:'228',rx:'3',fill:'#dcc9a6'}),
   svgEl('rect',{x:'170',y:'34',width:'132',height:'228',rx:'3',fill:'#dcc9a6'}),
   svgEl('rect',{x:'24',y:'30',width:'134',height:'230',rx:'3',fill:'#efe3c8'}),
   svgEl('rect',{x:'172',y:'30',width:'134',height:'230',rx:'3',fill:'#efe3c8'}),
   svgEl('rect',{x:'20',y:'26',width:'136',height:'232',rx:'3',fill:'#fffaf0'}),
   svgEl('rect',{x:'174',y:'26',width:'136',height:'232',rx:'3',fill:'#fffaf0'}),
   svgEl('rect',{x:'156',y:'26',width:'18',height:'232',fill:'#f6ecd8'}),
   svgEl('path',{d:'M165 26v232',stroke:'#b29a70','stroke-width':'2'}),
   svgEl('path',{d:'M158 30c4 20 4 200 0 224',fill:'none',stroke:'#c9b48a','stroke-width':'6',opacity:'0.45'})
  ];
 }
 function sceneFallback(mode){
  const svg=svgEl('svg',{class:'cookbook-scene cookbook-fallback','viewBox':'0 0 330 300',role:'img','aria-hidden':'true',focusable:'false'});
  svg.append(...linenCover(),...pageStack());
  const title=svgEl('text',{x:'186',y:'70',class:'recipe-title',fill:'#342c24','font-size':'13','font-family':'Georgia, serif'});
  title.textContent='Family Recipe';
  svg.append(title);
  svg.dataset.mode=mode;
  return svg;
 }
 function artWidth(){
  try{return (root.devicePixelRatio||1)>1.25||((root.innerWidth||0)>700)?1536:768;}
  catch{return 768;}
 }
 function loadArt(){
  if(artPromise)return artPromise;
  const api=root.CookbookArt;
  if(!api||typeof api.preload!=='function')return Promise.reject(new Error('Cookbook art unavailable'));
  artPromise=api.preload(ART_BASE,artWidth()).catch(err=>{artPromise=null;throw err;});
  return artPromise;
 }
 function decodePreview(input){
  if(!input)return Promise.resolve(null);
  if(typeof HTMLImageElement!=='undefined'&&input instanceof HTMLImageElement&&input.naturalWidth)return Promise.resolve(input);
  if(typeof HTMLCanvasElement!=='undefined'&&input instanceof HTMLCanvasElement&&input.width)return Promise.resolve(input);
  if(typeof ImageBitmap!=='undefined'&&input instanceof ImageBitmap)return Promise.resolve(input);
  const url=typeof input==='string'?input:null;
  const blob=typeof Blob!=='undefined'&&input instanceof Blob?input:null;
  if(!url&&!blob)return Promise.resolve(null);
  return new Promise(resolve=>{
   const image=new Image();
   const src=url||URL.createObjectURL(blob);
   image.onload=()=>{if(blob)URL.revokeObjectURL(src);resolve(image);};
   image.onerror=()=>{if(blob)URL.revokeObjectURL(src);resolve(null);};
   image.src=src;
  });
 }
 function build(rootEl){
  rootEl.replaceChildren();
  rootEl.classList.add('pizza-tracker','cookbook-press');
  rootEl.hidden=false;
  const bookWrap=el('div');
  bookWrap.className='book-wrap';
  const book=el('div');
  book.className='book';
  const sceneHost=el('div');
  sceneHost.className='scene-host';
  const canvas=el('canvas');
  canvas.className='cookbook-scene cookbook-canvas';
  canvas.width=768;
  canvas.height=512;
  canvas.setAttribute('aria-hidden','true');
  const title=el('p','Family Recipe');
  title.className='recipe-title visually-hidden';
  sceneHost.append(canvas,title);
  const tabs=el('ol');
  tabs.className='tabs';
  tabs.setAttribute('aria-hidden','true');
  const tabItems=[];
  for(let i=1;i<=5;i++){
   const tab=el('li',String(i));
   tabs.append(tab);
   tabItems.push(tab);
  }
  book.append(sceneHost,tabs);
  bookWrap.append(book);
  const caption=el('div');
  caption.className='press-caption';
  const pill=el('p');
  pill.className='pizza-tracker-compact step-pill';
  const heading=el('h2');
  heading.className='press-heading';
  const live=el('p');
  live.className='pizza-tracker-live';
  live.setAttribute('aria-live','polite');
  const status=el('p');
  status.className='press-status';
  const meta=el('p');
  meta.className='press-meta';
  caption.append(pill,heading,live,status,meta);
  const follow=el('p','Follow the steps');
  follow.className='marks-follow';
  const marks=el('ol');
  marks.className='marks pizza-tracker-steps';
  marks.setAttribute('aria-label','Recipe processing steps');
  const markItems=[];
  for(const step of STEPS){
   const item=el('li');
   item.className='mark pizza-step';
   const ribbon=el('span');
   ribbon.className='ribbon';
   ribbon.setAttribute('aria-hidden','true');
   const lab=el('span',step.label);
   lab.className='lab pizza-step-label';
   const real=el('span',step.theme);
   real.className='real';
   const hidden=el('span');
   hidden.className='pizza-step-status';
   item.append(ribbon,lab,real,hidden);
   marks.append(item);
   markItems.push({item,ribbon,lab,real,hidden,id:step.id});
  }
  const counters=el('div');
  counters.className='counters pizza-batch-chips';
  const chipMap={};
  for(const id of ['waiting','active','readyForReview','completed']){
   const button=el('button');
   button.type='button';
   button.className='bmk pizza-chip'+(id==='readyForReview'?' pressed':'');
   button.dataset.chip=id;
   button.setAttribute('aria-expanded','false');
   button.hidden=true;
   counters.append(button);
   chipMap[id]=button;
  }
  const drawer=el('div');
  drawer.className='pizza-batch-drawer';
  drawer.hidden=true;
  drawer.setAttribute('role','region');
  drawer.setAttribute('aria-label','Recipes in this batch');
  const leave=el('p',"You can leave this page. We'll keep going.");
  leave.className='pizza-tracker-leave';
  leave.hidden=true;
  const safe=el('p','Your photos are safe.');
  safe.className='pizza-tracker-safe';
  safe.hidden=true;
  const actions=el('div');
  actions.className='pizza-tracker-actions';
  const review=el('a','Review recipe');
  review.className='button primary';
  review.hidden=true;
  const flag=el('span');
  flag.className='pizza-flag-badge';
  flag.hidden=true;
  const retry=el('button','Try again');
  retry.type='button';
  retry.className='primary';
  retry.hidden=true;
  const type=el('a','Type it instead');
  type.className='button';
  type.hidden=true;
  const add=el('a','Add another recipe');
  add.className='button';
  add.href='scan.html';
  add.hidden=true;
  actions.append(review,flag,retry,type,add);
  rootEl.append(bookWrap,caption,follow,marks,counters,drawer,leave,safe,actions);
  const ui={
   root:rootEl,sceneHost,scene:canvas,canvas,titleNode:title,sceneMode:null,tabItems,pill,heading,live,status,meta,
   markItems,chipMap,counters,drawer,leave,safe,actions,review,flag,retry,type,add,
   state:null,art:null,preview:null,previewKey:null,paintKey:null,paintSeq:0
  };
  counters.addEventListener('click',event=>{
   const button=event.target.closest('button.pizza-chip');
   if(!button||button.hidden)return;
   const open=drawer.hidden;
   drawer.hidden=!open;
   for(const chip of Object.values(chipMap))chip.setAttribute('aria-expanded',String(open&&!chip.hidden));
   if(open&&ui.state&&typeof ui.state.onBatch==='function')ui.state.onBatch(drawer);
  });
  retry.addEventListener('click',()=>{
   if(ui.state&&typeof ui.state.onRetry==='function')ui.state.onRetry();
  });
  add.addEventListener('click',event=>{
   if(ui.state&&typeof ui.state.onAddAnother==='function'){
    event.preventDefault();
    ui.state.onAddAnother();
   }
  });
  mounts.set(rootEl,ui);
  return ui;
 }
 function ensure(rootEl){
  const ui=mounts.get(rootEl);
  if(ui&&ui.sceneHost&&rootEl.contains(ui.sceneHost)&&rootEl.classList.contains('cookbook-press'))return ui;
  return build(rootEl);
 }
 function paintInput(ui,mode,title,job,state){
  const point=mode==='zoom'||mode==='ready'?verifiedPoint(job,state):null;
  return {
   mode:mode==='attention'?'manual':mode,
   preview:ui.preview,
   title,
   lines:draftLines(job,state),
   flagIndex:flagIndexOf(job),
   point,
   stamp:mode==='ready'?'FOR REVIEW':''
  };
 }
 function paintCanvas(ui,input){
  const api=root.CookbookArt;
  if(!ui.art||!api||typeof api.paint!=='function')return false;
  return api.paint(ui.canvas,ui.art,input)===true;
 }
 function fallbackScene(ui,mode,title){
  if(!ui.sceneHost.querySelector('.cookbook-fallback')){
   const svg=sceneFallback(mode);
   ui.canvas.hidden=true;
   ui.sceneHost.prepend(svg);
   ui.scene=svg;
  }
  for(const node of ui.sceneHost.querySelectorAll('.recipe-title'))setText(node,title);
 }
 async function refreshScene(ui,mode,title,job,state){
  const seq=++ui.paintSeq;
  const previewSource=state&& (state.preview||state.previewFile||state.previewUrl)||null;
  const previewKey=previewSource?(previewSource.name||previewSource.src||String(previewSource))+'|'+(state.captureId||''):'none|'+(state&&state.captureId||'');
  if(ui.previewKey!==previewKey){
   ui.preview=await decodePreview(previewSource);
   if(seq!==ui.paintSeq)return;
   ui.previewKey=previewKey;
  }
  try{
   if(!ui.art)ui.art=await loadArt();
  }catch{
   if(seq!==ui.paintSeq)return;
   fallbackScene(ui,mode,title);
   return;
  }
  if(seq!==ui.paintSeq)return;
  ui.canvas.hidden=false;
  const leftover=ui.sceneHost.querySelector('.cookbook-fallback');
  if(leftover)leftover.remove();
  ui.scene=ui.canvas;
  const input=paintInput(ui,mode,title,job,state);
  const key=JSON.stringify({mode,title,previewKey,lines:input.lines,flag:input.flagIndex,point:input.point,stamp:input.stamp,hasPreview:!!ui.preview});
  if(ui.paintKey!==key){
   paintCanvas(ui,input);
   ui.paintKey=key;
  }
  setText(ui.titleNode,title);
 }
 function mount(rootEl,state){
  if(!rootEl)return null;
  const job=state&&state.job;
  const viewState=tracker(job,state);
  const step=trackerStep(job,state);
  const ui=ensure(rootEl);
  ui.state=state||{};
  rootEl.hidden=false;
  rootEl.dataset.step=String(viewState.current);
  rootEl.dataset.state=viewState.failed?'failed':viewState.uploadFailed?'upload-failed':viewState.saved?'saved':step.id;
  const mode=sceneMode(viewState,step,job);
  rootEl.dataset.scene=mode;
  const motion=lensMotion(job,state,mode);
  rootEl.dataset.lens=motion;
  const mapped=view(job);
  const progress=mapped?mapped.progressPct:viewState.ready||viewState.failed?100:8;
  rootEl.dataset.progress=String(progress);
  if(viewState.failed)rootEl.dataset.failed='true';
  else delete rootEl.dataset.failed;
  const title=recipeTitle(job,state);
  refreshScene(ui,mode,title,job,state||{});
  viewState.steps.forEach((item,i)=>{
   const tab=ui.tabItems[i];
   toggleClass(tab,'done',item.state==='done');
   toggleClass(tab,'now',item.state==='current'||item.state==='failed');
   const mark=ui.markItems[i];
   mark.item.className='mark pizza-step pizza-step-'+item.state+(item.state==='current'||item.state==='failed'?' now':'')+(item.state==='done'?' done':'');
   mark.item.dataset.state=item.state;
   setText(mark.lab,item.state==='failed'?"Couldn't read this one":item.label);
   setText(mark.real,item.theme);
   setText(mark.hidden,item.state==='done'?'Done':item.state==='current'?'Current':item.state==='failed'?'Needs attention':'Upcoming');
   mark.ribbon.replaceChildren(ribbonIcon(item));
   if(item.state==='current'||item.state==='failed')setAttr(mark.item,'aria-current','step');
   else setAttr(mark.item,'aria-current',null);
  });
  setText(ui.pill,viewState.compact);
  setText(ui.heading,viewState.heading);
  setText(ui.live,viewState.live);
  const sentence=statusSentence(job,state,viewState,step);
  setText(ui.status,sentence);
  ui.status.hidden=!sentence||sentence===viewState.live;
  setText(ui.meta,metaLine(job,state,viewState));
  ui.safe.hidden=!viewState.failed;
  const saved=!!(state&&state.uploaded)&&!viewState.uploadFailed;
  ui.leave.hidden=!saved;
  const counts=countsOf(state&&state.counts);
  const labels=chipLabels(counts);
  const shown=new Set(labels.map(chip=>chip.id));
  for(const chip of labels){
   const button=ui.chipMap[chip.id];
   button.hidden=false;
   setText(button,chip.label);
  }
  for(const id of Object.keys(ui.chipMap)){
   if(!shown.has(id)){
    ui.chipMap[id].hidden=true;
    ui.chipMap[id].setAttribute('aria-expanded','false');
   }
  }
  ui.counters.hidden=labels.length===0;
  const captureId=state&&state.captureId;
  if(viewState.ready&&captureId){
   ui.review.hidden=false;
   ui.review.href='review.html?capture='+encodeURIComponent(captureId);
  }else ui.review.hidden=true;
  if(viewState.ready&&viewState.flaggedCount>0){
   ui.flag.hidden=false;
   setText(ui.flag,viewState.flaggedCount===1?'1 ingredient to double-check':viewState.flaggedCount+' ingredients to double-check');
  }else ui.flag.hidden=true;
  if(viewState.failed&&state&&typeof state.onRetry==='function')ui.retry.hidden=false;
  else ui.retry.hidden=true;
  if(viewState.failed){
   ui.type.hidden=false;
   ui.type.href=captureId?'scan.html?type=1&capture='+encodeURIComponent(captureId):'scan.html?type=1';
  }else ui.type.hidden=true;
  ui.add.hidden=!(saved&&state&&state.showAddAnother);
  ui.actions.hidden=ui.review.hidden&&ui.flag.hidden&&ui.retry.hidden&&ui.type.hidden&&ui.add.hidden;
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
 root.ScanProgress={view,pending,tracker,countsOf,chipLabels,mount,fillBatch,STEPS,sceneMode,lensMotion,pagePhrase,verifiedPoint};
})(globalThis);
