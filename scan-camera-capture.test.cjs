'use strict';
// Synthetic checks for Android Chrome camera capture on scan.html.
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
const scanner=readFileSync(join(__dirname,'scanner.js'),'utf8');
const css=readFileSync(join(__dirname,'capture.css'),'utf8');

function inputTag(id){
 const tag=html.match(new RegExp('<input[^>]*id="'+id+'"[^>]*>'));
 assert.ok(tag,'missing #'+id);
 return tag[0];
}

test('scan.html splits rear-camera capture from gallery multi-select',()=>{
 for(const id of ['camera','another']){
  const tag=inputTag(id);
  assert.match(tag,/capture="environment"/);
  assert.doesNotMatch(tag,/\smultiple(?:\s|=|>)/);
  assert.match(tag,/accept="image\/\*"/);
 }
 for(const id of ['gallery','another-gallery']){
  const tag=inputTag(id);
  assert.match(tag,/\smultiple(?:\s|=|>)/);
  assert.doesNotMatch(tag,/capture=/);
  assert.match(tag,/accept="image\/jpeg,image\/png,image\/webp,image\/\*"/);
 }
 assert.match(html,/Take photo/);
 assert.match(html,/Choose from photos/);
 assert.match(html,/Snap another page/);
 assert.match(html,/Add from photos/);
 assert.match(html,/scanner\.js\?v=14/);
 assert.match(html,/capture\.css\?v=6/);
 assert.match(scanner,/\['camera','gallery','documents','another','another-gallery'\]/);
 assert.match(scanner,/target\.value=''/);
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

test('camera and gallery inputs add pages and stay usable at phone and desktop sizes',{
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
   await page.locator('#camera').waitFor({state:'attached'});
   assert.equal(await page.locator('#camera').getAttribute('capture'),'environment');
   assert.equal(await page.locator('#camera').getAttribute('multiple'),null);
   assert.equal(await page.locator('#gallery').getAttribute('multiple'),'');
   assert.equal(await page.locator('label:has(#camera)').innerText(),'Take photo');
   assert.equal(await page.locator('label:has(#gallery)').innerText(),'Choose from photos');
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
   assert.ok(overflow<=0,width+'x'+height+(zoom?' 200%':'')+' overflow '+overflow);
   await inspectButtons(page,['label:has(#camera)','label:has(#gallery)']);
   await page.locator('#camera').focus();
   const focused=await page.locator('label:has(#camera)').evaluate(el=>{
    const s=getComputedStyle(el);
    return {style:s.outlineStyle,width:parseFloat(s.outlineWidth)||0};
   });
   assert.ok(focused.width>=2&&focused.style!=='none','camera focus ring');
   if(!zoom&&width===390){
    await page.setInputFiles('#camera',await card(page,'Front'));
    await page.locator('#pages figure').first().waitFor();
    await page.setInputFiles('#camera',await card(page,'Front again'));
    await page.locator('#pages figure').nth(1).waitFor();
    await page.setInputFiles('#gallery',[await card(page,'Gallery A'),await card(page,'Gallery B')]);
    await page.locator('#pages figure').nth(3).waitFor();
    assert.equal(await page.locator('#another').getAttribute('capture'),'environment');
    assert.equal(await page.locator('#another').getAttribute('multiple'),null);
    assert.equal(await page.locator('#another-gallery').getAttribute('multiple'),'');
    await inspectButtons(page,['label:has(#another)','label:has(#another-gallery)']);
    await page.setInputFiles('#another',await card(page,'Back'));
    await page.locator('#pages figure').nth(4).waitFor();
    await page.setInputFiles('#another-gallery',await card(page,'Back gallery'));
    await page.locator('#pages figure').nth(5).waitFor();
    const after=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(after<=0,'overflow after pages '+after);
   }else{
    await page.setInputFiles('#camera',await card(page,'Layout'));
    await page.locator('#pages figure').first().waitFor();
    await inspectButtons(page,['label:has(#another)','label:has(#another-gallery)']);
    const after=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(after<=0,width+' overflow after page '+after);
   }
   await page.close();
  }
 }
});
