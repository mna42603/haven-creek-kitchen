'use strict';
const $=id=>document.getElementById(id);
const family=globalThis.FamilyKitchen;
const api=family?.captureAPI;
const fieldNames=['title','yield','source','family','ingredients','instructions','notes','story','type'];
const draftFields=[...fieldNames,'raw','contributor'];
const uuid=()=>crypto.randomUUID();
const whole=[0,0,1,1];
let pages=[],historyPages=[],busy=false;
let draft={clientId:uuid(),uploads:{}};
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,100).replace(/-+$/,'')||'recipe-draft';
const value=id=>$(id)?.value.trim()||'';
const lines=s=>s.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
const fields=keys=>Object.fromEntries(keys.map(k=>[k,$(k)?.value||'']));
const unique=list=>[...new Map(list.map(p=>[p.key,p])).values()];
const previewCache=new WeakMap();
let previewQueue=Promise.resolve();
const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
function setStatus(s){if($('progress'))$('progress').textContent=s;}
function result(s){if($('result'))$('result').textContent=s;}
function status(s){if($('sync-status'))$('sync-status').textContent=s;}
function button(text,click,disabled=false){
 return Object.assign(element('button',text),{type:'button',disabled:busy||disabled,onclick:click});
}
function showScreen(name){
 const capture=$('screen-capture'),process=$('screen-process');
 if(capture)capture.hidden=name!=='capture';
 if(process)process.hidden=name!=='process';
}
function changePages(next,message,index=0){
 if(busy)return;
 historyPages.push(pages);
 if(historyPages.length>12)historyPages.shift();
 pages=next;
 renderPages();
 changed();
 setStatus(message);
 $('pages')?.children?.[index]?.focus({preventScroll:true});
}
function update(index,changes,message){
 changePages(pages.map((p,i)=>i===index?{...p,...changes}:p),message,index);
}
function move(index,delta){
 const next=pages.slice();
 next.splice(index+delta,0,...next.splice(index,1));
 changePages(next,'Moved to page '+(index+delta+1)+'.',index+delta);
}
if($('undo'))$('undo').onclick=()=>{
 if(busy||!historyPages.length)return;
 pages=historyPages.pop();
 renderPages();changed();setStatus('Page change undone.');
};
let adjustIndex=0;
function renderPages(){
 const root=$('pages');
 if(!root)return;
 root.replaceChildren();
 const originals=unique(pages).length;
 if($('page-count'))$('page-count').textContent=pages.length?pages.length+(pages.length===1?' page':' pages')+' / '+originals+(originals===1?' original':' originals'):'';
 if($('page-tray'))$('page-tray').hidden=!pages.length;
 if($('more-pages'))$('more-pages').hidden=!pages.length;
 if($('process-recipe'))$('process-recipe').hidden=!(pages.length||value('raw'));
 if($('undo'))$('undo').hidden=!historyPages.length;
 pages.forEach((p,i)=>{
  const figure=element('figure','');
  figure.tabIndex=-1;
  figure.setAttribute('data-id',p.id);
  const label='Page '+(i+1);
  figure.append(element('figcaption',label));
  if(p.file.type.startsWith('image/')){
   const canvas=previewCache.get(p)||document.createElement('canvas');
   canvas.setAttribute('aria-label',label+' preview, '+p.rotation+' degrees');
   figure.append(canvas);
   if(!previewCache.has(p)){
    previewCache.set(p,canvas);
    previewQueue=previewQueue.then(async()=>{
     if(!canvas.isConnected){previewCache.delete(p);return;}
     try{await drawPage(p,canvas,720);}
     catch{previewCache.delete(p);canvas.replaceWith(element('p','Preview unavailable. Keep the original.'));}
    });
   }
  }else{
   if(p.kind==='pdf')figure.append(element('strong','PDF page '+(p.index+1)));
   RecipeSources.preview(figure,p.file,p.kind);
  }
  for(const note of p.warnings||[])figure.append(element('p',note));
  const bar=element('div','');bar.className='actions';
  bar.append(button('Move earlier',()=>move(i,-1),i===0),button('Move later',()=>move(i,1),i===pages.length-1));
  if(p.file.type.startsWith('image/')){
   const cropBtn=button('Crop',()=>openPageCrop(i));
   cropBtn.className='page-crop-open';
   cropBtn.setAttribute('aria-label','Crop page '+(i+1));
   cropBtn.dataset.cropPage=p.id;
   bar.append(cropBtn);
  }
  figure.append(bar);
  const more=element('details','');more.className='page-more';
  more.append(element('summary','More'));
  const actions=element('div','');actions.className='actions';
  if(p.file.type.startsWith('image/')){
   actions.append(button('Adjust',()=>openAdjust(i)));
   const retakeLabel=element('label','Retake');retakeLabel.className='button';
   const retake=Object.assign(document.createElement('input'),{type:'file',accept:'image/*',onchange:e=>addFiles(e.target,i)});
   retake.dataset.retake=String(i);
   retakeLabel.append(retake);
   actions.append(retakeLabel);
  }
  actions.append(button('Remove',()=>changePages(pages.filter(x=>x!==p),'Page removed. Use Undo to restore it.',Math.max(0,i-1))));
  more.append(actions);figure.append(more);root.append(figure);
 });
}
function openAdjust(i){
 adjustIndex=i;
 const dialog=$('adjust-dialog');
 if(dialog?.showModal)dialog.showModal();
 else editCrop(i);
}
if($('adjust-rotate'))$('adjust-rotate').onclick=()=>{
 update(adjustIndex,{rotation:(pages[adjustIndex].rotation+90)%360},'Rotated preview. Original unchanged.');
};
if($('adjust-crop'))$('adjust-crop').onclick=()=>{$('adjust-dialog')?.close();editCrop(adjustIndex);};
if($('adjust-close'))$('adjust-close').onclick=()=>$('adjust-dialog')?.close();
function editCrop(i){
 const p=pages[i],dialog=$('crop-dialog'),img=$('crop-image');
 const url=URL.createObjectURL(p.file);
 img.src=url;
 dialog.onclose=()=>{URL.revokeObjectURL(url);img.removeAttribute('src');};
 const box=$('crop-box'),edges=$('edges');
 edges.replaceChildren();
 const inputs=['Left','Top','Right','Bottom'].map(name=>{
  const label=element('label',name+' '),output=element('output','');
  const input=Object.assign(document.createElement('input'),{type:'range',min:0,max:99,step:1,oninput:preview});
  label.append(output,input);edges.append(label);return {input,output};
 });
 function preview(){
  const trim=inputs.map(({input})=>Number(input.value));
  inputs.forEach(({input,output},n)=>{
   input.max=99-trim[(n+2)%4];
   output.textContent=trim[n]+'%';
   box.style[['left','top','right','bottom'][n]]=trim[n]+'%';
  });
  return [trim[0]/100,trim[1]/100,(100-trim[0]-trim[2])/100,(100-trim[1]-trim[3])/100];
 }
 function show([x,y,w,h]){
  [x,y,1-x-w,1-y-h].forEach((v,n)=>{inputs[n].input.max=99;inputs[n].input.value=Math.floor(v*100+0.0001);});
  preview();
 }
 $('use-detected').hidden=!p.detected;
 $('use-detected').onclick=()=>show(p.detected);
 $('full-page').onclick=()=>show(whole);
 $('crop-cancel').onclick=()=>dialog.close();
 $('crop-apply').onclick=()=>{update(i,{crop:preview()},'Crop saved. The original is unchanged.');dialog.close();};
 show(p.crop);
 dialog.showModal();
}

const PAGE_CROP_MIN_PX=32;
let pageCropState=null;
function pageCropSource(p){return p?.originalFile||p?.file;}
function clampPageCrop(rect,img){
 const nw=Math.max(1,img?.naturalWidth||1),nh=Math.max(1,img?.naturalHeight||1);
 const minW=Math.min(1,Math.max(PAGE_CROP_MIN_PX/nw,0.08));
 const minH=Math.min(1,Math.max(PAGE_CROP_MIN_PX/nh,0.08));
 let x=Number(rect.x)||0,y=Number(rect.y)||0,w=Number(rect.w)||minW,h=Number(rect.h)||minH;
 w=Math.min(1,Math.max(minW,w));
 h=Math.min(1,Math.max(minH,h));
 x=Math.min(Math.max(0,x),1-w);
 y=Math.min(Math.max(0,y),1-h);
 if(x+w>1)w=1-x;
 if(y+h>1)h=1-y;
 return {x,y,w,h};
}
function pageCropInsets(rect){
 return {
  left:Math.round(rect.x*100),
  top:Math.round(rect.y*100),
  right:Math.round((1-rect.x-rect.w)*100),
  bottom:Math.round((1-rect.y-rect.h)*100)
 };
}
function renderPageCrop(){
 const state=pageCropState,box=$('page-crop-box'),img=$('page-crop-image'),shade=$('page-crop-shade-cutout');
 if(!state||!box||!img)return;
 const rect=state.rect;
 box.style.left=(rect.x*100)+'%';
 box.style.top=(rect.y*100)+'%';
 box.style.width=(rect.w*100)+'%';
 box.style.height=(rect.h*100)+'%';
 if(shade){
  shade.style.left=box.style.left;
  shade.style.top=box.style.top;
  shade.style.width=box.style.width;
  shade.style.height=box.style.height;
 }
 const insets=pageCropInsets(rect);
 for(const [id,key] of [['page-crop-left','left'],['page-crop-top','top'],['page-crop-right','right'],['page-crop-bottom','bottom']]){
  if($(id)&&document.activeElement!==$(id))$(id).value=String(insets[key]);
 }
 const pxW=Math.max(1,Math.round(rect.w*(img.naturalWidth||1)));
 const pxH=Math.max(1,Math.round(rect.h*(img.naturalHeight||1)));
 if($('page-crop-size'))$('page-crop-size').textContent='Crop size '+pxW+' by '+pxH+' pixels.';
}
function setPageCrop(rect){
 if(!pageCropState)return;
 pageCropState.rect=clampPageCrop(rect,$('page-crop-image'));
 renderPageCrop();
}
function movePageCropHandle(handle,dx,dy){
 if(!pageCropState)return;
 const r={...pageCropState.rect};
 if(handle.includes('w')){r.x+=dx;r.w-=dx;}
 if(handle.includes('e')){r.w+=dx;}
 if(handle.includes('n')){r.y+=dy;r.h-=dy;}
 if(handle.includes('s')){r.h+=dy;}
 setPageCrop(r);
}
function applyInsetCrop(){
 if(!pageCropState)return;
 const left=Math.max(0,Number($('page-crop-left')?.value)||0)/100;
 const top=Math.max(0,Number($('page-crop-top')?.value)||0)/100;
 const right=Math.max(0,Number($('page-crop-right')?.value)||0)/100;
 const bottom=Math.max(0,Number($('page-crop-bottom')?.value)||0)/100;
 setPageCrop({x:left,y:top,w:1-left-right,h:1-top-bottom});
}
async function cropFileToJpeg(file,rect){
 const img=new Image(),url=URL.createObjectURL(file);
 try{
  img.src=url;
  await img.decode();
  const box=clampPageCrop(rect,img);
  const sx=Math.max(0,Math.round(box.x*img.naturalWidth));
  const sy=Math.max(0,Math.round(box.y*img.naturalHeight));
  const sw=Math.max(1,Math.min(img.naturalWidth-sx,Math.round(box.w*img.naturalWidth)));
  const sh=Math.max(1,Math.min(img.naturalHeight-sy,Math.round(box.h*img.naturalHeight)));
  const canvas=document.createElement('canvas');
  canvas.width=sw;canvas.height=sh;
  try{
   const ctx=canvas.getContext('2d');
   ctx.imageSmoothingEnabled=true;
   ctx.imageSmoothingQuality='high';
   ctx.fillStyle='#fff';
   ctx.fillRect(0,0,sw,sh);
   ctx.drawImage(img,sx,sy,sw,sh,0,0,sw,sh);
   const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>{
    canvas.width=canvas.height=0;
    b?resolve(b):reject(Error('Could not crop this photo.'));
   },'image/jpeg',0.92));
   const name=String(file.name||'page').replace(/\.[^.]+$/,'')+'-crop.jpg';
   return new File([blob],name,{type:'image/jpeg'});
  }finally{canvas.width=canvas.height=0;}
 }finally{
  URL.revokeObjectURL(url);
 }
}
function closePageCrop(){
 const dialog=$('page-crop-dialog');
 if(dialog?.open)dialog.close();
}
function bindPageCropOverlay(){
 const dialog=$('page-crop-dialog'),stage=$('page-crop-stage'),img=$('page-crop-image');
 if(!dialog||dialog.dataset.bound)return;
 dialog.dataset.bound='1';
 const handles=[...dialog.querySelectorAll('.page-crop-handle')];
 let drag=null;
 const point=e=>{
  const box=img.getBoundingClientRect();
  return {
   x:box.width? (e.clientX-box.left)/box.width : 0,
   y:box.height? (e.clientY-box.top)/box.height : 0
  };
 };
 for(const handle of handles){
  handle.addEventListener('pointerdown',e=>{
   if(!pageCropState)return;
   e.preventDefault();
   handle.setPointerCapture(e.pointerId);
   drag={id:e.pointerId,handle:handle.dataset.handle,start:point(e),rect:{...pageCropState.rect}};
  });
  handle.addEventListener('pointermove',e=>{
   if(!drag||drag.id!==e.pointerId)return;
   e.preventDefault();
   const now=point(e);
   const dx=now.x-drag.start.x,dy=now.y-drag.start.y;
   const r={...drag.rect};
   if(drag.handle.includes('w')){r.x=drag.rect.x+dx;r.w=drag.rect.w-dx;}
   if(drag.handle.includes('e')){r.w=drag.rect.w+dx;}
   if(drag.handle.includes('n')){r.y=drag.rect.y+dy;r.h=drag.rect.h-dy;}
   if(drag.handle.includes('s')){r.h=drag.rect.h+dy;}
   setPageCrop(r);
  });
  const end=e=>{
   if(drag&&drag.id===e.pointerId)drag=null;
  };
  handle.addEventListener('pointerup',end);
  handle.addEventListener('pointercancel',end);
  handle.addEventListener('keydown',e=>{
   const step=e.shiftKey?0.05:0.01;
   let dx=0,dy=0;
   if(e.key==='ArrowLeft')dx=-step;
   else if(e.key==='ArrowRight')dx=step;
   else if(e.key==='ArrowUp')dy=-step;
   else if(e.key==='ArrowDown')dy=step;
   else return;
   e.preventDefault();
   movePageCropHandle(handle.dataset.handle,dx,dy);
  });
 }
 for(const id of ['page-crop-left','page-crop-top','page-crop-right','page-crop-bottom']){
  $(id)?.addEventListener('input',applyInsetCrop);
  $(id)?.addEventListener('change',applyInsetCrop);
 }
 $('page-crop-cancel')?.addEventListener('click',()=>closePageCrop());
 $('page-crop-reset')?.addEventListener('click',()=>resetPageCrop());
 $('page-crop-apply')?.addEventListener('click',()=>applyPageCrop());
 dialog.addEventListener('cancel',e=>{e.preventDefault();closePageCrop();});
 dialog.addEventListener('close',()=>{
  const id=pageCropState?.returnId;
  if(pageCropState?.url)URL.revokeObjectURL(pageCropState.url);
  img?.removeAttribute('src');
  pageCropState=null;
  const btn=id&&document.querySelector('[data-crop-page="'+id+'"]');
  btn?.focus({preventScroll:true});
 });
 if(stage)stage.addEventListener('pointerdown',e=>{if(e.target===stage||e.target===img)e.preventDefault();});
 img?.addEventListener('load',()=>renderPageCrop());
}
async function openPageCrop(i){
 bindPageCropOverlay();
 const p=pages[i],dialog=$('page-crop-dialog'),img=$('page-crop-image'),title=$('page-crop-title');
 if(!p||!dialog||!img)return;
 const source=pageCropSource(p);
 if(pageCropState?.url)URL.revokeObjectURL(pageCropState.url);
 const url=URL.createObjectURL(source);
 pageCropState={index:i,returnId:p.id,url,rect:{x:0,y:0,w:1,h:1}};
 if(title)title.textContent='Crop page '+(i+1);
 img.src=url;
 try{await img.decode();}catch{}
 setPageCrop(p.cropBox||{x:0,y:0,w:1,h:1});
 if(dialog.showModal)dialog.showModal();
 title?.focus({preventScroll:true});
}
async function applyPageCrop(){
 if(!pageCropState||busy)return;
 const i=pageCropState.index,p=pages[i];
 if(!p){closePageCrop();return;}
 const source=pageCropSource(p);
 try{
  const file=await cropFileToJpeg(source,pageCropState.rect);
  const original=p.originalFile||p.file;
  const originalKey=p.originalKey||p.key;
  update(i,{
   file,originalFile:original,originalKey,key:uuid(),crop:[...whole],
   cropBox:{...pageCropState.rect},cropped:true,rotation:p.rotation
  },'Crop applied. Reset restores the original photo.');
  closePageCrop();
 }catch(e){setStatus(e.message||'Could not crop this photo.');}
}
function resetPageCrop(){
 if(!pageCropState)return;
 const i=pageCropState.index,p=pages[i];
 setPageCrop({x:0,y:0,w:1,h:1});
 if(!p)return;
 const original=p.originalFile;
 if(original&&p.cropped){
  update(i,{
   file:original,key:p.originalKey||p.key,crop:[...whole],cropBox:null,cropped:false,originalFile:original
  },'Original photo restored.');
  pageCropState.index=pages.findIndex(item=>item.id===p.id);
  if(pageCropState.index<0)pageCropState.index=i;
 }
}

async function drawPage(p,canvas,limit){
 const img=new Image(),url=URL.createObjectURL(p.file);
 try{
  img.src=url;
  await img.decode();
  const [x,y,w,h]=p.crop,iw=img.naturalWidth,ih=img.naturalHeight;
  const scale=Math.min(1,limit/Math.max(iw*w,ih*h));
  const width=Math.max(1,Math.round(iw*w*scale)),height=Math.max(1,Math.round(ih*h*scale));
  canvas.width=p.rotation%180?height:width;
  canvas.height=p.rotation%180?width:height;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.translate(canvas.width/2,canvas.height/2);
  ctx.rotate(p.rotation*Math.PI/180);
  ctx.drawImage(img,x*iw,y*ih,w*iw,h*ih,-width/2,-height/2,width,height);
  return ctx;
 }finally{URL.revokeObjectURL(url);}
}
// Mark ambiguous OCR results in the draft instead of silently fixing quantities.
function markPrint(text){
 return text.split(/\r?\n/).map(line=>line.trim()
  .replace(/^[Il1]ngredients\s*:?$/i,'Ingredients')
  .replace(/^[Il1]nstructions\s*:?$/i,'Instructions')
  .replace(/^([lI]|[0-9lI]{2,5})(?=\s*(?:cups?|tbsp|tsp|teaspoons?|tablespoons?|oz|lb|pounds?|eggs?)\b)/i,
   amount=>/^[lI]$|[lI]|\d[1][2348]$|^[123][248]$/i.test(amount)?'[check '+amount+']':amount)
 ).join('\n');
}
function clearPrint(text){
 const chars=text.replace(/\s/g,'');
 const count=pattern=>(chars.match(pattern)||[]).length;
 if(!chars.length||count(/[_�]/g)>chars.length*.012||count(/[\p{L}\d]/gu)<chars.length*.66)return false;
 const mixed=text.match(/\p{L}\d+\p{L}/gu)||[];
 return mixed.length<Math.max(2,text.length/170);
}
async function printedText(p){
 const canvas=document.createElement('canvas');
 const ctx=await drawPage(p,canvas,1900);
 const page=ctx.getImageData(0,0,canvas.width,canvas.height);
 canvas.width=canvas.height=1;
 const worker=new Worker('printed-reader.js?v=2');
 let timer;
 try{
  return await new Promise((resolve,reject)=>{
   timer=setTimeout(()=>reject(Error('Reading timed out. Try a smaller photo or paste the text.')),45000);
   worker.onerror=()=>reject(Error('Print reader unavailable. Paste the text instead.'));
   worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.text);
   worker.postMessage(page,[page.data.buffer]);
  });
 }finally{clearTimeout(timer);worker.terminate();}
}

function splitText(text){
 const rows=lines(text),out={title:'',yield:'',ingredients:[],instructions:[],notes:[]};
 let section=null;
 for(const row of rows){
  if(/^(?:.+\s+\/\s+)?recipe collection$/i.test(row))continue;
  if(/^ingredients\s*:?$/i.test(row)){section='ingredients';continue;}
  if(/^(instructions|directions|method|preparation|steps)\s*:?$/i.test(row)){section='instructions';continue;}
  if(/^(notes|tips|serving suggestions)\s*:?$/i.test(row)){section='notes';continue;}
  if(/^nutrition\s*:?$/i.test(row)){section=null;continue;}
  if(!section&&/^(serves|yield|makes)\b/i.test(row)){
   const [amount,...info]=row.split(/\s*\|\s*/);
   out.yield=amount;
   if(info.length)out.notes.push(info.join(' | '));
   continue;
  }
  if(section)out[section].push(row);
  else if(!out.title)out.title=row;
 }
 return out;
}

// One recoverable working copy per account. Legacy review events stay append-only.
const workingKey='capture-in-progress';
let pendingLocal=Promise.resolve(),editNumber=0,queued=false;
function persist(){
 // Queue deletion behind pending edits. Reopening or submitting a verified draft
 // must not put its originals back on a shared device.
 if(family?.signedOut)return Promise.resolve(false);
 const snapshot=family?.captures&&draft.saved?null:{draft:structuredClone(draft),values:fields(draftFields),pages,historyPages:historyPages.slice(),queued};
 const save=async()=>{
  try{
   if(family?.signedOut)return false;
   await RecipeSources.storage(workingKey,snapshot,true);
   $('quota').hidden=true;
   return true;
  }catch{
   if(family?.signedOut)return false;
   if(snapshot===null)alert('Saved on the server. Local cleanup failed. Clear site data before sharing this device.');
   else $('quota').hidden=false;
   return false;
  }
 };
 pendingLocal=pendingLocal.then(save,save);
 return pendingLocal;
}
function changed(){
 const number=++editNumber;
 draft.saved=false;
 queued=false;
 $('queue').disabled=false;
 result('');
 status('Saving on this device...');
 // Drop superseded keystrokes while a previous transaction is still writing.
 pendingLocal.then(()=>number===editNumber&&persist()).then(ok=>{
  if(number===editNumber&&!busy)status(ok?'On this device':'Unsaved - download a copy');
 });
}
function restoreValues(values){
 for(const k of draftFields)$(k).value=values[k]??(k==='type'?'printed':'');
 if(family)$('contributor').value=family.name;
}

// Reader results are untrusted suggestions. Show them; never fill or approve without the owner.
let readerSuggestions=null;
const FRACTION_GLYPHS=/[\u00bc-\u00be\u2150-\u215e]/;
const QUANTITY_UNIT=/^(?:cups?|c|tbsp|tbs|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?|g|kg|ml|l|liters?|litres?|pints?|quarts?|gallons?|sticks?|cans?|packages?|pkgs?|cloves?|eggs?|slices?)$/i;
const DIRECTION_VERB=/^(?:bake|mix|stir|cook|preheat|add|combine|whisk|heat|pour|serve|knead|fold|beat|place|put|let|remove|cool|boil|simmer|chop|cut|season|blend|roll|spread|cream|sift|grease|cover|drain|melt|bring|reduce|transfer|refrigerate|chill|slice|dice|sprinkle|toss|brush|set|turn|shape|drop|press|fry|roast|grill|mash|peel|wash|rinse|divide|spoon|top|garnish|store|keep|allow|repeat|continue|using|in a)\b/i;
function readerText(e){return typeof e.raw==='string'?e.raw.trim():'';}
function startsWithAmount(text){return /^(?:\d|[\u00bc-\u00be\u2150-\u215e]|[lI|](?=\s))/.test(text);}
// A numbered line ("1. Preheat", "2) Into the oven") is a step, unless the text after the number
// looks like an ingredient: it starts with a unit ("2) cups flour"), or it is a short phrase of at
// most three words with no direction verb, comma or leading preposition ("12) eggs", "3. apples").
// Numbered steps without a listed verb go to Directions again (#113 F1), and numbered ingredient
// lists stay in Ingredients (#105).
const STEP_LEAD_WORD=/^(?:in|into|on|onto|at|for|with|until|over|to|from|after|before|when|while|then|once|if|by|under)\b/i;
function numberedStep(text){
 const m=/^\d+[.)]\s+(\p{L}.*)$/u.exec(text);
 if(!m)return false;
 const rest=m[1].trim();
 if(DIRECTION_VERB.test(rest))return true;
 const words=rest.split(/\s+/);
 if(QUANTITY_UNIT.test(words[0].replace(/[^\p{L}]/gu,'')))return false;
 const shortPhrase=words.length<=3&&!/[,;:]/.test(rest)&&!STEP_LEAD_WORD.test(rest);
 return !shortPhrase;
}
const isYieldLine=text=>/^(serves|yield|makes)\b/i.test(text);
// For a yield line after the directions (#113 F2), "Serves" or "Makes" must be followed by an amount,
// so a direction sentence such as "Makes a lovely gift for friends" is not taken as the yield (#119 N4).
// The owner kept that narrower rule and widened the amount list (Dec 16, 2026): enough, several,
// plenty, many, lots, a leading ~, number words above twelve, and the serving phrases
// "a family" and "the whole family". "Yield" lines are taken as before.
const YIELD_AMOUNT=/^(?:yield\b|(?:serves|makes)\s*:?\s*(?:about\s+|approx\.?\s+)?(?:~\s*)?(?:\d|[\u00bc-\u00be\u2150-\u215e]|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b|eleven\b|twelve\b|thirteen\b|fourteen\b|fifteen\b|sixteen\b|seventeen\b|eighteen\b|nineteen\b|twenty\b|thirty\b|forty\b|fifty\b|sixty\b|seventy\b|eighty\b|ninety\b|hundred\b|enough\b|several\b|plenty\b|many\b|lots\b|a\s+(?:dozen|couple|family)\b|the\s+whole\s+family\b))/i;
const isLateYieldLine=text=>isYieldLine(text)&&YIELD_AMOUNT.test(text.trim());
// #113 F3: a first line is a cooking instruction, not a title, when it is a numbered step or
// when it starts with a listed direction verb and then looks like a command: it ends a sentence,
// it is only the verb, or the next word is an instruction tail ("Mix well", "Stir until smooth",
// "Cool on rack", "Preheat oven to 350."). A verb-starting recipe name stays a title
// ("Bake Sale Brownies", "Drop Biscuits"). A trailing period alone does not disqualify a title
// ("Grandma's Pie.").
const INSTRUCTION_TAIL=/^(?:well|thoroughly|together|gently|slowly|completely|evenly|lightly|briefly|warm|cold|hot|until|at|in|into|on|onto|with|for|over|from|to|the|a|an|oven)\b/i;
function looksLikeInstruction(text){
 if(numberedStep(text))return true;
 if(!DIRECTION_VERB.test(text))return false;
 if(/[.!?]$/.test(text))return true;
 const rest=text.replace(DIRECTION_VERB,'').trim();
 return !rest||INSTRUCTION_TAIL.test(rest);
}
function readerFlags(e,text){
 const flags=[];
 if(e.struck===true)flags.push('Crossed out on the card, not filled in');
 if(e.abstain===true)flags.push('Reader could not read this line');
 if(e.uncertain===true)flags.push('Reader marked this line uncertain');
 if(typeof e.reason==='string'&&e.reason.trim())flags.push('Reader note: '+e.reason.trim());
 if(typeof e.confidence==='number'&&Number.isFinite(e.confidence)&&e.confidence<0.8)flags.push('Low reader confidence ('+Math.round(e.confidence*100)+'%)');
 if(/\d\s*\/\s*\d/.test(text)||FRACTION_GLYPHS.test(text))flags.push('Check the fraction');
 const tokens=text.split(/\s+/);
 tokens.forEach((token,i)=>{
  const t=token.replace(/^[([]+|[)\].,;:]+$/g,'');
  const quantity=i===0||QUANTITY_UNIT.test((tokens[i+1]||'').replace(/[^\p{L}]/gu,''));
  if(!quantity||!t)return;
  if(/^[lI|]$/.test(t)||(/^[\dlI|\/.,-]+$/.test(t)&&/[lI|]/.test(t)))flags.push('Amount "'+token+'" may be misread');
 });
 if(/\p{L}\d+\p{L}/u.test(text))flags.push('Letters and digits are mixed');
 return [...new Set(flags)];
}
function readerLines(job){
 const result=job&&job.state==='done'?job.result:null;
 if(!result||typeof result!=='object'||!Array.isArray(result.evidence))return null;
 const order=(Array.isArray(result.pages)?result.pages:[]).map(p=>p&&p.pageId);
 return result.evidence.filter(e=>e&&typeof e==='object').map((e,index)=>{
  const text=readerText(e);
  const n=order.indexOf(e.pageId);
  return {e,index,text,page:n>=0?n+1:null,flags:readerFlags(e,text)};
 });
}
function boxLabel(box){
 if(!Array.isArray(box)||box.length!==4||!box.every(v=>typeof v==='number'&&Number.isFinite(v)))return 'box not recorded';
 const pct=v=>Math.round(v*1000)/10;
 return 'box '+pct(box[0])+'%, '+pct(box[1])+'% (width '+pct(box[2])+'%, height '+pct(box[3])+'%)';
}
// Say when the private vision reader did not take part, so it does not look like a failure (#92).
function visionReaderNote(job){
 const result=job&&job.state==='done'?job.result:null;
 if(!result||typeof result!=='object'||!Array.isArray(result.engines))return '';
 const names=result.engines.map(e=>e&&typeof e==='object'?e.name:null);
 const visionFailed=result.engines.some(e=>e&&typeof e==='object'&&e.name==='ollama'&&e.failed===true);
 if(visionFailed)return 'The private vision reader stopped during this read, so some lines were read by the text reader only. Check every line against the original.';
 if(!names.includes('paddleocr')||names.includes('ollama'))return '';
 return 'The private vision reader did not take part in this read. Only the text reader ran, for example because Ollama or the vision model is not available on the desktop.';
}
function showVisionNote(job){
 const root=$('reader-suggestions');
 if(!root)return;
 let note=$('reader-vision-note');
 const text=visionReaderNote(job);
 if(!note){
  if(!text)return;
  note=element('p','');
  note.id='reader-vision-note';
  note.className='reader-vision-note';
  root.insertBefore(note,root.children[1]||null);
 }
 note.textContent=text;
 note.hidden=!text;
}
function hideReaderSuggestions(){
 readerSuggestions=null;
 if($('reader-vision-note'))$('reader-vision-note').hidden=true;
 const root=$('reader-suggestions');
 if(root){
  root.hidden=true;$('reader-suggestions-list').replaceChildren();
  for(const id of ['reader-progress','reader-retake','scan-progress'])if($(id))$(id).hidden=true;
 }
}
// Page-level retake reasons, in plain words (#92).
const RETAKE_REASONS={
 shadow:'shadow on the page',
 blur:'the photo is blurry',
 unreadable:'the reader could not read most of the lines',
 no_text_found:'no text was found'
};
function retakePages(job){
 const result=job&&job.state==='done'?job.result:null;
 if(!result||typeof result!=='object'||!Array.isArray(result.pages))return [];
 return result.pages.map((p,index)=>{
  const at=p&&typeof p==='object'?pages.findIndex(pg=>pg.id===p.pageId):-1;
  return {p,index:at>=0?at:index,found:at>=0};
 }).filter(({p})=>p&&typeof p==='object'&&p.status==='retake');
}
function retakeMessage(found,total){
 return found.map(({p,index})=>{
  const codes=typeof p.reason==='string'?p.reason.split(',').map(r=>r.trim()).filter(Boolean):[];
  const words=[...new Set(codes.map(c=>RETAKE_REASONS[c]||'the photo was hard to read'))];
  const why=words.length?words.join(', and '):'the reader could not read it well enough';
  return (pages.length>1||total>1?'Page '+(index+1)+' needs':'This photo needs')+' a retake: '+why+'.';
 }).join(' ')+' Take the photo again in even light, with the page flat and the writing in focus.';
}
let retakeTarget=0;
if($('reader-retake-action')?.addEventListener)$('reader-retake-action').addEventListener('click',()=>{
 const input=document.querySelector('#pages input[data-retake="'+retakeTarget+'"]')||document.querySelector('#pages input[data-retake]');
 if(!input){$('camera').scrollIntoView({block:'center'});return;}
 input.closest('details')?.setAttribute('open','');
 input.closest('figure')?.scrollIntoView({block:'center'});
 input.click();
});
// Reading progress from the saved job status (#92). The browser only reads the draft; it never starts the reader.
const READER_PROGRESS={
 queued:'Queued for the reader. This page updates by itself when reading starts.',
 leased:'Reading now. This page updates by itself when the reader is done.'
};
let readerPoll=null,readerPollId=null,readerPollTick=null,readerPollWait=2000;
if(document.addEventListener)document.addEventListener('visibilitychange',()=>{
 if(document.hidden||!readerPoll||!readerPollTick)return;
 clearTimeout(readerPoll);readerPoll=null;
 readerPollTick();
});
if(globalThis.addEventListener)globalThis.addEventListener('pagehide',()=>stopReaderPoll());
function stopReaderPoll(){
 if(readerPoll)clearTimeout(readerPoll);
 readerPoll=null;readerPollId=null;readerPollTick=null;readerPollWait=2000;
}
function progressView(job){
 return globalThis.ScanProgress?ScanProgress.view(job):null;
}
function ensureProgressPanel(){
 const root=$('reader-suggestions');
 if(!root)return null;
 let panel=$('scan-progress');
 if(panel)return panel;
 panel=element('div','');
 panel.id='scan-progress';
 panel.className='scan-progress';
 panel.hidden=true;
 const bar=element('div','');
 bar.className='scan-progress-track';
 bar.setAttribute('role','progressbar');
 bar.setAttribute('aria-valuemin','0');
 bar.setAttribute('aria-valuemax','100');
 const fill=element('span','');
 fill.className='scan-progress-fill';
 fill.id='scan-progress-fill';
 bar.append(fill);
 const stage=element('p','');
 stage.id='scan-progress-stage';
 stage.className='scan-progress-stage';
 const line=element('p','');
 line.id='scan-progress-status';
 line.className='scan-progress-status';
 const review=element('a','Review recipe');
 review.id='scan-progress-review';
 review.className='button primary';
 review.href='review.html';
 review.hidden=true;
 panel.append(bar,stage,line,review);
 root.insertBefore(panel,$('reader-progress'));
 return panel;
}
function showReaderProgress(job){
 if(job&&$('scan-tracker')&&globalThis.ScanProgress){
  refreshTracker(job,{uploaded:true});
  if($('screen-process')&&(job.state==='queued'||job.state==='leased'||job.state==='done'||job.state==='manual'))showScreen('process');
 }
 const root=$('reader-suggestions'),line=$('reader-progress');
 if(!root||!line)return;
 const view=progressView(job);
 const text=job&&READER_PROGRESS[job.state];
 const panel=ensureProgressPanel();
 if(!text&&!(view&&(view.ready||view.failed))){
  line.hidden=true;
  if(panel)panel.hidden=true;
  return;
 }
 if(text){line.textContent=text;line.hidden=false;}
 else line.hidden=true;
 if(panel&&view){
  panel.hidden=false;
  $('scan-progress-stage').textContent=view.stageLabel;
  $('scan-progress-status').textContent=view.availability;
  const fill=$('scan-progress-fill');
  fill.style.width=view.progressPct+'%';
  panel.querySelector('.scan-progress-track').setAttribute('aria-valuenow',String(view.progressPct));
  panel.querySelector('.scan-progress-track').setAttribute('aria-valuetext',view.stageLabel);
  $('scan-progress-review').hidden=!view.review;
 }else if(panel)panel.hidden=true;
 if(!readerSuggestions){
  $('reader-retake').hidden=true;
  $('reader-suggestions-note').hidden=true;
  $('reader-lines-details').hidden=true;
  $('use-reader-suggestions').hidden=true;
  root.hidden=false;
 }
}
function watchReader(id,job){
 stopReaderPoll();
 const view=progressView(job);
 if(!api||!id||!job||!(job.state in READER_PROGRESS||view&&(view.ready||view.failed))){showReaderProgress(job&&(view&&(view.ready||view.failed))?job:null);return;}
 showReaderProgress(job);
 const reviewLink=$('scan-progress-review');
 if(reviewLink)reviewLink.href=id?'review.html?capture='+encodeURIComponent(id):'review.html';
 if(!(job.state in READER_PROGRESS))return;
 readerPollId=id;
 const started=Date.now();
 const tick=async()=>{
  readerPoll=null;
  if(readerPollId!==id||draft.id!==id)return;
  // Pause while the tab is hidden; visibilitychange checks again when it is shown.
  if(document.hidden){if(Date.now()-started<15*60*1000)readerPoll=setTimeout(tick,readerPollWait);return;}
  let current;
  try{current=await api.read(id);}catch{current=null;}
  if(readerPollId!==id||draft.id!==id)return;
  if(current&&current.version!==draft.version){stopReaderPoll();showReaderProgress(null);return;}
  const next=current?current.job:null;
  if(next&&!(next.state in READER_PROGRESS)){
   stopReaderPoll();
   showReaderProgress(next);
   status(describe(next));
   showReaderSuggestions(next);
   result(describe(next)+'. Private draft only.');
   return;
  }
  if(next){
   showReaderProgress(next);
   // Don't overwrite another message (for example a save error) the user may be reading.
   if(/- (Queued for the reader|Reading|Waiting for reader)$/.test($('sync-status').textContent))status(describe(next));
  }
  readerPollWait=Math.min(8000,Math.round(readerPollWait*1.4));
  // Keep checking for up to 15 minutes, then leave the last status in place.
  if(Date.now()-started<15*60*1000)readerPoll=setTimeout(tick,readerPollWait);
 };
 readerPollTick=tick;
 readerPoll=setTimeout(tick,readerPollWait);
}
function showReaderSuggestions(job){
 const root=$('reader-suggestions');
 if(!root)return;
 const lines=readerLines(job);
 if(!lines){hideReaderSuggestions();return;}
 readerSuggestions=lines;
 showVisionNote(job);
 showReaderProgress(job&&job.state==='done'?job:null);
 applyReaderFields(job);
 const found=retakePages(job);
 const details=$('reader-lines-details'),retakeBox=$('reader-retake');
 if(found.length){
  retakeTarget=found[0].index;
  $('reader-retake-message').textContent=retakeMessage(found,job.result.pages.length);
  retakeBox.hidden=false;
  details.hidden=false;details.open=false;
  details.querySelector('summary').textContent='Details: reader lines ('+lines.length+')';
 }else{
  retakeBox.hidden=true;
  details.hidden=false;details.open=true;
  details.querySelector('summary').textContent='Reader lines';
 }
 $('reader-suggestions-note').hidden=false;
 $('use-reader-suggestions').hidden=false;
 const list=$('reader-suggestions-list');
 list.replaceChildren();
 for(const line of lines){
  const li=element('li','');
  li.className=line.flags.length?'reader-line reader-line-flagged':'reader-line';
  const text=element('span',line.text||'(no text: the reader could not read this line)');
  text.className='reader-text';
  li.append(text);
  const where=element('span',(line.page?'Page '+line.page:'Page '+String(line.e.pageId??'?'))+', '+boxLabel(line.e.box));
  where.className='reader-where';
  li.append(where);
  for(const flag of line.flags){const f=element('span',flag);f.className='reader-flag';li.append(f);}
  list.append(li);
 }
 if(!lines.length)list.append(element('li','The reader returned no lines. Type the recipe from the original.'));
 root.hidden=false;
}
// Heading path: keep splitText's yield, and put every line splitText leaves out into notes,
// so the fill never loses text (#77 note 2). Headings themselves are not content.
function readerHeadingFields(rows){
 const p=splitText(rows.join('\n'));
 const notes=[...p.notes];
 const placed=new Map();
 const count=t=>placed.set(t,(placed.get(t)||0)+1);
 if(p.title)count(p.title);
 if(p.yield)count(p.yield);
 for(const k of ['ingredients','instructions','notes'])for(const t of p[k])count(t);
 let section=null;
 for(const row of rows){
  if(/^(?:.+\s+\/\s+)?recipe collection$/i.test(row))continue;
  if(/^ingredients\s*:?$/i.test(row)){section='ingredients';continue;}
  if(/^(instructions|directions|method|preparation|steps)\s*:?$/i.test(row)){section='instructions';continue;}
  if(/^(notes|tips|serving suggestions)\s*:?$/i.test(row)){section='notes';continue;}
  if(/^nutrition\s*:?$/i.test(row)){section=null;continue;}
  if(!section&&/^(serves|yield|makes)\b/i.test(row)){
   // splitText keeps the part before " | " as the yield and the rest as notes.
   const [amount,...info]=row.split(/\s*\|\s*/);
   if(placed.get(amount)){placed.set(amount,placed.get(amount)-1);continue;}
  }
  if(placed.get(row)){placed.set(row,placed.get(row)-1);continue;}
  notes.push(row);
 }
 return {title:p.title,yield:p.yield,ingredients:p.ingredients,instructions:p.instructions,notes};
}
function readerFields(lines){
 const rows=lines.filter(l=>l.text&&!l.e.struck).map(l=>markPrint(l.text));
 if(rows.some(r=>/^ingredients\s*:?$/i.test(r)))return readerHeadingFields(rows);
 const fields={title:'',yield:'',ingredients:[],instructions:[],notes:[]};
 let section='ingredients';
 // #77 note 4, with the #113 F3 title edges: the first line is the title when it does not start
 // with an amount and does not look like a cooking instruction, even if it starts with a verb
 // ("Bake Sale Brownies") or ends in a period ("Grandma's Pie."). A first line such as "Mix well"
 // is a direction, so a card with no title keeps an empty title. Yield lines before it are skipped,
 // so a leading "Serves 4" does not take the title's place (#105).
 const titleAt=rows.findIndex(r=>!isYieldLine(r));
 // When the card opens with an instruction and no title, keep amount lines in Ingredients until
 // a later direction appears after those ingredients. Otherwise sticky Directions would swallow
 // "2 cups flour" after a leading "Mix well".
 let collectIngredientsFirst=false;
 rows.forEach((row,i)=>{
  if(/^(instructions|directions|method|preparation|steps)\s*:?$/i.test(row)){section='instructions';return;}
  if(/^(notes|tips)\s*:?$/i.test(row)){section='notes';return;}
  // A yield line goes to Yield before the sticky Directions rule, so "Serves 4" after the
  // directions is not filed as a direction (#113 F2). Lines after a Notes heading stay notes.
  if(section==='instructions'&&!fields.yield&&isLateYieldLine(row)){fields.yield=row;return;}
  if(section==='ingredients'&&!fields.yield&&isYieldLine(row)){fields.yield=row;return;}
  if(i===titleAt&&!startsWithAmount(row)&&!looksLikeInstruction(row)){fields.title=row;return;}
  if(i===titleAt&&looksLikeInstruction(row))collectIngredientsFirst=true;
  if(collectIngredientsFirst&&startsWithAmount(row)&&!numberedStep(row)){fields.ingredients.push(row);return;}
  if(collectIngredientsFirst&&fields.ingredients.length)collectIngredientsFirst=false;
  // Once a line goes to Directions, later lines stay there until a Notes or Tips heading (#77 note 4).
  if(section==='ingredients'&&numberedStep(row)){fields.instructions.push(row);section='instructions';return;}
  if(section==='ingredients'&&!startsWithAmount(row)&&DIRECTION_VERB.test(row)){fields.instructions.push(row);section='instructions';return;}
  fields[section].push(row);
 });
 return fields;
}


function applyReaderFields(job){
 const recipe=job&&job.state==='done'?job.result&&job.result.recipe:null;
 if(recipe&&typeof recipe==='object'){
  if(recipe.title&&!value('title'))$('title').value=recipe.title;
  if(recipe.yield&&!value('yield'))$('yield').value=recipe.yield;
  if(Array.isArray(recipe.ingredients)&&recipe.ingredients.length&&!value('ingredients'))
   $('ingredients').value=recipe.ingredients.map(ing=>{
    const quantity=ing&&ing.quantity!=null?String(ing.quantity).trim():'';
    const unit=ing&&ing.unit!=null?String(ing.unit).trim():'';
    const item=ing&&ing.item?String(ing.item).trim():'';
    const composed=[quantity,unit,item].filter(Boolean).join(' ');
    const raw=ing&&ing.raw?String(ing.raw).trim():'';
    if(!raw)return composed;
    if(!composed)return raw;
    const lower=raw.toLowerCase();
    const hasQuantity=!quantity||lower.includes(quantity.toLowerCase());
    const hasItem=!item||lower.includes(item.toLowerCase());
    if(hasQuantity&&hasItem)return raw;
    return composed||raw;
   }).filter(Boolean).join('\n');
  if(Array.isArray(recipe.steps)&&recipe.steps.length&&!value('instructions'))
   $('instructions').value=recipe.steps.join('\n');
  return;
 }
 const linesReady=readerLines(job);
 if(!linesReady)return;
 const p=readerFields(linesReady);
 if(p.title&&!value('title'))$('title').value=p.title;
 if(p.yield&&!value('yield'))$('yield').value=p.yield;
 if(p.ingredients.length&&!value('ingredients'))$('ingredients').value=p.ingredients.join('\n');
 if(p.instructions.length&&!value('instructions'))$('instructions').value=p.instructions.join('\n');
 if(p.notes.length&&!value('notes'))$('notes').value=p.notes.join('\n');
}
if($('use-reader-suggestions')?.addEventListener)$('use-reader-suggestions').addEventListener('click',()=>{
 if(!readerSuggestions||busy)return;
 const p=readerFields(readerSuggestions);
 const next={title:p.title,yield:p.yield,ingredients:p.ingredients.join('\n'),instructions:p.instructions.join('\n'),notes:p.notes.join('\n')};
 const changes=Object.keys(next).filter(k=>next[k]);
 if(!changes.length){setStatus('The reader suggestions have no text to fill in.');return;}
 const replacing=changes.some(id=>value(id)&&next[id]!==value(id));
 if(!confirm(replacing?'Replace the currently entered fields with suggestions from the source?':'Fill the recipe fields with the reader suggestions? Check amounts and fractions against the original.')){
  setStatus('Your text is unchanged.');return;
 }
 for(const id of changes)$(id).value=next[id];
 changed();
 setStatus('Reader suggestions filled in. Check them against the original, especially amounts and fractions.');
});
if($('split'))$('split').onclick=()=>{
 const raw=value('raw');
 if(!raw){$('raw')?.focus();return;}
 if(!clearPrint(raw)){setStatus('Too much unreadable text. Check the original before filling the recipe.');return;}
 const p=splitText(raw);
 const next={title:p.title,yield:p.yield,ingredients:p.ingredients.join('\n'),instructions:p.instructions.join('\n'),notes:p.notes.join('\n')};
 for(const id of Object.keys(next).filter(k=>next[k]))$(id).value=next[id];
 changed();
};
function checkAmounts(){
 if(/\[check /i.test(value('ingredients')+' '+value('instructions')))throw Error('Correct the amounts marked [check] in the recipe fields first.');
}
function recipe(){checkAmounts();if(!value('title')||!lines(value('ingredients')).length||!lines(value('instructions')).length)throw Error('Enter a recipe title, ingredients and directions before exporting.');const note=lines(value('notes'));note.push('Unreviewed browser transcription or manual entry; verify all quantities, source and directions.');if(value('contributor'))note.push('Submitted by: '+value('contributor'));if(pages.length)note.push(pages.length+' original file(s) selected; attach or share separately. Original archive location not yet verified.');return {schema_version:1,id:slug(value('title')),title:value('title'),status:'draft',visibility:'private',yield:value('yield')||null,ingredients:lines(value('ingredients')).map(text=>({text})),instructions:lines(value('instructions')).map(text=>({text})),source:{type:value('type'),attribution:value('source')||null,reference:null,original_images:[],captured_on:new Date().toISOString().slice(0,10)},family_story:value('story')||null,family_source:value('family')||null,review_notes:note};}
function jsonFile(r){return new File([JSON.stringify(r,null,2)+'\n'],r.id+'.json',{type:'application/json'});}
function download(f){const a=document.createElement('a'),u=URL.createObjectURL(f);a.href=u;a.download=f.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);}
function doAction(fn){return async()=>{try{await fn();}catch(e){if(e.name!=='AbortError')result(e.message||String(e));}};}
function makeIntakeEvent(fields,id,at,eventId){
 const after={title:fields.title,yield:fields.yield,attribution:fields.source,family:fields.family,ingredients:fields.ingredients,directions:fields.instructions,notes:fields.notes,story:fields.story,answers:'[]',state:'pending'};
 return {id:eventId,recipeId:id,actor:fields.contributor,at,created:true,previous:null,before:null,after,source:{type:fields.type,rawText:fields.raw,photoCount:fields.photoCount,photosArchived:false,localFiles:fields.localFiles||0}};
}
async function saveLocalReview(){
 if(busy)throw Error('Wait until the files are ready.');
 if(!value('title')){
  const p=splitText(value('raw'));
  if(p.title)$('title').value=p.title;
  if(p.yield)$('yield').value=p.yield;
  if(p.ingredients.length)$('ingredients').value=p.ingredients.join('\n');
  if(p.instructions.length)$('instructions').value=p.instructions.join('\n');
 }
 if(!value('contributor'))$('contributor').value=family?.name||'Family cook';
 if(!value('title')||!value('contributor'))throw Error('Please add the recipe name.');
 const fields=Object.fromEntries(['title','yield','source','family','ingredients','instructions','notes','story','contributor','type','raw'].map(k=>[k,value(k)]));
 fields.photoCount=pages.filter(p=>!p.kind||p.file.type.startsWith('image/')).length;
 const originals=unique(pages);
 fields.localFiles=originals.length;
 const id='local-'+crypto.randomUUID(),event=makeIntakeEvent(fields,id,new Date().toISOString(),crypto.randomUUID());
 const unlock=lock();
 let stored=false;
 try{
  if(originals.length){
   try{await RecipeSources.storage(id,originals);stored=true;}
   catch{throw Error('Originals could not be saved. Keep this tab open and download or share the draft.');}
  }
  const saved=JSON.parse(localStorage.getItem((globalThis.FamilyKitchen?.key('hcf-review-v1')??'hcf-review-v1'))||'{}');
  if(!saved||!Array.isArray(saved.events||[]))throw Error('Could not open reviews.');
  if(globalThis.FamilyKitchen)await FamilyKitchen.contribute(event);
  localStorage.setItem((globalThis.FamilyKitchen?.key('hcf-review-v1')??'hcf-review-v1'),JSON.stringify({...saved,name:fields.contributor,events:[...(saved.events||[]),event]}));
 }catch(e){
  if($('queue'))$('queue').disabled=false;
  if(stored)await RecipeSources.storage(id,null);
  throw e;
 }finally{unlock();}
 queued=true;
 if($('queue'))$('queue').disabled=true;
 await persist();
 result('Saved to your review list.');
}
if($('queue'))$('queue').onclick=doAction(async()=>{
 if(family?.captures)return saveCapture(true);
 return saveLocalReview();
});
function describe(job){
 if(!job)return 'Saved on server';
 if(job.state==='done')return 'Saved on server - Needs review';
 if(job.state==='manual')return 'Saved on server - Type manually or retry the reader';
 if(job.state==='leased')return 'Saved on server - Reading';
 if(job.state==='queued')return 'Saved on server - Queued for the reader';
 return 'Saved on server - Waiting for reader';
}
function manifest(){
 return {
  version:draft.version,text:$('raw')?.value||'',fields:fields(fieldNames),
  pages:pages.map(({id,key,index,side,rotation,crop,supersedes})=>({
   id,sourceId:draft.uploads[key].id,index,side,rotation,crop,supersedes
  }))
 };
}
function matches(server,local){
 return server.text===local.text&&
  fieldNames.every(k=>(server.fields?.[k]??'')===(local.fields[k]??''))&&
  server.pages.length===local.pages.length&&local.pages.every((p,i)=>
   Object.keys(p).every(k=>JSON.stringify(p[k])===JSON.stringify(server.pages[i][k])))&&
  unique(pages).every(p=>server.sources.some(s=>s.id===draft.uploads[p.key].id&&s.sha256===draft.uploads[p.key].sha256));
}
async function refreshTracker(job,extra={}){
 const root=$('scan-tracker');
 if(!root||!globalThis.ScanProgress)return;
 let counts={waiting:0,active:0,readyForReview:0,completed:0};
 try{if(api?.counts)counts=await api.counts();}catch{}
 const previewPage=pages[Math.max(0,(job&&job.page||1)-1)]||pages[0];
 ScanProgress.mount(root,{
  job,counts,uploaded:extra.uploaded!==false,captureId:draft.id,showAddAnother:!!draft.saved,
  preview:previewPage&&previewPage.file,pages:pages.map(p=>({id:p.id,sourceId:draft.uploads[p.key]&&draft.uploads[p.key].id})),
  title:value('title')||undefined,
  onRetry:()=>retryReader(),
  onAddAnother:()=>startAnother(),
  onBatch:async drawer=>{
   try{
    const rows=api?.list?await api.list():[];
    ScanProgress.fillBatch(drawer,rows);
   }catch{ScanProgress.fillBatch(drawer,[]);}
  },
  ...extra
 });
}
async function retryReader(){
 if(!api||!draft.id)return;
 try{
  const current=await api.read(draft.id);
  const job=await api.submit(draft.id,current.version,true);
  status(describe(job));
  await refreshTracker(job);
  watchReader(draft.id,job);
 }catch(e){status('Could not retry. '+e.message);}
}
async function saveCapture(read=false){
 if(busy)return false;
 if(!api){status('Private save unavailable. Reload when connected.');return false;}
 if(!pages.length&&!['raw',...fieldNames.filter(k=>k!=='type')].some(k=>value(k))){
  status('Add a page or type some text first.');return false;
 }
 if(family?.name&&$('contributor'))$('contributor').value=family.name;
 draft.saved=false;
 const unlock=lock();
 ++editNumber;
 status('Uploading...');
 result('Uploading...');
 showScreen('process');
 if($('add-another-recipe'))$('add-another-recipe').hidden=true;
 await refreshTracker(null,{uploaded:false});
 try{
  await persist();
  if(!draft.id){
   const created=await api.create(draft.clientId);
   draft.id=created.id;
   draft.version=1;
   await persist();
  }
  for(const p of unique(pages)){
   if(!draft.uploads[p.key]){
    draft.uploads[p.key]=await api.upload(draft.id,p.key,p.file);
    await persist();
   }
  }
  const local=manifest();
  let current=await api.read(draft.id);
  if(!matches(current,local)){
   if(current.version!==draft.version)throw Object.assign(Error('A newer edit exists. Save a separate draft to keep both.'),{status:409});
   current=await api.save(draft.id,local);
  }
  if(!matches(current,local))throw Error('Could not verify the saved pages.');
  draft.version=current.version;
  draft.saved=true;
  if($('retry-copy'))$('retry-copy').hidden=true;
  await persist();
  const job=read&&pages.length?await api.submit(draft.id,current.version,true):current.job;
  status(describe(job));
  showReaderSuggestions(job);
  applyReaderFields(job);
  await refreshTracker(job,{uploaded:true});
  watchReader(draft.id,job);
  result(describe(job)+'. Private draft only.');
  if($('upload-failure'))$('upload-failure').hidden=true;
  if($('retry-upload'))$('retry-upload').hidden=true;
  if($('add-another-recipe'))$('add-another-recipe').hidden=false;
  return true;
 }catch(e){
  if(e.status===409&&$('retry-copy'))$('retry-copy').hidden=false;
  const local=await persist();
  const message=(draft.saved?'Last save on server':local?'On this device':'Unsaved')+' - Retry. '+e.message;
  status(message);result(message);
  if($('upload-failure')){
   $('upload-failure').hidden=false;
   $('upload-failure').textContent=!navigator.onLine?"Upload was interrupted. Your photos are still on this device.":"Couldn't upload yet. We'll retry when you're back online.";
  }
  await refreshTracker(null,{uploaded:false,uploadFailed:true,interrupted:!navigator.onLine});
  showScreen('process');
  if($('retry-upload'))$('retry-upload').hidden=false;
  if($('add-another-recipe'))$('add-another-recipe').hidden=true;
  return false;
 }finally{unlock();}
}
if($('save-capture'))$('save-capture').onclick=()=>saveCapture(false);
if($('read-later'))$('read-later').onclick=()=>saveCapture(true);
if($('process-recipe'))$('process-recipe').onclick=()=>processRecipe();
if($('retry-upload'))$('retry-upload').onclick=()=>processRecipe();
async function processRecipe(){
 if(family?.name&&$('contributor'))$('contributor').value=family.name;
 if(!value('contributor'))$('contributor').value=family?.name||'Family cook';
 if(value('raw')&&!value('title'))$('split')?.click();
 if(family?.captures)return saveCapture(true);
 try{
  await saveLocalReview();
  showScreen('process');
  await refreshTracker({state:'done',stage:'ready',flaggedCount:0},{uploaded:true,captureId:null});
 }catch(e){result(e.message||String(e));setStatus(e.message||String(e));}
}
if($('retry-copy'))$('retry-copy').onclick=()=>{
 if(!confirm('Keep the existing server version and save this as a new private draft?'))return;
 draft={clientId:uuid(),uploads:{}};
 saveCapture(true);
};
if($('resume'))$('resume').onclick=async()=>{
 if(busy||!api)return;
 try{
  const list=await api.list();
  $('drafts').replaceChildren();
  for(const d of list){
   $('drafts').append(new Option('Draft '+d.id.slice(0,6)+' - '+new Date(d.updated).toLocaleString()+' (v'+d.version+')',d.id));
  }
  $('archive').hidden=!list.length;
  if($('manual-panel'))$('manual-panel').hidden=false;
  if(list.length)$('drafts').focus();else setStatus('No saved server drafts yet.');
 }catch(e){setStatus('Could not open the list. '+e.message);}
};
if($('open-draft'))$('open-draft').onclick=async()=>{
 if(busy||!api)return;
 if(!draft.saved&&(pages.length||value('raw')||fieldNames.some(k=>k!=='type'&&value(k)))&&
    !confirm('Replace your working copy? Save or download unsaved changes first.'))return;
 const unlock=lock();
 status('Opening private draft...');
 try{
  const c=await api.read(value('drafts'));
  const uploads={},sources=new Map(),next=[];
  for(const s of c.sources)uploads[s.id]=s;
  const refs=c.pages.length||c.version!==1?c.pages:c.sources.map((s,index)=>({
   id:uuid(),sourceId:s.id,index:0,side:index?'unspecified':'front',crop:whole,rotation:0,supersedes:null
  }));
  for(const ref of refs){
   const key=ref.sourceId;
   if(!sources.has(key)){
    const file=await api.source(c.id,uploads[key]);
    const {kind,warnings=[]}=await RecipeSources.read(file);
    const check=file.type.startsWith('image/')?await CaptureQuality.inspect(file):{};
    sources.set(key,{file,originalFile:file,originalKey:key,kind,key,warnings:[...warnings,...(check.warnings||[])],detected:check.crop,noisy:check.noisy});
   }
   next.push({...sources.get(key),...ref});
  }
  draft={clientId:uuid(),id:c.id,version:c.version,uploads,saved:refs===c.pages};
  pages=next;historyPages=[];
  restoreValues({...c.fields,raw:c.text});
  if($('archive'))$('archive').hidden=true;
  if($('retry-copy'))$('retry-copy').hidden=true;
  ++editNumber;
  await persist();
  status(draft.saved?describe(c.job):'Originals recovered. Check page order and save.');
  if(draft.saved){
   showReaderSuggestions(c.job);
   applyReaderFields(c.job);
   watchReader(c.id,c.job);
   if(c.job&&(c.job.state==='queued'||c.job.state==='leased'||c.job.state==='done'||c.job.state==='manual')){
    showScreen('process');
    await refreshTracker(c.job,{uploaded:true});
   }
  }else{stopReaderPoll();hideReaderSuggestions();}
  result('');setStatus('');
 }catch(e){status('Could not open draft. Retry. '+e.message);}
 finally{unlock();renderPages();}
};
if($('backup'))$('backup').onclick=()=>download(jsonFile({id:'draft',...fields(draftFields),pages:pages.map(({file,originalFile,warnings,detected,...p})=>({...p,name:file.name}))}));
async function startAnother(){
 if(busy)return;
 if($('add-another-recipe'))$('add-another-recipe').hidden=true;
 draft={clientId:uuid(),uploads:{}};
 pages=[];historyPages=[];queued=false;
 stopReaderPoll();
 hideReaderSuggestions();
 restoreValues({contributor:family?.name||value('contributor')});
 renderPages();changed();
 showScreen('capture');
}
if($('new-recipe'))$('new-recipe').onclick=startAnother;
if($('add-another-recipe'))$('add-another-recipe').onclick=startAnother;
if($('clear'))$('clear').onclick=async()=>{
 if(busy||!confirm('Clear the working copy on this device? Saved server and review drafts stay intact.'))return;
 const unlock=lock();
 ++editNumber;
 try{
  await pendingLocal;
  await RecipeSources.storage(workingKey,null);
  pages=[];historyPages=[];queued=false;
  draft={clientId:uuid(),uploads:{}};
  restoreValues({});
  if($('quota'))$('quota').hidden=true;
  if($('retry-copy'))$('retry-copy').hidden=true;
  stopReaderPoll();
  hideReaderSuggestions();
  status('On this device');setStatus('');result('');
  showScreen('capture');
 }catch{result('Could not clear this device. Please retry.');}
 finally{unlock();if($('queue'))$('queue').disabled=false;renderPages();}
};
if($('type-instead'))$('type-instead').onclick=()=>{
 if($('manual-panel'))$('manual-panel').hidden=!$('manual-panel').hidden;
 if(!$('manual-panel')?.hidden)$('raw')?.focus();
};
function lock(){
 busy=true;
 const controls=Array.from(document.querySelectorAll?.('main button,main input,main select,main textarea')||[]).filter(el=>!el.disabled);
 controls.forEach(el=>el.disabled=true);
 return ()=>{busy=false;controls.forEach(el=>el.disabled=false);};
}
async function addFiles(input,retake=-1){
 if(busy){if(input)input.value='';return;}
 const unlock=lock(),messages=[],before=pages;
 let next=pages.slice();
 try{
  for(const file of input.files){
   const keys=new Set([...Object.keys(draft.uploads),...next.map(p=>p.key)]);
   if(keys.size>=8){messages.push('Only eight originals fit. Remaining files were skipped.');break;}
   try{
    const {kind,type,text,pageCount,warnings=[]}=await RecipeSources.read(file);
    const source=new File([file],file.name,{type});
    const photo=type.startsWith('image/');
    if(retake>=0&&!photo)throw Error('Select a photo for the retake.');
    if(next.length+(pageCount||1)-(retake>=0?1:0)>512)throw Error('Only 512 pages fit.');
    const {warnings:tips=[],crop,noisy}=photo?await CaptureQuality.inspect(source):{};
    const key=uuid(),previous=next[retake];
    let side=previous?.side||(photo&&!next.length?'front':photo&&next.length===1?'back':'unspecified');
    const refs=Array.from({length:pageCount||1},(_,index)=>({
     key,id:uuid(),file:source,originalFile:source,originalKey:key,cropped:false,kind,side,index,rotation:0,crop:whole,
     warnings:index===0?[...warnings,...tips]:[],detected:crop,noisy,supersedes:previous?.id||null
    }));
    if(previous)next.splice(retake,1,...refs);else next.push(...refs);
    if(text?.trim())appendText(text);
    if(crop)messages.push('Possible edges found. Choose Adjust, then Crop, to check them.');
   }catch(e){messages.push(file.name+' skipped. '+e.message);}
  }
 }finally{
  input.value='';unlock();
  if(next.length!==before.length||next[retake]!==before[retake]){
   changePages(next,[retake>=0?'Retake attached. Undo restores the previous photo.':'Check the page order.',...messages].join(' '),Math.max(retake,0));
  }else setStatus(messages.join(' '));
 }
}
function appendText(text){
 if($('raw'))$('raw').value=[$('raw').value,text].filter(Boolean).join('\n\n');
}
function bindPhotoInput(id){
 const input=$(id);
 if(!input)return;
 input.onchange=async e=>{
  const target=e.target;
  try{await addFiles(target);}
  finally{target.value='';}
 };
}
for(const id of ['camera','gallery','documents','another','another-gallery'])bindPhotoInput(id);
async function initCapture(){
 if(family?.captures){
  if($('privacy'))$('privacy').textContent='Process recipe saves privately and starts the reader. Signing out clears unsaved drafts on this device.';
  if($('resume'))$('resume').hidden=false;
  if($('read-later'))$('read-later').hidden=!family.recognition;
 }
 if(family?.name&&$('contributor'))$('contributor').value=family.name;
 const params=new URLSearchParams(location.search);
 if(params.get('type')==='1'&&$('manual-panel'))$('manual-panel').hidden=false;
 const unlock=lock();
 try{
  const saved=await RecipeSources.storage(workingKey);
  if(saved){
   draft=saved.draft;pages=saved.pages;historyPages=saved.historyPages;queued=!!saved.queued;
   restoreValues(saved.values);
   if(family?.captures&&draft.saved)await persist();
   status('Resumed on this device'+(draft.saved?' - previously saved on server':''));
  }
 }catch{if($('quota'))$('quota').hidden=false;}
 finally{unlock();renderPages();if($('queue'))$('queue').disabled=queued&&!family?.captures;}
 for(const k of draftFields)if($(k))$(k).addEventListener('input',()=>{changed();renderPages();});
 if(params.get('capture')&&api){
  try{
   $('drafts').replaceChildren(new Option('Draft',params.get('capture')));
   $('drafts').value=params.get('capture');
   await $('open-draft').onclick();
  }catch{}
 }
}
document.addEventListener?.('DOMContentLoaded',initCapture);
