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
  queued:'Tucked between the pages',
  reading:'Deciphering the script…',
  checking:'Typesetting your card…',
  ready:'Fresh off the press!',
  failed:'An ink blot over this line',
  uploadFailed:"Couldn't upload yet"
 };
 const SVG_NS='http://www.w3.org/2000/svg';
 const mounts=new WeakMap();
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
  const theme=step.failed?'An ink blot over this line':STEPS[current].theme;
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
   id:step.id,
   label:step.failed?"Couldn't read this one":STEPS[current].label,
   theme,
   heading:step.uploadFailed?HEADINGS.uploadFailed:step.failed?HEADINGS.failed:HEADINGS[step.id]||HEADINGS.uploaded,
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
  const chips=[];
  const tucked=c.waiting+c.active;
  if(tucked>0)chips.push({id:'waiting',label:tucked+' tucked in · waiting'});
  if(c.readyForReview>0)chips.push({id:'readyForReview',label:c.readyForReview+' pressed · ready to review'});
  if(c.completed>0)chips.push({id:'completed',label:c.completed+' completed'});
  return chips;
 }
 function sceneMode(viewState,step){
  if(viewState.failed)return 'attention';
  if(viewState.ready)return 'ready';
  if(step.id==='queued')return 'queued';
  return 'active-book';
 }
 function recipeTitle(job,state){
  const raw=(state&&typeof state.title==='string'&&state.title.trim())||(job&&typeof job.title==='string'&&job.title.trim())||'';
  return raw||'Family Recipe';
 }
 function statusSentence(job,state,viewState,step){
  if(viewState.uploadFailed)return "Couldn't upload yet. We'll retry when you're back online.";
  if(viewState.failed)return "Couldn't read this one. Your photos are safe.";
  if(step.id==='queued'){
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
  if(job&&job.state==='queued'&&job.queuePosition>=1)
   bits.push(job.queuePosition===1?'1 recipe ahead in queue':job.queuePosition+' recipes ahead in queue');
  else if(viewState.ready&&viewState.flaggedCount>0)
   bits.push(viewState.flaggedCount===1?'1 ingredient to double-check':viewState.flaggedCount+' ingredients to double-check');
  else if(viewState.failed)bits.push('Photos are safe');
  else if(job&&Number.isFinite(job.progressPct))
   bits.push(Math.max(0,Math.min(100,job.progressPct))+'% pressed');
  else if(viewState.ready)bits.push('Ready to review');
  else if(!viewState.failed)bits.push('Usually ready in about a minute');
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
 function sprig(){
  const g=svgEl('g',{class:'sprig'});
  g.append(
   svgEl('path',{d:'M58 214c18-8 28-22 30-40',fill:'none',stroke:'#5f7f4f','stroke-width':'1.8','stroke-linecap':'round'}),
   svgEl('path',{d:'M70 196c-10-2-16-10-16-18 10 2 16 8 16 18z',fill:'#5f7f4f'}),
   svgEl('path',{d:'M78 184c10-4 18-12 18-20-10 2-16 10-18 20z',fill:'#6f8a62'}),
   svgEl('path',{d:'M74 206c-12 0-20-8-22-16 12 0 20 6 22 16z',fill:'#5f7f4f'})
  );
  return g;
 }
 function handwrittenCard(){
  const g=svgEl('g',{transform:'rotate(-6 88 128)'});
  g.append(
   svgEl('rect',{x:'36',y:'58',width:'104',height:'132',rx:'3',fill:'#f6ecd8',stroke:'#dcc9a6','stroke-width':'1.4'}),
   svgEl('rect',{x:'70',y:'50',width:'36',height:'14',rx:'1',fill:'#c9a04a',opacity:'0.85'}),
   svgEl('path',{d:'M46 82h84M46 96h78M46 110h80M46 124h70M46 138h76',stroke:'#b29a70','stroke-width':'1'}),
   svgEl('path',{d:'M48 80c10 2 18-3 28 0s16 3 26-1 14 2 22 0',fill:'none',stroke:'#2f3f6b','stroke-width':'1.5','stroke-linecap':'round'}),
   svgEl('path',{d:'M48 94c12 1 20-2 30 1s18 2 28-1',fill:'none',stroke:'#2f3f6b','stroke-width':'1.4','stroke-linecap':'round'}),
   svgEl('path',{d:'M48 108c8 2 18-2 28 0s16 3 30-1',fill:'none',stroke:'#2f3f6b','stroke-width':'1.4','stroke-linecap':'round'}),
   svgEl('path',{d:'M48 122c14 1 22-3 34 0s14 2 24 0',fill:'none',stroke:'#2f3f6b','stroke-width':'1.4','stroke-linecap':'round'})
  );
  return g;
 }
 function inkBottle(){
  const g=svgEl('g',{class:'ink-bottle'});
  g.append(
   svgEl('rect',{x:'276',y:'214',width:'18',height:'22',rx:'2',fill:'#2f3f6b'}),
   svgEl('rect',{x:'280',y:'206',width:'10',height:'10',rx:'1',fill:'#3b5a45'}),
   svgEl('rect',{x:'279',y:'218',width:'12',height:'8',fill:'#efe3c8',opacity:'0.35'})
  );
  return g;
 }
 function fountainPen(){
  const g=svgEl('g',{class:'pen'});
  g.append(
   svgEl('path',{d:'M214 168 268 92l10 8-54 76z',fill:'#2f3f6b'}),
   svgEl('path',{d:'M268 92 278 100 272 108 262 100z',fill:'#c9a04a'}),
   svgEl('path',{d:'M214 168 206 184 222 176z',fill:'#b29a70'}),
   svgEl('circle',{class:'blot',cx:'208',cy:'186',r:'4.5',fill:'#2f3f6b'})
  );
  return g;
 }
 function sceneActive(){
  const svg=svgEl('svg',{class:'cookbook-scene scene-active','viewBox':'0 0 330 300',role:'img','aria-hidden':'true',focusable:'false'});
  svg.append(...linenCover(),...pageStack());
  const left=svgEl('text',{x:'36',y:'48',class:'page-kicker',fill:'#5e5245','font-size':'9','font-family':'Georgia, serif'});
  left.textContent='THE HANDWRITTEN CARD';
  const right=svgEl('text',{x:'186',y:'48',class:'page-kicker',fill:'#5e5245','font-size':'9','font-family':'Georgia, serif'});
  right.textContent='FRESH PAGE';
  const title=svgEl('text',{x:'186',y:'70',class:'recipe-title',fill:'#342c24','font-size':'13','font-family':'Georgia, serif'});
  title.textContent='Family Recipe';
  svg.append(left,right,title,handwrittenCard(),sprig());
  const from=svgEl('text',{x:'48',y:'236',fill:'#5e5245','font-size':'8','font-family':'Georgia, serif'});
  from.textContent='from the old card box';
  svg.append(from);
  svg.append(svgEl('path',{d:'M186 80h108',stroke:'#c9a04a','stroke-width':'1.6'}));
  svg.append(
   svgEl('path',{d:'M186 96h112M186 112h112M186 128h112M186 144h112M186 160h96',stroke:'#dcc9a6','stroke-width':'1'})
  );
  const ink=svgEl('g',{class:'inktext'});
  ink.append(
   svgEl('path',{d:'M188 94c16 2 28-3 44 0s24 3 40-1 18 2 28 0',fill:'none',stroke:'#2f3f6b','stroke-width':'1.7','stroke-linecap':'round'}),
   svgEl('path',{d:'M188 110c18 1 30-2 46 1s26 2 42-1',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6','stroke-linecap':'round'}),
   svgEl('path',{d:'M188 126c14 2 28-3 42 0s22 3 48-1',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6','stroke-linecap':'round'}),
   svgEl('path',{d:'M188 142c20 1 32-3 50 0s20 2 36 0',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6','stroke-linecap':'round'})
  );
  svg.append(ink,fountainPen(),inkBottle());
  const meter=svgEl('rect',{class:'ink-meter',x:'186',y:'248',width:'112',height:'6',rx:'3',fill:'#dcc9a6'});
  const fill=svgEl('rect',{class:'ink-meter-fill',x:'186',y:'248',width:'18',height:'6',rx:'3',fill:'#9a4320'});
  svg.append(meter,fill);
  return svg;
 }
 function sceneQueued(){
  const svg=svgEl('svg',{class:'cookbook-scene scene-queued','viewBox':'0 0 330 300',role:'img','aria-hidden':'true',focusable:'false'});
  svg.append(...linenCover(),...pageStack());
  svg.append(
   svgEl('path',{d:'M118 26v78l12-10 12 10V26z',fill:'#3b5a45'}),
   svgEl('path',{d:'M196 26v92l12-10 12 10V26z',fill:'#9a4320'})
  );
  const title=svgEl('text',{x:'40',y:'142',class:'recipe-title',fill:'#342c24','font-size':'16','font-family':'Georgia, serif'});
  title.textContent='Family Recipe';
  const note=svgEl('text',{x:'34',y:'168',fill:'#4d4237','font-size':'10','font-family':'Georgia, serif'});
  note.textContent='Marked and waiting its turn';
  const queuedSprig=sprig();
  queuedSprig.setAttribute('transform','translate(-6 28)');
  svg.append(title,note,queuedSprig);
  return svg;
 }
 function sceneReady(){
  const svg=svgEl('svg',{class:'cookbook-scene scene-ready','viewBox':'0 0 330 300',role:'img','aria-hidden':'true',focusable:'false'});
  svg.append(...linenCover(),...pageStack(),sprig());
  const title=svgEl('text',{x:'186',y:'132',class:'recipe-title',fill:'#342c24','font-size':'14','font-family':'Georgia, serif'});
  title.textContent='Family Recipe';
  svg.append(title);
  svg.append(svgEl('path',{d:'M186 142h88',stroke:'#c9a04a','stroke-width':'1.6'}));
  svg.append(
   svgEl('path',{d:'M188 158c16 2 30-2 46 0s24 3 40 0',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6'}),
   svgEl('path',{d:'M188 174c18 1 28-2 44 1s26 2 40-1',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6'}),
   svgEl('path',{d:'M188 190c14 2 32-3 48 0s22 2 36 0',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6'})
  );
  svg.append(svgEl('path',{d:'M248 26v86l14-12 14 12V26z',fill:'#9a4320'}));
  svg.append(svgEl('path',{d:'M256 58 262 66 276 48',fill:'none',stroke:'#fffaf0','stroke-width':'3','stroke-linecap':'round','stroke-linejoin':'round'}));
  svg.append(svgEl('path',{d:'M292 54l3 8 8 1-6 6 2 8-7-4-7 4 2-8-6-6 8-1z',fill:'#c9a04a'}));
  const tag=svgEl('g',{class:'open-review-tag'});
  tag.append(
   svgEl('rect',{x:'188',y:'214',width:'108',height:'22',rx:'3',fill:'#9a4320'}),
   svgEl('text',{x:'242',y:'229','text-anchor':'middle',fill:'#fffaf0','font-size':'10','font-family':'Georgia, serif'})
  );
  tag.lastChild.textContent='OPEN & REVIEW';
  svg.append(tag);
  return svg;
 }
 function sceneAttention(){
  const svg=svgEl('svg',{class:'cookbook-scene scene-attention','viewBox':'0 0 330 300',role:'img','aria-hidden':'true',focusable:'false'});
  svg.append(svgEl('rect',{x:'18',y:'22',width:'294',height:'256',rx:'12',fill:'#efe3c8'}));
  const card=svgEl('g',{transform:'rotate(-8 165 150)'});
  card.append(
   svgEl('rect',{x:'78',y:'58',width:'174',height:'176',rx:'4',fill:'#fffaf0',stroke:'#dcc9a6','stroke-width':'2'}),
   svgEl('rect',{x:'136',y:'48',width:'48',height:'16',rx:'1',fill:'#c9a04a'}),
   svgEl('path',{d:'M96 96h138M96 118h128M96 140h132M96 162h110',stroke:'#dcc9a6','stroke-width':'1.2'}),
   svgEl('path',{d:'M98 94c16 2 28-3 44 0s26 3 48-1',fill:'none',stroke:'#2f3f6b','stroke-width':'1.6'}),
   svgEl('ellipse',{class:'blot',cx:'168',cy:'138',rx:'22',ry:'14',fill:'#2f3f6b',opacity:'0.88'}),
   svgEl('path',{d:'M188 128c10 8 8 22-2 28',fill:'none',stroke:'#2f3f6b','stroke-width':'3','stroke-linecap':'round'})
  );
  svg.append(card);
  const pen=svgEl('g',{class:'pen'});
  pen.append(
   svgEl('path',{d:'M214 196 268 118l12 9-54 78z',fill:'#2f3f6b'}),
   svgEl('path',{d:'M268 118 280 127 273 136 261 127z',fill:'#c9a04a'}),
   svgEl('path',{d:'M214 196 206 214 224 204z',fill:'#b29a70'})
  );
  svg.append(pen);
  return svg;
 }
 function buildScene(mode){
  if(mode==='queued')return sceneQueued();
  if(mode==='ready')return sceneReady();
  if(mode==='attention')return sceneAttention();
  return sceneActive();
 }
 function build(root){
  root.replaceChildren();
  root.classList.add('pizza-tracker','cookbook-press');
  root.hidden=false;
  const bookWrap=el('div');
  bookWrap.className='book-wrap';
  const book=el('div');
  book.className='book';
  const sceneHost=el('div');
  sceneHost.className='scene-host';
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
  const follow=el('p','Follow the bookmarks');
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
   const lab=el('span',step.theme);
   lab.className='lab pizza-step-label';
   const real=el('span',step.label);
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
  for(const id of ['waiting','readyForReview','completed']){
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
  root.append(bookWrap,caption,follow,marks,counters,drawer,leave,safe,actions);
  const ui={
   root,sceneHost,scene:null,sceneMode:null,tabItems,pill,heading,live,status,meta,
   markItems,chipMap,counters,drawer,leave,safe,actions,review,flag,retry,type,add,
   state:null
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
  mounts.set(root,ui);
  return ui;
 }
 function ensure(root){
  const ui=mounts.get(root);
  if(ui&&ui.sceneHost&&root.contains(ui.sceneHost)&&root.classList.contains('cookbook-press'))return ui;
  return build(root);
 }
 function paintScene(ui,mode,title,progressPct){
  if(ui.sceneMode!==mode||!ui.scene||!ui.sceneHost.contains(ui.scene)){
   const scene=buildScene(mode);
   ui.sceneHost.replaceChildren(scene);
   ui.scene=scene;
   ui.sceneMode=mode;
  }
  for(const node of ui.scene.querySelectorAll('.recipe-title'))setText(node,title);
  const fill=ui.scene.querySelector('.ink-meter-fill');
  if(fill){
   const width=Math.max(8,Math.round(112*Math.max(0,Math.min(100,progressPct))/100));
   setAttr(fill,'width',String(width));
  }
 }
 function mount(root,state){
  if(!root)return null;
  const job=state&&state.job;
  const viewState=tracker(job,state);
  const step=trackerStep(job,state);
  const ui=ensure(root);
  ui.state=state||{};
  root.hidden=false;
  root.dataset.step=String(viewState.current);
  root.dataset.state=viewState.failed?'failed':viewState.uploadFailed?'upload-failed':step.id;
  const mode=sceneMode(viewState,step);
  root.dataset.scene=mode;
  const mapped=view(job);
  const progress=mapped?mapped.progressPct:viewState.ready||viewState.failed?100:8;
  root.dataset.progress=String(progress);
  if(viewState.failed)root.dataset.failed='true';
  else delete root.dataset.failed;
  const title=recipeTitle(job,state);
  paintScene(ui,mode,title,progress);
  viewState.steps.forEach((item,i)=>{
   const tab=ui.tabItems[i];
   toggleClass(tab,'done',item.state==='done');
   toggleClass(tab,'now',item.state==='current'||item.state==='failed');
   const mark=ui.markItems[i];
   mark.item.className='mark pizza-step pizza-step-'+item.state+(item.state==='current'||item.state==='failed'?' now':'')+(item.state==='done'?' done':'');
   mark.item.dataset.state=item.state;
   setText(mark.lab,item.theme);
   setText(mark.real,item.label);
   setText(mark.hidden,item.state==='done'?'Done':item.state==='current'?'Current':item.state==='failed'?'Needs attention':'Upcoming');
   mark.ribbon.replaceChildren(ribbonIcon(item));
   if(item.state==='current'||item.state==='failed')setAttr(mark.item,'aria-current','step');
   else setAttr(mark.item,'aria-current',null);
  });
  setText(ui.pill,'Step '+viewState.current+' of 5 · '+(viewState.failed?"Couldn't read this one":STEPS[viewState.current-1].label));
  setText(ui.heading,viewState.heading);
  setText(ui.live,viewState.live);
  const sentence=statusSentence(job,state,viewState,step);
  setText(ui.status,sentence);
  ui.status.hidden=!sentence||sentence===viewState.live;
  setText(ui.meta,metaLine(job,state,viewState));
  ui.safe.hidden=!viewState.failed;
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
  ui.add.hidden=!(state&&state.showAddAnother);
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
   const status=el('span',mapped.failed?"Couldn't read this one":mapped.theme+' · '+mapped.label);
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
