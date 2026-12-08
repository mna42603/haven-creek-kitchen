'use strict';
// TEST-ONLY design spike. Not a production validator, parser, database, or API.
// Contract: explicit choices, separately purchased ingredients, and reviewed manual quantities.
function project(doc, selections={}, batches=1){
 const problems=[],items=[],seen=new Set();
 if(doc.state!=='shopping_ready')problems.push('NOT_SHOPPING_READY');
 if(!Number.isFinite(batches)||batches<=0)problems.push('INVALID_BATCHES');
 for(const [id,options] of Object.entries(doc.choices||{}))if(!options.includes(selections[id]))problems.push('CHOICE_REQUIRED:'+id);
 for(const row of doc.rows||[]){
  if(seen.has(row.id)){problems.push('DUPLICATE_ROW:'+row.id);continue;}seen.add(row.id);
  if(row.choice&&!doc.choices?.[row.choice.set]?.includes(row.choice.option)){problems.push('INVALID_CHOICE:'+row.id);continue;}
  if(row.choice&&selections[row.choice.set]!==row.choice.option)continue;
  if(row.optional&&!selections.includeOptional)continue;
  if(row.kind==='prepared_ref'){if(!(doc.rows||[]).some(r=>r.id===row.target&&r.kind==='composite'))problems.push('INVALID_REFERENCE:'+row.id);continue;}
  const leaves=row.kind==='composite'?row.children:row.kind==='purchase'?[row]:null;
  if(!Array.isArray(leaves)||!leaves.length){problems.push('UNRESOLVED_COMPONENT:'+row.id);continue;}
  if(row.kind==='composite'&&row.massGrams!=null){
   if(leaves.some(x=>x.unit!=='g'||!Number.isFinite(x.qty))||Math.abs(leaves.reduce((s,x)=>s+x.qty,0)-row.massGrams)>1e-8)problems.push('MASS_MISMATCH:'+row.id);
  }
  for(const leaf of leaves){
   if(!leaf.ingredientId){problems.push('MISSING_INGREDIENT:'+row.id);continue;}
   if(leaf.qty===null&&leaf.manualApproved===true){items.push({ingredientId:leaf.ingredientId,manual:true,source:leaf.source});continue;}
   if(!Number.isFinite(leaf.qty)||leaf.qty<=0||!leaf.unit){problems.push('INVALID_QUANTITY:'+row.id);continue;}
   items.push({ingredientId:leaf.ingredientId,qty:leaf.qty*batches,unit:leaf.unit});
  }
 }
 // A failed projection is not a partial authoritative shopping list.
 if(problems.length)return {ok:false,problems,items:[]};
 const summed=new Map();for(const i of items){const key=JSON.stringify([i.ingredientId,i.unit||null]);if(i.manual){summed.set(JSON.stringify([key,i.source,summed.size]),i);continue;}if(summed.has(key))summed.get(key).qty+=i.qty;else summed.set(key,{...i});}
 return {ok:true,problems:[],items:[...summed.values()]};
}
const assert=require('node:assert/strict');
const leaf=(id,ingredientId,qty,unit,more={})=>({id,kind:'purchase',ingredientId,qty,unit,...more});
const flour={id:'flour',kind:'composite',massGrams:500,children:[leaf('hard','hard-white-wheat-berries',250,'g'),leaf('kamut','kamut-wheat-berries',250,'g')]};
const doc=(rows,choices={})=>({state:'shopping_ready',rows,choices});
const muffins=doc([flour,leaf('salt','salt',1.25,'tsp')]);
assert.deepEqual(project(muffins,{},2).items,[{ingredientId:'hard-white-wheat-berries',qty:500,unit:'g'},{ingredientId:'kamut-wheat-berries',qty:500,unit:'g'},{ingredientId:'salt',qty:2.5,unit:'tsp'}]);
assert.equal(project(doc([{...flour,massGrams:499}])).ok,false);
const pie=doc([{id:'crumb',kind:'composite',children:[leaf('butter','butter',1,'cup'),leaf('oats','oats',.5,'cup')]},{id:'prepared-crumb',kind:'prepared_ref',target:'crumb'},leaf('more','butter',.25,'cup')]);
assert.deepEqual(project(pie).items,[{ingredientId:'butter',qty:1.25,unit:'cup'},{ingredientId:'oats',qty:.5,unit:'cup'}]);
const pop=doc([leaf('base','flour',1,'cup'),leaf('brown','brown-sugar',.5,'cup',{choice:{set:'flavor',option:'brown'}}),leaf('jam','jam',.5,'cup',{choice:{set:'flavor',option:'jam'}})],{flavor:['brown','jam']});
assert.equal(project(pop).ok,false);
assert.deepEqual(project(pop,{flavor:'jam'}).items.map(x=>x.ingredientId),['flour','jam']);
assert.deepEqual(project(pop,{flavor:'brown'}).items.map(x=>x.ingredientId),['flour','brown-sugar']);
assert.equal(project({...muffins,state:'draft'}).ok,false);
assert.equal(project({...muffins,state:undefined}).ok,false);
assert.equal(project(doc([leaf('a','salt',null,'tsp')])).ok,false);
assert.deepEqual(project(doc([leaf('a','salt',null,null,{manualApproved:true,source:'salt to taste'})])).items,[{ingredientId:'salt',manual:true,source:'salt to taste'}]);
assert.equal(project(doc([leaf('a','salt',1,'tsp'),leaf('a','salt',1,'tsp')])).ok,false);
assert.equal(project(doc([{id:'bad',kind:'prepared_ref',target:'missing'}])).ok,false);
assert.equal(project(doc([{id:'bad',kind:'composite',children:[]}])).ok,false);
assert.equal(project(doc([leaf('optional','butter',1,'tbsp',{optional:true})])).items.length,0);
assert.equal(project(doc([leaf('optional','butter',1,'tbsp',{optional:true})]),{includeOptional:true}).items.length,1);
assert.equal(project(muffins,{},0).ok,false);
console.log('16 proposed purchasing-contract assertions passed (test-only design spike).');
