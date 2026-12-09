import {need} from './domain.mjs';
const decode=s=>{need(typeof s==='string'&&/^[A-Za-z0-9_-]+$/.test(s),401,'Invalid sign-in');return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0))};
const parse=s=>JSON.parse(new TextDecoder().decode(decode(s)));
let cache=null;
export async function accessIdentity(req,env){
 const issuer=env.ACCESS_ISSUER,aud=env.ACCESS_AUD;
 need(typeof issuer==='string'&&/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)&&typeof aud==='string'&&aud.length>10,503,'Sign-in not configured');
 const token=req.headers.get('cf-access-jwt-assertion');need(token&&token.length<16000,401,'Please sign in');
 try{const parts=token.split('.');need(parts.length===3,401,'Invalid sign-in');const [h,p,s]=parts,header=parse(h),claims=parse(p),now=Math.floor(Date.now()/1000);
 need(header.alg==='RS256'&&typeof header.kid==='string'&&claims.iss===issuer&&Array.isArray(claims.aud)&&claims.aud.includes(aud)&&Number.isFinite(claims.exp)&&claims.exp>now&&(!('nbf' in claims)||Number.isFinite(claims.nbf)&&claims.nbf<=now)&&typeof claims.sub==='string'&&claims.sub.length>0&&typeof claims.email==='string'&&claims.email.includes('@'),401,'Invalid sign-in');
 if(!cache||cache.issuer!==issuer||cache.until<Date.now()||!cache.keys.some(k=>k.kid===header.kid)){const resp=await fetch(issuer+'/cdn-cgi/access/certs',{redirect:'error'});need(resp.ok,503,'Sign-in temporarily unavailable');const data=await resp.json();need(Array.isArray(data.keys),503,'Sign-in temporarily unavailable');cache={issuer,keys:data.keys,until:Date.now()+300000}}
 const jwk=cache.keys.find(k=>k.kid===header.kid&&k.kty==='RSA');need(jwk,401,'Unknown signing key');
 const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
 need(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(s),new TextEncoder().encode(h+'.'+p)),401,'Invalid sign-in');return {subject:claims.sub,email:claims.email.toLowerCase()};
 }catch(e){if(e.status)throw e;need(false,401,'Invalid sign-in')}
}
export async function contributor(db,identity){
 await db.prepare('UPDATE contributors SET subject=? WHERE email=? AND active=1 AND subject IS NULL').bind(identity.subject,identity.email).run();
 const actor=await db.prepare('SELECT id,display_name FROM contributors WHERE subject=? AND email=? AND active=1').bind(identity.subject,identity.email).first();need(actor,403,'This account is not invited');return actor;
}
