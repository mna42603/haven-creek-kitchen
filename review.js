'use strict';
const $=id=>document.getElementById(id),N=(t,s)=>{const e=document.createElement(t);if(s!==undefined)e.textContent=s;return e;};
const KEY=(globalThis.FamilyKitchen?.key('hcf-review-v1')??'hcf-review-v1'),SEEN=(globalThis.FamilyKitchen?.key('hcf-recipes-seen-v1')??'hcf-recipes-seen-v1'), FIELDS=['title','yield','attribution','family','ingredients','directions','notes','story','answers','state'], LABEL={title:'Name',yield:'How much it makes',attribution:'Who gave it to us',family:'Which family',ingredients:'What you need',directions:'How to make it',notes:'Tips and notes',story:'Family story',answers:'Answers',state:'Status'};
let recipes=[],meta=new Map(),events=[],name='',selected=null,dirty=false,seen=new Set();
const say=s=>$('msg').textContent=s;
try{const v=JSON.parse(localStorage.getItem(KEY)||'{}');events=Array.isArray(v.events)?v.events:[];name=typeof v.name==='string'?v.name:'';const old=JSON.parse(localStorage.getItem(SEEN)||'null');if(Array.isArray(old))seen=new Set(old);}catch{say('Saved work could not be opened.');}
function saveLog(next,who){try{localStorage.setItem(KEY,JSON.stringify({events:next,name:who}));events=next;name=who;return true;}catch{say('Your work could not be saved. Check device storage.');return false;}}
function base(r){return {title:r.title,yield:r.yield||'',attribution:r.attribution||'',family:r.family_source||'',ingredients:r.ingredients.map(i=>(i.group?'['+i.group+'] ':'')+i.text).join('\n'),directions:(r.status==='draft'?meta.get(r.id)?.directions||[]:r.instructions).join('\n'),notes:(r.notes||[]).join('\n'),story:r.family_story||'',answers:JSON.stringify((meta.get(r.id)?.questions||[]).map(()=>({choice:'',text:''}))),state:r.status==='draft'||meta.get(r.id)?.questions.length?'pending':'checked'};}
const latest=(id,list=events)=>list.filter(e=>e.recipeId===id).at(-1);
const current=r=>latest(r.id)?.after||base(r);
const same=(a,b)=>FIELDS.every(k=>a?.[k]===b?.[k]);
const status=s=>({pending:'Needs a check',working:'Started',done:'Ready to send',checked:'Already checked'})[s]||s;
const all=()=>[...recipes,...[...new Set(events.filter(e=>e.created).map(e=>e.recipeId))].filter(id=>!recipes.some(r=>r.id===id)).map(id=>({id,title:latest(id).after.title,category:'Family recipe',status:'draft',ingredients:[],instructions:[],notes:[]}))];
const isNew=r=>!seen.has(r.id);
function stats(){const c={pending:0,working:0,done:0,checked:0};all().forEach(r=>c[current(r).state]++);$('stats').replaceChildren(...Object.entries(c).map(([k,v])=>{const d=N('div');d.append(N('strong',v),N('span',status(k)));return d;}));}
function drawQueue(){stats();const term=$('search').value.trim().toLowerCase(),f=$('filter').value;const rows=all().filter(r=>{const v=current(r),m=meta.get(r.id);if(f==='pending'&&!['pending','working'].includes(v.state))return false;if(f==='family'&&!m?.family&&!v.family&&!latest(r.id)?.created&&!r.id.startsWith('local-'))return false;if(f==='new'&&!isNew(r))return false;if(f==='missing'&&!m?.missing)return false;if(f==='done'&&v.state!=='done')return false;return !term||[v.title,v.attribution,v.family,v.ingredients].join(' ').toLowerCase().includes(term);}).sort((a,b)=>Number(!!meta.get(b.id)?.family)-Number(!!meta.get(a.id)?.family)||current(a).title.localeCompare(current(b).title));$('seen').hidden=f!=='new';const root=$('queue');root.replaceChildren();for(const r of rows){const v=current(r),b=N('button',v.title);b.type='button';b.append(N('small',[v.family|| (meta.get(r.id)?.family?'Family recipe':''),status(v.state),isNew(r)?'New':''].filter(Boolean).join(' · ')));if(selected===r.id)b.setAttribute('aria-current','true');b.onclick=()=>{if(dirty&&!confirm('Leave without saving these changes?'))return;edit(r);if(matchMedia('(max-width:52rem)').matches)$('editor').scrollIntoView({block:'start'});};root.append(b);}if(!rows.length)root.append(N('p','No recipes here.'));}
function field(label,value,multi=false){const l=N('label',label),i=N(multi?'textarea':'input');i.value=value||'';l.append(i);return[l,i];}
// Keep existing event values ("right", "change", "unsure") compatible with older saves.
const questionDone=RecipeMedia.questionDone;
function makeQuestion(q,previous,onChange,number,onResolve){
 const box=N('section');box.className='question simple-question';
 const heading=N('h3',q.ask);heading.id='check-question-'+number;
 box.setAttribute('aria-labelledby',heading.id);
 box.append(N('p',q.now),heading);
 const row=N('div');row.className='answer-buttons';row.setAttribute('role','group');row.setAttribute('aria-labelledby',heading.id);
 const [label,txt]=field(q.mode==='confirm'?'What should we change?':'Fill in the missing part',previous?.text||'',true);
 label.className='correction';
 txt.placeholder=q.mode==='confirm'?'Tell us what is right.':'Write what you know.';
 let choice=['right','change','unsure'].includes(previous?.choice)?previous.choice:'';
 if(q.mode!=='confirm'&&choice==='right')choice='';
 const buttons=[];
 function select(v,focus=false){choice=v;refresh();onChange();if(focus&&!label.hidden)txt.focus();if(v==='right')onResolve();}
 function refresh(){
  for(const [b,v] of buttons)b.setAttribute('aria-pressed',String(v===choice));
  label.hidden=q.mode==='confirm'?choice!=='change':choice==='unsure';
  if(q.mode!=='confirm'&&buttons.length)buttons[buttons.length-1][0].textContent=choice==='unsure'?'Add an answer':'Not sure? Skip';
 }
 function add(text,v,cls){const b=N('button',text);b.type='button';b.className=cls;b.onclick=()=>select(v,v==='change');buttons.push([b,v]);row.append(b);}
 if(q.mode==='confirm'){add('Yes','right','answer-yes');add('No','change','answer-no');}
 else{row.classList.add('missing-answer');}
 const skip=N('button','Not sure? Skip');skip.type='button';skip.className='answer-skip';skip.onclick=()=>{if(choice==='unsure'){select(q.mode==='confirm'?'':'change',q.mode!=='confirm');}else select('unsure');};buttons.push([skip,'unsure']);row.append(skip);
 txt.oninput=()=>{if(q.mode!=='confirm')choice='change';refresh();onChange();};
 const commit=N('button','Save answer');commit.type='button';commit.className='primary question-commit';commit.onclick=()=>{if(questionDone(q,{choice,text:txt.value}))onResolve();else txt.focus();};
 const syncCommit=()=>{commit.hidden=choice!=='change';commit.disabled=!txt.value.trim();};
 const oldRefresh=refresh;refresh=function(){oldRefresh();syncCommit();};
 if(q.mode==='confirm')box.append(row,label,commit);else box.append(label,commit,row);refresh();
 return {box,answer:()=>({choice,text:choice==='change'?txt.value.trim():''}),complete:()=>questionDone(q,{choice,text:txt.value})};
}
function edit(r,creating=false){
 selected=r.id;dirty=false;
 let before=creating?base(r):current(r);const m=meta.get(r.id),root=$('editor');
 root.replaceChildren(N('h2',creating?'Add a family recipe':before.title));
 const form=N('form');const [person,who]=field('Your name',name);if(globalThis.FamilyKitchen){who.value=FamilyKitchen.name;who.readOnly=true;}who.required=true;who.autocomplete='name';
 if(name){const personBox=N('details');personBox.className='review-person';personBox.append(N('summary','Checking as '+name),person);form.append(personBox);}else form.append(person);
 const inputs={};
 const memories=N('details');memories.className='recipe-memories';memories.open=true;
 memories.append(N('summary','Share a memory or tip (optional)'),N('p','Who made this for you? What do you remember? Did they make it in a special way?'));
 for(const [k,label] of [['story','Family memories'],['notes','Cooking tips or notes']]){const [l,i]=field(label,before[k],true);i.rows=2;inputs[k]=i;memories.append(l);}
 const memorySave=N('button','Save memories and tips');memorySave.type='button';memorySave.className='memory-save';
 const memoryStatus=N('p');memoryStatus.className='memory-status';memoryStatus.setAttribute('role','status');
 memories.append(memorySave,memoryStatus,N('p','You can leave these blank. We also save them when you save an answer.'));
 form.append(memories);
 const qs=m?.questions||[],controls=[];let old=[];try{old=JSON.parse(before.answers)}catch{}if(!Array.isArray(old))old=[];
 let savedAnswers=qs.map((q,i)=>old[i]||{choice:'',text:''});
 const reopened=new Set(),questionList=N('div'),resolved=N('details'),resolvedSummary=N('summary'),resolvedList=N('div');
 resolved.className='resolved-answers';resolved.append(resolvedSummary,resolvedList);
 const progress=N('p');progress.className='review-progress';progress.setAttribute('role','status');
 const mark=()=>{dirty=true;};
 function refreshQuestions(){
  const complete=qs.filter((q,i)=>questionDone(q,savedAnswers[i])).length;
  progress.textContent=(qs.length-complete)+' left to check · '+complete+' of '+qs.length+' saved';
  resolvedSummary.textContent='Show checked answers ('+complete+')';resolved.hidden=complete===0;resolvedList.replaceChildren();
  controls.forEach((c,i)=>{
   const checked=questionDone(qs[i],savedAnswers[i]);c.box.hidden=checked&&!reopened.has(i);
   if(checked){const row=N('div');row.className='resolved-answer';const answer=savedAnswers[i];row.append(N('strong',qs[i].ask),N('p',answer.choice==='right'?'Yes — correct':answer.text));const change=N('button','Change answer');change.type='button';change.onclick=()=>{reopened.add(i);refreshQuestions();c.box.scrollIntoView({block:'center'});};row.append(change);resolvedList.append(row);}
  });
 }
 function canFinish(v,answers){return controls.length>0&&qs.every((q,i)=>questionDone(q,answers[i]))&&((v.ingredients&&v.directions)||answers.some(a=>a.choice==='change'&&a.text));}
 function saveQuestion(i){
  const actor=who.value.trim();if(!actor){feedback('Please add your name, then save this answer.');if(person.closest('details'))person.closest('details').open=true;who.focus();return;}
  const answer=controls[i].answer();if(!questionDone(qs[i],answer))return;
  const next=savedAnswers.map((a,j)=>j===i?answer:a);
  const after={...before,story:inputs.story.value.trim(),notes:inputs.notes.value.trim(),answers:JSON.stringify(next),state:'working'};
  if(canFinish(after,next))after.state='done';
  const change={id:crypto.randomUUID(),recipeId:r.id,actor,at:new Date().toISOString(),created:false,previous:latest(r.id)?.id||null,before,after};
  if(!saveLog([...events,change],actor)){feedback('Could not save. Please try again.');return;}
  before=after;savedAnswers=next;reopened.delete(i);memoryStatus.textContent='Memories and tips saved.';
  dirty=Object.entries(inputs).some(([k,v])=>v.value.trim()!==before[k])||controls.some((c,j)=>JSON.stringify(c.answer())!==JSON.stringify(savedAnswers[j]));
  refreshQuestions();drawQueue();drawHistory();drawPhoto();
  feedback(after.state==='done'?'All questions checked. This recipe is ready to send.':'Answer saved. Keep going.');
 }
 if(qs.length){form.append(N('h2','Check these parts'),progress,questionList);qs.forEach((q,i)=>{const control=makeQuestion(q,savedAnswers[i],mark,i,()=>saveQuestion(i));controls.push(control);questionList.append(control.box);});form.append(resolved);refreshQuestions();}
 const ed=N('div');ed.className='edit-grid';
 for(const k of ['title','yield','attribution','family','ingredients','directions']){
  const multi=['ingredients','directions'].includes(k),[l,i]=field(LABEL[k],before[k],multi);
  if(k==='family')i.placeholder='Family name, if you know it';if(multi)i.className='lines';if(k==='title')i.required=true;inputs[k]=i;ed.append(l);
 }
 const full=N('details');full.className='full-recipe-check';full.open=creating||!qs.length||qs.some(q=>q.ask.startsWith('Do the amounts and steps look right?'));
 full.append(N('summary','See or fix the full recipe'),ed);
 const intake=events.find(e=>e.recipeId===r.id&&e.created)?.source;if(intake){const source=N('details');source.append(N('summary','See the old recipe text'),N('p',intake.rawText||'No old text was saved.'),N('p',intake.photoCount?intake.photoCount+' photo(s) were taken. Ask for the old photos.':'No photos were added.'));if(intake.localFiles){
   source.lastChild.remove();
   source.firstChild.textContent='See original files and recipe text';
   const info=N('p','Looking for originals on this device…');source.append(info);
   source.addEventListener('toggle',async()=>{
    if(!source.open)return;
    try{
     const files=await RecipeSources.storage(r.id);
     if(!files?.length)throw Error();
     info.textContent='Originals saved in this browser only.';
     for(const p of files)RecipeSources.preview(source,p.file,p.kind);
    }catch{info.textContent='Originals unavailable here. Ask the contributor for the files.';}
   },{once:true});
  }
  if(intake.localFiles)form.prepend(source);else full.append(source);} 
 if(qs.some(q=>q.ask.startsWith('Do the amounts and steps look right?')))form.insertBefore(full,progress);else form.append(full);
 const actions=N('div');actions.className='actions review-save';const save=N('button','Save for later'),done=N('button','Done');save.type='submit';done.type='submit';done.className='primary';actions.append(done,save);const saveStatus=N('p');saveStatus.className='review-save-status';saveStatus.setAttribute('role','status');form.append(actions,saveStatus);
 const feedback=s=>{say(s);saveStatus.textContent=s;};
 memorySave.onclick=()=>{
  const actor=who.value.trim();if(!actor){feedback('Please add your name first.');if(person.closest('details'))person.closest('details').open=true;who.focus();return;}
  if(creating){feedback('Save the new recipe first using Done or Save for later.');return;}
  const after={...before,story:inputs.story.value.trim(),notes:inputs.notes.value.trim()};
  if(!same(before,after)){
   const change={id:crypto.randomUUID(),recipeId:r.id,actor,at:new Date().toISOString(),created:false,previous:latest(r.id)?.id||null,before,after};
   if(!saveLog([...events,change],actor)){memoryStatus.textContent='Could not save. Try again.';return;}
   before=after;
  }
  dirty=Object.entries(inputs).some(([k,v])=>v.value.trim()!==before[k])||controls.some((c,j)=>JSON.stringify(c.answer())!==JSON.stringify(savedAnswers[j]));
  memoryStatus.textContent='Memories and tips saved.';drawHistory();drawQueue();say('Memories and tips saved.');
 };
 form.oninput=()=>dirty=true;
 form.onsubmit=async e=>{
  e.preventDefault();const actor=who.value.trim();if(!actor){feedback('Please add your name.');who.focus();return;}
  const after={...before};for(const [k,i] of Object.entries(inputs))after[k]=i.value.trim();
  const answers=controls.map(c=>c.answer());after.answers=JSON.stringify(answers);after.state=e.submitter===done||canFinish(after,answers)?'done':(['done','checked'].includes(before.state)&&!qs.length?'done':'working');
  if(after.state==='done'&&controls.some(c=>!c.complete())){feedback('A question still needs an answer. You can save for later.');const first=controls.find(c=>!c.complete());first.box.scrollIntoView({block:'center'});return;}
  // A correction can supply missing facts in the answer box; the owner reconciles them before release.
  if(after.state==='done'&&(!after.ingredients||!after.directions)&&!answers.some(a=>a.choice==='change'&&a.text)){full.open=true;feedback('Please add the missing foods or steps. You can save for later.');return;}
  if(!after.title){full.open=true;feedback('Please add the recipe name.');return;}
  const change={id:crypto.randomUUID(),recipeId:r.id,actor,at:new Date().toISOString(),created:creating,previous:latest(r.id)?.id||null,before:creating?null:before,after};
  if(creating&&globalThis.FamilyKitchen){try{await FamilyKitchen.contribute(change);}catch(err){feedback(err.message);return;}}
  if(!saveLog([...events,change],actor)){feedback('Your work could not be saved. Please try again.');return;}dirty=false;edit(r);
  const message=after.state==='done'?'Thank you! Your answers are saved and ready to send.':'Your work is saved.';say(message);root.querySelector('.review-save-status').textContent=message;drawQueue();
 };
 root.append(form);
 const dish=N('details');
 function drawPhoto(){
  dish.replaceChildren(N('summary','Finished-dish photo'));
  const complete=!creating&&RecipeMedia.eligible(r,before)&&qs.every((q,i)=>questionDone(q,savedAnswers[i]));
  if(!complete){
   dish.append(N('p','Save the recipe with ingredients, directions and all answers before adding a dish photo.'));
   return;
  }
  const recipe={...r,title:before.title};
  const photo=RecipeMedia.figure(recipe);
  photo.style.maxWidth='32rem';
  const image=photo.querySelector('img');image.style.width='100%';image.style.height='auto';
  dish.append(photo,RecipeMedia.editor(recipe,photo,before,qs));
 }
 root.append(dish);drawPhoto();
 const history=N('details');history.className='history';history.append(N('summary','Who changed what?'));
 function drawHistory(){history.replaceChildren(N('summary','Who changed what?'));const log=events.filter(e=>e.recipeId===r.id).slice().reverse();for(const ev of log){const d=N('details');d.append(N('summary',ev.actor+' · '+new Date(ev.at).toLocaleString()));for(const k of FIELDS){if(ev.before?.[k]===ev.after[k])continue;d.append(N('h3',LABEL[k]),N('pre','Before: '+(ev.before?.[k]||'—')+'\nAfter: '+(ev.after[k]||'—')));}history.append(d);}if(!log.length)history.append(N('p','No changes yet.'));}drawHistory();root.append(history);drawQueue();
}
$('search').oninput=drawQueue;$('filter').onchange=drawQueue;
$('new').setAttribute('aria-expanded','false');
$('new').setAttribute('aria-controls','editor');
$('new').onclick=()=>{
 if(dirty&&!confirm('Leave without saving these changes?'))return;
 edit({id:'local-'+crypto.randomUUID(),title:'',status:'draft',ingredients:[],instructions:[],notes:[]},true);
 $('new').setAttribute('aria-expanded','true');
 const editor=$('editor');
 editor.scrollIntoView({block:'start'});
 const nameField=editor.querySelector('.edit-grid input')||editor.querySelector('input:not([readonly])');
 nameField?.focus();
};
$('seen').onclick=()=>{try{seen=new Set(all().map(r=>r.id));localStorage.setItem(SEEN,JSON.stringify([...seen]));drawQueue();say('New recipes marked as seen.');}catch{say('Could not save on this device.');}};
$('export').onclick=()=>{if(dirty){say('Save your work first.');return;}const blob=new Blob([JSON.stringify({format:'hcf-family-review',version:1,events},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=N('a');a.href=url;a.download='family-recipe-review.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);say('File saved. Send it to the next person.');};
function valid(e){return e&&typeof e.id==='string'&&typeof e.recipeId==='string'&&typeof e.actor==='string'&&e.actor.trim()&&typeof e.at==='string'&&Number.isFinite(Date.parse(e.at))&&e.after&&FIELDS.every(k=>typeof e.after[k]==='string')&&['pending','working','done','checked'].includes(e.after.state);}
$('import').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{if(dirty)throw Error('Save your work first.');if(f.size>15*1024*1024)throw Error('This file is too big.');const d=JSON.parse(await f.text());if(d.format!=='hcf-family-review'||d.version!==1||!Array.isArray(d.events)||!d.events.every(valid))throw Error('This is not a recipe review file.');const next=[...events];for(const ev of d.events){const duplicate=next.find(x=>x.id===ev.id);if(duplicate){if(JSON.stringify(duplicate)!==JSON.stringify(ev))throw Error('Two edits have the same ID. No changes were made.');continue;}const prev=latest(ev.recipeId,next);const r=recipes.find(x=>x.id===ev.recipeId);if((prev?.id||null)!==ev.previous||(!prev&&!r&&!ev.created)||(!prev&&r&&ev.created)||(!ev.created&&!same(ev.before,prev?.after||base(r))))throw Error('Two people changed the same recipe. Keep both files and ask for help. Nothing was replaced.');next.push(ev);}if(!saveLog(next,name))return;selected=null;$('editor').replaceChildren(N('p','Pick a recipe to start.'));drawQueue();say('Saved file opened.');}catch(err){say(err.message||'Could not open this file.');}finally{e.target.value='';}};
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
Promise.all(['recipes-preview.json','review-data.json'].map(p=>fetch(p,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json();}))).then(([r,m])=>{recipes=r.filter(recipe=>!recipe.familyRevision);meta=new Map(m.records.map(x=>[x.id,x]));if(localStorage.getItem(SEEN)===null){seen=new Set(m.records.filter(x=>!x.recent).map(x=>x.id));try{localStorage.setItem(SEEN,JSON.stringify([...seen]));}catch{}}const params=new URLSearchParams(location.search);const filter=params.get('show');if(['family','new','missing','done','all'].includes(filter))$('filter').value=filter;const target=all().find(r=>r.id===params.get('id'));if(target){$('filter').value='all';edit(target);}else drawQueue();}).catch(()=>say('Could not load the recipes. Try again.'));

// Private revisions have their own server-backed checklist. No captures, answers
// or grants enter the device-only event log or its shareable export.
if(globalThis.FamilyKitchen?.reviews)privateReviews(FamilyKitchen);
function ingredientText(ing){
 if(!ing||typeof ing!=='object')return '';
 const quantity=ing.quantity==null?'':String(ing.quantity).trim();
 const unit=ing.unit==null?'':String(ing.unit).trim();
 const item=ing.item==null?'':String(ing.item).trim();
 const composed=[quantity,unit,item].filter(Boolean).join(' ');
 const raw=typeof ing.raw==='string'?ing.raw.trim():'';
 if(!raw)return composed;
 if(!composed)return raw;
 const lower=raw.toLowerCase();
 const hasQuantity=!quantity||lower.includes(quantity.toLowerCase());
 const hasItem=!item||lower.includes(item.toLowerCase());
 if(hasQuantity&&hasItem)return raw;
 return composed||raw;
}
function shopLine(line,ing){
 const units={cup:'cup',cups:'cup',tsp:'tsp',teaspoon:'tsp',teaspoons:'tsp',tbsp:'tbsp',tablespoon:'tbsp',tablespoons:'tbsp',g:'g',gram:'g',grams:'g',kg:'kg',oz:'oz',ounce:'oz',ounces:'oz',lb:'lb',lbs:'lb',ml:'ml',l:'l',qt:'qt',slice:'slice',slices:'slice',count:'count'};
 const text=String(line||'').trim();
 const parsed=text.match(/^((?:\d+\s+)?\d+\/\d+|\d+(?:\.\d+)?)\s+([A-Za-z]+)\.?\s+(.+)$/);
 if(parsed&&units[parsed[2].toLowerCase()])return {kind:'exact',quantity:parsed[1],unit:units[parsed[2].toLowerCase()],name:parsed[3].trim()};
 const eggs=text.match(/^((?:\d+\s+)?\d+\/\d+|\d+(?:\.\d+)?)\s+(eggs?)$/i);
 if(eggs)return {kind:'exact',quantity:eggs[1],unit:'count',name:eggs[2]};
 return {kind:'manual'};
}
function privateReviews(family){
 const panel=$('private-review'),work=$('private-work'),notice=$('private-status');
 const api='/api/revisions',person=id=>family.people.find(p=>p.id===id)?.name||'Reviewer';
 let active=null,edited=false,loading=false;
 panel.hidden=false;
 document.querySelector('.review-hint').textContent='The separate checklist below saves changes on this device. File exports only include this checklist.';
 function button(label,handler,primary=false){
  const b=N('button',label);
  b.type='button';b.onclick=handler;
  if(primary)b.className='primary';
  return b;
 }
 function group(...items){
  const box=N('div');box.className='actions';box.append(...items);return box;
 }
 function announce(message){
  notice.textContent=message;
  if(message)notice.focus({preventScroll:true});
 }
 function mayLeave(){
  return !edited||confirm('Leave this answer without saving your changes?');
 }
 window.addEventListener('beforeunload',e=>{if(edited){e.preventDefault();e.returnValue='';}});
 async function request(url,body,binary=false){
  const options={cache:'no-store',redirect:'error',signal:AbortSignal.timeout(60000)};
  if(body)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json','X-Kitchen-Guard':family.guard},body:JSON.stringify(body)});
  const response=await fetch(url,options);
  if(!response.ok)throw Object.assign(Error(),{status:response.status});
  return binary?response.blob():response.json();
 }
 function denied(){
  active=null;edited=false;
  work.replaceChildren(button('Back to private reviews',list));
  announce('This review is no longer available. Check your sign-in or ask the contributor for access.');
 }
 async function run(task){
  if(loading)return;
  loading=true;work.inert=true;work.setAttribute('aria-busy','true');
  notice.textContent='Working...';
  try{await task();}
  catch(e){
   if([401,403,404].includes(e.status))denied();
   else if(e.status===409){
    announce('This revision has changed. Your answer has not been saved. Copy your edits before opening the latest version.');
    notice.append(' ',button('Open latest',()=>{if(mayLeave())list();}));
   }else announce(e.status===400||e.status===422?'Check your answer and try again. For exact amounts, match the ingredient line.':'Could not finish. Check your connection and try again.');
   notice.scrollIntoView({block:'nearest'});
  }finally{
   loading=false;work.inert=false;work.removeAttribute('aria-busy');
   work.querySelector('[data-review-focus]')?.focus({preventScroll:true});
  }
 }
 function list(){
  return run(async()=>{
   const rows=await request(api);
   active=null;edited=false;
   const queue=N('div');queue.className='private-list';
   if(family.captures&&FamilyKitchen.captureAPI?.list){
    try{
     const scans=await FamilyKitchen.captureAPI.list();
     const counts=FamilyKitchen.captureAPI.counts?await FamilyKitchen.captureAPI.counts():null;
     const current=(Array.isArray(scans)?scans:[]).find(scan=>scan&&scan.job&&['queued','leased','done','manual'].includes(scan.job.state));
     const tracker=$('review-tracker');
     if(tracker&&current&&globalThis.ScanProgress){
      ScanProgress.mount(tracker,{
       job:current.job,counts,uploaded:true,captureId:current.id,showAddAnother:true,
       onBatch:drawer=>ScanProgress.fillBatch(drawer,scans)
      });
     }else if(tracker)tracker.hidden=true;
    }catch{}
   }
   for(const row of rows){
    const action=row.approved?'View approved recipe':row.id?'Resume review':'Start review';
    const b=button(action,()=>run(async()=>{
     const record=row.id?await request(api+'/'+encodeURIComponent(row.id)):
      await request(api,{captureId:row.captureId,version:row.version});
     show(record);
    }));
    b.prepend(N('strong',row.title||'Untitled scan'));
    if(!row.owner)b.append(N('small','Assigned to you'));
    queue.append(b);
   }
   const reload=button('Refresh private reviews',list);
   work.replaceChildren(queue,reload);
   announce(rows.length?'':'No private scans are ready to check.');
   const params=new URLSearchParams(location.search);
   const captureWanted=params.get('capture')||'';
   const idWanted=params.get('id')||(location.hash||'').replace(/^#/,'');
   const listed=id=>id&&rows.find(row=>row.captureId===id||row.id===id);
   const captureTarget=listed(captureWanted);
   const idTarget=listed(idWanted);
   const confirmRoot=$('review-confirm');
   if(confirmRoot&&!captureWanted&&!idTarget){
    confirmRoot.hidden=true;
    confirmRoot.replaceChildren();
   }
   if(captureWanted&&family.captures){
    await showConfirm(captureWanted,captureTarget);
    return;
   }
   if(idTarget&&family.captures){
    await showConfirm(idTarget.captureId,idTarget);
    return;
   }
   const target=idTarget;
   if(target){
    const record=target.id?await request(api+'/'+encodeURIComponent(target.id)):
     await request(api,{captureId:target.captureId,version:target.version});
    show(record);
   }
  });
 }
 function change(record,action,body,message,index){
  return run(async()=>{
   const updated=await request(api+'/'+encodeURIComponent(record.id)+'/'+action,{version:record.version,...body});
   show(updated,index,message);
  });
 }
 function readerPill(record,job){
  const engine=(record&&record.readerEngine)||(job&&job.readerEngine)||(job&&job.result&&job.result.readerEngine)||'local';
  const pill=N('span',engine==='cloud_fallback'?'Cloud fallback':'Read locally');
  pill.className='reader-engine-pill';
  pill.dataset.readerEngine=engine==='cloud_fallback'?'cloud_fallback':'local';
  return pill;
 }
 function cloudRereadBox(captureId,version,owner){
  if(!family.cloudVision||!owner||!captureId||!FamilyKitchen.captureAPI?.cloudReread)return null;
  const box=N('div');box.className='cloud-reread';
  const open=button('Re-read with Cloud AI',()=>{noticeBox.hidden=false;confirmSend.focus();});
  const noticeBox=N('div');noticeBox.className='cloud-reread-notice';noticeBox.hidden=true;
  noticeBox.append(N('p','This sends the private recipe photo to the configured external vision provider outside this home network. Local reading stays on this computer unless you continue.'));
  const confirmSend=button('Send photo to Cloud AI',()=>run(async()=>{
   await FamilyKitchen.captureAPI.cloudReread(captureId,version);
   announce('Cloud re-read queued. The private photo leaves this home network only for that request.');
   list();
  }),true);
  const cancel=button('Keep local reading',()=>{noticeBox.hidden=true;open.focus();});
  noticeBox.append(group(confirmSend,cancel));
  box.append(open,noticeBox);
  return box;
 }
 function assignment(record){
  const details=N('details'),label=N('label','Reviewer'),select=N('select');
  details.append(N('summary',record.reviewer?'Assigned to '+person(record.reviewer):'Assign a reviewer'));
  select.add(new Option('Choose a family member',''));
  for(const p of family.people)if(p.id!==family.id)select.add(new Option(p.name,p.id));
  label.append(select);
  const grant=button(record.reviewer?'Reassign for 7 days':'Assign for 7 days',()=>{
   if(!select.value){select.focus();return;}
   if(!mayLeave()||!confirm('Give '+person(select.value)+' access to this recipe, its original files and review history for seven days?'))return;
   change(record,'assign',{reviewer:select.value,expires:Date.now()+7*86400000},'Reviewer assigned.');
  });
  grant.disabled=true;select.onchange=()=>{grant.disabled=!select.value;};
  const actions=group(grant);
  if(record.reviewer){
   details.append(N('p','Access ends '+new Date(record.expires).toLocaleString()+'.'));
   actions.append(button('Remove access',()=>{
    if(mayLeave())change(record,'assign',{reviewer:null},'Reviewer access removed.');
   }));
  }
  details.append(N('p','A reviewer can see this scan and its originals. Reassigning ends the previous reviewer’s access.'),label,actions);
  return details;
 }
 async function source(record,q,root){
  if(!record.pages.length){root.append(N('p',record.text||'Typed recipe. No scan attached.'));return;}
  const select=N('select'),label=N('label','Original page'),view=N('div');
  if(!q.pageId&&q.kind==='ingredient'&&record.pages.length>1)
   select.add(new Option('Choose the page with this ingredient',''));
  record.pages.forEach((p,i)=>select.add(new Option('Page '+(i+1)+(p.id===q.pageId?' (source)':''),p.id)));
  if(record.pages.some(p=>p.id===q.pageId))select.value=q.pageId;
  label.append(select);root.append(label,view);
  async function draw(whole=false){
   const page=record.pages.find(p=>p.id===select.value);
   if(!page){view.replaceChildren(N('p','Choose the original page before confirming this ingredient.'));return;}
   const box=whole?[0,0,1,1]:page.id===q.pageId&&q.box?q.box:page.crop||[0,0,1,1];
   const pending=N('p','Loading the original...');
   view.replaceChildren(pending);
   try{
    const url='/api/captures/'+encodeURIComponent(record.captureId)+'/sources/'+encodeURIComponent(page.sourceId);
    const blob=await request(url,undefined,true);
    if(!pending.isConnected)return;
    if(!['image/png','image/jpeg','image/webp'].includes(page.type)){
     const file=new File([blob],'recipe.'+({'application/pdf':'pdf','text/plain':'txt'}[page.type]||'docx'),{type:page.type});
     view.replaceChildren(N('p',page.type==='application/pdf'?'Check page '+(page.index+1)+' of the original PDF.':'Check the original document.'));
     RecipeSources.preview(view,file,page.type==='application/pdf'?'pdf':'document');return;
    }
    const img=new Image(),link=URL.createObjectURL(blob.slice(0,blob.size,page.type));
    try{img.src=link;await img.decode();}finally{URL.revokeObjectURL(link);}
    if(!pending.isConnected)return;
    const [x,y,w,h]=box,iw=img.naturalWidth,ih=img.naturalHeight;
    if(iw*ih>40000000)throw Error();
    const sw=w*iw,sh=h*ih,scale=Math.min(1,1600/Math.max(sw,sh));
    const dw=Math.max(1,Math.round(sw*scale)),dh=Math.max(1,Math.round(sh*scale));
    const canvas=N('canvas'),turn=page.rotation||0;
    canvas.width=turn%180?dh:dw;canvas.height=turn%180?dw:dh;
    canvas.setAttribute('role','img');canvas.setAttribute('aria-label',whole?'Original page':'Source crop for '+q.label);
    const ctx=canvas.getContext('2d');
    ctx.translate(canvas.width/2,canvas.height/2);ctx.rotate(turn*Math.PI/180);
    ctx.drawImage(img,x*iw,y*ih,sw,sh,-dw/2,-dh/2,dw,dh);
    view.replaceChildren(canvas,button(whole?'Show crop':'Show whole page',()=>draw(!whole)));
   }catch(e){
    if(!pending.isConnected)return;
    if([401,403,404].includes(e.status)){denied();return;}
    view.replaceChildren(N('p','Could not load this page. You can leave the question open.'),button('Retry page',()=>draw(whole)));
   }
  }
  select.onchange=()=>draw();await draw();
 }
 function amount(q){
  const box=N('div'),label=N('label','How should we shop for this ingredient?'),mode=N('select');
  mode.add(new Option('Choose how to count it',''));
  mode.add(new Option('Exact quantity and unit','exact'));
  mode.add(new Option('Check manually when shopping','manual'));
  const exact=N('div');exact.className='review-measure';
  const [food,name]=field('Ingredient name',q.line?.name);
  const [amount,quantity]=field('Quantity',q.line?.quantity);
  quantity.placeholder='1/2 or 1 1/2';quantity.maxLength=32;name.maxLength=150;
  const units=N('label','Unit'),unit=N('select');
  unit.add(new Option('Choose',''));
  for(const u of ['cup','tsp','tbsp','g','kg','oz','lb','ml','l','qt','count','slice'])unit.add(new Option(u,u));
  units.append(unit);exact.append(food,amount,units);
  label.append(mode);box.append(label,exact,N('p','Use a manual check for an amount like "to taste". Leave uncertain amounts open.'));
  mode.value=q.line?.kind||'';unit.value=q.line?.unit||'';
  mode.onchange=()=>{exact.hidden=mode.value!=='exact';};mode.onchange();
  function read(){
   if(mode.value==='manual')return {kind:'manual'};
   for(const control of [mode,name,quantity,unit])if(!control.value.trim()){control.focus();return null;}
   return {kind:'exact',name:name.value.trim(),quantity:quantity.value.trim(),unit:unit.value};
  }
  return {box,read};
 }
 function answer(record,index){
  const q=record.questions[index],card=N('div'),evidence=N('div'),form=N('form');
  card.className='review-pair';form.className='question simple-question';evidence.className='review-evidence';
  card.append(evidence,form);
  const title=N('h3',q.label);
  title.tabIndex=-1;title.dataset.reviewFocus='';
  form.append(N('p','Question '+(index+1)+' of '+record.questions.length),title,N('p',q.value||'Missing from the draft'));
  if(q.alternatives?.length)form.append(N('p','Other readings: '+q.alternatives.join(' / ')));
  if(q.reason)form.append(N('p',q.reason));
  if(q.uncertain){
   const badge=N('span','Check this measurement');
   badge.className='ingredient-uncertain-badge';
   form.append(badge);
   for(const reason of q.review_reasons||[])form.append(N('p',reason));
  }
  if(q.outcome)form.append(N('strong',q.outcome==='yes'?'Checked':'Still unsure'));
  if(q.outcome==='unsure')form.append(N('p','This item is marked Not sure, so approval is still waiting.'));
  if(!record.approved||(record.owner&&q.kind!=='complete')){
   let choice='';
   const [correction,value]=field('Correct this answer',q.value,true);
   value.maxLength=100000;
   correction.append(N('p','Saving a correction starts a new revision. Check every answer again.'));
   const line=q.kind==='ingredient'?amount(q):null;
   const [memories,memory]=field('A memory or note (optional)','',true);
   memory.maxLength=4000;memory.rows=2;
   const save=button('Save answer',null,true);save.type='submit';save.disabled=true;
   const actions=group();actions.classList.add('review-choices');
   for(const [label,key] of [['Yes','yes'],['Correct','correct'],['Not sure','unsure']]){
    if(key==='correct'&&q.kind==='complete')continue;
    if(record.approved&&key!=='correct')continue;
    const b=button(record.approved?'Correct in a new revision':label,()=>{
     choice=key;edited=true;save.disabled=false;
     for(const btn of actions.children)btn.setAttribute('aria-pressed',String(btn===b));
     correction.hidden=key!=='correct';
     if(line)line.box.hidden=key!=='yes';
     if(!correction.hidden)value.focus();
    });
    b.setAttribute('aria-pressed','false');
    if(key==='yes'){
     const blankOptional=(q.field==='yield'||q.field==='instructions')&&!String(q.value||'').trim();
     b.disabled=(!q.value.trim()&&!blankOptional)||/\[check\b/i.test(q.value);
     if(blankOptional)b.textContent='Not on the card';
    }
    actions.append(b);
   }
   correction.hidden=true;form.append(actions,correction);
   if(line){line.box.hidden=true;form.append(line.box);}
   form.append(memories,save);
   form.oninput=()=>{edited=true;};
   form.onsubmit=e=>{
    e.preventDefault();
    if(!choice)return;
    const payload={field:q.field,outcome:choice,memory:memory.value.trim()};
    if(line&&record.pages.length>1){
     const page=evidence.querySelector('select');
     if(!page.value&&choice!=='unsure'){announce('Choose the page with this ingredient.');page.focus();return;}
     if(page.value)payload.pageId=page.value;
    }
    if(choice==='correct'){
     payload.value=value.value.trim();
     if(!payload.value||payload.value===q.value){
      announce('Enter a different value for this correction.');value.focus();return;
     }
    }
    if(line&&choice==='yes'){
     payload.line=line.read();
     if(!payload.line)return;
    }
    const message={yes:'Answer saved.',correct:'Correction saved. Earlier answers on unchanged fields are kept.',unsure:'Saved as not sure. Approval stays blocked until this check is answered Yes or corrected.'};
    change(record,'decisions',payload,message[choice],choice==='correct'?undefined:'next');
   };
  }
  function go(n){
   if(!mayLeave())return;
   show(record,n);work.querySelector('[data-review-focus]')?.focus({preventScroll:true});
  }
  const previous=button('Previous',()=>go(index-1)),next=button('Next',()=>go(index+1));
  previous.disabled=index===0;next.disabled=index===record.questions.length-1;
  form.append(group(previous,next));
  source(record,q,evidence);
  return card;
 }
 function show(record,index,message=''){
  const questions=record.questions;
  const firstOpen=questions.findIndex(q=>!q.outcome);
  if(index==='next'){
   const last=active?.index??-1;
   index=questions.findIndex((q,i)=>i>last&&!q.outcome);
   if(index<0)index=undefined;
  }
  if(index===undefined)index=firstOpen>=0?firstOpen:Math.max(0,questions.findIndex(q=>q.outcome!=='yes'));
  active={record,index};edited=false;
  const back=button('Back to private reviews',()=>{if(mayLeave())list();});
  const title=N('h3',record.fields.title||'Untitled scan');
  const unsureCount=questions.filter(q=>q.outcome==='unsure').length;
  const status=record.published?'Shared with the family':record.approved?'Approved':record.openEssential?record.openEssential+' left to check'+(unsureCount?' · '+unsureCount+' marked not sure, so approval is still waiting':''):'Ready for approval';
  const top=group(back,title,N('strong',status));
  work.replaceChildren(top);
  work.append(readerPill(record));
  const cloud=cloudRereadBox(record.captureId,record.sourceVersion,record.owner&&!record.approved);
  if(cloud)work.append(cloud);
  const flagged=(record.recipe?.ingredients||[]).filter(ing=>ing&&ing.uncertain);
  if(flagged.length){
   const summaryFlags=N('p',flagged.length===1?'1 ingredient needs a quick measurement check':flagged.length+' ingredients need a quick measurement check');
   summaryFlags.className='ingredient-flag-summary';
   summaryFlags.setAttribute('role','status');
   work.append(summaryFlags);
  }
  if(record.owner)work.append(assignment(record));
  if(questions.length)work.append(answer(record,index));
  const summary=N('details');summary.append(N('summary','Check the full revision'));
  for(const [key,label] of [['title','Recipe'],['yield','Yield'],['ingredients','Ingredients'],['instructions','Directions'],['source','Source'],['notes','Notes'],['story','Memory']]){
   if(record.fields[key])summary.append(N('strong',label),N('p',record.fields[key]));
  }
  if(record.recipe?.ingredients?.length){
   summary.append(N('strong','Ingredient checks'));
   const list=N('ul');list.className='ingredient-flag-list';
   for(const ing of record.recipe.ingredients){
    const row=N('li',ingredientText(ing)||'Ingredient');
    if(ing.uncertain){
     row.className='ingredient-uncertain';
     const badge=N('span','Check this measurement');
     badge.className='ingredient-uncertain-badge';
     row.append(badge);
     for(const reason of ing.review_reasons||[])row.append(N('p',reason));
    }
    list.append(row);
   }
   summary.append(list);
  }
  if(record.text)summary.append(N('strong','Original transcription'),N('p',record.text));
  for(const q of questions.filter(q=>q.line)){
   const l=q.line;
   const amount=l.kind==='manual'?'Check manually':l.kind==='component'?l.batches+' batches of '+l.ref:[l.quantity,l.unit,l.name].join(' ');
   summary.append(N('strong',q.label+' for shopping'),N('p',amount));
  }
  const history=N('details');history.append(N('summary','Who checked this recipe?'));
  for(const h of record.history){
   const label=questions.find(q=>q.field===h.field)?.label||h.field;
   history.append(N('strong',h.by+' · '+new Date(h.at).toLocaleString()),N('p',label?label+' · '+h.outcome:h.outcome));
   if(h.outcome==='correct')history.append(N('p','Before: '+(h.previous||'Missing')),N('p','After: '+h.value));
   if(h.memory)history.append(N('p',h.memory));
  }
  if(!record.history.length)history.append(N('p','No answers saved yet.'));
  work.append(summary,history);
  if(record.owner&&!record.approved&&!record.openEssential){
   summary.open=true;
   work.append(button('Approve this revision',()=>{
    if(!mayLeave()||!confirm('Approve this exact revision? It stays private until you choose to publish it.'))return;
    change(record,'approve',{},'Revision approved. Publication is a separate choice.');
   },true));
  }
  if(record.owner&&record.approved&&!record.published&&family.publications&&RecipeMedia.publicationControls){
   work.append(RecipeMedia.publicationControls(record));
  }
  announce(message);
  top.scrollIntoView({block:'nearest'});
 }
 async function showConfirm(captureId,listed){
  const confirmRoot=$('review-confirm');
  const tracker=$('review-tracker');
  work.replaceChildren();
  confirmRoot.hidden=false;
  confirmRoot.replaceChildren(N('p','Opening this recipe…'));
  let capture;
  try{capture=await FamilyKitchen.captureAPI.read(captureId);}
  catch{
   confirmRoot.replaceChildren(N('p','This recipe is not ready to review yet.'));
   return;
  }
  const job=capture.job;
  let counts=null;
  try{counts=FamilyKitchen.captureAPI.counts?await FamilyKitchen.captureAPI.counts():null;}catch{}
  if(tracker&&globalThis.ScanProgress){
   let preview=null;
   try{
    const first=(capture.pages||[])[0];
    if(first&&first.sourceId)preview=await request('/api/captures/'+encodeURIComponent(capture.id)+'/sources/'+encodeURIComponent(first.sourceId),undefined,true);
   }catch{}
   ScanProgress.mount(tracker,{job,counts,uploaded:true,captureId,showAddAnother:true,preview,pages:capture.pages,title:capture.fields&&capture.fields.title});
  }
  if(!job||!(job.state==='done'||job.stage==='ready')){
   confirmRoot.replaceChildren(N('p','This recipe is still being read. You can leave this page.'));
   return;
  }
  let record=listed&&listed.id?await request(api+'/'+encodeURIComponent(listed.id)):
   await request(api,{captureId:capture.id,version:capture.version});
  async function publishApproved(current){
   if(!confirm('Share this approved revision of “'+(current.fields&&current.fields.title||'this recipe')+'” with every household in the family cookbook?'))
    return false;
   await request('/api/revisions/'+encodeURIComponent(current.id)+'/publish',{version:current.version});
   record=await request(api+'/'+encodeURIComponent(current.id));
   announce('Saved to the cookbook.');
   await draw();
   return true;
  }
  const recipe=record.recipe||job.result&&job.result.recipe||{};
  const ingredients=Array.isArray(recipe.ingredients)?recipe.ingredients:[];
  const confirmed=new Set();
  for(const q of record.questions||[]){
   const match=/^ingredient\.(\d+)$/.exec(q.field||'');
   if(match&&(q.outcome==='yes'||q.outcome==='correct'))confirmed.add(+match[1]);
  }
  const fields={
   title:record.fields.title||recipe.title||'',
   yield:record.fields.yield||recipe.yield||'',
   ingredients:record.fields.ingredients||ingredients.map(ingredientText).filter(Boolean).join('\n'),
   instructions:record.fields.instructions||(recipe.steps||[]).join('\n')
  };
  const photoUrls=[];
  const pageBlobs=new Map();
  const unresolved=new Set();
  const readingChoice=new Map();
  const fieldErrors={title:'',ingredients:''};
  const amountIssue=new Map();
  const blankAmount=new Map();
  for(const q of record.questions||[]){
   if(q.outcome==='yes'&&/^reading\.\d+$/.test(q.field||''))readingChoice.set(q.field,q.value);
  }
  function revokePhotos(){
   for(const url of photoUrls)URL.revokeObjectURL(url);
   photoUrls.length=0;
  }
  addEventListener('pagehide',revokePhotos);
  async function sourceBlob(page){
   if(!page||!page.sourceId)return null;
   if(pageBlobs.has(page.sourceId))return pageBlobs.get(page.sourceId);
   const blob=await request('/api/captures/'+encodeURIComponent(capture.id)+'/sources/'+encodeURIComponent(page.sourceId),undefined,true);
   pageBlobs.set(page.sourceId,blob);
   return blob;
  }
  function blobUrl(blob){
   const url=URL.createObjectURL(blob);
   photoUrls.push(url);
   return url;
  }
  function loadImage(url){
   return new Promise(resolve=>{
    const img=new Image();
    img.onload=()=>resolve(img);
    img.onerror=()=>resolve(null);
    img.src=url;
   });
  }
  async function cropCanvas(page,box){
   try{
    const blob=await sourceBlob(page);
    if(!blob)return null;
    const image=await loadImage(blobUrl(blob));
    if(!image||!globalThis.FractionReview||!FractionReview.measuredBox(box))return null;
    const canvas=N('canvas');
    canvas.className='fraction-crop';
    canvas.width=Math.max(1,Math.round(image.naturalWidth*box[2]));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*box[3]));
    canvas.getContext('2d').drawImage(image,box[0]*image.naturalWidth,box[1]*image.naturalHeight,box[2]*image.naturalWidth,box[3]*image.naturalHeight,0,0,canvas.width,canvas.height);
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','Cropped handwritten line from the original page');
    return canvas;
   }catch{return null;}
  }
  async function draw(){
   revokePhotos();
   confirmRoot.replaceChildren();
   const layout=N('div');layout.className='confirm-layout';
   const photos=N('div');photos.className='confirm-photos';
   const toggle=N('button','See original');toggle.type='button';toggle.className='confirm-photo-toggle';
   const strip=N('div');strip.className='confirm-photo-strip';
   const dots=N('div');dots.className='confirm-photo-dots';
   photos.append(toggle,strip,dots);
   toggle.onclick=()=>{strip.hidden=!strip.hidden;dots.hidden=strip.hidden;};
   if(matchMedia('(min-width:52rem)').matches){strip.hidden=false;}
   else strip.hidden=true;
   dots.hidden=strip.hidden;
   const pages=record.pages||capture.pages||[];
   for(const [i,page] of pages.entries()){
    const figure=N('figure');
    const cap=N('figcaption','Page '+(i+1));
    figure.append(cap);
    try{
     const blob=await sourceBlob(page);
     const imageType=page.type||blob&&blob.type||'';
     if(blob&&['image/png','image/jpeg','image/webp'].includes(imageType)){
      const img=N('img');
      img.alt='Original page '+(i+1);
      img.src=blobUrl(blob);
      figure.append(img);
     }else figure.append(N('p','Original document page '+(i+1)));
    }catch{figure.append(N('p','Could not load this original.'));}
    strip.append(figure);
    const dot=N('button',String(i+1));dot.type='button';dot.className='confirm-photo-dot';
    dot.setAttribute('aria-label','Show page '+(i+1));
    dots.append(dot);
   }
   const form=N('form');form.className='confirm-form';
   const flagged=ingredients.map((ing,i)=>({ing,i})).filter(({ing})=>ing&&ing.uncertain);
   const questions=record.questions||[];
   const openChecks=questions.length?questions.filter(q=>{
    if(q.outcome==='yes')return false;
    const match=/^ingredient\.(\d+)$/.exec(q.field||'');
    if(match&&confirmed.has(+match[1]))return false;
    if(/^reading\.\d+$/.test(q.field||'')&&readingChoice.has(q.field))return false;
    return true;
   }):flagged.filter(({i})=>!confirmed.has(i));
   const openCount=openChecks.length;
   const counter=N('p',openCount===1?'1 to double-check':openCount+' to double-check');
   counter.className='confirm-counter';
   counter.setAttribute('role','status');
   form.append(N('h2','Review and confirm'),readerPill(record,job),counter);
   const cloud=cloudRereadBox(capture.id,capture.version,record.owner&&!record.approved);
   if(cloud)form.append(cloud);
   const titleLabel=N('label','Recipe title'),title=N('input');title.value=fields.title;title.id='confirm-title';titleLabel.append(title);
   if(fieldErrors.title){const err=N('p',fieldErrors.title);err.className='confirm-field-error';err.id='confirm-title-error';title.setAttribute('aria-invalid','true');title.setAttribute('aria-describedby',err.id);titleLabel.append(err);}
   const yieldLabel=N('label','Yield'),yieldInput=N('input');yieldInput.value=fields.yield;yieldLabel.append(yieldInput);
   if(!String(fields.yield||'').trim())yieldLabel.append(N('p','Leave blank if the yield is not on the card.'));
   form.append(titleLabel,yieldLabel);
   const ingList=N('div');ingList.className='confirm-ingredients';
   const lines=(fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
   let ingArea=null;
   for(const [i,line] of lines.entries()){
    const ing=ingredients[i]||{};
    const row=N('div');row.className='confirm-line';
    const text=N('p',line);text.className='confirm-line-text';
    row.append(text);
    if(ing.uncertain&&!confirmed.has(i)){
     row.classList.add('confirm-flagged');
     const badge=N('span',unresolved.has(i)?'Left unresolved':'Check this');
     badge.className='confirm-check-badge';
     const icon=N('span','!');icon.className='confirm-check-icon';icon.setAttribute('aria-hidden','true');
     badge.prepend(icon);
     row.append(badge);
     for(const reason of ing.review_reasons||[])row.append(N('p',reason));
     const panel=N('div');panel.className='fraction-review';
     const plan=globalThis.FractionReview?FractionReview.reviewPlan(job,pages):{regions:[],fallback:true,flaggedCount:job&&job.flaggedCount||0};
     const hit=(plan.regions||[]).find(item=>item.index===i);
     const region=hit&&hit.region;
     const pair=N('div');pair.className='fraction-review-pair';
     if(region){
      const page=pages.find(item=>item.id===region.pageId);
      const crop=page?await cropCanvas(page,region.box):null;
      if(crop)pair.append(crop);
      else pair.append(N('p','The original line could not be cropped. Compare with the full page.'));
     }else{
      const note=N('p',(plan.flaggedCount||1)+' flagged amount'+(plan.flaggedCount===1?'':'s')+'. Compare with the full original page. The reader did not identify a line location.');
      note.className='fraction-fallback';
      pair.append(note);
      try{
       const page=pages[0];
       const blob=page?await sourceBlob(page):null;
       const imageType=page&&(page.type||blob&&blob.type)||'';
       if(blob&&['image/png','image/jpeg','image/webp'].includes(imageType)){
        const img=N('img');
        img.className='fraction-full';
        img.alt='Full original page for comparison';
        img.src=blobUrl(blob);
        pair.append(img);
       }else if(blob)pair.append(N('p','Original document page 1'));
      }catch{pair.append(N('p','Could not load the original page.'));}
     }
     const amountBox=N('div');amountBox.className='fraction-amount';
     const amountLabel=N('label','Amount');
     const amount=N('input');amount.value=ing.quantity&&ing.unit?ing.quantity+' '+ing.unit:line;
     amountLabel.append(amount);
     if(amountIssue.get(i)){const err=N('p',amountIssue.get(i));err.className='confirm-field-error';err.id='fraction-amount-error-'+i;amount.setAttribute('aria-invalid','true');amount.setAttribute('aria-describedby',err.id);amountBox.append(amountLabel,err);}
     else if(blankAmount.get(i)){const note=N('p',blankAmount.get(i));note.className='confirm-field-error';note.id='fraction-amount-blank-'+i;amount.setAttribute('aria-describedby',note.id);amountBox.append(amountLabel,note);}
     else amountBox.append(amountLabel);
     pair.append(amountBox);
     panel.append(pair);
     const actions=N('div');actions.className='fraction-actions';
     const showAmountError=message=>{
      amountBox.querySelectorAll('.confirm-field-error').forEach(node=>node.remove());
      const err=N('p',message);err.className='confirm-field-error';
      amountBox.append(err);
      amount.setAttribute('aria-invalid','true');
      amount.focus();
     };
     const ok=N('button','Confirm');ok.type='button';
     ok.onclick=async()=>{
      const typed=amount.value.trim();
      if(!typed){
       showAmountError('Amount is blank. Confirm keeps the original reading, or type an amount first.');
       return;
      }
      const issue=globalThis.FractionReview?.amountIssue?FractionReview.amountIssue(typed):'';
      if(issue==='malformed'){
       showAmountError('Enter a valid amount, such as 1/3 cup.');
       return;
      }
      blankAmount.delete(i);amountIssue.delete(i);
      confirmed.add(i);unresolved.delete(i);await draw();
     };
     const edit=N('button','Correct');edit.type='button';
     edit.onclick=async()=>{
      const next=lines.slice();
      const typed=amount.value.trim();
      if(!typed){
       showAmountError('Enter an amount before correcting this line.');
       return;
      }
      const issue=globalThis.FractionReview?.amountIssue?FractionReview.amountIssue(typed):'';
      if(issue==='malformed'){
       showAmountError('Enter a valid amount, such as 1/3 cup.');
       return;
      }
      amountIssue.delete(i);blankAmount.delete(i);
      next[i]=ing.quantity&&ing.unit&&typed!==line?typed+(ing.item?' '+ing.item:''):typed;
      if(ing.item&&typed.toLowerCase().includes(String(ing.item).toLowerCase()))next[i]=typed;
      fields.ingredients=next.filter(Boolean).join('\n');
      confirmed.add(i);unresolved.delete(i);
      await draw();
     };
     const leave=N('button','Leave unresolved');leave.type='button';
     leave.onclick=()=>{confirmed.delete(i);unresolved.add(i);draw();};
     actions.append(ok,edit,leave);panel.append(actions);
     row.append(panel);
    }
    ingList.append(row);
   }
   if(!lines.length){
    const emptyLabel=N('label','Ingredients, one per line');
    ingArea=N('textarea');ingArea.rows=6;ingArea.value=fields.ingredients||'';ingArea.id='confirm-ingredients';
    emptyLabel.append(ingArea);
    if(fieldErrors.ingredients){const err=N('p',fieldErrors.ingredients);err.className='confirm-field-error';ingArea.setAttribute('aria-invalid','true');emptyLabel.append(err);}
    ingList.append(emptyLabel);
   }
   const readings=(record.questions||[]).filter(q=>/^reading\.\d+$/.test(q.field||'')&&q.outcome!=='yes'&&q.alternatives?.length);
   if(readings.length){
    const box=N('div');box.className='confirm-readings';
    box.append(N('h3','Unclear words'));
    for(const q of readings){
     const item=N('div');item.className='confirm-reading';
     item.append(N('p',q.value||'Missing reading'));
     if(q.reason)item.append(N('p',q.reason==='unclear_word'?'The reader was unsure of this wording.':q.reason));
     const choices=N('div');choices.className='fraction-actions';
     const options=[q.value,...(q.alternatives||[])].filter((value,index,all)=>value&&all.indexOf(value)===index);
     for(const option of options){
      const b=N('button',option);b.type='button';
      b.setAttribute('aria-pressed',String(readingChoice.get(q.field)===option));
      b.onclick=async()=>{readingChoice.set(q.field,option);await draw();};
      choices.append(b);
     }
     item.append(choices);
     box.append(item);
    }
    form.append(box);
   }
   const dirLabel=N('label','Directions'),dirs=N('textarea');dirs.rows=6;dirs.value=fields.instructions;dirLabel.append(dirs);
   if(!String(fields.instructions||'').trim())dirLabel.append(N('p','Leave blank if the directions are not on the card.'));
   form.append(N('h3','Ingredients'),ingList,dirLabel);
   const more=N('details');more.className='confirm-more';
   more.append(N('summary','More details'));
   for(const [key,label] of [['type','Source type'],['source','Who gave it'],['family','Family'],['story','Story'],['notes','Notes']]){
    const value=record.fields[key]||'';
    more.append(N('strong',label),N('p',value||'None saved'));
   }
   more.append(N('strong','Raw text'),N('p',record.text||'No raw text saved.'));
   form.append(more);
   const save=N('button','Save to cookbook');save.type='submit';save.className='primary';
   form.append(save);
   if(record.owner&&record.approved&&!record.published&&family.publications){
    const publish=N('button','Publish to cookbook');publish.type='button';publish.className='primary';
    publish.id='confirm-publish';
    publish.onclick=async()=>{
     try{
      const shared=await publishApproved(record);
      if(shared)announce('Saved to the cookbook.');
     }catch(err){
      announce(err.status===409?'This recipe changed. Reload and try again.':'Could not publish. Try again.');
     }
    };
    form.append(publish);
   }
   form.onsubmit=async e=>{
    e.preventDefault();
    fields.title=title.value.trim();
    fields.yield=yieldInput.value.trim();
    fields.instructions=dirs.value.trim();
    if(ingArea)fields.ingredients=ingArea.value;
    fieldErrors.title=fields.title?'':'Recipe title cannot be empty.';
    const pendingLines=(fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    fieldErrors.ingredients=pendingLines.length?'':'Add ingredients, one per line.';
    if(fieldErrors.title||fieldErrors.ingredients){
     announce(fieldErrors.title||fieldErrors.ingredients);
     await draw();
     (fieldErrors.title?confirmRoot.querySelector('#confirm-title'):confirmRoot.querySelector('#confirm-ingredients'))?.focus();
     return;
    }
    const remain=flagged.filter(({i})=>!confirmed.has(i)).length;
    const finish=async()=>{
     try{
      let current=record;
      const question=field=>(current.questions||[]).find(q=>q.field===field);
      const post=async body=>{
       current=await request(api+'/'+encodeURIComponent(current.id)+'/decisions',{version:current.version,...body});
      };
      const correct=async(field,value,allowBlank=false)=>{
       const next=String(value||'').trim();
       const prev=String(question(field)?.value??current.fields[field]??'').trim();
       if(next===prev)return;
       if(!next&&!allowBlank)return;
       await post({field,outcome:'correct',value:next});
      };
      const yes=async(field,extra={})=>{
       const latest=question(field);
       if(!latest||latest.outcome==='yes')return;
       const blankOptional=(field==='yield'||field==='instructions')&&!String(latest.value||'').trim();
       if(!String(latest.value||'').trim()&&!blankOptional)return;
       await post({field,outcome:'yes',...extra});
      };
      await correct('title',fields.title);
      await correct('yield',fields.yield,true);
      await correct('instructions',fields.instructions,true);
      const lines=(fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      if(question('ingredients'))await correct('ingredients',lines.join('\n'));
      for(const q of (current.questions||[]).filter(item=>/^reading\.\d+$/.test(item.field||''))){
       if(q.outcome==='yes')continue;
       const chosen=readingChoice.get(q.field)||(!q.alternatives?.length?q.value:'');
       if(!chosen)continue;
       if(chosen!==q.value)await correct(q.field,chosen);
       await yes(q.field);
      }
      for(let i=0;i<lines.length;i++){
       const field='ingredient.'+i;
       await correct(field,lines[i]);
       const flaggedLine=!!(ingredients[i]&&ingredients[i].uncertain);
       if(flaggedLine&&!confirmed.has(i))continue;
       const latest=question(field);
       if(!latest||latest.outcome==='yes')continue;
       const body={field,outcome:'yes',line:shopLine(lines[i],ingredients[i])};
       const pageId=latest.pageId||((current.pages||[]).length>1?current.pages[0]?.id:null);
       if(pageId)body.pageId=pageId;
       await post(body);
      }
      await yes('title');
      await yes('yield');
      await yes('instructions');
      for(const field of ['source','notes','story'])await yes(field);
      await yes('complete');
      record=current;
      const remaining=(record.questions||[]).filter(q=>q.outcome!=='yes');
      if(remaining.length){
       announce('Not in the cookbook yet. Still needs a check: '+remaining.map(q=>q.label).join(', ')+'.');
       await draw();
       return;
      }
      if(record.owner&&!record.approved){
       current=await request(api+'/'+encodeURIComponent(record.id)+'/approve',{version:record.version});
       record=current;
      }
      if(record.owner&&record.approved&&!record.published&&family.publications){
       const shared=await publishApproved(record);
       if(!shared){
        announce('Approved. This recipe stays private until you publish it.');
        await draw();
       }
       return;
      }
      if(record.published)announce('Saved to the cookbook.');
      else announce('Approved. Publish this revision to put it in the cookbook.');
     }catch(err){
      announce(err.status===409?'This recipe changed. Reload and try again.':'Could not save. Try again.');
     }
    };
    if(remain){
     const dialog=$('save-anyway-dialog');
     $('save-anyway-copy').textContent=remain+(remain===1?' item isn\'t checked yet. Save anyway?':' items aren\'t checked yet. Save anyway?');
     dialog.showModal();
     $('save-anyway-cancel').onclick=()=>dialog.close();
     $('save-anyway-confirm').onclick=()=>{dialog.close();finish();};
     return;
    }
    finish();
   };
   layout.append(photos,form);
   confirmRoot.append(layout);
  }
  await draw();
 }
 list();
}
