'use strict';
(function(root){
 const MODE_KEY='hcf-kitchen-mode-v1';
 const PROMPT_KEY='hcf-kitchen-prompt-v1';
 const TIMER_KEY='hcf-kitchen-timers-v1';
 const WAKE_KEY='hcf-kitchen-wake-v1';
 const IDLE_MS=5*60*1000;
 const FRACTIONS={'½':1/2,'⅓':1/3,'⅔':2/3,'¼':1/4,'¾':3/4,'⅛':1/8,'⅜':3/8,'⅝':5/8,'⅞':7/8};
 const DAYS=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
 const STAGE_ORDER=['queued','reading_pages','structuring','verifying','ready'];
 const STAGE_LABELS={
  queued:'Queued for the reader',
  reading_pages:'Reading now',
  structuring:'Structuring recipe…',
  verifying:'Verifying ingredients & quantities…',
  ready:'Ready for review'
 };

 function qtyValue(raw){
  if(raw==null)return null;
  let s=String(raw).trim().replace(/[½⅓⅔¼¾⅛⅜⅝⅞]/g,m=>' '+FRACTIONS[m]).trim();
  if(/^\d+(?:\.\d+)?$/.test(s))return +s;
  const mixed=s.match(/^(\d+)\s+(\d+(?:\.\d+)?)$/);
  if(mixed)return +mixed[1]+ +mixed[2];
  const m=s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
  return m&&+m[3]>0?(+(m[1]||0)+ +m[2]/+m[3]):null;
 }
 function formatQty(n){
  if(!Number.isFinite(n))return '';
  const sign=n<0?'-':'';
  n=Math.abs(n);
  const whole=Math.floor(n+1e-9),frac=n-whole;
  const known=[[0,''],[1/8,'⅛'],[1/4,'¼'],[1/3,'⅓'],[3/8,'⅜'],[1/2,'½'],[5/8,'⅝'],[2/3,'⅔'],[3/4,'¾'],[7/8,'⅞'],[1,'']];
  let best=known[0],dist=1;
  for(const item of known){const d=Math.abs(frac-item[0]);if(d<dist){best=item;dist=d;}}
  if(best[0]===1)return sign+String(whole+1);
  if(dist>0.04)return sign+String(Number(n.toFixed(2)));
  if(!best[1])return sign+String(whole||0);
  return sign+(whole?whole+' ':'')+best[1];
 }
 function scaleIngredient(text,factor){
  const src=String(text||'');
  if(!Number.isFinite(factor)||factor===1)return src;
  return src.replace(/^(\s*)(\d+\s+\d+\/\d+|\d+\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\d+\/\d+|\d+(?:\.\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞])(\s*[–-]\s*(\d+\s+\d+\/\d+|\d+\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\d+\/\d+|\d+(?:\.\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞]))?/,
   (all,lead,a,range,b)=>{
    const left=qtyValue(String(a).replace(/(\d)([½⅓⅔¼¾⅛⅜⅝⅞])/,'$1 $2'));
    if(left==null)return all;
    let out=lead+formatQty(left*factor);
    if(b){
     const right=qtyValue(String(b).replace(/(\d)([½⅓⅔¼¾⅛⅜⅝⅞])/,'$1 $2'));
     if(right!=null)out+='–'+formatQty(right*factor);
    }
    return out;
   });
 }
 function unitMs(unit){
  const u=String(unit||'').toLowerCase();
  if(/^h/.test(u))return 3600000;
  if(/^m/.test(u))return 60000;
  if(/^s/.test(u))return 1000;
  return 0;
 }
 function durationQty(raw){
  return qtyValue(String(raw||'').replace(/(\d)([½⅓⅔¼¾⅛⅜⅝⅞])/,'$1 $2'));
 }
 function extractTimes(text){
  const src=String(text||'');
  const found=[];
  const qty='(?:\\d+\\s+\\d+\\s*\\/\\s*\\d+|\\d+\\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\\d+\\s*\\/\\s*\\d+|\\d+(?:\\.\\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞])';
  const re=new RegExp('('+qty+')\\s*(?:-|–|to)?\\s*('+qty+')?\\s*(hours?|hrs?|hr|minutes?|mins?|min|seconds?|secs?|sec)\\b(?:\\s+(\\d+(?:\\.\\d+)?)\\s*(minutes?|mins?|min))?','gi');
  let m;
  while((m=re.exec(src))){
   const high=durationQty(m[2]||m[1]);
   if(high==null)continue;
   let ms=high*unitMs(m[3]);
   if(m[4]&&/^h/i.test(m[3]))ms+=(+m[4])*60000;
   if(ms<=0)continue;
   found.push({label:m[0].replace(/\s+/g,' ').trim(),ms,index:m.index,length:m[0].length});
  }
  const combo=/(\d+)\s*(?:hours?|hrs?|hr)\s+(\d+)\s*(?:minutes?|mins?|min)\b/gi;
  while((m=combo.exec(src))){
   const ms=(+m[1])*3600000+(+m[2])*60000;
   if(!found.some(x=>Math.abs(x.index-m.index)<2))found.push({label:m[0].replace(/\s+/g,' ').trim(),ms,index:m.index,length:m[0].length});
  }
  return found.sort((a,b)=>a.index-b.index);
 }
 function ovenTemp(recipe){
  const blob=[recipe?.yield,recipe?.title,...(recipe?.instructions||[]),...(recipe?.notes||[])].join(' ');
  const m=blob.match(/(\d{3})\s*°\s*F\b/i)||blob.match(/\b(?:oven|preheat|heat(?: the)? oven(?: to)?|bake(?: at)?)\s*(?:to\s*)?(\d{3})\b/i);
  return m?m[1]+'°F':null;
 }
 function estimateMinutes(recipe){
  const times=(recipe?.instructions||[]).flatMap(extractTimes);
  if(!times.length)return 45;
  const total=times.reduce((n,t)=>n+t.ms,0)/60000;
  return Math.max(15,Math.min(240,Math.round(total)));
 }
 function formatMinutes(mins){
  const n=Math.max(0,Math.round(mins));
  const h=Math.floor(n/60),m=n%60;
  if(h&&m)return h+' hr '+m+' min';
  if(h)return h+' hr';
  return m+' min';
 }
 function formatClock(ms){
  const total=Math.max(0,Math.ceil(ms/1000));
  const h=Math.floor(total/3600),m=Math.floor((total%3600)/60),s=total%60;
  const pad=n=>String(n).padStart(2,'0');
  return h?h+':'+pad(m)+':'+pad(s):pad(m)+':'+pad(s);
 }
 function formatTimeOfDay(date){
  return date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
 }
 function formatLongDate(date){
  return date.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'});
 }
 function dayName(date){return DAYS[(date.getDay()+6)%7];}
 function dateKey(d){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
 function addDays(date,n){const d=new Date(date.getFullYear(),date.getMonth(),date.getDate()+n);return d;}
 function stageIndex(stage){
  const i=STAGE_ORDER.indexOf(stage);
  return i<0?0:i;
 }
 function scanSummary(rows){
  const list=Array.isArray(rows)?rows:[];
  const jobs=list.map(r=>r&&r.job).filter(Boolean);
  const waiting=jobs.filter(j=>j.state==='queued').length;
  const active=jobs.filter(j=>j.state==='queued'||j.state==='leased');
  const ready=jobs.filter(j=>j.state==='done'||j.stage==='ready').length;
  const completed=jobs.filter(j=>j.state==='done'||j.state==='manual'||j.stage==='ready'||j.stage==='failed').length;
  const current=active.find(j=>j.state==='leased')||active[0]||null;
  const view=current&&root.ScanProgress?root.ScanProgress.view(current):null;
  const stage=view?.stage||(current?.state==='leased'?'reading_pages':current?'queued':null);
  return {
   processing:active.length>0||ready>0,
   waiting,completed,ready,
   stage,stageLabel:STAGE_LABELS[stage]||view?.stageLabel||'',
   stageIndex:stage?stageIndex(stage):0
  };
 }
 function guestSafeRecipe(recipe){
  if(!recipe)return null;
  return {
   id:recipe.id,
   title:recipe.title,
   yield:recipe.yield||'',
   servings:recipe.servings,
   category:recipe.category||'',
   ingredients:Array.isArray(recipe.ingredients)?recipe.ingredients.map(i=>({text:i.text})):[],
   instructions:Array.isArray(recipe.instructions)?recipe.instructions.slice():[]
  };
 }
 function canShowScans(family){
  return !!(family&&family.captures&&family.captureAPI&&typeof family.captureAPI.list==='function');
 }

 const Core={
  MODE_KEY,PROMPT_KEY,TIMER_KEY,WAKE_KEY,IDLE_MS,DAYS,STAGE_ORDER,STAGE_LABELS,
  qtyValue,formatQty,scaleIngredient,extractTimes,ovenTemp,estimateMinutes,formatMinutes,
  formatClock,formatTimeOfDay,formatLongDate,dayName,dateKey,addDays,stageIndex,scanSummary,
  guestSafeRecipe,canShowScans
 };
 root.KitchenDisplayCore=Core;
 if(typeof module!=='undefined'&&module.exports)module.exports=Core;
 if(typeof document==='undefined')return;

 const $=id=>document.getElementById(id);
 const N=(t,s)=>{const n=document.createElement(t);if(s!==undefined)n.textContent=s;return n;};
 function storeGet(key,fallback){try{const v=localStorage.getItem(key);return v==null?fallback:v;}catch{return fallback;}}
 function storeSet(key,value){try{localStorage.setItem(key,value);}catch{}}
 function sessionGet(key,fallback){try{const v=sessionStorage.getItem(key);return v==null?fallback:JSON.parse(v);}catch{return fallback;}}
 function sessionSet(key,value){try{sessionStorage.setItem(key,JSON.stringify(value));}catch{}}

 let kitchenOn=storeGet(MODE_KEY,'off')==='on';
 let promptSeen=storeGet(PROMPT_KEY,'')==='seen';
 let timers=sessionGet(TIMER_KEY,[]);
 if(!Array.isArray(timers))timers=[];
 let wakeWanted=storeGet(WAKE_KEY,'off')==='on';
 let wakeLock=null;
 let idleTimer=null;
 let tickTimer=null;
 let lastDayFocus=null;
 let cookState={recipe:null,step:0,scale:1,checked:new Set()};
 let scanRows=[];
 let scanPoll=null;
 const idleOverride=Number(new URLSearchParams(location.search).get('idleMs'));
 const idleMs=Number.isFinite(idleOverride)&&idleOverride>=500?idleOverride:IDLE_MS;

 function applyMode(){
  if(kitchenOn)document.body.dataset.mode='kitchen';
  else delete document.body.dataset.mode;
  for(const btn of document.querySelectorAll('[data-kitchen-toggle]')){
   btn.setAttribute('aria-pressed',String(kitchenOn));
   btn.textContent=kitchenOn?'Kitchen mode on':'Kitchen mode off';
  }
 }
 function syncTextScale(){
  const px=parseFloat(getComputedStyle(document.documentElement).fontSize)||16;
  document.body.classList.toggle('large-text',px>=31);
 }

 function setKitchen(on){
  kitchenOn=!!on;
  storeSet(MODE_KEY,kitchenOn?'on':'off');
  storeSet(PROMPT_KEY,'seen');
  promptSeen=true;
  applyMode();
  hidePrompt();
 }
 function hidePrompt(){const p=$('kitchen-prompt');if(p)p.hidden=true;}
 function maybePrompt(){
  const p=$('kitchen-prompt');
  if(!p||promptSeen||kitchenOn)return;
  const landscape=matchMedia('(orientation: landscape)').matches;
  const wide=matchMedia('(min-width: 64rem)').matches;
  const coarse=matchMedia('(pointer: coarse)').matches;
  if(landscape&&wide&&coarse)p.hidden=false;
 }

 function app(){return root.KitchenApp||null;}
 function recipes(){return app()?.recipes||[];}
 function ready(r){return app()?app().ready(r):r&&r.status==='reviewed';}
 function mealsForDate(date){
  const api=app();
  if(!api)return [];
  const key=dateKey(date);
  const plan=api.planForDate(key);
  const name=dayName(date);
  return plan.filter(p=>(p.day||'')===name).map(p=>{
   const recipe=recipes().find(r=>r.id===p.id);
   return recipe&&ready(recipe)?{...p,recipe:guestSafeRecipe(recipe),full:recipe}:null;
  }).filter(Boolean);
 }
 function dinnerFor(date){
  const meals=mealsForDate(date);
  return meals.find(m=>app().mealType(m)==='Dinner')||meals[0]||null;
 }
 function sampleDinner(){
  const recipe=recipes().find(r=>r.id==='classic-pot-roast-with-carrots-and-onions'&&ready(r))
   ||recipes().find(r=>ready(r)&&MealChoices.suitable(r,'Dinner'));
  return recipe?{recipe:guestSafeRecipe(recipe),full:recipe,sample:true,batches:1,day:dayName(new Date()),meal:'Dinner'}:null;
 }
 function tonight(){
  return dinnerFor(new Date())||sampleDinner();
 }
 function sideDish(date,dinner){
  return mealsForDate(date).find(m=>!dinner||m.recipe.id!==dinner.recipe.id)||null;
 }
 function shoppingCount(){
  try{return app()?.shoppingLeft?.()||0;}catch{return 0;}
 }
 function recipeMedia(){
  if(typeof RecipeMedia!=='undefined'&&RecipeMedia)return RecipeMedia;
  return root.RecipeMedia||null;
 }
 function photoFor(recipe){
  const media=recipeMedia();
  if(media&&recipe&&typeof media.figure==='function'){
   const fig=media.figure(recipe);
   fig.querySelectorAll('[style]').forEach(el=>el.removeAttribute('style'));
   const cap=fig.querySelector('figcaption');
   if(cap)cap.hidden=true;
   return fig;
  }
  const fig=N('figure');
  const img=N('img');
  img.alt=recipe?recipe.title+' photo':'Recipe photo';
  fig.append(img);
  return fig;
 }
 function servingsLabel(recipe){
  if(recipe?.servings)return 'Serves '+recipe.servings;
  if(recipe?.yield&&recipe.yield!=='Yield not recorded')return recipe.yield;
  return 'Servings not recorded';
 }
 function prepCue(recipe){
  const mins=estimateMinutes(recipe);
  const eat=new Date();eat.setHours(18,30,0,0);
  const start=new Date(eat.getTime()-mins*60000);
  return 'Start prep by '+formatTimeOfDay(start)+' to eat at '+formatTimeOfDay(eat)+'.';
 }

 function saveTimers(){sessionSet(TIMER_KEY,timers.map(t=>({...t})));}
 function remainingOf(timer,now=Date.now()){
  if(timer.done)return 0;
  if(!timer.running)return timer.remainingMs;
  return Math.max(0,timer.endsAt-now);
 }
 function activeTimers(){return timers.filter(t=>!t.cleared);}
 function announce(text){
  const live=$('timer-live')||$('cook-timer-live');
  if(live)live.textContent=text;
 }
 function addTimer(label,ms){
  const timer={id:'t'+Date.now()+Math.random().toString(16).slice(2),label:label||'Kitchen timer',remainingMs:ms,durationMs:ms,running:true,done:false,endsAt:Date.now()+ms,cleared:false};
  timers.push(timer);saveTimers();renderTimers();resetIdle();
  return timer;
 }
 function updateTimer(id,fn){
  const timer=timers.find(t=>t.id===id);if(!timer)return;
  fn(timer);saveTimers();renderTimers();
 }
 function tickTimers(){
  const now=Date.now();
  let changed=false;
  for(const timer of timers){
   if(timer.running&&!timer.done&&remainingOf(timer,now)<=0){
    timer.running=false;timer.done=true;timer.remainingMs=0;changed=true;
    announce((timer.label||'Timer')+' is done.');
   }
  }
  if(changed){saveTimers();renderTimers();}
  else refreshTimerDigits();
 }
 function refreshTimerDigits(){
  const rows=activeTimers();
  const paint=(card,timer)=>{
   if(!card||!timer)return;
   const left=remainingOf(timer);
   card.classList.toggle('is-done',!!timer.done);
   card.classList.toggle('is-soon',!timer.done&&left<=5*60000);
   card.classList.toggle('is-paused',!timer.running&&!timer.done);
   const digits=card.querySelector('.timer-digits');
   if(digits)digits.textContent=timer.done?'Done':formatClock(left);
  };
  const host=$('wall-timers-list');
  if(host){
   const cards=[...host.querySelectorAll('.timer-card')];
   if(cards.length!==rows.length){renderTimers();return;}
   rows.forEach((timer,i)=>paint(cards[i],timer));
  }
  const cookHost=$('cook-timer-bar');
  if(cookHost){
   const current=rows.find(t=>!t.done)||rows.find(t=>t.done);
   const card=cookHost.querySelector('.timer-card');
   if(!!current!==!!card){renderTimers();return;}
   if(current)paint(card,current);
  }
 }

 function wakeSupported(){return !!(navigator.wakeLock&&typeof navigator.wakeLock.request==='function');}
 async function acquireWake(){
  if(!wakeWanted||!wakeSupported())return;
  try{
   wakeLock=await navigator.wakeLock.request('screen');
   wakeLock.addEventListener('release',()=>{wakeLock=null;renderWake();});
  }catch{wakeLock=null;}
  renderWake();
 }
 async function releaseWake(){
  try{await wakeLock?.release();}catch{}
  wakeLock=null;renderWake();
 }
 function renderWake(){
  const held=!!wakeLock;
  for(const el of document.querySelectorAll('[data-wake-status]')){
   el.textContent=held?'Screen stays on':'Screen may sleep';
  }
  for(const btn of document.querySelectorAll('[data-wake-toggle]')){
   btn.hidden=!wakeSupported();
   btn.setAttribute('aria-pressed',String(held));
   btn.textContent=held?'Keep screen on':'Keep screen on';
   if(held)btn.textContent='Screen stays on';
  }
  for(const note of document.querySelectorAll('[data-wake-note]')){
   note.hidden=wakeSupported();
   note.textContent='This browser cannot keep the screen on.';
  }
 }
 async function setWake(on){
  wakeWanted=!!on;
  storeSet(WAKE_KEY,wakeWanted?'on':'off');
  if(wakeWanted)await acquireWake();
  else await releaseWake();
 }

 function resetIdle(){
  const ambient=$('wall-ambient');
  if(ambient)ambient.hidden=true;
  if(document.body.classList.contains('wall-ambient'))document.body.classList.remove('wall-ambient');
  if(idleTimer)clearTimeout(idleTimer);
  if(!document.body.classList.contains('wall-view'))return;
  idleTimer=setTimeout(enterAmbient,idleMs);
 }
 function enterAmbient(){
  if(activeTimers().some(t=>t.running&&!t.done)){resetIdle();return;}
  if(!document.body.classList.contains('wall-view'))return;
  const ambient=$('wall-ambient');
  if(!ambient)return;
  renderAmbient();
  ambient.hidden=false;
  document.body.classList.add('wall-ambient');
 }
 function renderAmbient(){
  const now=new Date();
  const clock=$('ambient-clock'),date=$('ambient-date'),tonightEl=$('ambient-tonight'),photo=$('ambient-photo'),timerEl=$('ambient-timer');
  if(clock)clock.textContent=formatTimeOfDay(now);
  if(date)date.textContent=formatLongDate(now);
  const meal=tonight();
  if(tonightEl)tonightEl.textContent=meal?'Tonight: '+meal.recipe.title:'Tonight: no dinner planned';
  if(photo){
   photo.replaceChildren();
   if(meal)photo.append(photoFor(meal.full||meal.recipe));
  }
  const next=activeTimers().find(t=>!t.done);
  if(timerEl)timerEl.textContent=next?('Next timer: '+next.label+' · '+formatClock(remainingOf(next))):'';
 }

 function showWallPanel(id){
  for(const panel of document.querySelectorAll('#wall [data-wall-panel]'))panel.hidden=panel.dataset.wallPanel!==id;
 }
 function renderClock(){
  const now=new Date();
  for(const el of document.querySelectorAll('[data-wall-clock]'))el.textContent=formatTimeOfDay(now);
  for(const el of document.querySelectorAll('[data-wall-date]'))el.textContent=formatLongDate(now);
 }
 function renderHero(){
  const meal=tonight();
  const photo=$('wall-hero-photo'),title=$('wall-hero-title'),meta=$('wall-hero-meta'),prep=$('wall-hero-prep'),side=$('wall-hero-side'),shop=$('wall-hero-shop'),sample=$('wall-hero-sample');
  if(!title)return;
  photo.replaceChildren();
  if(!meal){
   title.textContent='No dinner planned';
   meta.textContent='Add a dinner in Meal Plans to fill this display.';
   prep.textContent='';side.textContent='';shop.textContent='';
   if(sample)sample.hidden=true;
   $('wall-start-cook').disabled=true;
   $('wall-view-recipe').disabled=true;
   return;
  }
  photo.append(photoFor(meal.full||meal.recipe));
  title.textContent=meal.recipe.title;
  const bits=[servingsLabel(meal.recipe),formatMinutes(estimateMinutes(meal.recipe))];
  const oven=ovenTemp(meal.full||meal.recipe);
  if(oven)bits.push('Oven '+oven);
  meta.textContent=bits.join(' · ');
  prep.textContent=prepCue(meal.recipe);
  const sideMeal=sideDish(new Date(),meal);
  side.textContent=sideMeal?'On the side · '+sideMeal.recipe.title:'On the side · none planned';
  const left=shoppingCount();
  shop.textContent=left?('Shopping · '+left+' items left'):'Shopping · list is clear';
  if(sample){sample.hidden=!meal.sample;sample.textContent='Sample dinner from the cookbook. Plan tonight’s meal to replace it.';}
  $('wall-start-cook').disabled=false;
  $('wall-view-recipe').disabled=false;
 }
 function timerCard(timer){
  const card=N('article');card.className='timer-card';
  const left=remainingOf(timer);
  if(timer.done)card.classList.add('is-done');
  else if(left<=5*60000)card.classList.add('is-soon');
  if(!timer.running&&!timer.done)card.classList.add('is-paused');
  const digits=N('p',timer.done?'Done':formatClock(left));digits.className='timer-digits';
  const label=N('p',timer.label);label.className='timer-label';
  const actions=N('div');actions.className='timer-actions';
  if(!timer.done){
   const plus=N('button','+1 min');plus.type='button';plus.onclick=()=>updateTimer(timer.id,t=>{
    if(t.running)t.endsAt+=60000;else t.remainingMs+=60000;t.durationMs+=60000;
   });
   const pause=N('button',timer.running?'Pause':'Resume');pause.type='button';pause.onclick=()=>updateTimer(timer.id,t=>{
    if(t.running){t.remainingMs=remainingOf(t);t.running=false;}
    else{t.running=true;t.endsAt=Date.now()+t.remainingMs;}
   });
   actions.append(plus,pause);
  }else{
   const done=N('button','Done');done.type='button';done.onclick=()=>updateTimer(timer.id,t=>{t.cleared=true;});
   actions.append(done);
  }
  card.append(digits,label,actions);
  return card;
 }
 function renderTimers(){
  const host=$('wall-timers-list');
  const focused=document.activeElement;
  const keepFocus=focused&&(focused.classList.contains('timer-new')||focused.closest?.('.timer-card,.cook-timer-bar'));
  const keepText=keepFocus?focused.textContent:'';
  const keepCard=keepFocus?focused.closest('.timer-card'):null;
  const keepIndex=keepCard&&host?[...host.querySelectorAll('.timer-card')].indexOf(keepCard):-1;
  if(host){
   const rows=activeTimers();
   const count=$('wall-timers-count');
   if(count)count.textContent=rows.length?String(rows.length):'';
   let add=host.querySelector('.timer-new');
   for(const node of [...host.children])if(node!==add)node.remove();
   if(!rows.length){
    const empty=N('p','No timers running');empty.className='timer-empty';
    host.insertBefore(empty,add);
   }else rows.forEach(t=>host.insertBefore(timerCard(t),add));
   if(!add){
    add=N('button','+ New timer');add.type='button';add.className='timer-new';add.onclick=()=>{$('timer-picker').hidden=false;$('timer-picker').querySelector('button')?.focus();};
    host.append(add);
   }
  }
  const cookHost=$('cook-timer-bar');
  if(cookHost){
   const current=activeTimers().find(t=>!t.done)||activeTimers().find(t=>t.done);
   cookHost.replaceChildren();
   cookHost.hidden=!current;
   if(current)cookHost.append(timerCard(current));
  }
  if(keepFocus){
   if(keepText==='+ New timer')document.querySelector('.timer-new')?.focus();
   else{
    const cards=[...(host||cookHost||document).querySelectorAll('.timer-card')];
    const card=keepIndex>=0?cards[keepIndex]:cards[0];
    [...(card?.querySelectorAll('button')||[])].find(btn=>btn.textContent===keepText)?.focus();
   }
  }
 }
 function renderScans(){
  const panel=$('wall-scans');
  if(!panel)return;
  const family=root.FamilyKitchen;
  if(!canShowScans(family)){panel.hidden=true;return;}
  const summary=scanSummary(scanRows);
  if(!summary.processing){panel.hidden=true;return;}
  panel.hidden=false;
  const stages=$('wall-scan-stages');
  stages.replaceChildren();
  STAGE_ORDER.forEach((stage,i)=>{
   const bar=N('span');bar.className='scan-stage';
   if(i<summary.stageIndex)bar.classList.add('is-done');
   if(i===summary.stageIndex)bar.classList.add('is-current');
   bar.setAttribute('aria-hidden','true');
   stages.append(bar);
  });
  $('wall-scan-label').textContent=(summary.stageLabel||'Queued for the reader')+' · step '+(summary.stageIndex+1)+' of 5';
  $('wall-scan-ready').textContent=summary.ready?summary.ready+' ready for review':'';
  $('wall-scan-ready').hidden=!summary.ready;
  const chips=$('wall-scan-chips');chips.replaceChildren();
  [['waiting',summary.waiting],['completed',summary.completed],['ready for review',summary.ready]].forEach(([name,n])=>{
   const chip=N('span',n+' '+name);chip.className='scan-chip';chips.append(chip);
  });
 }
 function renderWeek(){
  const host=$('wall-week');
  if(!host)return;
  host.replaceChildren();
  const today=new Date();
  for(let i=0;i<7;i++){
   const date=addDays(today,i);
   const meal=dinnerFor(date);
   const btn=N('button');btn.type='button';btn.className='wall-day';
   btn.dataset.day=dateKey(date);
   if(i===0)btn.classList.add('is-today');
   const label=N('span',i===0?'TODAY · '+date.toLocaleDateString(undefined,{weekday:'short'}).toUpperCase():date.toLocaleDateString(undefined,{weekday:'short'}).toUpperCase());
   label.className='wall-day-name';
   const title=N('span',meal?meal.recipe.title:'No dinner');
   title.className='wall-day-meal';
   const short=N('span',meal?shortName(meal.recipe.title):'Open');
   short.className='wall-day-short';
   btn.append(label,title,short);
   btn.onclick=()=>openDay(date,btn);
   host.append(btn);
  }
  const grocery=$('wall-grocery');
  if(grocery)grocery.textContent='Grocery list · '+shoppingCount();
 }
 function shortName(title){
  const words=String(title||'').split(/\s+/);
  return words.length<=3?title:words.slice(0,3).join(' ');
 }
 function openDay(date,btn){
  lastDayFocus=btn;
  const card=$('wall-day-card');
  const meal=dinnerFor(date);
  $('wall-day-title').textContent=formatLongDate(date);
  const body=$('wall-day-body');
  body.replaceChildren();
  const meals=mealsForDate(date);
  if(!meals.length){
   body.append(N('p',meal&&meal.sample?'No dinner is planned for this day.':'No meals planned for this day.'));
  }else{
   for(const item of meals){
    const row=N('article');row.className='wall-day-meal-card';
    row.append(N('h3',item.recipe.title),N('p',(item.meal||'Dinner')+' · '+servingsLabel(item.recipe)));
    body.append(row);
   }
  }
  showWallPanel('day');
  $('wall-day-back').focus();
 }
 function closeDay(){
  showWallPanel('overview');
  if(lastDayFocus?.isConnected)lastDayFocus.focus();
 }
 function renderWall(){
  renderClock();renderHero();renderTimers();renderScans();renderWeek();renderWake();applyMode();
 }

 function startCook(recipe){
  const meal=recipe?{recipe:guestSafeRecipe(recipe),full:recipe}:tonight();
  if(!meal)return;
  cookState={recipe:meal.full||meal.recipe,safe:meal.recipe,step:0,scale:1,checked:new Set()};
  if(app())app().view('cook');
  else{
   document.body.classList.add('cook-view');
   document.body.classList.remove('wall-view');
  }
  history.replaceState(null,'', 'index.html?view=cook');
  renderCook();
  resetIdle();
  if(wakeWanted)acquireWake();
 }
 function leaveCook(){
  releaseWake();
  if(app())app().view('wall');
  history.replaceState(null,'', 'index.html?view=wall');
  renderWall();
  resetIdle();
  $('wall-start-cook')?.focus();
 }
 function renderCook(){
  const recipe=cookState.recipe;if(!recipe)return;
  const safe=guestSafeRecipe(recipe);
  $('cook-title').textContent=safe.title;
  const steps=safe.instructions;
  const total=Math.max(1,steps.length);
  const step=Math.min(cookState.step,total-1);
  cookState.step=step;
  $('cook-progress-label').textContent='Step '+(step+1)+' of '+total;
  const bar=$('cook-progress');
  bar.replaceChildren();
  for(let i=0;i<total;i++){
   const pip=N('span');pip.className='cook-pip';
   if(i<step)pip.classList.add('is-done');
   if(i===step)pip.classList.add('is-current');
   bar.append(pip);
  }
  const list=$('cook-ingredients');
  list.replaceChildren();
  safe.ingredients.forEach((ing,i)=>{
   const row=N('button');row.type='button';row.className='cook-ingredient';
   row.setAttribute('aria-pressed',String(cookState.checked.has(i)));
   if(cookState.checked.has(i))row.classList.add('is-checked');
   const mark=N('span',cookState.checked.has(i)?'✓':'');mark.className='cook-check';mark.setAttribute('aria-hidden','true');
   const text=N('span',scaleIngredient(ing.text,cookState.scale));
   row.append(mark,text);
   row.onclick=()=>{if(cookState.checked.has(i))cookState.checked.delete(i);else cookState.checked.add(i);renderCook();};
   list.append(row);
  });
  const gathered=cookState.checked.size,all=safe.ingredients.length;
  $('cook-ingredients-summary').textContent='Ingredients · '+gathered+' of '+all;
  $('cook-serves').textContent=servingsLabel(safe)+(cookState.scale!==1?' · '+formatQty(cookState.scale*(safe.servings||1))+' scaled':'');
  for(const btn of document.querySelectorAll('[data-scale]'))btn.setAttribute('aria-pressed',String(Number(btn.dataset.scale)===cookState.scale));
  const current=steps[step]||'Directions not yet captured.';
  renderStepText($('cook-step'),current);
  const next=steps[step+1];
  $('cook-next-preview').textContent=next||'Last step.';
  $('cook-next-wrap').hidden=!next;
  $('cook-prev').disabled=step<=0;
  $('cook-next').textContent=step>=total-1?'Finish cooking':'Next step →';
  renderTimers();renderWake();applyMode();
 }
 function renderStepText(host,text){
  host.replaceChildren();
  const times=extractTimes(text);
  if(!times.length){host.append(document.createTextNode(text));return;}
  let cursor=0;
  for(const time of times){
   if(time.index>cursor)host.append(document.createTextNode(text.slice(cursor,time.index)));
   const chip=N('button','⏱ '+time.label);chip.type='button';chip.className='timer-chip';
   chip.onclick=()=>addTimer(time.label,time.ms);
   host.append(chip);
   cursor=time.index+time.length;
  }
  if(cursor<text.length)host.append(document.createTextNode(text.slice(cursor)));
 }

 async function pollScans(){
  const family=root.FamilyKitchen;
  if(!canShowScans(family)){scanRows=[];renderScans();return;}
  try{scanRows=await family.captureAPI.list();}catch{scanRows=[];}
  if(scanRows&&scanRows.captures)scanRows=scanRows.captures;
  renderScans();
 }

 function bind(){
  applyMode();
  syncTextScale();
  maybePrompt();
  $('kitchen-prompt-on')?.addEventListener('click',()=>setKitchen(true));
  $('kitchen-prompt-off')?.addEventListener('click',()=>{promptSeen=true;storeSet(PROMPT_KEY,'seen');hidePrompt();});
  for(const btn of document.querySelectorAll('[data-kitchen-toggle]'))btn.addEventListener('click',()=>setKitchen(!kitchenOn));
  for(const btn of document.querySelectorAll('[data-wake-toggle]'))btn.addEventListener('click',()=>setWake(!wakeLock));
  $('wall-start-cook')?.addEventListener('click',()=>startCook());
  $('wall-view-recipe')?.addEventListener('click',()=>{
   const meal=tonight();if(!meal||!app())return;
   app().view('cookbook');app().read(meal.full||meal.recipe);
   history.replaceState(null,'','index.html#cookbook');
  });
  $('wall-day-back')?.addEventListener('click',closeDay);
  $('wall-scan')?.addEventListener('click',()=>{location.href='scan.html';});
  $('wall-grocery')?.addEventListener('click',()=>{
   if(app()){app().view('plan');$('shopping-checklist')?.focus();}
   history.replaceState(null,'','index.html#plan');
  });
  $('wall-cook')?.addEventListener('click',()=>startCook());
  $('wall-cookbook')?.addEventListener('click',()=>{
   if(app())app().view('cookbook');
   history.replaceState(null,'','index.html#cookbook');
  });
  $('cook-overview')?.addEventListener('click',leaveCook);
  $('cook-ingredients-toggle')?.addEventListener('click',()=>{
   const panel=$('cook-ingredients-panel');
   const open=!panel.classList.contains('is-open');
   panel.classList.toggle('is-open',open);
   $('cook-ingredients-toggle').setAttribute('aria-expanded',String(open));
  });
  $('cook-prev')?.addEventListener('click',()=>{if(cookState.step>0){cookState.step--;renderCook();}});
  $('cook-next')?.addEventListener('click',()=>{
   const total=cookState.recipe?.instructions?.length||1;
   if(cookState.step>=total-1)leaveCook();
   else{cookState.step++;renderCook();}
  });
  for(const btn of document.querySelectorAll('[data-scale]'))btn.addEventListener('click',()=>{cookState.scale=Number(btn.dataset.scale);renderCook();});
  $('timer-picker')?.querySelectorAll('[data-mins]').forEach(btn=>{
   btn.addEventListener('click',()=>{addTimer(btn.dataset.mins+' min timer',Number(btn.dataset.mins)*60000);$('timer-picker').hidden=true;});
  });
  const closeTimerPicker=()=>{
   const picker=$('timer-picker');
   if(!picker||picker.hidden)return;
   picker.hidden=true;
   document.querySelector('.timer-new')?.focus();
  };
  $('timer-picker-cancel')?.addEventListener('click',closeTimerPicker);
  document.addEventListener('keydown',event=>{
   if(event.key!=='Escape')return;
   const picker=$('timer-picker');
   if(!picker||picker.hidden)return;
   event.preventDefault();
   closeTimerPicker();
  });
  const wake=()=>{resetIdle();};
  for(const ev of ['pointerdown','keydown','touchstart'])document.addEventListener(ev,wake,{passive:true});
  document.addEventListener('visibilitychange',()=>{
   if(!document.hidden&&wakeWanted&&(document.body.classList.contains('cook-view')||document.body.classList.contains('wall-view')))acquireWake();
  });
  addEventListener('pagehide',()=>{releaseWake();});
  addEventListener('resize',syncTextScale);
  new MutationObserver(syncTextScale).observe(document.documentElement,{attributes:true,attributeFilter:['style']});
 }

 let viewing=false;
 function onView(){
  if(viewing)return;
  viewing=true;
  try{onViewNow();}finally{viewing=false;}
 }
 function onViewNow(){
  const wall=document.body.classList.contains('wall-view');
  const cook=document.body.classList.contains('cook-view');
  if($('wall'))$('wall').hidden=!wall;
  if($('cook'))$('cook').hidden=!cook;
  if(wall){renderWall();if(!document.body.classList.contains('wall-ambient'))resetIdle();if(wakeWanted)acquireWake();}
  else if(!cook){if(idleTimer)clearTimeout(idleTimer);releaseWake();}
  if(cook){
   if(!cookState.recipe)startCook();
   else renderCook();
   if(wakeWanted)acquireWake();
  }
 }

 function boot(){
  if(!$('wall')&&!$('cook')){applyMode();maybePrompt();bind();return;}
  bind();
  const start=()=>{
   onView();
   pollScans();
   if(scanPoll)clearInterval(scanPoll);
   scanPoll=setInterval(pollScans,8000);
   if(tickTimer)clearInterval(tickTimer);
   tickTimer=setInterval(()=>{tickTimers();renderClock();if(document.body.classList.contains('wall-ambient'))renderAmbient();},500);
  };
  document.addEventListener('kitchen-ready',start,{once:true});
  if(app()?.recipes?.length)start();
  const observer=new MutationObserver(onView);
  observer.observe(document.body,{attributes:true,attributeFilter:['class']});
 }

 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});
 else boot();
})(globalThis);
