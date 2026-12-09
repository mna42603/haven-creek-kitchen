export const MAX_PAGE=12*1024*1024,MAX_IMAGES=8;
export class Problem extends Error{constructor(status,message){super(message);this.status=status}}
export const need=(ok,status,msg)=>{if(!ok)throw new Problem(status,msg)};
export const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const str=(x,max)=>typeof x==='string'&&x.length<=max;
export const mimeOK=x=>['image/jpeg','image/png','image/webp'].includes(x);
export const mayReview=r=>r==='owner'||r==='reviewer';
export const canRead=(role,owner,actor)=>mayReview(role)||owner===actor;
export function manifest(x){
 need(x&&uuid(x.id)&&uuid(x.collectionId)&&['card','paper','book','photos'].includes(x.kind),400,'Invalid capture');
 need(str(x.title,200)&&str(x.author,200)&&str(x.memory,4000),400,'Invalid details');
 need(Array.isArray(x.pages)&&x.pages.length>0&&x.pages.length<=MAX_IMAGES&&Array.isArray(x.images)&&x.images.length>0&&x.images.length<=MAX_IMAGES,400,'Add one to eight pictures');
 const pages=new Set(),ids=new Set(),full=new Set();
 x.pages.forEach((p,i)=>{need(p&&uuid(p.id)&&!pages.has(p.id)&&str(p.label,80)&&p.label.trim()&&p.ordinal===i,400,'Invalid page order');pages.add(p.id)});
 x.images.forEach((p,i)=>{need(p&&uuid(p.id)&&!ids.has(p.id)&&pages.has(p.pageId)&&p.ordinal===i&&['full','detail'].includes(p.role)&&mimeOK(p.mime)&&Number.isInteger(p.bytes)&&p.bytes>0&&p.bytes<=MAX_PAGE&&typeof p.sha256==='string'&&/^[0-9a-f]{64}$/.test(p.sha256),400,'Invalid picture manifest');ids.add(p.id);if(p.role==='full')full.add(p.pageId)});
 need(x.pages.every(p=>full.has(p.id)),400,'Each page needs a full picture');
 return {id:x.id,collectionId:x.collectionId,kind:x.kind,title:x.title.trim()||'Untitled recipe',author:x.author.trim(),memory:x.memory,pages:x.pages.map(p=>({id:p.id,label:p.label,ordinal:p.ordinal})),images:x.images.map(p=>({id:p.id,pageId:p.pageId,ordinal:p.ordinal,role:p.role,mime:p.mime,bytes:p.bytes,sha256:p.sha256}))};
}
export function revision(x,reviewer){
 need(x&&uuid(x.operationId)&&Number.isInteger(x.base)&&x.base>=0&&str(x.title,200)&&x.title.trim()&&str(x.transcription,60000)&&['draft','family_reviewed'].includes(x.state),400,'Invalid revision');
 need(x.state!=='family_reviewed'||reviewer,403,'Reviewer permission required');
 need(x.state!=='family_reviewed'||x.transcription.trim(),400,'Enter transcription before review');
 return {operationId:x.operationId,base:x.base,title:x.title.trim(),transcription:x.transcription,state:x.state};
}
export function imageSignature(b,m){
 if(m==='image/jpeg')return b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255&&b[b.length-2]===255&&b[b.length-1]===217;
 if(m==='image/png')return b.length>=24&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v);
 if(m==='image/webp')return b.length>=16&&String.fromCharCode(...b.slice(0,4))==='RIFF'&&String.fromCharCode(...b.slice(8,12))==='WEBP';
 return false;
}
export async function boundedBody(req,limit){
 const declared=req.headers.get('content-length');need(declared===null||/^\d+$/.test(declared)&&Number(declared)<=limit,413,'File too large');need(req.body,400,'Missing body');
 const reader=req.body.getReader(),chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw new Problem(413,'File too large')}chunks.push(value)}}finally{reader.releaseLock()}
 const out=new Uint8Array(size);let pos=0;for(const c of chunks){out.set(c,pos);pos+=c.byteLength}return out;
}
export async function jsonBody(req,limit=100000){need((req.headers.get('content-type')||'').split(';')[0]==='application/json',415,'JSON required');try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(req,limit)))}catch(e){if(e instanceof Problem)throw e;throw new Problem(400,'Invalid JSON')}}
export async function hash(b){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',typeof b==='string'?new TextEncoder().encode(b):b)),v=>v.toString(16).padStart(2,'0')).join('')}
