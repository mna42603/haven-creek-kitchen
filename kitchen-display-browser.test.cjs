'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFile}=require('node:fs/promises');
const {join,extname}=require('node:path');
let chromium;
try{({chromium}=require('playwright-core'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}
const skip=!chromium?'Supply playwright-core via NODE_PATH':
 !process.env.CHROME_PATH?'Supply CHROME_PATH':false;

async function serve(t){
 const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml'};
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const filePath=path==='/'?'/index.html':path;
  const allowed=/^\/(?:index\.html|recipes-preview\.json|review-data\.json|[\w-]+\.(?:css|js)|assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|svg))$/;
  if(req.method==='GET'&&allowed.test(filePath)){
   const file=await readFile(join(__dirname,filePath)).catch(()=>null);
   if(file)return res.writeHead(200,{'Content-Type':types[extname(filePath)]||'application/octet-stream'}).end(file);
  }
  res.writeHead(404).end();
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>server.close());
 return 'http://127.0.0.1:'+server.address().port;
}

function mondayKey(d=new Date()){
 const x=new Date(d.getFullYear(),d.getMonth(),d.getDate()-((d.getDay()+6)%7));
 return [x.getFullYear(),String(x.getMonth()+1).padStart(2,'0'),String(x.getDate()).padStart(2,'0')].join('-');
}
function dayName(d=new Date()){
 return ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][(d.getDay()+6)%7];
}
function planSeed(){
 const weekStart=mondayKey();
 return {
  ingredientVersion:2,calendarVersion:1,weekStart,pantry:'',optional:false,stock:{},bought:{},ingredientChoices:{},
  weeks:{},
  plan:[
   {id:'classic-pot-roast-with-carrots-and-onions',batches:1,day:dayName(),meal:'Dinner'},
   {id:'southern-shrimp-and-grits',batches:1,day:dayName(new Date(Date.now()+86400000)),meal:'Dinner'}
  ]
 };
}

async function openWall(t,width,height,opts={}){
 const origin=await serve(t);
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height},hasTouch:!!opts.touch,isMobile:width<500});
 page.setDefaultTimeout(10000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 t.after(()=>{if(errors.length)throw Error(errors.join('\n'));});
 await page.addInitScript(seed=>{
  localStorage.setItem('hcf-preview-v1',JSON.stringify(seed));
  localStorage.setItem('hcf-kitchen-prompt-v1','seen');
  if(seed.kitchenMode && !sessionStorage.getItem('hcf-kitchen-mode-seeded')){
   localStorage.setItem('hcf-kitchen-mode-v1',seed.kitchenMode);
   sessionStorage.setItem('hcf-kitchen-mode-seeded','1');
  }
 },{...planSeed(),kitchenMode:opts.kitchenMode||'off'});
 const idle=opts.idleMs?('&idleMs='+opts.idleMs):'';
 await page.goto(origin+'/index.html?view=wall'+idle);
 await page.locator('#wall-hero-title').waitFor();
 await page.waitForFunction(()=>document.getElementById('wall-hero-title').textContent!=="Loading tonight's dinner");
 return page;
}

async function noHorizontalOverflow(page){
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=1,'Horizontal overflow by '+overflow+'px');
}
async function noInlineStyles(page){
 assert.equal(await page.locator('#wall [style], #cook [style], #kitchen-prompt [style]').count(),0,'inline styles are not allowed');
}
async function guestSafe(page){
 const text=await page.locator('#wall').innerText();
 for(const banned of ['Contributed by','Family story','review notes','original document','account settings','Private note'])
  assert.equal(text.includes(banned),false,banned);
 assert.equal(await page.locator('#wall-scans:not([hidden])').count(),0);
}

test('wall overview fits target kitchen displays with guest-safe content',{skip},async t=>{
 for(const [w,h] of [[1024,600],[1280,800],[1920,1080],[800,1280]]){
  const page=await openWall(t,w,h);
  await noHorizontalOverflow(page);
  await guestSafe(page);
  await noInlineStyles(page);
  const box=await page.evaluate(()=>({scroll:document.documentElement.scrollHeight,inner:innerHeight,title:document.getElementById('wall-hero-title').textContent}));
  assert.match(box.title,/Pot Roast|Classic Pot Roast/);
  assert.ok(box.scroll<=box.inner+8,'overview scrolled at '+w+'x'+h+': '+box.scroll+'>'+box.inner);
  await page.locator('.wall-day').first().click();
  await page.locator('#wall-day-card').waitFor();
  await page.locator('#wall-day-back').click();
  await page.locator('.wall-overview').waitFor();
  assert.equal(await page.locator('.wall-day.is-today').evaluate(el=>el===document.activeElement),true);
 }
});

test('cook mode covers desktop and phone layouts, scaling, timers and finish flow',{skip},async t=>{
 const desktop=await openWall(t,1280,800,{kitchenMode:'on'});
 await desktop.locator('#wall-start-cook').click();
 await desktop.locator('#cook-title').waitFor();
 assert.equal(await desktop.locator('body').getAttribute('data-mode'),'kitchen');
 const startBox=await desktop.locator('#wall-start-cook').boundingBox().catch(()=>null);
 const nextBox=await desktop.locator('#cook-next').boundingBox();
 const prevBox=await desktop.locator('#cook-prev').boundingBox();
 assert.ok(nextBox.height>=72, 'next '+nextBox.height);
 assert.ok(prevBox.height>=72, 'prev '+prevBox.height);
 const ingredient=desktop.locator('.cook-ingredient').first();
 const ingBox=await ingredient.boundingBox();
 assert.ok(ingBox.height>=56,'ingredient '+ingBox.height);
 const before=await ingredient.innerText();
 await desktop.locator('[data-scale="2"]').click();
 const scaled=await desktop.locator('.cook-ingredient').first().innerText();
 assert.notEqual(scaled,before);
 await ingredient.click();
 assert.equal(await ingredient.getAttribute('aria-pressed'),'true');
 const chip=desktop.locator('.timer-chip').first();
 if(await chip.count()){
  await chip.click();
  await desktop.locator('#cook-timer-bar:not([hidden])').waitFor();
  await desktop.locator('#cook-timer-bar').getByRole('button',{name:'+1 min'}).click();
  await desktop.locator('#cook-timer-bar').getByRole('button',{name:'Pause'}).click();
  await desktop.locator('#cook-timer-bar').getByRole('button',{name:'Resume'}).click();
 }
 await desktop.locator('#cook-next').click();
 await desktop.locator('#cook-prev').click();
 const steps=await desktop.locator('#cook-progress-label').textContent();
 assert.match(steps,/Step 1 of /);
 let guard=0;
 while(!(await desktop.locator('#cook-next').textContent()).includes('Finish') && guard++<30)
  await desktop.locator('#cook-next').click();
 await desktop.locator('#cook-next').click();
 await desktop.locator('#wall').waitFor();
 await noInlineStyles(desktop);

 for(const [w,h,scale] of [[360,800,1],[390,844,1],[360,800,2],[390,844,2]]){
  const page=await openWall(t,w,h,{touch:true,kitchenMode:'on'});
  await page.goto(page.url().replace('view=wall','view=cook'));
  await page.locator('#cook-title').waitFor();
  if(scale===2)await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
  await noHorizontalOverflow(page);
  await page.locator('#cook-ingredients-toggle').click();
  const row=await page.locator('.cook-ingredient').first().boundingBox();
  assert.ok(row.height>=56*scale-1,'phone ingredient '+row.height);
  const next=await page.locator('#cook-next').boundingBox();
  const prev=await page.locator('#cook-prev').boundingBox();
  assert.ok(next.height>=72*scale-2);
  assert.ok(prev.y+prev.height<=h+2 || scale===2);
  assert.ok(Math.abs(prev.y-next.y)<8 || scale===2);
 }
});

test('kitchen mode persists, wake lock is opt-in, and ambient idle wakes on tap',{skip},async t=>{
 const page=await openWall(t,1280,800);
 assert.equal(await page.locator('body').getAttribute('data-mode'),null);
 await page.locator('.wall-top [data-kitchen-toggle]').click();
 assert.equal(await page.locator('body').getAttribute('data-mode'),'kitchen');
 await page.reload();
 await page.locator('#wall-hero-title').waitFor();
 assert.equal(await page.locator('body').getAttribute('data-mode'),'kitchen');

 await page.evaluate(()=>{
  window.__wake={requested:0,released:0};
  Object.defineProperty(navigator,'wakeLock',{configurable:true,writable:true,value:{
   request:async()=>{
    window.__wake.requested++;
    return {release:async()=>{window.__wake.released++;},addEventListener(){}};
   }
  }});
 });
 await page.locator('#wall-start-cook').click();
 await page.locator('#cook-title').waitFor();
 assert.equal(await page.evaluate(()=>window.__wake.requested),0);
 await page.locator('#cook [data-wake-toggle]').click();
 assert.ok(await page.evaluate(()=>window.__wake.requested)>=1);
 assert.match(await page.locator('[data-wake-status]').first().textContent(),/Screen stays on|Screen may sleep/);
 await page.locator('#cook-overview').click();
 await page.locator('#wall').waitFor();
 assert.ok(await page.evaluate(()=>window.__wake.released)>=1);

 await page.evaluate(()=>{Object.defineProperty(navigator,'wakeLock',{configurable:true,value:undefined});});
 await page.locator('#wall-start-cook').click();
 await page.locator('#cook [data-wake-note]').waitFor();
 assert.equal(await page.locator('#cook [data-wake-toggle]').isHidden(),true);

 await page.locator('#cook-overview').click();
 await page.goto(page.url().split('?')[0]+'?view=wall&idleMs=800');
 await page.locator('#wall-hero-title').waitFor();
 await page.locator('#wall-ambient:not([hidden])').waitFor({timeout:4000});
 await page.locator('#wall-ambient').click();
 await page.locator('#wall-ambient').waitFor({state:'hidden'});
});

test('wall and cook mode are keyboard reachable with visible focus and no hover-only actions',{skip},async t=>{
 const page=await openWall(t,1280,800);
 await page.keyboard.press('Tab');
 const focused=await page.evaluate(()=>{
  const el=document.activeElement;
  const style=getComputedStyle(el);
  return {tag:el.tagName,outline:style.outlineStyle,width:style.outlineWidth};
 });
 assert.ok(['BUTTON','A'].includes(focused.tag));
 await page.locator('#wall-start-cook').focus();
 const outline=await page.locator('#wall-start-cook').evaluate(el=>{
  el.focus();
  const s=getComputedStyle(el);
  return s.outlineWidth;
 });
 assert.ok(parseFloat(outline)>=2);
 await page.keyboard.press('Enter');
 await page.locator('#cook-title').waitFor();
 await page.locator('#cook-next').focus();
 await page.keyboard.press('Enter');
 assert.match(await page.locator('#cook-progress-label').textContent(),/Step 2 of /);
 await noInlineStyles(page);
});
