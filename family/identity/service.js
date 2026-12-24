import {randomBytes} from 'node:crypto'
import {
  AUDIENCE,CONTRACT_VERSION,FRESH_MS,PROTOCOL_VERSION,entitlementsFor,mapRole,parseDirectory,
  parseGrant,parseRevocation,safeId,safeNext,signPayload,verifySigned
} from './contract.js'

const WRITE_PATHS=new Set(['/plan','/draft','/credit','/members','/members/add','/members/remove','/households'])
const DISPLAY_GET=new Set([
  '/api/suite/status','/api/suite/theme','/api/suite/recipe','/api/identity/session','/me','/check',
  '/display.html','/family/suite/display.js','/family/suite/display.css','/family/suite/suite-card.js',
  '/family/suite/suite-card.css','/family/suite/theme-client.js','/family/suite/theme.css',
  '/family/suite/suite-rail.css','/family/suite/suite-rail.js','/assets/haven-creek-logo.png',
  '/assets/favicon-64.png'
])
const SENSITIVE=new Set(['/members/add','/members/remove','/households','/api/identity/link','/api/identity/unlink','/api/identity/recover'])

export function identityService(db,now,identity,hooks){
  const sql=q=>db.prepare(q)
  db.exec(`CREATE TABLE IF NOT EXISTS identity_links(
    kitchen_member_id TEXT PRIMARY KEY, homestead_household_id TEXT NOT NULL, homestead_member_id TEXT NOT NULL,
    status TEXT NOT NULL, linked_at INTEGER NOT NULL, unlinked_at INTEGER,
    UNIQUE(homestead_household_id, homestead_member_id))`)
  db.exec(`CREATE TABLE IF NOT EXISTS identity_directory(
    household_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, kitchen_enabled INTEGER NOT NULL,
    locked INTEGER NOT NULL, display_approved INTEGER NOT NULL, payload TEXT NOT NULL, updated_at INTEGER NOT NULL)`)
  db.exec(`CREATE TABLE IF NOT EXISTS identity_nonces(jti TEXT PRIMARY KEY, kind TEXT NOT NULL, used_at INTEGER NOT NULL, until INTEGER NOT NULL)`)
  db.exec(`CREATE TABLE IF NOT EXISTS identity_revocations(
    id INTEGER PRIMARY KEY, jti TEXT UNIQUE NOT NULL, household_id TEXT, member_id TEXT, device_id TEXT,
    session_id TEXT, display_id TEXT, revision INTEGER NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL)`)
  db.exec(`CREATE TABLE IF NOT EXISTS identity_session_meta(
    key TEXT PRIMARY KEY, mode TEXT NOT NULL, role TEXT NOT NULL, device_id TEXT, household_id TEXT,
    member_id TEXT, homestead_session_id TEXT, display_id TEXT, revision INTEGER NOT NULL,
    actor_member_id TEXT, effective_member_id TEXT, verified_at INTEGER NOT NULL, entitlements TEXT NOT NULL)`)
  db.exec(`CREATE TABLE IF NOT EXISTS identity_collisions(
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kitchen_member_id TEXT, homestead_household_id TEXT,
    homestead_member_id TEXT, reason TEXT NOT NULL, status TEXT NOT NULL)`)

  const enabled=!!identity?.enabled
  const displayEnabled=!!identity?.displayEnabled
  const macKey=identity?.macKey||''
  const issuer=identity?.issuer||'homestead-os'

  function prune(){
    sql('DELETE FROM identity_nonces WHERE until<=?').run(now())
  }
  function consume(jti,kind,until){
    prune()
    if(sql('SELECT 1 FROM identity_nonces WHERE jti=?').get(jti))return false
    sql('INSERT INTO identity_nonces(jti,kind,used_at,until) VALUES(?,?,?,?)').run(jti,kind,now(),until)
    return true
  }
  function directory(householdId){
    const row=sql('SELECT * FROM identity_directory WHERE household_id=?').get(householdId)
    if(!row)return null
    return {...JSON.parse(row.payload),revision:row.revision,kitchenEnabled:!!row.kitchen_enabled,locked:!!row.locked,displayApproved:!!row.display_approved}
  }
  function memberState(householdId,memberId){
    const dir=directory(householdId)
    if(!dir)return null
    return dir.members.find(row=>row.memberId===memberId)||null
  }
  function revoked(meta){
    const rows=sql('SELECT * FROM identity_revocations').all()
    return rows.some(row=>
      (!row.household_id||row.household_id===meta.householdId)&&
      (!row.member_id||row.member_id===meta.memberId)&&
      (!row.device_id||row.device_id===meta.deviceId)&&
      (!row.session_id||row.session_id===meta.sessionId)&&
      (!row.display_id||row.display_id===meta.displayId)&&
      (row.household_id||row.member_id||row.device_id||row.session_id||row.display_id)
    )
  }
  function linkForHomestead(householdId,memberId){
    return sql("SELECT * FROM identity_links WHERE homestead_household_id=? AND homestead_member_id=? AND status='linked'").get(householdId,memberId)
  }
  function linkForKitchen(memberId){
    return sql("SELECT * FROM identity_links WHERE kitchen_member_id=? AND status='linked'").get(memberId)
  }
  function kitchenMemberId(householdId,memberId){
    return ('hs-'+householdId+'-'+memberId).slice(0,64)
  }
  function syntheticEmail(householdId,memberId){
    return ('hs-'+memberId+'.'+householdId+'@example.invalid').slice(0,254)
  }
  function ensureHomesteadMember(householdId,memberId,role){
    const existing=linkForHomestead(householdId,memberId)
    if(existing)return hooks.liveMember(existing.kitchen_member_id)
    const id=kitchenMemberId(householdId,memberId)
    const email=syntheticEmail(householdId,memberId)
    const home='group-'+householdId
    const label=householdId
    const taken=sql('SELECT * FROM members WHERE email=? OR id=?').get(email,id)
    if(taken){
      if(taken.id===id){
        sql("INSERT OR REPLACE INTO identity_links(kitchen_member_id,homestead_household_id,homestead_member_id,status,linked_at,unlinked_at) VALUES(?,?,?,'linked',?,NULL)")
          .run(id,householdId,memberId,now())
        hooks.refresh()
        return hooks.liveMember(id)
      }
      sql('INSERT INTO identity_collisions(at,kitchen_member_id,homestead_household_id,homestead_member_id,reason,status) VALUES(?,?,?,?,?,?)')
        .run(now(),taken.id,householdId,memberId,'provision-collision','open')
      return null
    }
    sql('INSERT INTO members(id,email,name,home,label,owner,active) VALUES(?,?,?,?,?,?,1)')
      .run(id,email,'Member '+memberId,home,label,Number(role==='owner'))
    sql("INSERT INTO identity_links(kitchen_member_id,homestead_household_id,homestead_member_id,status,linked_at,unlinked_at) VALUES(?,?,?,'linked',?,NULL)")
      .run(id,householdId,memberId,now())
    hooks.refresh()
    return hooks.liveMember(id)
  }
  function metaOf(session){
    return session.identity||null
  }
  function attach(session,meta){
    session.identity=meta
  }
  function persistMeta(key,session){
    const meta=session.identity
    if(!meta||meta.mode==='standalone'){
      sql('DELETE FROM identity_session_meta WHERE key=?').run(key)
      return
    }
    sql(`INSERT OR REPLACE INTO identity_session_meta(key,mode,role,device_id,household_id,member_id,homestead_session_id,display_id,revision,actor_member_id,effective_member_id,verified_at,entitlements)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(key,meta.mode||'standalone',meta.role||'member',meta.deviceId||null,meta.householdId||null,meta.memberId||null,meta.sessionId||null,meta.displayId||null,meta.revision||0,meta.actorMemberId||null,meta.effectiveMemberId||null,meta.verifiedAt||now(),JSON.stringify(meta.entitlements||[]))
  }
  function loadMeta(key,session){
    if(session.identity)return session.identity
    const row=sql('SELECT * FROM identity_session_meta WHERE key=?').get(key)
    if(!row)return null
    session.identity={
      mode:row.mode,role:row.role,deviceId:row.device_id,householdId:row.household_id,memberId:row.member_id,
      sessionId:row.homestead_session_id,displayId:row.display_id,revision:row.revision,
      actorMemberId:row.actor_member_id,effectiveMemberId:row.effective_member_id,verifiedAt:row.verified_at,
      entitlements:JSON.parse(row.entitlements||'[]')
    }
    return session.identity
  }
  function dropMeta(key){
    sql('DELETE FROM identity_session_meta WHERE key=?').run(key)
  }
  function currentAccess(session){
    const meta=session.identity
    if(!meta||meta.mode==='standalone')return {ok:true,meta}
    if(revoked(meta))return {ok:false,reason:'revoked'}
    const dir=directory(meta.householdId)
    if(!dir||!dir.kitchenEnabled)return {ok:false,reason:'app-opt-out'}
    if(meta.mode==='display'){
      if(!displayEnabled)return {ok:false,reason:'display-disabled'}
      if(dir.locked||!dir.displayApproved)return {ok:false,reason:'display-lock'}
      return {ok:true,meta,dir}
    }
    const state=memberState(meta.householdId,meta.memberId)
    if(!state||!state.active||!state.entitled)return {ok:false,reason:'removed'}
    if(dir.revision>meta.revision){
      meta.revision=dir.revision
      meta.role=state.role
      meta.entitlements=entitlementsFor(state.role)
    }else if(state.role!==meta.role){
      meta.role=state.role
      meta.entitlements=entitlementsFor(state.role)
    }
    return {ok:true,meta,dir,state}
  }
  function authorize(session,path,method){
    const access=currentAccess(session)
    if(!access.ok)return {status:401,body:{error:access.reason}}
    const meta=access.meta
    if(!meta||meta.mode==='standalone')return null
    const mapped=mapRole(meta.role)
    if(!mapped)return {status:403,body:{error:'role'}}
    if(meta.mode==='display'){
      if(method!=='GET'&&path!=='/logout'&&path!=='/check')return {status:403,body:{error:'display-read-only'}}
      if(method==='GET'&&DISPLAY_GET.has(path))return null
      if(path==='/logout'||path==='/check')return null
      return {status:403,body:{error:'display-denied'}}
    }
    if(mapped.display)return {status:403,body:{error:'display-denied'}}
    if(!mapped.write&&(method!=='GET'&&WRITE_PATHS.has(path)))return {status:403,body:{error:'restricted'}}
    if(!mapped.write&&method==='POST'&&/\/cloud-reread$/.test(path))return {status:403,body:{error:'restricted'}}
    if(!mapped.manage&&(path==='/members'||path==='/members/add'||path==='/members/remove'))return {status:403,body:{error:'restricted'}}
    if(path==='/api/suite/status'&&method==='GET')return null
    if((path==='/scan.html'||path==='/review.html')&&!mapped.write)return {status:403,body:{error:'denied-deep-link'}}
    return null
  }
  function fresh(session){
    const at=session.identity?.verifiedAt||session.verifiedAt||0
    return now()-at<=FRESH_MS
  }
  function requireFresh(session,path){
    if(!enabled)return null
    if(!SENSITIVE.has(path))return null
    if(fresh(session))return null
    return {status:403,body:{error:'fresh-verification-required'}}
  }
  function publicPath(path){
    return path==='/api/identity/exchange'||path==='/api/identity/directory'||path==='/api/identity/revoke'||path==='/api/identity/contract'
  }
  function rejectRedirect(body,url){
    if(url.searchParams.has('grant')||url.searchParams.has('token')||url.searchParams.has('redirect')||url.searchParams.has('next'))
      return true
    if(!body||typeof body!=='object')return false
    return ['redirect','redirectUrl','returnTo','next','url','callback'].some(key=>body[key]!==undefined&&safeNext(body[key])===null&&key!=='next')
      || (body.next!==undefined&&safeNext(body.next)===null)
      || body.redirect!==undefined || body.redirectUrl!==undefined || body.returnTo!==undefined || body.url!==undefined || body.callback!==undefined
  }
  function handlePublic(path,body,url,reply,issueSession){
    if(!enabled&&path!=='/api/identity/contract')return reply(404)
    if(path==='/api/identity/contract'){
      return reply(200,{
        contractVersion:CONTRACT_VERSION,protocolVersion:PROTOCOL_VERSION,audience:AUDIENCE,app:'haven-creek-kitchen',
        sso:enabled,display:displayEnabled,roles:['owner','parent','member','restricted','display']
      })
    }
    if(rejectRedirect(body,url))return reply(400,{error:'redirect-rejected'})
    if(path==='/api/identity/exchange'){
      if(typeof body.grant!=='string')return reply(400,{error:'malformed'})
      const payload=verifySigned(body.grant,macKey)
      if(!payload)return reply(401,{error:'invalid-grant'})
      if(payload.iss!==issuer)return reply(401,{error:'wrong-issuer'})
      const parsed=parseGrant(payload,now(),issuer)
      if(parsed.error)return reply(parsed.error==='expired'?401:400,{error:parsed.error})
      const grant=parsed.grant
      if(body.deviceId && body.deviceId!==grant.deviceId)return reply(401,{error:'wrong-device'})
      if(body.householdId && body.householdId!==grant.householdId)return reply(401,{error:'wrong-household'})
      if(!consume(grant.jti,'grant',grant.exp+GRANT_KEEP))return reply(401,{error:'replay'})
      if(grant.typ==='display'){
        if(!displayEnabled)return reply(403,{error:'display-disabled'})
        const dir=directory(grant.householdId)
        if(!dir||!dir.kitchenEnabled||dir.locked||!dir.displayApproved)return reply(403,{error:'display-lock'})
        if(revoked({householdId:grant.householdId,memberId:grant.memberId,deviceId:grant.deviceId,sessionId:grant.sessionId,displayId:grant.displayId}))
          return reply(401,{error:'revoked'})
        const person=ensureHomesteadMember(grant.householdId,'display-'+grant.displayId,'display')
        if(!person)return reply(409,{error:'collision'})
        const meta={
          mode:'display',role:'display',deviceId:grant.deviceId,householdId:grant.householdId,memberId:grant.memberId,
          sessionId:grant.sessionId,displayId:grant.displayId,revision:grant.revision,actorMemberId:grant.actorMemberId,
          effectiveMemberId:grant.effectiveMemberId,verifiedAt:now(),entitlements:entitlementsFor('display')
        }
        return issueSession(person,meta,safeNext(body.next)||'/')
      }
      const dir=directory(grant.householdId)
      if(!dir||!dir.kitchenEnabled)return reply(403,{error:'app-opt-out'})
      const state=memberState(grant.householdId,grant.memberId)
      if(!state||!state.active||!state.entitled)return reply(403,{error:'not-entitled'})
      if(state.role!==grant.role)return reply(403,{error:'role-mismatch'})
      if(revoked({householdId:grant.householdId,memberId:grant.memberId,deviceId:grant.deviceId,sessionId:grant.sessionId,displayId:null}))
        return reply(401,{error:'revoked'})
      let person=null
      const linked=linkForHomestead(grant.householdId,grant.memberId)
      if(linked)person=hooks.liveMember(linked.kitchen_member_id)
      else person=ensureHomesteadMember(grant.householdId,grant.memberId,state.role)
      if(!person)return reply(409,{error:'collision'})
      if(person.home && person.home!=='group-'+grant.householdId && !linked){
        // provisioned members use group-<homestead household>
      }
      const meta={
        mode:linked && !String(person.id).startsWith('hs-')?'linked':'homestead',
        role:state.role,deviceId:grant.deviceId,householdId:grant.householdId,memberId:grant.memberId,
        sessionId:grant.sessionId,displayId:null,revision:Math.max(grant.revision,dir.revision),
        actorMemberId:grant.actorMemberId,effectiveMemberId:grant.effectiveMemberId,
        verifiedAt:grant.fresh?now():now(),entitlements:entitlementsFor(state.role)
      }
      if(grant.effectiveMemberId && grant.actorMemberId && grant.effectiveMemberId!==grant.actorMemberId){
        const actorLink=linkForHomestead(grant.householdId,grant.actorMemberId)
        const actor=actorLink?hooks.liveMember(actorLink.kitchen_member_id):ensureHomesteadMember(grant.householdId,grant.actorMemberId,'owner')
        const effectiveLink=linkForHomestead(grant.householdId,grant.effectiveMemberId)
        const effective=effectiveLink?hooks.liveMember(effectiveLink.kitchen_member_id):ensureHomesteadMember(grant.householdId,grant.effectiveMemberId,state.role)
        if(!actor||!effective)return reply(409,{error:'collision'})
        meta.mode='linked'
        return issueSession(actor,meta,safeNext(body.next)||'/',effective)
      }
      return issueSession(person,meta,safeNext(body.next)||'/')
    }
    if(typeof body.notice!=='string')return reply(400,{error:'malformed'})
    const payload=verifySigned(body.notice,macKey)
    if(!payload)return reply(401,{error:'invalid-notice'})
    if(payload.iss!==issuer)return reply(401,{error:'wrong-issuer'})
    if(path==='/api/identity/directory'){
      const parsed=parseDirectory(payload,now(),issuer)
      if(parsed.error)return reply(400,{error:parsed.error})
      const dir=parsed.directory
      const prev=sql('SELECT revision FROM identity_directory WHERE household_id=?').get(dir.householdId)
      if(prev&&dir.revision<prev.revision)return reply(409,{error:'stale-revision'})
      sql(`INSERT OR REPLACE INTO identity_directory(household_id,revision,kitchen_enabled,locked,display_approved,payload,updated_at)
        VALUES(?,?,?,?,?,?,?)`).run(dir.householdId,dir.revision,Number(dir.kitchenEnabled),Number(dir.locked),Number(dir.displayApproved),JSON.stringify(dir),now())
      return reply(200,{revision:dir.revision})
    }
    const parsed=parseRevocation(payload,now(),issuer)
    if(parsed.error)return reply(400,{error:parsed.error})
    const rev=parsed.revocation
    if(!consume(rev.jti,'revoke',now()+24*60*60_000))return reply(401,{error:'replay'})
    sql(`INSERT INTO identity_revocations(jti,household_id,member_id,device_id,session_id,display_id,revision,at,reason)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(rev.jti,rev.householdId,rev.memberId,rev.deviceId,rev.sessionId,rev.displayId,rev.revision,now(),rev.reason)
    hooks.dropMatchingSessions?.(meta=>revoked(meta))
    return reply(200,{revoked:true})
  }
  const GRANT_KEEP=60_000

  function handleAuthed(path,body,session,bound,reply,key){
    if(!enabled)return reply(404)
    if(path==='/api/identity/session'){
      const meta=session.identity||{mode:'standalone',role:bound.effective.owner?'owner':'member',verifiedAt:session.verifiedAt||0}
      return reply(200,{
        contractVersion:CONTRACT_VERSION,mode:meta.mode||'standalone',role:meta.role|| (bound.effective.owner?'owner':'member'),
        householdId:meta.householdId||null,memberId:meta.memberId||null,deviceId:meta.deviceId||null,
        display:meta.mode==='display',linked:!!linkForKitchen(bound.real.id),
        actor:{id:bound.real.id,homesteadMemberId:meta.actorMemberId||null},
        effective:{id:bound.effective.id,homesteadMemberId:meta.effectiveMemberId||null}
      })
    }
    if(path==='/api/identity/link'){
      if(session.identity?.mode==='display')return reply(403,{error:'display-denied'})
      const householdId=safeId(body.householdId),memberId=safeId(body.memberId)
      if(!householdId||!memberId)return reply(400,{error:'explicit-ids-required'})
      if(body.email!==undefined)return reply(409,{error:'email-collision-refused'})
      const dir=directory(householdId)
      if(!dir)return reply(409,{error:'unknown-household'})
      const state=memberState(householdId,memberId)
      if(!state||!state.active)return reply(409,{error:'unknown-member'})
      const existingHome=linkForHomestead(householdId,memberId)
      if(existingHome&&existingHome.kitchen_member_id!==bound.real.id){
        sql('INSERT INTO identity_collisions(at,kitchen_member_id,homestead_household_id,homestead_member_id,reason,status) VALUES(?,?,?,?,?,?)')
          .run(now(),bound.real.id,householdId,memberId,'homestead-member-taken','open')
        return reply(409,{error:'collision'})
      }
      const existingKitchen=linkForKitchen(bound.real.id)
      if(existingKitchen&&(existingKitchen.homestead_household_id!==householdId||existingKitchen.homestead_member_id!==memberId)){
        sql('INSERT INTO identity_collisions(at,kitchen_member_id,homestead_household_id,homestead_member_id,reason,status) VALUES(?,?,?,?,?,?)')
          .run(now(),bound.real.id,householdId,memberId,'kitchen-member-linked','open')
        return reply(409,{error:'collision'})
      }
      sql(`INSERT OR REPLACE INTO identity_links(kitchen_member_id,homestead_household_id,homestead_member_id,status,linked_at,unlinked_at)
        VALUES(?,?,?,'linked',?,NULL)`).run(bound.real.id,householdId,memberId,now())
      session.identity={
        ...(session.identity||{}),mode:'linked',role:state.role,householdId,memberId,
        deviceId:session.identity?.deviceId||'standalone',sessionId:session.identity?.sessionId||'standalone',
        displayId:null,revision:dir.revision,actorMemberId:memberId,effectiveMemberId:memberId,
        verifiedAt:session.verifiedAt||now(),entitlements:entitlementsFor(state.role)
      }
      hooks.audit('identity.link',bound.real.id,bound.real.id,bound.space.id,key)
      return reply(200,{linked:true,householdId,memberId,role:state.role})
    }
    if(path==='/api/identity/unlink'){
      const link=linkForKitchen(bound.real.id)
      if(!link)return reply(400,{error:'not-linked'})
      sql("UPDATE identity_links SET status='unlinked', unlinked_at=? WHERE kitchen_member_id=?").run(now(),bound.real.id)
      session.identity={mode:'standalone',role:bound.real.owner?'owner':'member',deviceId:null,householdId:null,memberId:null,sessionId:null,displayId:null,revision:0,actorMemberId:null,effectiveMemberId:null,verifiedAt:session.verifiedAt||now(),entitlements:[]}
      hooks.audit('identity.unlink',bound.real.id,bound.real.id,bound.space.id,key)
      return reply(200,{linked:false,standalone:true})
    }
    if(path==='/api/identity/recover'){
      const householdId=safeId(body.householdId),memberId=safeId(body.memberId)
      if(!householdId||!memberId)return reply(400,{error:'explicit-ids-required'})
      if(body.email!==undefined)return reply(409,{error:'email-collision-refused'})
      const previous=sql('SELECT * FROM identity_links WHERE kitchen_member_id=?').get(bound.real.id)
      if(!previous||previous.status!=='unlinked')return reply(400,{error:'nothing-to-recover'})
      if(previous.homestead_household_id!==householdId||previous.homestead_member_id!==memberId)
        return reply(409,{error:'recovery-mismatch'})
      const taken=linkForHomestead(householdId,memberId)
      if(taken&&taken.kitchen_member_id!==bound.real.id)return reply(409,{error:'collision'})
      sql("UPDATE identity_links SET status='linked', linked_at=?, unlinked_at=NULL WHERE kitchen_member_id=?").run(now(),bound.real.id)
      hooks.audit('identity.recover',bound.real.id,bound.real.id,bound.space.id,key)
      return reply(200,{linked:true,recovered:true})
    }
    if(path==='/api/identity/reverify'){
      return reply(400,{error:'use-pin'})
    }
    return null
  }

  function boot(session,bound){
    const meta=session.identity
    return {
      identity:{
        contractVersion:CONTRACT_VERSION,sso:enabled,display:displayEnabled,
        mode:meta?.mode||'standalone',role:meta?.role||(bound.effective.owner?'owner':'member'),
        linked:!!linkForKitchen(bound.real.id),
        clearOnSignOut:true
      }
    }
  }

  function markStandalone(session){
    session.verifiedAt=now()
    if(!session.identity)session.identity={mode:'standalone',role:session.user?.owner?'owner':'member',deviceId:null,householdId:null,memberId:null,sessionId:null,displayId:null,revision:0,actorMemberId:null,effectiveMemberId:null,verifiedAt:session.verifiedAt,entitlements:[]}
    else session.identity.verifiedAt=session.verifiedAt
  }

  return {
    enabled,displayEnabled,publicPath,handlePublic,handleAuthed,authorize,requireFresh,boot,
    persistMeta,loadMeta,dropMeta,attach,metaOf,markStandalone,currentAccess,signPayload:(payload)=>signPayload(payload,macKey),
    contract:{contractVersion:CONTRACT_VERSION,protocolVersion:PROTOCOL_VERSION,audience:AUDIENCE}
  }
}

export function mintGrant(macKey,fields,now=Date.now()){
  const role=fields.role||'member'
  const payload={
    v:fields.v||PROTOCOL_VERSION,iss:fields.iss||'homestead-os',aud:fields.aud||AUDIENCE,
    jti:fields.jti||randomBytes(8).toString('hex'),iat:fields.iat??now,exp:fields.exp??now+60_000,
    typ:fields.typ||'personal',householdId:fields.householdId,memberId:fields.memberId??null,
    role,deviceId:fields.deviceId||'device-a',sessionId:fields.sessionId||'session-a',
    entitlements:fields.entitlements||entitlementsFor(role),revision:fields.revision||1,
    displayId:fields.displayId,actorMemberId:fields.actorMemberId,effectiveMemberId:fields.effectiveMemberId,
    fresh:fields.fresh===true
  }
  if(payload.displayId===undefined)delete payload.displayId
  if(payload.actorMemberId===undefined)delete payload.actorMemberId
  if(payload.effectiveMemberId===undefined)delete payload.effectiveMemberId
  if(payload.memberId===null&&payload.typ!=='display')payload.memberId=fields.memberId
  return signPayload(payload,macKey)
}
