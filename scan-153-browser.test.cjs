'use strict';
// Simulated/synthetic browser checks for #153. These are not local reader results.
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

function mockFamily({job,counts,uploadFail,saveOnly}){
 window.FamilyKitchen={
  id:'test',name:'Synthetic Cook',key:k=>k+'-test',captures:true,recognition:!saveOnly,reviews:true,guard:'g',
  people:[],
  captureAPI:{
   list:async()=>window.mockRows,
   counts:async()=>window.mockCounts,
   create:async id=>({id,version:1,pages:[],sources:[],text:'',fields:{}}),
   read:async id=>structuredClone(window.mockDrafts[id]),
   upload:async(id,key,file)=>{
    if(window.mockUploadFail)throw Object.assign(Error('offline'),{status:0});
    const draft=window.mockDrafts[id];
    const record={id:key,name:file.name,size:file.size,type:file.type,sha256:'abc'+key};
    if(!draft.sources.some(s=>s.id===key))draft.sources.push(record);
    window.mockFiles[key]=file;
    return record;
   },
   source:async(id,record)=>window.mockFiles[record.id],
   save:async(id,changes)=>{
    const draft=window.mockDrafts[id];
    window.mockSaved=structuredClone(Object.assign(draft,changes,{version:changes.version+1}));
    return structuredClone(window.mockSaved);
   },
   submit:async id=>{
    if(window.mockSaveOnly){
     window.mockDrafts[id].job=null;
     return null;
    }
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
 window.mockUploadFail=!!uploadFail;
 window.mockSaveOnly=!!saveOnly;
 window.mockSaved=null;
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
  ctx.fillStyle='#fff';ctx.fillRect(0,0,320,240);
  ctx.fillStyle='#111';ctx.font='22px serif';ctx.fillText(label,24,80);
  return canvas.toDataURL().split(',')[1];
 },name);
 return {name:name.replace(/\s+/g,'-')+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')};
}

async function fits(page){
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'Horizontal overflow by '+overflow+'px');
}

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

test('simulated cookbook tracker follows worker stages without timers or ETAs',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
 });
 const stages=[
  {job:{state:'leased',stage:'reading_pages',page:2,totalPages:3,workerOnline:true},scene:'reading',heading:'Reading handwriting',live:/Reading page 2 of 3/},
  {job:{state:'leased',stage:'structuring',workerOnline:true},scene:'structuring',heading:'Organizing the recipe',live:/ingredients and steps/},
  {job:{state:'leased',stage:'verifying',workerOnline:true},scene:'verifying',heading:'Verifying amounts',live:/quantity against the card/},
  {job:{state:'leased',stage:'zoom_checking',workerOnline:true},scene:'zoom',heading:'Checking handwriting up close',live:/handwritten amounts/}
 ];
 for(const item of stages){
  await page.evaluate(job=>ScanProgress.mount(document.getElementById('scan-tracker'),{
   job,counts:{waiting:1,active:1,readyForReview:0,completed:0},uploaded:true,captureId:'cap-sim',title:'Brown sugar cake'
  }),item.job);
  await page.locator('#scan-tracker .cookbook-canvas').waitFor();
  assert.equal(await page.locator('#scan-tracker').getAttribute('data-scene'),item.scene);
  assert.equal(await page.locator('.press-heading').textContent(),item.heading);
  assert.match(await page.locator('.pizza-tracker-live').textContent(),item.live);
  assert.doesNotMatch(await page.locator('.pizza-tracker-live').textContent(),new RegExp(item.heading.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
  assert.doesNotMatch(await page.locator('#scan-tracker').innerText(),/%|ETA|about a minute|demo timer/i);
 }
 const canvas=await page.locator('#scan-tracker .cookbook-canvas').elementHandle();
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'leased',stage:'zoom_checking',workerOnline:true},
  counts:{waiting:1,active:1,readyForReview:0,completed:0},uploaded:true,captureId:'cap-sim'
 }));
 assert.equal(await page.evaluate(node=>node===document.querySelector('#scan-tracker .cookbook-canvas'),canvas),true);
 assert.equal(await page.locator('#scan-tracker').getAttribute('data-lens'),'active');
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'leased',stage:'zoom_checking',workerOnline:false},
  counts:{waiting:0,active:1,readyForReview:0,completed:0},uploaded:true,captureId:'cap-sim'
 }));
 assert.equal(await page.locator('#scan-tracker').getAttribute('data-lens'),'still');
 assert.equal(await page.locator('#scan-tracker').getAttribute('data-scene'),'offline');
 await fits(page);
});

test('simulated upload failure hides leave advice and Add another until save succeeds',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 await page.addInitScript(mockFamily,{job:{state:'queued',stage:'queued',workerOnline:true},counts:{waiting:1,active:0,readyForReview:0,completed:0},uploadFail:true});
 await page.goto(origin+'/scan.html');
 await page.setInputFiles('#camera',await card(page,'1/3 cup brown sugar'));
 await page.locator('#pages figure').first().waitFor();
 await page.getByRole('button',{name:'Process recipe'}).tap();
 await page.locator('#scan-tracker').waitFor();
 await page.getByText("Couldn't upload yet").first().waitFor();
 assert.equal(await page.locator('.pizza-tracker-leave').isHidden(),true);
 assert.equal(await page.locator('#scan-tracker .pizza-tracker-actions').getByRole('link',{name:'Add another recipe'}).count(),0);
 assert.equal(await page.locator('#add-another-recipe').isHidden(),true);
 await page.evaluate(()=>{window.mockUploadFail=false;});
 await page.getByRole('button',{name:'Try upload again'}).tap();
 await page.getByText("You can leave this page. We'll keep going.").waitFor();
 await page.locator('#scan-tracker').getByRole('link',{name:'Add another recipe'}).waitFor();
});

test('simulated saved-without-job and failed job at 100 percent stay honest',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.goto(origin+'/scan.html');
 await page.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:null,counts:{waiting:0,active:0,readyForReview:0,completed:0},uploaded:true,captureId:'cap-saved',showAddAnother:true
  });
 });
 await page.locator('.press-heading').filter({hasText:'Saved on this device'}).waitFor();
 await page.locator('.pizza-tracker-live').filter({hasText:'The reader has not started yet.'}).waitFor();
 await page.evaluate(()=>ScanProgress.mount(document.getElementById('scan-tracker'),{
  job:{state:'manual',stage:'failed',progressPct:100},
  counts:{waiting:0,active:0,readyForReview:0,completed:0},
  uploaded:true,captureId:'cap-fail',showAddAnother:true,onRetry:()=>{}
 }));
 await page.getByRole('heading',{name:'Could not read this recipe'}).waitFor();
 assert.equal(await page.locator('#scan-tracker').getAttribute('data-failed'),'true');
 assert.equal(await page.locator('#scan-tracker').getByRole('link',{name:'Review recipe'}).count(),0);
 assert.match(await page.locator('.pizza-tracker-live').textContent(),/photos are safe/i);
 assert.doesNotMatch(await page.locator('.press-heading').textContent(),/Ready to review|Fresh off the press/i);
});

test('simulated review pairs a cropped line when evidence has pageId and box',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 page.on('dialog',d=>d.accept());
 await page.addInitScript(()=>{
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  window.FamilyKitchen={
   id:'cook',name:'Synthetic Cook',reviews:true,captures:true,guard:'g',people:[],key:k=>k+'-test',
   captureAPI:{
    counts:async()=>({waiting:0,active:0,readyForReview:1,completed:0}),
    list:async()=>[{id:'cap-sugar',job:{state:'done',stage:'ready',flaggedCount:1}}],
    read:async()=>({
     id:'cap-sugar',version:2,text:'1/3 cup brown sugar',
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],
     sources:[{id:'src-front',type:'image/png'}],
     job:{state:'done',stage:'ready',flaggedCount:1,result:{
      evidence:[{pageId:'page-front',box:[0.1,0.3,0.5,0.12],raw:'1/3 cup brown sugar'}],
      recipe:{title:'Brown sugar cake',yield:'1 cake',ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}],steps:['Stir.']}
     }}
    }),
    save:async(id,changes)=>{window.mockDraft=changes;return {id,version:changes.version+1,...changes};}
   }
  };
  const original=window.fetch;
  window.fetch=async(url,opts)=>{
   const path=String(url);
   if(path.includes('/sources/')){
    const blob=await original(png).then(r=>r.blob());
    return new Response(blob,{status:200,headers:{'Content-Type':'image/png'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/')&&opts?.method==='POST'){
    return new Response(JSON.stringify({
     id:'rev-sugar',captureId:'cap-sugar',version:1,owner:true,approved:false,published:false,
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.',source:'',family:'',story:'',notes:'',type:'handwritten'},
     text:'1/3 cup brown sugar',pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
     recipe:{ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}],steps:['Stir.']}
    }),{status:200,headers:{'Content-Type':'application/json'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/'))return new Response(JSON.stringify([{id:'rev-sugar',captureId:'cap-sugar',version:2,title:'Brown sugar cake',owner:true}]),{status:200,headers:{'Content-Type':'application/json'}});
   if(path.includes('/api/revisions/'))return new Response(JSON.stringify({
    id:'rev-sugar',captureId:'cap-sugar',version:1,owner:true,approved:false,published:false,
    fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
    text:'1/3 cup brown sugar',pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
    recipe:{ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}]}
   }),{status:200,headers:{'Content-Type':'application/json'}});
   return original(url,opts);
  };
 });
 await page.goto(origin+'/review.html?capture=cap-sugar');
 await page.locator('#review-confirm').getByText(/ingredient to double-check|ingredients to double-check/).waitFor();
 await page.locator('.fraction-crop').waitFor();
 assert.equal(await page.locator('.fraction-fallback').count(),0);
 assert.equal(await page.locator('#review-tracker').count(),0);
 await page.getByRole('button',{name:'Edit'}).tap();
 await page.getByLabel('Amount').fill('1/2 cup');
 await page.getByRole('button',{name:'Save edit'}).tap();
 await page.locator('#review-confirm').getByText('Nothing to double-check. Review and save.').waitFor();
 await page.locator('#review-confirm').getByText('1/2 cup brown sugar').waitFor();
 assert.equal(await page.getByRole('button',{name:'Approve this revision'}).count(),0);
 assert.equal(await page.evaluate(()=>window.FamilyKitchen.published),undefined);
 await fits(page);
});

test('simulated review falls back to count and full original without inventing a box',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.addInitScript(()=>{
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  window.FamilyKitchen={
   id:'cook',name:'Synthetic Cook',reviews:true,captures:true,guard:'g',people:[],key:k=>k+'-test',
   captureAPI:{
    counts:async()=>({waiting:0,active:0,readyForReview:1,completed:0}),
    list:async()=>[{id:'cap-count',job:{state:'done',stage:'ready',flaggedCount:1}}],
    read:async()=>({
     id:'cap-count',version:2,text:'1/3 cup brown sugar',
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],
     sources:[{id:'src-front'}],
     job:{state:'done',stage:'ready',flaggedCount:1,result:{
      recipe:{title:'Brown sugar cake',ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}],steps:['Stir.']}
     }}
    }),
    save:async(id,changes)=>({id,version:changes.version+1,...changes})
   }
  };
  const original=window.fetch;
  window.fetch=async(url,opts)=>{
   const path=String(url);
   if(path.includes('/sources/')){
    const blob=await original(png).then(r=>r.blob());
    return new Response(blob,{status:200,headers:{'Content-Type':'image/png'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/')&&opts?.method==='POST'){
    return new Response(JSON.stringify({
     id:'rev-count',captureId:'cap-count',version:1,owner:true,approved:false,published:false,
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     text:'1/3 cup brown sugar',pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
     recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true,review_reasons:['Check the fraction']}]}
    }),{status:200,headers:{'Content-Type':'application/json'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/'))return new Response(JSON.stringify([{id:'rev-count',captureId:'cap-count',version:1,title:'Brown sugar cake',owner:true}]),{status:200,headers:{'Content-Type':'application/json'}});
   if(path.includes('/api/revisions/'))return new Response(JSON.stringify({
    id:'rev-count',captureId:'cap-count',version:1,owner:true,
    fields:{title:'Brown sugar cake',ingredients:'1/3 cup brown sugar'},
    pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
    recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true}]}
   }),{status:200,headers:{'Content-Type':'application/json'}});
   return original(url,opts);
  };
 });
 await page.goto(origin+'/review.html?id=cap-count');
 await page.locator('.fraction-fallback').waitFor();
 assert.match(await page.locator('.fraction-fallback').textContent(),/did not identify a line location/);
 assert.equal(await page.locator('.fraction-crop').count(),0);
 await page.locator('.fraction-full').waitFor();
 await page.getByRole('button',{name:'Leave unresolved'}).click();
 await page.getByText('Left unresolved').waitFor();
 await page.getByRole('button',{name:'Looks right'}).click();
 await page.locator('#review-confirm').getByText('Nothing to double-check. Review and save.').waitFor();
});

test('simulated four-pass placeholder boxes fall back to the full original',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.addInitScript(()=>{
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  window.FamilyKitchen={
   id:'cook',name:'Synthetic Cook',reviews:true,captures:true,guard:'g',people:[],key:k=>k+'-test',
   captureAPI:{
    counts:async()=>({waiting:0,active:0,readyForReview:1,completed:0}),
    list:async()=>[{id:'cap-slice',job:{state:'done',stage:'ready',flaggedCount:1}}],
    read:async()=>({
     id:'cap-slice',version:2,text:'1/3 cup brown sugar',
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],
     sources:[{id:'src-front'}],
     job:{state:'done',stage:'ready',flaggedCount:1,result:{
      evidence:[
       {pageId:'page-front',box:[0,0,1,0.5],raw:'Brown sugar cake'},
       {pageId:'page-front',box:[0,0.5,1,0.5],raw:'Stir.'},
       {pageId:'page-front',box:[0,0.4,1,0.01],raw:'1/3 cup brown sugar'}
      ],
      recipe:{title:'Brown sugar cake',ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}],steps:['Stir.']}
     }}
    })
   }
  };
  const original=window.fetch;
  window.fetch=async(url,opts)=>{
   const path=String(url);
   if(path.includes('/sources/')){
    const blob=await original(png).then(r=>r.blob());
    return new Response(blob,{status:200,headers:{'Content-Type':'image/png'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/')&&opts?.method==='POST'){
    return new Response(JSON.stringify({
     id:'rev-slice',captureId:'cap-slice',version:1,owner:true,approved:false,published:false,
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     text:'1/3 cup brown sugar',pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
     recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true,review_reasons:['Check the fraction']}]}
    }),{status:200,headers:{'Content-Type':'application/json'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/'))return new Response(JSON.stringify([{id:'rev-slice',captureId:'cap-slice',version:1,title:'Brown sugar cake',owner:true}]),{status:200,headers:{'Content-Type':'application/json'}});
   if(path.includes('/api/revisions/'))return new Response(JSON.stringify({
    id:'rev-slice',captureId:'cap-slice',version:1,owner:true,
    fields:{title:'Brown sugar cake',ingredients:'1/3 cup brown sugar'},
    pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
    recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true}]}
   }),{status:200,headers:{'Content-Type':'application/json'}});
   return original(url,opts);
  };
 });
 await page.goto(origin+'/review.html?capture=cap-slice');
 await page.locator('.fraction-fallback').waitFor();
 assert.equal(await page.locator('.fraction-crop').count(),0);
 await page.locator('.fraction-full').waitFor();
 await page.evaluate(()=>{
  let tracker=document.getElementById('review-tracker');
  if(!tracker){tracker=document.createElement('div');tracker.id='review-tracker';document.body.append(tracker);}
  ScanProgress.mount(tracker,{
  job:{state:'done',stage:'ready',flaggedCount:1,result:{
   evidence:[{pageId:'page-front',box:[0,0.4,1,0.01],raw:'1/3 cup brown sugar'}],
   recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true}]}
  }},
  pages:[{id:'page-front',sourceId:'src-front'}],
  uploaded:true,captureId:'cap-slice'
 });
 });
 assert.equal(await page.evaluate(()=>ScanProgress.verifiedPoint({
  state:'done',stage:'ready',flaggedCount:1,
  result:{
   evidence:[{pageId:'page-front',box:[0,0.4,1,0.01],raw:'1/3 cup brown sugar'}],
   recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true}]}
  }
 },{pages:[{id:'page-front'}]})),null);
});

async function midWordBreak(page,selector,needle){
 return page.evaluate(({selector,needle})=>{
  const wordChar=ch=>/[0-9A-Za-z]/.test(ch);
  const el=[...document.querySelectorAll(selector)].find(node=>(node.textContent||'').includes(needle));
  if(!el)return 'missing '+needle;
  const text=el.textContent||'';
  const node=el.firstChild;
  if(!node)return '';
  const range=document.createRange();
  let prevTop=null,prevChar='';
  for(let i=0;i<text.length;i++){
   range.setStart(node,i);range.setEnd(node,i+1);
   const rect=range.getBoundingClientRect();
   if(!rect.width&&!rect.height)continue;
   if(prevTop!==null&&Math.abs(rect.top-prevTop)>2&&wordChar(prevChar)&&wordChar(text[i]))return text;
   prevTop=rect.top;prevChar=text[i];
  }
  return '';
 },{selector,needle});
}

test('360px at 200 percent text keeps Leave unresolved and Checking measurements intact',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',
  args:['--blink-settings=defaultFontSize=32']
 });
 t.after(()=>browser.close());
 const scan=await browser.newPage({viewport:{width:360,height:900}});
 await scan.goto(origin+'/scan.html');
 await scan.evaluate(()=>{
  document.getElementById('screen-capture').hidden=true;
  document.getElementById('screen-process').hidden=false;
  ScanProgress.mount(document.getElementById('scan-tracker'),{
   job:{state:'leased',stage:'structuring',workerOnline:true},
   counts:{waiting:1,active:1,readyForReview:0,completed:0},
   uploaded:true,captureId:'cap-wrap',title:'Brown sugar cake'
  });
 });
 const scanSteps=scan.locator('#scan-tracker .steps-disclosure');
 if(!(await scanSteps.evaluate(el=>el.open)))await scanSteps.locator('summary').click();
 await scan.locator('#scan-tracker .pizza-step-label').filter({hasText:'Checking measurements'}).waitFor();
 assert.equal(await midWordBreak(scan,'#scan-tracker .pizza-step-label','Checking measurements'),'');
 assert.ok(await scan.evaluate(()=>document.documentElement.scrollWidth<=360),'scan overflow '+await scan.evaluate(()=>document.documentElement.scrollWidth));
 await scan.close();

 const review=await browser.newPage({viewport:{width:360,height:900}});
 await review.addInitScript(()=>{
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  window.FamilyKitchen={
   id:'cook',name:'Synthetic Cook',reviews:true,captures:true,guard:'g',people:[],key:k=>k+'-test',
   captureAPI:{
    counts:async()=>({waiting:0,active:0,readyForReview:1,completed:0}),
    list:async()=>[{id:'cap-wrap',job:{state:'done',stage:'ready',flaggedCount:1}}],
    read:async()=>({
     id:'cap-wrap',version:2,text:'1/3 cup brown sugar',
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],
     sources:[{id:'src-front'}],
     job:{state:'done',stage:'ready',flaggedCount:1,result:{
      evidence:[{pageId:'page-front',box:[0.12,0.34,0.42,0.08],raw:'1/3 cup brown sugar'}],
      recipe:{title:'Brown sugar cake',ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}],steps:['Stir.']}
     }}
    })
   }
  };
  const original=window.fetch;
  window.fetch=async(url,opts)=>{
   const path=String(url);
   if(path.includes('/sources/')){
    const blob=await original(png).then(r=>r.blob());
    return new Response(blob,{status:200,headers:{'Content-Type':'image/png'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/')&&opts?.method==='POST'){
    return new Response(JSON.stringify({
     id:'rev-wrap',captureId:'cap-wrap',version:1,owner:true,approved:false,published:false,
     fields:{title:'Brown sugar cake',yield:'1 cake',ingredients:'1/3 cup brown sugar',instructions:'Stir.'},
     text:'1/3 cup brown sugar',pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
     recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true,review_reasons:['Check the fraction']}]}
    }),{status:200,headers:{'Content-Type':'application/json'}});
   }
   if(path.includes('/api/revisions')&&!path.includes('/api/revisions/'))return new Response(JSON.stringify([{id:'rev-wrap',captureId:'cap-wrap',version:1,title:'Brown sugar cake',owner:true}]),{status:200,headers:{'Content-Type':'application/json'}});
   if(path.includes('/api/revisions/'))return new Response(JSON.stringify({
    id:'rev-wrap',captureId:'cap-wrap',version:1,owner:true,
    fields:{title:'Brown sugar cake',ingredients:'1/3 cup brown sugar'},
    pages:[{id:'page-front',sourceId:'src-front',type:'image/png'}],questions:[],history:[],
    recipe:{ingredients:[{raw:'1/3 cup brown sugar',uncertain:true}]}
   }),{status:200,headers:{'Content-Type':'application/json'}});
   return original(url,opts);
  };
 });
 await review.goto(origin+'/review.html?capture=cap-wrap');
 await review.getByRole('button',{name:'Leave unresolved'}).waitFor();
 assert.equal(await midWordBreak(review,'.fraction-actions button','Leave unresolved'),'');
 const tap=await review.getByRole('button',{name:'Leave unresolved'}).evaluate(el=>el.getBoundingClientRect().height);
 assert.ok(tap>=44,'Leave unresolved height '+tap);
 assert.ok(await review.evaluate(()=>document.documentElement.scrollWidth<=360),'review overflow '+await review.evaluate(()=>document.documentElement.scrollWidth));
 await review.close();
});

test('simulated layout stays usable at 320, 390 and 1280 including 200 percent text',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 for(const zoom of [false,true]){
  const browser=await chromium.launch({
   executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',
   args:zoom?['--blink-settings=defaultFontSize=32']:[]
  });
  t.after(()=>browser.close());
  for(const width of [320,390,1280]){
   const page=await browser.newPage({viewport:{width,height:900}});
   await page.goto(origin+'/scan.html');
   await page.evaluate(()=>{
    document.getElementById('screen-capture').hidden=true;
    document.getElementById('screen-process').hidden=false;
    ScanProgress.mount(document.getElementById('scan-tracker'),{
     job:{state:'leased',stage:'zoom_checking',workerOnline:true},
     counts:{waiting:2,active:1,readyForReview:1,completed:0},
     uploaded:true,captureId:'cap-layout',showAddAnother:true,title:'Brown sugar cake'
    });
   });
   await page.locator('#scan-tracker .cookbook-canvas').waitFor();
   await fits(page);
   const steps=page.locator('#scan-tracker .steps-disclosure');
   if(await steps.count()&&!(await steps.locator('.pizza-tracker-steps').isVisible())){
    await steps.locator('summary').click();
   }
   const stepBreak=await page.evaluate(()=>{
    const wordChar=ch=>/[0-9A-Za-z]/.test(ch);
    const el=[...document.querySelectorAll('#scan-tracker .pizza-step-label')].find(node=>/Checking measurements/.test(node.textContent||''));
    if(!el)return 'missing Checking measurements';
    const text=el.textContent||'';
    const range=document.createRange();
    let prevTop=null,prevChar='';
    for(let i=0;i<text.length;i++){
     range.setStart(el.firstChild,i);range.setEnd(el.firstChild,i+1);
     const rect=range.getBoundingClientRect();
     if(!rect.width&&!rect.height)continue;
     if(prevTop!==null&&Math.abs(rect.top-prevTop)>2&&wordChar(prevChar)&&wordChar(text[i]))return text;
     prevTop=rect.top;prevChar=text[i];
    }
    return '';
   });
   assert.equal(stepBreak,'',width+'px step label mid-word wrap: '+stepBreak);
   const tap=await page.locator('#scan-tracker .pizza-chip').first().evaluate(el=>el.getBoundingClientRect().height);
   assert.ok(tap>=44,width+' chip height '+tap);
   const colors=await page.locator('#scan-tracker .press-heading').evaluate(el=>{
    const s=getComputedStyle(el);
    return {color:s.color,bg:getComputedStyle(el.closest('.pizza-tracker')).backgroundColor};
   });
   assert.ok(contrast(rgb(colors.color),rgb(colors.bg))>=4.5,'heading contrast');
   await page.keyboard.press('Tab');
   const focused=await page.evaluate(()=>document.activeElement&&document.activeElement.tagName);
   assert.ok(focused);
   await page.close();
  }
 }
});
