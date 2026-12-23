'use strict';
// Optional. Supply playwright-core on NODE_PATH and CHROME_PATH if using system Chrome.
// node --test capture-browser.test.cjs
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

function mockFamily(){
 const drafts=window.mockDrafts={},files=new Map();
 window.offline=true;
 const api={
  list:async()=>Object.values(drafts),
  create:async id=>structuredClone(drafts[id]??={id,version:1,pages:[],sources:[],text:'',fields:{}}),
  read:async id=>structuredClone(drafts[id]),
  upload:async(id,key,file)=>{
   if(window.offline)throw Error('Offline');
   files.set(key,file);
   const draft=drafts[id],record={id:key,name:file.name,size:file.size,type:file.type,sha256:'abc'+key};
   if(!draft.sources.some(s=>s.id===key))draft.sources.push(record);
   return record;
  },
  source:async(id,record)=>files.get(record.id),
  save:async(id,changes)=>{
   const draft=drafts[id];
   if(draft.version!==changes.version)throw Error('Stale version');
   return structuredClone(Object.assign(draft,changes,{version:changes.version+1}));
  },
  submit:async(id)=>{
   const draft=drafts[id];
   draft.job={state:'queued',stage:'queued',workerOnline:true,flaggedCount:0,progressPct:8};
   return draft.job;
  },
  counts:async()=>({waiting:1,active:0,readyForReview:0,completed:0})
 };
 window.FamilyKitchen={id:'test',name:'Synthetic',key:k=>k+'-test',captures:true,recognition:true,captureAPI:api};
}

const txt=text=>({name:text.split('\n')[0]+'.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
const items=page=>page.locator('#pages figure[data-id]');
const order=page=>items(page).evaluateAll(nodes=>nodes.map(n=>n.dataset.id));
async function fits(page){
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'Horizontal overflow by '+overflow+'px');
}
async function card(page,name){
 const data=await page.evaluate(label=>{
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  canvas.width=320;canvas.height=240;
  if(label==='noise'){
   const pixels=ctx.createImageData(320,240);
   let seed=100;
   for(let i=0;i<pixels.data.length;i+=4){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels.data.fill(seed>>>24,i,i+3);pixels.data[i+3]=255;
   }
   ctx.putImageData(pixels,0,0);
  }else{
   ctx.fillStyle='#333';ctx.fillRect(0,0,320,240);
   ctx.fillStyle='#fff';ctx.fillRect(20,20,280,200);
   ctx.fillStyle='black';ctx.font='28px sans-serif';ctx.fillText(label,50,90);
  }
  return canvas.toDataURL().split(',')[1];
 },name);
 return {name:name+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')};
}

test('scanner in Chromium with synthetic originals',{skip:chromium?false:'Supply playwright-core to run'},async t=>{
 const url=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 t.diagnostic('Chromium '+browser.version());
 async function open(t,width,height,touch=false,privateService=false){
  const page=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:width<600});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept());
  page.setDefaultTimeout(8000);
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  if(privateService)await page.addInitScript(mockFamily);
  await page.goto(url);
  await fits(page);
  return page;
 }
 await t.test('desktop keyboard reorders three pages and undoes removal',async t=>{
  const p=await open(t,1366,768);
  await p.setInputFiles('#documents',['First','Second','Third'].map(txt));
  await items(p).nth(2).waitFor();
  const [a,b,c]=await order(p);
  const key=async(index,name)=>{
   await items(p).nth(index).getByRole('button',{name}).focus();
   await p.keyboard.press('Enter');
  };
  await key(2,/Move earlier/i);
  assert.deepEqual(await order(p),[a,c,b]);
  await items(p).first().locator('details summary').press('Enter');
  await key(0,/Remove/i);
  assert.deepEqual(await order(p),[c,b]);
  await p.locator('#undo').press('Enter');
  assert.deepEqual(await order(p),[a,c,b]);
  await fits(p);
 });
 await t.test('phone portrait keeps two local drafts for one TXT sheet',async t=>{
  const p=await open(t,390,844,true);
  await p.tap('#type-instead');
  await p.setInputFiles('#documents',txt('Oats\n1/2 cup oats\nTea\n1 cup water'));
  await items(p).first().waitFor();
  // Wait for the IndexedDB transaction to commit before simulating a closed tab.
  await p.waitForFunction(async()=>{
   if(!(await indexedDB.databases()).some(d=>d.name==='hcf-originals-v1'))return false;
   return new Promise(resolve=>{
    const open=indexedDB.open('hcf-originals-v1');
    open.onsuccess=()=>{
     const db=open.result,count=db.transaction('sources').objectStore('sources').count();
     count.onsuccess=()=>resolve(count.result>0);
     db.close();
    };
   });
  });
  await p.reload();
  await p.locator('#sync-status').filter({hasText:/Resumed on this device/}).waitFor();
  await items(p).first().waitFor();
  await fits(p);
  assert.match(await p.inputValue('#raw'),/1\/2 cup oats/);
  for(const title of ['Oats','Tea']){
   if(title==='Tea'){
    await p.evaluate(()=>document.getElementById('new-recipe').click());
    await p.tap('#type-instead');
    await p.setInputFiles('#documents',txt('Tea\n1 cup water'));
    await items(p).first().waitFor();
   }
   await p.evaluate(name=>{
    document.getElementById('contributor').value='Synthetic';
    document.getElementById('title').value=name;
    document.getElementById('raw').value=name+' manually checked';
    document.getElementById('ingredients').value='1/2 cup oats';
    document.getElementById('instructions').value='Stir.';
   },title);
   await p.evaluate(()=>document.getElementById('queue').click());
   await p.locator('#result').filter({hasText:/Saved to your review list/}).waitFor();
  }
  const events=await p.evaluate(()=>JSON.parse(localStorage.getItem('hcf-review-v1')).events);
  assert.deepEqual(events.map(e=>[e.after.title,e.source.localFiles]),[['Oats',1],['Tea',1]]);
  assert.notEqual(events[0].recipeId,events[1].recipeId);
  await fits(p);
 });
 await t.test('noisy counter prompts a retake and preserves manual text',async t=>{
  const p=await open(t,390,844,true);
  await p.tap('#type-instead');
  await p.fill('#raw','1/2 cup oats');
  await p.setInputFiles('#gallery',await card(p,'noise'));
  await p.getByText(/plain counter/i).first().waitFor();
  assert.equal(await p.inputValue('#raw'),'1/2 cup oats');
  const first=items(p).first(),[before]=await order(p);
  const details=first.locator('details:not([open]) summary');
  if(await details.count())await details.first().tap();
  await first.locator('input[type=file]').setInputFiles(await card(p,'Retake'));
  await p.waitForFunction(id=>document.querySelector('#pages figure')?.dataset.id!==id,before);
  await first.waitFor();
  assert.equal(await items(p).count(),1);
  assert.equal(await p.inputValue('#raw'),'1/2 cup oats');
  await fits(p);
 });
 await t.test('quota failure offers a download and keeps manual input',async t=>{
  const p=await open(t,320,720,true);
  await p.evaluate(()=>{RecipeSources.storage=async()=>{throw Error('quota');};});
  await p.tap('#type-instead');
  await p.fill('#raw','1/2 cup oats');
  await p.locator('#sync-status').filter({hasText:/Unsaved/}).waitFor();
  const download=p.waitForEvent('download');
  await p.tap('#backup');
  const text=await readFile(await (await download).path(),'utf8');
  assert.equal(JSON.parse(text).raw,'1/2 cup oats');
  assert.equal(await p.inputValue('#raw'),'1/2 cup oats');
  await fits(p);
 });
 await t.test('lost response to manual save never creates a duplicate revision',async t=>{
  const p=await open(t,390,844,true,true);
  await p.evaluate(()=>{
   const api=FamilyKitchen.captureAPI,save=api.save;
   api.save=async(...args)=>{await save(...args);throw Error('connection lost');};
  });
  await p.tap('#type-instead');
  await p.fill('#raw','1/2 cup oats');
  await p.evaluate(()=>document.getElementById('save-capture').hidden=false);
  await p.tap('#save-capture');
  await p.locator('#sync-status').filter({hasText:/Retry/}).waitFor();
  await p.tap('#save-capture');
  await p.locator('#sync-status').filter({hasText:/Saved on server/}).waitFor();
  assert.deepEqual(await p.evaluate(()=>Object.values(window.mockDrafts).map(d=>d.version)),[2]);
 });
 await t.test('rear camera and gallery inputs stay split for phone capture',async t=>{
  const p=await open(t,390,844,true);
  assert.equal(await p.locator('#camera').getAttribute('capture'),'environment');
  assert.equal(await p.locator('#camera').getAttribute('multiple'),null);
  assert.equal(await p.locator('#gallery').getAttribute('multiple'),'');
  assert.equal(await p.locator('#gallery').getAttribute('capture'),null);
  assert.match(await p.locator('label:has(#camera)').innerText(),/^Take photo$/);
  assert.match(await p.locator('label:has(#gallery)').innerText(),/^Choose from photos$/);
  await p.setInputFiles('#camera',await card(p,'Front'));
  await items(p).first().waitFor();
  await p.setInputFiles('#camera',await card(p,'Front again'));
  await items(p).nth(1).waitFor();
  assert.equal(await p.locator('#another').getAttribute('capture'),'environment');
  assert.equal(await p.locator('#another').getAttribute('multiple'),null);
  assert.equal(await p.locator('#another-gallery').getAttribute('multiple'),'');
  await p.setInputFiles('#another-gallery',await card(p,'Back'));
  await items(p).nth(2).waitFor();
  await fits(p);
 });
 await t.test('optional page crop updates the stored photo and can reset',async t=>{
  const p=await open(t,390,844,true);
  await p.setInputFiles('#camera',await card(p,'Crop'));
  await items(p).first().waitFor();
  await p.getByRole('button',{name:'Crop page 1'}).tap();
  await p.locator('#page-crop-dialog').waitFor();
  await p.locator('#page-crop-left').fill('20');
  await p.locator('#page-crop-apply').tap();
  await p.locator('#page-crop-dialog').waitFor({state:'hidden'});
  await p.waitForTimeout(200);
  for(let i=0;i<40;i++){
   const cropped=await p.evaluate(async()=>!!(await RecipeSources.storage('capture-in-progress'))?.pages?.[0]?.cropped);
   if(cropped)break;
   await p.waitForTimeout(50);
  }
  const cropped=await p.evaluate(async()=>{
   const saved=await RecipeSources.storage('capture-in-progress');
   const bmp=await createImageBitmap(saved.pages[0].file);
   const size={width:bmp.width,height:bmp.height,cropped:!!saved.pages[0].cropped};
   bmp.close();
   return size;
  });
  assert.ok(cropped.cropped);
  assert.ok(cropped.width<320,'cropped width '+cropped.width);
  await p.getByRole('button',{name:'Crop page 1'}).tap();
  await p.locator('#page-crop-reset').tap();
  await p.locator('#page-crop-cancel').tap();
  for(let i=0;i<40;i++){
   const cropped=await p.evaluate(async()=>!!(await RecipeSources.storage('capture-in-progress'))?.pages?.[0]?.cropped);
   if(!cropped)break;
   await p.waitForTimeout(50);
  }
  const reset=await p.evaluate(async()=>{
   const saved=await RecipeSources.storage('capture-in-progress');
   const bmp=await createImageBitmap(saved.pages[0].file);
   const size={width:bmp.width,height:bmp.height,cropped:!!saved.pages[0].cropped};
   bmp.close();
   return size;
  });
  assert.equal(reset.cropped,false);
  assert.equal(reset.width,320);
  assert.equal(reset.height,240);
  await fits(p);
 });
 await t.test('touch card survives offline upload and retries privately',async t=>{
  const p=await open(t,1280,800,true,true);
  await p.setInputFiles('#camera',await card(p,'Oats'));
  await items(p).first().waitFor();
  await p.setInputFiles('#another',await card(p,'Stir'));
  await items(p).nth(1).waitFor();
  await items(p).first().locator('details summary').tap();
  await items(p).first().getByRole('button',{name:/Adjust/i}).tap();
  await p.tap('#adjust-crop');
  await p.tap('#full-page');
  await p.locator('#edges input').first().press('ArrowRight');
  await p.tap('#crop-apply');
  await items(p).first().locator('details summary').tap();
  await items(p).first().getByRole('button',{name:/Adjust/i}).tap();
  await p.tap('#adjust-rotate');
  await p.tap('#adjust-close');
  await p.tap('#type-instead');
  await p.fill('#raw','1/2 cup oats');
  await p.evaluate(()=>{document.getElementById('title').value='Oats';});
  await p.tap('#process-recipe');
  await p.locator('#sync-status').filter({hasText:/Retry/i}).waitFor();
  assert.equal(await p.inputValue('#raw'),'1/2 cup oats');
  await p.evaluate(()=>window.offline=false);
  await p.tap('#retry-upload');
  await p.locator('#sync-status').filter({hasText:/Saved on server|Queued/i}).waitFor();
  const drafts=await p.evaluate(()=>Object.values(window.mockDrafts));
  assert.equal(drafts.length,1);
  assert.deepEqual(drafts[0].pages.map(p=>p.side),['front','back']);
  assert.equal(drafts[0].pages[0].rotation,90);
  assert.deepEqual(drafts[0].pages[0].crop,[0.01,0,0.99,1]);
  assert.equal(drafts[0].sources.length,2);
  assert.equal(drafts[0].text,'1/2 cup oats');
  await fits(p);
 });
});

// With #21 present, also exercise the real authenticated server and its private
// client. Use separate cookie jars with the same synthetic contributor.
test('service integration: save both originals, resume and reject stale changes',{
 skip:!chromium?'requires playwright-core':!require('node:fs').existsSync(join(__dirname,'family/captures/store.js'))&&'requires #21'
},async t=>{
 const {kitchen}=await import('./family/server.js');
 const {mkdtemp,rm}=require('node:fs/promises');
 const root=await mkdtemp(join(require('node:os').tmpdir(),'kitchen-browser-'));
 const reserve=createServer();
 reserve.listen(0,'127.0.0.1');
 await once(reserve,'listening');
 const {port}=reserve.address();
 await new Promise(resolve=>reserve.close(resolve));
 const origin='http://127.0.0.1:'+port;
 let pin,time=0;
 const email='cook@example.invalid';
 const app=kitchen({origin,database:join(root,'db'),captureDirectory:join(root,'originals'),
  now:()=>time,send:(_,code)=>{pin=code;},users:[{id:'test',name:'Test',email}],
  groups:[{id:'demo',name:'Demo',members:['test']}]});
 app.listen(port,'127.0.0.1');
 await once(app,'listening');
 let browser;
 t.after(async()=>{
  await browser?.close();
  await new Promise(resolve=>{app.close(resolve);app.closeAllConnections();});
  await rm(root,{recursive:true,force:true});
 });
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 async function device(width,height){
  time+=61000;
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<600,isMobile:width<600});
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>t.diagnostic(e.message));
  const request=page.context().request;
  for(const [path,data] of [['/pin',{email}],['/verify',{email}]]){
   if(path==='/verify')data.code=pin;
   const r=await request.post(origin+path,{data,headers:{Origin:origin}});
   assert.ok(r.ok(),path+' '+r.status());
  }
  await page.goto(origin+'/scan.html');
  await page.locator('#camera:not([disabled])').waitFor({state:'attached'});
  await fits(page);
  return page;
 }
 const phone=await device(390,844);
 await phone.setInputFiles('#camera',await card(phone,'Front'));
 await items(phone).first().waitFor();
 await phone.setInputFiles('#another',await card(phone,'Back'));
 await items(phone).nth(1).waitFor();
 await phone.evaluate(()=>{
  document.getElementById('title').value='Synthetic pie';
  document.getElementById('raw').value='1/2 cup oats';
 });
 await phone.click('#process-recipe');
 const saved=p=>p.locator('#sync-status').filter({hasText:/Saved on server/}).waitFor();
 await saved(phone);
 const working=page=>page.evaluate(async()=>!!await RecipeSources.storage('capture-in-progress'));
 assert.equal(await working(phone),false,'verified save removes the local files and undo history');
 const desktop=await device(1366,768);
 await desktop.click('#type-instead');
 await desktop.click('#resume');
 await desktop.click('#open-draft');
 await desktop.locator('#pages figure[data-id]').nth(1).waitFor({state:'attached'});
 assert.equal(await desktop.inputValue('#raw'),'1/2 cup oats');
 assert.equal(await desktop.evaluate(()=>document.getElementById('title').value),'Synthetic pie');
 assert.equal(await working(desktop),false,'opening a saved draft must not cache it');
 assert.deepEqual(await order(desktop),await order(phone));
 await desktop.evaluate(()=>{document.getElementById('raw').value='1/4 cup oats';});
 await desktop.evaluate(()=>document.getElementById('save-capture').hidden=false);
 await desktop.click('#save-capture');
 await saved(desktop);
 await phone.evaluate(()=>{document.getElementById('raw').value='1/3 cup oats';});
 await phone.evaluate(()=>document.getElementById('save-capture').hidden=false);
 await phone.click('#save-capture');
 await phone.locator('#retry-copy').waitFor();
 assert.equal(await phone.inputValue('#raw'),'1/3 cup oats');
 const state=await desktop.evaluate(async()=>{
  const api=FamilyKitchen.captureAPI,list=await api.list();
  const c=await api.read(list[0].id);
  return [list.length,c.text,c.sources.length,c.pages.map(p=>p.side)];
 });
 assert.deepEqual(state,[1,'1/4 cup oats',2,['front','back']]);
 await fits(phone);
 assert.equal(await working(phone),true,'conflicting edits remain recoverable');
 // Sign out from another page after the scanner has closed. Keep unrelated review files.
 await phone.evaluate(()=>RecipeSources.storage('review-original',['keep']));
 const home=await phone.context().newPage();
 await home.goto(origin+'/review.html');
 await phone.close();
 await home.locator('.kitchen-account button').filter({hasText:'Sign out'}).click();
 await home.waitForSelector('#email');
 assert.deepEqual(await home.evaluate(()=>new Promise((resolve,reject)=>{
  const open=indexedDB.open('hcf-originals-v1-test');
  open.onerror=()=>reject(open.error);
  open.onsuccess=()=>{
   const db=open.result,tx=db.transaction('sources'),keys=tx.objectStore('sources').getAllKeys();
   tx.oncomplete=()=>{db.close();resolve(keys.result);};
  };
 })),['review-original']);
});

// Reader results become suggestions in the draft, filled only after the owner confirms (#73).
test('reader results show as suggestions and fill the draft only after confirm',{
 skip:!chromium?'requires playwright-core':!require('node:fs').existsSync(join(__dirname,'family/captures/store.js'))&&'requires #21'
},async t=>{
 const {kitchen}=await import('./family/server.js');
 const {mkdtemp,rm,readFile}=require('node:fs/promises');
 const root=await mkdtemp(join(require('node:os').tmpdir(),'kitchen-reader-'));
 const reserve=createServer();
 reserve.listen(0,'127.0.0.1');
 await once(reserve,'listening');
 const {port}=reserve.address();
 await new Promise(resolve=>reserve.close(resolve));
 const origin='http://127.0.0.1:'+port;
 const workerToken='synthetic-'.repeat(4);
 let pin,time=0;
 const email='cook@example.invalid';
 const app=kitchen({origin,database:join(root,'db'),captureDirectory:join(root,'originals'),workerToken,
  now:()=>time,send:(_,code)=>{pin=code;},users:[{id:'test',name:'Test',email}],
  groups:[{id:'demo',name:'Demo',members:['test']}]});
 app.listen(port,'127.0.0.1');
 await once(app,'listening');
 let browser;
 t.after(async()=>{
  await browser?.close();
  await new Promise(resolve=>{app.close(resolve);app.closeAllConnections();});
  await rm(root,{recursive:true,force:true});
 });
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 time+=61000;
 const context=await browser.newContext({viewport:{width:1366,height:768}});
 const page=await context.newPage();
 page.setDefaultTimeout(8000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const request=context.request;
 for(const [path,data] of [['/pin',{email}],['/verify',{email}]]){
  if(path==='/verify')data.code=pin;
  const r=await request.post(origin+path,{data,headers:{Origin:origin}});
  assert.ok(r.ok(),path+' '+r.status());
 }
 const worker=async(path,body)=>request.post(origin+'/internal/jobs/'+path,{data:body,headers:{Authorization:'Bearer '+workerToken}});
 // Generated by fixtures/record-worker-result.py using Worker.run_once and Evidence.to_dict (#31).
 const recorded=JSON.parse(await readFile(join(__dirname,'family/fixtures/worker-result.json'),'utf8'));
 assert.equal(recorded.evidence.length,7);
 assert.ok(recorded.evidence.every(e=>e.reason===null));

 async function readDraft(id){
  const r=await request.get(origin+'/api/captures/'+encodeURIComponent(id));
  assert.ok(r.ok());
  return r.json();
 }
 // Save a synthetic page, request the reader, and post a worker result for it.
 async function savedWithResult(file,mutate){
  await page.goto(origin+'/scan.html');
  await page.locator('#camera:not([disabled])').waitFor({state:'attached'});
  const before=await page.evaluate(async()=>(await FamilyKitchen.captureAPI.list()).map(row=>row.id));
  await page.setInputFiles('#camera',file);
  await items(page).first().waitFor();
  await page.click('#process-recipe');
  await page.locator('#sync-status').filter({hasText:/Saved on server|Queued/}).waitFor();
  const id=await page.evaluate(async known=>{
   const rows=await FamilyKitchen.captureAPI.list();
   const created=rows.find(row=>!known.includes(row.id));
   if(created)return created.id;
   const pending=rows.find(row=>row.job&&(row.job.state==='queued'||row.job.state==='leased'));
   return pending?pending.id:null;
  },before);
  assert.ok(id,'saved capture id');
  const draft=await readDraft(id);
  const lease=await (await worker('lease',{pipelines:['v1']})).json();
  assert.equal(lease.pages[0].id,draft.pages[0].id,'leased the capture that was just saved');
  const payload=structuredClone(recorded);
  const pageIds=lease.pages.map(p=>p.id);
  payload.hashes=lease.pages.map(p=>p.sha256);
  payload.pages=lease.pages.map(p=>({pageId:p.id,status:'ok'}));
  for(const e of payload.evidence)e.pageId=pageIds[0];
  payload.version=lease.version;
  if(mutate)mutate(payload);
  const posted=await worker(lease.id+'/result',{lease:lease.lease,...payload});
  assert.equal(posted.status(),200,await posted.text());
  assert.equal((await readDraft(id)).job.state,'done');
  assert.equal(draft.id,id);
  return id;
 }
 async function openDraft(id){
  await page.goto(origin+'/scan.html');
  await page.locator('#camera:not([disabled])').waitFor({state:'attached'});
  await page.click('#type-instead');
  await page.click('#resume');
  await page.selectOption('#drafts',id);
  // An unsaved local edit asks before the saved draft replaces it. Accept, as the owner would.
  const replace=d=>d.accept();
  page.on('dialog',replace);
  try{
   await page.click('#open-draft');
   await page.locator('#sync-status').filter({hasText:'Needs review'}).waitFor();
  }finally{page.off('dialog',replace);}
  await page.waitForFunction(()=>document.getElementById('reader-suggestions-list')?.children.length>0);
 }

 const image=await readFile(join(__dirname,'worker/fixtures/clean_print.jpg'));
 const id=await savedWithResult({name:'clean_print.jpg',mimeType:'image/jpeg',buffer:image});
 await openDraft(id);
 const panel=page.locator('#reader-suggestions');
 const lines=page.locator('#reader-suggestions-list .reader-line');
 await page.waitForFunction(()=>document.querySelectorAll('#reader-suggestions-list .reader-line').length===7);
 assert.equal(await lines.count(),7,'all seven recorded reader lines are offered');
 assert.deepEqual(await page.locator('#reader-suggestions-list .reader-text').allTextContents(),recorded.evidence.map(e=>e.raw));
 const where=await page.locator('#reader-suggestions-list .reader-where').allTextContents();
 assert.ok(where.every(w=>/^Page 1, box \d/.test(w)),where.join(' | '));
 assert.match(where[3],/box 5\.6%, 34\.3%/);
 const flagged=await lines.evaluateAll(nodes=>nodes.map(n=>[...n.querySelectorAll('.reader-flag')].map(f=>f.textContent)));
 assert.deepEqual(flagged.map(f=>f.length>0),[false,false,false,true,false,true,false],'fraction lines are flagged');
 assert.ok(flagged[3].includes('Check the fraction')&&flagged[5].includes('Check the fraction'));
 const fields=async()=>page.evaluate(()=>['title','ingredients','instructions','notes'].map(k=>document.getElementById(k).value));
 await page.waitForFunction(()=>document.getElementById('ingredients').value!=='');
 assert.notDeepEqual(await fields(),['','','','']);

 // Hidden confirm path still leaves fields unchanged when dismissed.
 let asked=[];
 await page.evaluate(()=>{
  for(const k of ['title','ingredients','instructions','notes'])document.getElementById(k).value='';
 });
 page.once('dialog',d=>{asked.push(d.message());d.dismiss();});
 await page.evaluate(()=>document.getElementById('use-reader-suggestions').click());
 await page.locator('#progress').filter({hasText:'unchanged'}).waitFor();
 assert.equal(asked.length,1);
 assert.deepEqual(await fields(),['','','','']);

 page.once('dialog',d=>{asked.push(d.message());d.accept();});
 await page.evaluate(()=>document.getElementById('use-reader-suggestions').click());
 await page.waitForFunction(()=>document.getElementById('ingredients').value!=='');
 assert.deepEqual(await fields(),[
  'Buttermilk Biscuits',
  '2 cups all-purpose flour\n1 tbsp baking powder\n1/2 tsp salt\n6 tbsp cold butter\n3/4 cup buttermilk',
  'Bake at 450 F for 12 minutes.',
  ''
 ]);

 // Existing entries: the existing replace confirm is reused, and declining keeps them.
 await openDraft(id);
 await page.evaluate(()=>{document.getElementById('ingredients').value='Owner typed this';});
 page.once('dialog',d=>{asked.push(d.message());d.dismiss();});
 await page.evaluate(()=>document.getElementById('use-reader-suggestions').click());
 await page.locator('#progress').filter({hasText:'unchanged'}).waitFor();
 assert.equal(asked[2],'Replace the currently entered fields with suggestions from the source?');
 assert.equal(await page.inputValue('#ingredients'),'Owner typed this');

 // Hostile reader text renders as text, never as markup.
 const hostile='<img src=x onerror="window.__xss=1"><script>window.__xss=2<\/script>';
 const hostileId=await savedWithResult({name:'clean_print.jpg',mimeType:'image/jpeg',buffer:image},payload=>{
  payload.resultId='b2093840-dfa8-4f18-8a16-11795990ec2d';
  payload.evidence[1].raw=hostile;
  payload.evidence[2].raw='l cups sugar';
  payload.evidence[2].uncertain=true;
  payload.evidence[2].reason='synthetic low contrast';
  payload.evidence[4].confidence=0.4;
 });
 await openDraft(hostileId);
 await page.waitForFunction(()=>document.querySelectorAll('#reader-suggestions-list .reader-line').length===7);
 assert.equal(await lines.count(),7);
 assert.equal(await page.locator('#reader-suggestions-list .reader-text').nth(1).textContent(),hostile);
 assert.equal(await panel.locator('img,script').count(),0);
 assert.equal(await page.evaluate(()=>window.__xss),undefined);
 const hostileFlags=await lines.evaluateAll(nodes=>nodes.map(n=>[...n.querySelectorAll('.reader-flag')].map(f=>f.textContent)));
 assert.ok(hostileFlags[2].includes('Reader marked this line uncertain'));
 assert.ok(hostileFlags[2].includes('Reader note: synthetic low contrast'));
 assert.ok(hostileFlags[2].some(f=>f.includes('may be misread')),hostileFlags[2].join(' | '));
 assert.ok(hostileFlags[4].includes('Low reader confidence (40%)'));
 assert.equal(await page.evaluate(()=>window.__xss),undefined);
 assert.match(await page.locator('#reader-suggestions-list .reader-text').nth(1).textContent(),/<img src=x/);
 assert.deepEqual(errors,[]);
 await fits(page);
});

// Reading progress and the page-level retake message on the phone review screen (#92).
test('reader progress shows queued, reading and done, and a retake page shows one plain message',{
 skip:!chromium?'requires playwright-core':!require('node:fs').existsSync(join(__dirname,'family/captures/store.js'))&&'requires #21'
},async t=>{
 const {kitchen}=await import('./family/server.js');
 const {mkdtemp,rm,readFile}=require('node:fs/promises');
 const root=await mkdtemp(join(require('node:os').tmpdir(),'kitchen-retake-'));
 const reserve=createServer();
 reserve.listen(0,'127.0.0.1');
 await once(reserve,'listening');
 const {port}=reserve.address();
 await new Promise(resolve=>reserve.close(resolve));
 const origin='http://127.0.0.1:'+port;
 const workerToken='synthetic-'.repeat(4);
 let pin,time=0;
 const email='cook@example.invalid';
 const app=kitchen({origin,database:join(root,'db'),captureDirectory:join(root,'originals'),workerToken,
  now:()=>time,send:(_,code)=>{pin=code;},users:[{id:'test',name:'Test',email}],
  groups:[{id:'demo',name:'Demo',members:['test']}]});
 app.listen(port,'127.0.0.1');
 await once(app,'listening');
 let browser;
 t.after(async()=>{
  await browser?.close();
  await new Promise(resolve=>{app.close(resolve);app.closeAllConnections();});
  await rm(root,{recursive:true,force:true});
 });
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 time+=61000;
 // Phone portrait.
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const page=await context.newPage();
 page.setDefaultTimeout(15000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const request=context.request;
 for(const [path,data] of [['/pin',{email}],['/verify',{email}]]){
  if(path==='/verify')data.code=pin;
  const r=await request.post(origin+path,{data,headers:{Origin:origin}});
  assert.ok(r.ok(),path+' '+r.status());
 }
 const worker=async(path,body)=>request.post(origin+'/internal/jobs/'+path,{data:body,headers:{Authorization:'Bearer '+workerToken}});
 const recorded=JSON.parse(await readFile(join(__dirname,'family/fixtures/worker-result.json'),'utf8'));
 const image=await readFile(join(__dirname,'worker/fixtures/shadowed_page.jpg'));

 await page.goto(origin+'/scan.html');
 await page.locator('#camera:not([disabled])').waitFor({state:'attached'});
 await page.setInputFiles('#camera',{name:'shadowed_page.jpg',mimeType:'image/jpeg',buffer:image});
 await items(page).first().waitFor();
 await page.click('#process-recipe');
 await page.locator('#sync-status').filter({hasText:'Queued for the reader'}).waitFor();
 const live=page.locator('#scan-tracker');
 await live.waitFor();
 assert.match(await page.locator('#scan-tracker .pizza-tracker-live').textContent(),/Waiting for scanner|waiting its turn|ahead in line/);

 const lease=await (await worker('lease',{pipelines:['v1']})).json();
 const id=await page.evaluate(async pageId=>{
  const rows=await FamilyKitchen.captureAPI.list();
  for(const row of rows){
   const capture=await FamilyKitchen.captureAPI.read(row.id);
   if(capture.pages?.some(page=>page.id===pageId))return row.id;
  }
  return null;
 },lease.pages[0].id);
 assert.ok(id,'leased capture id');
 await page.locator('#sync-status').filter({hasText:'Reading'}).waitFor();
 assert.match(await page.locator('#scan-tracker .pizza-tracker-live').textContent(),/Reading/);

 // A page-level retake, as the worker reports it: status retake, reason shadow,unreadable.
 const payload=structuredClone(recorded);
 const pageId=lease.pages[0].id;
 payload.hashes=lease.pages.map(p=>p.sha256);
 payload.pages=[{pageId,status:'retake',reason:'shadow,unreadable'}];
 for(const e of payload.evidence){
  e.pageId=pageId;e.raw=null;e.abstain=true;e.uncertain=true;e.reason='no_engine_reading';
 }
 payload.version=lease.version;
 const posted=await worker(lease.id+'/result',{lease:lease.lease,...payload});
 assert.equal(posted.status(),200,await posted.text());

 await page.locator('#sync-status').filter({hasText:'Needs review'}).waitFor();
 await page.locator('#scan-tracker .pizza-tracker-live').filter({hasText:/draft is ready|double-check|check and save/}).waitFor();
 await fits(page);

 // Retake from the page tray replaces the photo.
 await page.locator('#add-another-recipe').click();
 await page.setInputFiles('#camera',{name:'shadowed_page.jpg',mimeType:'image/jpeg',buffer:image});
 await items(page).first().waitFor();
 const chooser=page.waitForEvent('filechooser');
 await items(page).first().locator('details summary').click();
 await items(page).first().getByText('Retake').click();
 const fc=await chooser;
 const clean=await readFile(join(__dirname,'worker/fixtures/clean_print.jpg'));
 await fc.setFiles({name:'clean_print.jpg',mimeType:'image/jpeg',buffer:clean});
 await page.locator('#progress').filter({hasText:'Retake attached'}).waitFor();
 assert.equal(await items(page).count(),1);

 // Reopening a draft that is still queued shows the queued progress.
 await page.goto(origin+'/scan.html');
 await page.locator('#camera:not([disabled])').waitFor({state:'attached'});
 await page.setInputFiles('#camera',{name:'shadowed_page.jpg',mimeType:'image/jpeg',buffer:image});
 await items(page).first().waitFor();
 await page.click('#process-recipe');
 await page.locator('#sync-status').filter({hasText:'Queued for the reader'}).waitFor();
 await page.reload();
 await page.locator('#camera:not([disabled])').waitFor({state:'attached'});
 await page.click('#type-instead');
 await page.click('#resume');
 await page.locator('#drafts option').first().waitFor({state:'attached'});
 const queuedId=await page.evaluate(async()=>{
  const rows=await FamilyKitchen.captureAPI.list();
  return (rows.find(row=>row.job&&row.job.state==='queued')||{}).id;
 });
 await page.selectOption('#drafts',queuedId);
 page.on('dialog',d=>d.accept());
 await page.click('#open-draft');
 await page.locator('#scan-tracker .pizza-tracker-live').filter({hasText:/Waiting for scanner|waiting its turn|ahead in line/}).waitFor();
 assert.deepEqual(errors,[]);
});
