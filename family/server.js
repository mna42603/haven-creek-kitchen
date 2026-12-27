import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes, randomInt, createHash, timingSafeEqual} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {existsSync, readFileSync} from 'node:fs'
import {extname, isAbsolute} from 'node:path'
import {captureStore} from './captures/store.js'
import {createPinDelivery,normalizeAllowlist,normalizePhone,normalizeSmsCaps,parsePhoneInput,normalizePinChannel,smsOptIn,pinDeliveryMax,pinDeliveryTtl,pinReadyCacheMs,pinReadyRate,prunePinDeliveries,smsHost} from './pin-delivery.js'
import {resolveSuite,stripBasePath} from './suite/config.js'
import {applySuiteShell} from './suite/html.js'
import {canManage,parseDay,parseView,suiteStatus,unavailableBody} from './suite/status.js'
import {themeStore} from './suite/theme.js'
import {approvedRecipe} from './suite/recipe.js'
import {hintFromSearch,safeRecipeId} from './suite/nav.js'
import {resolveIdentity} from './identity/contract.js'
import {identityService} from './identity/service.js'
import {mapRole} from './identity/contract.js'
import {readBackupStatus} from './backup-status.js'

// Independently shipped pilot modules. A missing module leaves its routes off.
const reviewModule=new URL('./reviews/index.js',import.meta.url)
const publicationModule=new URL('./reviews/publication.js',import.meta.url)
const reviewFactory=existsSync(reviewModule) && (await import(reviewModule)).reviewService
const publicationFactory=existsSync(publicationModule) && (await import(publicationModule)).publicationService

const read = path => readFileSync(new URL('../'+path, import.meta.url))
const hash = s => createHash('sha256').update(s).digest('hex')
const token = () => randomBytes(32).toString('hex')
const minute = 60000
// Per email, not per client. 100 is above a full burst of PIN tries (5 sends × 5
// tries); the 5 tries on the PIN remain the guessing cap. 1000/10min is a flood
// backstop for each route. maxEntries caps pin/verify keys; send cooldowns are separate.
export const signInRate = {pinPerEmail:100,verifyPerEmail:100,globalPerRoute:1000,window:10*minute,maxEntries:512}
const jsonLimit = 3*1024*1024
const types = {'.tgz':'application/gzip','.txt':'text/plain','.svg':'image/svg+xml','.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'}
const pages = ['/','/index.html','/plan','/scan.html','/review.html','/print.html']
const asset = /^\/(?:assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|jpg|svg|woff2)|[\w-]+\.css|(?:kitchen|kitchen-display|header-menu|ingredients|meal-choices|recipe-media|recipe-steps|recipe-sources|scanner|scan-progress|cookbook-art|fraction-review|printed-reader|review-home|review|print|family\/client|family\/login|family\/webmail)\.js)$/
function validPlan(data){
  const record=v=>v && typeof v==='object' && !Array.isArray(v)
  const week=w=>record(w)&&Array.isArray(w.plan)&&w.plan.every(p=>
    record(p)&&typeof p.id==='string'&&typeof p.day==='string'&&typeof p.meal==='string'&&
    Number.isFinite(p.batches)&&p.batches>0&&p.batches<=100
  )&&['stock','bought','ingredientChoices'].every(k=>w[k]===undefined||record(w[k]))
  return week(data)&&record(data.weeks)&&Object.entries(data.weeks).every(([key,w])=>
    /^\d{4}-\d{2}-\d{2}$/.test(key)&&week(w)
  )&&typeof data.pantry==='string'
}
const proxied = headers => Object.keys(headers).some(h=>h==='forwarded'||h.startsWith('x-forwarded-')||h.startsWith('tailscale-'))
const lines = str => (str||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
const compressTypes=/^(?:text\/(?:html|css|javascript|plain)|application\/(?:javascript|json)|image\/svg\+xml)\b/
function wantsGzip(header){
  if(!header)return false
  for(const part of String(header).split(',')){
    const [name,...params]=part.trim().split(';')
    if(name.trim().toLowerCase()!=='gzip')continue
    const q=params.map(item=>item.trim()).find(item=>item.startsWith('q='))
    return !(q && Number(q.slice(2))===0)
  }
  return false
}
function staticCache(pathname,searchParams){
  if(pathname.startsWith('/assets/'))return 'public, max-age=86400'
  if(/\.(?:js|css)$/.test(pathname))return searchParams.has('v')?'public, max-age=86400':'public, max-age=3600'
  return 'private, no-store'
}

export function kitchen({origin,users,groups=[],legacyContributor,database,send,now=Date.now,captureDirectory,workerToken,workerOrigin,pilot=false,persistSessions,build,onJobResult,suite,pinSms,sms,smsEnabled,smsAllowlist,smsCaps,cloudVisionEnabled,cloudVisionDailyCap,cloudVisionMonthlyCap,identity,backupStatusFile,backupStaleAfterMs,enableReviews=false,enablePublication=false}) {
  const suiteMode=resolveSuite(suite)
  const identityMode=resolveIdentity(identity)
  const secure = origin.startsWith('https://')
  if(new URL(origin).origin!==origin || (!secure && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))) throw Error('Use a dedicated HTTPS origin')
  // workerOrigin (desktop pilot only): the browser uses the HTTPS origin above through a
  // local TLS proxy, while the worker reaches the same process over loopback. Only the
  // token-authenticated /internal/jobs/ routes accept this Host, and never via a proxy.
  if(workerOrigin!==undefined && (!secure || !/^http:\/\/127\.0\.0\.1:\d+$/.test(workerOrigin))) throw Error('Worker origin must be loopback HTTP beside an HTTPS origin')
  if(backupStatusFile!==undefined && (typeof backupStatusFile!=='string' || !isAbsolute(backupStatusFile))) throw Error('backupStatusFile must be an absolute path')
  if(backupStaleAfterMs!==undefined && (!Number.isInteger(backupStaleAfterMs) || backupStaleAfterMs<1000)) throw Error('backupStaleAfterMs must be an integer of at least 1000')
  const byId = new Map(users.map(u=>[u.id,u]))
  const byMail = new Map(users.map(u=>[u.email.trim().toLowerCase(),u]))
  const households=new Map()
  for(const group of groups){
    if(!Array.isArray(group.members)||!group.members.length)throw Error('Empty household')
    for(const id of group.members){
      if(!byId.has(id)||households.has(id))throw Error('Invalid household membership')
      households.set(id,{id:'group-'+group.id,name:group.name})
    }
  }
  if(!users.length || households.size!==users.length || users.length!==byId.size || users.length!==byMail.size ||
     new Set(groups.map(g=>g.id)).size!==groups.length ||
     [...groups,...users].some(u=>!u.name||!/^[a-z0-9_-]+$/.test(u.id)) ||
     (legacyContributor && !byId.has(legacyContributor))) throw Error('Check family roster')
  const cookbook = JSON.parse(read('recipes-preview.json'))
  const review = JSON.parse(read('review-data.json'))
  const db = new DatabaseSync(database)
  db.exec('CREATE TABLE IF NOT EXISTS plans(space TEXT PRIMARY KEY, revision INTEGER, data TEXT); CREATE TABLE IF NOT EXISTS credits(recipe TEXT PRIMARY KEY, person TEXT); CREATE TABLE IF NOT EXISTS drafts(recipe TEXT PRIMARY KEY, author TEXT, data TEXT)')
  const themes=themeStore(db,now)
  const sql = q=>db.prepare(q)
  const pins=new Map(), sessions=new Map(), limits=new Map(), sendLimits=new Map(), intakeLimits=new Map()
  // Settings seed the initial roster. Membership changes live in SQLite.
  db.exec(`CREATE TABLE IF NOT EXISTS members(
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    home TEXT NOT NULL, label TEXT NOT NULL, owner INTEGER NOT NULL, active INTEGER DEFAULT 1)`)
  function addColumn(table,column,spec){
    if(!sql('PRAGMA table_info('+table+')').all().some(c=>c.name===column))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+spec)
  }
  addColumn('members','phone','TEXT')
  addColumn('members','pin_channel',"TEXT NOT NULL DEFAULT 'email'")
  sql("UPDATE members SET pin_channel='email' WHERE pin_channel IS NULL OR pin_channel='' OR pin_channel NOT IN ('email','sms','both')").run()
  const insert=sql('INSERT INTO members(id,email,name,home,label,owner,phone,pin_channel) VALUES(?,?,?,?,?,?,?,?)')
  if(!sql('SELECT 1 FROM members LIMIT 1').get()){
    db.exec('BEGIN')
    try{
      for(const group of groups)for(const id of group.members){
        const u=byId.get(id)
        insert.run(id,u.email.trim().toLowerCase(),u.name,'group-'+group.id,group.name,Number(id===group.members[0]),normalizePhone(u.phone),normalizePinChannel(u.pinChannel)||'email')
      }
      db.exec('COMMIT')
    }catch(err){db.exec('ROLLBACK');throw err}
  }else{
    const fill=sql('UPDATE members SET phone=? WHERE id=? AND (phone IS NULL OR phone=?)')
    for(const u of users){
      const phone=normalizePhone(u.phone)
      if(phone)fill.run(phone,u.id,'')
    }
  }
  const pinDeliveries=new Map()
  // Impersonation lives on the authenticated session record, never in a client header or query.
  db.exec(`CREATE TABLE IF NOT EXISTS sessions(
    key TEXT PRIMARY KEY, user_id TEXT NOT NULL, guard TEXT NOT NULL, until INTEGER NOT NULL,
    impersonating_user_id TEXT, impersonating_household_id TEXT)`)
  db.exec(`CREATE TABLE IF NOT EXISTS admin_audit_log(
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor_user_id TEXT NOT NULL, action TEXT NOT NULL,
    target_user_id TEXT, target_household_id TEXT, session_ref TEXT NOT NULL)`)
  function refresh(){
    byId.clear()
    byMail.clear()
    households.clear()
    for(const row of sql('SELECT * FROM members').all()){
      const admin=users.some(u=>u.admin&&u.id===row.id&&u.email.trim().toLowerCase()===row.email)
      const person={id:row.id,name:row.name,email:row.email,admin,owner:!!row.owner,phone:normalizePhone(row.phone),pinChannel:normalizePinChannel(row.pin_channel)||'email'}
      byId.set(row.id,person)
      if(row.active){
        byMail.set(row.email,person)
        households.set(row.id,{id:row.home,name:row.label})
      }
    }
  }
  refresh()
  function liveMember(id){
    const row=sql('SELECT * FROM members WHERE id=?').get(id)
    if(!row||!row.active)return null
    const admin=users.some(u=>u.admin&&u.id===row.id&&u.email.trim().toLowerCase()===row.email)
    return {id:row.id,name:row.name,email:row.email,admin,owner:!!row.owner,home:row.home,label:row.label,phone:normalizePhone(row.phone),pinChannel:normalizePinChannel(row.pin_channel)||'email'}
  }
  const sessionRef=key=>key.slice(0,16)
  function audit(action,actor,targetUser,targetHousehold,key){
    sql('INSERT INTO admin_audit_log(at,actor_user_id,action,target_user_id,target_household_id,session_ref) VALUES(?,?,?,?,?,?)')
      .run(now(),actor,action,targetUser||null,targetHousehold||null,sessionRef(key))
  }
  function blankSession(user,guard,until){
    return {user,guard,until,impersonatingUserId:null,impersonatingHouseholdId:null,verifiedAt:now(),identity:null}
  }
  function storeImpersonation(key,s){
    if(s.impersonatingUserId){
      sql(`INSERT OR REPLACE INTO sessions(key,user_id,guard,until,impersonating_user_id,impersonating_household_id)
        VALUES(?,?,?,?,?,?)`).run(key,s.user.id,s.guard,s.until,s.impersonatingUserId,s.impersonatingHouseholdId)
    }else if(sql('SELECT 1 FROM sessions WHERE key=?').get(key)){
      sql('DELETE FROM sessions WHERE key=?').run(key)
    }
  }
  function clearImpersonation(session,key){
    if(!session.impersonatingUserId)return false
    audit('impersonation.stop',session.user.id,session.impersonatingUserId,session.impersonatingHouseholdId,key)
    session.impersonatingUserId=null
    session.impersonatingHouseholdId=null
    storeImpersonation(key,session)
    saved(key,session)
    return true
  }
  // Desktop pilot only (persistSessions: a version number): keep sign-ins across restarts.
  // Rows hold the SHA-256 of the cookie, never the cookie or a PIN, and keep their original
  // 12-hour end. A different version, an expired row or an inactive member is dropped.
  const persist=Number.isSafeInteger(persistSessions)&&persistSessions>0
  if(persistSessions!==undefined&&!persist)throw Error('Session version must be a positive integer')
  if(persist&&!pilot)throw Error('Persisted sessions are for the desktop pilot only')
  if(persist){
    db.exec('CREATE TABLE IF NOT EXISTS pilot_sessions(key TEXT PRIMARY KEY, user TEXT NOT NULL, guard TEXT NOT NULL, until INTEGER NOT NULL, version INTEGER NOT NULL)')
    addColumn('pilot_sessions','impersonating_user_id','TEXT')
    addColumn('pilot_sessions','impersonating_household_id','TEXT')
    sql('DELETE FROM pilot_sessions WHERE version<>? OR until<=?').run(persistSessions,now())
    for(const row of sql('SELECT * FROM pilot_sessions').all()){
      const real=liveMember(row.user)
      if(real)sessions.set(row.key,{user:real,guard:row.guard,until:row.until,
        impersonatingUserId:row.impersonating_user_id||null,impersonatingHouseholdId:row.impersonating_household_id||null})
      else sql('DELETE FROM pilot_sessions WHERE key=?').run(row.key)
    }
    if(sql('SELECT 1 FROM sessions LIMIT 1').get())db.exec('DELETE FROM sessions')
    for(const [key,s] of sessions)if(s.impersonatingUserId)storeImpersonation(key,s)
  }else{
    // Production default: a restart still signs everyone out. Impersonation lives
    // on the in-memory session record, with matching columns on the sessions table.
    if(sql('SELECT 1 FROM sessions LIMIT 1').get())db.exec('DELETE FROM sessions')
  }
  const saved=(key,s)=>{
    if(s.impersonatingUserId)storeImpersonation(key,s)
    if(identityApi)identityApi.persistMeta(key,s)
    if(persist)sql(`INSERT OR REPLACE INTO pilot_sessions(key,user,guard,until,version,impersonating_user_id,impersonating_household_id)
      VALUES(?,?,?,?,?,?,?)`).run(key,s.user.id,s.guard,s.until,persistSessions,s.impersonatingUserId||null,s.impersonatingHouseholdId||null)
  }
  const dropped=key=>{
    if(sql('SELECT 1 FROM sessions WHERE key=?').get(key))sql('DELETE FROM sessions WHERE key=?').run(key)
    if(persist)sql('DELETE FROM pilot_sessions WHERE key=?').run(key)
    if(identityApi)identityApi.dropMeta(key)
  }
  function bindSession(session,key){
    const real=liveMember(session.user.id)
    if(!real){
      clearImpersonation(session,key)
      sessions.delete(key)
      dropped(key)
      return null
    }
    session.user=real
    if(identityApi){
      identityApi.loadMeta(key,session)
      const access=identityApi.currentAccess(session)
      if(!access.ok){
        clearImpersonation(session,key)
        sessions.delete(key)
        dropped(key)
        return null
      }
      if(session.identity)identityApi.persistMeta(key,session)
    }
    if(session.impersonatingUserId){
      const target=liveMember(session.impersonatingUserId)
      if(!real.admin || !target || target.home!==session.impersonatingHouseholdId)clearImpersonation(session,key)
    }
    const effective=session.impersonatingUserId?liveMember(session.impersonatingUserId):real
    if(!effective||!households.has(effective.id)){
      clearImpersonation(session,key)
      sessions.delete(key)
      dropped(key)
      return null
    }
    return {real,effective,space:households.get(effective.id)}
  }
  function impersonationMeta(session,real){
    if(!session.impersonatingUserId)return null
    const target=liveMember(session.impersonatingUserId)
    const home=target&&households.get(target.id)
    if(!target||!home)return null
    return {user:{id:target.id,name:target.name},household:{id:home.id,name:home.name},realAdmin:{id:real.id,name:real.name}}
  }
  function impersonatable(real){
    return sql('SELECT id,name,home,label FROM members WHERE active=1 ORDER BY label,name').all()
      .filter(row=>row.id!==real.id)
      .map(row=>({id:row.id,name:row.name,household:{id:row.home,name:row.label}}))
  }
  function whoami(session,bound){
    return {id:bound.effective.id,name:bound.effective.name,household:bound.space.name,space:bound.space.id,
      owner:!!bound.effective.owner,admin:!!bound.effective.admin,impersonating:impersonationMeta(session,bound.real),
      canImpersonate:!!bound.real.admin&&!session.impersonatingUserId,
      ...(identityApi?identityApi.boot(session,bound):{})}
  }
  // Build label for the pilot footer: short SHA plus PR number or branch. No paths or hosts.
  if(build!==undefined&&!(build&&/^[0-9a-f]{7,12}$/.test(build.sha)&&(build.pr===undefined||Number.isSafeInteger(build.pr)&&build.pr>0)&&
    (build.branch===undefined||typeof build.branch==='string'&&/^[\w./-]{1,100}$/.test(build.branch))&&(build.review===undefined||build.review===true)))throw Error('Check the build label')
  // Explicit smsEnabled:false wins over JSON sms.enabled so an env rollback can turn SMS off.
  const smsOn=smsEnabled===false?false:smsEnabled===true||sms?.enabled===true
  const allowlist=normalizeAllowlist(smsAllowlist??sms?.allowlist)
  const caps=normalizeSmsCaps(smsCaps??sms?.caps)
  if(smsOn&&((smsAllowlist??sms?.allowlist)!==undefined&&!allowlist||(smsCaps??sms?.caps)!==undefined&&!caps))throw Error('Check SMS settings')
  const delivery=createPinDelivery({emailSend:send,pinSms:pinSms||undefined,smsConfig:smsOn?sms||undefined:undefined,smsEnabled:smsOn,origin})
  const smsInFlight=new Set()
  const smsPhoneHour=new Map(),smsPhoneDay=new Map(),smsGlobalHour=new Map(),smsGlobalDay=new Map()
  const pinReadyLimits=new Map()
  let pinReadyCache={until:0,sms:false}
  function chargeSmsCap(map,key,max,duration){
    let entry=map.get(key)
    if(!entry||entry.until<=now()) map.set(key,entry={until:now()+duration,count:0})
    return ++entry.count>max?'over':'ok'
  }
  function sendWouldBlock(email){
    const minuteEntry=sendLimits.get('send:'+email)
    if(minuteEntry&&minuteEntry.until>now()&&minuteEntry.count>=1)return true
    const hourEntry=sendLimits.get('hour:'+email)
    if(hourEntry&&hourEntry.until>now()&&hourEntry.count>=5)return true
    return false
  }
  function chargePinReady(ip){
    let entry=pinReadyLimits.get(ip)
    if(!entry||entry.until<=now()){
      if(!entry&&pinReadyLimits.size>=pinReadyRate.maxEntries){
        const oldest=pinReadyLimits.keys().next().value
        if(oldest!==undefined)pinReadyLimits.delete(oldest)
      }
      pinReadyLimits.set(ip,entry={until:now()+pinReadyRate.window,count:0})
    }
    return ++entry.count>pinReadyRate.perIp?'over':'ok'
  }
  function pruneSmsState(){
    prunePinDeliveries(pinDeliveries,now(),pinDeliveryTtl,pinDeliveryMax)
    for(const [ip,entry] of pinReadyLimits)if(entry.until<=now())pinReadyLimits.delete(ip)
  }
  function smsAllowed(phone){
    if(!smsOn||!delivery.sms||!phone)return false
    if(allowlist&&!allowlist.includes(phone))return false
    return true
  }
  function memberSmsReady(person){
    return !!(person&&smsOptIn(person.pinChannel)&&normalizePhone(person.phone)&&smsAllowed(person.phone))
  }
  function accountView(person){
    const phone=normalizePhone(person?.phone)
    return {phone:phone||'',pinChannel:normalizePinChannel(person?.pinChannel)||'email',sms:smsOptIn(person?.pinChannel)&&!!phone}
  }
  function phoneTaken(phone,exceptId){
    if(!phone)return false
    return !!sql('SELECT 1 FROM members WHERE active=1 AND phone=? AND id<>?').get(phone,exceptId)
  }
  const cloudOn=cloudVisionEnabled===true
  const captures=captureDirectory && captureStore(db,captureDirectory,now,onJobResult,{
    cloudVisionEnabled:cloudOn,
    cloudVisionDailyCap:Number.isSafeInteger(cloudVisionDailyCap)?cloudVisionDailyCap:undefined,
    cloudVisionMonthlyCap:Number.isSafeInteger(cloudVisionMonthlyCap)?cloudVisionMonthlyCap:undefined
  })
  const recognition=!!captures && typeof workerToken==='string' && workerToken.length>=32
  const reviews=captures && enableReviews===true && reviewFactory && reviewFactory(db,now)
  const publications=reviews && enablePublication===true && publicationFactory && publicationFactory(db,now,reviews,{member:liveMember})
  const identityApi=identityService(db,now,identityMode,{
    liveMember,refresh,audit,
    dropMatchingSessions(match){
      for(const [key,session] of sessions){
        identityApi.loadMeta(key,session)
        if(session.identity&&match(session.identity)){
          clearImpersonation(session,key)
          sessions.delete(key)
          dropped(key)
        }
      }
    }
  })
  function manage(path,user,space,b,reply){
    const create=path==='/households'
    if(create?!user.admin:!user.owner)return reply(403)
    const list=()=>sql('SELECT id,name,email,owner,phone,pin_channel FROM members WHERE home=? AND active=1 ORDER BY owner DESC,name').all(space.id)
      .map(row=>({id:row.id,name:row.name,email:row.email,owner:row.owner,sms:smsOptIn(row.pin_channel)&&!!normalizePhone(row.phone)}))
    if(path==='/members/remove'){
      const target=list().find(m=>m.id===b.id)
      if(!target||target.owner||byId.get(target.id).admin)return reply(403)
      sql('UPDATE members SET active=0 WHERE id=?').run(target.id)
      pins.delete(target.email)
      for(const [id,row] of pinDeliveries)if(row.userId===target.id)pinDeliveries.delete(id)
      for(const [key,s] of sessions)if(s.user.id===target.id){sessions.delete(key);dropped(key)}
      refresh()
    }else if(create||path==='/members/add'){
      const clean=x=>typeof x==='string'&&x.length<=80?x.trim():''
      const name=clean(b.name),label=create?clean(b.household):space.name
      const email=typeof b.email==='string'?b.email.trim().toLowerCase():''
      const phone=b.phone===undefined||b.phone===''?null:parsePhoneInput(b.phone)
      if(!name||!label||email.length>254||!/^[a-z0-9_+.'-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))return reply(400)
      if(b.phone!==undefined&&b.phone!==''&&!phone)return reply(400,{error:'Enter a valid phone number.'})
      const existing=sql('SELECT * FROM members WHERE email=?').get(email)
      if(phone&&phoneTaken(phone,existing?existing.id:''))return reply(400,{error:'Check the phone number and try again.'})
      if(existing){
        if(existing.active||byId.get(existing.id).admin)return reply(409)
        sql('UPDATE members SET home=?,label=?,owner=?,active=1,phone=COALESCE(?,phone) WHERE id=?').run(create?'group-'+token():space.id,label,Number(create),phone,existing.id)
      }else insert.run(token(),email,name,create?'group-'+token():space.id,label,Number(create),phone,'email')
      refresh()
      if(create)return reply(201)
    }
    return reply(200,{members:list()})
  }
  const cookie=secure?'__Host-kitchen':'kitchen'
  // Buckets are the normalized email, never the client address or a forwarded header.
  // pin: and verify: share `limits` with the two route keys. At the cap the oldest
  // pin: or verify: key is dropped, member or not, so a full map cannot show who is
  // on the roster. Route keys are never dropped. send: and hour: live in sendLimits,
  // one pair per member who asks for a PIN, and a flood cannot clear them. A
  // per-email rejection does not add to the route count.
  function evictAttempt(){
    for(const key of limits.keys()) if(key.startsWith('pin:')||key.startsWith('verify:')){limits.delete(key);return true}
    return false
  }
  function charge(key,max,duration){
    let entry=limits.get(key)
    if(!entry){
      if(limits.size>=signInRate.maxEntries&&!evictAttempt())return 'full'
      limits.set(key,entry={until:now()+duration,count:0})
    }
    return ++entry.count>max?'over':'ok'
  }
  function chargeSend(key,max,duration){
    let entry=sendLimits.get(key)
    if(!entry) sendLimits.set(key,entry={until:now()+duration,count:0})
    return ++entry.count>max?'over':'ok'
  }
  const inflight=new Map()
  function admit(bucket,res,method){
    const count=inflight.get(bucket)||0
    // Status polling is cheaper than writes. Keep a higher GET cap so the desktop
    // auto-reader can wait on several scans without tripping 429.
    const write=method!=='GET' && method!=='HEAD'
    if(count>=4 || limitIntake((write?'intake-write:':'intake:')+bucket,write?120:6000,minute))return false
    inflight.set(bucket,count+1)
    let released=false
    const release=()=>{
      if(released)return
      released=true
      const left=(inflight.get(bucket)||1)-1
      if(left>0)inflight.set(bucket,left)
      else inflight.delete(bucket)
    }
    // Release on finish as well as close: a sequential client can start the next
    // request before the previous response's close event is processed.
    res.once('finish',release)
    res.once('close',release)
    return true
  }
  function limitIntake(key,max,duration){
    let entry=intakeLimits.get(key)
    if(!entry) intakeLimits.set(key,entry={until:now()+duration,count:0})
    return ++entry.count>max
  }
  function drafts(){
    return sql('SELECT * FROM drafts').all().map(row=>{
      const a=JSON.parse(row.data)
      return {id:row.recipe,author:row.author,title:a.title,category:'Family recipe',status:'draft',
        yield:a.yield,attribution:a.attribution,family_source:a.family,family_story:a.story,
        ingredients:lines(a.ingredients).map(text=>({text})),instructions:lines(a.directions),notes:lines(a.notes)}
    })
  }
  async function handle(req,res){
    const url=new URL(req.url,origin)
    const path=suiteMode?stripBasePath(url.pathname,suiteMode.basePath):url.pathname
    const reply=(code,value={},type='application/json')=>{
      if(code===200)res.setHeader('Cache-Control',staticCache(path,url.searchParams))
      const payload=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value))
      const headers={'Content-Type':type+(Buffer.isBuffer(value)&&type!=='text/html'?'':'; charset=utf-8')}
      let body=payload
      if(req.method!=='HEAD' && code!==204 && code!==304 && payload.length>=1024 && compressTypes.test(type) && wantsGzip(req.headers['accept-encoding'])){
        body=gzipSync(payload)
        headers['Content-Encoding']='gzip'
        headers['Vary']='Accept-Encoding'
      }
      headers['Content-Length']=body.length
      res.writeHead(code,headers)
      res.end(body)
    }
    const post=req.method==='POST'
    const worker=recognition && path.startsWith('/internal/jobs/')
    // An early response can reset a Windows client still sending its POST (#54).
    // Discard rejected worker bodies without buffering or parsing unauthenticated JSON.
    async function discardAndReply(status){
      if(req.method!=='GET' && req.method!=='HEAD'){
        let size=0
        for await(const part of req.iterator({destroyOnReturn:false})){
          size+=part.length
          if(size>(req.method==='PUT'?12*1024*1024:jsonLimit)){res.shouldKeepAlive=false;break}
        }
      }
      return reply(status)
    }
    if(req.headers.host!==new URL(worker && workerOrigin || origin).host)return worker?discardAndReply(403):reply(403)
    // Tailscale Serve always sets X-Forwarded-Host, and Tailscale-Funnel-Request on a public
    // Funnel request. These headers are only ever reasons to refuse, never trusted as identity.
    // Desktop pilot (pilot:true, both modes): never serve Funnel. Without a phone origin no proxy
    // is expected at all, so any forwarded request is refused on every route: a proxied request
    // with an empty Host arrives as Host 127.0.0.1:43810 (#86 review). With a phone origin only
    // the worker routes refuse them. Production start.js sets neither option.
    if((workerOrigin || pilot) && ('tailscale-funnel-request' in req.headers || ((worker || !workerOrigin) && proxied(req.headers))))return worker?discardAndReply(403):reply(403)
    const jsonType=typeof req.headers['content-type']==='string' && /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'])
    const identityServer=identityApi && (path==='/api/identity/directory'||path==='/api/identity/revoke')
    if(post && !worker && !identityServer && (req.headers.origin!==origin || !jsonType))return reply(403)
    if(post && identityServer && !jsonType)return reply(403)
    const capture=captures && /^\/api\/captures(?:\/|$)/.test(path)
    const revision=reviews && /^\/api\/revisions(?:\/|$)/.test(path)
    if(!post && req.method!=='GET' && !(capture && ['PUT','PATCH','DELETE'].includes(req.method))) return reply(405)
    for(const map of [limits,sendLimits,intakeLimits,pins,sessions]) for(const [k,v] of map) if(v.until<=now()){
      if(map===sessions)clearImpersonation(v,k)
      map.delete(k)
      if(map===sessions)dropped(k)
    }
    pruneSmsState()
    let b={}
    if(capture || worker || revision){
      const key=hash(req.headers.cookie?.split(/;\s*/).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)||'')
      const session=sessions.get(key)
      if(worker){
        if(!timingSafeEqual(Buffer.from(hash(req.headers.authorization||'')),Buffer.from(hash('Bearer '+workerToken))))return discardAndReply(401)
      }else if(!session)return reply(401)
      if(!admit(worker?'reader':key,res,req.method))return discardAndReply(429)
      if(req.method!=='GET'){
        if(!worker && (req.headers.origin!==origin || req.headers['x-kitchen-guard']!==session.guard))return reply(403)
        if(req.method==='DELETE'){
          const parts=[]
          let size=0
          for await(const part of req){
            size+=part.length
            if(size>jsonLimit)return reply(413)
            parts.push(part)
          }
          if(size){
            if(req.headers['content-type']!=='application/json')return reply(415)
            try{b=JSON.parse(Buffer.concat(parts))}catch{return reply(400)}
            if(!b || typeof b!=='object' || Array.isArray(b))return reply(400)
          }
        }else{
          const raw=req.method==='PUT'
          if(!raw && req.headers['content-type']!=='application/json')return reply(415)
          const parts=[]
          let size=0
          for await(const part of req){
            size+=part.length
            if(size>(raw?12*1024*1024:jsonLimit))return reply(413)
            parts.push(part)
          }
          b=Buffer.concat(parts)
          if(!raw){
            try{b=JSON.parse(b)}catch{return reply(400)}
            if(!b || typeof b!=='object' || Array.isArray(b))return reply(400)
          }
        }
      }
      if(worker){
        try{return captures.worker(req.method,path,b,req.headers,reply)}
        catch(err){if(err.status)return reply(err.status);throw err}
      }
      if(sessions.get(key)!==session || session.until<=now())return reply(401)
      const bound=bindSession(session,key)
      if(!bound)return reply(401)
      if(identityApi){
        const denied=identityApi.authorize(session,path,req.method)
        if(denied)return reply(denied.status,denied.body)
      }
      const id=bound.effective.id
      try{
        const service=revision ? (publications && /\/(publish|unpublish|delete)$/.test(path) ? publications : reviews) : captures
        const role=session.identity?.role
        const mapped=role?mapRole(role):null
        return service.request(id,households.get(id).id,req.method,path,b,req.headers,reply,{
          admin:!!bound.effective.admin,
          write:mapped?mapped.write:true,
          restricted:!!mapped&&!mapped.write,
          display:!!mapped?.display
        })
      }
      catch(err){if(err.status)return reply(err.status);throw err}
    }
    if(post){
      let data=''
      req.setEncoding('utf8')
      for await(const part of req){data+=part;if(data.length>2000000)return reply(413)}
      try{b=JSON.parse(data)}catch{return reply(400)}
      if(!b || typeof b!=='object')return reply(400)
    }
    if(identityApi && identityApi.publicPath(path)){
      if(url.searchParams.has('grant')||url.searchParams.has('token')||url.searchParams.has('redirect'))return reply(400,{error:'redirect-rejected'})
      if(path!=='/api/identity/contract' && !post)return reply(405)
      if(path==='/api/identity/contract')return identityApi.handlePublic(path,{},url,reply)
      return identityApi.handlePublic(path,b,url,reply,(person,meta,next,effective)=>{
        const raw=token()
        const fresh=blankSession(person,token(),now()+12*60*minute)
        fresh.identity=meta
        fresh.verifiedAt=meta.verifiedAt||now()
        if(effective&&effective.id!==person.id){
          fresh.impersonatingUserId=effective.id
          fresh.impersonatingHouseholdId=effective.home
        }
        const key=hash(raw)
        sessions.set(key,fresh)
        saved(key,fresh)
        if(fresh.impersonatingUserId)audit('impersonation.start',person.id,effective.id,effective.home,key)
        res.setHeader('Set-Cookie',cookie+'='+raw+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200'+(secure?'; Secure':''))
        return reply(200,{ok:true,next,mode:meta.mode,role:meta.role})
      })
    }
    if(post && ['/pin','/verify'].includes(path)){
      const email=typeof b.email==='string'?b.email.trim().toLowerCase().slice(0,256):''
      const person=byMail.get(email)
      const known=!!person
      if(path==='/pin'){
        const pinLimit=charge('pin:'+email,signInRate.pinPerEmail,signInRate.window)
        if(pinLimit==='over')return reply(429)
        if(charge('route:/pin',signInRate.globalPerRoute,signInRate.window)==='over')return reply(429)
        if(pinLimit==='full')return reply(202)
        // Channel is email unless the caller asks for SMS. Caller-supplied phone numbers are ignored.
        // SMS is sent only when this member opted in and has a valid stored number.
        const requested=b.channel==='sms'?'sms':'email'
        let smsReady=false
        if(requested==='sms'&&smsOn){
          try{smsReady=await delivery.smsReady()}catch{smsReady=false}
        }
        const phone=person?.phone||null
        const phoneKey=phone?hash(phone):''
        const smsCandidate=requested==='sms'&&known&&smsReady&&memberSmsReady(person)&&!smsInFlight.has(email)
        let channel='email'
        let allowed=false
        if(smsCandidate){
          // Check the per-email cooldown before charging SMS caps so a dropped
          // duplicate cannot exhaust the global SMS budget for other members.
          if(!sendWouldBlock(email)){
            const capsOk=chargeSmsCap(smsPhoneHour,phoneKey,caps.phoneHour,60*minute)==='ok'
              &&chargeSmsCap(smsPhoneDay,phoneKey,caps.phoneDay,24*60*minute)==='ok'
              &&chargeSmsCap(smsGlobalHour,'sms',caps.globalHour,60*minute)==='ok'
              &&chargeSmsCap(smsGlobalDay,'sms',caps.globalDay,24*60*minute)==='ok'
            if(capsOk&&chargeSend('send:'+email,1,minute)==='ok'&&chargeSend('hour:'+email,5,60*minute)==='ok'){
              allowed=true
              channel='sms'
              smsInFlight.add(email)
            }
          }
        }
        if(!allowed&&known&&typeof send==='function'&&chargeSend('send:'+email,1,minute)==='ok'&&chargeSend('hour:'+email,5,60*minute)==='ok'){
          // Email stays available when SMS was not requested, the member has not opted in,
          // or SMS transport is unconfigured, unavailable, or over cap.
          allowed=true
          channel='email'
        }
        reply(202)
        if(allowed && person){
          const code=String(randomInt(1000000)).padStart(6,'0')
          const challenge={code:hash(code),until:now()+10*minute,tries:0}
          pins.set(email,challenge)
          const deliveryId=token()
          const stamp=now()
          try{
            let result
            if(channel==='sms'){
              result=await delivery.sms.send({phone:person.phone,code,host:smsHost(origin)})
            }else{
              result=await delivery.email.send({email:person.email,code})
            }
            pinDeliveries.set(deliveryId,{userId:person.id,channel,providerId:result.id||null,state:result.state||'sent',created:stamp,updated:now()})
            pruneSmsState()
            if(channel==='sms'&&result.id&&delivery.sms.status){
              try{
                const latest=await delivery.sms.status(result.id)
                const row=pinDeliveries.get(deliveryId)
                if(row&&latest&&latest.state){row.state=latest.state;row.updated=now()}
              }catch{}
            }
          }catch(err){
            if(err&&err.ambiguous){
              pinDeliveries.set(deliveryId,{userId:person.id,channel,providerId:null,state:'queued',created:stamp,updated:now()})
              pruneSmsState()
              console.error('Kitchen PIN delivery failed')
              return
            }
            if(pins.get(email)===challenge)pins.delete(email)
            const minuteLimit=sendLimits.get('send:'+email)
            if(minuteLimit&&minuteLimit.count>0)minuteLimit.count--
            pinDeliveries.set(deliveryId,{userId:person.id,channel,providerId:null,state:'failed',created:stamp,updated:now()})
            pruneSmsState()
            console.error('Kitchen PIN delivery failed')
          }finally{
            if(channel==='sms')smsInFlight.delete(email)
          }
        }
        return
      }
      const verifyLimit=charge('verify:'+email,signInRate.verifyPerEmail,signInRate.window)
      if(verifyLimit==='over')return reply(429)
      if(charge('route:/verify',signInRate.globalPerRoute,signInRate.window)==='over')return reply(429)
      const pin=pins.get(email)
      if(!person || !pin || pin.until<=now())return reply(401)
      if(++pin.tries>=5)pins.delete(email)
      if(typeof b.code!=='string'||!/^\d{6}$/.test(b.code)||!timingSafeEqual(Buffer.from(pin.code),Buffer.from(hash(b.code))))return reply(401)
      pins.delete(email)
      const raw=token()
      const fresh=blankSession(person,token(),now()+12*60*minute)
      if(identityApi)identityApi.markStandalone(fresh)
      sessions.set(hash(raw),fresh)
      saved(hash(raw),fresh)
      res.setHeader('Set-Cookie',cookie+'='+raw+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200'+(secure?'; Secure':''))
      return reply(200)
    }
    if(!post && path==='/health')return reply(200,{ok:true})
    if(!post && path==='/pin/ready'){
      const ip=req.socket.remoteAddress||'unknown'
      if(chargePinReady(ip)==='over')return reply(429)
      const stamp=now()
      if(pinReadyCache.until>stamp)return reply(200,{sms:pinReadyCache.sms})
      let smsReady=false
      if(smsOn){
        try{smsReady=await delivery.smsReady()}catch{smsReady=false}
      }
      pinReadyCache={until:stamp+pinReadyCacheMs,sms:smsReady}
      return reply(200,{sms:smsReady})
    }
    if(!post && (path==='/family/login.js'||path==='/family/webmail.js'||path==='/family/identity/client.js'||path==='/assets/haven-creek-logo.png'))return reply(200,read(path.slice(1)),types[extname(path)])
    const key=hash(req.headers.cookie?.split(/;\s*/).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)||'')
    const session=sessions.get(key)
    if(!session){
      if(!post && pages.includes(path))return reply(200,read('family/login.html'),types['.html'])
      return reply(401)
    }
    const bound=bindSession(session,key)
    if(!bound)return reply(401)
    if(identityApi){
      const denied=identityApi.authorize(session,path,req.method)
      if(denied)return reply(denied.status,denied.body)
    }
    const {real,effective:user,space}=bound
    const {guard}=session
    if(path==='/api/suite/status' && req.method!=='GET')return reply(405)
    if(post){
      if(path!=='/logout' && b.guard!==guard)return reply(401)
      if(path==='/logout' && b.guard!==guard && req.headers['x-kitchen-guard']!==guard)return reply(401)
      if(identityApi){
        const stale=identityApi.requireFresh(session,path)
        if(stale)return reply(stale.status,stale.body)
      }
      if(path.startsWith('/api/identity/')){
        const handled=identityApi.handleAuthed(path,b,session,bound,reply,key)
        if(handled!==undefined){
          saved(key,session)
          return handled
        }
      }
      if(['/members','/members/add','/members/remove'].includes(path))return manage(path,user,space,b,reply)
      if(path==='/account'){
        if(charge('account:'+real.id,30,10*minute)==='over')return reply(429)
        const current=liveMember(real.id)
        if(!current)return reply(401)
        const nextChannel=b.pinChannel===undefined?current.pinChannel:normalizePinChannel(b.pinChannel)
        if(!nextChannel)return reply(400,{error:'Choose Email, Text (SMS), or Both.'})
        let nextPhone=current.phone
        if(b.phone!==undefined){
          if(b.phone===null||b.phone==='')nextPhone=null
          else{
            nextPhone=parsePhoneInput(b.phone)
            if(!nextPhone)return reply(400,{error:'Enter a valid phone number, including the country code if it is outside the US.'})
          }
        }
        if(smsOptIn(nextChannel)&&!nextPhone)return reply(400,{error:'Add a valid phone number before choosing Text (SMS) or Both.'})
        if(nextPhone&&phoneTaken(nextPhone,real.id))return reply(400,{error:'Check the phone number and try again.'})
        sql('UPDATE members SET phone=?,pin_channel=? WHERE id=?').run(nextPhone,nextChannel,real.id)
        refresh()
        return reply(200,accountView(liveMember(real.id)))
      }
      if(path==='/households'){
        if(!real.admin)return reply(403)
        return manage(path,real,households.get(real.id),b,reply)
      }
      if(path==='/admin/impersonate'){
        if(!real.admin)return reply(403)
        if(session.impersonatingUserId)return reply(409)
        const targetId=typeof b.user==='string'?b.user:typeof b.userId==='string'?b.userId:''
        const household=typeof b.household==='string'?b.household:typeof b.householdId==='string'?b.householdId:''
        if(!targetId)return reply(400)
        const target=liveMember(targetId)
        if(!target)return reply(404)
        if(target.id===real.id)return reply(400)
        if(household && household!==target.home)return reply(400)
        session.impersonatingUserId=target.id
        session.impersonatingHouseholdId=target.home
        saved(key,session)
        audit('impersonation.start',real.id,target.id,target.home,key)
        return reply(200,{impersonating:impersonationMeta(session,real)})
      }
      if(path==='/admin/impersonate/stop'){
        if(!real.admin)return reply(403)
        if(!session.impersonatingUserId)return reply(400)
        clearImpersonation(session,key)
        return reply(200,{impersonating:null})
      }
      if(path==='/logout'){
        clearImpersonation(session,key)
        sessions.delete(key)
        dropped(key)
        res.setHeader('Set-Cookie',cookie+'=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict'+(secure?'; Secure':''))
        return reply(200)
      }
      if(path==='/api/suite/theme'){
        if(!suiteMode)return reply(404)
        if(!canManage(user,session.identity))return reply(403)
        const result=themes.write(space.id,b.expectedRevision,b.tokens)
        return reply(result.status,result.body)
      }
      if(path==='/api/suite/theme/rollback'){
        if(!suiteMode)return reply(404)
        if(!canManage(user,session.identity))return reply(403)
        const result=themes.rollback(space.id,b.expectedRevision,b.toRevision)
        return reply(result.status,result.body)
      }
      if(path==='/check')return reply(200)
      if(path==='/plan'){
        if(space.id!==b.space)return reply(403)
        if(!Number.isSafeInteger(b.rev)||b.rev<0||!validPlan(b.data))return reply(400)
        if(publications && !publications.validPlan(b.data))return reply(409)
        const data=JSON.stringify(b.data)
        const result=b.rev===0?
          sql('INSERT OR IGNORE INTO plans VALUES (?,1,?)').run(b.space,data):
          sql('UPDATE plans SET revision=revision+1,data=? WHERE space=? AND revision=?').run(data,b.space,b.rev)
        return result.changes?reply(200,{rev:b.rev+1}):reply(409)
      }
      if(path==='/credit'){
        if(!real.admin)return reply(403)
        if(!byId.has(b.person)||(!cookbook.some(r=>r.id===b.recipe)&&!drafts().some(r=>r.id===b.recipe)))return reply(400)
        sql('INSERT OR REPLACE INTO credits VALUES (?,?)').run(b.recipe,b.person)
        return reply(200)
      }
      if(path==='/draft'){
        const a=b.after
        if(typeof b.recipe!=='string'||!/^local-[a-f0-9-]{36}$/.test(b.recipe)||!a||typeof a.title!=='string'||!a.title.trim()||
           Object.values(a).some(v=>typeof v!=='string')||JSON.stringify(a).length>100000)return reply(400)
        const result=sql('INSERT OR IGNORE INTO drafts VALUES (?,?,?)').run(b.recipe,user.id,JSON.stringify(a))
        return reply(result.changes?201:409)
      }
      return reply(404)
    }
    if(path==='/me')return reply(200,whoami(session,bound))
    if(path==='/account'){
      const current=liveMember(real.id)
      if(!current)return reply(401)
      return reply(200,accountView(current))
    }
    if(path==='/api/identity/session')return identityApi?identityApi.handleAuthed(path,{},session,bound,reply,key):reply(404)
    if(path==='/admin/users'){
      if(!real.admin)return reply(403)
      return reply(200,{users:impersonatable(real)})
    }
    if(path==='/admin/backup-status'){
      if(!real.admin)return reply(403)
      const configured=typeof backupStatusFile==='string' && backupStatusFile.length>0
      return reply(200,readBackupStatus(configured?backupStatusFile:null,{now:Date.now(),configured,staleAfterMs:backupStaleAfterMs}))
    }
    if(path==='/recipes-preview.json'){
      const credits=new Map(sql('SELECT * FROM credits').all().map(c=>[c.recipe,c.person]))
      return reply(200,[...cookbook,...drafts(),...(publications ? publications.list() : [])].map(r=>{
        if(r.familyRevision)return r
        const contributorId=credits.get(r.id)||r.author||legacyContributor
        return {...r,contributorId,contributor:byId.get(contributorId)?.name}
      }))
    }
    if(path==='/review-data.json')return reply(200,{...review,records:[...review.records,...drafts().map(r=>({id:r.id,recent:true,questions:[],directions:r.instructions}))]})
    if(captures && path==='/family/captures/client.js')return reply(200,read('family/captures/client.js'),types['.js'])
    if(path==='/api/suite/status'){
      if(req.method!=='GET')return reply(405)
      const view=parseView(url)
      if(!view)return reply(400)
      const day=parseDay(url,now)
      if(!day)return reply(400)
      if(['return','returnTo','redirect','next','url'].some(key=>url.searchParams.has(key)))return reply(400,{error:'redirect-rejected'})
      if(session.identity?.mode==='display'&&view!=='shared')return reply(403)
      if(view==='management'&&!canManage(user,session.identity))return reply(403)
      try{
        const row=sql('SELECT * FROM plans WHERE space=?').get(space.id)
        const backup=typeof backupStatusFile==='string'&&backupStatusFile
          ?readBackupStatus(backupStatusFile,{now:Date.now(),configured:true,staleAfterMs:backupStaleAfterMs})
          :{configured:false,lastStatus:'unconfigured',stale:false}
        return reply(200,suiteStatus({view,space,user,planRow:row,suite:suiteMode,now,version:process.env.KITCHEN_IMAGE_REV||'1',captures,publications,day,backup}))
      }catch{
        return reply(503,unavailableBody)
      }
    }
    if(path==='/api/suite/theme'){
      if(!suiteMode)return reply(404)
      return reply(200,themes.read(space.id))
    }
    if(path==='/api/suite/recipe'){
      if(['return','returnTo','redirect','next','url'].some(key=>url.searchParams.has(key)))return reply(400,{error:'redirect-rejected'})
      const id=safeRecipeId(url.searchParams.get('id'))
      if(!id)return reply(400,{error:'invalid-recipe'})
      const result=approvedRecipe({id,publications})
      if(result.error==='draft-denied')return reply(403,{error:'draft-denied'})
      if(result.error==='removed')return reply(404,{error:'removed'})
      if(result.error)return reply(404,{error:result.error})
      return reply(200,result.recipe)
    }
    if(path==='/display.html'){
      if(!suiteMode)return reply(404)
      const hint=hintFromSearch(url.searchParams)
      if(hint.error)return reply(400,{error:hint.error})
      const html=readFileSync(new URL('./suite/display.html',import.meta.url),'utf8')
      return reply(200,Buffer.from(applySuiteShell(html,'/display.html',suiteMode)),types['.html'])
    }
    if(['/family/suite/suite-rail.css','/family/suite/suite-rail.js','/family/suite/suite-card.css','/family/suite/suite-card.js','/family/suite/theme.css','/family/suite/theme-client.js','/family/suite/display.css','/family/suite/display.js'].includes(path))
      return reply(200,readFileSync(new URL('.'+path.slice('/family'.length),import.meta.url)),types[extname(path)])
    if(pages.includes(path)){
      const row=sql('SELECT * FROM plans WHERE space=?').get(space.id)
      const boot={guard,reviews:!!reviews,publications:!!publications,captures:!!captures,recognition,cloudVision:cloudOn,owner:user.owner,household:space.name,space:space.id,rev:row?.revision||0,initial:row?JSON.parse(row.data):{},id:user.id,name:user.name,admin:!!user.admin,people:[...byId.values()].map(({id,name})=>({id,name})),impersonating:impersonationMeta(session,real),canImpersonate:!!real.admin&&!session.impersonatingUserId,...(identityApi?identityApi.boot(session,bound):{}),...(build?{build:{sha:build.sha,pr:build.pr,branch:build.branch,review:build.review}}:{})}
      const html=read(path==='/'||path==='/plan'?'index.html':path.slice(1)).toString().replace("Weekly plans are saved on this browser only; not synchronized across phones.","Plans and shopping lists are saved together. Reload to see changes from another device.")
      const prefix=suiteMode&&suiteMode.basePath!=='/'?suiteMode.basePath.replace(/\/$/,''):''
      const script='<script id="family-data" type="application/json">'+JSON.stringify(boot).replaceAll('<','\\u003c')+'</script><script src="'+prefix+'/family/identity/client.js"></script><script src="'+prefix+'/family/client.js"></script>'
      const captureScript=captures && ['/scan.html','/','/index.html','/plan','/review.html'].includes(path)?'<script src="'+prefix+'/family/captures/client.js"></script>':''
      const page=html.replace('<head>',()=>'<head>'+script+captureScript)
      return reply(200,Buffer.from(applySuiteShell(page,path,suiteMode)),types['.html'])
    }
    if(asset.test(path)||['/assets/ocrad.js','/assets/ocrad-source.tgz','/assets/ocrad-license.txt'].includes(path))return reply(200,read(path.slice(1)),types[extname(path)])
    reply(404)
  }
  const server=createServer((req,res)=>{
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    // Only the isolated OCR worker needs the legacy runtime.
    if(req.url.split('?')[0]==='/printed-reader.js')res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-eval'")
    handle(req,res).catch(err=>{if(!res.headersSent)res.writeHead(err.code==='ENOENT'?404:500);res.end()})
  })
  server.on('close',()=>db.close())
  Object.defineProperty(server,'signInLimits',{value:limits})
  Object.defineProperty(server,'pinDeliveryCount',{get:()=>pinDeliveries.size})
  return server
}
