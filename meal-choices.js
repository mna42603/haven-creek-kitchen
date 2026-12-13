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
 const ready=r=>r?.status==='reviewed';
 function find(recipes,meal,query='',all=false){
  const q=normalize(query);
  return recipes.filter(r=>ready(r)&&(all||suitable(r,meal))&&(!q||normalize(r.title+' '+r.category).includes(q))).sort((a,b)=>a.title.localeCompare(b.title));
 }
 return {suitable,find,ready};
})();