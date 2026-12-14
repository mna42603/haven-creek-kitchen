'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {deflateSync}=require('node:zlib');
const script=readFileSync(__dirname+'/recipe-sources.js','utf8')+'\nRecipeSources';
const sources=runInNewContext(script,{TextDecoder,DecompressionStream});

function pdf({kids='5 0 R 4 0 R 3 0 R',font='Helvetica',second='(1/2 cup oats) Tj',trailer=''}={}){
 function stream(text,zip=false){
  const bytes=zip?deflateSync(text).toString('latin1'):text;
  return '<< /Length '+bytes.length+(zip?' /Filter /FlateDecode':'')+' >>\nstream\n'+bytes+'\nendstream';
 }
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids ['+kids+'] /Count 3 /Resources << /Font << /F1 6 0 R >> >> >> >>',
  '<< /Type /Page /Parent 2 0 R /Contents 7 0 R >>',
  '<< /Type /Page /Parent 2 0 R /Contents 8 0 R >>',
  '<< /Type /Page /Parent 2 0 R /Contents 9 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /'+font+' >>',
  stream('q /Image1 Do Q'),
  stream('BT /F1 10 Tf '+second+' ET',true),
  stream('BT /F1 12 Tf [(Oat) -250 <506965>] TJ (Bake \\(optional\\)) Tj ET')
 ];
 let data='%PDF-1.4\n',index='0000000000 65535 f \n';
 objects.forEach((obj,i)=>{
  index+=String(data.length).padStart(10,'0')+' 00000 n \n';
  data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
 });
 const offset=data.length;
 data+='xref\n0 10\n'+index+'trailer\n<< /Size 10 /Root 1 0 R '+trailer+' >>\nstartxref\n'+offset+'\n%%EOF\n';
 return new File([Buffer.from(data,'latin1')],'pie.pdf');
}

test('mixed PDF follows the page tree, preserves fractions and flags scans',async()=>{
 const file=pdf(), before=await file.text();
 const r=await sources.read(file);
 assert.equal(r.kind,'pdf');
 assert.equal(r.pageCount,3);
 assert.deepEqual([...r.pageTexts],['Oat Pie\nBake (optional)','1/2 cup oats','']);
 assert.equal(r.text,'Oat Pie\nBake (optional)\n\n1/2 cup oats');
 assert.match(r.warnings.join(' '),/pages 3/);
 assert.equal(await file.text(),before);
});

test('encrypted, cyclic and unsupported PDFs retain their originals and ask for a count',async()=>{
 for(const file of [pdf({kids:'2 0 R'}),pdf({trailer:'/Encrypt 10 0 R'}),new File(['%PDF-1.7\n%%EOF'],'unknown.pdf')]){
  const r=await sources.read(file);
  assert.equal(r.pageCount,null);
  assert.equal(r.text,'');
  assert.match(r.warnings.join(' '),/page count/);
 }
});

test('an unknown font or an over-limit compressed stream never yields guessed text',async()=>{
 const custom=await sources.read(pdf({font:'Custom'}));
 assert.equal(custom.pageCount,3);
 assert.equal(custom.text,'');
 const large=await sources.read(pdf({second:' '.repeat(2*1024*1024)+'(wrong) Tj'}));
 assert.equal(large.text,'Oat Pie\nBake (optional)');
 assert.match(large.warnings.join(' '),/pages 2, 3/);
});

test('Word traversal preserves paragraphs and cells and warns on skipped drawings',()=>{
 const tag=(localName,...children)=>({localName,children});
 const p=textContent=>tag('p',{localName:'t',textContent});
 const root=tag('document',tag('body',p('Pie'),tag('tbl',tag('tr',tag('tc',p('1/2')),tag('tc',p('cup oats')))),
  tag('drawing',p('hidden')),p('Mix.')));
 class DOMParser{
  parseFromString(){return {documentElement:root,getElementsByTagName:()=>[]};}
 }
 const reader=runInNewContext(script,{DOMParser}),warnings=[];
 assert.equal(reader.wordText('<document/>',warnings),'Pie\n1/2\tcup oats\nMix.');
 assert.match(warnings.join(' '),/skipped/);
 assert.throws(()=>reader.wordText('<!DOCTYPE foo>'));
});

test('unsafe Word packages keep the source and flag manual transcription',async()=>{
 const file=new File(['PK\x03\x04[Content_Types].xml word/document.xml'],'bad-structure.docx');
 const result=await sources.read(file);
 assert.equal(result.pageCount,1);
 assert.equal(result.text,'');
 assert.match(result.warnings.join(' '),/paste/);
});

test('only explicit resumable saves overwrite a local storage key',async()=>{
 const entries=new Map();
 const store={
  get:key=>({result:entries.get(key)}),
  put(value,key){entries.set(key,value);return {result:key};},
  add(value,key){if(entries.has(key))throw Error('duplicate');return this.put(value,key);}
 };
 const db={
  transaction(){
   const tx={objectStore:()=>store};
   queueMicrotask(()=>tx.oncomplete?.());
   return tx;
  },
  close(){}
 };
 const indexedDB={open(){
  const req={result:db};
  queueMicrotask(()=>req.onsuccess());
  return req;
 }};
 const {storage}=runInNewContext(script,{indexedDB});
 await storage('draft','first');
 await assert.rejects(storage('draft','duplicate'),/duplicate/);
 assert.equal(await storage('draft'),'first');
 await storage('draft','edited',true);
 assert.equal(await storage('draft'),'edited');
});
