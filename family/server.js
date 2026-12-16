import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes, randomInt, createHash, timingSafeEqual} from 'node:crypto'
import {existsSync, readFileSync} from 'node:fs'
import {extname} from 'node:path'
import {captureStore} from './captures/store.js'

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
// backstop for each route. maxEntries bounds unknown-address keys; see charge().
export const signInRate = {pinPerEmail:100,verifyPerEmail:100,globalPerRoute:1000,window:10*minute,maxEntries:512}
const jsonLimit = 3*1024*1024
const types = {'.tgz':'application/gzip','.txt':'text/plain','.svg':'image/svg+xml','.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'}
const pages = ['/','/index.html','/scan.html','/review.html','/print.html']
const asset = /^\/(?:assets\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|jpg|svg|woff2)|[\w-]+\.css|(?:kitchen|header-menu|ingredients|meal-choices|recipe-media|recipe-steps|recipe-sources|scanner|printed-reader|review-home|review|print|family\/client|family\/login)\.js)$/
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

export function kitchen({origin,users,groups=[],legacyContributor,database,send,now=Date.now,captureDirectory,workerToken,workerOrigin,pilot=false,persistSessions,build,onJobResult}) {
  const secure = origin.startsWith('https://')
  if(new URL(origin).origin!==origin || (!secure && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))) throw Error('Use a dedicated HTTPS origin')
  // workerOrigin (desktop pilot only): the browser uses the HTTPS origin above through a
  // local TLS proxy, while the worker reaches the same process over loopback. Only the
  // token-authenticated /internal/jobs/ routes accept this Host, and never via a proxy.
  if(workerOrigin!==undefined && (!secure || !/^http:\/\/127\.0\.0\.1:\d+$/.test(workerOrigin))) throw Error('Worker origin must be loopback HTTP beside an HTTPS origin')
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
  const sql = q=>db.prepare(q)
  const pins=new Map(), sessions=new Map(), limits=new Map()
  // Settings seed the initial roster. Membership changes live in SQLite.
  db.exec(`CREATE TABLE IF NOT EXISTS members(
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    home TEXT NOT NULL, label TEXT NOT NULL, owner INTEGER NOT NULL, active INTEGER DEFAULT 1)`)
  const insert=sql('INSERT INTO members(id,email,name,home,label,owner) VALUES(?,?,?,?,?,?)')
  if(!sql('SELECT 1 FROM members LIMIT 1').get()){
    db.exec('BEGIN')
    try{
      for(const group of groups)for(const id of group.members){
        const u=byId.get(id)
        insert.run(id,u.email.trim().toLowerCase(),u.name,'group-'+group.id,group.name,Number(id===group.members[0]))
      }
      db.exec('COMMIT')
    }catch(err){db.exec('ROLLBACK');throw err}
  }
  function refresh(){
    byId.clear()
    byMail.clear()
    households.clear()
    for(const row of sql('SELECT * FROM members').all()){
      const admin=users.some(u=>u.admin&&u.id===row.id&&u.email.trim().toLowerCase()===row.email)
      const person={id:row.id,name:row.name,email:row.email,admin,owner:!!row.owner}
      byId.set(row.id,person)
      if(row.active){
        byMail.set(row.email,person)
        households.set(row.id,{id:row.home,name:row.label})
      }
    }
  }
  refresh()
  // Desktop pilot only (persistSessions: a version number): keep sign-ins across restarts.
  // Rows hold the SHA-256 of the cookie, never the cookie or a PIN, and keep their original
  // 12-hour end. A different version, an expired row or an inactive member is dropped.
  const persist=Number.isSafeInteger(persistSessions)&&persistSessions>0
  if(persistSessions!==undefined&&!persist)throw Error('Session version must be a positive integer')
  if(persist&&!pilot)throw Error('Persisted sessions are for the desktop pilot only')
  if(persist){
    db.exec('CREATE TABLE IF NOT EXISTS pilot_sessions(key TEXT PRIMARY KEY, user TEXT NOT NULL, guard TEXT NOT NULL, until INTEGER NOT NULL, version INTEGER NOT NULL)')
    sql('DELETE FROM pilot_sessions WHERE version<>? OR until<=?').run(persistSessions,now())
    for(const row of sql('SELECT * FROM pilot_sessions').all()){
      if(byId.has(row.user)&&households.has(row.user))sessions.set(row.key,{user:byId.get(row.user),guard:row.guard,until:row.until})
      else sql('DELETE FROM pilot_sessions WHERE key=?').run(row.key)
    }
  }
  const saved=(key,s)=>{if(persist)sql('INSERT OR REPLACE INTO pilot_sessions VALUES(?,?,?,?,?)').run(key,s.user.id,s.guard,s.until,persistSessions)}
  const dropped=key=>{if(persist)sql('DELETE FROM pilot_sessions WHERE key=?').run(key)}
  // Build label for the pilot footer: short SHA plus PR number or branch. No paths or hosts.
  if(build!==undefined&&!(build&&/^[0-9a-f]{7,12}$/.test(build.sha)&&(build.pr===undefined||Number.isSafeInteger(build.pr)&&build.pr>0)&&
    (build.branch===undefined||typeof build.branch==='string'&&/^[\w./-]{1,100}$/.test(build.branch))&&(build.review===undefined||build.review===true)))throw Error('Check the build label')
  const captures=captureDirectory && captureStore(db,captureDirectory,now,onJobResult)
  const recognition=!!captures && typeof workerToken==='string' && workerToken.length>=32
  const reviews=captures && reviewFactory && reviewFactory(db,now)
  const publications=reviews && publicationFactory && publicationFactory(db,now,reviews)
  function manage(path,user,space,b,reply){
    const create=path==='/households'
    if(create?!user.admin:!user.owner)return reply(403)
    const list=()=>sql('SELECT id,name,email,owner FROM members WHERE home=? AND active=1 ORDER BY owner DESC,name').all(space.id)
    if(path==='/members/remove'){
      const target=list().find(m=>m.id===b.id)
      if(!target||target.owner||byId.get(target.id).admin)return reply(403)
      sql('UPDATE members SET active=0 WHERE id=?').run(target.id)
      pins.delete(target.email)
      for(const [key,s] of sessions)if(s.user.id===target.id){sessions.delete(key);dropped(key)}
      refresh()
    }else if(create||path==='/members/add'){
      const clean=x=>typeof x==='string'&&x.length<=80?x.trim():''
      const name=clean(b.name),label=create?clean(b.household):space.name
      const email=typeof b.email==='string'?b.email.trim().toLowerCase():''
      if(!name||!label||email.length>254||!/^[a-z0-9_+.'-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))return reply(400)
      const existing=sql('SELECT * FROM members WHERE email=?').get(email)
      if(existing){
        if(existing.active||byId.get(existing.id).admin)return reply(409)
        sql('UPDATE members SET home=?,label=?,owner=?,active=1 WHERE id=?').run(create?'group-'+token():space.id,label,Number(create),existing.id)
      }else insert.run(token(),email,name,create?'group-'+token():space.id,label,Number(create))
      refresh()
      if(create)return reply(201)
    }
    return reply(200,{members:list()})
  }
  const cookie=secure?'__Host-kitchen':'kitchen'
  // Buckets are the normalized email, never the client address or a forwarded header.
  // At the cap, evict an unknown-address key. That keeps the map bounded and leaves
  // member keys in place. Refusing only the address that does not fit would show
  // whether it is on the roster, and /pin stays 202 when no mail is sent. Rotation
  // of unknown addresses bypasses a per-email count either way; the route ceiling
  // is what stops that flood. A per-email rejection does not add to the route count,
  // so hammering one address cannot fill the ceiling.
  function limitEmail(key){
    const cut=key.indexOf(':'),kind=cut<0?'':key.slice(0,cut)
    if(kind==='pin'||kind==='verify'||kind==='send'||kind==='hour')return key.slice(cut+1)
  }
  function evictUnknown(){
    for(const key of limits.keys()){
      const email=limitEmail(key)
      if(email!==undefined&&!byMail.has(email)){limits.delete(key);return true}
    }
    return false
  }
  function charge(key,max,duration,sticky){
    let entry=limits.get(key)
    if(!entry){
      if(limits.size>=signInRate.maxEntries&&!evictUnknown()&&!sticky)return 'full'
      limits.set(key,entry={until:now()+duration,count:0})
    }
    return ++entry.count>max?'over':'ok'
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
    const url=new URL(req.url,origin), path=url.pathname
    const reply=(code,value={},type='application/json')=>{
      res.writeHead(code,{'Content-Type':type+(Buffer.isBuffer(value)&&type!=='text/html'?'':'; charset=utf-8')})
      res.end(Buffer.isBuffer(value)?value:JSON.stringify(value))
    }
    const post=req.method==='POST'
    const worker=recognition && path.startsWith('/internal/jobs/')
    // An early response can reset a Windows client still sending its POST (#54).
    // Discard rejected worker bodies without buffering or parsing unauthenticated JSON.
    async function rejectWorker(status){
      let size=0
      for await(const part of req.iterator({destroyOnReturn:false})){
        size+=part.length
        if(size>jsonLimit){res.shouldKeepAlive=false;break}
      }
      return reply(status)
    }
    if(req.headers.host!==new URL(worker && workerOrigin || origin).host)return worker?rejectWorker(403):reply(403)
    // Tailscale Serve always sets X-Forwarded-Host, and Tailscale-Funnel-Request on a public
    // Funnel request. These headers are only ever reasons to refuse, never trusted as identity.
    // Desktop pilot (pilot:true, both modes): never serve Funnel. Without a phone origin no proxy
    // is expected at all, so any forwarded request is refused on every route: a proxied request
    // with an empty Host arrives as Host 127.0.0.1:43810 (#86 review). With a phone origin only
    // the worker routes refuse them. Production start.js sets neither option.
    if((workerOrigin || pilot) && ('tailscale-funnel-request' in req.headers || ((worker || !workerOrigin) && proxied(req.headers))))return worker?rejectWorker(403):reply(403)
    if(post && !worker && (req.headers.origin!==origin || req.headers['content-type']!=='application/json'))return reply(403)
    const capture=captures && /^\/api\/captures(?:\/|$)/.test(path)
    const revision=reviews && /^\/api\/revisions(?:\/|$)/.test(path)
    if(!post && req.method!=='GET' && !(capture && ['PUT','PATCH'].includes(req.method))) return reply(405)
    for(const map of [limits,pins,sessions]) for(const [k,v] of map) if(v.until<=now()){map.delete(k);if(map===sessions)dropped(k)}
    let b={}
    if(capture || worker || revision){
      const key=hash(req.headers.cookie?.split(/;\s*/).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)||'')
      const session=sessions.get(key)
      if(worker){
        if(!timingSafeEqual(Buffer.from(hash(req.headers.authorization||'')),Buffer.from(hash('Bearer '+workerToken))))return rejectWorker(401)
      }else if(!session)return reply(401)
      if(req.method!=='GET'){
        if(!worker && (req.headers.origin!==origin || req.headers['x-kitchen-guard']!==session.guard))return reply(403)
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
      if(worker)return captures.worker(req.method,path,b,req.headers,reply)
      if(sessions.get(key)!==session || session.until<=now())return reply(401)
      const id=session.user.id
      try{
        const service=revision ? (publications && path.endsWith('/publish') ? publications : reviews) : captures
        return service.request(id,households.get(id).id,req.method,path,b,req.headers,reply)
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
    if(post && ['/pin','/verify'].includes(path)){
      const email=typeof b.email==='string'?b.email.trim().toLowerCase().slice(0,256):''
      const person=byMail.get(email)
      const known=!!person
      if(path==='/pin'){
        const pinLimit=charge('pin:'+email,signInRate.pinPerEmail,signInRate.window,known)
        if(pinLimit==='over')return reply(429)
        if(charge('route:/pin',signInRate.globalPerRoute,signInRate.window,true)==='over')return reply(429)
        if(pinLimit==='full')return reply(202)
        const allowed=known&&charge('send:'+email,1,minute,true)==='ok'&&charge('hour:'+email,5,60*minute,true)==='ok'
        reply(202)
        if(allowed && person){
          const code=String(randomInt(1000000)).padStart(6,'0')
          const challenge={code,until:now()+10*minute,tries:0}
          pins.set(email,challenge)
          try{await send(person.email,code)}catch{
            if(pins.get(email)===challenge)pins.delete(email)
            console.error('Kitchen PIN delivery failed')
          }
        }
        return
      }
      const verifyLimit=charge('verify:'+email,signInRate.verifyPerEmail,signInRate.window,known)
      if(verifyLimit==='over')return reply(429)
      if(charge('route:/verify',signInRate.globalPerRoute,signInRate.window,true)==='over')return reply(429)
      const pin=pins.get(email)
      if(!person || !pin)return reply(401)
      if(++pin.tries>=5)pins.delete(email)
      if(typeof b.code!=='string'||!/^\d{6}$/.test(b.code)||!timingSafeEqual(Buffer.from(pin.code),Buffer.from(b.code)))return reply(401)
      pins.delete(email)
      const raw=token()
      const fresh={user:person,guard:token(),until:now()+12*60*minute}
      sessions.set(hash(raw),fresh)
      saved(hash(raw),fresh)
      res.setHeader('Set-Cookie',cookie+'='+raw+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200'+(secure?'; Secure':''))
      return reply(200)
    }
    if(!post && (path==='/family/login.js'||path==='/assets/haven-creek-logo.png'))return reply(200,read(path.slice(1)),types[extname(path)])
    const key=hash(req.headers.cookie?.split(/;\s*/).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)||'')
    const session=sessions.get(key)
    if(!session){
      if(!post && pages.includes(path))return reply(200,read('family/login.html'),types['.html'])
      return reply(401)
    }
    const {user,guard}=session
    const space=households.get(user.id)
    if(post){
      if(b.guard!==guard)return reply(401)
      if(['/members','/members/add','/members/remove','/households'].includes(path))return manage(path,user,space,b,reply)
      if(path==='/logout'){
        sessions.delete(key)
        dropped(key)
        res.setHeader('Set-Cookie',cookie+'=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict'+(secure?'; Secure':''))
        return reply(200)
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
        if(!user.admin)return reply(403)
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
    if(pages.includes(path)){
      const row=sql('SELECT * FROM plans WHERE space=?').get(space.id)
      const boot={guard,reviews:!!reviews,publications:!!publications,captures:!!captures,recognition,owner:user.owner,household:space.name,space:space.id,rev:row?.revision||0,initial:row?JSON.parse(row.data):{},id:user.id,name:user.name,admin:!!user.admin,people:[...byId.values()].map(({id,name})=>({id,name})),...(build?{build:{sha:build.sha,pr:build.pr,branch:build.branch,review:build.review}}:{})}
      const html=read(path==='/'?'index.html':path.slice(1)).toString().replace("Weekly plans are saved on this browser only; not synchronized across phones.","Plans and shopping lists are saved together. Reload to see changes from another device.")
      const script='<script id="family-data" type="application/json">'+JSON.stringify(boot).replaceAll('<','\\u003c')+'</script><script src="/family/client.js"></script>'
      const captureScript=captures && path==='/scan.html'?'<script src="/family/captures/client.js"></script>':''
      return reply(200,Buffer.from(html.replace('<head>',()=>'<head>'+script+captureScript)),types['.html'])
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
  return server
}
