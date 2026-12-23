'use strict';
// Photo-first capture, pizza tracker, batch chips and review confirm (#141).
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFile}=require('node:fs/promises');
const {join,extname}=require('node:path');
let chromium;
try{({chromium}=require('playwright-core'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}

async function serve(t){
 const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2'};
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const allowed=/^\/(?:scan\.html|review\.html|index\.html|[\w-]+\.css|(?:recipe-sources|scanner|scan-progress|cookbook-art|fraction-review|header-menu|review|review-home|recipe-media|kitchen|ingredients|meal-choices|recipe-steps|printed-reader)\.js|assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|svg|woff2)|recipes-preview\.json|review-data\.json)$/;
  if(req.method==='GET'&&allowed.test(path)){
   const file=await readFile(join(__dirname,path==='/'?'index.html':path.slice(1))).catch(()=>null);
   if(file)return res.writeHead(200,{'Content-Type':types[extname(path)]||'application/json'}).end(file);
  }
  res.writeHead(404).end();
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>server.close());
 return 'http://127.0.0.1:'+server.address().port;
}

function mockFamily({job,counts}){
 window.FamilyKitchen={
  id:'test',name:'Synthetic Cook',key:k=>k+'-test',captures:true,recognition:true,reviews:true,guard:'g',
  people:[],
  captureAPI:{
   list:async()=>window.mockRows,
   counts:async()=>window.mockCounts,
   create:async id=>({id,version:1,pages:[],sources:[],text:'',fields:{}}),
   read:async id=>structuredClone(window.mockDrafts[id]),
   upload:async(id,key,file)=>{
    const draft=window.mockDrafts[id];
    const record={id:key,name:file.name,size:file.size,type:file.type,sha256:'abc'+key};
    if(!draft.sources.some(s=>s.id===key))draft.sources.push(record);
    window.mockFiles[key]=file;
    return record;
   },
   source:async(id,record)=>window.mockFiles[record.id],
   save:async(id,changes)=>{
    const draft=window.mockDrafts[id];
    return structuredClone(Object.assign(draft,changes,{version:changes.version+1}));
   },
   submit:async id=>{
    const draft=window.mockDrafts[id];
    draft.job=structuredClone(window.mockJob);
    window.mockRows=[{id,version:draft.version,updated:Date.now(),job:draft.job,title:'Card'}];
    return draft.job;
   }
  }
 };
 window.mockDrafts={};
 window.mockFiles={};
 window.mockJob=job;
 window.mockCounts=counts;
 window.mockRows=[];
 const origCreate=FamilyKitchen.captureAPI.create;
 FamilyKitchen.captureAPI.create=async id=>{
  const created=await origCreate(id);
  window.mockDrafts[id]=created;
  return created;
 };
}

async function card(page,name){
 const data=await page.evaluate(label=>{
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  canvas.width=320;canvas.height=240;
  ctx.fillStyle='#333';ctx.fillRect(0,0,320,240);
  ctx.fillStyle='#fff';ctx.fillRect(20,20,280,200);
  ctx.fillStyle='black';ctx.font='28px sans-serif';ctx.fillText(label,50,90);
  return canvas.toDataURL().split(',')[1];
 },name);
 return {name:name+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')};
}

async function fits(page){
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'Horizontal overflow by '+overflow+'px');
}

async function trackerFits(page){
 const report=await page.evaluate(()=>{
  const wordChar=ch=>/[0-9A-Za-z]/.test(ch);
  function midWordBreaks(el){
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
   while(walker.nextNode()){
    const node=walker.currentNode,text=node.textContent||'';
    const range=document.createRange();
    let prevTop=null,prevChar='';
    for(let i=0;i<text.length;i++){
     range.setStart(node,i);range.setEnd(node,i+1);
     const rect=range.getBoundingClientRect();
     if(!rect.width&&!rect.height)continue;
     const ch=text[i];
     if(prevTop!==null&&Math.abs(rect.top-prevTop)>2&&wordChar(prevChar)&&wordChar(ch))return text;
     prevTop=rect.top;prevChar=ch;
    }
   }
   return '';
  }
  const root=document.documentElement;
  const tracker=[...document.querySelectorAll('.pizza-tracker')].find(el=>!el.hidden&&el.querySelector('.pizza-step-label'));
  const steps=tracker&&tracker.querySelector('.pizza-tracker-steps');
  const nodes=tracker?[...tracker.querySelectorAll('.pizza-step-label,.real,.pizza-chip,.pizza-tracker-actions a,.pizza-tracker-actions button,.pizza-batch-list a,.pizza-flag-badge,.press-heading,.press-status,.press-meta')]:[];
  const marks=steps?getComputedStyle(steps):null;
  return {
   pageOverflow:root.scrollWidth-root.clientWidth,
   trackerOverflow:tracker?tracker.scrollWidth-tracker.clientWidth:null,
   stepsWidth:steps?steps.clientWidth:null,
   columns:marks?marks.gridTemplateColumns:'',
   labels:tracker?[...tracker.querySelectorAll('.pizza-step-label,.real')].map(el=>({
    text:el.textContent,
    width:el.getBoundingClientRect().width,
    wrap:getComputedStyle(el).overflowWrap
   })):[],
   chips:tracker?[...tracker.querySelectorAll('.pizza-chip')].filter(el=>!el.hidden).map(el=>({
    text:el.textContent,wrap:getComputedStyle(el).overflowWrap
   })):[],
   breaks:nodes.map(el=>({text:el.textContent,broken:midWordBreaks(el)})).filter(item=>item.broken)
  };
 });
 assert.ok(report.pageOverflow<=0,'Horizontal overflow by '+report.pageOverflow+'px');
 assert.ok(report.trackerOverflow<=0,'Tracker overflow by '+report.trackerOverflow+'px');
 assert.equal(report.breaks.length,0,'Mid-word wrap: '+report.breaks.map(item=>item.broken).join(', '));
 for(const label of report.labels){
  assert.equal(label.wrap,'normal',label.text);
  assert.ok(label.width>0,label.text+' label width '+Math.round(label.width)+'px');
 }
 for(const chip of report.chips)assert.equal(chip.wrap,'normal',chip.text);
}

async function openSteps(page,root='#scan-tracker'){
 const details=page.locator(root+' .steps-disclosure');
 if(!(await details.count()))return;
 if(await details.locator('.pizza-tracker-steps').isVisible())return;
 await details.locator('summary').click();
}

test('photo-first process shows the five-step tracker and batch chips',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
 await page.addInitScript(mockFamily,{job:{state:'queued',stage:'queued',workerOnline:false,flaggedCount:0},counts:{waiting:2,active:0,readyForReview:1,completed:1}});
 await page.goto(origin+'/scan.html');
 await page.getByRole('heading',{name:'Add a recipe'}).waitFor();
 assert.equal(await page.getByText('Snap the card. We\'ll read it and check the measurements.').count(),1);
 assert.equal(await page.getByText('Keep all four corners in view.').count(),1);
 assert.equal(await page.getByRole('button',{name:'Read print'}).count(),0);
 assert.equal(await page.locator('[style]').count(),0);
 await page.setInputFiles('#camera',await card(page,'Oats'));
 await page.locator('#pages figure').first().waitFor();
 await page.getByRole('button',{name:'Process recipe'}).tap();
 await page.locator('#scan-tracker').waitFor();
 await page.getByText('You can leave this page. We\'ll keep going.').waitFor();
 await page.locator('.pizza-tracker-live').filter({hasText:/Waiting for scanner|waiting its turn|ahead in line/}).waitFor();
 assert.match(await page.locator('.pizza-tracker-live').textContent(),/Waiting for scanner|waiting its turn|ahead in line/);
 assert.match(await page.locator('.pizza-tracker-live').textContent(),/Waiting for scanner/);
 assert.equal(await page.locator('.pizza-tracker-live').getAttribute('aria-live'),'polite');
 assert.equal(await page.locator('#scan-tracker .press-status').count(),0);
 assert.equal(await page.locator('#scan-tracker .press-meta').count(),0);
 await openSteps(page);
 await page.locator('#scan-tracker .lab').filter({hasText:'Queued'}).waitFor();
 await page.getByText('Follow the steps').waitFor();
 await page.getByRole('button',{name:'2 waiting'}).tap();
 await page.locator('.pizza-batch-drawer').waitFor();
 await page.getByRole('button',{name:'1 ready to review'}).waitFor();
 await page.getByRole('button',{name:'1 completed'}).waitFor();
 await page.getByRole('button',{name:'Add another recipe'}).waitFor();
 await fits(page);

 await page.evaluate(()=>{
  window.mockJob={state:'leased',stage:'reading_pages',page:2,totalPages:3,flaggedCount:0};
  const id=Object.keys(window.mockDrafts)[0];
  window.mockDrafts[id].job=window.mockJob;
 });
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:window.mockJob,counts:window.mockCounts,uploaded:true,captureId:Object.keys(window.mockDrafts)[0]
 }));
 assert.match(await page.locator('.pizza-tracker-live').textContent(),/Reading page 2 of 3/);

 for(const stage of ['structuring','verifying','zoom_checking']){
  await page.evaluate(stage=>ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'leased',stage,flaggedCount:0},counts:window.mockCounts,uploaded:true
  }),stage);
  assert.match(await page.locator('.pizza-tracker-compact').textContent(),/Checking measurements/);
  const live=await page.locator('.pizza-tracker-live').textContent();
  if(stage==='structuring'){
   assert.equal(await page.locator('.press-heading').textContent(),'Organizing the recipe');
   assert.match(live,/ingredients and steps/);
  }
  if(stage==='verifying'){
   assert.equal(await page.locator('.press-heading').textContent(),'Verifying amounts');
   assert.match(live,/quantity against the card/);
  }
  if(stage==='zoom_checking'){
   assert.equal(await page.locator('.press-heading').textContent(),'Checking handwriting up close');
   assert.match(live,/handwritten amounts/);
  }
 }

 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'done',stage:'ready',flaggedCount:3},counts:{waiting:0,readyForReview:1,completed:0},
  uploaded:true,captureId:'cap-1'
 }));
 await page.getByRole('link',{name:'Review recipe'}).waitFor();
 assert.equal(await page.getByRole('link',{name:'Review recipe'}).getAttribute('href'),'review.html?capture=cap-1');
 assert.match(await page.locator('.pizza-flag-badge').textContent(),/3 ingredients to double-check/);

 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'manual',stage:'failed'},counts:window.mockCounts,uploaded:true,captureId:'cap-1',
  onRetry:()=>{window.retried=true}
 }));
 await page.locator('.pizza-tracker-live').filter({hasText:/photos are safe/i}).waitFor();
 await page.locator('.pizza-tracker-safe').filter({hasText:'Your photos are safe.'}).waitFor();
 await page.getByRole('button',{name:'Try again'}).tap();
 assert.equal(await page.evaluate(()=>window.retried),true);
 await page.getByRole('link',{name:'Type it instead'}).waitFor();
 await fits(page);
 const phoneColumns=await page.evaluate(()=>{
  const steps=document.querySelector('#scan-tracker .pizza-tracker-steps');
  return getComputedStyle(steps).gridTemplateColumns;
 });
 assert.equal(phoneColumns.split(' ').filter(Boolean).length,1,'Phone tracker should stack bookmarks so labels do not collide');
});

test('review confirm deep-link shows flags, decrements the counter and guides unchecked save',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
 page.on('dialog',d=>d.accept());
 await page.addInitScript(()=>{
  window.FamilyKitchen={
   id:'cook',name:'Synthetic Cook',reviews:true,captures:true,guard:'g',people:[],key:k=>k+'-test',
   captureAPI:{
    counts:async()=>({waiting:0,active:0,readyForReview:1,completed:0}),
    list:async()=>[{id:'cap-9',job:{state:'done',stage:'ready',flaggedCount:1}}],
    read:async()=>({
     id:'cap-9',version:2,text:'1/2 cup oats',
     fields:{title:'Oat bowl',yield:'1 bowl',ingredients:'1/2 cup oats',instructions:'Stir.'},
     pages:[],sources:[],
     job:{state:'done',stage:'ready',flaggedCount:1,result:{recipe:{
      title:'Oat bowl',yield:'1 bowl',
      ingredients:[{raw:'1/2 cup oats',uncertain:true,review_reasons:['Check the fraction']}],
      steps:['Stir.']
     }}}
    })
   }
  };
  const original=window.fetch;
  window.fetch=async(url,opts)=>{
   const path=String(url);
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/')&&opts?.method==='POST'){
    return new Response(JSON.stringify({
     id:'rev-1',captureId:'cap-9',version:1,owner:true,approved:false,published:false,
     fields:{title:'Oat bowl',yield:'1 bowl',ingredients:'1/2 cup oats',instructions:'Stir.',source:'',family:'',story:'',notes:'',type:'handwritten'},
     text:'1/2 cup oats',pages:[],questions:[],history:[],
     recipe:{ingredients:[{raw:'1/2 cup oats',uncertain:true,review_reasons:['Check the fraction']}],steps:['Stir.']}
    }),{status:200,headers:{'Content-Type':'application/json'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/'))return new Response(JSON.stringify([{id:'rev-1',captureId:'cap-9',version:2,title:'Oat bowl',owner:true}]),{status:200,headers:{'Content-Type':'application/json'}});
   if(path.includes('/api/revisions/'))return new Response(JSON.stringify({
    id:'rev-1',captureId:'cap-9',version:1,owner:true,fields:{title:'Oat bowl',yield:'1 bowl',ingredients:'1/2 cup oats',instructions:'Stir.'},
    text:'1/2 cup oats',pages:[],questions:[],history:[],
    recipe:{ingredients:[{raw:'1/2 cup oats',uncertain:true,review_reasons:['Check the fraction']}]}
   }),{status:200,headers:{'Content-Type':'application/json'}});
   return original(url,opts);
  };
 });
 await page.goto(origin+'/review.html?capture=cap-9');
 await page.locator('#review-confirm').getByText(/ingredient to double-check|ingredients to double-check/).waitFor();
 await page.locator('#review-confirm').getByText('Check this').waitFor();
 await page.locator('#review-confirm').getByText('Check the fraction').waitFor();
 assert.equal(await page.locator('[style]').count(),0);
 await page.getByRole('button',{name:'Looks right'}).tap();
 await page.locator('#review-confirm').getByText('Nothing to double-check. Review and save.').waitFor();
 await page.getByText('More details').tap();
 await fits(page);

 await page.goto(origin+'/review.html?capture=cap-9');
 await page.locator('#review-confirm').getByText(/ingredient to double-check|ingredients to double-check/).waitFor();
 await page.getByRole('button',{name:'Save to cookbook'}).tap();
 await page.locator('#review-confirm .confirm-save-hint').getByText('Tap Looks right or Edit on the highlighted ingredient, then save.').waitFor();
 assert.equal(await page.locator('#save-anyway-dialog').count(),0);
 await page.locator('#review-confirm .confirm-flagged').first().getByRole('button',{name:'Looks right'}).waitFor();
 await fits(page);
});

test('home batch drawer stays open across the tracker refresh',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.addInitScript(()=>{
  window.FamilyKitchen={
   id:'cook',name:'Synthetic Cook',reviews:true,captures:true,guard:'g',people:[],key:k=>k+'-test',
   captureAPI:{
    counts:async()=>({waiting:1,active:0,readyForReview:1,completed:0}),
    list:async()=>[{id:'cap-home',title:'Oat bowl',job:{state:'done',stage:'ready',flaggedCount:0}}]
   }
  };
 });
 await page.goto(origin+'/index.html');
 await page.locator('#scan-home-progress').waitFor();
 await page.getByRole('button',{name:'1 waiting'}).click();
 await page.locator('.pizza-batch-drawer').waitFor();
 assert.equal(await page.locator('.pizza-batch-drawer').isHidden(),false);
 await openSteps(page,'#scan-home-progress');
 assert.equal(await page.locator('#scan-home-progress .steps-disclosure').evaluate(el=>el.open),true);
 await page.waitForTimeout(4500);
 assert.equal(await page.locator('.pizza-batch-drawer').isHidden(),false);
 assert.equal(await page.locator('#scan-home-progress .steps-disclosure').evaluate(el=>el.open),true);
 await page.locator('.pizza-batch-drawer').getByText('Oat bowl').waitFor();
});

test('scan and review stay within 360px and 390px without inline styles',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 for(const width of [360,390]){
  const page=await browser.newPage({viewport:{width,height:800}});
  await page.goto(origin+'/scan.html');
  await fits(page);
  assert.equal(await page.locator('[style]').count(),0);
  assert.equal(await page.locator('script:not([src])').count(),0);
  await page.close();
 }
});

test('tracker labels and chips wrap between words at 360px and 200% text',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH,
  args:['--blink-settings=defaultFontSize=32']
 });
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:360,height:900},isMobile:true,hasTouch:true});
 await page.addInitScript(mockFamily,{job:{state:'queued',stage:'queued',workerOnline:false,flaggedCount:0},counts:{waiting:2,active:0,readyForReview:1,completed:2}});
 await page.goto(origin+'/scan.html');
 await page.getByRole('heading',{name:'Add a recipe'}).waitFor();
 await page.setInputFiles('#camera',await card(page,'Oats'));
 await page.locator('#pages figure').first().waitFor();
 await page.getByRole('button',{name:'Process recipe'}).tap();
 await openSteps(page);
 await page.locator('#scan-tracker .pizza-step-label').first().waitFor();
 await page.evaluate(()=>{
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'done',stage:'ready',flaggedCount:3},
   counts:{waiting:2,readyForReview:1,completed:2},
   uploaded:true,captureId:'cap-1',showAddAnother:true
  });
 });
 await page.locator('#scan-tracker').getByRole('link',{name:'Review recipe'}).waitFor();
 await trackerFits(page);
 const columns=await page.evaluate(()=>{
  const steps=document.querySelector('#scan-tracker .pizza-tracker-steps');
  return getComputedStyle(steps).gridTemplateColumns;
 });
 assert.equal(columns.split(' ').filter(Boolean).length,1,'Narrow tracker should stack bookmarks vertically');
});

test('cookbook press keeps SVG identity across polls and covers every stage',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  document.getElementById('scan-tracker').hidden=false;
 });
 await page.locator('#scan-tracker').waitFor();
 const jobs=[
  {job:null,opts:{uploaded:false},theme:'Saved',real:'Uploaded',scene:'upload'},
  {job:{state:'queued',stage:'queued',queuePosition:2},opts:{uploaded:true},theme:'Tucked In',real:'Queued',scene:'queued'},
  {job:{state:'leased',stage:'reading_pages',page:1,totalPages:1,progressPct:40},opts:{uploaded:true},theme:'Deciphering Script',real:'Reading handwriting',scene:'reading'},
  {job:{state:'leased',stage:'structuring',progressPct:78},opts:{uploaded:true},theme:'Typesetting Card',real:'Checking measurements',scene:'structuring'},
  {job:{state:'done',stage:'ready',flaggedCount:2,progressPct:100},opts:{uploaded:true,captureId:'cap-press'},theme:'Fresh Off the Press!',real:'Ready to review',scene:'ready'},
  {job:{state:'manual',stage:'failed'},opts:{uploaded:true,captureId:'cap-press'},theme:'An ink blot over this line',real:'Reading handwriting',scene:'attention'}
 ];
 for(const item of jobs){
  await page.evaluate(({job,opts})=>ScanProgress.mount(document.getElementById('scan-tracker'),{
   job,counts:{waiting:2,active:1,readyForReview:1,completed:1},showAddAnother:true,
   onRetry:()=>{},...opts
  }),item);
  await openSteps(page);
  await page.locator('#scan-tracker .lab').filter({hasText:item.scene==='attention'?"Couldn't read this one":item.real}).waitFor();
  assert.match(await page.locator('#scan-tracker .pizza-tracker-compact').textContent(),new RegExp(item.real==='Reading handwriting'&&item.scene==='attention'?"Couldn't read this one":item.real));
  assert.equal(await page.locator('#scan-tracker').getAttribute('data-scene'),item.scene);
  await page.getByRole('button',{name:'2 waiting'}).waitFor();
  await page.getByRole('button',{name:'1 reading now'}).waitFor();
  await page.getByRole('button',{name:'1 ready to review'}).waitFor();
 }
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'leased',stage:'reading_pages',progressPct:41},
  counts:{waiting:1,active:1,readyForReview:0,completed:0},
  uploaded:true,title:'Oat bowl'
 }));
 const first=await page.locator('#scan-tracker .cookbook-scene').elementHandle();
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'leased',stage:'reading_pages',progressPct:46},
  counts:{waiting:1,active:1,readyForReview:0,completed:0},
  uploaded:true,title:'Oat bowl'
 }));
 const same=await page.evaluate(node=>node===document.querySelector('#scan-tracker .cookbook-scene'),first);
 assert.equal(same,true);
 assert.equal(await page.locator('#scan-tracker .recipe-title').first().textContent(),'Oat bowl');
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'done',stage:'ready',flaggedCount:1},
  counts:{waiting:0,active:0,readyForReview:1,completed:0},
  uploaded:true,captureId:'cap-press',title:'Oat bowl'
 }));
 await page.getByRole('heading',{name:'Ready to review'}).waitFor();
 await page.getByRole('link',{name:'Review recipe'}).waitFor();
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'manual',stage:'manual'},
  counts:{waiting:0,active:0,readyForReview:0,completed:0},
  uploaded:true,captureId:'cap-press',onRetry:()=>{window.retried=true}
 }));
 await page.getByRole('heading',{name:'Could not read this recipe'}).waitFor();
 await page.getByRole('button',{name:'Try again'}).waitFor();
 await page.getByRole('link',{name:'Type it instead'}).waitFor();
 await fits(page);
});

test('reduced motion and narrow cookbook press stay within the viewport',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH,
  args:['--blink-settings=defaultFontSize=32']
 });
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:900},isMobile:true,hasTouch:true});
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  const root=document.getElementById('scan-tracker');
  root.hidden=false;
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  ScanProgress.mount(root,{
   job:{state:'leased',stage:'reading_pages',progressPct:40},
   counts:{waiting:2,active:0,readyForReview:1,completed:1},
   uploaded:true,captureId:'cap-1',showAddAnother:true,title:'Family Recipe'
  });
 });
 await page.locator('#scan-tracker .cookbook-scene').waitFor();
 await openSteps(page);
 const motion=await page.evaluate(()=>{
  const scene=document.querySelector('#scan-tracker .cookbook-scene');
  const ribbon=document.querySelector('#scan-tracker .mark.now .ribbon');
  return {
   canvas:scene?getComputedStyle(scene).animationName:'none',
   ribbon:ribbon?getComputedStyle(ribbon).animationName:'none',
   overflow:document.documentElement.scrollWidth-innerWidth
  };
 });
 assert.equal(motion.canvas,'none');
 assert.equal(motion.ribbon,'none');
 assert.ok(motion.overflow<=0,'Horizontal overflow by '+motion.overflow+'px');
 await trackerFits(page);
});

function rgb(value){
 const m=String(value).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
 return m?m.slice(1).map(Number):null;
}
function contrast(a,b){
 const lum=rgb=>{
  const c=rgb.map(v=>{
   const s=v/255;
   return s<=0.03928?s/12.92:Math.pow((s+0.055)/1.055,2.4);
  });
  return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];
 };
 const [l1,l2]=[lum(a),lum(b)].sort((x,y)=>y-x);
 return (l1+0.05)/(l2+0.05);
}

test('200% text keeps bookmark tabs clear of the caption and chips keep contrast',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH,
  args:['--blink-settings=defaultFontSize=32']
 });
 t.after(()=>browser.close());
 for(const width of [360,390]){
  const page=await browser.newPage({viewport:{width,height:900},isMobile:true,hasTouch:true});
  await page.goto(origin+'/scan.html');
  await page.evaluate(()=>{
   document.getElementById('screen-capture').hidden=true;
   document.getElementById('screen-process').hidden=false;
   ScanProgress.mount(document.getElementById('scan-tracker'),{
    job:{state:'queued',stage:'queued',queuePosition:1},
    counts:{waiting:2,active:0,readyForReview:1,completed:1},
    uploaded:true,captureId:'cap-tabs',showAddAnother:true,title:'Family Recipe'
   });
  });
  await page.locator('#scan-tracker .tabs li').first().waitFor();
  const layout=await page.evaluate(()=>{
   const root=document.getElementById('scan-tracker');
   const tabs=[...root.querySelectorAll('.tabs li')].map(el=>el.getBoundingClientRect());
   const pill=root.querySelector('.step-pill').getBoundingClientRect();
   const heading=root.querySelector('.press-heading').getBoundingClientRect();
   const caption=root.querySelector('.press-caption').getBoundingClientRect();
   const overlap=(a,b)=>!(a.bottom<=b.top||a.top>=b.bottom||a.right<=b.left||a.left>=b.right);
   return {
    tabBelowBook:tabs.some(tab=>tab.bottom>caption.top+1),
    tabHitsPill:tabs.some(tab=>overlap(tab,pill)),
    tabHitsHeading:tabs.some(tab=>overlap(tab,heading)),
    overflow:document.documentElement.scrollWidth-innerWidth
   };
  });
  assert.equal(layout.tabHitsPill,false,width+'px tabs overlap the step pill');
  assert.equal(layout.tabHitsHeading,false,width+'px tabs overlap the heading');
  assert.equal(layout.tabBelowBook,false,width+'px tabs drop into the caption');
  assert.ok(layout.overflow<=0,'Horizontal overflow by '+layout.overflow+'px');
  await page.close();
 }

 const home=await browser.newPage({viewport:{width:390,height:900}});
 await home.goto(origin+'/index.html');
 await home.evaluate(()=>{
  let el=document.getElementById('scan-home-progress');
  if(!el){
   el=document.createElement('div');
   el.id='scan-home-progress';
   document.getElementById('review-alert')?.after(el);
  }
  el.hidden=false;
  ScanProgress.mount(el,{
   job:{state:'queued',stage:'queued'},
   counts:{waiting:1,readyForReview:1,completed:0},
   uploaded:true,captureId:'cap-home',title:'Family Recipe',showAddAnother:true
  });
 });
 const homeLayout=await home.evaluate(()=>{
  const root=document.getElementById('scan-home-progress');
  const tabs=[...root.querySelectorAll('.tabs li')].map(el=>el.getBoundingClientRect());
  const pill=root.querySelector('.step-pill').getBoundingClientRect();
  const heading=root.querySelector('.press-heading').getBoundingClientRect();
  const caption=root.querySelector('.press-caption').getBoundingClientRect();
  const overlap=(a,b)=>!(a.bottom<=b.top||a.top>=b.bottom||a.right<=b.left||a.left>=b.right);
  return {
   tabHitsPill:tabs.some(tab=>overlap(tab,pill)),
   tabHitsHeading:tabs.some(tab=>overlap(tab,heading)),
   tabBelowBook:tabs.some(tab=>tab.bottom>caption.top+1)
  };
 });
 assert.equal(homeLayout.tabHitsPill,false,'home tabs overlap the step pill');
 assert.equal(homeLayout.tabHitsHeading,false,'home tabs overlap the heading');
 assert.equal(homeLayout.tabBelowBook,false,'home tabs drop into the caption');
 await home.close();

 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'queued',stage:'queued'},
   counts:{waiting:2,active:0,readyForReview:1,completed:1},
   uploaded:true,captureId:'cap-chip',showAddAnother:true
  });
 });
 const waiting=page.getByRole('button',{name:'2 waiting'});
 await waiting.hover();
 await page.waitForTimeout(200);
 const hover=await waiting.evaluate(el=>{
  const s=getComputedStyle(el);
  return {bg:s.backgroundColor,color:s.color,radius:s.borderRadius,clip:s.clipPath};
 });
 assert.notEqual(hover.bg,'rgb(237, 240, 230)');
 assert.ok(contrast(rgb(hover.bg),rgb(hover.color))>=4.5,'hover contrast '+hover.bg+' / '+hover.color);
 await waiting.click();
 await page.waitForTimeout(200);
 const expanded=await waiting.evaluate(el=>{
  const s=getComputedStyle(el);
  return {bg:s.backgroundColor,color:s.color,expanded:el.getAttribute('aria-expanded')};
 });
 assert.equal(expanded.expanded,'true');
 assert.notEqual(expanded.bg,'rgb(237, 240, 230)');
 assert.ok(contrast(rgb(expanded.bg),rgb(expanded.color))>=4.5,'expanded contrast');
 const ready=page.getByRole('button',{name:'1 ready to review'});
 await ready.hover();
 await page.waitForTimeout(200);
 const readyHover=await ready.evaluate(el=>{
  const s=getComputedStyle(el);
  return {bg:s.backgroundColor,color:s.color};
 });
 assert.notEqual(readyHover.bg,'rgb(237, 240, 230)');
 assert.ok(contrast(rgb(readyHover.bg),rgb(readyHover.color))>=4.5,'ready hover contrast');
 await page.close();
});

async function ribbonLayout(page){
 return page.evaluate(()=>{
  const labels=[...document.querySelectorAll('#scan-tracker .mark .lab, #scan-tracker .mark .real')].map(el=>el.getBoundingClientRect());
  const overlap=(a,b)=>!(a.bottom<=b.top+1||a.top>=b.bottom-1||a.right<=b.left+1||a.left>=b.right-1);
  let hits=0;
  for(let i=0;i<labels.length;i++)for(let j=i+1;j<labels.length;j++)if(overlap(labels[i],labels[j]))hits++;
  return {
   hits,
   columns:getComputedStyle(document.querySelector('#scan-tracker .pizza-tracker-steps')).gridTemplateColumns.split(' ').filter(Boolean).length,
   overflow:document.getElementById('scan-tracker').scrollWidth-document.getElementById('scan-tracker').clientWidth
  };
 });
}

async function mountChecking(page){
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'leased',stage:'structuring'},
   counts:{waiting:1,readyForReview:0,completed:0},
   uploaded:true,captureId:'cap-cols',title:'Family Recipe'
  });
 });
}

test('ribbon labels stack on phones and stay in five columns on desktop',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 for(const width of [360,390,412]){
  const page=await browser.newPage({viewport:{width,height:844}});
  await page.goto(origin+'/scan.html');
  await mountChecking(page);
  await openSteps(page);
  const report=await ribbonLayout(page);
  assert.equal(report.hits,0,width+'px labels overlap');
  assert.equal(report.columns,1,width+'px should stack bookmarks');
  assert.ok(report.overflow<=0,width+'px tracker overflow '+report.overflow);
  await fits(page);
  await page.close();
 }

 const desktop=await browser.newPage({viewport:{width:1280,height:800}});
 await desktop.goto(origin+'/scan.html');
 await mountChecking(desktop);
 const desktopReport=await ribbonLayout(desktop);
 assert.equal(desktopReport.hits,0,'desktop labels overlap');
 assert.equal(desktopReport.columns,5,'desktop should keep a five-column ribbon row');
 await fits(desktop);
 await desktop.close();

 const zoomed=await chromium.launch({
  executablePath:process.env.CHROME_PATH,
  args:['--blink-settings=defaultFontSize=32']
 });
 t.after(()=>zoomed.close());
 const tablet=await zoomed.newPage({viewport:{width:768,height:900}});
 await tablet.goto(origin+'/scan.html');
 await mountChecking(tablet);
 await openSteps(tablet);
 const tabletReport=await ribbonLayout(tablet);
 assert.equal(tabletReport.hits,0,'768px at 200% labels overlap');
 assert.equal(tabletReport.columns,1,'768px at 200% should stack bookmarks');
 assert.equal(await tablet.locator('#scan-tracker .pizza-tracker-steps').isVisible(),true);
 await fits(tablet);
 await tablet.close();
});

function visibleCaptionLines(root){
 const caption=root.querySelector('.press-caption');
 return [...caption.querySelectorAll('p,h2')].filter(el=>!el.hidden&&el.getClientRects().length).map(el=>el.textContent.trim()).filter(Boolean);
}

test('mobile card keeps one heading and one helpful status across every stage',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
 });
 const cases=[
  {job:null,opts:{uploaded:false},heading:'Saving your card…',live:/Sending the photos now/},
  {job:null,opts:{uploaded:true},heading:'Saved on this device',live:/reader has not started/},
  {job:{state:'queued',stage:'queued',queuePosition:1,workerOnline:true},opts:{uploaded:true},heading:'Waiting for the reader',live:/1 recipe ahead in line/},
  {job:{state:'leased',stage:'reading_pages',page:2,totalPages:3,workerOnline:true},opts:{uploaded:true},heading:'Reading handwriting',live:/Reading page 2 of 3/},
  {job:{state:'leased',stage:'structuring',workerOnline:true},opts:{uploaded:true},heading:'Organizing the recipe',live:/ingredients and steps/},
  {job:{state:'leased',stage:'verifying',workerOnline:true},opts:{uploaded:true},heading:'Verifying amounts',live:/quantity against the card/},
  {job:{state:'leased',stage:'zoom_checking',workerOnline:true},opts:{uploaded:true},heading:'Checking handwriting up close',live:/handwritten amounts/},
  {job:{state:'done',stage:'ready',flaggedCount:0},opts:{uploaded:true,captureId:'cap-ready'},heading:'Ready to review',live:/open it to check and save/},
  {job:{state:'queued',stage:'queued',workerOnline:false},opts:{uploaded:true},heading:'Reader is offline',live:/Waiting for scanner/},
  {job:null,opts:{uploaded:false,uploadFailed:true},heading:"Couldn't upload yet",live:/retry when you're back online/},
  {job:null,opts:{uploaded:false,uploadFailed:true,interrupted:true},heading:'Upload was interrupted',live:/still on this device/},
  {job:{state:'manual',stage:'failed',progressPct:100},opts:{uploaded:true,captureId:'cap-fail'},heading:'Could not read this recipe',live:/photos are safe/i}
 ];
 for(const item of cases){
  await page.evaluate(({job,opts})=>ScanProgress.mount(document.getElementById('scan-tracker'),{
   job,counts:{waiting:1,active:0,readyForReview:1,completed:0},showAddAnother:true,title:'Oat bowl',...opts
  }),item);
  const report=await page.evaluate(visibleCaptionLines,await page.locator('#scan-tracker').elementHandle());
  assert.equal(report.length,3,item.heading+' caption lines: '+report.join(' | '));
  assert.match(report[0],/^Step \d of 5/);
  assert.equal(report[1],item.heading);
  assert.match(report[2],item.live);
  assert.equal(report[2].includes(item.heading),false,report[2]);
  assert.equal(await page.locator('#scan-tracker .press-status, #scan-tracker .press-meta').count(),0);
  const repeats=report.filter(line=>line===item.heading).length;
  assert.equal(repeats,1,item.heading+' repeated in '+report.join(' | '));
 }
 await fits(page);
});

test('390x844 ready card keeps review action and compact steps above the fold',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  document.getElementById('progress').textContent='';
  document.getElementById('result').textContent='';
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'done',stage:'ready',flaggedCount:0,progressPct:100},
   counts:{waiting:0,active:0,readyForReview:1,completed:0},
   uploaded:true,captureId:'cap-fold',showAddAnother:true,title:'Oat bowl'
  });
 });
 await page.getByRole('heading',{name:'Ready to review'}).waitFor();
 await page.getByRole('link',{name:'Review recipe'}).waitFor();
 const fold=await page.evaluate(()=>{
  const root=document.getElementById('scan-tracker');
  const pick=sel=>root.querySelector(sel).getBoundingClientRect();
  const details=root.querySelector('.steps-disclosure');
  return {
   book:pick('.book').bottom,
   tabs:pick('.tabs').bottom,
   pill:pick('.step-pill').bottom,
   heading:pick('.press-heading').bottom,
   live:pick('.pizza-tracker-live').bottom,
   review:pick('.pizza-tracker-actions .primary').bottom,
   steps:details.querySelector('summary').getBoundingClientRect().bottom,
   open:details.open,
   stepsVisible:getComputedStyle(root.querySelector('.pizza-tracker-steps')).display!=='none'&&root.querySelector('.pizza-tracker-steps').getClientRects().length>0,
   overflow:document.documentElement.scrollWidth-innerWidth,
   caption:[...root.querySelectorAll('.press-caption p, .press-caption h2')].map(el=>el.textContent.trim())
  };
 });
 assert.equal(fold.open,false);
 assert.equal(fold.stepsVisible,false);
 assert.ok(fold.book<=844,'book bottom '+fold.book);
 assert.ok(fold.tabs<=844,'tabs bottom '+fold.tabs);
 assert.ok(fold.pill<=844,'pill bottom '+fold.pill);
 assert.ok(fold.heading<=844,'heading bottom '+fold.heading);
 assert.ok(fold.live<=844,'live bottom '+fold.live);
 assert.ok(fold.review<=844,'review bottom '+fold.review);
 assert.ok(fold.steps<=844,'steps toggle bottom '+fold.steps);
 assert.ok(fold.overflow<=0,'Horizontal overflow by '+fold.overflow+'px');
 assert.deepEqual(fold.caption,[
  'Step 5 of 5 · Ready to review',
  'Ready to review',
  'Your draft is ready — open it to check and save.'
 ]);
 await page.locator('#scan-tracker .steps-disclosure summary').click();
 assert.equal(await page.locator('#scan-tracker .steps-disclosure').evaluate(el=>el.open),true);
 await page.locator('#scan-tracker .pizza-step-label').filter({hasText:'Ready to review'}).waitFor();
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'done',stage:'ready',flaggedCount:0,progressPct:100},
  counts:{waiting:0,active:0,readyForReview:1,completed:0},
  uploaded:true,captureId:'cap-fold',showAddAnother:true,title:'Oat bowl'
 }));
 assert.equal(await page.locator('#scan-tracker .steps-disclosure').evaluate(el=>el.open),true);
 await page.locator('#scan-tracker .steps-disclosure summary').click();
 assert.equal(await page.locator('#scan-tracker .steps-disclosure').evaluate(el=>el.open),false);
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'done',stage:'ready',flaggedCount:0,progressPct:100},
  counts:{waiting:0,active:0,readyForReview:1,completed:0},
  uploaded:true,captureId:'cap-fold',showAddAnother:true,title:'Oat bowl'
 }));
 assert.equal(await page.locator('#scan-tracker .steps-disclosure').evaluate(el=>el.open),false);
 await fits(page);

 const desktop=await browser.newPage({viewport:{width:1280,height:800}});
 await desktop.goto(origin+'/scan.html');
 await desktop.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'done',stage:'ready',flaggedCount:0},
   counts:{waiting:0,active:0,readyForReview:1,completed:0},
   uploaded:true,captureId:'cap-desk',title:'Oat bowl'
  });
 });
 const desktopLayout=await desktop.evaluate(()=>{
  const steps=document.querySelector('#scan-tracker .pizza-tracker-steps');
  return {
   visible:steps.getClientRects().length>0,
   columns:getComputedStyle(steps).gridTemplateColumns.split(' ').filter(Boolean).length
  };
 });
 assert.equal(desktopLayout.visible,true);
 assert.equal(desktopLayout.columns,5);
 await desktop.close();
});
