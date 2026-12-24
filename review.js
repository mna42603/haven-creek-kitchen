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
 const heading=N('h2',creating?'Add a family recipe':before.title);heading.tabIndex=-1;heading.id='review-editor-heading';
 root.replaceChildren(heading);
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
  if(!saveLog([...events,change],actor)){feedback('Your work could not be saved. Please try again.');return;}dirty=false;
  if(e.submitter===done){
   const next=all().find(item=>item.id!==r.id&&['pending','working'].includes(current(item).state));
   drawQueue();
   if(next){
    edit(next);
    const nextHeading=root.querySelector('#review-editor-heading')||root.querySelector('h2');
    window.scrollTo(0,0);
    nextHeading?.focus({preventScroll:true});
    const message='Saved. Opening the next recipe.';
    say(message);
    const status=root.querySelector('.review-save-status');
    if(status)status.textContent=message;
    return;
   }
   selected=null;
   root.replaceChildren(N('p','Pick a recipe to start.'));
   const message='Saved — all caught up! No more recipes waiting for review.';
   say(message);
   const queueHead=document.querySelector('.queue h2');
   if(queueHead){queueHead.tabIndex=-1;queueHead.focus({preventScroll:true});}
   window.scrollTo(0,0);
   return;
  }
  edit(r);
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
Promise.all(['recipes-preview.json','review-data.json'].map(p=>fetch(p,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json();}))).then(([r,m])=>{recipes=r.filter(recipe=>!recipe.familyRevision);meta=new Map(m.records.map(x=>[x.id,x]));if(localStorage.getItem(SEEN)===null){seen=new Set(m.records.filter(x=>!x.recent).map(x=>x.id));try{localStorage.setItem(SEEN,JSON.stringify([...seen]));}catch{}}const params=new URLSearchParams(location.search);const filter=params.get('show');if(['family','new','missing','done','all'].includes(filter))$('filter').value=filter;const target=all().find(r=>r.id===params.get('id'));if(target){$('filter').value='all';edit(target);if(globalThis.FamilyKitchen?.reviews){document.body.classList.add('review-live','review-archive-view');const back=document.querySelector('.review-archive-back');if(back)back.hidden=false;}}else drawQueue();}).catch(()=>say('Could not load the recipes. Try again.'));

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
 const queueView=$('review-queue-view'),completedView=$('review-completed-view'),archive=$('review-archive');
 let active=null,edited=false,loading=false,pollTimer=0,queueCount=0,lastOpened='';
 document.body.classList.add('review-live');
 panel.hidden=false;
 const hint=document.querySelector('.review-hint');
 if(hint)hint.textContent='The separate checklist below saves changes on this device. File exports only include this checklist.';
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
 async function request(url,body,binary=false,method){
  const options={cache:'no-store',redirect:'error',signal:AbortSignal.timeout(60000)};
  const verb=method||(body?'POST':'GET');
  if(verb!=='GET'){
   options.method=verb;
   options.headers={'X-Kitchen-Guard':family.guard};
   if(verb!=='DELETE'){
    options.headers['Content-Type']='application/json';
    options.body=JSON.stringify(body||{});
   }
  }
  const response=await fetch(url,options);
  if(!response.ok)throw Object.assign(Error(),{status:response.status});
  if(response.status===204)return null;
  const type=response.headers.get('content-type')||'';
  return binary?response.blob():(type.includes('json')?response.json():response.blob());
 }
 function params(){return new URLSearchParams(location.search);}
 function captureWanted(){
  return params().get('capture')||(location.hash||'').replace(/^#/,'');
 }
 function showChrome(mode){
  const archiveBack=archive&&archive.querySelector('.review-archive-back');
  document.body.classList.toggle('review-archive-view',mode==='archive');
  if(queueView)queueView.hidden=mode!=='queue';
  if(completedView)completedView.hidden=mode!=='completed';
  if(archive)archive.hidden=mode!=='archive';
  if(archiveBack)archiveBack.hidden=mode!=='archive';
  panel.hidden=mode==='archive';
  if(mode==='queue'||mode==='completed'||mode==='archive'){
   const confirmRoot=$('review-confirm');
   if(confirmRoot){confirmRoot.hidden=true;confirmRoot.replaceChildren();}
   work.replaceChildren();
  }
 }
 function placeholderThumb(){
  const span=N('span');span.className='review-queue-thumb';span.setAttribute('aria-hidden','true');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 64 64');svg.setAttribute('width','64');svg.setAttribute('height','64');svg.setAttribute('focusable','false');
  const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
  rect.setAttribute('x','8');rect.setAttribute('y','6');rect.setAttribute('width','48');rect.setAttribute('height','52');rect.setAttribute('rx','4');
  rect.setAttribute('fill','#f4ebdb');rect.setAttribute('stroke','#c9b58f');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d','M18 20h28M18 30h28M18 40h18');path.setAttribute('stroke','#8a6a34');path.setAttribute('stroke-width','3');path.setAttribute('fill','none');
  svg.append(rect,path);span.append(svg);
  return span;
 }
 async function thumbFor(captureId,sourceId){
  if(!captureId||!sourceId)return placeholderThumb();
  try{
   const blob=await request('/api/captures/'+encodeURIComponent(captureId)+'/sources/'+encodeURIComponent(sourceId),undefined,true);
   const img=N('img');
   img.alt='';
   img.src=URL.createObjectURL(blob);
   img.addEventListener('load',()=>{},{once:true});
   return img;
  }catch{return placeholderThumb();}
 }
 function unresolvedFlaggedCount(record,confirmed){
  const ingredients=record&&record.recipe&&Array.isArray(record.recipe.ingredients)?record.recipe.ingredients:[];
  const done=confirmed||new Set();
  if(!confirmed){
   for(const q of record&&record.questions||[]){
    const match=/^ingredient\.(\d+)$/.exec(q.field||'');
    if(match&&(q.outcome==='yes'||q.outcome==='correct'))done.add(+match[1]);
   }
  }
  if(ingredients.length)return ingredients.filter((ing,i)=>ing&&ing.uncertain&&!done.has(i)).length;
  return Number.isInteger(record&&record.flaggedCount)?record.flaggedCount:0;
 }
 function pillFor(item){
  const pill=N('span');pill.className='review-status-pill';
  const count=Number.isInteger(item.openCount)?item.openCount:item.flaggedCount;
  if(item.kind==='failed'){pill.classList.add('failed');pill.textContent="Couldn't read this one";}
  else if(count>0){
   pill.classList.add('flagged');
   pill.textContent=count===1?'1 ingredient to check':count+' ingredients to check';
  }else{pill.classList.add('ready');pill.textContent='Ready to save';}
  return pill;
 }
 function openDialog(dialog,heading,trigger){
  dialog.scrollTop=0;
  dialog.showModal();
  heading.tabIndex=-1;
  heading.focus({preventScroll:true});
  const restore=()=>{trigger&&trigger.focus({preventScroll:true});};
  dialog.addEventListener('close',restore,{once:true});
 }
 function denied(){
  active=null;edited=false;
  showChrome('focus');
  const back=N('a','← Back to queue');back.className='review-back';back.href='review.html';
  work.replaceChildren(back);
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
   if(notice.textContent==='Working...')notice.textContent='';
   work.querySelector('[data-review-focus]')?.focus({preventScroll:true});
  }
 }
 function jobKind(job){
  if(!job)return 'ready';
  if(job.state==='queued'||job.state==='leased')return 'processing';
  if(job.state==='manual'||job.state==='failed'||job.stage==='failed')return 'failed';
  if(job.state==='done'||job.stage==='ready')return 'ready';
  return 'ready';
 }
 async function loadBoard(){
  const rows=await request(api);
  let scans=[];
  try{scans=family.captures&&FamilyKitchen.captureAPI?.list?await FamilyKitchen.captureAPI.list():[];}catch{}
  const byId=new Map((Array.isArray(scans)?scans:[]).map(scan=>[scan.id,scan]));
  for(const row of rows){
   if(row.captureId&&!byId.has(row.captureId)&&FamilyKitchen.captureAPI?.read){
    try{byId.set(row.captureId,await FamilyKitchen.captureAPI.read(row.captureId));}catch{}
   }
  }
  const waiting=[],completed=[],processing=[];
  const seen=new Set();
  for(const row of rows){
   const scan=byId.get(row.captureId)||{};
   const job=scan.job;
   const kind=jobKind(job);
   const named=value=>value&&value!=='Untitled recipe'&&value!=='Untitled scan'?value:'';
   const item={
    captureId:row.captureId,revisionId:row.id,title:named(row.title)||named(scan.title)||named(scan.fields&&scan.fields.title)||'Untitled scan',
    owner:row.owner!==false,approved:!!row.approved,flaggedCount:job&&Number.isInteger(job.flaggedCount)?job.flaggedCount:0,
    openCount:null,firstSourceId:scan.firstSourceId||(scan.pages&&scan.pages[0]&&scan.pages[0].sourceId)||null,
    kind:row.approved?'completed':kind,job
   };
   try{
    const record=row.owner!==false&&job&&job.state==='done'?
     await request(api,{captureId:row.captureId,version:row.version}):
     row.id?await request(api+'/'+encodeURIComponent(row.id)):
     await request(api,{captureId:row.captureId,version:row.version});
    item.revisionId=record.id;
    item.openCount=unresolvedFlaggedCount(record);
   }catch{}
   if(item.title==='Untitled scan'&&FamilyKitchen.captureAPI?.read){
    try{
     const full=await FamilyKitchen.captureAPI.read(row.captureId);
     item.title=named(full.fields&&full.fields.title)||named(full.job&&full.job.result&&full.job.result.recipe&&full.job.result.recipe.title)||item.title;
     item.firstSourceId=item.firstSourceId||(full.pages&&full.pages[0]&&full.pages[0].sourceId)||null;
     if(full.job&&Number.isInteger(full.job.flaggedCount))item.flaggedCount=full.job.flaggedCount;
    }catch{}
   }
   seen.add(row.captureId);
   if(item.kind==='processing')processing.push(item);
   else if(item.approved)completed.push(item);
   else waiting.push(item);
  }
  for(const scan of byId.values()){
   if(!scan||seen.has(scan.id))continue;
   const kind=jobKind(scan.job);
   const item={captureId:scan.id,revisionId:null,title:scan.title||'Untitled scan',owner:true,approved:false,
    flaggedCount:scan.job&&scan.job.flaggedCount||0,firstSourceId:scan.firstSourceId||null,kind,job:scan.job};
   if(kind==='processing')processing.push(item);
   else if(kind==='failed'||kind==='ready')waiting.push(item);
  }
  return {rows,waiting,completed,processing};
 }
 const SAVED_NEXT='Saved. Opening the next recipe.';
 const CAUGHT_UP='Saved — all caught up! No more recipes waiting for review.';
 function pendingAfter(board,currentId){
  return (board&&board.waiting||[]).find(item=>item&&item.captureId&&item.captureId!==currentId&&!item.approved&&item.kind!=='completed'&&item.kind!=='processing');
 }
 async function leaveFinished(currentId){
  const nextBoard=await loadBoard();
  const next=pendingAfter(nextBoard,currentId);
  try{
   sessionStorage.setItem('hcf-review-notice',next?SAVED_NEXT:CAUGHT_UP);
   sessionStorage.removeItem('hcf-review-next');
  }catch{}
  location.href=next?'review.html?capture='+encodeURIComponent(next.captureId):'review.html';
 }
 async function cardFor(item){
  const a=N('a');a.className='review-queue-card';
  a.href='review.html?capture='+encodeURIComponent(item.captureId);
  a.dataset.capture=item.captureId;
  a.append(await thumbFor(item.captureId,item.firstSourceId));
  const body=N('span');
  body.append(N('strong',item.title||'Untitled scan'),pillFor(item));
  if(!item.owner)body.append(N('small','Assigned to you'));
  const chev=N('span','›');chev.className='review-queue-chevron';chev.setAttribute('aria-hidden','true');
  a.append(body,chev);
  a.addEventListener('click',()=>{
   try{
    sessionStorage.setItem('hcf-review-focus',item.captureId);
    sessionStorage.setItem('hcf-review-from',item.approved||item.kind==='completed'?'completed':'queue');
   }catch{}
  });
  return a;
 }
 async function renderQueue(board,message){
  showChrome('queue');
  stopPoll();
  const waiting=board.waiting,processing=board.processing,completed=board.completed;
  queueCount=waiting.length;
  const title=$('review-queue-title'),sub=$('review-queue-sub'),listRoot=$('review-queue-list');
  const empty=$('review-queue-empty'),proc=$('review-processing');
  title.textContent='Ready to review';
  if(!waiting.length){
   sub.textContent='Nothing to review right now.';
   empty.hidden=false;
  }else{
   empty.hidden=true;
   sub.textContent=waiting.length===1?'1 scanned recipe is waiting for you.':waiting.length+' scanned recipes are waiting for you.';
  }
  if(processing.length){
   proc.hidden=false;
   proc.textContent=processing.length===1?"1 scan still reading. It will appear here when it's ready.":processing.length+" scans still reading. They will appear here when they're ready.";
  }else{proc.hidden=true;proc.textContent='';}
  listRoot.replaceChildren();
  for(const item of waiting)listRoot.append(await cardFor(item));
  $('review-completed-link').textContent='Completed scans ('+completed.length+') ›';
  let archiveCount=0;try{archiveCount=all().length;}catch{}
  $('review-archive-link').replaceChildren(document.createTextNode('Family archive checklist ('+archiveCount+')'));
  const small=N('small','Offline file tools: save or open a shared file');
  $('review-archive-link').append(small);
  if(message)announce(message);
  const focusedNow=document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.capture||'':'';
  const focusId=lastOpened||focusedNow||(()=>{try{return sessionStorage.getItem('hcf-review-focus')||'';}catch{return '';}})();
  lastOpened='';
  const card=focusId&&listRoot.querySelector('[data-capture="'+CSS.escape(focusId)+'"]');
  if(card){
   card.focus({preventScroll:true});
   try{sessionStorage.removeItem('hcf-review-focus');}catch{}
  }else if(message)notice.focus({preventScroll:true});
  startPoll();
 }
 async function renderCompleted(board){
  showChrome('completed');
  stopPoll();
  const root=$('review-completed-list');
  root.replaceChildren();
  for(const item of board.completed){
   const card=await cardFor(item);
   card.querySelector('.review-status-pill').className='review-status-pill ready';
   card.querySelector('.review-status-pill').textContent='Saved';
   root.append(card);
  }
  if(!board.completed.length)root.append(N('p','No completed scans yet.'));
  $('review-completed-title').focus({preventScroll:true});
 }
 function startPoll(){
  stopPoll();
  pollTimer=setInterval(()=>{if(!document.hidden&&!captureWanted()&&params().get('view')!=='archive'&&params().get('view')!=='completed')list(true);},4000);
 }
 function stopPoll(){if(pollTimer){clearInterval(pollTimer);pollTimer=0;}}
 addEventListener('focus',()=>{if(!captureWanted()&&params().get('view')!=='completed'&&params().get('view')!=='archive')list(true);});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!captureWanted()&&params().get('view')!=='completed'&&params().get('view')!=='archive')list(true);});
 function list(quiet=false){
  return run(async()=>{
   const view=params().get('view');
   const capture=captureWanted();
   const idWanted=params().get('id')||'';
   if(view==='archive'){
    showChrome('archive');
    stopPoll();
    return;
   }
   const board=await loadBoard();
   if(view==='completed'){
    await renderCompleted(board);
    return;
   }
   const listed=id=>id&&board.rows.find(row=>row.captureId===id||row.id===id);
   const captureTarget=listed(capture);
   const idTarget=listed(idWanted);
   if(capture&&family.captures){
    await showConfirm(capture,captureTarget,board);
    return;
   }
   if(idTarget&&family.captures){
    await showConfirm(idTarget.captureId,idTarget,board);
    return;
   }
   if(idWanted&&all().some(r=>r.id===idWanted)){
    showChrome('archive');
    return;
   }
   await renderQueue(board,quiet?'':undefined);
  });
 }
 const CLOUD_REASONS={
  manual:'Asked from this review',
  missing_fields:'Missing ingredients or directions',
  parse_failed:'Local read could not be structured',
  uncertainty:'Many unreadable marks',
  quantity_disagreement:'Quantity or unit disagreement',
  nonsensical:'Local read looked nonsensical'
 };
 function readerMeta(record,job){
  const jobDone=job&&(job.state==='done'||job.stage==='ready');
  const jobEngine=(job&& (job.readerEngine|| (job.result&&job.result.readerEngine)))||null;
  const engine=(jobDone&&jobEngine)|| (record&&record.readerEngine)||jobEngine||'local';
  const cloud=engine==='cloud_fallback';
  const pick=(key)=> (jobDone&&job&& (job[key]|| (job.result&&job.result[key]))) || (record&&record[key]) || (job&&job[key]) || (job&&job.result&&job.result[key]) || null;
  return {cloud,tier:pick('readerTier'),reason:pick('readerReason'),model:pick('readerModel')};
 }
 function readerPill(record,job){
  const meta=readerMeta(record,job);
  let label=meta.cloud?'Cloud fallback':'Read locally';
  if(meta.cloud&&(meta.tier==='fast'||meta.tier==='flagship'))label+=' · '+meta.tier;
  const pill=N('span',label);
  pill.className='reader-engine-pill';
  pill.dataset.readerEngine=meta.cloud?'cloud_fallback':'local';
  const details=[];
  if(meta.cloud&&meta.reason)details.push(CLOUD_REASONS[meta.reason]||meta.reason.replace(/_/g,' '));
  if(meta.cloud&&typeof meta.model==='string'&&meta.model)details.push(meta.model);
  if(details.length)pill.title=details.join(' · ');
  return pill;
 }
 function readerReasonLine(record,job){
  const meta=readerMeta(record,job);
  if(!meta.cloud||!meta.reason)return null;
  const line=N('p','Cloud fallback reason: '+(CLOUD_REASONS[meta.reason]||meta.reason.replace(/_/g,' ')));
  line.className='reader-engine-reason';
  return line;
 }
 function cloudErrorMessage(error){
  if(error&&error.status===429)return 'The daily or monthly cloud limit is reached. Local reading is unchanged.';
  if(error&&(error.status===500||error.status===503||error.status===404||error.status===403))
   return 'Cloud re-read is unavailable. Local reading is unchanged.';
  if(error&&error.status)return 'Cloud re-read is unavailable. Local reading is unchanged.';
  return 'Could not finish. Check your connection and try again.';
 }
 function cloudRereadBox(captureId,version,owner){
  if(!owner||!captureId)return null;
  if(!family.cloudVision){
   const off=N('div');off.className='cloud-reread cloud-reread-off';
   off.append(N('p','Cloud AI re-read is off. Local reading stays on this computer.'));
   return off;
  }
  if(!FamilyKitchen.captureAPI?.cloudReread)return null;
  const box=N('div');box.className='cloud-reread';
  const status=N('p');status.className='cloud-reread-status';status.setAttribute('role','status');status.tabIndex=-1;
  const noticeText=N('p','This sends the private recipe photo to the configured external vision provider outside this home network. Local reading stays on this computer unless you continue.');
  noticeText.tabIndex=-1;
  const noticeBox=N('div');noticeBox.className='cloud-reread-notice';noticeBox.hidden=true;noticeBox.tabIndex=-1;
  const open=button('Re-read with Cloud AI',()=>{
   noticeBox.hidden=false;
   noticeBox.focus({preventScroll:true});
   noticeBox.scrollIntoView({block:'start'});
  });
  noticeBox.append(noticeText);
  const confirmSend=button('Send photo to Cloud AI',()=>sendCloud(),true);
  const cancel=button('Keep local reading',()=>{noticeBox.hidden=true;open.focus();});
  function setBusy(busy){
   confirmSend.disabled=busy;cancel.disabled=busy;open.disabled=busy;
   confirmSend.setAttribute('aria-busy',busy?'true':'false');
   box.setAttribute('aria-busy',busy?'true':'false');
   confirmSend.textContent=busy?'Sending…':'Send photo to Cloud AI';
  }
  function showStatus(message){
   status.textContent=message;
   status.focus({preventScroll:true});
   status.scrollIntoView({block:'nearest'});
  }
  async function sendCloud(){
   if(loading||confirmSend.disabled)return;
   setBusy(true);
   status.textContent='Sending…';
   try{
    await FamilyKitchen.captureAPI.cloudReread(captureId,version);
    noticeBox.hidden=true;
    setBusy(false);
    open.disabled=true;
    showStatus('Cloud re-read queued. The private photo leaves this home network only for that request.');
   }catch(error){
    setBusy(false);
    showStatus(cloudErrorMessage(error));
   }
  }
  noticeBox.append(group(confirmSend,cancel));
  box.append(open,noticeBox,status);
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
 function change(record,action,body,message){
  return run(async()=>{
   await request(api+'/'+encodeURIComponent(record.id)+'/'+action,{version:record.version,...body});
   announce(message);
   await showConfirm(record.captureId,{id:record.id,captureId:record.captureId});
  });
 }
 function backLink(count,completed=false){
  const fromCompleted=completed||(()=>{try{return sessionStorage.getItem('hcf-review-from')==='completed';}catch{return false;}})();
  const a=N('a',fromCompleted?'← Back to completed scans':'← Back to queue ('+count+')');
  a.className='review-back';a.href=fromCompleted?'review.html?view=completed':'review.html';
  a.addEventListener('click',()=>{lastOpened=captureWanted();try{sessionStorage.setItem('hcf-review-focus',lastOpened);}catch{}});
  return a;
 }
 function canDelete(capture,record){
  const activelyPublished=!!((record&&record.activelyPublished)||(capture&&capture.activelyPublished));
  if(activelyPublished)return false;
  if(family.admin)return true;
  if(record&&record.owner)return true;
  return !!(capture&&capture.owner===family.id);
 }
 function deleteButton(captureId){
  const b=button('Delete draft',()=>{
   const dialog=$('delete-draft-dialog');
   openDialog(dialog,$('delete-draft-title'),b);
   $('delete-draft-cancel').onclick=()=>dialog.close();
   $('delete-draft-confirm').onclick=async()=>{
    dialog.close();
    try{
     if(FamilyKitchen.captureAPI?.remove)await FamilyKitchen.captureAPI.remove(captureId);
     else await request('/api/captures/'+encodeURIComponent(captureId),undefined,false,'DELETE');
     sessionStorage.setItem('hcf-review-notice','Draft deleted.');
     location.href='review.html';
    }catch(err){
     announce(err.status===409?'Unpublish this recipe from the cookbook before deleting the draft.':'Could not delete this draft. Try again.');
    }
   };
  });
  b.className='review-delete';
  return b;
 }
 async function showConfirm(captureId,listed,board){
  stopPoll();
  showChrome('focus');
  try{sessionStorage.setItem('hcf-review-focus',captureId);}catch{}
  const confirmRoot=$('review-confirm');
  work.replaceChildren();
  confirmRoot.hidden=false;
  confirmRoot.replaceChildren(N('p','Opening this recipe…'));
  let capture;
  try{capture=await FamilyKitchen.captureAPI.read(captureId);}
  catch{
   denied();
   return;
  }
  const job=capture.job;
  const waitingCount=(board&&board.waiting?board.waiting.length:queueCount)||0;
  const head=N('div');head.className='review-focus-head';
  head.append(backLink(waitingCount));
  if(job&&(job.state==='queued'||job.state==='leased')){
   const cloud=job.readerMode==='cloud_fallback';
   const title=N('h1',cloud?'Cloud re-read in progress':(capture.fields&&capture.fields.title||'Still reading'));
   title.tabIndex=-1;title.className='review-focus-title';
   const wait=N('p',cloud?'Cloud re-read queued. The private photo leaves this home network only for that request.':'This recipe is still being read.');
   wait.className=cloud?'cloud-reread-status':'';
   if(cloud)wait.setAttribute('role','status');
   head.append(title,wait);
   confirmRoot.replaceChildren(head);
   title.focus({preventScroll:true});
   startPoll();
   return;
  }
  if(job&&(job.state==='manual'||job.state==='failed'||job.stage==='failed')){
   const title=N('h1',capture.fields&&capture.fields.title||'Could not read this recipe');
   title.tabIndex=-1;title.className='review-focus-title';
   const retry=button('Try again',()=>run(async()=>{
    await FamilyKitchen.captureAPI.submit(capture.id,capture.version,true);
    announce('Trying to read this recipe again.');
    location.href='review.html';
   }),true);
   const type=N('a','Type it instead');type.className='btn';type.href='scan.html?type=1&capture='+encodeURIComponent(capture.id);
   head.append(title,N('p',"Couldn't read this one."),group(retry,type));
   if(canDelete(capture,null))head.append(deleteButton(capture.id));
   confirmRoot.replaceChildren(head);
   title.focus({preventScroll:true});
   return;
  }
  let record=listed&&listed.owner===false&&listed.id?await request(api+'/'+encodeURIComponent(listed.id)):
   await request(api,{captureId:capture.id,version:capture.version});
  async function publishApproved(current){
   if(!confirm('Share this approved revision of “'+(current.fields&&current.fields.title||'this recipe')+'” with every household in the family cookbook?'))
    return false;
   await request('/api/revisions/'+encodeURIComponent(current.id)+'/publish',{version:current.version});
   record=await request(api+'/'+encodeURIComponent(current.id));
   return true;
  }
  const recipe=record.recipe||job&&job.result&&job.result.recipe||{};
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
  let persistChain=Promise.resolve();
  let liveCounter=null,ingList=null,ingArea=null,dirs=null,stepList=null,addIngBtn=null,addStepBtn=null;
  const addedIngredients=[],addedSteps=[],scannedSteps=[];
  const scannedIngredientRows=[];
  function persist(task){
   const run=persistChain.then(task,task);
   persistChain=run.catch(()=>{});
   return run;
  }
  function adopt(next){
   if(next&&next.id)record=next;
  }
  function ingredientLines(){
   return (fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  }
  function collectIngredientLines(){
   if(ingArea){
    const typed=ingArea.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    return typed.concat(addedIngredients.map(item=>item.input.value.trim()).filter(Boolean));
   }
   const shown=[...((ingList&&ingList.querySelectorAll('.confirm-line-text'))||[])].map(node=>node.textContent.trim()).filter(Boolean);
   return shown.concat(addedIngredients.map(item=>item.input.value.trim()).filter(Boolean));
  }
  function collectDirections(){
   const base=dirs
    ?String(dirs.value||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
    :scannedSteps.map(item=>String(item.input?item.input.value:item.text||'').trim()).filter(Boolean);
   return base.concat(addedSteps.map(item=>item.input.value.trim()).filter(Boolean)).join('\n');
  }
  function syncAddedLines(){
   fields.ingredients=collectIngredientLines().join('\n');
   fields.instructions=collectDirections();
  }
  function matchFlag(index,value){
   const items=ingredients;
   if(items[index]&&(!value||items[index].raw===value||(items[index].item&&String(value).includes(items[index].item))))return items[index];
   const needle=String(value||'').toLowerCase();
   return items.find(ing=>ing.raw&&needle&&(needle===String(ing.raw).toLowerCase()||(ing.item&&needle.includes(String(ing.item).toLowerCase()))))||null;
  }
  function lineFlag(index,value){
   const flag=matchFlag(index,value);
   if(flag&&flag.uncertain)return flag;
   const q=(record.questions||[]).find(item=>item.field==='ingredient.'+index&&(!value||item.value===value));
   return q&&q.uncertain?q:null;
  }
  function openFlaggedLines(){
   return ingredientLines().map((line,i)=>({line,i,flag:lineFlag(i,line)})).filter(item=>item.flag&&!confirmed.has(item.i));
  }
  function counterText(){
   const openCount=openFlaggedLines().length;
   if(!liveCounter)return openCount;
   liveCounter.textContent=openCount===0?'Nothing to double-check. Review and save.':openCount===1?'1 ingredient to double-check':openCount+' ingredients to double-check';
   liveCounter.classList.toggle('is-clear',openCount===0);
   return openCount;
  }
  function remapIndexSet(set,removed){
   const next=new Set();
   for(const i of set){
    if(i<removed)next.add(i);
    else if(i>removed)next.add(i-1);
   }
   set.clear();
   next.forEach(i=>set.add(i));
  }
  function refreshRemoveLabels(){
   const ingRows=[...((ingList&&ingList.querySelectorAll('.confirm-line'))||[])];
   ingRows.forEach((row,i)=>{
    const btn=row.querySelector('.confirm-remove');
    if(btn)btn.setAttribute('aria-label','Remove ingredient '+(i+1));
   });
   const stepRows=[...((stepList&&stepList.querySelectorAll('.confirm-step, .confirm-new-step'))||[])];
   stepRows.forEach((row,i)=>{
    const btn=row.querySelector('.confirm-remove');
    if(btn)btn.setAttribute('aria-label','Remove step '+(i+1));
   });
  }
  function focusControl(node){
   if(node&&typeof node.focus==='function'){node.focus({preventScroll:true});return true;}
   return false;
  }
  function focusAfterRemove(kind,fromRow){
   const next=fromRow&&fromRow.nextElementSibling;
   const candidate=next&&(next.matches?.('button,input,textarea')?next:next.querySelector?.('.confirm-remove, input, button, textarea'));
   if(focusControl(candidate))return;
   const add=kind==='step'?addStepBtn:addIngBtn;
   if(focusControl(add))return;
   const save=confirmRoot.querySelector('.confirm-form button.primary[type="submit"]');
   if(focusControl(save))return;
   focusControl(confirmRoot.querySelector('#review-focus-title'));
  }
  function makeRemoveButton(kind,number,onRemove){
   const b=N('button','Remove');
   b.type='button';
   b.className='confirm-remove';
   b.setAttribute('aria-label','Remove '+kind+' '+number);
   b.onclick=onRemove;
   return b;
  }
  function dropBlankAdded(){
   for(const list of [addedIngredients,addedSteps]){
    for(let i=list.length-1;i>=0;i--){
     if(String(list[i].input.value||'').trim())continue;
     list[i].row.remove();
     list.splice(i,1);
    }
   }
  }
  function showIngredientGuard(){
   const message='Add at least one ingredient before saving.';
   announce(message);
   let err=confirmRoot.querySelector('#confirm-ingredient-guard');
   if(!err){
    err=N('p',message);
    err.id='confirm-ingredient-guard';
    err.className='confirm-field-error';
    err.setAttribute('role','alert');
    const host=ingList||confirmRoot.querySelector('.confirm-ingredients');
    (host||confirmRoot).append(err);
   }else err.textContent=message;
   err.tabIndex=-1;
   if(!focusControl(addIngBtn))focusControl(err);
  }
  function syncConfirmedFromRecord(){
   confirmed.clear();
   unresolved.clear();
   for(const q of record.questions||[]){
    const match=/^ingredient\.(\d+)$/.exec(q.field||'');
    if(match&&(q.outcome==='yes'||q.outcome==='correct'))confirmed.add(+match[1]);
   }
  }
  function reindexScannedIngredients(){
   scannedIngredientRows.forEach((item,i)=>{
    item.index=i;
    item.row.dataset.index=String(i);
    if(item.row.classList.contains('confirm-flagged'))item.row.id='confirm-flagged-'+i;
   });
   refreshRemoveLabels();
  }
  function showListError(host,message){
   if(!host)return;
   host.querySelectorAll('.confirm-list-error').forEach(node=>node.remove());
   const err=N('p',message);err.className='confirm-row-error confirm-list-error';err.setAttribute('role','alert');
   host.append(err);
   err.tabIndex=-1;
   err.focus({preventScroll:true});
  }
  function rowFor(i){
   return confirmRoot.querySelector('#confirm-flagged-'+i)||confirmRoot.querySelectorAll('.confirm-ingredients > .confirm-line')[i];
  }
  function setRowBusy(row,busy,message){
   if(!row)return;
   row.classList.toggle('is-saving',!!busy);
   row.setAttribute('aria-busy',busy?'true':'false');
   let status=row.querySelector('.confirm-row-status');
   if(busy){
    if(!status){status=N('p');status.className='confirm-row-status';status.setAttribute('role','status');row.append(status);}
    status.textContent=message||'Saving…';
   }else if(status)status.remove();
  }
  function showRowError(row,message){
   if(!row)return;
   row.querySelectorAll('.confirm-row-error').forEach(node=>node.remove());
   const err=N('p',message);err.className='confirm-row-error';err.setAttribute('role','alert');
   row.append(err);
   err.tabIndex=-1;
   err.focus({preventScroll:true});
  }
  function settleFlaggedRow(row){
   if(!row)return;
   row.classList.remove('confirm-flagged','is-needed');
   row.removeAttribute('id');
   row.querySelectorAll('.confirm-check-badge,.confirm-reason,.fraction-review,.confirm-save-hint,.confirm-row-error').forEach(node=>{node.hidden=true;});
  }
  function restoreFlaggedRow(row,i){
   if(!row)return;
   row.classList.add('confirm-flagged');
   row.id='confirm-flagged-'+i;
   row.querySelectorAll('.confirm-check-badge,.confirm-reason,.fraction-review,.confirm-save-hint').forEach(node=>{node.hidden=false;});
  }
  function focusAfterCheck(row){
   const next=confirmRoot.querySelector('.confirm-flagged .looks-right, .confirm-flagged .edit-line, .confirm-flagged button');
   const save=confirmRoot.querySelector('.confirm-form button.primary[type="submit"]');
   (next||save||row)?.focus({preventScroll:true});
  }
  function questionFor(field){
   return (record.questions||[]).find(q=>q.field===field);
  }
  async function postDecision(body){
   const next=await request(api+'/'+encodeURIComponent(record.id)+'/decisions',{version:record.version,...body});
   adopt(next);
   return next;
  }
  async function persistLooksRight(i){
   const field='ingredient.'+i;
   const latest=questionFor(field);
   if(!latest||latest.outcome==='yes')return;
   const lines=ingredientLines();
   const body={field,outcome:'yes',line:shopLine(lines[i],matchFlag(i,lines[i])||ingredients[i])};
   const pageId=latest.pageId||((record.pages||[]).length>1?record.pages[0]?.id:null);
   if(pageId)body.pageId=pageId;
   await postDecision(body);
  }
  async function persistEdit(i,value){
   const field='ingredient.'+i;
   const latest=questionFor(field);
   const prev=String(latest?.value??ingredientLines()[i]??'').trim();
   if(latest&&value&&value!==prev)await postDecision({field,outcome:'correct',value});
   await persistLooksRight(i);
  }
  async function persistIngredientList(nextLines){
   const value=nextLines.join('\n');
   const prev=String(record.fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).join('\n');
   if(value===prev)return record;
   return postDecision({field:'ingredients',outcome:'correct',value});
  }
  async function persistInstructionList(nextText){
   const value=String(nextText||'').trim();
   const prev=String(record.fields.instructions||'').trim();
   if(value===prev)return record;
   return postDecision({field:'instructions',outcome:'correct',value});
  }
  function restoreIngredientRow(item,index){
   if(!item||!ingList)return;
   const addWrap=ingList.querySelector('.confirm-add');
   const next=scannedIngredientRows[index+1]&&scannedIngredientRows[index+1].row;
   if(next)ingList.insertBefore(item.row,next);
   else if(addWrap)ingList.insertBefore(item.row,addWrap);
   else ingList.append(item.row);
  }
  function removeAddedIngredient(item){
   const index=addedIngredients.indexOf(item);
   if(index<0)return;
   const row=item.row;
   addedIngredients.splice(index,1);
   row.remove();
   refreshRemoveLabels();
   focusAfterRemove('ingredient',null);
   const next=addedIngredients[index]&&addedIngredients[index].row.querySelector('.confirm-remove, input');
   if(!focusControl(next))focusAfterRemove('ingredient',null);
  }
  function removeAddedStep(item){
   const index=addedSteps.indexOf(item);
   if(index<0)return;
   addedSteps.splice(index,1);
   item.row.remove();
   refreshRemoveLabels();
   const next=addedSteps[index]&&addedSteps[index].row.querySelector('.confirm-remove, input');
   if(!focusControl(next))focusAfterRemove('step',null);
  }
  function removeScannedIngredient(row){
   if(!row||row.dataset.saving==='1')return;
   const index=+row.dataset.index;
   const previousLines=ingredientLines();
   if(!Number.isInteger(index)||index<0||index>=previousLines.length)return;
   const previousConfirmed=new Set(confirmed);
   const previousUnresolved=new Set(unresolved);
   const item=scannedIngredientRows[index];
   const nextLines=previousLines.filter((_,i)=>i!==index);
   fields.ingredients=nextLines.join('\n');
   remapIndexSet(confirmed,index);
   remapIndexSet(unresolved,index);
   scannedIngredientRows.splice(index,1);
   row.remove();
   reindexScannedIngredients();
   counterText();
   if(!nextLines.length&&ingList&&!ingArea){
    const emptyLabel=N('label','Ingredients, one per line');
    ingArea=N('textarea');ingArea.rows=6;ingArea.value='';ingArea.id='confirm-ingredients';
    emptyLabel.append(ingArea);
    const addWrap=ingList.querySelector('.confirm-add');
    if(addWrap)ingList.insertBefore(emptyLabel,addWrap);
    else ingList.append(emptyLabel);
   }
   focusAfterRemove('ingredient',null);
   const nextBtn=scannedIngredientRows[index]&&scannedIngredientRows[index].row.querySelector('.confirm-remove');
   if(nextBtn)focusControl(nextBtn);
   else if(scannedIngredientRows.length)focusControl(scannedIngredientRows[scannedIngredientRows.length-1].row.querySelector('.confirm-remove'));
   persist(async()=>{
    try{
     await persistIngredientList(nextLines);
     fields.ingredients=String(record.fields.ingredients||'');
     syncConfirmedFromRecord();
     counterText();
    }catch(err){
     fields.ingredients=previousLines.join('\n');
     confirmed.clear();previousConfirmed.forEach(i=>confirmed.add(i));
     unresolved.clear();previousUnresolved.forEach(i=>unresolved.add(i));
     if(ingArea&&previousLines.length){
      ingArea.closest('label')?.remove();
      ingArea=null;
     }
     if(item){
      scannedIngredientRows.splice(index,0,item);
      restoreIngredientRow(item,index);
      reindexScannedIngredients();
     }
     counterText();
     showRowError(item&&item.row,err.status===409?'This recipe changed. Reload and try again.':'Could not remove this ingredient. Try again.');
    }
   });
  }
  function removeScannedStep(row){
   if(!row||row.dataset.saving==='1')return;
   const index=+row.dataset.index;
   const previous=scannedSteps.map(item=>String(item.input?item.input.value:item.text||'').trim()).filter(Boolean);
   if(!Number.isInteger(index)||index<0||index>=scannedSteps.length)return;
   const item=scannedSteps[index];
   scannedSteps.splice(index,1);
   row.remove();
   scannedSteps.forEach((entry,i)=>{
    entry.index=i;
    entry.row.dataset.index=String(i);
    const label=entry.row.querySelector('label');
    if(label&&label.childNodes[0])label.childNodes[0].textContent='Step '+(i+1);
   });
   fields.instructions=collectDirections();
   refreshRemoveLabels();
   const nextBtn=scannedSteps[index]&&scannedSteps[index].row.querySelector('.confirm-remove');
   if(!focusControl(nextBtn)){
    if(scannedSteps.length)focusControl(scannedSteps[scannedSteps.length-1].row.querySelector('.confirm-remove'));
    else focusAfterRemove('step',null);
   }
   persist(async()=>{
    try{
     await persistInstructionList(fields.instructions);
     fields.instructions=String(record.fields.instructions||'');
    }catch(err){
     fields.instructions=previous.join('\n');
     scannedSteps.splice(index,0,item);
     const anchor=scannedSteps[index+1]&&scannedSteps[index+1].row;
     if(stepList){
      if(anchor)stepList.insertBefore(item.row,anchor);
      else stepList.append(item.row);
     }
     scannedSteps.forEach((entry,i)=>{
      entry.index=i;
      entry.row.dataset.index=String(i);
      const label=entry.row.querySelector('label');
      if(label&&label.childNodes[0])label.childNodes[0].textContent='Step '+(i+1);
     });
     refreshRemoveLabels();
     showRowError(item.row,err.status===409?'This recipe changed. Reload and try again.':'Could not remove this step. Try again.');
    }
   });
  }
  function openEditor(i,row){
   const panel=row&&row.querySelector('.fraction-review');
   const amount=row&&row.querySelector('.fraction-amount input');
   if(panel)panel.hidden=false;
   const amountBox=row&&row.querySelector('.fraction-amount');
   if(amountBox)amountBox.hidden=false;
   const save=row&&row.querySelector('.save-edit');
   if(save)save.hidden=false;
   if(amount){
    amount.hidden=false;
    amount.focus({preventScroll:true});
    amount.select?.();
   }
  }
  function applyEditedLine(i,typed,ing,line){
   const next=ingredientLines();
   next[i]=ing.quantity&&ing.unit&&typed!==line?typed+(ing.item?' '+ing.item:''):typed;
   if(ing.item&&typed.toLowerCase().includes(String(ing.item).toLowerCase()))next[i]=typed;
   fields.ingredients=next.filter(Boolean).join('\n');
   const text=rowFor(i)&&rowFor(i).querySelector('.confirm-line-text');
   if(text)text.textContent=next[i];
   return next[i];
  }
  async function draw(){
   revokePhotos();
   confirmRoot.replaceChildren();
   addedIngredients.length=0;addedSteps.length=0;scannedSteps.length=0;scannedIngredientRows.length=0;
   addIngBtn=null;addStepBtn=null;
   const layout=N('div');layout.className='confirm-layout';
   const photos=N('div');photos.className='confirm-photos';
   const title=N('h1',fields.title||'Untitled scan');
   title.tabIndex=-1;title.className='review-focus-title';title.id='review-focus-title';
   const head=N('div');head.className='review-focus-head';
   const readOnly=!!record.activelyPublished;
   head.append(backLink(waitingCount,readOnly),title);
   const strip=N('button');strip.type='button';strip.className='review-original-strip';
   strip.append(await thumbFor(capture.id,(record.pages&&record.pages[0]&&record.pages[0].sourceId)||(capture.pages&&capture.pages[0]&&capture.pages[0].sourceId)));
   strip.append(N('span','Original scan · Tap to zoom and compare'));
   const photoStrip=N('div');photoStrip.className='confirm-photo-strip';
   const dots=N('div');dots.className='confirm-photo-dots';
   photos.append(strip,photoStrip,dots);
   photoStrip.hidden=true;dots.hidden=true;
   strip.onclick=()=>{photoStrip.hidden=!photoStrip.hidden;dots.hidden=photoStrip.hidden;};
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
    photoStrip.append(figure);
    const dot=N('button',String(i+1));dot.type='button';dot.className='confirm-photo-dot';
    dot.setAttribute('aria-label','Show page '+(i+1));
    dots.append(dot);
   }
   const form=N('form');form.className='confirm-form';
   const questions=record.questions||[];
   const openChecks=questions.length?questions.filter(q=>{
    if(q.outcome==='yes')return false;
    const match=/^ingredient\.(\d+)$/.exec(q.field||'');
    if(match&&confirmed.has(+match[1]))return false;
    if(/^reading\.\d+$/.test(q.field||'')&&readingChoice.has(q.field))return false;
    return true;
   }):openFlaggedLines();
   const openCount=openFlaggedLines().length;
   const counter=N('p',openCount===0?'Nothing to double-check. Review and save.':openCount===1?'1 ingredient to double-check':openCount+' ingredients to double-check');
   counter.className='confirm-counter'+(openCount===0?' is-clear':'');
   counter.setAttribute('role','status');
   liveCounter=counter;
   form.append(readerPill(record,job));
   const reasonLine=readerReasonLine(record,job);
   if(reasonLine)form.append(reasonLine);
   form.append(counter);
   if(readOnly){
    const badge=N('p','In the cookbook');
    badge.className='review-status-pill ready';
    badge.setAttribute('role','status');
    const cook=N('a','Open in cookbook');
    cook.className='review-cookbook-link';
    cook.href='print.html?id='+encodeURIComponent('family-'+record.id);
    form.append(badge,cook);
   }
   const cloud=cloudRereadBox(capture.id,capture.version,record.owner&&!record.approved&&!readOnly);
   if(cloud)form.append(cloud);
   if(record.owner&&!readOnly)form.append(assignment(record));
   const titleLabel=N('label','Recipe title'),titleInput=N('input');titleInput.value=fields.title;titleInput.id='confirm-title';titleLabel.append(titleInput);
   if(fieldErrors.title){const err=N('p',fieldErrors.title);err.className='confirm-field-error';err.id='confirm-title-error';titleInput.setAttribute('aria-invalid','true');titleInput.setAttribute('aria-describedby',err.id);titleLabel.append(err);}
   const yieldLabel=N('label','Yield'),yieldInput=N('input');yieldInput.value=fields.yield;yieldLabel.append(yieldInput);
   if(!String(fields.yield||'').trim())yieldLabel.append(N('p','Leave blank if the yield is not on the card.'));
   form.append(titleLabel,yieldLabel);
   ingList=N('div');ingList.className='confirm-ingredients';
   const lines=(fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
   ingArea=null;
   for(const [i,line] of lines.entries()){
    const ing=lineFlag(i,line)||ingredients[i]||{};
    const row=N('div');row.className='confirm-line';
    row.dataset.index=String(i);
    const text=N('p',line);text.className='confirm-line-text';
    row.append(text);
    if(!readOnly){
     const remove=makeRemoveButton('ingredient',i+1,()=>removeScannedIngredient(row));
     row.append(remove);
    }
    scannedIngredientRows.push({row,index:i,line});
    if(!readOnly&&ing.uncertain&&!confirmed.has(i)){
     row.classList.add('confirm-flagged');
     row.id='confirm-flagged-'+i;
     row.tabIndex=-1;
     const badge=N('span',unresolved.has(i)?'Left unresolved':'Check this');
     badge.className='confirm-check-badge';
     const icon=N('span','!');icon.className='confirm-check-icon';icon.setAttribute('aria-hidden','true');
     badge.prepend(icon);
     row.append(badge);
     for(const reason of ing.review_reasons||[]){const note=N('p',reason);note.className='confirm-reason';row.append(note);}
     const panelBox=N('div');panelBox.className='fraction-review';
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
     amountBox.hidden=!(amountIssue.get(i)||blankAmount.get(i));
     pair.append(amountBox);
     panelBox.append(pair);
     const actions=N('div');actions.className='fraction-actions';
     const showAmountError=message=>{
      amountBox.hidden=false;
      amountBox.querySelectorAll('.confirm-field-error').forEach(node=>node.remove());
      const err=N('p',message);err.className='confirm-field-error';
      amountBox.append(err);
      amount.setAttribute('aria-invalid','true');
      amount.focus();
     };
     const ok=N('button');ok.type='button';ok.className='looks-right';
     const mark=N('span','✓');mark.className='looks-right-mark';mark.setAttribute('aria-hidden','true');
     ok.append(mark,document.createTextNode('Looks right'));
     ok.onclick=()=>{
      const i=+row.dataset.index;
      if(row.dataset.saving==='1')return;
      blankAmount.delete(i);amountIssue.delete(i);
      const wasConfirmed=confirmed.has(i),wasUnresolved=unresolved.has(i);
      confirmed.add(i);unresolved.delete(i);
      settleFlaggedRow(row);
      counterText();
      row.tabIndex=-1;
      row.focus({preventScroll:true});
      row.dataset.saving='1';
      setRowBusy(row,true,'Saving…');
      persist(async()=>{
       try{
        await persistLooksRight(i);
        setRowBusy(row,false);
        delete row.dataset.saving;
        focusAfterCheck(row);
       }catch(err){
        if(wasConfirmed)confirmed.add(i);else confirmed.delete(i);
        if(wasUnresolved)unresolved.add(i);else unresolved.delete(i);
        restoreFlaggedRow(row,i);
        counterText();
        setRowBusy(row,false);
        delete row.dataset.saving;
        showRowError(row,err.status===409?'This recipe changed. Reload and try again.':'Could not save. Try Looks right again.');
       }
      });
     };
     const edit=N('button','Edit');edit.type='button';edit.className='edit-line';
     edit.onclick=()=>{openEditor(+row.dataset.index,row);};
     const saveEdit=N('button','Save edit');saveEdit.type='button';saveEdit.className='save-edit primary';saveEdit.hidden=amountBox.hidden;
     saveEdit.onclick=()=>{
      const i=+row.dataset.index;
      if(row.dataset.saving==='1')return;
      const typed=amount.value.trim();
      if(!typed){
       showAmountError('Enter an amount before editing this line.');
       return;
      }
      const issue=globalThis.FractionReview?.amountIssue?FractionReview.amountIssue(typed):'';
      if(issue==='malformed'){
       showAmountError('Enter a valid amount, such as 1/3 cup.');
       return;
      }
      amountIssue.delete(i);blankAmount.delete(i);
      const previous=ingredientLines()[i]||line;
      const wasConfirmed=confirmed.has(i),wasUnresolved=unresolved.has(i);
      const nextValue=applyEditedLine(i,typed,ing,line);
      confirmed.add(i);unresolved.delete(i);
      settleFlaggedRow(row);
      counterText();
      row.tabIndex=-1;
      row.focus({preventScroll:true});
      row.dataset.saving='1';
      setRowBusy(row,true,'Saving…');
      persist(async()=>{
       try{
        await persistEdit(i,nextValue);
        setRowBusy(row,false);
        delete row.dataset.saving;
        focusAfterCheck(row);
       }catch(err){
        fields.ingredients=ingredientLines().map((value,index)=>index===i?previous:value).join('\n');
        const text=row.querySelector('.confirm-line-text');
        if(text)text.textContent=previous;
        if(wasConfirmed)confirmed.add(i);else confirmed.delete(i);
        if(wasUnresolved)unresolved.add(i);else unresolved.delete(i);
        restoreFlaggedRow(row,i);
        openEditor(i,row);
        counterText();
        setRowBusy(row,false);
        delete row.dataset.saving;
        showRowError(row,err.status===409?'This recipe changed. Reload and try again.':'Could not save this edit. Try again.');
       }
      });
     };
     const leave=N('button','Leave unresolved');leave.type='button';
     leave.onclick=()=>{
      const i=+row.dataset.index;
      confirmed.delete(i);unresolved.add(i);
      const badge=row.querySelector('.confirm-check-badge');
      if(badge)badge.lastChild.textContent='Left unresolved';
      counterText();
      leave.focus({preventScroll:true});
     };
     actions.append(ok,edit,saveEdit,leave);panelBox.append(actions);
     row.append(panelBox);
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
   if(!readOnly){
    const addWrap=N('div');addWrap.className='confirm-add';
    const addIng=N('button','+ Add ingredient');addIng.type='button';
    addIng.id='confirm-add-ingredient';
    addIngBtn=addIng;
    addIng.onclick=()=>{
     const row=N('div');row.className='confirm-line confirm-new-line';
     const label=N('label','New ingredient');
     const input=N('input');input.autocomplete='off';
     label.append(input);
     const err=N('p');err.className='confirm-field-error';err.hidden=true;
     const item={row,input,err};
     const remove=makeRemoveButton('ingredient',ingList.querySelectorAll('.confirm-line').length+1,()=>removeAddedIngredient(item));
     row.append(label,remove,err);
     input.oninput=()=>{err.hidden=true;};
     addedIngredients.push(item);
     ingList.insertBefore(row,addWrap);
     refreshRemoveLabels();
     input.focus({preventScroll:true});
    };
    addWrap.append(addIng);
    ingList.append(addWrap);
   }
   const readings=(record.questions||[]).filter(q=>/^reading\.\d+$/.test(q.field||'')&&q.outcome!=='yes'&&q.alternatives?.length);
   if(!readOnly&&readings.length){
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
   const stepLines=(fields.instructions||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
   dirs=null;
   stepList=N('div');stepList.className='confirm-steps';
   form.append(N('h3','Ingredients'),ingList);
   if(stepLines.length){
    const dirHeading=N('h3','Directions');
    form.append(dirHeading,stepList);
    for(const [i,line] of stepLines.entries()){
     const row=N('div');row.className='confirm-step';
     row.dataset.index=String(i);
     const label=N('label','Step '+(i+1));
     const input=N('input');input.value=line;input.autocomplete='off';
     if(readOnly)input.readOnly=true;
     label.append(input);
     row.append(label);
     const item={row,input,text:line,index:i};
     if(!readOnly)row.append(makeRemoveButton('step',i+1,()=>removeScannedStep(row)));
     scannedSteps.push(item);
     input.oninput=()=>{item.text=input.value;fields.instructions=collectDirections();};
     stepList.append(row);
    }
   }else{
    const dirLabel=N('label','Directions');dirs=N('textarea');dirs.rows=6;dirs.value=fields.instructions;dirLabel.append(dirs);
    dirLabel.append(N('p','Leave blank if the directions are not on the card.'));
    form.append(dirLabel,stepList);
   }
   if(!readOnly){
    const addStepWrap=N('div');addStepWrap.className='confirm-add';
    const addStep=N('button','+ Add step');addStep.type='button';
    addStep.id='confirm-add-step';
    addStepBtn=addStep;
    addStep.onclick=()=>{
     const row=N('div');row.className='confirm-new-step';
     const label=N('label','New step');
     const input=N('input');input.autocomplete='off';
     label.append(input);
     const err=N('p');err.className='confirm-field-error';err.hidden=true;
     const item={row,input,err};
     const remove=makeRemoveButton('step',(scannedSteps.length+addedSteps.length)+1,()=>removeAddedStep(item));
     row.append(label,remove,err);
     input.oninput=()=>{err.hidden=true;};
     addedSteps.push(item);
     stepList.append(row);
     refreshRemoveLabels();
     input.focus({preventScroll:true});
    };
    addStepWrap.append(addStep);
    form.append(addStepWrap);
   }
   if(readOnly){
    titleInput.readOnly=true;yieldInput.readOnly=true;
    if(dirs)dirs.readOnly=true;
    if(ingArea)ingArea.readOnly=true;
   }
   const more=N('details');more.className='confirm-more';
   more.append(N('summary','More details'));
   for(const [key,label] of [['type','Source type'],['source','Who gave it'],['family','Family'],['story','Story'],['notes','Notes']]){
    const value=record.fields[key]||'';
    more.append(N('strong',label),N('p',value||'None saved'));
   }
   more.append(N('strong','Raw text'),N('p',record.text||'No raw text saved.'));
   form.append(more);
   const save=N('button','Done');save.type='submit';save.className='primary';save.id='confirm-done';
   if(!readOnly)form.append(save);
   if(readOnly){
    const done=button('Done',()=>run(async()=>{await leaveFinished(capture.id);}),true);
    done.id='confirm-done';
    form.append(done);
   }
   if(!readOnly&&record.owner&&record.approved&&family.publications&&RecipeMedia.publicationControls){
    form.append(RecipeMedia.publicationControls(record));
   }
   if(!readOnly&&record.owner&&record.approved&&!record.activelyPublished&&family.publications){
    const publish=N('button','Publish to cookbook');publish.type='button';publish.className='primary';
    publish.id='confirm-publish';
    publish.onclick=async()=>{
     try{
      const shared=await publishApproved(record);
      if(shared)await leaveFinished(capture.id);
     }catch(err){
      announce(err.status===409?'This recipe changed. Reload and try again.':'Could not publish. Try again.');
     }
    };
    form.append(publish);
   }
   if(canDelete(capture,record))form.append(deleteButton(capture.id));
   form.onsubmit=async e=>{
    e.preventDefault();
    await persistChain;
    fields.title=titleInput.value.trim();
    fields.yield=yieldInput.value.trim();
    fields.instructions=dirs?dirs.value.trim():collectDirections();
    if(ingArea)fields.ingredients=ingArea.value;
    dropBlankAdded();
    refreshRemoveLabels();
    syncAddedLines();
    fieldErrors.title=fields.title?'':'Recipe title cannot be empty.';
    const pendingLines=(fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    fieldErrors.ingredients=pendingLines.length?'':'Add at least one ingredient before saving.';
    if(fieldErrors.title){
     announce(fieldErrors.title);
     await draw();
     confirmRoot.querySelector('#confirm-title')?.focus();
     return;
    }
    if(fieldErrors.ingredients){
     showIngredientGuard();
     return;
    }
    const remain=openFlaggedLines();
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
      const serverLines=String(current.fields.ingredients||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      if(question('ingredients'))await correct('ingredients',lines.join('\n'));
      else if(lines.join('\n')!==serverLines.join('\n')&&lines.length!==serverLines.length)
       await post({field:'ingredients',outcome:'correct',value:lines.join('\n')});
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
       const flaggedLine=!!lineFlag(i,lines[i]);
       if(flaggedLine&&!confirmed.has(i))continue;
       const latest=question(field);
       if(!latest||latest.outcome==='yes')continue;
       const body={field,outcome:'yes',line:shopLine(lines[i],matchFlag(i,lines[i])||ingredients[i])};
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
        return;
       }
      }
      await leaveFinished(capture.id);
     }catch(err){
      announce(err.status===409?'This recipe changed. Reload and try again.':'Could not save. Try again.');
     }
    };
    if(remain.length){
     const message='Tap Looks right or Edit on the highlighted ingredient, then save.';
     notice.textContent=message;
     const first=confirmRoot.querySelector('.confirm-flagged');
     if(first){
      confirmRoot.querySelectorAll('.confirm-flagged.is-needed').forEach(node=>node.classList.remove('is-needed'));
      confirmRoot.querySelectorAll('.confirm-save-hint').forEach(node=>node.remove());
      first.classList.add('is-needed');
      const hint=N('p',message);hint.className='confirm-save-hint';hint.setAttribute('role','status');
      first.prepend(hint);
      hint.scrollIntoView({block:'start',inline:'nearest'});
      const action=first.querySelector('.fraction-actions button')||first.querySelector('button,input');
      (action||first).focus({preventScroll:true});
     }
     return;
    }
    finish();
   };
   layout.append(head,photos,form);
   confirmRoot.append(layout);
   title.focus({preventScroll:true});
  }
  await draw();
 }
 const pendingNotice=(()=>{try{return sessionStorage.getItem('hcf-review-notice')||'';}catch{return '';}})();
 try{sessionStorage.removeItem('hcf-review-notice');}catch{}
 list().then(()=>{
  if(!pendingNotice)return;
  notice.textContent=pendingNotice;
  window.scrollTo(0,0);
  try{sessionStorage.removeItem('hcf-review-next');}catch{}
  const capture=captureWanted();
  if(capture){
   const title=$('review-focus-title')||$('review-confirm').querySelector('.review-focus-title');
   if(title){
    title.tabIndex=-1;
    title.focus({preventScroll:true});
    return;
   }
  }
  const heading=$('review-queue-title');
  if(heading&&queueView&&!queueView.hidden){
   heading.focus({preventScroll:true});
   return;
  }
  notice.focus({preventScroll:true});
 });
}
