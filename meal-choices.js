'use strict';
// Meal suitability is a suggestion, not a dietary restriction. Recipes may suit multiple meals.
const MealChoices=(()=>{
 const categoryMeals={
 'Breakfast':['Breakfast'],'Main dishes':['Lunch','Dinner'],'Seafood':['Lunch','Dinner'],
 'Soups & stews':['Lunch','Dinner'],'Salads & side dishes':['Lunch','Dinner'],
 'Holiday sides':['Lunch','Dinner'],'Appetizers & dips':['Snack','Lunch','Dinner'],
 'Appetizers & snacks':['Snack'],'Cookies':['Snack'],'Candy':['Snack'],
 'Desserts':['Snack'],'Heritage desserts':['Snack'],'Cakes':['Snack'],
 'Pastries':['Breakfast','Snack'],'Breads & baking':['Lunch','Dinner'],
 'Heritage recipes':['Lunch','Dinner']
 };
 const extras={
 'apple-coffee-cake-fresh-milled-flour':['Breakfast'],
 'best-banana-muffins':['Breakfast','Snack'],
 'english-muffins-fresh-milled-flour':['Breakfast'],
 'ny-style-bagels-fresh-milled-flour':['Breakfast','Snack'],
 'everyday-sandwich-bread-fresh-milled-flour':['Breakfast'],
 'vegan-sandwich-bread-fresh-milled-flour':['Breakfast'],
 'keto-bread':['Breakfast'],
 'southern-shrimp-and-grits':['Breakfast'],
 'homemade-chocolate-granola':['Snack'],
 'cranberry-orange-scones-fresh-milled-flour':['Snack'],
 'chewy-chocolate-chip-granola-bars':['Breakfast'],
 'peanut-butter-chocolate-chip-powerballs':['Breakfast'],
 'fresh-milled-flour-tortillas':['Breakfast'],
 'best-creamy-rice-pudding':['Breakfast'],
 'healthy-homemade-chocolate':['Snack']
 };
 const normalize=s=>String(s||'').toLowerCase().trim().replace(/\s+/g,' ');
 function suitable(r,meal){
  if(meal==='Prep'||!meal)return true;
  const valid=Array.isArray(r.meal_types)?r.meal_types:null;
  return valid?valid.includes(meal):(categoryMeals[r.category]||[]).includes(meal)||(extras[r.id]||[]).includes(meal);
 }
 // Runtime projection of the #24 executable contract at 8b87f48.
 // Both the private publication service and the browser run the same checks.
 const fractions = {'½':'1/2','¼':'1/4','¾':'3/4','⅓':'1/3','⅔':'2/3','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'};
 const units = new Map(Object.entries({
   cup:'cup',cups:'cup',teaspoon:'tsp',teaspoons:'tsp',tsp:'tsp',
   tablespoon:'tbsp',tablespoons:'tbsp',tbsp:'tbsp',g:'g',kg:'kg',oz:'oz',
   lb:'lb',ml:'ml',l:'l',qt:'qt',count:'count',slice:'slice',slices:'slice'
 }));
 function rational(n,d){
   if(n<=0n||d<=0n)throw Error('quantity');
   let a=n,b=d;
   while(b)[a,b]=[b,a%b];
   return [n/a,d/a];
 }
 function amount(value){
   if(typeof value!=='string'||value.length>32)throw Error('quantity');
   const s=value.replace(/[½¼¾⅓⅔⅛⅜⅝⅞]/g,c=>' '+fractions[c]).trim();
   const m=s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
   if(m)return rational(BigInt(m[1]||0)*BigInt(m[3])+BigInt(m[2]),BigInt(m[3]));
   if(!/^\d+(?:\.\d+)?$/.test(s))throw Error('quantity');
   return rational(BigInt(s.replace('.','')),10n**BigInt((s.split('.')[1]||'').length));
 }
 function times([a,b],[c,d]){return rational(a*c,b*d)}
 function format([a,b]){return b===1n?String(a):a+'/'+b}
 function evaluate(root,catalog,batches='1',includeOptional=false){
   const checks=[],manual=[],lines=[],seen=new Set();
   function visit(id,scale,ancestors){
     const r=catalog.get(id);
     if(!r){checks.push('missing component');return}
     if(ancestors.has(id)){checks.push('cycle');return}
     if(!id||r.approved!==id||r.published!==id||r.openEssential!==0||
        !Array.isArray(r.lines)||!r.lines.length){checks.push('revision');return}
     const path=new Set([...ancestors,id]);
     for(const line of r.lines){
       if(!line?.key||seen.has(line.key)){checks.push('overlap');continue}
       seen.add(line.key);
       if(line.optional===true&&!includeOptional)continue;
       const ev=line.evidence;
       const uncertain=ev&&(ev.abstain||ev.uncertain||ev.struck||!ev.raw||ev.alternatives?.length);
       if(line.confirmed!==true||!line.raw?.trim()||(uncertain&&line.resolved!==true)){
         checks.push('review');continue
       }
       if(line.kind==='manual'){manual.push(line.raw);continue}
       if(line.kind==='component'){
         if(!line.ref||line.quantity||line.unit){checks.push('component');continue}
         visit(line.ref,times(scale,amount(line.batches)),path);
         continue
       }
       const unit=units.get(line.unit);
       if(line.kind!=='exact'||!unit||!line.name?.trim()||line.ref||line.range||line.choice){
         checks.push('unresolved');continue
       }
       const quantity_text=format(times(scale,amount(line.quantity)));
       lines.push({text:line.raw,ingredient:line.name,quantity_text,unit,group:line.group||''});
     }
   }
   try{visit(root,amount(batches),new Set())}catch{checks.push('invalid input')}
   return {eligible:!checks.length,checks,manual,lines:checks.length?[]:lines};
 }
 function ready(r){
  if(r?.status!=='reviewed')return false;
  if(!r.familyRevision)return !/^family-[a-f0-9-]{36}$/.test(r.id);
  const p=r.planning;
  return !!r.revisionId&&r.id==='family-'+r.revisionId&&p?.approved===r.revisionId&&
   p.published===r.revisionId&&p.openEssential===0&&p.eligible===true;
 }
 function shoppingEntries(plan,recipes,optional){
  const byId=new Map(recipes.map(r=>[r.id,r]));
  const catalog=new Map(recipes.filter(r=>r.familyRevision&&ready(r)).map(r=>[r.revisionId,r.planning]));
  const entries=[];
  for(const {id,batches} of plan){
   const recipe=byId.get(id);
   if(!ready(recipe))continue;
   if(!recipe.familyRevision){entries.push({recipe,batches});continue;}
   const scaled=evaluate(recipe.revisionId,catalog,String(batches),optional);
   // Preserve a visible shopping warning if a pinned component is unavailable.
   // Give manual rows a non-numeric name so normalizeLine cannot infer an amount.
   const checks=scaled.eligible?scaled.manual:['Check this revision before shopping'];
   const manual=checks.map(text=>({text,ingredient:'Manual: '+text,quantity_text:null,unit:null}));
   const ingredients=scaled.eligible?[...scaled.lines,...manual]:manual;
   entries.push({recipe:{...recipe,title:recipe.title+' ('+batches+' batches)',ingredients},batches:1});
  }
  return entries;
 }
 function find(recipes,meal,query='',all=false){
  const q=normalize(query);
  return recipes.filter(r=>ready(r)&&(all||suitable(r,meal))&&(!q||normalize(r.title+' '+r.category).includes(q))).sort((a,b)=>a.title.localeCompare(b.title));
 }
 return {suitable,find,ready,evaluate,shoppingEntries};
})();
if(typeof module!=='undefined')module.exports=MealChoices;
