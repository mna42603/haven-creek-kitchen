'use strict';
// Synthetic browser checks for the optional scan.html photo crop overlay.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFile}=require('node:fs/promises');
const {readFileSync}=require('node:fs');
const {join,extname}=require('node:path');
let chromium;
try{({chromium}=require('playwright-core'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}

const html=readFileSync(join(__dirname,'scan.html'),'utf8');
const css=readFileSync(join(__dirname,'capture.css'),'utf8');

test('scan.html cache-busters and crop overlay markup stay in place',()=>{
 assert.match(html,/scanner\.js\?v=16/);
 assert.match(html,/capture\.css\?v=8/);
 assert.match(html,/id="page-crop-dialog"/);
 assert.match(html,/id="page-crop-shade"/);
 assert.match(css,/\.page-crop-shade\s*\{[^}]*overflow:\s*hidden/);
 assert.doesNotMatch(css,/\.page-crop-box\s*\{[^}]*box-shadow/);
 assert.match(html,/id="page-crop-apply"/);
 assert.match(html,/id="page-crop-reset"/);
 assert.match(html,/id="page-crop-cancel"/);
 assert.match(css,/touch-action:\s*none/);
 assert.doesNotMatch(css,/html\s*\{[^}]*font-size/);
});

async function serve(t){
 const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2'};
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const allowed=/^\/(?:scan\.html|[\w-]+\.css|(?:recipe-sources|scanner|scan-progress|cookbook-art|fraction-review|header-menu|kitchen-display|printed-reader)\.js|assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|svg|woff2))$/;
  if(req.method==='GET'&&allowed.test(path)){
   const file=await readFile(join(__dirname,path.slice(1))).catch(()=>null);
   if(file)return res.writeHead(200,{'Content-Type':types[extname(path)]||'application/octet-stream'}).end(file);
  }
  res.writeHead(404).end();
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>server.close());
 return 'http://127.0.0.1:'+server.address().port;
}

function mockFamily(){
 const drafts=window.mockDrafts={},files={};
 window.FamilyKitchen={
  id:'test',name:'Synthetic Cook',key:k=>k+'-test',captures:true,recognition:true,
  captureAPI:{
   list:async()=>Object.values(drafts),
   create:async id=>structuredClone(drafts[id]??={id,version:1,pages:[],sources:[],text:'',fields:{}}),
   read:async id=>structuredClone(drafts[id]),
   upload:async(id,key,file)=>{
    const draft=drafts[id];
    const record={id:key,name:file.name,size:file.size,type:file.type,sha256:'abc'+key};
    if(!draft.sources.some(s=>s.id===key))draft.sources.push(record);
    files[key]=file;
    window.mockFiles=files;
    return record;
   },
   source:async(id,record)=>files[record.id],
   save:async(id,changes)=>{
    const draft=drafts[id];
    return structuredClone(Object.assign(draft,changes,{version:changes.version+1}));
   },
   submit:async id=>{
    const draft=drafts[id];
    draft.job={state:'queued',stage:'queued',workerOnline:true,flaggedCount:0,progressPct:8};
    return draft.job;
   },
   counts:async()=>({waiting:1,active:0,readyForReview:0,completed:0})
  }
 };
 window.mockDrafts=drafts;
 window.mockFiles=files;
}

async function card(page,name,width=400,height=300){
 const data=await page.evaluate(({label,width,height})=>{
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  canvas.width=width;canvas.height=height;
  ctx.fillStyle='#f4efe4';ctx.fillRect(0,0,width,height);
  ctx.fillStyle='#9a4320';ctx.fillRect(0,0,48,height);
  ctx.fillStyle='#123333';ctx.fillRect(width-48,0,48,height);
  ctx.fillStyle='#111';ctx.font='28px serif';ctx.fillText(label,64,80);
  return canvas.toDataURL('image/png').split(',')[1];
 },{label:name,width,height});
 return {name:name.replace(/\s+/g,'-')+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')};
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

async function inspectButtons(page,selectors){
 for(const selector of selectors){
  const info=await page.locator(selector).evaluate(el=>{
   const painted=node=>{
    while(node){
     const bg=getComputedStyle(node).backgroundColor;
     const m=String(bg).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
     if(m&&(m[4]===undefined||Number(m[4])>0.95))return bg;
     node=node.parentElement;
    }
    return 'rgb(246,243,236)';
   };
   const s=getComputedStyle(el);
   return {
    height:el.getBoundingClientRect().height,
    color:s.color,
    bg:painted(el),
    border:s.borderTopColor,
    parent:painted(el.parentElement)
   };
  });
  assert.ok(info.height>=44,selector+' height '+info.height);
  const fg=rgb(info.color),bg=rgb(info.bg),border=rgb(info.border),pageBg=rgb(info.parent)||[246,243,236];
  assert.ok(fg&&bg,'parsed colors for '+selector);
  assert.ok(contrast(fg,bg)>=4.5,selector+' text contrast '+contrast(fg,bg));
  const ui=contrast(border,pageBg);
  const fill=contrast(bg,pageBg);
  assert.ok(Math.max(ui,fill)>=3,selector+' UI contrast border '+ui+' fill '+fill);
 }
}

async function overflow(page){
 return page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
}

async function assertShadeClipped(page){
 const report=await page.evaluate(()=>{
  const img=document.getElementById('page-crop-image');
  const stage=document.getElementById('page-crop-stage');
  const shade=document.getElementById('page-crop-shade');
  const box=el=>{
   const r=el.getBoundingClientRect();
   return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};
  };
  const inside=(inner,outer,pad=1)=>
   inner.left>=outer.left-pad&&inner.top>=outer.top-pad&&
   inner.right<=outer.right+pad&&inner.bottom<=outer.bottom+pad;
  const hit=id=>{
   const el=document.getElementById(id);
   el.scrollIntoView({block:'center',inline:'nearest'});
   const r=el.getBoundingClientRect();
   const x=Math.min(innerWidth-1,Math.max(0,r.left+r.width/2));
   const y=Math.min(innerHeight-1,Math.max(0,r.top+r.height/2));
   const stack=document.elementsFromPoint(x,y);
   const visible=stack.some(node=>node===el||el.contains(node));
   const top=stack[0];
   return {id,hit:visible?id:(top&&(top.id||top.className||top.tagName)),text:el.textContent.trim()};
  };
  return {
   image:box(img),stage:box(stage),shade:box(shade),
   shadeOverflow:getComputedStyle(shade).overflow,
   boxShadow:getComputedStyle(document.getElementById('page-crop-box')).boxShadow,
   heading:hit('page-crop-title'),
   reset:hit('page-crop-reset'),
   cancel:hit('page-crop-cancel'),
   apply:hit('page-crop-apply'),
   help:hit('page-crop-help')
  };
 });
 assert.equal(report.shadeOverflow,'hidden');
 assert.ok(!report.boxShadow||report.boxShadow==='none','crop box still paints a shadow: '+report.boxShadow);
 assert.ok(report.shade.width>0&&report.shade.height>0,'shade has no size');
 assert.ok(report.shade.left>=report.image.left-1&&report.shade.top>=report.image.top-1,'shade starts outside image');
 assert.ok(report.shade.right<=report.image.right+1&&report.shade.bottom<=report.image.bottom+1,'shade extends outside image');
 assert.ok(report.shade.left>=report.stage.left-1&&report.shade.right<=report.stage.right+1,'shade extends outside stage');
 for(const item of [report.heading,report.help,report.reset,report.cancel,report.apply]){
  assert.equal(item.hit,item.id,item.id+' is occluded by '+item.hit);
 }
}

async function storedPage(page){
 return page.evaluate(async()=>{
  const saved=await RecipeSources.storage('capture-in-progress');
  const item=saved.pages[0];
  const bmp=await createImageBitmap(item.file);
  const original=item.originalFile?await createImageBitmap(item.originalFile):null;
  const size={
   width:bmp.width,height:bmp.height,type:item.file.type,cropped:!!item.cropped,
   originalWidth:original?original.width:bmp.width,
   originalHeight:original?original.height:bmp.height
  };
  bmp.close();
  original?.close();
  return size;
 });
}

async function waitForCropped(page,cropped){
 for(let i=0;i<40;i++){
  const current=await page.evaluate(async()=>{
   const saved=await RecipeSources.storage('capture-in-progress');
   return !!saved?.pages?.[0]?.cropped;
  });
  if(current===cropped)return;
  await page.waitForTimeout(50);
 }
 throw Error('Timed out waiting for cropped='+cropped);
}

test('optional crop overlay applies, cancels, resets, and stays usable',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'
 });
 t.after(()=>browser.close());

 await t.test('Crop opens, drag or insets apply a smaller upload image, Cancel leaves the page unchanged',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  await page.addInitScript(mockFamily);
  await page.goto(origin+'/scan.html');
  await page.setInputFiles('#camera',await card(page,'Crop me'));
  await page.locator('#pages figure').first().waitFor();
  const crop=page.getByRole('button',{name:'Crop page 1'});
  await crop.waitFor();
  assert.ok((await crop.boundingBox()).height>=44);
  await inspectButtons(page,['#pages .page-crop-open']);
  const before=await storedPage(page);
  assert.equal(before.width,400);
  assert.equal(before.height,300);
  await crop.click();
  await page.locator('#page-crop-dialog').waitFor({state:'visible'});
  await assertShadeClipped(page);
  assert.equal(await page.evaluate(()=>document.activeElement&&document.activeElement.id),'page-crop-title');
  await inspectButtons(page,['#page-crop-reset','#page-crop-cancel','#page-crop-apply']);
  const handle=page.locator('[data-handle="se"]');
  const box=await handle.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x-70,box.y-50,{steps:8});
  await page.mouse.up();
  await page.locator('#page-crop-left').fill('18');
  await page.locator('#page-crop-left').dispatchEvent('change');
  await page.locator('#page-crop-apply').click();
  await page.locator('#page-crop-dialog').waitFor({state:'hidden'});
  await waitForCropped(page,true);
  const cropped=await storedPage(page);
  assert.equal(cropped.cropped,true);
  assert.ok(cropped.width<before.width||cropped.height<before.height,'cropped dimensions '+cropped.width+'x'+cropped.height);
  assert.equal(cropped.originalWidth,400);
  assert.equal(cropped.originalHeight,300);
  assert.equal(cropped.type,'image/jpeg');
  assert.equal(await page.evaluate(()=>document.activeElement&&document.activeElement.getAttribute('aria-label')),'Crop page 1');

  await page.getByRole('button',{name:'Crop page 1'}).click();
  await page.locator('#page-crop-dialog').waitFor({state:'visible'});
  await page.locator('#page-crop-top').fill('22');
  await page.locator('#page-crop-cancel').click();
  await page.locator('#page-crop-dialog').waitFor({state:'hidden'});
  const afterCancel=await storedPage(page);
  assert.equal(afterCancel.width,cropped.width);
  assert.equal(afterCancel.height,cropped.height);
  assert.equal(afterCancel.cropped,true);

  await page.evaluate(()=>{
   document.getElementById('contributor').value='Synthetic Cook';
   document.getElementById('title').value='Crop card';
  });
  await page.locator('#process-recipe').click();
  await page.locator('#sync-status').filter({hasText:/Saved on server|Queued/i}).waitFor();
  const uploaded=await page.evaluate(async()=>{
   const file=Object.values(window.mockFiles)[0];
   const bmp=await createImageBitmap(file);
   const size={width:bmp.width,height:bmp.height,type:file.type};
   bmp.close();
   return size;
  });
  assert.equal(uploaded.width,cropped.width);
  assert.equal(uploaded.height,cropped.height);
  await page.close();
 });

 await t.test('Reset restores the original photo dimensions',async()=>{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.goto(origin+'/scan.html');
  await page.setInputFiles('#gallery',await card(page,'Reset me',360,240));
  await page.locator('#pages figure').first().waitFor();
  await page.getByRole('button',{name:'Crop page 1'}).click();
  await page.locator('#page-crop-right').fill('25');
  await page.locator('#page-crop-bottom').fill('20');
  await page.locator('#page-crop-apply').click();
  await waitForCropped(page,true);
  const cropped=await storedPage(page);
  assert.equal(cropped.cropped,true);
  assert.ok(cropped.width<360||cropped.height<240,'cropped dimensions '+cropped.width+'x'+cropped.height);
  await page.getByRole('button',{name:'Crop page 1'}).click();
  await page.locator('#page-crop-reset').click();
  await waitForCropped(page,false);
  const reset=await storedPage(page);
  assert.equal(reset.width,360);
  assert.equal(reset.height,240);
  await page.locator('#page-crop-cancel').click();
  await page.locator('#page-crop-dialog').waitFor({state:'hidden'});
  const after=await storedPage(page);
  assert.equal(after.width,360);
  assert.equal(after.height,240);
  await page.keyboard.press('Escape');
  await page.close();
 });

 await t.test('keyboard handles move the crop box and Escape cancels',async()=>{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.goto(origin+'/scan.html');
  await page.setInputFiles('#camera',await card(page,'Keys',400,300));
  await page.locator('#pages figure').first().waitFor();
  await page.getByRole('button',{name:'Crop page 1'}).focus();
  await page.keyboard.press('Enter');
  await page.locator('#page-crop-dialog').waitFor({state:'visible'});
  await page.locator('[data-handle="e"]').focus();
  const before=await page.locator('#page-crop-box').evaluate(el=>el.getBoundingClientRect().width);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  const after=await page.locator('#page-crop-box').evaluate(el=>el.getBoundingClientRect().width);
  assert.ok(after<before,'keyboard narrowed crop from '+before+' to '+after);
  await page.keyboard.press('Escape');
  await page.locator('#page-crop-dialog').waitFor({state:'hidden'});
  const stored=await storedPage(page);
  assert.equal(stored.width,400);
  assert.equal(stored.height,300);
  assert.equal(stored.cropped,false);
  await page.close();
 });
});

test('crop controls keep 0px overflow at phone and desktop sizes',{
 skip:chromium?false:'Supply playwright-core to run'
},async t=>{
 const origin=await serve(t);
 for(const zoom of [false,true]){
  const browser=await chromium.launch({
   executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',
   args:zoom?['--blink-settings=defaultFontSize=32']:[]
  });
  t.after(()=>browser.close());
  for(const [width,height] of [[390,844],[1280,800]]){
   const page=await browser.newPage({viewport:{width,height},hasTouch:width<600,isMobile:width<600});
   await page.goto(origin+'/scan.html');
   await page.setInputFiles('#camera',await card(page,'Layout'));
   await page.locator('#pages figure').first().waitFor();
   assert.ok(await overflow(page)<=0,width+'x'+height+(zoom?' 200%':'')+' overflow before crop');
   await inspectButtons(page,['#pages .page-crop-open']);
   await page.getByRole('button',{name:'Crop page 1'}).click();
   await page.locator('#page-crop-dialog').waitFor({state:'visible'});
   await assertShadeClipped(page);
   assert.ok(await overflow(page)<=0,width+'x'+height+(zoom?' 200%':'')+' overflow with crop overlay');
   await inspectButtons(page,['#page-crop-reset','#page-crop-cancel','#page-crop-apply','[data-handle="nw"]','[data-handle="se"]']);
   const handle=await page.locator('[data-handle="nw"]').evaluate(el=>{
    const s=getComputedStyle(el);
    return {touch:s.touchAction,width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height};
   });
   assert.equal(handle.touch,'none');
   assert.ok(handle.width>=44&&handle.height>=44);
   await page.locator('#page-crop-cancel').click();
   await page.close();
  }
 }
});
