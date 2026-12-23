import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {createBackup} from './backup.js'
import {inspectDatabase, runPost, runPre} from './upgrade-guard.js'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const node=process.execPath
const passphrase='synthetic-backup-passphrase'
const secrets={
  email:'member.a@example.invalid',
  name:'Member A',
  phone:'+15555550101',
  token:'synthetic-session-token-value',
  guard:'synthetic-session-guard-value',
  recipe:'Synthetic oats'
}

function workdir(t){
  const dir=mkdtempSync(join(tmpdir(),'kitchen-upgrade-guard-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function seed(dbPath,{now=Date.now()}={}){
  const db=new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE members(
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      home TEXT NOT NULL, label TEXT NOT NULL, owner INTEGER NOT NULL, active INTEGER DEFAULT 1,
      phone TEXT, pin_channel TEXT NOT NULL DEFAULT 'email');
    CREATE TABLE plans(space TEXT PRIMARY KEY, revision INTEGER, data TEXT);
    CREATE TABLE drafts(recipe TEXT PRIMARY KEY, author TEXT, data TEXT);
    CREATE TABLE credits(recipe TEXT PRIMARY KEY, person TEXT);
    CREATE TABLE captures(
      id TEXT PRIMARY KEY, owner TEXT, home TEXT, created INTEGER, updated INTEGER,
      version INTEGER, pages TEXT, text TEXT, fields TEXT DEFAULT '{}', client TEXT);
    CREATE TABLE originals(
      id TEXT PRIMARY KEY, capture TEXT, client TEXT, name TEXT, type TEXT,
      size INTEGER, sha256 TEXT, ready INTEGER);
    CREATE TABLE capture_grants(capture TEXT, reviewer TEXT, expires INTEGER, PRIMARY KEY(capture, reviewer));
    CREATE TABLE capture_jobs(
      id TEXT PRIMARY KEY, capture TEXT, version INTEGER, pipeline TEXT, pages TEXT,
      state TEXT, attempt INTEGER, available INTEGER, lease TEXT, expires INTEGER,
      receipt TEXT, result TEXT);
    CREATE TABLE family_publications(revision TEXT PRIMARY KEY, author TEXT, publishedAt INTEGER, recipe TEXT NOT NULL);
    CREATE TABLE review_revisions(
      id TEXT PRIMARY KEY, capture TEXT NOT NULL, sourceVersion INTEGER NOT NULL,
      parent TEXT, snapshot TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      created INTEGER NOT NULL, approver TEXT, approvedAt INTEGER);
    CREATE TABLE review_events(
      revision TEXT NOT NULL, capture TEXT NOT NULL, actor TEXT NOT NULL,
      byName TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE review_assignments(capture TEXT PRIMARY KEY, reviewer TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE suite_theme(space TEXT PRIMARY KEY, revision INTEGER NOT NULL, tokens TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE suite_theme_history(
      space TEXT NOT NULL, revision INTEGER NOT NULL, tokens TEXT NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(space, revision));
    CREATE TABLE sessions(
      key TEXT PRIMARY KEY, user_id TEXT NOT NULL, guard TEXT NOT NULL, until INTEGER NOT NULL,
      impersonating_user_id TEXT, impersonating_household_id TEXT);
    CREATE TABLE pilot_sessions(
      key TEXT PRIMARY KEY, user TEXT NOT NULL, guard TEXT NOT NULL, until INTEGER NOT NULL, version INTEGER NOT NULL);
    CREATE TABLE identity_links(
      kitchen_member_id TEXT PRIMARY KEY, homestead_household_id TEXT NOT NULL, homestead_member_id TEXT NOT NULL,
      status TEXT NOT NULL, linked_at INTEGER NOT NULL, unlinked_at INTEGER);
    CREATE TABLE identity_directory(
      household_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, kitchen_enabled INTEGER NOT NULL,
      locked INTEGER NOT NULL, display_approved INTEGER NOT NULL, payload TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE identity_session_meta(
      key TEXT PRIMARY KEY, mode TEXT NOT NULL, role TEXT NOT NULL, device_id TEXT, household_id TEXT,
      member_id TEXT, homestead_session_id TEXT, display_id TEXT, revision INTEGER NOT NULL,
      actor_member_id TEXT, effective_member_id TEXT, verified_at INTEGER NOT NULL, entitlements TEXT NOT NULL);
    CREATE TABLE identity_revocations(
      id INTEGER PRIMARY KEY, jti TEXT UNIQUE NOT NULL, household_id TEXT, member_id TEXT, device_id TEXT,
      session_id TEXT, display_id TEXT, revision INTEGER NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL);
    CREATE TABLE identity_collisions(
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kitchen_member_id TEXT, homestead_household_id TEXT,
      homestead_member_id TEXT, reason TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE admin_audit_log(
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor_user_id TEXT NOT NULL, action TEXT NOT NULL,
      target_user_id TEXT, target_household_id TEXT, session_ref TEXT NOT NULL);
  `)
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,phone,pin_channel) VALUES(?,?,?,?,?,?,?,?)')
    .run('a',secrets.email,secrets.name,'group-house1','Household 1',1,secrets.phone,'email')
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,phone,pin_channel) VALUES(?,?,?,?,?,?,?,?)')
    .run('b','member.b@example.invalid','Member B','group-house1','Household 1',0,null,'email')
  db.prepare('INSERT INTO plans(space,revision,data) VALUES(?,?,?)').run('group-house1',1,JSON.stringify({pantry:'synthetic-oats'}))
  db.prepare('INSERT INTO drafts(recipe,author,data) VALUES(?,?,?)').run('local-11111111-1111-4111-8111-111111111111','a',JSON.stringify({title:secrets.recipe}))
  db.prepare('INSERT INTO credits(recipe,person) VALUES(?,?)').run('preview-oats','a')
  db.prepare('INSERT INTO captures(id,owner,home,created,updated,version,pages,text,fields,client) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('cap-1','a','group-house1',now,now,1,'[]',secrets.recipe,'{}','client-1')
  db.prepare('INSERT INTO originals(id,capture,client,name,type,size,sha256,ready) VALUES(?,?,?,?,?,?,?,?)')
    .run('orig-1','cap-1','page-1','card.txt','text/plain',12,'abc',1)
  db.prepare('INSERT INTO capture_grants(capture,reviewer,expires) VALUES(?,?,?)').run('cap-1','b',now+60_000)
  db.prepare('INSERT INTO capture_jobs(id,capture,version,pipeline,pages,state,attempt,available) VALUES(?,?,?,?,?,?,?,?)')
    .run('job-1','cap-1',1,'local','[]','done',1,now)
  db.prepare('INSERT INTO family_publications(revision,author,publishedAt,recipe) VALUES(?,?,?,?)')
    .run('rev-1','a',now,JSON.stringify({title:secrets.recipe}))
  db.prepare('INSERT INTO review_revisions(id,capture,sourceVersion,snapshot,created) VALUES(?,?,?,?,?)')
    .run('rev-1','cap-1',1,JSON.stringify({title:secrets.recipe}),now)
  db.prepare('INSERT INTO review_events(revision,capture,actor,byName,at,data) VALUES(?,?,?,?,?,?)')
    .run('rev-1','cap-1','a',secrets.name,now,'{}')
  db.prepare('INSERT INTO review_assignments(capture,reviewer,expires) VALUES(?,?,?)').run('cap-1','b',now+60_000)
  db.prepare('INSERT INTO suite_theme(space,revision,tokens,updated_at) VALUES(?,?,?,?)')
    .run('group-house1',1,JSON.stringify({accent:'#333'}),now)
  db.prepare('INSERT INTO suite_theme_history(space,revision,tokens,updated_at) VALUES(?,?,?,?)')
    .run('group-house1',1,JSON.stringify({accent:'#333'}),now)
  db.prepare('INSERT INTO sessions(key,user_id,guard,until) VALUES(?,?,?,?)')
    .run(secrets.token,'a',secrets.guard,now+3_600_000)
  db.prepare('INSERT INTO sessions(key,user_id,guard,until) VALUES(?,?,?,?)')
    .run('expired-session-token','a','expired-guard',now-1)
  db.prepare('INSERT INTO pilot_sessions(key,user,guard,until,version) VALUES(?,?,?,?,?)')
    .run('pilot-session-token','a','pilot-guard',now+3_600_000,1)
  db.prepare('INSERT INTO identity_links(kitchen_member_id,homestead_household_id,homestead_member_id,status,linked_at) VALUES(?,?,?,?,?)')
    .run('a','hh-1','hm-1','linked',now)
  db.prepare('INSERT INTO identity_directory(household_id,revision,kitchen_enabled,locked,display_approved,payload,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('hh-1',1,1,0,0,'{}',now)
  db.prepare('INSERT INTO identity_session_meta(key,mode,role,revision,verified_at,entitlements) VALUES(?,?,?,?,?,?)')
    .run(secrets.token,'member','cook',1,now,'[]')
  db.prepare('INSERT INTO identity_revocations(jti,revision,at,reason) VALUES(?,?,?,?)').run('jti-1',1,now,'synthetic')
  db.prepare('INSERT INTO identity_collisions(at,kitchen_member_id,reason,status) VALUES(?,?,?,?)').run(now,'a','synthetic','open')
  db.prepare('INSERT INTO admin_audit_log(at,actor_user_id,action,session_ref) VALUES(?,?,?,?)').run(now,'a','synthetic','abcd')
  db.close()
}

function fixture(t){
  const dir=workdir(t)
  const database=join(dir,'kitchen.sqlite')
  const backup=join(dir,'kitchen-pre.sqlite')
  const manifest=join(dir,'upgrade-baseline.json')
  seed(database)
  copyFileSync(database,backup)
  return {dir,database,backup,manifest}
}

function cli(args,env={}){
  return spawnSync(node,['family/upgrade-guard.js',...args],{
    cwd:root,
    env:{...process.env,...env},
    encoding:'utf8'
  })
}

function mutate(dbPath,sql,params=[]){
  const db=new DatabaseSync(dbPath)
  try{db.prepare(sql).run(...params)}
  finally{db.close()}
}

test('clean upgrade passes after additive schema migration and new rows',t=>{
  const {database,backup,manifest}=fixture(t)
  const pre=runPre({database,backup,manifest})
  assert.equal(pre.ok,true)
  const db=new DatabaseSync(database)
  db.exec('ALTER TABLE members ADD COLUMN locale TEXT')
  db.exec("CREATE TABLE upgrade_notes(id TEXT PRIMARY KEY, note TEXT)")
  db.prepare('INSERT INTO members(id,email,name,home,label,owner,phone,pin_channel) VALUES(?,?,?,?,?,?,?,?)')
    .run('c','member.c@example.invalid','Member C','group-house2','Household 2',1,null,'email')
  db.prepare('INSERT INTO drafts(recipe,author,data) VALUES(?,?,?)').run('local-22222222-2222-4222-8222-222222222222','c','{"title":"Synthetic barley"}')
  db.prepare('INSERT INTO family_publications(revision,author,publishedAt,recipe) VALUES(?,?,?,?)')
    .run('rev-2','c',Date.now(),'{"title":"Synthetic barley"}')
  db.close()
  const post=runPost({database,backup,manifest})
  assert.equal(post.ok,true)
  assert.equal(post.tables.members.count,3)
  assert.equal(post.tables.drafts.count,2)
  const ran=cli(['post','--database',database,'--backup',backup,'--manifest',manifest])
  assert.equal(ran.status,0)
  assert.match(ran.stdout,/Upgrade guard passed/)
})

test('wiped or shrunk table fails with rollback instructions',t=>{
  const {database,backup,manifest}=fixture(t)
  runPre({database,backup,manifest})
  mutate(database,'DELETE FROM drafts')
  const ran=cli(['post','--database',database,'--backup',backup,'--manifest',manifest])
  assert.notEqual(ran.status,0)
  assert.match(ran.stderr,/drafts row count shrunk/)
  assert.match(ran.stderr,/Rollback:/)
  assert.match(ran.stderr,/kitchen-pre\.sqlite/)
  assert.match(ran.stderr,/SHA-256/)
})

test('replaced member recipe capture or setting id fails even when counts match',t=>{
  const {database,backup,manifest}=fixture(t)
  runPre({database,backup,manifest})
  mutate(database,"UPDATE members SET id='z' WHERE id='a'")
  mutate(database,"UPDATE family_publications SET revision='rev-replaced' WHERE revision='rev-1'")
  mutate(database,"UPDATE captures SET id='cap-replaced' WHERE id='cap-1'")
  mutate(database,"UPDATE suite_theme SET space='group-replaced' WHERE space='group-house1'")
  const ran=cli(['post','--database',database,'--backup',backup,'--manifest',manifest])
  assert.notEqual(ran.status,0)
  assert.match(ran.stderr,/members lost 1 key fingerprint/)
  assert.match(ran.stderr,/family_publications lost 1 key fingerprint/)
  assert.match(ran.stderr,/captures lost 1 key fingerprint/)
  assert.match(ran.stderr,/suite_theme lost 1 key fingerprint/)
  assert.equal(ran.stderr.includes('row count shrunk'),false)
  assert.match(ran.stderr,/Rollback:/)
})

test('corrupt database fails PRAGMA integrity_check',t=>{
  const {database,backup,manifest}=fixture(t)
  runPre({database,backup,manifest})
  writeFileSync(database,'this is not a sqlite database')
  const ran=cli(['post','--database',database,'--backup',backup,'--manifest',manifest])
  assert.notEqual(ran.status,0)
  assert.match(ran.stderr,/integrity_check|could not be opened|not a database/i)
  assert.match(ran.stderr,/Rollback:/)
})

test('missing or tampered pre-upgrade backup fails',t=>{
  const first=fixture(t)
  runPre(first)
  rmSync(first.backup)
  const missing=cli(['post','--database',first.database,'--backup',first.backup,'--manifest',first.manifest])
  assert.notEqual(missing.status,0)
  assert.match(missing.stderr,/backup is missing/)
  assert.match(missing.stderr,/Rollback:/)

  const second=fixture(t)
  runPre(second)
  writeFileSync(second.backup,readFileSync(second.backup)+'tamper')
  const tampered=cli(['post','--database',second.database,'--backup',second.backup,'--manifest',second.manifest])
  assert.notEqual(tampered.status,0)
  assert.match(tampered.stderr,/SHA-256 changed|integrity_check|could not be opened|not a database/i)
  assert.match(tampered.stderr,/Rollback:/)
})

test('baseline manifest stores hashes and omits raw emails names phones and secrets',t=>{
  const {database,backup,manifest}=fixture(t)
  const pre=cli(['pre','--database',database,'--backup',backup,'--manifest',manifest])
  assert.equal(pre.status,0)
  const text=readFileSync(manifest,'utf8')
  for(const leak of [secrets.email,secrets.name,secrets.phone,secrets.token,secrets.guard,secrets.recipe,'member.b@example.invalid','Member B','expired-session-token','pilot-session-token']){
    assert.equal(text.includes(leak),false,leak)
  }
  const saved=JSON.parse(text)
  assert.equal(saved.kind,'kitchen-upgrade-baseline')
  assert.equal(saved.backup.sha256,createHash('sha256').update(readFileSync(backup)).digest('hex'))
  assert.equal(saved.tables.members.count,2)
  assert.equal(saved.tables.sessions.count,1)
  assert.equal(saved.tables.members.fingerprints.length,2)
  assert.match(saved.tables.members.fingerprints[0],/^[0-9a-f]{64}$/)
  const live=inspectDatabase(database)
  assert.deepEqual(live.members.fingerprints,saved.tables.members.fingerprints)
})

test('encrypted HCKB backup verifies with passphrase and detects a missing archive',t=>{
  const dir=workdir(t)
  const dirs={
    data:join(dir,'data'),
    originals:join(dir,'originals'),
    manifests:join(dir,'manifests'),
    captures:join(dir,'captures'),
    config:join(dir,'config')
  }
  for(const path of Object.values(dirs)) mkdirSync(path,{recursive:true,mode:0o700})
  const database=join(dirs.data,'kitchen.sqlite')
  seed(database)
  writeFileSync(join(dirs.config,'kitchen.json'),JSON.stringify({origin:'https://kitchen.example.invalid',database:'/data/kitchen.sqlite'}),{mode:0o600})
  const backup=join(dir,'kitchen-pre.hckb')
  createBackup({dirs,dest:backup,passphrase,serviceStopped:true})
  const manifest=join(dir,'upgrade-baseline.json')
  const pre=runPre({database,backup,manifest,passphrase})
  assert.equal(pre.ok,true)
  assert.equal(pre.backup.format,'hckb')
  assert.equal(pre.backup.integrity,'ok')
  const post=runPost({database,backup,manifest,passphrase})
  assert.equal(post.ok,true)
  rmSync(backup)
  assert.throws(()=>runPost({database,backup,manifest,passphrase}),/backup is missing/)
})

test('pre refuses a missing backup and a live database that fails integrity_check',t=>{
  const {dir,database,manifest}=fixture(t)
  const missing=cli(['pre','--database',database,'--backup',join(dir,'absent.sqlite'),'--manifest',manifest])
  assert.notEqual(missing.status,0)
  assert.match(missing.stderr,/backup is missing/)
  writeFileSync(database,'corrupt-live-db')
  copyFileSync(database,join(dir,'corrupt-backup.sqlite'))
  const corrupt=cli(['pre','--database',database,'--backup',join(dir,'corrupt-backup.sqlite'),'--manifest',manifest])
  assert.notEqual(corrupt.status,0)
  assert.match(corrupt.stderr,/integrity_check|could not be opened|not a database/i)
})
