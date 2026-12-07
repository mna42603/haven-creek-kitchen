'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const R=vm.runInNewContext(fs.readFileSync(__dirname+'/recipe-steps.js','utf8')+'\nRecipeSteps');
const recipes=JSON.parse(fs.readFileSync(__dirname+'/recipes-preview.json','utf8'));
const plain=x=>JSON.parse(JSON.stringify(x));
const helper=recipes.find(r=>r.id==='homemade-hamburger-helper');
assert.deepEqual(plain(R.map(helper).links),[[0,1],[3,4,5,6,7,8,9,10,11,12,13],[14]]);
assert.deepEqual(plain(R.map(helper).unmatched),[2]);
const changed=plain(helper);changed.instructions[0]+=' Updated.';assert.equal(R.map(changed).curated,false);
const repeat={ingredients:[{text:'milk',ingredient:'milk'},{text:'salt',ingredient:'salt'}],instructions:['Add milk.','Add salt and remaining milk.']};
assert.deepEqual(plain(R.map(repeat).links),[[0],[1,0]]);
assert.deepEqual(plain(R.map(repeat).ordered),[[0],[1]]);
const dup={ingredients:[{text:'sugar',ingredient:'sugar'},{text:'sugar',ingredient:'sugar'}],instructions:['Add sugar.']};
assert.deepEqual(plain(R.map(dup).links),[[]]);
const compound={ingredients:[{text:'milk',ingredient:'milk'},{text:'coconut milk',ingredient:'coconut milk'}],instructions:['Add coconut milk.']};
assert.deepEqual(plain(R.map(compound).links),[[1]]);
const crisp=recipes.find(r=>r.id==='maple-cinnamon-apple-crisp');
assert.equal(R.map(crisp).curated,true);
assert.deepEqual(plain(R.map(crisp).links),[[0,2,1,3],[5,4,6,7,8,9],[]]);
assert.deepEqual(plain(R.map(crisp).unmatched),[]);
assert.ok(R.map(crisp).links[0].every(i=>crisp.ingredients[i].group==='Filling'));
assert.ok(R.map(crisp).links[1].every(i=>crisp.ingredients[i].group==='Topping'));
for(const r of recipes){const before=JSON.stringify(r),m=R.map(r),all=[...m.ordered.flat(),...m.unmatched];assert.equal(all.length,r.ingredients.length);assert.equal(new Set(all).size,r.ingredients.length);assert.ok(all.every(i=>Number.isInteger(i)&&i>=0&&i<r.ingredients.length));assert.equal(JSON.stringify(r),before);assert.equal(m.links.length,r.instructions.length);}
console.log('Ingredient links and complete ingredient coverage passed.');

// Complete reviewed-catalog audit: exact text and group guards, curated maps and only documented ambiguities.
const exceptions={"homemade-hamburger-helper":[2],"instant-pot-korean-ground-beef":[0],"southern-shrimp-and-grits":[3,4,5]};
for(const r of recipes.filter(r=>r.status!=='draft')){const m=R.map(r);assert.equal(m.curated,true,r.id);assert.deepEqual(plain(m.unmatched),exceptions[r.id]||[],r.id);for(const s of m.links)assert.equal(new Set(s).size,s.length,r.id);const changed=plain(r);changed.ingredients[0].group='changed group for test';assert.equal(R.map(changed).curated,false,r.id);}
console.log('All reviewed recipe step mappings verified.');
