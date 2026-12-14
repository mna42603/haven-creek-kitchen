'use strict';
const RecipeSources=(()=>{
 const limit=2*1024*1024;
 function decode(bytes){
  if(bytes.length>limit)throw Error('Text is too long. Paste the recipe section instead.');
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 }
 async function documentXML(file){
  const b=new Uint8Array(await file.arrayBuffer()),v=new DataView(b.buffer);
  const short=i=>v.getUint16(i,true),word=i=>v.getUint32(i,true);
  const bad=()=>{throw Error('Cannot read this Word document. Save as a standard DOCX or paste the text.');};
  let end=b.length-22;
  while(end>=0&&end>=b.length-65557&&word(end)!==0x06054b50)end--;
  if(end<0||word(end)!==0x06054b50||short(end+10)>3000)bad();
  let pos=word(end+16);
  for(let i=0;i<short(end+10);i++){
   if(word(pos)!==0x02014b50)bad();
   const len=short(pos+28);
   if(decode(b.subarray(pos+46,pos+46+len))==='word/document.xml'){
    const local=word(pos+42),method=short(pos+10),size=word(pos+24);
    if(word(local)!==0x04034b50||short(pos+8)&1||size>limit||![0,8].includes(method))bad();
    const start=local+30+short(local+26)+short(local+28),stop=start+word(pos+20);
    if(stop>pos)bad();
    let stream=file.slice(start,stop).stream();
    if(method===8)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const out=new Uint8Array(size),reader=stream.getReader();
    let offset=0;
    for(;;){
     const {value,done}=await reader.read();
     if(done)break;
     if(offset+value.length>size){await reader.cancel();bad();}
     out.set(value,offset);offset+=value.length;
    }
    if(offset!==size)bad();
    return decode(out);
   }
   pos+=46+len+short(pos+30)+short(pos+32);
  }
  bad();
 }
 function wordText(xml){
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('Unsupported XML.');
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.getElementsByTagName('parsererror').length||doc.documentElement.localName!=='document')throw Error('Invalid Word text.');
  const rows=[];
  for(const p of doc.getElementsByTagNameNS('*','p')){
   let str='';
   for(const part of p.getElementsByTagNameNS('*','*')){
    let parent=part.parentElement;
    while(parent&&parent.localName!=='p')parent=parent.parentElement;
    if(parent!==p)continue;
    if(part.localName==='t')str+=part.textContent;
    if(['br','cr','tab'].includes(part.localName))str+=' ';
   }
   if(str.trim())rows.push(str.trim());
  }
  return rows.join('\n');
 }
 async function read(file){
  if(!file.size||file.size>12*1024*1024)throw Error('Select a nonempty file up to 12 MB.');
  const h=new Uint8Array(await file.slice(0,12).arrayBuffer());
  const ascii=String.fromCharCode(...h);
  if(ascii.startsWith('%PDF-'))return {kind:'pdf',type:'application/pdf'};
  if(h[0]===255&&h[1]===216&&h[2]===255)return {kind:'jpg',type:'image/jpeg'};
  if(ascii.startsWith('\x89PNG\r\n\x1a\n'))return {kind:'png',type:'image/png'};
  if(ascii.startsWith('RIFF')&&ascii.slice(8)==='WEBP')return {kind:'webp',type:'image/webp'};
  if(/\.docx$/i.test(file.name)&&ascii.startsWith('PK'))return {kind:'docx',type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',text:wordText(await documentXML(file))};
  if(/\.txt$/i.test(file.name)&&file.size<=limit){
   const text=decode(new Uint8Array(await file.arrayBuffer()));
   if(!text.includes('\0'))return {kind:'txt',type:'text/plain',text};
  }
  throw Error('Use JPEG, PNG, WebP, PDF, DOCX or UTF-8 TXT.');
 }
 function storage(id,files){
  return new Promise((resolve,reject)=>{
   const open=indexedDB.open((globalThis.FamilyKitchen?.key('hcf-originals-v1')??'hcf-originals-v1'),1);
   open.onupgradeneeded=()=>open.result.createObjectStore('sources');
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{
    const db=open.result;
    try{
     const tx=db.transaction('sources',files===undefined?'readonly':'readwrite');
     const table=tx.objectStore('sources');
     const op=files===undefined?table.get(id):files===null?table.delete(id):table.add(files,id);
     tx.oncomplete=()=>resolve(op.result);
     tx.onabort=()=>reject(tx.error);
    }catch(e){reject(e);}finally{db.close();}
   };
  });
 }
 function preview(root,file,kind){
  if(['jpg','png','webp'].includes(kind)){
   const img=document.createElement('img');
   img.alt=file.name;img.style.maxWidth='100%';
   img.onload=img.onerror=()=>URL.revokeObjectURL(img.src);
   img.src=URL.createObjectURL(file);root.append(img);
  }
  const button=document.createElement('button');
  button.type='button';
  button.textContent=(kind==='pdf'?'Open PDF':'Download')+' · '+file.name;
  button.onclick=()=>{
   const a=document.createElement('a');a.href=URL.createObjectURL(file);
   if(kind==='pdf'){a.target='_blank';a.rel='noopener noreferrer';}
   else a.download=file.name;
   a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  };
  root.append(button);
 }
 return {read,storage,preview,documentXML,wordText};
})();
