'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const read=p=>fs.readFileSync(__dirname+'/'+p,'utf8');
const css=read('mobileInteractionContracts.css');
const contract={'readable-text':'15px','supporting-text':'12px','control-text':'16px','action-text':'15px','readable-line-height':'1.45','control-line-height':'1.4','touch-target':'44px'};
for(const [key,value] of Object.entries(contract)){
 assert.ok(css.includes('--phone-'+key+': '+value+';'),key);
 assert.ok(css.includes('var(--phone-'+key+')'),key);
}
for(const page of ['index.html','scan.html','review.html']){
 const html=read(page);
 const sheets=[...html.matchAll(/<link rel="stylesheet" href="([^"?]+)/g)];
 assert.equal(sheets.at(-1)[1],'kitchen-display.css',page);
 assert.equal(sheets.at(-2)[1],'mobileInteractionContracts.css',page);
 assert.equal((html.match(/class="phone-name"/g)||[]).length,3);
 assert.ok(!html.includes('user-scalable=no'));
}
for(const item of ['max-width:620px','any-pointer: coarse','--kitchen-target: 48px','prefers-reduced-motion:reduce','forced-colors:active','env(safe-area-inset-bottom)',':focus-visible'])assert.ok(css.includes(item),item);
assert.ok(!css.includes('@import'));
const js=read('kitchen.js');
assert.ok(js.includes("setAttribute('aria-current','date')"));
assert.ok(js.includes("setAttribute('aria-label','Add meal for '"));
assert.ok(js.includes("wall-view"));
assert.ok(read('kitchen-display.css').includes('--kitchen-touch-target: 3.5rem'));
assert.ok(read('index.html').includes('kitchen-display.js'));
assert.ok(read('kitchen-display.css').includes('background-color: #16382e'));
assert.ok(read('farm-masthead.css').includes('overflow-wrap:normal'));
assert.ok(read('review.html').includes('aria-controls="editor"'));
assert.ok(read('kitchen-display.js').includes("event.key!=='Escape'"));
const scan=read('scan.html'),scanner=read('scanner.js'),captureCss=read('capture.css');
function inputTag(html,id){
 const tag=html.match(new RegExp('<input[^>]*id="'+id+'"[^>]*>'));
 assert.ok(tag,id+' input');
 return tag[0];
}
for(const id of ['camera','another']){
 const tag=inputTag(scan,id);
 assert.ok(tag.includes('capture="environment"'),id+' opens the rear camera');
 assert.ok(!/\smultiple(?:\s|=|>)/.test(tag),id+' must not use multiple');
 assert.ok(tag.includes('accept="image/*"'),id+' accept');
}
for(const id of ['gallery','another-gallery']){
 const tag=inputTag(scan,id);
 assert.ok(/\smultiple(?:\s|=|>)/.test(tag),id+' allows multi-select');
 assert.ok(!tag.includes('capture='),id+' stays a photo picker');
 assert.ok(tag.includes('accept="image/jpeg,image/png,image/webp,image/*"'),id+' accept');
}
assert.ok(scan.includes('Take photo')&&scan.includes('Choose from photos')&&scan.includes('Snap another page')&&scan.includes('Add from photos'));
assert.ok(scan.includes('scanner.js?v=16')&&scan.includes('capture.css?v=8'));
assert.ok(scanner.includes("['camera','gallery','documents','another','another-gallery']"));
assert.ok(scanner.includes("target.value=''")||scanner.includes('target.value=""'));
assert.ok(!/html\s*\{[^}]*font-size/.test(captureCss));
console.log('Responsive tokens, page wiring, touch and accessibility declarations passed.');
