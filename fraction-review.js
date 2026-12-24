'use strict';
/* Honest field-level evidence matching for #153. Never invent a page or box. */
(function(host){
 function validBox(box){
  return Array.isArray(box)&&box.length===4&&box.every(n=>Number.isFinite(n)&&n>=0)&&
   box[2]>0&&box[3]>0&&box[0]+box[2]<=1.0001&&box[1]+box[3]<=1.0001;
 }
 function placeholderBox(box){
  if(!validBox(box))return true;
  const [x,,w,h]=box;
  const fullWidth=x<=0.001&&w>=0.999;
  return fullWidth||h<=0.015&&fullWidth;
 }
 function measuredBox(box,mark){
  if(!validBox(box))return false;
  if(mark===true)return true;
  return !placeholderBox(box);
 }
 function pageById(pages,pageId){
  if(typeof pageId!=='string'||!pageId)return null;
  return (Array.isArray(pages)?pages:[]).find(page=>page&&page.id===pageId)||null;
 }
 function textOf(value){
  return typeof value==='string'?value.replace(/\s+/g,' ').trim().toLowerCase():'';
 }
 function regionFrom(pageId,box,pages,mark){
  const page=pageById(pages,pageId);
  if(!page||!measuredBox(box,mark))return null;
  return {pageId:page.id,box:box.slice(0,4),sourceId:page.sourceId||null,page};
 }
 function matchIngredient(ingredient,evidence,pages){
  if(!ingredient||typeof ingredient!=='object')return null;
  const direct=regionFrom(ingredient.pageId,ingredient.box,pages,ingredient.measured===true);
  if(direct)return {...direct,raw:ingredient.raw||null,matched:'field'};
  const needle=textOf(ingredient.raw||[ingredient.quantity,ingredient.unit,ingredient.item].filter(Boolean).join(' '));
  if(!needle)return null;
  const rows=Array.isArray(evidence)?evidence:[];
  const located=item=>item&&regionFrom(item.pageId,item.box,pages,item.measured===true);
  const exact=rows.filter(item=>located(item)&&textOf(item.raw)===needle);
  if(exact.length===1)return {...regionFrom(exact[0].pageId,exact[0].box,pages,exact[0].measured===true),raw:exact[0].raw,matched:'evidence'};
  if(exact.length>1)return null;
  const partial=rows.filter(item=>{
   if(!located(item))return false;
   const raw=textOf(item.raw);
   return raw&&(needle.includes(raw)||raw.includes(needle));
  });
  if(partial.length===1)return {...regionFrom(partial[0].pageId,partial[0].box,pages,partial[0].measured===true),raw:partial[0].raw,matched:'evidence'};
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
 function cropStyle(box,mark){
  if(!measuredBox(box,mark))return null;
  return {
   x:box[0],y:box[1],w:box[2],h:box[3]
  };
 }
 function amountIssue(text){
  const value=typeof text==='string'?text.trim():'';
  if(!value)return 'empty';
  if(/\/\//.test(value) || /(^|[^\d])\/|\/([^\d]|$)/.test(value))return 'malformed';
  const broken=value.match(/(\d+)\s*\/\s*(\d+)/g)||[];
  if(broken.some(part=>{const m=part.match(/(\d+)\s*\/\s*(\d+)/);return !m||+m[2]===0;}))return 'malformed';
  if(value.includes('/') && !/\d+\s*\/\s*\d+/.test(value))return 'malformed';
  return '';
 }
 const api={validBox,placeholderBox,measuredBox,pageById,matchIngredient,flaggedItems,reviewPlan,cropStyle,amountIssue};
 host.FractionReview=api;
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(globalThis);
