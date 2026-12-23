import {createHmac, timingSafeEqual} from 'node:crypto'

export const CONTRACT_VERSION=1
export const PROTOCOL_VERSION=1
export const AUDIENCE='haven-creek-kitchen'
export const ISSUER='homestead-os'
export const APP_ID='haven-creek-kitchen'
export const GRANT_TTL_MS=60_000
export const GRANT_TTL_MAX_MS=120_000
export const FRESH_MS=10*60_000
export const ROLES=['owner','parent','member','restricted','display']
export const GRANT_TYPES=['personal','display']
export const ID=/^[a-z0-9][a-z0-9_-]{0,63}$/
export const ENTITLEMENTS=[
  'kitchen.plan.read',
  'kitchen.plan.write',
  'kitchen.recipes.read',
  'kitchen.recipes.write',
  'kitchen.members.manage',
  'kitchen.display.read'
]
const ROLE_ENTITLEMENTS={
  owner:['kitchen.plan.read','kitchen.plan.write','kitchen.recipes.read','kitchen.recipes.write','kitchen.members.manage'],
  parent:['kitchen.plan.read','kitchen.plan.write','kitchen.recipes.read','kitchen.recipes.write'],
  member:['kitchen.plan.read','kitchen.plan.write','kitchen.recipes.read','kitchen.recipes.write'],
  restricted:['kitchen.plan.read','kitchen.recipes.read'],
  display:['kitchen.display.read']
}

export function entitlementsFor(role){
  return ROLE_ENTITLEMENTS[role]?[...ROLE_ENTITLEMENTS[role]]:[]
}

export function mapRole(role){
  if(role==='owner')return {role,owner:true,admin:false,write:true,manage:true,display:false}
  if(role==='parent'||role==='member')return {role,owner:false,admin:false,write:true,manage:false,display:false}
  if(role==='restricted')return {role,owner:false,admin:false,write:false,manage:false,display:false}
  if(role==='display')return {role,owner:false,admin:false,write:false,manage:false,display:true}
  return null
}

export function safeId(value){
  return typeof value==='string'&&ID.test(value)?value:null
}

export function safeNext(value){
  if(value===undefined||value===null||value==='')return '/'
  if(typeof value!=='string')return null
  const path=value.trim()
  if(path!=='/'&&path!=='/plan'&&path!=='/scan.html'&&path!=='/review.html'&&path!=='/print.html')return null
  return path
}

export function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  if(value&&typeof value==='object'){
    return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'
  }
  return JSON.stringify(value)
}

export function signPayload(payload,macKey){
  const body=Buffer.from(canonical(payload)).toString('base64url')
  const mac=createHmac('sha256',macKey).update(body).digest('base64url')
  return body+'.'+mac
}

export function verifySigned(token,macKey){
  if(typeof token!=='string'||token.length>4000||typeof macKey!=='string'||macKey.length<32)return null
  const dot=token.indexOf('.')
  if(dot<1||dot===token.length-1||token.indexOf('.',dot+1)!==-1)return null
  const body=token.slice(0,dot),mac=token.slice(dot+1)
  if(!/^[A-Za-z0-9_-]+$/.test(body)||!/^[A-Za-z0-9_-]+$/.test(mac))return null
  const expected=createHmac('sha256',macKey).update(body).digest()
  let given
  try{given=Buffer.from(mac,'base64url')}catch{return null}
  if(given.length!==expected.length||!timingSafeEqual(given,expected))return null
  try{
    const parsed=JSON.parse(Buffer.from(body,'base64url').toString('utf8'))
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null
    return parsed
  }catch{return null}
}

function stringList(value,allowed){
  if(!Array.isArray(value)||!value.length||value.length>16)return null
  const out=[]
  for(const item of value){
    if(typeof item!=='string'||!allowed.includes(item)||out.includes(item))return null
    out.push(item)
  }
  return out
}

export function parseGrant(payload,now,issuer=ISSUER){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return {error:'malformed'}
  if(payload.v!==PROTOCOL_VERSION)return {error:'unsupported-version'}
  if(payload.aud!==AUDIENCE)return {error:'wrong-audience'}
  if(payload.iss!==issuer)return {error:'wrong-issuer'}
  if(!safeId(payload.jti)||!safeId(payload.householdId)||!safeId(payload.deviceId)||!safeId(payload.sessionId))
    return {error:'malformed'}
  if(!GRANT_TYPES.includes(payload.typ)||!ROLES.includes(payload.role))return {error:'malformed'}
  if(!Number.isSafeInteger(payload.iat)||!Number.isSafeInteger(payload.exp)||!Number.isSafeInteger(payload.revision)||payload.revision<1)
    return {error:'malformed'}
  if(payload.exp<=now)return {error:'expired'}
  if(payload.exp<=payload.iat||payload.exp-payload.iat>GRANT_TTL_MAX_MS)return {error:'malformed'}
  if(payload.iat>now+5_000)return {error:'malformed'}
  const entitlements=stringList(payload.entitlements,ENTITLEMENTS)
  if(!entitlements)return {error:'malformed'}
  if(payload.typ==='display'){
    if(payload.role!=='display'||!safeId(payload.displayId))return {error:'malformed'}
    if(payload.memberId!=null&&!safeId(payload.memberId))return {error:'malformed'}
  }else{
    if(payload.role==='display'||!safeId(payload.memberId))return {error:'malformed'}
  }
  if(payload.actorMemberId!=null&&!safeId(payload.actorMemberId))return {error:'malformed'}
  if(payload.effectiveMemberId!=null&&!safeId(payload.effectiveMemberId))return {error:'malformed'}
  if(payload.email!=null)return {error:'email-not-identity'}
  return {grant:{
    v:payload.v,iss:payload.iss,aud:payload.aud,jti:payload.jti,iat:payload.iat,exp:payload.exp,
    typ:payload.typ,householdId:payload.householdId,memberId:payload.memberId||null,role:payload.role,
    deviceId:payload.deviceId,sessionId:payload.sessionId,entitlements,revision:payload.revision,
    displayId:payload.displayId||null,actorMemberId:payload.actorMemberId||payload.memberId||null,
    effectiveMemberId:payload.effectiveMemberId||payload.memberId||null,fresh:payload.fresh===true
  }}
}

export function parseDirectory(payload,now,issuer=ISSUER){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return {error:'malformed'}
  if(payload.v!==PROTOCOL_VERSION)return {error:'unsupported-version'}
  if(payload.aud!==AUDIENCE)return {error:'wrong-audience'}
  if(payload.iss!==issuer)return {error:'wrong-issuer'}
  if(!safeId(payload.householdId)||!Number.isSafeInteger(payload.revision)||payload.revision<1)
    return {error:'malformed'}
  if(!Number.isSafeInteger(payload.iat)||payload.iat>now+5_000)return {error:'malformed'}
  if(typeof payload.kitchenEnabled!=='boolean'||typeof payload.locked!=='boolean')return {error:'malformed'}
  if(!Array.isArray(payload.members)||payload.members.length>64)return {error:'malformed'}
  const members=[]
  for(const row of payload.members){
    if(!row||typeof row!=='object'||!safeId(row.memberId)||!ROLES.includes(row.role)||row.role==='display')
      return {error:'malformed'}
    if(typeof row.active!=='boolean'||typeof row.entitled!=='boolean')return {error:'malformed'}
    members.push({memberId:row.memberId,role:row.role,active:row.active,entitled:row.entitled})
  }
  return {directory:{
    v:payload.v,iss:payload.iss,aud:payload.aud,householdId:payload.householdId,revision:payload.revision,
    iat:payload.iat,kitchenEnabled:payload.kitchenEnabled,locked:payload.locked,members,
    displayApproved:payload.displayApproved===true
  }}
}

export function parseRevocation(payload,now,issuer=ISSUER){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return {error:'malformed'}
  if(payload.v!==PROTOCOL_VERSION)return {error:'unsupported-version'}
  if(payload.aud!==AUDIENCE)return {error:'wrong-audience'}
  if(payload.iss!==issuer)return {error:'wrong-issuer'}
  if(!safeId(payload.jti)||!Number.isSafeInteger(payload.iat)||payload.iat>now+5_000)return {error:'malformed'}
  if(!Number.isSafeInteger(payload.revision)||payload.revision<1)return {error:'malformed'}
  const householdId=payload.householdId==null?null:safeId(payload.householdId)
  const memberId=payload.memberId==null?null:safeId(payload.memberId)
  const deviceId=payload.deviceId==null?null:safeId(payload.deviceId)
  const sessionId=payload.sessionId==null?null:safeId(payload.sessionId)
  const displayId=payload.displayId==null?null:safeId(payload.displayId)
  if(payload.householdId!=null&&!householdId)return {error:'malformed'}
  if(payload.memberId!=null&&!memberId)return {error:'malformed'}
  if(payload.deviceId!=null&&!deviceId)return {error:'malformed'}
  if(payload.sessionId!=null&&!sessionId)return {error:'malformed'}
  if(payload.displayId!=null&&!displayId)return {error:'malformed'}
  if(!householdId&&!memberId&&!deviceId&&!sessionId&&!displayId)return {error:'malformed'}
  return {revocation:{
    v:payload.v,iss:payload.iss,aud:payload.aud,jti:payload.jti,iat:payload.iat,revision:payload.revision,
    householdId,memberId,deviceId,sessionId,displayId,reason:typeof payload.reason==='string'?payload.reason.slice(0,80):'revoked'
  }}
}

export function resolveIdentity(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const sso=raw.sso&&typeof raw.sso==='object'&&!Array.isArray(raw.sso)?raw.sso:{}
  const display=raw.display&&typeof raw.display==='object'&&!Array.isArray(raw.display)?raw.display:{}
  const enabled=sso.enabled===true
  const displayEnabled=enabled&&display.enabled===true
  if(!enabled)return {enabled:false,displayEnabled:false,issuer:ISSUER,audience:AUDIENCE,macKey:null,protocolVersion:PROTOCOL_VERSION}
  const macKey=typeof sso.macKey==='string'?sso.macKey:''
  const issuer=typeof sso.issuer==='string'&&sso.issuer?sso.issuer:ISSUER
  if(macKey.length<32||issuer.length>80)throw Error('Check identity settings')
  return {enabled:true,displayEnabled,issuer,audience:AUDIENCE,macKey,protocolVersion:PROTOCOL_VERSION,contractVersion:CONTRACT_VERSION}
}

export function validateContractDocument(doc){
  const errors=[]
  if(!doc||typeof doc!=='object')return ['document']
  if(doc.contractVersion!==CONTRACT_VERSION)errors.push('contractVersion')
  if(doc.protocolVersion!==PROTOCOL_VERSION)errors.push('protocolVersion')
  if(doc.audience!==AUDIENCE)errors.push('audience')
  if(doc.app!==APP_ID)errors.push('app')
  if(!Array.isArray(doc.roles)||ROLES.some(role=>!doc.roles.includes(role)))errors.push('roles')
  return errors
}
