'use strict';
const $=id=>document.getElementById(id);
let pages=[],busy=false;
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,100).replace(/-+$/,'')||'recipe-draft';
const value=id=>$(id).value.trim();
const lines=s=>s.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
function setStatus(s){$('progress').textContent=s;}
function result(s){$('result').textContent=s;}
function renderPages(){
 const root=$('pages');root.replaceChildren();
 pages.forEach((p,i)=>{
  const f=document.createElement('figure'),remove=document.createElement('button');
  RecipeSources.preview(f,p.file,p.kind);
  remove.textContent='Remove file '+(i+1);remove.disabled=busy;
  remove.onclick=()=>{pages.splice(i,1);renderPages();setStatus('File removed. Edit any copied text below.');};
  f.append(remove);root.append(f);
 });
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
async function printedText(file){
 const img=new Image(),url=URL.createObjectURL(file);
 try{
  img.src=url;
  await img.decode();
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,1900/Math.max(img.naturalWidth,img.naturalHeight));
  canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(img,0,0,canvas.width,canvas.height);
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
 }finally{URL.revokeObjectURL(url);}
}
async function addFiles(input){
 if(busy)return;
 busy=true;
 const controls=['camera','gallery','queue','share','export','clear','split','raw','copy','raw-save'];
 const old=controls.map(id=>$(id).disabled);
 controls.forEach(id=>$(id).disabled=true);
 const messages=[];
 try{
  renderPages();
  for(const file of input.files){
   if(pages.length>=8){messages.push('Only eight files fit. Remaining files were skipped.');break;}
   try{
    let {kind,type,text}=await RecipeSources.read(file);
    const source=new File([file],file.name,{type});
    pages.push({file:source,kind});
    if(type.startsWith('image/')){
     setStatus('Reading printed page '+pages.length+' on this device…');
     try{
      const draft=await printedText(source);
      if(!clearPrint(draft))throw Error('Too many characters were unclear. The photo is attached here for comparison. Try separate close-ups of ingredients and directions, or choose a text file.');
      text=markPrint(draft);
      if(text.includes('[check '))messages.push('Uncertain amounts marked [check]. Compare them with the photo, then correct the text.');
      messages.push('Page '+pages.length+' read. Check the text below, especially fractions, quantities and temperatures.');
     }catch(error){messages.push(file.name+' attached. '+error.message);continue;}
    }
    if(text?.trim())$('raw').value=[value('raw'),text.trim()].filter(Boolean).join('\n\n');
    else messages.push(file.name+': type or paste the recipe below.');
   }catch(e){messages.push(file.name+' skipped. '+e.message);}
  }
  setStatus([pages.length+' file(s) attached.',...messages].join(' '));
 }finally{
  input.value='';busy=false;controls.forEach((id,i)=>$(id).disabled=old[i]);renderPages();
 }
}
for(const id of ['camera','gallery'])$(id).onchange=e=>addFiles(e.target);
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
$('split').onclick=()=>{
 const raw=value('raw');
 if(!raw){$('raw').focus();return;}
 if(!clearPrint(raw)){setStatus('Too much unreadable text. Check the original before filling the recipe.');return;}
 const p=splitText(raw);
 const fields={title:p.title,yield:p.yield,ingredients:p.ingredients.join('\n'),instructions:p.instructions.join('\n'),notes:p.notes.join('\n')};
 const changes=Object.keys(fields).filter(k=>fields[k]);
 if(changes.some(id=>value(id)&&fields[id]!==value(id))&&!confirm('Replace the currently entered fields with suggestions from the source?'))return;
 for(const id of changes)$(id).value=fields[id];
 setStatus('Check the suggestions against the original, especially amounts, temperatures and page references.');
};
function checkAmounts(){
 if(/\[check /i.test(value('ingredients')+' '+value('instructions')))throw Error('Correct the amounts marked [check] in the recipe fields first.');
}
function recipe(){checkAmounts();if(!value('title')||!lines(value('ingredients')).length||!lines(value('instructions')).length)throw Error('Enter a recipe title, ingredients and directions before exporting.');const note=lines(value('notes'));note.push('Unreviewed browser transcription or manual entry; verify all quantities, source and directions.');if(value('contributor'))note.push('Submitted by: '+value('contributor'));if(pages.length)note.push(pages.length+' original file(s) selected; attach or share separately. Original archive location not yet verified.');return {schema_version:1,id:slug(value('title')),title:value('title'),status:'draft',visibility:'private',yield:value('yield')||null,ingredients:lines(value('ingredients')).map(text=>({text})),instructions:lines(value('instructions')).map(text=>({text})),source:{type:value('type'),attribution:value('source')||null,reference:null,original_images:[],captured_on:new Date().toISOString().slice(0,10)},family_story:value('story')||null,family_source:value('family')||null,review_notes:note};}
function jsonFile(r){return new File([JSON.stringify(r,null,2)+'\n'],r.id+'.json',{type:'application/json'});}
function sourceFile(r){return new File([value('raw')],r.id+'-source.txt',{type:'text/plain'});}
function download(f){const a=document.createElement('a'),u=URL.createObjectURL(f);a.href=u;a.download=f.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);}
function doAction(fn){return async()=>{try{await fn();}catch(e){if(e.name!=='AbortError')result(e.message||String(e));}};}
// A scan is a new review event, not a published recipe.
function makeIntakeEvent(fields,id,at,eventId){
 const after={title:fields.title,yield:fields.yield,attribution:fields.source,family:fields.family,ingredients:fields.ingredients,directions:fields.instructions,notes:fields.notes,story:fields.story,answers:'[]',state:'pending'};
 return {id:eventId,recipeId:id,actor:fields.contributor,at,created:true,previous:null,before:null,after,source:{type:fields.type,rawText:fields.raw,photoCount:fields.photoCount,photosArchived:false,localFiles:fields.localFiles||0}};
}
$('queue').onclick=doAction(async()=>{
 if(busy)throw Error('Wait until the files are ready.');
 checkAmounts();
 if(!value('title')||!value('contributor'))throw Error('Please add your name and the recipe name.');
 const fields=Object.fromEntries(['title','yield','source','family','ingredients','instructions','notes','story','contributor','type','raw'].map(k=>[k,value(k)]));fields.photoCount=pages.filter(p=>!p.kind||p.file.type.startsWith('image/')).length;
 const originals=pages.filter(p=>p.file);
 fields.localFiles=originals.length;
 const id='local-'+crypto.randomUUID(),event=makeIntakeEvent(fields,id,new Date().toISOString(),crypto.randomUUID());
 busy=true;
 $('queue').disabled=true;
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
  $('queue').disabled=false;
  if(stored)await RecipeSources.storage(id,null);
  throw e;
 }finally{busy=false;}
 result(globalThis.FamilyKitchen?'Shared as a family draft. Originals stay on this device.':'Saved to your review list. Attached originals stay in this browser only. Keep a separate copy.');
 const a=document.createElement('a');a.href='review.html?id='+encodeURIComponent(id);a.textContent=' Open this recipe to check it.';$('result').append(a);
});
$('export').onclick=doAction(()=>{download(jsonFile(recipe()));result('Draft downloaded. Share it and the original files privately with your recipe reviewer.');});
$('raw-save').onclick=doAction(()=>{download(sourceFile({id:slug(value('title'))}));result('Source transcription downloaded.');});
$('share').onclick=doAction(async()=>{const r=recipe(),files=[jsonFile(r),sourceFile(r),...pages.map(p=>p.file)];if(navigator.share&&navigator.canShare&&navigator.canShare({files})){await navigator.share({files,title:r.title+' — recipe draft'});result('Share menu completed. Confirm that the recipient received all files.');}else{download(files[0]);result('File sharing is not supported by this browser. JSON downloaded; use Download source text and attach the original files from your device.');}});
$('copy').onclick=doAction(async()=>{const r=recipe();const body='Recipe draft: '+r.title+'\n\nPlease review against the attached source files before approving.\n\n'+JSON.stringify(r,null,2)+'\n\nOriginal source text:\n'+value('raw');if(!navigator.clipboard)throw Error('Clipboard unavailable. Download the JSON and source text instead.');await navigator.clipboard.writeText(body);result('Copied. Share privately with your recipe reviewer or paste into your family review inbox and attach the files.');});
$('clear').onclick=()=>{if(busy||!confirm('Clear this scan? Export anything you want to keep first.'))return;pages=[];for(const id of ['contributor','raw','title','yield','ingredients','instructions','source','notes','family','story'])$(id).value='';if(globalThis.FamilyKitchen)$('contributor').value=FamilyKitchen.name;$('queue').disabled=false;$('type').value='printed';renderPages();setStatus('');result('');};
