'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const Core=require('./kitchen-display.js');

test('scales ingredient quantities including fractions and ranges',()=>{
 assert.equal(Core.scaleIngredient('1 cup broth',2),'2 cup broth');
 assert.equal(Core.scaleIngredient('1½ cups flour',2),'3 cups flour');
 assert.equal(Core.scaleIngredient('3½–4 lb chuck roast',2),'7–8 lb chuck roast');
 assert.equal(Core.scaleIngredient('1/2 tsp salt',1.5),'¾ tsp salt');
 assert.equal(Core.scaleIngredient('Olive oil',2),'Olive oil');
});

test('extracts cook-step timer chips from written times',()=>{
 const times=Core.extractTimes('Return the roast and simmer gently for 1 hr 30 min until tender.');
 assert.equal(times.length,1);
 assert.match(times[0].label,/1 hr 30 min/);
 assert.equal(times[0].ms,90*60000);
 const range=Core.extractTimes('Bake 35–45 minutes until golden.');
 assert.equal(range[0].ms,45*60000);
 const hours=Core.extractTimes('Cover and braise 2½–3 hours, turning halfway.');
 assert.ok(hours[0].ms>=3*3600000-1);
});

test('mixed-number durations keep the whole amount instead of the fraction alone',()=>{
 assert.equal(Core.extractTimes('1½ hours')[0].ms,90*60000);
 assert.equal(Core.extractTimes('2 ½ hours')[0].ms,150*60000);
 assert.equal(Core.extractTimes('2 1/2 hours')[0].ms,150*60000);
 assert.equal(Core.extractTimes('1 1/4 hours')[0].ms,75*60000);
 assert.equal(Core.extractTimes('3 1/2 minutes')[0].ms,210*1000);
 const range=Core.extractTimes('Bake 1 to 1½ hours');
 assert.ok(range.length>=1);
 assert.equal(range[0].ms,90*60000);
 assert.match(range[0].label,/1 to 1½ hours|1½ hours/);
 const prep=Core.estimateMinutes({instructions:['Simmer 1½ hours.','Rest 1 1/4 hours.']});
 assert.equal(prep,165);
});

test('reads oven temperature and estimates a prep window from recipe text',()=>{
 const recipe={
  title:'Classic Pot Roast',
  yield:'6 servings',
  servings:6,
  instructions:['Heat oven to 350°F.','Cover and braise 2½–3 hours.']
 };
 assert.equal(Core.ovenTemp(recipe),'350°F');
 assert.ok(Core.estimateMinutes(recipe)>=45);
 assert.equal(Core.formatClock(252000),'04:12');
 assert.equal(Core.formatClock(5885000),'1:38:05');
});

test('scan summary uses existing stage labels and plain totals only',()=>{
 require('./scan-progress.js');
 const summary=Core.scanSummary([
  {job:{state:'queued',stage:'queued'}},
  {job:{state:'queued',stage:'queued'}},
  {job:{state:'leased',stage:'structuring',stageLabel:'Structuring recipe…'}},
  {job:{state:'done',stage:'ready'}},
  {id:'secret',job:{state:'done',stage:'ready'},fields:{title:'Private card title'}}
 ]);
 assert.equal(summary.waiting,2);
 assert.equal(summary.ready,2);
 assert.equal(summary.processing,true);
 assert.equal(summary.stageLabel,'Structuring recipe…');
 assert.equal(Core.STAGE_LABELS.queued,'Queued for the reader');
 assert.equal(Core.STAGE_LABELS.reading_pages,'Reading now');
 assert.equal(Core.STAGE_LABELS.verifying,'Verifying ingredients & quantities…');
 assert.equal(Core.canShowScans(null),false);
 assert.equal(Core.canShowScans({captures:true,captureAPI:{list(){}}}),true);
});

test('guest-safe recipe projection drops notes, contributors and source documents',()=>{
 const safe=Core.guestSafeRecipe({
  id:'classic-pot-roast-with-carrots-and-onions',
  title:'Classic Pot Roast with Carrots and Onions',
  yield:'6 servings',
  servings:6,
  contributor:'Sample Cook',
  notes:['Private note'],
  family_story:'Family story',
  ingredients:[{text:'3½–4 lb boneless chuck roast'}],
  instructions:['Heat oven to 350°F.']
 });
 assert.equal(safe.title,'Classic Pot Roast with Carrots and Onions');
 assert.equal(safe.contributor,undefined);
 assert.equal(safe.notes,undefined);
 assert.equal(safe.family_story,undefined);
 assert.deepEqual(safe.ingredients,[{text:'3½–4 lb boneless chuck roast'}]);
});

test('RecipeMedia is attached for wall and idle photo lookup',()=>{
 const vm=require('node:vm');
 const source=fs.readFileSync(__dirname+'/recipe-media.js','utf8');
 const window={};
 vm.runInNewContext(source,{Blob,window,document:{createElement(){return {append(){},querySelector(){return null},querySelectorAll(){return []},dataset:{},addEventListener(){}};}}});
 assert.equal(typeof window.RecipeMedia,'object');
 assert.equal(typeof window.RecipeMedia.figure,'function');
 const media=fs.readFileSync(__dirname+'/recipe-media.js','utf8');
 const js=fs.readFileSync(__dirname+'/kitchen-display.js','utf8');
 assert.ok(media.includes("window.RecipeMedia=RecipeMedia"));
 assert.ok(js.includes("typeof RecipeMedia!=='undefined'"));
 assert.ok(js.includes('root.RecipeMedia'));
 assert.ok(js.includes('media.figure(recipe)'));
});

test('wall UAT layout, timer contrast and wrap rules are present',()=>{
 const css=fs.readFileSync(__dirname+'/kitchen-display.css','utf8');
 assert.ok(css.includes('background: transparent'));
 assert.ok(css.includes('article.timer-card'));
 assert.ok(css.includes('overflow-wrap: normal'));
 assert.ok(css.includes('word-break: normal'));
 assert.ok(css.includes('@media (min-width: 64rem) and (min-height: 46rem)'));
 assert.ok(css.includes('calc(100dvh - var(--suite-rail-h, 3.75rem))'));
 assert.ok(css.includes('--suite-rail-h: 3.75rem'));
 assert.ok(css.includes('@media (max-width: 48rem)'));
 assert.ok(css.includes('@media (max-width: 640px)'));
 assert.ok(css.includes('min-height: 3.5rem'));
 assert.ok(css.includes('background: #ffffff1f'));
 assert.ok(css.includes('body.wall-view #wall .wall-top button:hover'));
 assert.ok(css.includes('body.cook-view #cook .cook-top button:hover'));
 assert.ok(css.includes('body.large-text .timer-card'));
 assert.ok(css.includes('body.large-text .cook-bottom'));
 assert.ok(fs.readFileSync(__dirname+'/kitchen-display.js','utf8').includes('large-text'));
 const suite=fs.readFileSync(__dirname+'/family/suite/suite-rail.css','utf8');
 assert.ok(suite.includes('--suite-rail-h: 3.75rem'));
});

test('kitchen display assets stay CSP-safe and wired on kitchen pages',()=>{
 for(const page of ['index.html','scan.html','review.html']){
  const html=fs.readFileSync(__dirname+'/'+page,'utf8');
  assert.ok(html.includes('kitchen-display.css'),page);
  assert.ok(html.includes('kitchen-display.js'),page);
  assert.ok(!/user-scalable\s*=\s*no/.test(html),page);
  assert.ok(!/maximum-scale/.test(html),page);
 }
 const index=fs.readFileSync(__dirname+'/index.html','utf8');
 assert.ok(index.includes('view=wall')||index.includes('data-view="wall"'));
 assert.ok(index.includes('id="wall"'));
 assert.ok(index.includes('id="cook"'));
 assert.ok(!/<script(?![^>]*src=)/i.test(index.replace(/<script defer src="[^"]+"><\/script>/g,'')));
 const css=fs.readFileSync(__dirname+'/kitchen-display.css','utf8');
 const js=fs.readFileSync(__dirname+'/kitchen-display.js','utf8');
 assert.ok(css.includes('body[data-mode="kitchen"]'));
 assert.ok(css.includes('--kitchen-touch-target: 3.5rem'));
 assert.ok(css.includes('prefers-reduced-motion'));
 assert.ok(css.includes('forced-colors'));
 assert.ok(!js.includes('innerHTML'));
 assert.ok(!js.includes('.style.'));
 assert.ok(js.includes('textContent'));
 assert.ok(js.includes("wakeLock.request('screen')"));
});
