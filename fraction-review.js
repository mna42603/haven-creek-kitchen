'use strict';
/* Honest field-level evidence matching for #153. Never invent a page or box. */
(function(host){
 function validBox(box){
  return Array.isArray(box)&&box.length===4&&box.every(n=>Number.isFinite(n)&&n>=0)&&
   box[2]>0&&box[3]>0&&box[0]+box[2]<=1.0001&&box[1]+box[3]<=1.0001;
 }
 function pageById(pages,pageId){
  if(typeof pageId!=='string'||!pageId)return null;
  return (Array.isArray(pages)?pages:[]).find(page=>page&&page.id===pageId)||null;
 }
 function textOf(value){
  return typeof value==='string'?value.replace(/\s+/g,' ').trim().toLowerCase():'';
 }
 function regionFrom(pageId,box,pages){
  const page=pageById(pages,pageId);
  if(!page||!validBox(box))return null;
  return {pageId:page.id,box:box.slice(0,4),sourceId:page.sourceId||null,page};
 }
 function matchIngredient(ingredient,evidence,pages){
  if(!ingredient||typeof ingredient!=='object')return null;
  const direct=regionFrom(ingredient.pageId,ingredient.box,pages);
  if(direct)return {...direct,raw:ingredient.raw||null,matched:'field'};
  const needle=textOf(ingredient.raw||[ingredient.quantity,ingredient.unit,ingredient.item].filter(Boolean).join(' '));
  if(!needle)return null;
  const rows=Array.isArray(evidence)?evidence:[];
  const exact=rows.find(item=>item&&textOf(item.raw)===needle&&regionFrom(item.pageId,item.box,pages));
  if(exact)return {...regionFrom(exact.pageId,exact.box,pages),raw:exact.raw,matched:'evidence'};
  const partial=rows.find(item=>{
   if(!item||!regionFrom(item.pageId,item.box,pages))return false;
   const raw=textOf(item.raw);
   return raw&&(needle.includes(raw)||raw.includes(needle));
  });
  if(partial)return {...regionFrom(partial.pageId,partial.box,pages),raw:partial.raw,matched:'evidence'};
  return null;
 }
 function flaggedItems(recipe){
  const items=Array.isArray(recipe&&recipe.ingredients)?recipe.ingredients:[];
  return items.map((ing,index)=>({ing,index})).filter(row=>row.ing&&row.ing.uncertain===true);
 }
 function reviewPlan(job,pages){
  const result=job&&job.result&&typeof job.result==='object'?job.result:null;
  const recipe=result&&result.recipe||job&&job.recipe||{};
  const evidence=Array.isArray(result&&result.evidence)?result.evidence:
   Array.isArray(job&&job.evidence)?job.evidence:[];
  const flagged=flaggedItems(recipe);
  const count=Number.isInteger(job&&job.flaggedCount)?job.flaggedCount:flagged.length;
  const regions=flagged.map(({ing,index})=>{
   const region=matchIngredient(ing,evidence,pages);
   return {index,raw:ing.raw||'',region};
  });
  const located=regions.filter(row=>row.region);
  return {
   flaggedCount:count,
   flagged,
   regions,
   locatedCount:located.length,
   hasFieldEvidence:located.length>0,
   fallback:count>0&&located.length===0
  };
 }
 function cropStyle(box){
  if(!validBox(box))return null;
  return {
   x:box[0],y:box[1],w:box[2],h:box[3]
  };
 }
 const api={validBox,pageById,matchIngredient,flaggedItems,reviewPlan,cropStyle};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
 else host.FractionReview=api;
})(globalThis);
