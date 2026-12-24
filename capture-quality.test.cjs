'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const quality=vm.runInNewContext(fs.readFileSync(__dirname+'/recipe-sources.js','utf8')+'\nCaptureQuality');

function sample(pixel){
 const width=320,height=240,data=new Uint8Array(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4;
  data[i]=data[i+1]=data[i+2]=pixel(x,y);
  data[i+3]=255;
 }
 return quality.analyze({data,width,height});
}
const paper=(x,y)=>x>=35&&x<285&&y>=30&&y<210;
const print=(x,y)=>x>55&&x<265&&y%17<2&&x%7<5?35:218;
test('suggests a padded original crop and preserves clean print',()=>{
 const result=sample((x,y)=>paper(x,y)?print(x,y):65);
 assert.equal(result.warnings.length,0);
 assert.equal(result.noisy,false);
 const [x,y,w,h]=result.crop;
 assert.ok(x>0&&x<=35/320&&y>0&&y<=30/240);
 assert.ok(x+w>=285/320&&y+h>=210/240);
 assert.equal(sample(print).crop,null);
});
test('flags blur, glare, shadow, tilt and cut edges as advice',()=>{
 const reports=fn=>sample(fn).warnings.join(' ');
 assert.match(reports((x,y)=>paper(x,y)?212:60),/blurry/);
 assert.match(reports((x,y)=>x>180&&x<255&&y<125?255:print(x,y)),/glare/);
 assert.match(reports((x,y)=>x<110?112:print(x,y)),/shadows/);
 assert.match(reports((x,y)=>paper(x-(y-120)*.25,y)?print(x,y):60),/tilted/);
 assert.match(reports((x,y)=>x<285&&y>=30&&y<210?print(x,y):60),/cut off/);
});
test('rejects dense counter texture before OCR',()=>{
 let seed=100;
 const result=sample(()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>24;});
 assert.ok(result.noisy);
 assert.match(result.warnings.join(' '),/plain counter/);
});
test('reads synthetic JPEG, PNG and WebP headers and rejects excessive or invalid sizes before decoding',async()=>{
 const png='89504e470d0a1a0a0000000d4948445200000140000000f0';
 for(const hex of [png,'ffd8ffe00008010203040506ffc2000b0800f0014001011100',
  '524946461600000057454250565038200a0000000000009d012a4001f000',
  '5249464612000000574542505650384c050000002f3fc13b0000',
  '524946462800000057454250565038580a000000000000003f0100ef0000565038200a0000000000009d012a4001f000']){
  const {width,height}=quality.dimensions(Uint8Array.from(Buffer.from(hex,'hex')).buffer);
  assert.equal(width,320);
  assert.equal(height,240);
 }
 const file=hex=>new File([Buffer.from(hex,'hex')],'synthetic');
 await assert.rejects(quality.inspect(file(png.slice(0,-16)+'00001f4000001389')),/40 megapixels/);
 await assert.rejects(quality.inspect(file('ffd8ff')),/readable still/);
});
