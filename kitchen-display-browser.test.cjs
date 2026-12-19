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
  const allowed=/^\/(?:index\.html|recipes-preview\.json|review-data\.json|[\w-]+\.(?:css|js)|family\/suite\/suite-rail\.(?:css|js)|assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|svg))$/;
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
  if((w>=1024&&h>=736)||(w>=1280&&h>=800))
   assert.ok(box.scroll<=box.inner+8,'overview scrolled at '+w+'x'+h+': '+box.scroll+'>'+box.inner);
  else{
   await page.locator('#wall-hero-title').scrollIntoViewIfNeeded();
   await page.locator('.wall-quick').scrollIntoViewIfNeeded();
   assert.ok((await page.locator('.wall-hero').boundingBox()).height>80,'hero clipped at '+w+'x'+h);
  }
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
  await page.locator('#cook-next').scrollIntoViewIfNeeded();
  const next=await page.locator('#cook-next').boundingBox();
  const prev=await page.locator('#cook-prev').boundingBox();
  assert.ok(next.height>=72*scale-2);
  assert.ok(prev.height>=72*scale-2);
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

function parseRgb(value){
 const m=String(value).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
 if(!m)return null;
 return {r:+m[1],g:+m[2],b:+m[3],a:m[4]==null?1:+m[4]};
}
function relLum({r,g,b}){
 const f=c=>{c/=255;return c<=0.03928?c/12.92:((c+0.055)/1.055)**2.4;};
 return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b);
}
function contrastRatio(fg,bg){
 const a=relLum(fg),b=relLum(bg);
 const hi=Math.max(a,b),lo=Math.min(a,b);
 return (hi+0.05)/(lo+0.05);
}
async function midWordSplits(page,selector){
 return page.$$eval(selector,nodes=>nodes.flatMap(node=>{
  const bad=[];
  const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
  let textNode;
  while((textNode=walker.nextNode())){
   const text=textNode.textContent||'';
   const re=/\S+/g;
   let match;
   while((match=re.exec(text))){
    const range=document.createRange();
    range.setStart(textNode,match.index);
    range.setEnd(textNode,match.index+match[0].length);
    if(range.getClientRects().length>1)bad.push(match[0]);
   }
  }
  return bad;
 }));
}
async function assertReachable(page,selector,label){
 const loc=page.locator(selector).first();
 await loc.scrollIntoViewIfNeeded();
 const box=await loc.boundingBox();
 assert.ok(box&&box.height>12,label+' missing or collapsed');
 const clipped=await loc.evaluate(el=>{
  const box=el.getBoundingClientRect();
  let node=el;
  while(node&&node!==document.documentElement){
   const style=getComputedStyle(node);
   if(/(hidden|clip)/.test(style.overflowY)||/(hidden|clip)/.test(style.overflowX)){
    const parent=node.getBoundingClientRect();
    if(box.bottom>parent.bottom+2||box.top<parent.top-2)return true;
   }
   node=node.parentElement;
  }
  return false;
 });
 assert.equal(clipped,false,label+' clipped');
}
async function setRootText(page,scale){
 await page.evaluate(size=>{document.documentElement.style.fontSize=size;},scale===2?'200%':'');
}

test('hero and idle photos resolve through RecipeMedia',{skip},async t=>{
 const page=await openWall(t,1280,800,{idleMs:700});
 const src=await page.locator('#wall-hero-photo img').getAttribute('src');
 assert.ok(src&&src.includes('classic-pot-roast'),'hero photo src '+src);
 await page.waitForFunction(()=>{
  const img=document.querySelector('#wall-hero-photo img');
  return img&&img.naturalWidth>0;
 });
 assert.equal(await page.evaluate(()=>typeof window.RecipeMedia==='object'&&typeof window.RecipeMedia.figure==='function'),true);
 await page.locator('#wall-ambient:not([hidden])').waitFor({timeout:4000});
 const idleSrc=await page.locator('#ambient-photo img').getAttribute('src');
 assert.ok(idleSrc&&idleSrc.includes('classic-pot-roast'),'idle photo src '+idleSrc);
});

test('timer cards stay transparent with readable contrast on wall and cook mode',{skip},async t=>{
 const page=await openWall(t,1280,800);
 await page.locator('.timer-new').click();
 await page.locator('[data-mins="5"]').click();
 await page.locator('.wall-timers .timer-card').waitFor();
 const wall=await page.locator('.wall-timers .timer-card').evaluate(card=>{
  const digits=card.querySelector('.timer-digits');
  const panel=card.closest('.wall-timers');
  return {
   bg:getComputedStyle(card).backgroundColor,
   color:getComputedStyle(digits).color,
   panel:getComputedStyle(panel).backgroundColor
  };
 });
 const wallBg=parseRgb(wall.bg);
 assert.ok(!wallBg||wallBg.a===0||wall.bg==='transparent'||wall.bg==='rgba(0, 0, 0, 0)', 'timer card background '+wall.bg);
 assert.ok(contrastRatio(parseRgb(wall.color),parseRgb(wall.panel))>=4.5,'wall timer contrast');

 await page.locator('#wall-start-cook').click();
 await page.locator('#cook-title').waitFor();
 const chip=page.locator('.timer-chip').first();
 if(await chip.count())await chip.click();
 else{
  await page.locator('#cook-overview').click();
  await page.locator('.timer-new').click();
  await page.locator('[data-mins="5"]').click();
  await page.locator('#wall-start-cook').click();
 }
 await page.locator('#cook-timer-bar:not([hidden]) .timer-card').waitFor();
 const cook=await page.locator('#cook-timer-bar .timer-card').evaluate(card=>{
  const digits=card.querySelector('.timer-digits');
  const panel=card.closest('.cook-timer-bar');
  return {
   bg:getComputedStyle(card).backgroundColor,
   color:getComputedStyle(digits).color,
   panel:getComputedStyle(panel).backgroundColor
  };
 });
 const cookBg=parseRgb(cook.bg);
 assert.ok(!cookBg||cookBg.a===0||cook.bg==='transparent'||cook.bg==='rgba(0, 0, 0, 0)', 'cook timer card background '+cook.bg);
 assert.ok(contrastRatio(parseRgb(cook.color),parseRgb(cook.panel))>=4.5,'cook timer contrast');
});

test('wall and cook layouts keep hero, timers and actions reachable',{skip},async t=>{
 for(const [w,h] of [[360,800],[1024,600],[1280,800]]){
  for(const scale of [1,2]){
   const page=await openWall(t,w,h,{touch:w<500,kitchenMode:'on'});
   await setRootText(page,scale);
   await noHorizontalOverflow(page);
   await assertReachable(page,'.wall-hero','hero '+w+'x'+h+' @'+scale);
   await assertReachable(page,'.wall-timers','timers '+w+'x'+h+' @'+scale);
   await assertReachable(page,'.wall-week','week '+w+'x'+h+' @'+scale);
   await assertReachable(page,'.wall-quick','quick '+w+'x'+h+' @'+scale);
   const splits=await midWordSplits(page,'.wall-top button, .wall-quick button');
   assert.deepEqual(splits,[], 'mid-word wrap '+w+'x'+h+' @'+scale+': '+splits.join(','));
   if(w>=1280&&scale===1){
    const brand=await page.locator('.wall-brand').boundingBox();
    assert.ok(brand.height>=56,'brand '+brand.height);
   }
   await page.locator('#wall-start-cook').click();
   await page.locator('#cook-title').waitFor();
   await setRootText(page,scale);
   await noHorizontalOverflow(page);
   const cookSplits=await midWordSplits(page,'.cook-top button');
   assert.deepEqual(cookSplits,[], 'cook mid-word wrap '+w+'x'+h+' @'+scale+': '+cookSplits.join(','));
   if(w>=1280&&scale===2){
    assert.equal(await page.locator('#cook-ingredients-toggle').isVisible(),false);
   }
   await assertReachable(page,'#cook-next','cook next '+w+'x'+h+' @'+scale);
   await page.close();
  }
 }
});

test('suite rail leaves the wall week strip and quick actions visible',{skip},async t=>{
 const page=await openWall(t,1280,800);
 await page.evaluate(()=>{
  document.body.dataset.suite='homestead';
  const link=document.createElement('link');
  link.rel='stylesheet';
  link.href='family/suite/suite-rail.css';
  document.head.append(link);
  const rail=document.createElement('nav');
  rail.className='suite-rail';
  rail.setAttribute('aria-label','Homestead OS suite');
  rail.innerHTML='<div class="suite-rail-start"><a class="suite-home" href="/">Homestead OS</a><span class="suite-current-app">Kitchen</span></div>';
  document.body.prepend(rail);
 });
 await page.locator('.suite-rail').waitFor();
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('.suite-rail')).minHeight!=='0px');
 await noHorizontalOverflow(page);
 await assertReachable(page,'.wall-week','suite week');
 await assertReachable(page,'.wall-quick','suite quick');
 const week=await page.locator('.wall-week').boundingBox();
 const quick=await page.locator('.wall-quick').boundingBox();
 assert.ok(week.y+week.height<=800+2,'week strip cut off with suite rail');
 assert.ok(quick.y+quick.height<=800+2,'quick actions cut off with suite rail');
});

async function timerCardLayout(page,selector){
 return page.locator(selector).evaluate(card=>{
  const digits=card.querySelector('.timer-digits');
  const label=card.querySelector('.timer-label');
  const pause=[...card.querySelectorAll('button')].find(btn=>/Pause|Resume/.test(btn.textContent));
  const cardBox=card.getBoundingClientRect();
  const digitBox=digits.getBoundingClientRect();
  const pauseBox=pause.getBoundingClientRect();
  const overlap=!(digitBox.right<=pauseBox.left+1||pauseBox.right<=digitBox.left+1||digitBox.bottom<=pauseBox.top+1||pauseBox.bottom<=digitBox.top+1);
  const words=[];
  const walker=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
  let node;
  while((node=walker.nextNode())){
   const re=/\S+/g;
   let match;
   while((match=re.exec(node.textContent||''))){
    const range=document.createRange();
    range.setStart(node,match.index);
    range.setEnd(node,match.index+match[0].length);
    if(range.getClientRects().length>1)words.push(match[0]);
   }
  }
  return {
   pauseOverflow:pauseBox.right>cardBox.right+1||pauseBox.left<cardBox.left-1,
   overlap,
   splits:words,
   wrap:getComputedStyle(label).overflowWrap,
   wordBreak:getComputedStyle(label).wordBreak
  };
 });
}

test('timer cards stay stacked and readable at 360 and 390 with 200 percent text',{skip},async t=>{
 for(const [w,h] of [[360,800],[390,844]]){
  const page=await openWall(t,w,h,{touch:true,kitchenMode:'on'});
  await page.locator('.timer-new').click();
  await page.locator('[data-mins="5"]').click();
  await setRootText(page,2);
  await page.locator('.wall-timers .timer-card').scrollIntoViewIfNeeded();
  const wall=await timerCardLayout(page,'.wall-timers .timer-card');
  assert.equal(wall.pauseOverflow,false,'wall Pause overflow at '+w);
  assert.equal(wall.overlap,false,'wall digits overlap Pause at '+w);
  assert.deepEqual(wall.splits,[],'wall timer label split at '+w+': '+wall.splits.join(','));
  assert.equal(wall.wrap,'normal');
  assert.equal(wall.wordBreak,'normal');

  await page.locator('#wall-start-cook').click();
  await page.locator('#cook-title').waitFor();
  await setRootText(page,2);
  const chip=page.locator('.timer-chip').first();
  if(await chip.count()) await chip.click();
  else {
   await page.locator('#cook-overview').click();
   await page.locator('.timer-new').click();
   await page.locator('[data-mins="5"]').click();
   await page.locator('#wall-start-cook').click();
   await setRootText(page,2);
  }
  await page.locator('#cook-timer-bar:not([hidden]) .timer-card').waitFor();
  await page.locator('#cook-timer-bar .timer-card').scrollIntoViewIfNeeded();
  const cook=await timerCardLayout(page,'#cook-timer-bar .timer-card');
  assert.equal(cook.pauseOverflow,false,'cook Pause overflow at '+w);
  assert.equal(cook.overlap,false,'cook digits overlap Pause at '+w);
  assert.deepEqual(cook.splits,[],'cook timer label split at '+w+': '+cook.splits.join(','));
  assert.equal(cook.wrap,'normal');
  await page.close();
 }
});

test('wall and cook header buttons keep dark fill and cream text at rest and hover',{skip},async t=>{
 const page=await openWall(t,1280,800,{kitchenMode:'on'});
 function blendOnEvergreen(bg){
  const parsed=parseRgb(bg);
  const base={r:32,g:59,b:45};
  if(!parsed||parsed.a===0)return {...base,a:1};
  if(parsed.a>=1)return parsed;
  return {
   r:Math.round(parsed.r*parsed.a+base.r*(1-parsed.a)),
   g:Math.round(parsed.g*parsed.a+base.g*(1-parsed.a)),
   b:Math.round(parsed.b*parsed.a+base.b*(1-parsed.a)),
   a:1
  };
 }
 async function assertHeaderButton(locator,label){
  await locator.scrollIntoViewIfNeeded();
  const rest=await locator.evaluate(el=>{
   const s=getComputedStyle(el);
   return {bg:s.backgroundColor,color:s.color};
  });
  assert.notEqual(rest.bg,'rgb(237, 240, 230)',label+' rest bg');
  assert.ok(contrastRatio(parseRgb(rest.color),blendOnEvergreen(rest.bg))>=4.5,label+' rest contrast '+rest.bg+' '+rest.color);
  const box=await locator.boundingBox();
  await page.mouse.move(box.x+box.width/2, box.y+box.height/2);
  const hover=await locator.evaluate(el=>{
   const s=getComputedStyle(el);
   return {bg:s.backgroundColor,color:s.color,hover:el.matches(':hover')};
  });
  assert.equal(hover.hover,true,label+' hovered');
  assert.notEqual(hover.bg,'rgb(237, 240, 230)',label+' hover bg');
  assert.ok(contrastRatio(parseRgb(hover.color),blendOnEvergreen(hover.bg))>=4.5,label+' hover contrast '+hover.bg+' '+hover.color);
 }

 await assertHeaderButton(page.locator('.wall-top [data-kitchen-toggle]'),'wall kitchen toggle');
 await assertHeaderButton(page.locator('.wall-top [data-wake-toggle]'),'wall keep screen on');
 await page.locator('#wall-start-cook').click();
 await page.locator('#cook-title').waitFor();
 await assertHeaderButton(page.locator('#cook-overview'),'cook overview');
 await assertHeaderButton(page.locator('#cook [data-wake-toggle]'),'cook keep screen on');

 await page.setViewportSize({width:360,height:800});
 await setRootText(page,2);
 await assertHeaderButton(page.locator('#cook [data-wake-toggle]'),'cook keep screen on 360/200');
});

test('standalone 1280x800 keeps View recipe fully above the week strip',{skip},async t=>{
 const page=await openWall(t,1280,800);
 const fit=await page.evaluate(()=>{
  const hero=document.querySelector('.wall-hero').getBoundingClientRect();
  const view=document.querySelector('#wall-view-recipe').getBoundingClientRect();
  const week=document.querySelector('.wall-week').getBoundingClientRect();
  return {
   viewFits:view.bottom<=hero.bottom+1 && view.top>=hero.top-1,
   aboveWeek:view.bottom<=week.top+1,
   viewBottom:view.bottom,
   heroBottom:hero.bottom,
   weekTop:week.top
  };
 });
 assert.equal(fit.viewFits,true,'View recipe clipped by hero '+JSON.stringify(fit));
 assert.equal(fit.aboveWeek,true,'View recipe overlapped by week strip '+JSON.stringify(fit));
});
