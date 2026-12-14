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
$('search').oninput=drawQueue;$('filter').onchange=drawQueue;$('new').onclick=()=>{if(dirty&&!confirm('Leave without saving these changes?'))return;edit({id:'local-'+crypto.randomUUID(),title:'',status:'draft',ingredients:[],instructions:[],notes:[]},true);};
$('seen').onclick=()=>{try{seen=new Set(all().map(r=>r.id));localStorage.setItem(SEEN,JSON.stringify([...seen]));drawQueue();say('New recipes marked as seen.');}catch{say('Could not save on this device.');}};
$('export').onclick=()=>{if(dirty){say('Save your work first.');return;}const blob=new Blob([JSON.stringify({format:'hcf-family-review',version:1,events},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=N('a');a.href=url;a.download='family-recipe-review.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);say('File saved. Send it to the next person.');};
function valid(e){return e&&typeof e.id==='string'&&typeof e.recipeId==='string'&&typeof e.actor==='string'&&e.actor.trim()&&typeof e.at==='string'&&Number.isFinite(Date.parse(e.at))&&e.after&&FIELDS.every(k=>typeof e.after[k]==='string')&&['pending','working','done','checked'].includes(e.after.state);}
$('import').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{if(dirty)throw Error('Save your work first.');if(f.size>15*1024*1024)throw Error('This file is too big.');const d=JSON.parse(await f.text());if(d.format!=='hcf-family-review'||d.version!==1||!Array.isArray(d.events)||!d.events.every(valid))throw Error('This is not a recipe review file.');const next=[...events];for(const ev of d.events){const duplicate=next.find(x=>x.id===ev.id);if(duplicate){if(JSON.stringify(duplicate)!==JSON.stringify(ev))throw Error('Two edits have the same ID. No changes were made.');continue;}const prev=latest(ev.recipeId,next);const r=recipes.find(x=>x.id===ev.recipeId);if((prev?.id||null)!==ev.previous||(!prev&&!r&&!ev.created)||(!prev&&r&&ev.created)||(!ev.created&&!same(ev.before,prev?.after||base(r))))throw Error('Two people changed the same recipe. Keep both files and ask for help. Nothing was replaced.');next.push(ev);}if(!saveLog(next,name))return;selected=null;$('editor').replaceChildren(N('p','Pick a recipe to start.'));drawQueue();say('Saved file opened.');}catch(err){say(err.message||'Could not open this file.');}finally{e.target.value='';}};
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
Promise.all(['recipes-preview.json','review-data.json'].map(p=>fetch(p,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json();}))).then(([r,m])=>{recipes=r;meta=new Map(m.records.map(x=>[x.id,x]));if(localStorage.getItem(SEEN)===null){seen=new Set(m.records.filter(x=>!x.recent).map(x=>x.id));try{localStorage.setItem(SEEN,JSON.stringify([...seen]));}catch{}}const params=new URLSearchParams(location.search);const filter=params.get('show');if(['family','new','missing','done','all'].includes(filter))$('filter').value=filter;const target=all().find(r=>r.id===params.get('id'));if(target){$('filter').value='all';edit(target);}else drawQueue();}).catch(()=>say('Could not load the recipes. Try again.'));
