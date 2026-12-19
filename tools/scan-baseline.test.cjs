'use strict';
// Characterization of the current scanner, NOT a passing implementation of Day 1 requirements.
// Run: node tools/scan-baseline.test.cjs
const fs=require('node:fs'),assert=require('node:assert/strict');
const source=fs.readFileSync(__dirname+'/../scanner.js','utf8');
const elements=new Map(),store=new Map();
const el=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',disabled:false,checked:false,append(){},replaceChildren(){}});return elements.get(id)};
let seq=0;
const api=new Function('document','localStorage','crypto','confirm','RecipeSources',source+'\nreturn {splitText,recipe,queue:()=> $(\'queue\').onclick(),setPages:n=>{pages=Array.from({length:n},()=>({key:"p"+n,file:{type:"image/png"}}));}}')({getElementById:el,createElement:()=>el('created'),querySelectorAll:()=>[]},{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)},{randomUUID:()=>`test-${++seq}`},()=>true,{storage:async()=>{}});
const fixtures=[
{id:'plain',raw:'Pancakes\nIngredients\n1 cup flour\n1 egg\nDirections\nMix and cook.',ingredients:2,steps:1,gap:'No quantity/unit/name fields'},
{id:'components',raw:'Pie\nIngredients\nFilling: 1 cup sugar; 2 cups apples\nCrust\n1 cup flour\nDirections\nMix filling. Bake.',ingredients:3,steps:1,gap:'Compound ingredient and heading emitted as rows'},
{id:'blend',raw:'English Muffins\nIngredients\n4¼ cups (500 g) fresh milled flour, half hard white wheat and half Kamut\nDirections\nMill and mix.',ingredients:1,steps:1,gap:'No grain purchasing breakdown'},
{id:'variants',raw:'Pop-Tarts\nIngredients\nDough\n1 cup flour\nBrown sugar filling\n½ cup sugar\nJam filling (alternative)\n½ cup jam\nDirections\nChoose one filling.',ingredients:6,steps:1,gap:'No variant representation'},
{id:'inline_heading',raw:'Soup\nIngredients: 2 cups broth\n1 onion\nDirections: Simmer 20 minutes.',ingredients:0,steps:0,gap:'Inline headings not recognized'},
{id:'missing_heading',raw:'Bread\n2 cups flour\n1 tsp yeast\nMix and bake.',ingredients:0,steps:0,gap:'Unheaded source needs manual parsing'},
{id:'multi_page',raw:'Cake\nIngredients\n1 cup flour\nDirections\nMix.\nCake (continued)\nIngredients\n1 egg\nDirections\nBake.',ingredients:2,steps:3,gap:'Continuation heading becomes step'}
];
async function run(){
 for(const f of fixtures){const p=api.splitText(f.raw);assert.equal(p.ingredients.length,f.ingredients,f.id);assert.equal(p.instructions.length,f.steps,f.id);for(const [id,v] of Object.entries({title:p.title,ingredients:p.ingredients.join('\n'),instructions:p.instructions.join('\n'),contributor:'Test contributor',raw:f.raw,type:'printed'}))el(id).value=v;
 if(f.ingredients&&f.steps){const r=api.recipe();assert.equal(r.status,'draft');assert.ok(r.ingredients.every(i=>!i.ingredient));assert.equal(r.source.original_images.length,0);}else assert.throws(()=>api.recipe(),/Enter a recipe title/);
 console.log('Observed '+f.id+': '+f.gap);
 }
 el('title').value='Partial scan';el('ingredients').value='';el('instructions').value='';el('contributor').value='Test';api.setPages(2);await api.queue();
 const ev=JSON.parse(store.get('hcf-review-v1')).events[0];assert.equal(ev.after.state,'pending');assert.equal(ev.source.photoCount,2);assert.equal(ev.source.photosArchived,false);
 console.log('Observed partial draft saves, but source photos are not archived.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
