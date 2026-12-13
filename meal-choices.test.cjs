'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const M=vm.runInNewContext(fs.readFileSync(__dirname+'/meal-choices.js','utf8')+'\nMealChoices');
const recipes=JSON.parse(fs.readFileSync(__dirname+'/recipes-preview.json','utf8'));
const ids=(meal,q='',all=false)=>Array.from(M.find(recipes,meal,q,all),r=>r.id);
assert.ok(ids('Breakfast').includes('best-banana-muffins'));
assert.ok(ids('Breakfast').includes('best-paleo-pancakes'));
assert.ok(!ids('Breakfast').includes('homemade-hamburger-helper'));
assert.ok(ids('Dinner').includes('homemade-hamburger-helper'));
assert.ok(ids('Lunch').includes('creamy-salmon-corn-chowder'));
assert.ok(ids('Snack').includes('peanut-butter-chocolate-chip-powerballs'));
assert.ok(ids('Breakfast','pancake').includes('best-paleo-pancakes'));
assert.ok(!ids('Breakfast','pancake').includes('best-banana-muffins'));
assert.ok(ids('Breakfast','hamburger',true).includes('homemade-hamburger-helper'));
assert.equal(ids('Prep').length,recipes.filter(r=>r.status==='reviewed').length);
assert.equal(M.find([{id:'draft',title:'Draft',status:'draft',category:'Breakfast'}],'Breakfast','',true).length,0);
assert.equal(M.suitable({category:'Breakfast',meal_types:['Dinner']},'Breakfast'),false);
console.log('Meal filter tests passed.');

for(const status of [undefined,null,'','draft','pending','unrecognized']){
 const recipe={status,title:'Check',category:'Breakfast'};
 assert.equal(M.ready(recipe),false);
 assert.equal(M.find([recipe],'Prep','',true).length,0);
}
assert.equal(M.ready(undefined),false);
assert.equal(M.ready({status:'reviewed'}),true);
