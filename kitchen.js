'use strict';
const $=id=>document.getElementById(id),N=(t,s)=>{const n=document.createElement(t);if(s!==undefined)n.textContent=s;return n;};
const fractions={'½':'1/2','⅓':'1/3','⅔':'2/3','¼':'1/4','¾':'3/4','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'};
function qty(v){if(v==null)return null;let s=String(v).trim().replace(/[½⅓⅔¼¾⅛⅜⅝⅞]/g,m=>' '+fractions[m]).trim();if(/^\d+(?:\.\d+)?$/.test(s))return +s;let m=s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);return m&&+m[3]>0?(+(m[1]||0)+ +m[2]/+m[3]):null;}
const norm=s=>String(s||'').toLowerCase().trim().replace(/\s+/g,' ').replace(/^(eggs|bananas|avocados|onions|tomatoes|limes|cloves)$/g,m=>({eggs:'egg',bananas:'banana',avocados:'avocado',onions:'onion',tomatoes:'tomato',limes:'lime',cloves:'clove'})[m]);
const units={cups:'cup',tablespoons:'tbsp',teaspoons:'tsp',pounds:'lb',lbs:'lb',cloves:'clove'};
const fmt=n=>String(Number(n.toFixed(4)));
let recipes=[],plan=[],stock={},needs=[],bought={},weekStart=localMonday(),optional=false,ingredientChoices={},stockMigrated=false,weeks={},editingMeal=null,preferredRecipe="";
const days=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
function localMonday(){const d=new Date();d.setDate(d.getDate()-((d.getDay()+6)%7));return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");}
function weekLabel(){const d=new Date(weekStart+"T12:00:00");return isNaN(d)?"Active plan":"Week of "+d.toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});}
const family=globalThis.FamilyKitchen;
if(document.getElementById("family-data")&&!family)throw Error("Reload to connect to your planner");
try{const p=family?family.initial:JSON.parse(localStorage.getItem('hcf-preview-v1')||'{}');plan=Array.isArray(p.plan)?p.plan:[];stockMigrated=p.ingredientVersion!==2&&Object.keys(p.stock||{}).length+Object.keys(p.bought||{}).length>0;stock=p.ingredientVersion===2?p.stock||{}:{};bought=p.ingredientVersion===2?p.bought||{}:{};optional=!!p.optional;ingredientChoices=p.ingredientChoices||{};weeks=p.weeks&&typeof p.weeks==='object'?p.weeks:{};weekStart=/^\d{4}-\d{2}-\d{2}$/.test(p.weekStart||"")?p.weekStart:weekStart;$('pantry').value=p.pantry||'';}catch{}
function dateKey(d){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
function monday(key){const d=new Date(key+'T12:00:00');if(isNaN(d))return localMonday();d.setDate(d.getDate()-((d.getDay()+6)%7));return dateKey(d);}
function offsetDay(key,n){const d=new Date(key+'T12:00:00');d.setDate(d.getDate()+n);return dateKey(d);}
function snapshot(){return {plan,stock,bought,optional,ingredientChoices};}
function save(){try{weeks[weekStart]=snapshot();const data=JSON.stringify({ingredientVersion:2,calendarVersion:1,...snapshot(),weeks,weekStart,pantry:$('pantry').value});if(family)family.save(data);else localStorage.setItem('hcf-preview-v1',data);}catch{}}
function switchWeek(key){key=monday(key);if(key===weekStart){$('week-start').value=weekStart;return;}weeks[weekStart]=snapshot();weekStart=key;const w=weeks[key]||{};plan=Array.isArray(w.plan)?w.plan:[];stock=w.stock||{};bought=w.bought||{};optional=!!w.optional;ingredientChoices=w.ingredientChoices||{};$('week-start').value=weekStart;$('include-optional').checked=optional;renderPlan();calc();}
weekStart=monday(weekStart);
function view(id){closeRecipe(false);if(!['home','cookbook','plan','import','wall','cook'].includes(id))id='home';document.body.classList.toggle('home-view',id==='home');document.body.classList.toggle('wall-view',id==='wall');document.body.classList.toggle('cook-view',id==='cook');for(const x of ['home','cookbook','plan','import'])$(x).hidden=x!==id;const wall=$('wall'),cook=$('cook');if(wall)wall.hidden=id!=='wall';if(cook)cook.hidden=id!=='cook';for(const b of document.querySelectorAll('[data-view]'))if(b.dataset.view===id)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');window.scrollTo(0,0);}
for(const b of document.querySelectorAll('[data-view],[data-go]'))b.onclick=()=>{view(b.dataset.view||b.dataset.go);if(b.dataset.focus){if(b.dataset.focus==='pantry')$('pantry-panel').open=true;const target=$(b.dataset.focus);if(target){target.scrollIntoView({block:'center'});target.focus({preventScroll:true});}}};
function button(s,fn){const b=N('button',s);b.onclick=fn;return b;}
const ready=MealChoices.ready;
function reviewLink(r){const a=N('a',ready(r)?'Edit / check recipe':'Help check this recipe');a.className='button recipe-print';a.href='review.html?id='+encodeURIComponent(r.id);return a;}
function printLink(r){const a=N('a','Print / PDF');a.className='button recipe-print';a.href='print.html?id='+encodeURIComponent(r.id);a.target='_blank';a.rel='noopener';a.setAttribute('aria-label','Print or save PDF of '+r.title);return a;}

function canRemoveFamily(r){return !!(family&&r?.familyRevision&&(family.admin||family.id===r.contributorId));}
function closeRemoveDialog(dialog,restore){if(!dialog)return;dialog.close();dialog.remove();if(restore&&restore.isConnected)restore.focus({preventScroll:true});}
function openRemoveDialog(r,mode,trigger){
 const dialog=N('dialog');dialog.className='recipe-remove-dialog';dialog.setAttribute('aria-labelledby','recipe-remove-title');dialog.setAttribute('aria-modal','true');
 const title=N('h2',mode==='delete'?'Delete this cookbook recipe?':'Unpublish this cookbook recipe?');title.id='recipe-remove-title';title.tabIndex=-1;
 const copy=N('p',mode==='delete'?'This removes “'+r.title+'” from the family cookbook and from household meal plans. This cannot be undone from the cookbook.':'This takes “'+r.title+'” out of the family cookbook and household meal plans. The private approved revision stays available to publish again.');
 const actions=N('div');actions.className='recipe-remove-actions';
 const cancel=button('Cancel',()=>closeRemoveDialog(dialog,trigger));cancel.type='button';cancel.className='recipe-remove-cancel';
 const confirm=button(mode==='delete'?'Delete recipe':'Unpublish recipe',async()=>{
  confirm.disabled=cancel.disabled=true;
  try{
   const response=await fetch('/api/revisions/'+encodeURIComponent(r.revisionId)+'/'+(mode==='delete'?'delete':'unpublish'),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Kitchen-Guard':family.guard},body:JSON.stringify({version:1})});
   if(response.status===401){family.leave();return;}
   if(!response.ok)throw Error(response.status===403?'You cannot remove this recipe.':'Could not remove this recipe. Try again.');
   recipes=recipes.filter(item=>item.id!==r.id);
   plan=plan.filter(item=>item.id!==r.id);
   for(const week of Object.values(weeks))if(Array.isArray(week.plan))week.plan=week.plan.filter(item=>item.id!==r.id);
   closeRemoveDialog(dialog,null);closeRecipe(true);filter();renderPlan();calc();
  }catch(err){confirm.disabled=cancel.disabled=false;copy.textContent=err.message;confirm.focus();}
 });
 confirm.type='button';confirm.className='recipe-remove-confirm';
 actions.append(cancel,confirm);dialog.append(title,copy,actions);document.body.append(dialog);
 dialog.addEventListener('cancel',e=>{e.preventDefault();closeRemoveDialog(dialog,trigger);});
 dialog.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();closeRemoveDialog(dialog,trigger);}});
 dialog.showModal();dialog.scrollTop=0;title.focus({preventScroll:true});dialog.scrollTop=0;
}
function card(r){
 const a=N('article');a.className='recipe-card';const photo=RecipeMedia.figure(r);
 const content=N('div');content.className='recipe-card-copy';
 const category=N('small',r.category||'Family recipe');category.className='recipe-category';
 const title=N('h3',r.title),yieldText=N('p',r.yield||'');yieldText.className='recipe-yield';
 content.append(category,title,yieldText);
 if(r.familyRevision)content.append(N('small','Family edition '+r.revisionId.slice(0,8)+(r.attribution?' · From '+r.attribution:'')));
 if(r.contributor)content.append(N('small','Contributed by '+r.contributor));
 if(!ready(r)){const state=N('span','Needs a check');state.className='recipe-status';content.append(state);}
 const actions=N('div');actions.className='recipe-card-actions';
 const open=button('View recipe',()=>read(r));open.className='card-open';actions.append(open);
 const secondary=N('div');secondary.className='card-secondary';
 if(ready(r)){const plan=button('+ Plan meal',()=>{view('plan');openMeal('',r.id);});plan.setAttribute('aria-label','Add '+r.title+' to meal plan');secondary.append(plan);}else secondary.append(reviewLink(r));
 secondary.append(printLink(r));actions.append(secondary);
 a.append(photo,content,actions);return a;
}
function filter(){const q=norm($('search').value),cat=$('category').value;const person=$('by-person')?.value;const rows=recipes.filter(r=>(!person||person===r.contributorId)&&(!cat||cat===r.category)&&(!q||norm(r.title+' '+(r.contributor||'')+' '+(r.attribution||'')+' '+(r.notes||[]).join(' ')+' '+r.ingredients.map(i=>i.text).join(' ')).includes(q)));$('recipes').replaceChildren(...rows.map(card));$('count').textContent=rows.length+' recipes · '+rows.filter(r=>!ready(r)).length+' awaiting review';}
$('search').oninput=filter;$('category').onchange=filter;
let recipeReturnScroll=0,recipeReturnFocus=null;
function closeRecipe(restore=false){
 const a=$('reader');if(a.hidden)return;
 a.hidden=true;$('cookbook-library').hidden=false;document.body.classList.remove('recipe-view');
 if(restore){if(recipeReturnFocus?.isConnected)recipeReturnFocus.focus({preventScroll:true});window.scrollTo(0,recipeReturnScroll);}
}
function read(r){
 if($('cookbook').hidden)view('cookbook');
 const a=$('reader');
 if(a.hidden){recipeReturnScroll=window.scrollY;recipeReturnFocus=document.activeElement;}
 const top=N('div');top.className='reader-toolbar';
 const back=button('← All recipes',()=>closeRecipe(true));back.className='reader-back';
 const actions=N('div');actions.className='reader-actions';
 if(!r.familyRevision)actions.append(reviewLink(r));
 actions.append(printLink(r));
 if(ready(r)){const add=button('Add to meal plan',()=>{view('plan');openMeal('',r.id);});add.className='primary';actions.append(add);}
 if(canRemoveFamily(r)){
  const unpublish=button('Unpublish',()=>openRemoveDialog(r,'unpublish',unpublish));unpublish.type='button';unpublish.className='recipe-unpublish';
  const remove=button('Delete',()=>openRemoveDialog(r,'delete',remove));remove.type='button';remove.className='recipe-delete';
  actions.append(unpublish,remove);
 }
 top.append(back,actions);
 const heading=N('div');heading.className='reader-heading';
 heading.append(N('div',r.category||'Recipe'));
 heading.firstChild.className='eyebrow';
 const title=N('h1',r.title);title.id='recipe-reader-title';title.tabIndex=-1;
 heading.append(title);
 const meta=N('p',[r.yield,r.attribution?'Recipe from: '+r.attribution:null,r.family_source?'Family: '+r.family_source:null].filter(Boolean).join(' · '));meta.className='reader-meta';
 heading.append(meta);
 if(r.familyRevision)heading.append(N('small','Family edition '+r.revisionId.slice(0,8)));
 if(family?.admin&&!r.familyRevision)family.credit(heading,r);else if(r.contributor)heading.append(N('p','Contributed by '+r.contributor));
 const layout=N('div');layout.className='reader-layout';
 const ingredients=N('section');ingredients.className='reader-ingredients reader-panel';
 const ingHeading=N('h2','Ingredients');ingHeading.id='recipe-ingredients-title';ingredients.setAttribute('aria-labelledby',ingHeading.id);
 ingredients.append(ingHeading);
 const mapped=ready(r)?RecipeSteps.map(r):{links:[],ordered:[],unmatched:r.ingredients.map((_,i)=>i),hasLinks:false,curated:false};
 const ingredientBody=N('div');ingredientBody.className='reader-ingredient-body';
 let cookingOrder=mapped.hasLinks,active=-1;
 const controls=N('div');controls.className='reader-ingredient-order';
 const orderedBtn=button('Cooking order',()=>{cookingOrder=true;renderIngredients();});
 const originalBtn=button('Original order',()=>{cookingOrder=false;renderIngredients();});
 orderedBtn.type=originalBtn.type='button';controls.append(orderedBtn,originalBtn);
 if(mapped.hasLinks)ingredients.append(controls);
 const guide=N('p',mapped.hasLinks?(mapped.curated?'Tap a direction to see its matched ingredients. Follow the amounts and choices in the directions.':'Tap a direction to highlight ingredients. Step links are a guide; follow the original directions.'):'Ingredients are shown in their original order.');guide.className='reader-step-guide';
 ingredients.append(guide);if(mapped.guidance){const note=N('p',mapped.guidance);note.className='reader-draft';ingredients.append(note);}ingredients.append(ingredientBody);
 const rows=r.ingredients.map(i=>{const li=N('li'),label=N('label'),check=N('input');check.type='checkbox';label.append(check,N('span',i.text));li.append(label);check.onchange=()=>li.classList.toggle('is-checked',check.checked);return li;});
 function group(indices,name,source){
  if(!indices.length)return;
  if(name)ingredientBody.append(N('h3',name));
  const ul=N('ul');ul.className='reader-ingredient-list';
  for(const i of indices){const li=rows[i];li.querySelector('.reader-source-group')?.remove();if(source&&r.ingredients[i].group){const s=N('small',r.ingredients[i].group);s.className='reader-source-group';li.querySelector('label').append(s);}ul.append(li);}
  ingredientBody.append(ul);
 }
 function renderIngredients(){
  ingredientBody.replaceChildren();orderedBtn.setAttribute('aria-pressed',String(cookingOrder));originalBtn.setAttribute('aria-pressed',String(!cookingOrder));
  if(!rows.length){ingredientBody.append(N('p','Ingredients not yet captured.'));return;}
  if(cookingOrder){mapped.ordered.forEach((a,s)=>group(a,'Step '+(s+1)+' · First use',true));group(mapped.unmatched,mapped.curated?'Check when to add these':'Not linked to a step',true);}
  else{let name=null,a=[];for(let i=0;i<rows.length;i++){const g=r.ingredients[i].group||null;if(a.length&&g!==name){group(a,name,false);a=[];}name=g;a.push(i);}group(a,name,false);}
 }
 renderIngredients();
 if(rows.length){const reset=button('Reset ingredient checks',()=>{for(const li of rows){li.querySelector('input').checked=false;li.classList.remove('is-checked');}});reset.className='reader-reset';ingredients.append(reset);}
 const method=N('section');method.className='reader-method reader-panel';
 const methodHeading=N('h2','Directions');methodHeading.id='recipe-directions-title';method.setAttribute('aria-labelledby',methodHeading.id);method.append(methodHeading);
 const status=N('p');status.className='reader-step-status';status.setAttribute('role','status');const stepViews=[];
 function select(s){
  active=active===s?-1:s;const linked=new Set(mapped.links[active]||[]);
  rows.forEach((li,i)=>li.classList.toggle('is-step-match',linked.has(i)));
  stepViews.forEach((v,i)=>{const on=i===active;v.b.setAttribute('aria-pressed',String(on));v.li.classList.toggle('is-active-step',on);v.details.hidden=!on;});
  status.textContent=active<0?'All ingredients shown.':'Step '+(active+1)+': '+(linked.size?linked.size+' linked ingredients.':(mapped.curated?'No new ingredients to add.':'No ingredient links found; check directions.'));
 }
 if(ready(r)){
  const ol=N('ol');ol.className='reader-steps';
  if(mapped.hasLinks){const p=N('p','Tap a step to see its ingredients.');p.className='reader-step-guide';method.append(p,status);}
  for(const [s,instruction] of r.instructions.entries()){
   const li=N('li');
   if(mapped.hasLinks){
    const b=button(instruction,()=>select(s));b.type='button';b.className='reader-step-button';b.setAttribute('aria-pressed','false');
    const details=N('div');details.className='reader-step-ingredients';details.hidden=true;details.id='recipe-step-ingredients-'+s;b.setAttribute('aria-controls',details.id);
    const a=mapped.links[s]||[];
    if(a.length){details.append(N('strong','Ingredients for this step'),N('p','Original recipe amounts — a step may use only part of an ingredient.'));const ul=N('ul');for(const i of a)ul.append(N('li',r.ingredients[i].text+(r.ingredients[i].group?' · '+r.ingredients[i].group:'')));details.append(ul);}
    else details.append(N('p',mapped.curated?'No new ingredients to add. Follow the directions above.':'No ingredient links found for this step. Check the original directions.'));
    li.append(b,details);stepViews.push({li,b,details});
   }else li.textContent=instruction;
   ol.append(li);
  }
  method.append(ol);if(!r.instructions.length)method.append(N('p','Directions not yet captured.'));
 }else{const notice=N('p',r.notice||'Draft awaiting review.');notice.className='reader-draft';method.append(notice);}
 const side=N('aside');side.className='reader-side';
 const media=N('section');media.className='reader-panel reader-media';const photo=RecipeMedia.figure(r,{fullResolution:true});media.append(photo);
 const edit=N('details');edit.className='reader-photo-settings';edit.append(N('summary','Manage recipe photo'),RecipeMedia.editor(r,photo));media.append(edit);side.append(media);
 if(r.family_story||r.notes?.length){const notes=N('section');notes.className='reader-panel reader-notes';if(r.family_story)notes.append(N('h2','Family story'),N('p',r.family_story));if(r.notes?.length){notes.append(N(r.family_story?'h3':'h2','Recipe notes & annotations'));const ul=N('ul');r.notes.forEach(s=>ul.append(N('li',s)));notes.append(ul);}side.append(notes);}
 layout.append(ingredients,method,side);a.replaceChildren(top,heading,layout);
 $('cookbook-library').hidden=true;a.hidden=false;document.body.classList.add('recipe-view');
 title.focus({preventScroll:true});window.scrollTo(0,0);
}
const mealTypes=['Breakfast','Lunch','Dinner','Snack','Prep'];
function mealType(p){return mealTypes.includes(p.meal)?p.meal:p.day?'Dinner':'Prep';}
function add(id,day='',meal='Dinner',batches=1){if(!recipes.some(r=>r.id===id&&ready(r))||!Number.isFinite(batches)||batches<.25||batches>100)return false;const x=plan.find(p=>p.id===id&&(p.day||'')===day&&mealType(p)===meal);if(x&&x.batches+batches>100)return false;if(x)x.batches+=batches;else plan.push({id,batches,day,meal});renderPlan();calc();return true;}
function refillRecipes(q='',selected=''){
 const s=$('choose'),meal=$('choose-meal').value,all=$('meal-show-all').checked;
 const rows=MealChoices.find(recipes,meal,q,all);
 s.replaceChildren();const placeholder=N('option',rows.length?'Choose a recipe…':'No matching recipes');placeholder.value='';s.append(placeholder);
 for(const r of rows){const o=N('option',r.title+(r.familyRevision?' · '+r.revisionId.slice(0,8):''));o.value=r.id;s.append(o);}
 s.value=rows.some(r=>r.id===selected)?selected:'';
 preferredRecipe=s.value;
 $('meal-match-count').textContent=rows.length+' matching '+(rows.length===1?'recipe':'recipes')+(all||meal==='Prep'?'':' for '+meal.toLowerCase())+(rows.length?'':'. Change the search or show recipes for any meal.');
 mealYield();
}
function mealYield(){
 const r=recipes.find(x=>x.id===$('choose').value),n=Number($('choose-batches').value),valid=!!r&&ready(r)&&Number.isFinite(n)&&n>=.25&&n<=100;
 $('add').disabled=!valid;
 $('meal-yield').textContent=r?(r.yield||'Original recipe')+(Number.isFinite(n)&&n>0?' × '+KT.fmt(n)+' batch(es)':''):'Choose a recipe to continue.';
}
function openMeal(day='',id='',existing=null){
 editingMeal=existing;preferredRecipe=id;const d=$('meal-dialog');
 $('meal-dialog-title').textContent=existing?'Edit meal':'Add a meal';$('add').textContent=existing?'Save changes':'Add to calendar';$('delete-meal').hidden=!existing;
 $('meal-search').value='';$('choose-day').value=day;$('choose-meal').value=existing?mealType(existing):day?'Dinner':'Prep';$('choose-batches').value=existing?existing.batches:1;
 const chosen=recipes.find(r=>r.id===id);$('meal-show-all').checked=!!chosen&&!MealChoices.suitable(chosen,$('choose-meal').value);
 refillRecipes('',id);if(!d.open)d.showModal();$('choose-day').focus();
}
$('close-meal').onclick=()=>$('meal-dialog').close();
$('choose-day').onchange=()=>{
 if(!$('choose-day').value)$('choose-meal').value='Prep';
 else if($('choose-meal').value==='Prep')$('choose-meal').value='Dinner';
 refillRecipes($('meal-search').value,$('choose').value);
};
$('choose-meal').onchange=()=>{$('meal-show-all').checked=false;refillRecipes($('meal-search').value,$('choose').value);};
$('meal-show-all').onchange=()=>refillRecipes($('meal-search').value,$('choose').value);
$('meal-search').oninput=()=>refillRecipes($('meal-search').value,$('choose').value);
$('choose').onchange=()=>{preferredRecipe=$('choose').value;mealYield();};
$('choose-batches').oninput=mealYield;
$('meal-form').onsubmit=e=>{e.preventDefault();const id=$('choose').value,day=$('choose-day').value,meal=$('choose-meal').value,batches=Number($('choose-batches').value);if(!recipes.some(r=>r.id===id&&ready(r))||!Number.isFinite(batches)||batches<.25||batches>100)return;const existing=editingMeal;if(existing){const duplicate=plan.find(p=>p!==existing&&p.id===id&&(p.day||'')===day&&mealType(p)===meal);if(duplicate&&duplicate.batches+batches>100){$('meal-yield').textContent='Combined batches must not exceed 100.';return;}if(duplicate){duplicate.batches+=batches;plan=plan.filter(p=>p!==existing);}else Object.assign(existing,{id,day,meal,batches});renderPlan();calc();}else if(!add(id,day,meal,batches)){$('meal-yield').textContent='Combined batches must not exceed 100.';return;}$('meal-dialog').close();};
$('delete-meal').onclick=()=>{if(editingMeal){plan=plan.filter(p=>p!==editingMeal);renderPlan();calc();}$('meal-dialog').close();};
$('quick-add').onclick=()=>openMeal(days[(new Date().getDay()+6)%7]||'Monday');
$('pantry-toggle').onclick=()=>{$('pantry-panel').open=true;$('pantry').scrollIntoView({block:'center'});$('pantry').focus({preventScroll:true});};
$('prev-week').onclick=()=>switchWeek(offsetDay(weekStart,-7));
$('next-week').onclick=()=>switchWeek(offsetDay(weekStart,7));
$('today-week').onclick=()=>switchWeek(localMonday());
function renderPlan(){const root=$('planned');
 const active=document.activeElement;
 const focusIndex=root.contains(active)?Array.from(root.querySelectorAll('.batch-controls button')).indexOf(active):-1;
 root.replaceChildren();const visible=plan.filter(p=>recipes.some(r=>r.id===p.id&&ready(r)));if(visible.length<plan.length)root.append(N('p',(plan.length-visible.length)+' saved meal(s) excluded until recipes are available and reviewed.'));let total=0;for(const [index,day] of [...days,''].entries()){const column=N('section');column.className=day?'calendar-day':'calendar-day prep-day';const head=N('div');head.className='day-heading';const h=N('h2',day||'Batch prep / anytime');head.append(h);if(day){const key=offsetDay(weekStart,index),date=new Date(key+'T12:00:00');head.append(N('span',date.toLocaleDateString(undefined,{month:'short',day:'numeric'})));if(key===dateKey(new Date())){
 column.classList.add('is-today');
 head.setAttribute('aria-current','date');
 h.textContent=day+' · Today';
}}column.append(head);const body=N('div');body.className='day-meals';const items=visible.filter(p=>(p.day||'')===day).sort((a,b)=>mealTypes.indexOf(mealType(a))-mealTypes.indexOf(mealType(b)));for(const p of items){const r=recipes.find(x=>x.id===p.id);const tile=N('article');tile.className='calendar-meal';const top=N('div');top.className='meal-tile-top';top.append(N('span',mealType(p)),button('Edit',()=>openMeal(day,r.id,p)));const title=button(r.title,()=>{view('cookbook');read(r);});title.className='meal-title';tile.append(top,title);const controls=N('div');controls.className='batch-controls';const minus=button('−',()=>{p.batches=Math.max(.25,Math.round((p.batches-.5)*1000)/1000);renderPlan();calc();});minus.setAttribute('aria-label','Reduce '+r.title+' batches');minus.disabled=p.batches<=.25;const plus=button('+',()=>{p.batches=Math.min(100,Math.round((p.batches+.5)*1000)/1000);renderPlan();calc();});plus.setAttribute('aria-label','Increase '+r.title+' batches');plus.disabled=p.batches>=100;controls.append(minus,N('span',KT.fmt(p.batches)+'×'),plus);tile.append(controls);body.append(tile);total++;}const addBtn=button('+ Add meal',()=>openMeal(day));addBtn.className='calendar-add';addBtn.setAttribute('aria-label','Add meal for '+(day||'batch prep'));column.append(body,addBtn);root.append(column);}
 if(focusIndex>=0){
  const targets=root.querySelectorAll('.batch-controls button');
  const target=targets[focusIndex];
  (target?.disabled?targets[focusIndex^1]:target)?.focus({preventScroll:true});
 }
 $('calendar-summary').textContent=total+' planned meal'+(total===1?'':'s')+(family?'':' · saved on this device');save();}
const KT=KitchenTotals;
$('stock-migration').hidden=!stockMigrated;$('include-optional').checked=optional;
$('include-optional').onchange=()=>{optional=$('include-optional').checked;calc();};
function calc(){const entries=MealChoices.shoppingEntries(plan,recipes,optional);
const options=$('ingredient-choices');options.replaceChildren();const used=new Set(entries.flatMap(x=>x.recipe.ingredients.map(i=>KT.name(i.ingredient))));
for(const [key,values] of Object.entries(KT.choices)){if(!used.has(key))continue;const l=N('label','Choose '+key),sel=N('select');for(const value of ['',...values]){const o=N('option',value||'Decide later');o.value=value;sel.append(o);}sel.value=ingredientChoices[key]||'';sel.onchange=()=>{if(sel.value)ingredientChoices[key]=sel.value;else delete ingredientChoices[key];calc();};l.append(sel);options.append(l);}
const res=KT.analyze(entries,optional,ingredientChoices);needs=res.groups;$('optional-note').textContent=res.skipped?res.skipped+' optional entries excluded.':'';
const root=$('requirements');root.replaceChildren();let cat=null,group;
for(const x of needs){if(x.category!==cat){cat=x.category;group=N('section');group.className='ingredient-group';group.append(N('h3',cat));root.append(group);}const d=N('div');d.className='combined-item';const info=N('div');info.className='ingredient-info';info.append(N('strong',x.manual?'Check: '+x.name:KT.fmt(x.amount/x.factor,x.unit)+' '+(x.unit?x.unit+' ':'')+x.name));const details=N('details');details.append(N('summary',x.details.length+' recipe contribution(s)'));const ul=N('ul');x.details.forEach(t=>ul.append(N('li',t)));details.append(ul);info.append(details);d.append(info);
const l=N('label','Have enough');l.className='check stock-check';const c=N('input');c.type='checkbox';c.checked=stock[x.key]?.covered===KT.sig(x);l.prepend(c);c.onchange=()=>{stock[x.key]={...stock[x.key],covered:c.checked?KT.sig(x):null};update();};d.append(l);
if(!x.manual){const q=N('label','On hand ('+(x.unit||'count')+')'),i=N('input');i.type='number';i.min='0';i.step='any';i.inputMode='decimal';i.value=stock[x.key]?.baseAmount==null?'':Number((stock[x.key].baseAmount/x.factor).toFixed(6));q.append(i);i.oninput=()=>{stock[x.key]={baseAmount:Math.max(0,Number(i.value)||0)*x.factor,covered:null};c.checked=false;update();};d.append(q);}group.append(d);}
if(!needs.length)root.append(N('p','Add a recipe to calculate ingredients.'));update();}
function shoppingRows(){return KT.shopping(needs,stock);}
function update(){const rows=shoppingRows();$('ingredient-count').textContent=needs.length?'('+needs.length+')':'';$('shopping-count').textContent=rows.length?'('+rows.length+')':'';$('shopping').value=rows.map(x=>x.text).join('\n');const root=$('shopping-checklist');root.replaceChildren();let cat=null;for(const x of rows){if(cat!==x.category){cat=x.category;root.append(N('h3',cat));}const l=N('label',x.text);l.className='check shop-row';l.title=x.details.join('; ');const c=N('input');c.type='checkbox';c.checked=bought[x.key]===x.text;l.classList.toggle('bought',c.checked);l.prepend(c);c.onchange=()=>{if(c.checked)bought[x.key]=x.text;else delete bought[x.key];l.classList.toggle('bought',c.checked);save();homeOverview();};root.append(l);if(x.text.startsWith('CHECK:')){const det=N('details');det.className='shop-detail';det.append(N('summary','Check amounts / alternatives'),N('p',x.details.join('; ')));root.append(det);}}if(!rows.length)root.append(N('p',plan.some(p=>recipes.some(r=>r.id===p.id&&ready(r)))?'Nothing left to buy based on your pantry checks.':'Add meals to generate your list.'));$('pantry-progress').textContent=needs.length?(needs.length-rows.length)+' of '+needs.length+' combined items covered.':'';save();homeOverview();}
$('suggest').onclick=()=>{const names=new Set($('pantry').value.split(/[\n,]+/).map(norm).filter(Boolean));const rows=recipes.filter(ready).map(r=>{const list=[...new Set(r.ingredients.filter(x=>!/\boptional\b/i.test(x.text+' '+(x.group||''))).map(x=>norm(x.ingredient||x.text)))];const hit=list.filter(x=>names.has(x));return{r,hit,missing:list.filter(x=>!names.has(x)),score:hit.length/list.length};}).filter(x=>x.hit.length).sort((a,b)=>b.score-a.score||b.hit.length-a.hit.length);const root=$('matches');root.replaceChildren();for(const x of rows){const d=N('div');d.className='item';d.append(N('strong',x.r.title),N('p',x.hit.length+' matched: '+x.hit.join(', ')),N('p','Check/buy: '+x.missing.join(', ')),button('Choose day',()=>openMeal('',x.r.id)));root.append(d);}if(!rows.length)root.append(N('p','No exact matches. Try names like egg, milk, ground beef or butter.'));save();};
$('pantry').onchange=save;$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('shopping').value);$('feedback').textContent='Shopping list copied.';}catch{$('shopping').select();$('feedback').textContent='Select and copy the list manually.';}};
$('clear-plan').onclick=()=>{if(confirm('Clear this meal plan and stock quantities?')){plan=[];stock={};bought={};renderPlan();calc();}};
$('folder').onchange=e=>{const m=new Map();for(const f of e.target.files){const ext=f.name.includes('.')?f.name.split('.').pop().toLowerCase():'no extension';m.set(ext,(m.get(ext)||0)+1);}const list=N('ul');for(const [ext,n] of [...m].sort((a,b)=>b[1]-a[1]))list.append(N('li',n+' '+ext));$('inventory').replaceChildren(N('p',e.target.files.length+' local files selected. Nothing uploaded.'),list);};
fetch('recipes-preview.json',{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{recipes=data;family?.library(filter);$('featured-open').onclick=()=>{const r=recipes.find(x=>x.id==='maple-cinnamon-apple-crisp');if(r){view('cookbook');read(r);}};for(const c of [...new Set(recipes.map(r=>r.category))].sort()){const o=N('option',c);o.value=c;$('category').append(o);}if($('meal-dialog').open)refillRecipes($('meal-search').value,preferredRecipe);filter();renderPlan();calc();document.dispatchEvent(new Event('kitchen-ready'));}).catch(()=>{$('featured-open').disabled=true;$('featured-open').textContent='Recipe unavailable';$('count').textContent='Could not load recipes.';document.dispatchEvent(new Event('kitchen-ready'));});
$('week-start').value=weekStart;$('week-start').onchange=()=>{if($('week-start').value)switchWeek($('week-start').value);};
function planForDate(key){const mon=monday(key);if(mon===weekStart)return plan;const w=weeks[mon]||{};return Array.isArray(w.plan)?w.plan:[];}
function shoppingLeft(){return shoppingRows().filter(x=>bought[x.key]!==x.text).length;}
window.KitchenApp={get recipes(){return recipes},get plan(){return plan},get weekStart(){return weekStart},ready,days,mealType,dateKey,offsetDay,monday,planForDate,shoppingLeft,view,read};
const requestedParams=new URLSearchParams(location.search),requestedView=requestedParams.get('view')||location.hash.slice(1)||(location.pathname==='/plan'?'plan':'');view(requestedView==='pantry'?'plan':requestedView||'home');if(requestedView==='pantry'){$('pantry-panel').open=true;$('pantry').scrollIntoView({block:'center'});}
function homeOverview(){const p=$('home-plan'),s=$('home-shopping');p.replaceChildren();s.replaceChildren();$('home-week').textContent=weekLabel();const meals=plan.map(x=>({r:recipes.find(r=>r.id===x.id),batches:x.batches,day:x.day||''})).filter(x=>ready(x.r)).sort((a,b)=>(days.indexOf(a.day)+7)%7-(days.indexOf(b.day)+7)%7);const l=N('div');l.className='agenda';const preview=meals.length?meals.slice(0,5):days.slice(0,5).map(day=>({day,r:null}));for(const m of preview){const row=N('div'),label=N('span',m.day?m.day.slice(0,3):'Prep');row.append(label);if(m.r){const b=button(m.r.title,()=>{view('cookbook');read(m.r);});b.title=m.r.title;row.append(b,N('small','× '+KT.fmt(m.batches)));}else{row.append(button('Choose a meal',()=>{view('plan');openMeal(m.day);}));}l.append(row);}p.append(l);if(meals.length>5)p.append(N('small','+'+(meals.length-5)+' more planned meals'));const rows=shoppingRows(),items=rows.filter(x=>bought[x.key]!==x.text);$('home-shopping-count').textContent=rows.length?items.length+' of '+rows.length+' items left':'No items yet';if(!items.length)s.append(N('p',rows.length?'Shopping complete.':meals.length?'Pantry covers the plan.':'Choose meals to build your list.'));else{for(const x of items.slice(0,4)){const lab=N('label',x.text);lab.className='home-shop-row';lab.title=x.text;const c=N('input');c.type='checkbox';c.onchange=()=>{bought[x.key]=x.text;save();update();};lab.prepend(c);s.append(lab);}if(items.length>4)s.append(N('small','+'+(items.length-4)+' more items'));}}
