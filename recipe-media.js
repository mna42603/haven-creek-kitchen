'use strict';
const RecipeMedia=(()=>{
// Only verified, recipe-specific assets belong in this map. The SVG is an explicitly labeled placeholder.
const catalog={
  "best-creamy-rice-pudding": {
    "src": "assets/recipes/best-creamy-rice-pudding.webp",
    "small": "assets/recipes/best-creamy-rice-pudding-640.webp",
    "label": "AI-generated dish illustration"
  },
  "easy-overnight-coffee-cake": {
    "src": "assets/recipes/easy-overnight-coffee-cake.webp",
    "small": "assets/recipes/easy-overnight-coffee-cake-640.webp",
    "label": "AI-generated dish illustration"
  },
  "fresh-milled-croissants": {
    "src": "assets/recipes/fresh-milled-croissants.webp",
    "small": "assets/recipes/fresh-milled-croissants-640.webp",
    "label": "AI-generated dish illustration"
  },
  "ice-box-pudding-cake": {
    "src": "assets/recipes/aunt-mays-ice-box-pudding-cake.webp",
    "small": "assets/recipes/aunt-mays-ice-box-pudding-cake-640.webp",
    "label": "AI-generated dish illustration"
  },
  "fresh-whipped-cream-icing": {
    "src": "assets/recipes/fresh-whipped-cream-icing.webp",
    "small": "assets/recipes/fresh-whipped-cream-icing-640.webp",
    "label": "AI-generated dish illustration"
  },
  "vanilla-bavarian-cream": {
    "src": "assets/recipes/vanilla-bavarian-cream.webp",
    "small": "assets/recipes/vanilla-bavarian-cream-640.webp",
    "label": "AI-generated dish illustration"
  },
  "stuffed-pepper-soup": {
    "src": "assets/recipes/stuffed-pepper-soup.webp",
    "small": "assets/recipes/stuffed-pepper-soup-640.webp",
    "label": "AI-generated dish illustration"
  },
  "white-chicken-chili": {
    "src": "assets/recipes/white-chicken-chili.webp",
    "small": "assets/recipes/white-chicken-chili-640.webp",
    "label": "AI-generated dish illustration"
  },
  "best-paleo-pancakes": {
    "src": "assets/recipes/best-paleo-pancakes.webp",
    "small": "assets/recipes/best-paleo-pancakes-640.webp",
    "label": "AI-generated dish illustration"
  },
  "feather-sponge-cake": {
    "src": "assets/recipes/feather-sponge-cake.webp",
    "small": "assets/recipes/feather-sponge-cake-640.webp",
    "label": "AI-generated dish illustration"
  },
  "maple-cinnamon-apple-crisp": {
    "src": "assets/recipes/maple-cinnamon-apple-crisp.webp",
    "small": "assets/recipes/maple-cinnamon-apple-crisp-640.webp",
    "label": "AI-generated dish illustration"
  },
  "sugar-cookies-fresh-milled-flour": {
    "src": "assets/recipes/sugar-cookies-fresh-milled-flour.webp",
    "small": "assets/recipes/sugar-cookies-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "english-muffins-fresh-milled-flour": {
    "src": "assets/recipes/english-muffins-fresh-milled-flour.webp",
    "small": "assets/recipes/english-muffins-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "cranberry-orange-scones-fresh-milled-flour": {
    "src": "assets/recipes/cranberry-orange-scones-fresh-milled-flour.webp",
    "small": "assets/recipes/cranberry-orange-scones-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "chewy-double-chocolate-chip-cookies-fresh-milled-flour": {
    "src": "assets/recipes/chewy-double-chocolate-chip-cookies-fresh-milled-flour.webp",
    "small": "assets/recipes/chewy-double-chocolate-chip-cookies-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "vegan-sandwich-bread-fresh-milled-flour": {
    "src": "assets/recipes/vegan-sandwich-bread-fresh-milled-flour.webp",
    "small": "assets/recipes/vegan-sandwich-bread-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "fresh-milled-flour-tortillas": {
    "src": "assets/recipes/fresh-milled-flour-tortillas.webp",
    "small": "assets/recipes/fresh-milled-flour-tortillas-640.webp",
    "label": "AI-generated dish illustration"
  },
  "ny-style-bagels-fresh-milled-flour": {
    "src": "assets/recipes/ny-style-bagels-fresh-milled-flour.webp",
    "small": "assets/recipes/ny-style-bagels-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "everyday-sandwich-bread-fresh-milled-flour": {
    "src": "assets/recipes/everyday-sandwich-bread-fresh-milled-flour.webp",
    "small": "assets/recipes/everyday-sandwich-bread-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "fresh-milled-flour-pop-tarts": {
    "src": "assets/recipes/fresh-milled-flour-pop-tarts.webp",
    "small": "assets/recipes/fresh-milled-flour-pop-tarts-640.webp",
    "label": "AI-generated dish illustration"
  },
  "angel-food-cake-fresh-milled-flour": {
    "src": "assets/recipes/angel-food-cake-fresh-milled-flour.webp",
    "small": "assets/recipes/angel-food-cake-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "apple-coffee-cake-fresh-milled-flour": {
    "src": "assets/recipes/apple-coffee-cake-fresh-milled-flour.webp",
    "small": "assets/recipes/apple-coffee-cake-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "best-vegan-queso": {
    "src": "assets/recipes/best-vegan-queso.webp",
    "small": "assets/recipes/best-vegan-queso-640.webp",
    "label": "AI-generated dish illustration"
  },
  "brown-bread-fresh-milled-flour": {
    "src": "assets/recipes/brown-bread-fresh-milled-flour.webp",
    "small": "assets/recipes/brown-bread-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "best-banana-muffins": {
    "src": "assets/recipes/best-banana-muffins.webp",
    "small": "assets/recipes/best-banana-muffins-640.webp",
    "label": "AI-generated dish illustration"
  },
  "arugula-corn-salad": {
    "src": "assets/recipes/arugula-corn-salad.webp",
    "small": "assets/recipes/arugula-corn-salad-640.webp",
    "label": "AI-generated dish illustration"
  },
  "creamy-salmon-corn-chowder": {
    "src": "assets/recipes/creamy-salmon-corn-chowder.webp",
    "small": "assets/recipes/creamy-salmon-corn-chowder-640.webp",
    "label": "AI-generated dish illustration"
  },
  "stovetop-mac-and-cheese": {
    "src": "assets/recipes/stovetop-mac-and-cheese.webp",
    "small": "assets/recipes/stovetop-mac-and-cheese-640.webp",
    "label": "AI-generated dish illustration"
  },
  "baked-cod-in-coconut-lemon-cream-sauce": {
    "src": "assets/recipes/baked-cod-in-coconut-lemon-cream-sauce.webp",
    "small": "assets/recipes/baked-cod-in-coconut-lemon-cream-sauce-640.webp",
    "label": "AI-generated dish illustration"
  },
  "baked-homemade-meatballs": {
    "src": "assets/recipes/baked-homemade-meatballs.webp",
    "small": "assets/recipes/baked-homemade-meatballs-640.webp",
    "label": "AI-generated dish illustration"
  },
  "almond-date-chocolate-energy-balls": {
    "src": "assets/recipes/almond-date-chocolate-energy-balls.webp",
    "small": "assets/recipes/almond-date-chocolate-energy-balls-640.webp",
    "label": "AI-generated dish illustration"
  },
  "banana-bread-walnuts": {
    "src": "assets/recipes/banana-bread-walnuts.webp",
    "small": "assets/recipes/banana-bread-walnuts-640.webp",
    "label": "AI-generated dish illustration"
  },
  "banana-walnut-coconut-flour-muffins": {
    "src": "assets/recipes/banana-walnut-coconut-flour-muffins.webp",
    "small": "assets/recipes/banana-walnut-coconut-flour-muffins-640.webp",
    "label": "AI-generated dish illustration"
  },
  "best-bread-machine-bread": {
    "src": "assets/recipes/best-bread-machine-bread.webp",
    "small": "assets/recipes/best-bread-machine-bread-640.webp",
    "label": "AI-generated dish illustration"
  },
  "best-corn-bread": {
    "src": "assets/recipes/best-corn-bread.webp",
    "small": "assets/recipes/best-corn-bread-640.webp",
    "label": "AI-generated dish illustration"
  },
  "best-ever-guacamole": {
    "src": "assets/recipes/best-ever-guacamole.webp",
    "small": "assets/recipes/best-ever-guacamole-640.webp",
    "label": "AI-generated dish illustration"
  },
  "almond-flour-sugar-cookies": {
    "src": "assets/recipes/almond-flour-sugar-cookies.webp",
    "small": "assets/recipes/almond-flour-sugar-cookies-640.webp",
    "label": "AI-generated dish illustration"
  },
  "brown-butter-brownies-fresh-milled-flour": {
    "src": "assets/recipes/brown-butter-brownies-fresh-milled-flour.webp",
    "small": "assets/recipes/brown-butter-brownies-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "carrot-ginger-zucchini-soup": {
    "src": "assets/recipes/carrot-ginger-zucchini-soup.webp",
    "small": "assets/recipes/carrot-ginger-zucchini-soup-640.webp",
    "label": "AI-generated dish illustration"
  },
  "better-than-olive-garden-alfredo-sauce": {
    "src": "assets/recipes/better-than-olive-garden-alfredo-sauce.webp",
    "small": "assets/recipes/better-than-olive-garden-alfredo-sauce-640.webp",
    "label": "AI-generated dish illustration"
  },
  "chicken-tikka-masala": {
    "src": "assets/recipes/chicken-tikka-masala.webp",
    "small": "assets/recipes/chicken-tikka-masala-640.webp",
    "label": "AI-generated dish illustration"
  },
  "chewy-chocolate-chip-granola-bars": {
    "src": "assets/recipes/chewy-chocolate-chip-granola-bars.webp",
    "small": "assets/recipes/chewy-chocolate-chip-granola-bars-640.webp",
    "label": "AI-generated dish illustration"
  },
  "cowboy-candy-candied-jalapenos": {
    "src": "assets/recipes/cowboy-candy-candied-jalapenos.webp",
    "small": "assets/recipes/cowboy-candy-candied-jalapenos-640.webp",
    "label": "AI-generated dish illustration"
  },
  "classic-pot-roast-with-carrots-and-onions": {
    "src": "assets/recipes/classic-pot-roast-with-carrots-and-onions.webp",
    "small": "assets/recipes/classic-pot-roast-with-carrots-and-onions-640.webp",
    "label": "AI-generated dish illustration"
  },
  "dairy-free-green-bean-casserole": {
    "src": "assets/recipes/dairy-free-green-bean-casserole.webp",
    "small": "assets/recipes/dairy-free-green-bean-casserole-640.webp",
    "label": "AI-generated dish illustration"
  },
  "crunchy-caramel-apple-pie": {
    "src": "assets/recipes/crunchy-caramel-apple-pie.webp",
    "small": "assets/recipes/crunchy-caramel-apple-pie-640.webp",
    "label": "AI-generated dish illustration"
  },
  "easy-one-pot-spicy-miso-ramen": {
    "src": "assets/recipes/easy-one-pot-spicy-miso-ramen.webp",
    "small": "assets/recipes/easy-one-pot-spicy-miso-ramen-640.webp",
    "label": "AI-generated dish illustration"
  },
  "freshly-milled-wheat-pancakes": {
    "src": "assets/recipes/freshly-milled-wheat-pancakes.webp",
    "small": "assets/recipes/freshly-milled-wheat-pancakes-640.webp",
    "label": "AI-generated dish illustration"
  },
  "gluten-free-chocolate-walnut-cookies": {
    "src": "assets/recipes/gluten-free-chocolate-walnut-cookies.webp",
    "small": "assets/recipes/gluten-free-chocolate-walnut-cookies-640.webp",
    "label": "AI-generated dish illustration"
  },
  "healthy-homemade-chocolate": {
    "src": "assets/recipes/healthy-homemade-chocolate.webp",
    "small": "assets/recipes/healthy-homemade-chocolate-640.webp",
    "label": "AI-generated dish illustration"
  },
  "gordon-ramsay-style-shepherds-pie": {
    "src": "assets/recipes/gordon-ramsay-style-shepherds-pie.webp",
    "small": "assets/recipes/gordon-ramsay-style-shepherds-pie-640.webp",
    "label": "AI-generated dish illustration"
  },
  "homemade-chocolate-granola": {
    "src": "assets/recipes/homemade-chocolate-granola.webp",
    "small": "assets/recipes/homemade-chocolate-granola-640.webp",
    "label": "AI-generated dish illustration"
  },
  "homemade-natural-cola-syrup": {
    "src": "assets/recipes/homemade-natural-cola-syrup.webp",
    "small": "assets/recipes/homemade-natural-cola-syrup-640.webp",
    "label": "AI-generated dish illustration"
  },
  "irish-potato-candy": {
    "src": "assets/recipes/irish-potato-candy.webp",
    "small": "assets/recipes/irish-potato-candy-640.webp",
    "label": "AI-generated dish illustration"
  },
  "instant-pot-vegetable-beef-soup": {
    "src": "assets/recipes/instant-pot-vegetable-beef-soup.webp",
    "small": "assets/recipes/instant-pot-vegetable-beef-soup-640.webp",
    "label": "AI-generated dish illustration"
  },
  "keto-bread": {
    "src": "assets/recipes/keto-bread.webp",
    "small": "assets/recipes/keto-bread-640.webp",
    "label": "AI-generated dish illustration"
  },
  "lazy-cake": {
    "src": "assets/recipes/lazy-cake.webp",
    "small": "assets/recipes/lazy-cake-640.webp",
    "label": "AI-generated dish illustration"
  },
  "pineapple-slices": {
    "src": "assets/recipes/pineapple-slices.webp",
    "small": "assets/recipes/pineapple-slices-640.webp",
    "label": "AI-generated dish illustration"
  },
  "peanut-butter-chocolate-chip-powerballs": {
    "src": "assets/recipes/peanut-butter-chocolate-chip-powerballs.webp",
    "small": "assets/recipes/peanut-butter-chocolate-chip-powerballs-640.webp",
    "label": "AI-generated dish illustration"
  },
  "lebanese-chicken-shawarma": {
    "src": "assets/recipes/lebanese-chicken-shawarma.webp",
    "small": "assets/recipes/lebanese-chicken-shawarma-640.webp",
    "label": "AI-generated dish illustration"
  },
  "perfect-all-butter-pie-crust": {
    "src": "assets/recipes/perfect-all-butter-pie-crust.webp",
    "small": "assets/recipes/perfect-all-butter-pie-crust-640.webp",
    "label": "AI-generated dish illustration"
  },
  "light-lemon-garlic-pasta-with-mushrooms-mini-scallops-and-tarragon": {
    "src": "assets/recipes/light-lemon-garlic-pasta-with-mushrooms-mini-scallops-and-tarragon.webp",
    "small": "assets/recipes/light-lemon-garlic-pasta-with-mushrooms-mini-scallops-and-tarragon-640.webp",
    "label": "AI-generated dish illustration"
  },
  "pumpkin-pie-bars-fresh-milled-flour": {
    "src": "assets/recipes/pumpkin-pie-bars-fresh-milled-flour.webp",
    "small": "assets/recipes/pumpkin-pie-bars-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "pineapple-upside-down-cake": {
    "src": "assets/recipes/pineapple-upside-down-cake.webp",
    "small": "assets/recipes/pineapple-upside-down-cake-640.webp",
    "label": "AI-generated dish illustration"
  },
  "pita-bread-freshly-milled-wheat": {
    "src": "assets/recipes/pita-bread-freshly-milled-wheat.webp",
    "small": "assets/recipes/pita-bread-freshly-milled-wheat-640.webp",
    "label": "AI-generated dish illustration"
  },
  "restaurant-teriyaki-sauce": {
    "src": "assets/recipes/restaurant-teriyaki-sauce.webp",
    "small": "assets/recipes/restaurant-teriyaki-sauce-640.webp",
    "label": "AI-generated dish illustration"
  },
  "rye-gingerbread-cookies-for-molding": {
    "src": "assets/recipes/rye-gingerbread-cookies-for-molding.webp",
    "small": "assets/recipes/rye-gingerbread-cookies-for-molding-640.webp",
    "label": "AI-generated dish illustration"
  },
  "sourdough-pumpkin-waffles": {
    "src": "assets/recipes/sourdough-pumpkin-waffles.webp",
    "small": "assets/recipes/sourdough-pumpkin-waffles-640.webp",
    "label": "AI-generated dish illustration"
  },
  "sausage-green-bean-potato-casserole": {
    "src": "assets/recipes/sausage-green-bean-potato-casserole.webp",
    "small": "assets/recipes/sausage-green-bean-potato-casserole-640.webp",
    "label": "AI-generated dish illustration"
  },
  "sourdough-discard-chocolate-chip-cookies-fresh-milled-flour": {
    "src": "assets/recipes/sourdough-discard-chocolate-chip-cookies-fresh-milled-flour.webp",
    "small": "assets/recipes/sourdough-discard-chocolate-chip-cookies-fresh-milled-flour-640.webp",
    "label": "AI-generated dish illustration"
  },
  "smoked-salmon-chowder": {
    "src": "assets/recipes/smoked-salmon-chowder.webp",
    "small": "assets/recipes/smoked-salmon-chowder-640.webp",
    "label": "AI-generated dish illustration"
  },
  "southern-shrimp-and-grits": {
    "src": "assets/recipes/southern-shrimp-and-grits.webp",
    "small": "assets/recipes/southern-shrimp-and-grits-640.webp",
    "label": "AI-generated dish illustration"
  },
  "traditional-bread-stuffing": {
    "src": "assets/recipes/traditional-bread-stuffing.webp",
    "small": "assets/recipes/traditional-bread-stuffing-640.webp",
    "label": "AI-generated dish illustration"
  },
  "vegan-sweet-potato-casserole-with-pecan-crumble": {
    "src": "assets/recipes/vegan-sweet-potato-casserole-with-pecan-crumble.webp",
    "small": "assets/recipes/vegan-sweet-potato-casserole-with-pecan-crumble-640.webp",
    "label": "AI-generated dish illustration"
  },
  "whole30-mongolian-beef-stir-fry": {
    "src": "assets/recipes/whole30-mongolian-beef-stir-fry.webp",
    "small": "assets/recipes/whole30-mongolian-beef-stir-fry-640.webp",
    "label": "AI-generated dish illustration"
  }
}
;
const fallback='assets/recipe-photo-pending.svg';
// Temporary presentation choice; retain generated artwork provenance in the catalog.
const showGeneratedCaption=false;
let dbPromise;
function db(){if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{if(!window.indexedDB){reject(Error('Local photo storage is unavailable.'));return;}const req=indexedDB.open((globalThis.FamilyKitchen?.key('haven-creek-recipe-photos')??'haven-creek-recipe-photos'),1);req.onupgradeneeded=()=>req.result.createObjectStore('photos');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(Error('Local photo storage is unavailable.'));});return dbPromise;}
async function transact(mode,action){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction('photos',mode);const req=action(tx.objectStore('photos'));tx.oncomplete=()=>resolve(req.result);tx.onerror=tx.onabort=()=>reject(Error('Could not access local photo storage.'));});}
function placeholder(category){
 const label=String(category||'Family recipe').slice(0,42).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
 <rect width="640" height="480" fill="#faf3e4"/><rect x="24" y="24" width="592" height="432" rx="10" fill="none" stroke="#bf955e" stroke-width="2"/>
 <g fill="none" stroke="#235049" stroke-width="5" stroke-linecap="round">
 <path d="M210 234h220M224 220a96 96 0 0 1 192 0Z"/><circle cx="320" cy="112" r="11"/>
 <path d="M247 198q8-32 41-45M299 268h42"/></g>
 <g text-anchor="middle" fill="#173e38"><text x="320" y="327" font-family="Georgia,serif" font-size="${label.length>27?22:32}">${label}</text>
 <text x="320" y="395" font-family="sans-serif" font-size="16" letter-spacing="4">HAVEN CREEK FARM</text></g></svg>`;
 return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
}
function shared(r){return Object.hasOwn(catalog,r.id)?catalog[r.id]:{src:placeholder(r.category),label:'Photo needed'};}
function questionDone(q,a){
 return !!a&&((q.mode==='confirm'&&a.choice==='right')||(a.choice==='change'&&typeof a.text==='string'&&!!a.text.trim()));
}
function eligible(r,review,questions=[]){
 if(questions.length){
  let answers;
  try{answers=JSON.parse(review?.answers);}catch{return false;}
  if(!Array.isArray(answers)||!questions.every((q,i)=>questionDone(q,answers[i])))return false;
 }
 if(!review)return r.status==='reviewed';
 return ['done','checked'].includes(review.state)&&!!review.title?.trim()&&!!review.ingredients?.trim()&&!!review.directions?.trim();
}
function currentReview(id){
 try{
  const log=JSON.parse(localStorage.getItem((globalThis.FamilyKitchen?.key('hcf-review-v1')??'hcf-review-v1'))||'{}');
  return log.events?.filter(e=>e.recipeId===id).at(-1)?.after;
 }catch{return {state:'pending'};}
}
function dimensions(width,height,thumb){
 if(!(width>0&&height>0))throw Error('The photo could not be opened.');
 const w=thumb?Math.min(width,height*4/3):width,h=thumb?w*3/4:height;
 const scale=thumb?Math.min(1,640/w):Math.min(1,1600/Math.max(w,h));
 return [(width-w)/2,(height-h)/2,w,h,Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale))];
}
async function encode(bitmap,thumb){
 const [x,y,w,h,width,height]=dimensions(bitmap.width,bitmap.height,thumb);
 const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
 const ctx=canvas.getContext('2d');
 if(!ctx)throw Error('Photo processing is unavailable.');
 ctx.imageSmoothingQuality='high';
 ctx.drawImage(bitmap,x,y,w,h,0,0,width,height);
 return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
  if(blob?.size&&blob.type==='image/webp')resolve(blob);
  else reject(Error('This browser could not save a WebP photo.'));
 },'image/webp',thumb ? .84 : .9));
}
async function prepare(file){
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||!file.size||file.size>20*1024*1024)throw Error('Choose a JPEG, PNG or WebP photo up to 20 MB.');
 const bitmap=await createImageBitmap(file);
 try{return {full:await encode(bitmap,false),small:await encode(bitmap,true)};}
 finally{bitmap.close();}
}
function choose(record,full){
 if(record instanceof Blob)return record;
 return full?record?.full:(record?.small||record?.full);
}
async function save(id,file){
 const record=await prepare(file);
 await transact('readwrite',s=>s.put(record,id));
}
function editor(r,photo,review,questions){
 const el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
 const root=el('div');root.className='photo-editor';
 const status=el('p');status.setAttribute('role','status');
 const label=el('label','Choose a finished-dish photo');
 const input=el('input');input.type='file';input.accept='image/jpeg,image/png,image/webp';
 label.append(input);
 const clear=el('button','Remove my photo');clear.type='button';
 const allowed=()=>Array.isArray(questions)&&eligible(r,currentReview(r.id)||review,questions);
 const help=el('p','Checking review status…');
 function update(){
  input.disabled=!allowed();
  help.textContent=input.disabled?'Finish the recipe review before adding a dish photo.':'Center the dish for the thumbnail. The full photo and thumbnail stay in this browser.';
 }
 input.disabled=true;
 if(questions)update();
 else fetch('review-data.json',{cache:'no-cache'}).then(response=>{
  if(!response.ok)throw Error();
  return response.json();
 }).then(data=>{
  questions=data.records.find(item=>item.id===r.id)?.questions;
  if(!Array.isArray(questions))throw Error();
  update();
 }).catch(()=>{help.textContent='Could not check review status. Reopen the recipe to try again.';});
 async function change(file){
  input.disabled=clear.disabled=true;
  try{
   if(file){
    if(!allowed())throw Error('Finish the review first.');
    await save(r.id,file);
   }else await remove(r.id);
   await refresh(photo,r);
   for(const other of document.querySelectorAll('figure.recipe-photo'))if(other!==photo&&other.dataset.recipeId===r.id)await refresh(other,r);
   status.textContent=file?'Family photo and thumbnail saved on this device.':'Local photo removed.';
  }catch(e){status.textContent=e.message||'Could not change the photo.';}
  finally{clear.disabled=false;input.disabled=!allowed();input.value='';}
 }
 input.onchange=()=>{if(input.files.length)change(input.files[0]);};
 clear.onclick=()=>change(null);
 root.append(help,label,clear);
 for(const full of [false,true]){
  const button=el('button',full?'Download full photo':'Download thumbnail');button.type='button';
  button.onclick=async()=>{
   try{
    const record=await transact('readonly',s=>s.get(r.id));
    if(!record)throw Error('Choose a family photo first.');
    const blob=!full&&record instanceof Blob?(await prepare(record)).small:choose(record,full);
    const link=el('a');link.href=URL.createObjectURL(blob);
    link.download=r.id+(full?'':'-640')+'.webp';link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
   }catch(e){status.textContent=e.message;}
  };
  root.append(button);
 }
 root.append(status);
 return root;
}
function set(figure,r,src,label,small=null){const img=figure.querySelector('img'),cap=figure.querySelector('figcaption');if(figure.dataset.objectUrl){URL.revokeObjectURL(figure.dataset.objectUrl);delete figure.dataset.objectUrl;}img.removeAttribute('srcset');img.removeAttribute('sizes');if(small&&!figure.dataset.fullResolution){img.sizes='(max-width: 700px) 100vw, 640px';img.srcset=small+' 640w, '+src+' 1448w';}img.src=src;img.alt=label==='Photo needed'?'Recipe photo not yet available':r.title+' — '+label;cap.textContent=label;cap.hidden=!showGeneratedCaption&&label==='AI-generated dish illustration';cap.style.display=cap.hidden?'none':'';}
async function refresh(figure,r){const a=shared(r);set(figure,r,a.src,a.label,a.small);try{const blob=choose(await transact('readonly',s=>s.get(r.id)),figure.dataset.fullResolution);if(blob instanceof Blob){const src=URL.createObjectURL(blob);set(figure,r,src,'Family photo · local');figure.dataset.objectUrl=src;}}catch{}}
function figure(r,{fullResolution=false}={}){const f=document.createElement('figure');if(fullResolution)f.dataset.fullResolution='true';f.className='recipe-photo';f.dataset.recipeId=r.id;const img=document.createElement('img'),cap=document.createElement('figcaption');img.loading='lazy';img.width=1448;img.height=1086;f.append(img,cap);img.addEventListener('error',()=>{if(img.src.endsWith(fallback))return;if(!img.src.startsWith('data:'))set(f,r,placeholder(r.category),'Photo needed');else set(f,r,fallback,'Photo needed');});refresh(f,r);return f;}
async function remove(id){await transact('readwrite',s=>s.delete(id));}
return {figure,refresh,remove,editor,questionDone,eligible,prepare,choose,dimensions,placeholder};
})();
