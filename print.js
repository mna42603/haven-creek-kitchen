'use strict';
const $=id=>document.getElementById(id), make=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
function render(r){$('title').textContent=r.title;document.title=r.title+' — Haven Creek Farm';$('category').textContent=r.category||'Family recipe';$('meta').textContent=r.yield||(r.servings!=null?r.servings+' servings':'Yield not recorded');const draft=r.status==='draft';if(draft){$('draft').hidden=false;$('draft').textContent='DRAFT — NOT YET REVIEWED. Verify against the original before cooking.';}
const photo=RecipeMedia.figure(r);photo.querySelector('img').loading='eager';$('photo').append(photo);
let group,list;for(const item of r.ingredients||[]){if(!list||group!==(item.group||'')){group=item.group||'';const block=make('div');block.className='ingredient-block';if(group)block.append(make('h3',group));list=make('ul');block.append(list);$('ingredients').append(block);}list.append(make('li',item.text));}if(!r.ingredients?.length)$('ingredients').append(make('p','Ingredients have not yet been recorded.'));
if(draft){$('method-section').hidden=true;}else{for(const step of r.instructions||[])$('directions').append(make('li',typeof step==='string'?step:step.text));if(!r.instructions?.length)$('directions').append(make('li','Directions not recorded.'));}
if(r.notice){$('notice-section').hidden=false;$('notice').textContent=r.notice;}
$('status').hidden=true;$('recipe').hidden=false;$('print').disabled=false;
}
$('print').onclick=async()=>{for(const img of document.images){try{await img.decode();}catch{}}window.print();};
fetch('recipes-preview.json',{cache:'no-cache'}).then(res=>{if(!res.ok)throw Error();return res.json();}).then(data=>{const id=new URLSearchParams(location.search).get('id'),r=data.find(x=>x.id===id);if(!r)throw Error();render(r);}).catch(()=>{$('status').textContent='Recipe unavailable. Return to the cookbook and try again.';});