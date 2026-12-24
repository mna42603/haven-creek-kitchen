'use strict';
// Regression tests for #77 (sorting and fill notes from the #74 review).
// Optional. Supply playwright-core on NODE_PATH and CHROME_PATH if using system Chrome.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFile}=require('node:fs/promises');
const {join,extname}=require('node:path');
let chromium;
try{({chromium}=require('playwright-core'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}

async function serve(t){
 const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml'};
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const allowed=/^\/(?:scan\.html|[\w-]+\.css|(?:recipe-sources|scanner|scan-progress|cookbook-art|fraction-review|header-menu|printed-reader|capture-[\w-]+|assets\/ocrad)\.js|assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|svg|woff2))$/;
  if(req.method==='GET'&&allowed.test(path)){
   const file=await readFile(join(__dirname,path)).catch(()=>null);
   if(file)return res.writeHead(200,{'Content-Type':types[extname(path)]}).end(file);
  }
  res.writeHead(404).end();
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>server.close());
 return 'http://127.0.0.1:'+server.address().port+'/scan.html';
}

const line=(raw,extra={})=>({raw,pageId:'p1',box:[0,0,1,0.1],...extra});

test('reader sorting notes from the #74 review',{skip:chromium?false:'Supply playwright-core to run'},async t=>{
 const url=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(url);
 const fields=rows=>page.evaluate(rows=>readerFields(rows.map(e=>({e,text:readerText(e)}))),rows);
 const all=f=>[f.title,f.yield||'',...f.ingredients,...f.instructions,...f.notes];

 await t.test('note 1: a struck line is flagged in the panel',async()=>{
  const flags=await page.evaluate(()=>[
   readerFlags({struck:true},'1 cup sugar'),
   readerFlags({struck:false},'1 cup sugar'),
   readerFlags({},'1 cup sugar')
  ]);
  assert.ok(flags[0].includes('Crossed out on the card, not filled in'),JSON.stringify(flags));
  assert.ok(!flags[1].includes('Crossed out on the card, not filled in'));
  assert.ok(!flags[2].includes('Crossed out on the card, not filled in'));
 });

 await t.test('note 2: the heading path keeps yield and moves unplaced lines to notes',async()=>{
  const rows=['Oatmeal Cookies','From Aunt May','Makes 24 cookies','Ingredients','1 cup oats','Directions','Mix well.','Nutrition','Calories 100'].map(r=>line(r));
  const f=await fields(rows);
  assert.equal(f.title,'Oatmeal Cookies');
  assert.equal(f.yield,'Makes 24 cookies');
  assert.deepEqual(f.ingredients,['1 cup oats']);
  assert.deepEqual(f.instructions,['Mix well.']);
  assert.ok(f.notes.includes('From Aunt May'),JSON.stringify(f));
  assert.ok(f.notes.includes('Calories 100'),JSON.stringify(f));
  for(const r of rows.map(e=>e.raw).filter(r=>!/^(ingredients|directions|nutrition)$/i.test(r)))
   assert.ok(all(f).includes(r),'lost: '+r+' in '+JSON.stringify(f));
 });

 await t.test('note 2: yield with extra info keeps both parts',async()=>{
  const f=await fields(['Tea Bread','Serves 8 | warm','Ingredients','2 cups flour'].map(r=>line(r)));
  assert.equal(f.yield,'Serves 8');
  assert.ok(f.notes.includes('warm'),JSON.stringify(f));
  assert.deepEqual(f.ingredients,['2 cups flour']);
 });

 await t.test('note 2: confirming fills the yield field',async()=>{
  await page.evaluate(rows=>{
   readerSuggestions=rows.map(e=>({e,text:readerText(e)}));
   for(const k of ['title','yield','ingredients','instructions','notes'])document.getElementById(k).value='';
  },['Oatmeal Cookies','Makes 24 cookies','Ingredients','1 cup oats'].map(r=>line(r)));
  page.once('dialog',d=>d.accept());
  await page.evaluate(()=>document.getElementById('use-reader-suggestions').click());
  await page.waitForFunction(()=>document.getElementById('ingredients').value!=='');
  assert.equal(await page.inputValue('#yield'),'Makes 24 cookies');
 });

 await t.test('note 3: numbered steps go to directions',async()=>{
  const f=await fields(['Weeknight Soup','1 onion','1. Preheat the oven','2) Mix well','3. Serve warm'].map(r=>line(r)));
  assert.equal(f.title,'Weeknight Soup');
  assert.deepEqual(f.ingredients,['1 onion']);
  assert.deepEqual(f.instructions,['1. Preheat the oven','2) Mix well','3. Serve warm']);
 });

 await t.test('note 3: numbered amounts are still ingredients',async()=>{
  const f=await fields(['Cake','1.5 cups flour','2 1/2 cups sugar','1/2 tsp salt'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['1.5 cups flour','2 1/2 cups sugar','1/2 tsp salt']);
  assert.deepEqual(f.instructions,[]);
 });

 await t.test('note 5: help text says saving a new version hides old suggestions',async()=>{
  const text=await page.textContent('#reader-suggestions-note');
  assert.match(text,/save a new version, these suggestions are hidden/);
 });


 await t.test('note 4: a title that starts with a verb is the title',async()=>{
  const f=await fields(['Bake Sale Brownies','1 cup flour','2 eggs','Mix well','Bake at 350 F'].map(r=>line(r)));
  assert.equal(f.title,'Bake Sale Brownies');
  assert.deepEqual(f.ingredients,['1 cup flour','2 eggs']);
  assert.deepEqual(f.instructions,['Mix well','Bake at 350 F']);
 });

 await t.test('note 4: a first line that starts with an amount or is a direction sentence is not the title',async()=>{
  let f=await fields(['2 cups flour','Stir well'].map(r=>line(r)));
  assert.equal(f.title,'');
  assert.deepEqual(f.ingredients,['2 cups flour']);
  f=await fields(['Preheat oven to 350.','Mix flour and sugar'].map(r=>line(r)));
  assert.equal(f.title,'');
  assert.deepEqual(f.instructions,['Preheat oven to 350.','Mix flour and sugar']);
 });

 await t.test('note 4: after a direction line, later lines stay in directions until a notes heading',async()=>{
  const f=await fields(['Oat Bars','2 cups oats','Stir until smooth','Into the pan for 20 minutes','Until golden on top','Notes','Keeps 3 days'].map(r=>line(r)));
  assert.equal(f.title,'Oat Bars');
  assert.deepEqual(f.ingredients,['2 cups oats']);
  assert.deepEqual(f.instructions,['Stir until smooth','Into the pan for 20 minutes','Until golden on top']);
  assert.deepEqual(f.notes,['Keeps 3 days']);
 });

 await t.test('note 4: a directions heading still starts directions, and later lines follow it',async()=>{
  const f=await fields(['Rolls','3 cups flour','Directions','Shape the dough','Onto a greased tray'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['3 cups flour']);
  assert.deepEqual(f.instructions,['Shape the dough','Onto a greased tray']);
 });

 await t.test('#105: numbered ingredient lists stay in ingredients',async()=>{
  const f=await fields(['Fruit Salad','12) eggs','3. apples','2. bananas'].map(r=>line(r)));
  assert.equal(f.title,'Fruit Salad');
  assert.deepEqual(f.ingredients,['12) eggs','3. apples','2. bananas']);
  assert.deepEqual(f.instructions,[]);
 });

 await t.test('#105: numbered steps still go to directions, and later lines follow them',async()=>{
  const f=await fields(['Pear Crisp','4 pears','1. Preheat the oven','Spread in dish','2) Bake 30 minutes'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['4 pears']);
  assert.deepEqual(f.instructions,['1. Preheat the oven','Spread in dish','2) Bake 30 minutes']);
 });

 await t.test('#105: a leading yield line does not take the title',async()=>{
  const f=await fields(['Serves 4','Tomato Soup','2 tomatoes','Simmer 20 minutes'].map(r=>line(r)));
  assert.equal(f.yield,'Serves 4');
  assert.equal(f.title,'Tomato Soup');
  assert.deepEqual(f.ingredients,['2 tomatoes']);
  assert.deepEqual(f.instructions,['Simmer 20 minutes']);
 });


 await t.test('#113 F1: numbered steps without a listed verb go to directions',async()=>{
  let f=await fields(['Butter Cookies','2 cups flour','1 cup butter','1. In large bowl, cream butter','2. Add flour slowly'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['2 cups flour','1 cup butter']);
  assert.deepEqual(f.instructions,['1. In large bowl, cream butter','2. Add flour slowly']);
  f=await fields(['Drop Biscuits','2 cups flour','1. Into the oven for 10 minutes','2. Cool on rack'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['2 cups flour']);
  assert.deepEqual(f.instructions,['1. Into the oven for 10 minutes','2. Cool on rack']);
  f=await fields(['Quick Slaw','1 cabbage','1. Shredded cabbage goes into a large bowl with the dressing'].map(r=>line(r)));
  assert.deepEqual(f.instructions,['1. Shredded cabbage goes into a large bowl with the dressing'])
 });

 await t.test('#113 F1: numbered ingredient lists still stay in ingredients (#105)',async()=>{
  const f=await fields(['Fruit Bowl','12) eggs','3. apples','2) cups flour','1. ripe banana','4. large red onions'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['12) eggs','3. apples','2) cups flour','1. ripe banana','4. large red onions']);
  assert.deepEqual(f.instructions,[]);
 });

 await t.test('#113 F2: a yield line after the directions goes to yield',async()=>{
  const f=await fields(['Tomato Soup','2 tomatoes','Simmer 20 minutes','Serves 4'].map(r=>line(r)));
  assert.equal(f.yield,'Serves 4');
  assert.deepEqual(f.instructions,['Simmer 20 minutes']);
  // Only the first yield line is used; a later one stays where it was.
  const g=await fields(['Stew','1 onion','Simmer 1 hour','Serves 4','Makes 2 quarts'].map(r=>line(r)));
  assert.equal(g.yield,'Serves 4');
  assert.deepEqual(g.instructions,['Simmer 1 hour','Makes 2 quarts']);
  // After a Notes heading, a yield-like line stays in Notes.
  const h=await fields(['Stew','1 onion','Notes','Makes great leftovers'].map(r=>line(r)));
  assert.equal(h.yield,'');
  assert.deepEqual(h.notes,['Makes great leftovers']);
 });

 await t.test('#113 F3: a title ending in a period stays the title unless the line is a direction',async()=>{
  // Chosen rule: a trailing period alone does not disqualify a title. The period stays in the
  // suggested title so the card text is not rewritten. A direction sentence that ends in a
  // period is still not the title.
  let f=await fields(["Grandma's Pie.",'2 cups flour','Bake until golden'].map(r=>line(r)));
  assert.equal(f.title,"Grandma's Pie.");
  assert.deepEqual(f.ingredients,['2 cups flour']);
  assert.deepEqual(f.instructions,['Bake until golden']);
  f=await fields(['Oatmeal Cookies.','1 cup oats'].map(r=>line(r)));
  assert.equal(f.title,'Oatmeal Cookies.');
  f=await fields(['Preheat oven to 350.','Mix flour and sugar'].map(r=>line(r)));
  assert.equal(f.title,'');
  assert.deepEqual(f.instructions,['Preheat oven to 350.','Mix flour and sugar']);
 });

 await t.test('#113 F3: a direction-verb first line on a card with no title is not the title',async()=>{
  // Chosen rule: "Mix well" is a short instruction, so the title stays empty and the line goes
  // to Directions. Later amount lines still go to Ingredients. Verb-starting recipe names such
  // as "Bake Sale Brownies" and "Drop Biscuits" stay titles.
  let f=await fields(['Mix well','2 cups flour','Bake 10 minutes'].map(r=>line(r)));
  assert.equal(f.title,'');
  assert.deepEqual(f.ingredients,['2 cups flour']);
  assert.deepEqual(f.instructions,['Mix well','Bake 10 minutes']);
  f=await fields(['Stir until smooth','1 cup milk'].map(r=>line(r)));
  assert.equal(f.title,'');
  assert.deepEqual(f.ingredients,['1 cup milk']);
  assert.deepEqual(f.instructions,['Stir until smooth']);
  f=await fields(['Bake Sale Brownies','1 cup flour','2 eggs','Mix well','Bake at 350 F'].map(r=>line(r)));
  assert.equal(f.title,'Bake Sale Brownies');
  assert.deepEqual(f.ingredients,['1 cup flour','2 eggs']);
  f=await fields(['Drop Biscuits','2 cups flour','Mix well'].map(r=>line(r)));
  assert.equal(f.title,'Drop Biscuits');
  assert.deepEqual(f.ingredients,['2 cups flour']);
  assert.deepEqual(f.instructions,['Mix well']);
 });

 await t.test('#113 F4: the unused startsWithStepNumber helper is gone',async()=>{
  assert.equal(await page.evaluate(()=>typeof startsWithStepNumber),'undefined');
 });


 await t.test('#119 N1: short numbered steps that start with a preposition go to directions',async()=>{
  const f=await fields(['Oven Fries','2 potatoes','1. Into oven','2. In bowl','3. Until golden','4. On rack'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['2 potatoes']);
  assert.deepEqual(f.instructions,['1. Into oven','2. In bowl','3. Until golden','4. On rack']);
  // The lead-word check uses a real word boundary, not a backspace character.
  assert.equal(await page.evaluate(()=>STEP_LEAD_WORD.source.includes('\x08')),false);
  assert.equal(await page.evaluate(()=>STEP_LEAD_WORD.test('Into oven')&&!STEP_LEAD_WORD.test('Inside out')),true);
 });

 await t.test('#119 N1: short numbered ingredient lines still stay in ingredients',async()=>{
  const f=await fields(['Fruit Bowl','12) eggs','3. apples','1. ripe banana','2) cups flour'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['12) eggs','3. apples','1. ripe banana','2) cups flour']);
  assert.deepEqual(f.instructions,[]);
 });

 await t.test('#119 N2: known limit, some numbered ingredient lines go to directions',async()=>{
  // Recorded as a known limit: short ingredient phrases with a comma, phrases of 4 or more words,
  // and later numbered ingredients that follow them. Nothing fills until the owner confirms.
  let f=await fields(['Scone Mix','1. flour, sifted','2. raisins','3. butter, cold','4. nuts, optional'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,[]);
  assert.deepEqual(f.instructions,['1. flour, sifted','2. raisins','3. butter, cold','4. nuts, optional']);
  f=await fields(['Tomato Salad','1. large ripe red tomatoes','2. Salt and pepper to taste'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,[]);
  assert.deepEqual(f.instructions,['1. large ripe red tomatoes','2. Salt and pepper to taste']);
  // On their own, short phrases without a comma stay in ingredients.
  f=await fields(['Tomato Salad','2 tomatoes','1. Salt and pepper','2. pepper'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['2 tomatoes','1. Salt and pepper','2. pepper']);
 });

 await t.test('#119 N3: known limit, short numbered steps without a verb or lead word stay in ingredients',async()=>{
  const f=await fields(['Bread','500 g flour','1. Dough into pan','2. Overnight rest','3. Enjoy!'].map(r=>line(r)));
  assert.deepEqual(f.ingredients,['500 g flour','1. Dough into pan','2. Overnight rest','3. Enjoy!']);
  assert.deepEqual(f.instructions,[]);
 });

 await t.test('#119 N4: a direction sentence that starts with Serves or Makes is not the yield',async()=>{
  const sentences=['Makes a lovely gift for friends','Makes sure the pan is greased','Serves well with ice cream','Makes a great topping','Serves as a side dish','Makes the house smell wonderful','Makes it crispier'];
  const f=await fields(['Gift Cookies','2 cups flour','Bake 10 minutes',...sentences].map(r=>line(r)));
  assert.equal(f.yield,'');
  assert.deepEqual(f.instructions,['Bake 10 minutes',...sentences]);
 });

 await t.test('#119 N4: real yield lines after the directions still go to yield',async()=>{
  for(const y of ['Serves 4','Serves 4-6','Serves about 6','Makes 2 dozen','Makes 24 cookies','Makes one 9-inch pie','Yield: 12 cookies','Yield 12']){
   const f=await fields(['Tomato Soup','2 tomatoes','Simmer 20 minutes',y].map(r=>line(r)));
   assert.equal(f.yield,y,y);
   assert.deepEqual(f.instructions,['Simmer 20 minutes'],y);
  }
  // Before the directions, the ingredients-section yield rule is unchanged.
  const g=await fields(['Serves 4','Tomato Soup','2 tomatoes'].map(r=>line(r)));
  assert.equal(g.yield,'Serves 4');
  assert.equal(g.title,'Tomato Soup');
 });

 await t.test('#119 N4: widened amounts after the directions go to yield',async()=>{
  for(const y of ['Makes enough for 6','Makes enough for four','Makes several dozen cookies','Serves many','Makes plenty for a crowd','Makes lots of leftovers','Makes ~4','Makes twenty cookies','Serves thirteen','Serves a family of 4','Serves the whole family']){
   const f=await fields(['Tomato Soup','2 tomatoes','Simmer 20 minutes',y].map(r=>line(r)));
   assert.equal(f.yield,y,y);
   assert.deepEqual(f.instructions,['Simmer 20 minutes'],y);
  }
 });

 assert.deepEqual(errors,[]);
});
