'use strict';
const fs=require('node:fs'), vm=require('node:vm');
function read(file){return fs.readFileSync(__dirname+'/'+file,'utf8')}
const planner=vm.runInNewContext(read('meal-choices.js')+'\nMealChoices');
const totals=vm.runInNewContext(read('ingredients.js')+'\nKitchenTotals');
const recipes=JSON.parse(read('recipes-preview.json'));
const ids=new Set();
let eligible=0, manual=0,manualLines=0,reviewedLines=0, errors=0;
for(const recipe of recipes){
 const issues=[];
 if(!recipe.id||ids.has(recipe.id))issues.push('Missing or duplicate ID');
 ids.add(recipe.id);
 if(!['reviewed','draft'].includes(recipe.status))issues.push('Missing or unknown review status');
 const ready=planner.ready(recipe);
 if(ready)eligible++;
 const lines=Array.isArray(recipe.ingredients)?recipe.ingredients:[];
 if(ready&&!lines.length)issues.push('Reviewed recipe has no ingredients');
 const groups=lines.length?totals.analyze([{recipe,batches:1}]).groups:[];
 const checks=groups.filter(g=>g.manual).flatMap(g=>g.details);
 manualLines+=checks.length;
 if(ready)reviewedLines+=checks.length;
 for(const batches of [.5,2,3]){
  if(!lines.length)continue;
  const scaled=new Map(totals.analyze([{recipe,batches}]).groups.map(g=>[g.key,g]));
  if(scaled.size!==groups.length)issues.push('Group count changed at '+batches);
  for(const g of groups){
   const next=scaled.get(g.key);
   if(!next||next.manual!==g.manual||(!g.manual&&(!Number.isFinite(next.amount)||next.amount<=0||Math.abs(next.amount-g.amount*batches)>1e-7)))
    issues.push('Check scaling for '+g.name+' at '+batches);
  }
 }
 if(checks.length)manual++;
 if(issues.length)errors++;
 if(issues.length||checks.length||!lines.length)
  console.log(JSON.stringify({id:recipe.id,title:recipe.title,eligible:ready,issues,empty:!lines.length,checks}));
}
console.error(JSON.stringify({recipes:recipes.length,eligible,manual,manualLines,reviewedLines,errors}));
if(errors)process.exitCode=1;
