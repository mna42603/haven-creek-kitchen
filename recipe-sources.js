'use strict';
const RecipeSources=(()=>{
 const limit=2*1024*1024;
 function decode(bytes){
  if(bytes.length>limit)throw Error('Text is too long. Paste the recipe section instead.');
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 }
 async function documentXML(file){
  const b=new Uint8Array(await file.arrayBuffer()),v=new DataView(b.buffer);
  const deadline=Date.now()+2000;
  const short=i=>v.getUint16(i,true),word=i=>v.getUint32(i,true);
  const bad=()=>{throw Error('Cannot read this Word document. Save as a standard DOCX or paste the text.');};
  let end=b.length-22;
  while(end>=0&&end>=b.length-65557&&word(end)!==0x06054b50)end--;
  if(end<0||word(end)!==0x06054b50||short(end+10)>3000)bad();
  let pos=word(end+16);
  for(let i=0;i<short(end+10);i++){
   if(Date.now()>deadline||word(pos)!==0x02014b50)bad();
   const len=short(pos+28);
   if(len>4096)bad();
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
     if(Date.now()>deadline||offset+value.length>size){await reader.cancel();bad();}
     out.set(value,offset);offset+=value.length;
    }
    if(offset!==size)bad();
    return decode(out);
   }
   pos+=46+len+short(pos+30)+short(pos+32);
  }
  bad();
 }
 function wordText(xml,warnings=[]){
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('Unsupported XML.');
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.getElementsByTagName('parsererror').length||doc.documentElement.localName!=='document')throw Error('Invalid Word text.');
  // Preserve body and table order. Keep adjacent cells distinct so "1" and "2"
  // can never become "12". Avoid interpreting drawings or tracked changes.
  const deadline=Date.now()+2000, out=[];
  let count=0, skipped=false;
  const unsupported=new Set(['drawing','object','pict','del','ins','moveFrom','moveTo','fldSimple','instrText',
   'headerReference','footerReference','footnoteReference','endnoteReference','altChunk','AlternateContent','sym','numPr']);
  function walk(node,depth){
   if(depth>64||++count>80000||Date.now()>deadline)throw Error('Word document is too complex. Paste the recipe text instead.');
   const name=node.localName;
   if(unsupported.has(name)){skipped=true;return;}
   if(name==='t'){out.push(node.textContent);return;}
   if(name==='tab')out.push('\t');
   if(name==='br'||name==='cr')out.push('\n');
   for(const child of node.children)walk(child,depth+1);
   if(name==='p'||name==='tr')out.push('\n');
   if(name==='tc'){
    if(out.at(-1)==='\n')out.pop();
    out.push('\t');
   }
  }
  walk(doc.documentElement,0);
  if(skipped)warnings.push('Some Word content was skipped. Check pictures, numbering, notes and changes against the original.');
  return out.join('').split('\n').map(s=>s.trim()).filter(Boolean).join('\n');
 }
 // Only the classic PDF cross-reference table and simple text are supported.
 // Follow object references in the page tree, never search image bytes for
 // "Page" or printed words. Do not execute actions or load referenced files.
 async function readPDF(file,pdf){
  const bytes=new Uint8Array(await file.arrayBuffer());
  const latin=new TextDecoder('windows-1252');
  const source=latin.decode(bytes), deadline=Date.now()+2000;
  let remaining=limit, tokens=200000;
  const check=ok=>{if(!ok||Date.now()>deadline)throw Error('Unsupported PDF');};
  function reader(s,pos=0){
   function take(re){
    re.lastIndex=pos;
    const match=re.exec(s);
    if(match)pos=re.lastIndex;
    return match?.[0];
   }
   function skip(){while(take(/[\x00\t\n\f\r ]+|%[^\r\n]*/y)){}}
   function next(depth=0){
    check(--tokens>0&&depth<32);
    skip();
    if(pos===s.length)return null;
    if(take(/<</y)){
     const dict=Object.create(null);
     for(;;){
      skip();
      if(take(/>>/y))return dict;
      const key=next(depth+1);
      check(typeof key==='string'&&key.startsWith('/')&&!(key in dict));
      dict[key]=next(depth+1);
     }
    }
    if(take(/\[/y)){
     const array=[];
     for(;;){
      skip();
      if(take(/\]/y))return array;
      check(pos<s.length);
      array.push(next(depth+1));
     }
    }
    if(take(/\(/y)){
     let text='',nest=1;
     while(nest){
      check(pos<s.length&&text.length<65536);
      const c=s[pos++];
      if(c==='\\'){
       const octal=take(/[0-7]{1,3}/y);
       if(octal)text+=String.fromCharCode(parseInt(octal,8));
       else if(!take(/\r\n?|\n/y)){
        const esc=s[pos++];
        text+=({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f'})[esc]??esc;
       }
      }else{
       if(c==='(')nest++;
       if(c===')')nest--;
       if(nest)text+=c;
      }
     }
     return {text};
    }
    if(take(/</y)){
     const data=take(/[a-fA-F0-9\s]*/y).replace(/\s/g,'');
     check(data.length<=131072&&data.length%2===0&&take(/>/y));
     return {text:data.replace(/../g,hex=>String.fromCharCode(parseInt(hex,16)))};
    }
    const ref=take(/\d+\s+\d+\s+R\b/y);
    if(ref)return {ref:ref.split(/\s+/).slice(0,2).join(' ')};
    const token=take(/\/?[^\x00\s()[\]<>%/]+/y);
    check(token&&token.length<256);
    return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)?Number(token):token;
   }
   return {next,streamStart(){skip();check(take(/stream\r?\n/y));return pos;}};
  }
  const start=/startxref\s+(\d+)\s+%%EOF\s*$/.exec(source.slice(-1024));
  check(start);
  const table=reader(source,Number(start[1])), offsets=new Map(), memo=new Map();
  check(table.next()==='xref');
  for(;;){
   const first=table.next();
   if(first==='trailer')break;
   const count=table.next();
   check(Number.isSafeInteger(first)&&Number.isSafeInteger(count)&&count>0&&count<=10000);
   for(let i=0;i<count;i++){
    const offset=table.next(), generation=table.next(), status=table.next();
    check(Number.isSafeInteger(offset)&&Number.isSafeInteger(generation)&&['n','f'].includes(status));
    if(status==='n')offsets.set((first+i)+' '+generation,offset);
   }
  }
  const trailer=table.next();
  check(!trailer['/Encrypt']&&!trailer['/Prev']&&!trailer['/XRefStm']);
  function resolve(value){
   const ref=value?.ref;
   if(!ref)return value;
   if(memo.has(ref))return memo.get(ref);
   check(offsets.has(ref));
   const input=reader(source,offsets.get(ref));
   check(input.next()+' '+input.next()===ref&&input.next()==='obj');
   const item=input.next();
   if(item?.['/Length']!==undefined)item.start=input.streamStart();
   memo.set(ref,item);
   return item;
  }
  const pages=[], seen=new Set();
  function visit(node,resources,depth){
   check(node?.ref&&depth<32&&!seen.has(node.ref)&&pages.length<512);
   seen.add(node.ref);
   const dict=resolve(node);
   resources=dict['/Resources']??resources;
   if(dict['/Type']==='/Page'){pages.push({resources,contents:dict['/Contents']});return;}
   const kids=resolve(dict['/Kids']), before=pages.length;
   check(dict['/Type']==='/Pages'&&Array.isArray(kids));
   for(const child of kids)visit(child,resources,depth+1);
   check(pages.length-before===resolve(dict['/Count']));
  }
  visit(resolve(trailer['/Root'])['/Pages'],null,0);
  check(pages.length);
  pdf.pageCount=pages.length;
  pdf.pageTexts=Array(pages.length).fill('');
  async function content(stream){
   const start=stream.start, size=resolve(stream['/Length']), filter=stream['/Filter'];
   check(start&&Number.isSafeInteger(size)&&size>=0&&size<=limit&&start+size<=source.length&&
    !stream['/F']&&!stream['/DecodeParms']&&/^\s*endstream\b/.test(source.slice(start+size,start+size+32)));
   if(!filter){
    check((remaining-=size)>=0);
    return source.slice(start,start+size);
   }
   check(filter==='/FlateDecode'||(Array.isArray(filter)&&filter.length===1&&filter[0]==='/FlateDecode'));
   const streamReader=file.slice(start,start+size).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
   let text='';
   try{
    for(;;){
     const {done,value}=await streamReader.read();
     if(done)return text;
     check((remaining-=value.length)>=0);
     text+=latin.decode(value);
    }
   }finally{await streamReader.cancel().catch(()=>{});}
  }
  const manual=[];
  for(const [i,page] of pages.entries()){
   try{
    check(remaining>0);
    const fonts=resolve(resolve(page.resources)['/Font']);
    const streams=resolve(page.contents);
    const lines=[];
    let font=null,inside=false,images=false;
    for(const stream of Array.isArray(streams)?streams:[streams]){
     const input=reader(await content(resolve(stream)));
     const args=[];
     for(let token;(token=input.next())!==null;){
      if(typeof token!=='string'||token.startsWith('/')){args.push(token);continue;}
      check(token!=='BI');
      if(token==='Do')images=true;
      if(token==='BT')inside=true;
      if(token==='ET')inside=false;
      if(token==='Tf')font=resolve(fonts[args.at(-2)]);
      if(['Tj','TJ',"'",'"'].includes(token)){
       check(inside&&font?.['/Subtype']==='/Type1'&&!font['/ToUnicode']&&!font['/FontDescriptor']&&
        /^\/(?:Helvetica|Times|Courier)(?:-(?:Roman|Bold|Italic|Oblique|BoldItalic|BoldOblique))?$/.test(font['/BaseFont'])&&
        [undefined,'/WinAnsiEncoding','/StandardEncoding'].includes(font['/Encoding']));
       const value=args.at(-1);
       const line=(Array.isArray(value)?value:[value]).map(part=>{
        if(typeof part==='number')return part<=-120?' ':'';
        check(typeof part?.text==='string'&&!/[^\t\n\r -~]/.test(part.text));
        return part.text;
       }).join('');
       if(line.trim())lines.push(line.trim());
      }
      args.length=0;
     }
    }
    pdf.pageTexts[i]=lines.join('\n');
    if(!lines.length||images)manual.push(i+1);
   }catch{manual.push(i+1);}
  }
  pdf.text=pdf.pageTexts.filter(Boolean).join('\n\n');
  if(manual.length)pdf.warnings.push('Check missing or pictured text on PDF pages '+manual.join(', ')+'.');
  if(pdf.text)pdf.warnings.push('Check PDF reading order, amounts and line breaks before continuing.');
 }
 async function read(file){
  if(!file.size||file.size>12*1024*1024)throw Error('Select a nonempty file up to 12 MB.');
  const h=new Uint8Array(await file.slice(0,12).arrayBuffer());
  const ascii=String.fromCharCode(...h);
  if(ascii.startsWith('%PDF-')){
   const pdf={kind:'pdf',type:'application/pdf',text:'',pageCount:null,warnings:[]};
   try{await readPDF(file,pdf);}
   catch{pdf.warnings.push(pdf.pageCount?'Check the PDF and enter any missing text.':'Open the PDF to check its page count and copy the text.');}
   return pdf;
  }
  if(h[0]===255&&h[1]===216&&h[2]===255)return {kind:'jpg',type:'image/jpeg'};
  if(ascii.startsWith('\x89PNG\r\n\x1a\n'))return {kind:'png',type:'image/png'};
  if(ascii.startsWith('RIFF')&&ascii.slice(8)==='WEBP')return {kind:'webp',type:'image/webp'};
  if(/\.docx$/i.test(file.name)&&ascii.startsWith('PK')){
   const warnings=[];
   let text='';
   try{text=wordText(await documentXML(file),warnings);}
   catch(error){
    // Retain a recognizable package even when its XML exceeds the safe limit.
    if(!ascii.startsWith('PK\x03\x04'))throw error;
    const zip=new TextDecoder('windows-1252').decode(await file.arrayBuffer());
    if(!zip.includes('word/document.xml')||!zip.includes('[Content_Types].xml'))throw error;
    warnings.push('Word text could not be read safely. Open the original and paste the recipe.');
   }
   return {kind:'docx',type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',text,pageCount:1,warnings};
  }
  if(/\.txt$/i.test(file.name)&&file.size<=limit){
   const text=decode(new Uint8Array(await file.arrayBuffer()));
   if(!text.includes('\0'))return {kind:'txt',type:'text/plain',text};
  }
  throw Error('Use JPEG, PNG, WebP, PDF, DOCX or UTF-8 TXT.');
 }
 function storage(id,files,replace=false){
  return new Promise((resolve,reject)=>{
   const open=indexedDB.open((globalThis.FamilyKitchen?.key('hcf-originals-v1')??'hcf-originals-v1'),1);
   open.onupgradeneeded=()=>open.result.createObjectStore('sources');
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{
    const db=open.result;
    try{
     // A logout in this tab may have overtaken a pending IndexedDB open.
     if(globalThis.FamilyKitchen?.signedOut && files)throw Error('Signed out');
     const tx=db.transaction('sources',files===undefined?'readonly':'readwrite');
     const table=tx.objectStore('sources');
     const op=files===undefined?table.get(id):files===null?table.delete(id):replace?table.put(files,id):table.add(files,id);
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

const CaptureQuality=(()=>{
 const pixels=40000000;
 const invalid=()=>{throw Error('Choose a readable still JPEG, PNG or WebP image.');};
 function size(width,height){
  if(!width||!height)invalid();
  if(width*height>pixels)throw Error('Image exceeds 40 megapixels. Choose a smaller copy.');
  return {width,height};
 }
 // Read dimensions before asking the browser to allocate decoded pixels.
 function dimensions(buffer){
  const v=new DataView(buffer),n=v.byteLength;
  const byte=i=>v.getUint8(i),short=i=>v.getUint16(i),word=i=>v.getUint32(i,true);
  if(n<24)invalid();
  if(v.getUint32(0)===0x89504e47&&v.getUint32(4)===0x0d0a1a0a&&
     v.getUint32(8)===13&&v.getUint32(12)===0x49484452)return size(v.getUint32(16),v.getUint32(20));
  if(short(0)===0xffd8){
   let i=2;
   while(i+9<n&&byte(i)===255){
    while(i<n&&byte(i)===255)i++;
    if(i+8>=n)invalid();
    const marker=byte(i++),length=short(i);
    if(length<2||i+length>n||marker===0xda)invalid();
    if([0xc0,0xc1,0xc2].includes(marker)&&length>=8)return size(short(i+5),short(i+3));
    i+=length;
   }
  }
  if(v.getUint32(0)===0x52494646&&v.getUint32(8)===0x57454250&&word(4)+8===n){
   let canvas;
   for(let i=12;i+8<=n;){
    const chunk=v.getUint32(i),length=word(i+4),p=i+8;
    if(p+length>n)invalid();
    let frame;
    if(chunk===0x56503858&&length===10){ // VP8X
     if(byte(p)&2)invalid(); // Animated WebP
     canvas=size((word(p+4)&0xffffff)+1,(word(p+6)>>>8)+1);
    }
    if(chunk===0x56503820&&length>=10&&short(p+3)===0x9d01&&byte(p+5)===42)
     frame=size(v.getUint16(p+6,true)&16383,v.getUint16(p+8,true)&16383);
    if(chunk===0x5650384c&&length>=5&&byte(p)===47)
     frame=size((word(p+1)&16383)+1,((word(p+1)>>>14)&16383)+1);
    if(frame){
     if(canvas&&(canvas.width!==frame.width||canvas.height!==frame.height))invalid();
     return frame;
    }
    i=p+length+(length&1);
   }
  }
  invalid();
 }
 const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
 // Estimate the sheet from small blocks, so a few dark strokes or light
 // flecks on the counter do not determine the suggested crop.
 function analyze({width:w,height:h,data}){
  const warnings=[];
  if(Math.min(w,h)<32)return {warnings:['Move closer so the text fills the picture.'],crop:null,noisy:true};
  const gray=new Uint8Array(w*h);
  for(let i=0;i<gray.length;i++)gray[i]=(data[4*i]+2*data[4*i+1]+data[4*i+2])>>2;
  const step=Math.max(2,Math.round(Math.max(w,h)/64));
  const rows=[],edge=[],middle=[];
  for(let y=0;y+step<=h;y+=step){
   const row=[];
   for(let x=0;x+step<=w;x+=step){
    let sum=0;
    for(let j=y;j<y+step;j++)for(let i=x;i<x+step;i++)sum+=gray[j*w+i];
    const avg=sum/(step*step);
    row.push(avg);
    const margin=Math.min(x/w,y/h,(w-x-step)/w,(h-y-step)/h);
    if(margin<.05)edge.push(avg);
    if(margin>.28)middle.push(avg);
   }
   rows.push(row);
  }
  const paper=median(middle),border=median(edge);
  let crop=null;
  if(paper-border>38){
   const cutoff=border+.46*(paper-border);
   const spans=[];
   rows.forEach((row,y)=>{
    const bright=row.map(n=>n>cutoff);
    const left=bright.indexOf(true),right=bright.lastIndexOf(true)+1;
    if(bright.filter(Boolean).length>row.length*.28)spans.push({left,right,y});
   });
   if(spans.length>rows.length*.28){
    const top=spans.slice(0,Math.ceil(spans.length/4)),bottom=spans.slice(-top.length);
    if(['left','right'].some(key=>Math.abs(median(top.map(r=>r[key]))-median(bottom.map(r=>r[key])))>spans.length*.09))
     warnings.push('The page looks tilted. Hold the camera directly above it.');
    const x=Math.min(...spans.map(r=>r.left)),right=Math.max(...spans.map(r=>r.right));
    const y=spans[0].y,end=spans.at(-1).y+1;
    const clipped=[x<=1,y<=1,right>=rows[0].length-1,end>=rows.length-1].filter(Boolean).length;
    if(clipped)
     warnings.push('An edge may be cut off. Leave space around all four corners.');
    const a=Math.max(0,(x-1)*step/w),b=Math.max(0,(y-1)*step/h);
    // A single visible boundary could be a shadow across the page.
    if(clipped<3)crop=[a,b,Math.min(1,(right+1)*step/w)-a,Math.min(1,(end+1)*step/h)-b];
   }
  }
  // Compare light paper tones across tiles, ignoring isolated dark letters.
  const [x,y,width,height]=crop||[0,0,1,1];
  const dx=Math.max(1,Math.floor(w*width/10)),dy=Math.max(1,Math.floor(h*height/10));
  const tones=[],texture=[];
  let sharp=0;
  for(let j=1;j<9;j++)for(let i=1;i<9;i++){
   const tile=[];
   let edges=0;
   for(let v=0;v<dy;v++)for(let u=0;u<dx;u++){
    const k=(Math.floor(y*h)+j*dy+v)*w+Math.floor(x*w)+i*dx+u;
    tile.push(gray[k]);
    const contrast=Math.max(Math.abs(gray[k]-gray[k-1]),Math.abs(gray[k]-gray[k-w]));
    if(contrast>35)edges++;
    if(contrast>55)sharp++;
   }
   texture.push(edges/tile.length);
   tones.push(tile.sort((a,b)=>a-b)[Math.floor(tile.length*.8)]);
  }
  const typical=median(tones);
  const noisy=median(texture)>.35;
  if(noisy)warnings.push('The background looks busy. Move closer or use a plain counter before reading print.');
  else {
   if(sharp<.002*dx*dy*64)warnings.push('The text may be blurry. Tap to focus and hold steady.');
   if(tones[60]>=252&&typical<233)warnings.push('There may be glare. Turn off the flash or move away from direct light.');
   if(tones[5]<typical-45||typical<115)warnings.push('Check for shadows. Try more even light.');
  }
  return {warnings,crop,noisy};
 }
 async function inspect(file){
  if(!file.size||file.size>12*1024*1024)throw Error('Select a nonempty image up to 12 MB.');
  dimensions(await file.arrayBuffer());
  const image=new Image(),url=URL.createObjectURL(file);
  let timer;
  try{
   image.src=url;
   await Promise.race([image.decode(),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Image took too long to open. Try a smaller copy.')),8000);
   })]);
   const {width,height}=size(image.naturalWidth,image.naturalHeight);
   const scale=Math.min(1,480/Math.max(width,height));
   const canvas=document.createElement('canvas');
   canvas.width=Math.max(1,Math.round(width*scale));
   canvas.height=Math.max(1,Math.round(height*scale));
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='white';
   ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.drawImage(image,0,0,canvas.width,canvas.height);
   return analyze(ctx.getImageData(0,0,canvas.width,canvas.height));
  }finally{
   clearTimeout(timer);
   image.removeAttribute('src');
   URL.revokeObjectURL(url);
  }
 }
 return {inspect,dimensions,analyze};
})();
