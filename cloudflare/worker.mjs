import {extractCandidate} from './extract.mjs';
import {Problem,need,uuid,manifest,revision,mayReview,canRead,imageSignature,boundedBody,jsonBody,hash,MAX_PAGE} from './domain.mjs';
import {accessIdentity,contributor} from './auth.mjs';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(v,status=200)=>Response.json(v,{status,headers});
const stmt=(e,q,...a)=>e.DB.prepare(q).bind(...a);
const first=(e,q,...a)=>stmt(e,q,...a).first();
const all=async(e,q,...a)=>(await stmt(e,q,...a).all()).results;
async function collection(e,a,id){const r=await first(e,'SELECT c.id,c.name,m.role FROM collections c JOIN memberships m ON c.id=m.collection_id WHERE c.id=? AND m.contributor_id=? AND m.active=1',id,a.id);need(r,404,'Collection not found');return r}
async function capture(e,a,id){need(uuid(id),404,'Recipe not found');const r=await first(e,'SELECT s.*,m.role FROM captures s JOIN memberships m ON m.collection_id=s.collection_id WHERE s.id=? AND m.contributor_id=? AND m.active=1',id,a.id);need(r&&canRead(r.role,r.contributor_id,a.id),404,'Recipe not found');return r}
export async function route(req,e,a,url){
 const path=url.pathname,method=req.method;if(method!=='GET')need(req.headers.get('origin')===url.origin,403,'Invalid request origin');
 if(path==='/api/v1/me'&&method==='GET')return json({actor:a,collections:await all(e,'SELECT c.id,c.name,m.role FROM collections c JOIN memberships m ON c.id=m.collection_id WHERE m.contributor_id=? AND m.active=1 ORDER BY c.name',a.id)});
 if(path==='/api/v1/captures'&&method==='POST'){
 const d=manifest(await jsonBody(req));await collection(e,a,d.collectionId);const digest=await hash(JSON.stringify(d));
 const match=r=>r&&r.contributor_id===a.id&&r.collection_id===d.collectionId&&r.manifest_hash===digest;
 const prior=await first(e,'SELECT * FROM captures WHERE id=?',d.id);if(prior){need(match(prior),409,'Capture ID already used');return json({id:d.id,state:prior.state})}
 const batch=[stmt(e,'INSERT INTO captures(id,collection_id,contributor_id,title,author,memory,kind,manifest_hash) VALUES(?,?,?,?,?,?,?,?)',d.id,d.collectionId,a.id,d.title,d.author,d.memory,d.kind,digest)];
 for(const p of d.pages)batch.push(stmt(e,'INSERT INTO source_pages(capture_id,id,label,ordinal) VALUES(?,?,?,?)',d.id,p.id,p.label,p.ordinal));
 for(const p of d.images)batch.push(stmt(e,'INSERT INTO capture_images(capture_id,id,page_id,ordinal,role,mime,bytes,sha256,object_key) VALUES(?,?,?,?,?,?,?,?,?)',d.id,p.id,p.pageId,p.ordinal,p.role,p.mime,p.bytes,p.sha256,'originals/'+d.collectionId+'/'+d.id+'/'+p.id+'/'+p.sha256));
 try{await e.DB.batch(batch)}catch(err){const existing=await first(e,'SELECT * FROM captures WHERE id=?',d.id);if(match(existing))return json({id:d.id,state:existing.state});throw err}return json({id:d.id,state:'uploading'},201);
 }
 if(path==='/api/v1/captures'&&method==='GET')return json({captures:await all(e,"SELECT s.id,s.title,s.state,s.revision_no,s.created_at,c.name AS collection_name,u.display_name AS contributor FROM captures s JOIN memberships m ON m.collection_id=s.collection_id JOIN collections c ON c.id=s.collection_id JOIN contributors u ON u.id=s.contributor_id WHERE m.contributor_id=? AND m.active=1 AND (m.role IN('owner','reviewer') OR s.contributor_id=?) ORDER BY s.created_at DESC,s.id LIMIT 100",a.id,a.id)});
 const m=path.match(/^\/api\/v1\/captures\/([^/]+)(?:\/(finalize|revisions|images)(?:\/([^/]+))?)?$/);need(m,404,'Not found');const [,id,action,imageId]=m,s=await capture(e,a,id);
 if(!action&&method==='GET')return json({capture:{id:s.id,title:s.title,author:s.author,memory:s.memory,state:s.state,revision:s.revision_no,canReview:mayReview(s.role)},pages:await all(e,'SELECT id,label,ordinal FROM source_pages WHERE capture_id=? ORDER BY ordinal',id),images:await all(e,'SELECT id,page_id,ordinal,role,mime,bytes,state FROM capture_images WHERE capture_id=? ORDER BY ordinal',id),revision:await first(e,'SELECT seq,title,transcription,review_state,created_at,candidate_json FROM revisions WHERE capture_id=? AND seq=?',id,s.revision_no)});
 if(action==='images'&&uuid(imageId)){
 const im=await first(e,'SELECT * FROM capture_images WHERE capture_id=? AND id=?',id,imageId);need(im,404,'Picture not found');
 if(method==='GET'){need(im.state==='verified',404,'Picture not saved');const obj=await e.ORIGINALS.get(im.object_key);need(obj,503,'Original temporarily unavailable');return new Response(obj.body,{headers:{...headers,'Content-Type':im.mime,'Content-Security-Policy':"default-src 'none'; sandbox"}})}
 if(method==='PUT'){
 need(s.contributor_id===a.id,403,'Only the contributor can upload');need(req.headers.get('content-type')===im.mime,415,'Wrong picture type');
 const b=await boundedBody(req,Math.min(MAX_PAGE,im.bytes));need(b.byteLength===im.bytes&&imageSignature(b,im.mime)&&await hash(b)===im.sha256,422,'Picture does not match saved manifest');
 if(im.state==='verified'){const o=await e.ORIGINALS.head(im.object_key);need(o&&o.size===im.bytes&&o.customMetadata?.sha256===im.sha256,503,'Original needs recovery');return json({id:imageId,state:'verified'})}
 need(s.state==='uploading',409,'Capture already submitted');
 const o=await e.ORIGINALS.put(im.object_key,b,{onlyIf:{etagDoesNotMatch:'*'},sha256:im.sha256,httpMetadata:{contentType:im.mime},customMetadata:{sha256:im.sha256}});
 const saved=o||await e.ORIGINALS.head(im.object_key);need(saved&&saved.size===im.bytes&&saved.customMetadata?.sha256===im.sha256,503,'Original not confirmed');
 await stmt(e,"UPDATE capture_images SET state='verified' WHERE capture_id=? AND id=? AND state='pending'",id,imageId).run();return json({id:imageId,state:'verified'});
 }}
 if(action==='finalize'&&!imageId&&method==='POST'){
 need(s.contributor_id===a.id,403,'Only the contributor can submit');const imgs=await all(e,'SELECT object_key,bytes,sha256,state FROM capture_images WHERE capture_id=?',id);need(imgs.length&&imgs.every(x=>x.state==='verified'),409,'Some pictures are not saved yet');
 for(const im of imgs){const o=await e.ORIGINALS.head(im.object_key);need(o&&o.size===im.bytes&&o.customMetadata?.sha256===im.sha256,503,'Original needs recovery')}
 await stmt(e,"UPDATE captures SET state='received',received_at=CURRENT_TIMESTAMP WHERE id=? AND state='uploading' AND NOT EXISTS(SELECT 1 FROM capture_images WHERE capture_id=? AND state!='verified')",id,id).run();
 need((await first(e,'SELECT state FROM captures WHERE id=?',id))?.state==='received',409,'Not all pictures saved');return json({id,state:'received'});
 }
 if(action==='revisions'&&!imageId&&method==='POST'){
 need(s.state==='received',409,'Save original pictures first');const d=revision(await jsonBody(req,300000),mayReview(s.role)),digest=await hash(JSON.stringify(d));
 const old=await first(e,'SELECT seq,payload_hash,actor_id FROM revisions WHERE capture_id=? AND operation_id=?',id,d.operationId);if(old){need(old.payload_hash===digest&&old.actor_id===a.id,409,'Operation ID already used');return json({seq:old.seq,state:d.state})}
 need(s.revision_no===d.base,409,'Another person changed this recipe. Reload before saving.');
 const result=await stmt(e,"INSERT INTO revisions(capture_id,seq,operation_id,actor_id,payload_hash,title,transcription,review_state,candidate_json) SELECT id,revision_no+1,?,?,?,?,?,?,? FROM captures WHERE id=? AND revision_no=? AND state='received'",d.operationId,a.id,digest,d.title,d.transcription,d.state,JSON.stringify(extractCandidate(d.transcription)),id,d.base).run();
 need(result.meta.changes===1,409,'Another person changed this recipe. Reload before saving.');return json({seq:d.base+1,state:d.state},201);
 }throw new Problem(404,'Not found');
}
export default {async fetch(req,e){
 try{const url=new URL(req.url);need(e.PILOT_ENABLED==='true'&&e.DB&&e.ORIGINALS,503,'Private pilot is not enabled');need(typeof e.PILOT_ORIGIN==='string'&&url.origin===e.PILOT_ORIGIN,404,'Unknown site');
 const a=await contributor(e.DB,await accessIdentity(req,e));if(url.pathname.startsWith('/api/'))return await route(req,e,a,url);
 need(req.method==='GET'||req.method==='HEAD',405,'Method not allowed');const response=await e.ASSETS.fetch(req),h=new Headers(response.headers);for(const [k,v] of Object.entries(headers))h.set(k,v);
 h.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
 return new Response(response.body,{status:response.status,headers:h});
 }catch(err){return json({error:err instanceof Problem?err.message:'Could not complete the request. Try again.'},err instanceof Problem?err.status:500)}
}};
