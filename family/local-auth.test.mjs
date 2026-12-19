// Opt-in local-auth.json. Synthetic values only. Imported by desktop.test.mjs so the Ubuntu
// job runs it in that serial step (the desktop spawn below shares port 43810). The
// windows-local-auth job runs this file on windows-latest, including the real ACL helper.
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import * as fs from 'node:fs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {loopbackOrigin,previewFolder} from './pilot.js'
import {
  authFileWarnings,authMessages,loadDesktopAuth,mailTransportOptions,maxAuthBytes,windowsAuthRefusal,
  readAuthFile,startupLines,syntheticGroups,syntheticUsers,windowsAuthReport,
} from './local-auth.mjs'

const canary='canary-smtp-pass'
const member='member@example.invalid'
const posix=process.platform==='win32'?'needs POSIX file types':false
const pinMail='Your Haven Creek Farm Kitchen PIN is 246810. It expires in 10 minutes and works once. Never share this code. If you did not request it, ignore this email.'

function sample(){
  return {
    from:'Farm Kitchen <kitchen@example.invalid>',
    replyTo:'owner@example.invalid',
    users:[
      {id:'owner',name:'Owner',email:'Owner@example.invalid',admin:true},
      {id:'cook',name:'Cook',email:'cook@example.invalid'},
    ],
    groups:[{id:'house',name:'Household',members:['owner','cook']}],
    smtp:{
      host:'smtp.example.invalid',port:587,secure:false,
      auth:{user:'kitchen@example.invalid',pass:canary},
      requireTLS:false,ignoreTLS:true,disableFileAccess:false,disableUrlAccess:false,
      tls:{rejectUnauthorized:false,minVersion:'TLSv1.2'},
    },
  }
}
async function dir(t){
  const d=await mkdtemp(join(tmpdir(),'kitchen-local-auth-'))
  t.after(async()=>{
    // Windows can keep a just-closed sqlite file locked for a moment (EBUSY).
    for(let i=0;i<40;i++){
      try{await rm(d,{recursive:true,force:true});return}
      catch(e){
        if(e.code!=='EBUSY'&&e.code!=='EPERM'&&e.code!=='ENOTEMPTY')throw e
        await new Promise(ok=>setTimeout(ok,50))
      }
    }
    await rm(d,{recursive:true,force:true})
  })
  return d
}
let windowsSid
function currentUserSid(){
  if(windowsSid)return windowsSid
  const buf=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{windowsHide:true})
  let text=buf.toString('utf8')
  if(text.includes('\u0000'))text=buf.toString('utf16le')
  const sid=text.replace(/^\uFEFF/,'').trim().split(',').pop().replace(/"/g,'')
  if(!/^S-\d+(-\d+)+$/.test(sid))throw Error('Windows user id was not available')
  windowsSid=sid
  return sid
}
// A file under the Windows temp directory inherits Authenticated Users, which the helper
// refuses. Grant this user explicitly, then remove inherited entries. Everyone is granted
// the same way family/captures/access.test.js shares a path on windows-latest.
function lockDown(path,directory){
  const grant='*'+currentUserSid()+':'+(directory?'(OI)(CI)(F)':'(F)')
  execFileSync('icacls.exe',[path,'/grant:r',grant],{stdio:'pipe',windowsHide:true})
  execFileSync('icacls.exe',[path,'/inheritance:r'],{stdio:'pipe',windowsHide:true})
}
function grantEveryoneRead(path){
  execFileSync('icacls.exe',[path,'/grant','*S-1-1-0:(R)'],{stdio:'pipe',windowsHide:true})
}
function writePrivate(file,text,mode=0o600){
  fs.mkdirSync(dirname(file),{recursive:true})
  fs.writeFileSync(file,text)
  fs.chmodSync(file,mode)
  if(process.platform==='win32'){
    lockDown(dirname(file),true)
    lockDown(file,false)
  }
}
function guard(base){
  const deny=name=>()=>{throw Error('unexpected '+name)}
  return {...base,
    unlinkSync:deny('unlink'),rmSync:deny('rm'),renameSync:deny('rename'),writeFileSync:deny('write'),
    appendFileSync:deny('append'),truncateSync:deny('truncate'),copyFileSync:deny('copy'),
    linkSync:deny('link'),symlinkSync:deny('symlink'),mkdirSync:deny('mkdir'),rmdirSync:deny('rmdir'),
    openSync(p,flags,mode){
      if(typeof flags==='number'&&(flags&3)!==0)throw Error('write open')
      return base.openSync(p,flags,mode)
    },
  }
}
async function refuses(fn,message,{home,secret=canary}={}){
  let err
  try{await fn()}catch(e){err=e}
  assert.ok(err,'no error')
  assert.equal(err.message,message)
  assert.equal(err.code,undefined)
  assert.equal(err.path,undefined)
  assert.equal(err.cause,undefined)
  assert.equal(err.kitchenAuth,true)
  assert.equal(err.message.includes('\n'),false)
  if(home)assert.ok(!err.message.includes(home)&&!String(err.stack).includes(home),'profile path leaked')
  if(secret)assert.ok(!err.message.includes(secret)&&!String(err.stack).includes(secret),'secret leaked')
  return err
}
function leakWatch(){
  const leaked=[]
  const orig={}
  for(const m of ['log','info','warn','error','debug']){
    orig[m]=console[m]
    console[m]=(...a)=>leaked.push(a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' '))
  }
  return {leaked,restore(){for(const m of Object.keys(orig))console[m]=orig[m]}}
}

test('local-auth: startup lines stay synthetic until email sign-in is on',()=>{
  assert.deepEqual(startupLines({email:false,origin:loopbackOrigin,phone:null}),[
    'Farm Kitchen desktop test only. Use sample data. No email is sent.',
    loopbackOrigin,
    'Sign in as owner@example.invalid and read the PIN here.',
    'Keep this window open. Ctrl+C stops the pilot.',
  ])
  const phone='https://pilot.example.invalid:8449'
  const on=startupLines({email:true,origin:phone,phone})
  assert.deepEqual(on,[
    'Farm Kitchen desktop pilot. Email sign-in is enabled.',
    phone,
    'Phone mode: browsers must use the address above. '+loopbackOrigin+' only serves the local reader.',
    'Keep this window open. Ctrl+C stops the pilot.',
  ])
  assert.equal(on.some(l=>/No email is sent|read the PIN|PIN \d|@example/.test(l)),false)
})

test('local-auth: a missing file keeps the synthetic roster and the console PIN',async t=>{
  const d=await dir(t)
  const marker='keep-sqlite-v1\n'
  fs.writeFileSync(join(d,'pilot.sqlite'),marker)
  let imported=false
  const auth=await loadDesktopAuth({
    file:join(d,'local-auth.json'),
    importMail:async()=>{imported=true;throw Error('imported '+canary)},
    createTransport(){throw Error('transport '+canary)},
  })
  assert.equal(imported,false)
  assert.equal(auth.email,false)
  assert.deepEqual(auth.users,syntheticUsers)
  assert.deepEqual(auth.groups,syntheticGroups)
  auth.users[0].name='Changed'
  auth.groups[0].members.push('neighbor')
  assert.equal(syntheticUsers[0].name,'Owner')
  assert.deepEqual(syntheticGroups[0].members,['owner','reviewer'])
  const lines=[]
  const orig=console.log
  console.log=s=>lines.push(s)
  try{await auth.send('owner@example.invalid','123456')}
  finally{console.log=orig}
  assert.deepEqual(lines,['Local sign-in for owner@example.invalid   PIN 123456'])
  assert.equal(fs.readFileSync(join(d,'pilot.sqlite'),'utf8'),marker)
})

test('local-auth: review mode does not read local-auth.json',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  writePrivate(file,JSON.stringify({smtp:{pass:canary},users:[{email:member}]}))
  let touched=false
  const watching={...fs,lstatSync(){touched=true;throw Error('read '+d+' '+canary)}}
  const auth=await loadDesktopAuth({
    file,review:true,fs:watching,
    importMail:async()=>{throw Error('import '+canary)},
    createTransport(){throw Error('transport '+canary)},
  })
  assert.equal(touched,false)
  assert.equal(auth.email,false)
  assert.deepEqual(auth.users,syntheticUsers)
  const lines=[]
  const orig=console.log
  console.log=s=>lines.push(s)
  try{await auth.send('owner@example.invalid','654321')}
  finally{console.log=orig}
  assert.deepEqual(lines,['Local sign-in for owner@example.invalid   PIN 654321'])
  assert.equal(lines.join('\n').includes(canary),false)
})

test('local-auth: a private file verifies hardened SMTP options and sends the PIN without logging it',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  const marker='keep-sqlite-v1\n'
  fs.writeFileSync(join(d,'pilot.sqlite'),marker)
  writePrivate(file,JSON.stringify(sample()))
  const seen=[]
  const sent=[]
  const order=[]
  const flags=[]
  let closed=0
  let imported=false
  const f=guard(fs)
  const open=f.openSync,close=f.closeSync
  f.openSync=(p,fl,mode)=>{flags.push(fl);return open(p,fl,mode)}
  f.closeSync=fd=>{closed++;return close(fd)}
  const watch=leakWatch()
  try{
    const auth=await loadDesktopAuth({
      file,fs:f,warn:()=>watch.leaked.push('warn'),
      importMail:async()=>{imported=true;throw Error('imported '+canary)},
      createTransport(opts){
        seen.push(opts)
        return {async verify(){order.push('verify')},async sendMail(m){order.push('send');sent.push(m)}}
      },
    })
    order.push('ready')
    assert.equal(auth.email,true)
    assert.deepEqual(auth.users.map(u=>u.email),['owner@example.invalid','cook@example.invalid'])
    assert.equal(auth.users[0].admin,true)
    assert.equal(auth.users[1].admin,false)
    assert.deepEqual(auth.groups,[{id:'house',name:'Household',members:['owner','cook']}])
    await auth.send('cook@example.invalid','246810')
  }finally{watch.restore()}
  assert.equal(imported,false)
  assert.deepEqual(order,['verify','ready','send'])
  assert.equal(closed,1)
  assert.deepEqual(flags,[fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0)])
  if(process.platform!=='win32'){
    assert.ok(fs.constants.O_NOFOLLOW)
    assert.ok(fs.constants.O_NONBLOCK)
  }
  const opts=seen[0]
  assert.equal(opts.host,'smtp.example.invalid')
  assert.equal(opts.port,587)
  assert.equal(opts.secure,false)
  assert.deepEqual(opts.auth,{user:'kitchen@example.invalid',pass:canary})
  assert.equal(opts.requireTLS,true)
  assert.equal(opts.ignoreTLS,false)
  assert.equal(opts.disableFileAccess,true)
  assert.equal(opts.disableUrlAccess,true)
  assert.equal(opts.transport,undefined)
  assert.equal(opts.tls.rejectUnauthorized,true)
  assert.equal(opts.tls.minVersion,'TLSv1.2')
  assert.equal(opts.connectionTimeout,15000)
  assert.notEqual(opts.tls,sample().smtp.tls)
  assert.deepEqual(sent,[{
    from:'Farm Kitchen <kitchen@example.invalid>',replyTo:'owner@example.invalid',to:'cook@example.invalid',
    subject:'Your Farm Kitchen sign-in code',text:pinMail,
  }])
  const log=watch.leaked.join('\n')
  assert.equal(log.includes('246810'),false)
  assert.equal(log.includes(canary),false)
  assert.equal(log.includes('cook@example.invalid'),false)
  assert.equal(log.includes('smtp.example.invalid'),false)
  assert.equal(fs.readFileSync(join(d,'pilot.sqlite'),'utf8'),marker)
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(sample()))
})

test('local-auth: replyTo may be omitted, and a leading BOM is ignored',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  const body=sample()
  delete body.replyTo
  writePrivate(file,'\uFEFF'+JSON.stringify(body))
  let sent
  const auth=await loadDesktopAuth({
    file,
    createTransport:()=>({async verify(){},async sendMail(m){sent=m}}),
  })
  await auth.send('owner@example.invalid','246810')
  assert.equal(sent.replyTo,undefined)
  assert.equal(sent.from,'Farm Kitchen <kitchen@example.invalid>')
})

test('local-auth: hardened options are forced even when the object tries to turn them off',()=>{
  const smtp={
    host:'smtp.example.invalid',requireTLS:false,ignoreTLS:true,
    disableFileAccess:false,disableUrlAccess:false,transport:'log',
    tls:{rejectUnauthorized:false,minVersion:'TLSv1.2'},
  }
  const out=mailTransportOptions(smtp)
  assert.equal(smtp.requireTLS,false)
  assert.equal(smtp.tls.rejectUnauthorized,false)
  assert.equal(out.requireTLS,true)
  assert.equal(out.ignoreTLS,false)
  assert.equal(out.disableFileAccess,true)
  assert.equal(out.disableUrlAccess,true)
  assert.equal(out.transport,undefined)
  assert.equal(out.tls.rejectUnauthorized,true)
  assert.equal(out.tls.minVersion,'TLSv1.2')
  assert.equal(out.connectionTimeout,15000)
  assert.notEqual(out.tls,smtp.tls)
  assert.equal(mailTransportOptions({host:'smtp.example.invalid',tls:{minVersion:'TLSv1.3'}}).tls.minVersion,'TLSv1.3')
  assert.equal(mailTransportOptions({host:'smtp.example.invalid',tls:{minVersion:'TLSv1.0'}}).tls.minVersion,'TLSv1.2')
  assert.equal(mailTransportOptions({host:'smtp.example.invalid'}).tls.minVersion,'TLSv1.2')
  assert.equal(mailTransportOptions({host:'smtp.example.invalid',connectionTimeout:4000}).connectionTimeout,4000)
})

test('local-auth: malformed settings fail closed and do not open a transport',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  const marker='keep-sqlite-v1\n'
  fs.writeFileSync(join(d,'pilot.sqlite'),marker)
  const cases=[]
  const add=(name,value)=>cases.push([name,typeof value==='string'?value:JSON.stringify(value)])
  add('malformed json','{')
  add('empty','')
  add('array','[]')
  add('null','null')
  add('empty object',{})
  add('users empty',{...sample(),users:[]})
  add('users missing',(()=>{const v=sample();delete v.users;return v})())
  add('no admin',{...sample(),users:[{id:'owner',name:'Owner',email:'owner@example.invalid'}]})
  add('admin not boolean',{...sample(),users:[{id:'owner',name:'Owner',email:'owner@example.invalid',admin:'yes'}]})
  add('duplicate ids',{...sample(),users:[
    {id:'owner',name:'Owner',email:'owner@example.invalid',admin:true},
    {id:'owner',name:'Other',email:'other@example.invalid'},
  ]})
  add('duplicate emails',{...sample(),users:[
    {id:'owner',name:'Owner',email:'Owner@example.invalid',admin:true},
    {id:'cook',name:'Cook',email:'owner@example.invalid'},
  ]})
  add('bad email',{...sample(),users:[{id:'owner',name:'Owner',email:'not-an-email',admin:true}],groups:[{id:'house',name:'Household',members:['owner']}]})
  add('bad id',{...sample(),users:[{id:'Owner',name:'Owner',email:'owner@example.invalid',admin:true}],groups:[{id:'house',name:'Household',members:['Owner']}]})
  add('unknown member',{...sample(),groups:[{id:'house',name:'Household',members:['missing']}]})
  add('user in no group',{...sample(),groups:[{id:'house',name:'Household',members:['owner']}]})
  add('user in two groups',{...sample(),groups:[
    {id:'house',name:'Household',members:['owner','cook']},
    {id:'other',name:'Other',members:['owner']},
  ]})
  add('empty members',{...sample(),groups:[{id:'house',name:'Household',members:[]}]})
  add('empty groups',{...sample(),groups:[]})
  add('missing from',(()=>{const v=sample();delete v.from;return v})())
  add('from without address',{...sample(),from:'Farm Kitchen'})
  add('from newline',{...sample(),from:'kitchen@example.invalid\nBcc: other@example.invalid'})
  add('display name comma',{...sample(),from:'Kitchen, Desk <kitchen@example.invalid>'})
  add('display name semicolon',{...sample(),from:'Kitchen; Desk <kitchen@example.invalid>'})
  add('display name quote',{...sample(),from:'"Kitchen" <kitchen@example.invalid>'})
  add('empty replyTo',{...sample(),replyTo:''})
  add('replyTo not an address',{...sample(),replyTo:'hello'})
  add('missing smtp',(()=>{const v=sample();delete v.smtp;return v})())
  add('smtp null',{...sample(),smtp:null})
  add('smtp array',{...sample(),smtp:[]})
  add('smtp without host',{...sample(),smtp:{auth:{user:'kitchen@example.invalid',pass:canary}}})
  add('log transport',{...sample(),smtp:{host:'smtp.example.invalid',transport:'log',file:'/tmp/mail-log',auth:{user:'kitchen@example.invalid',pass:canary}}})
  add('stream transport',{...sample(),smtp:{host:'smtp.example.invalid',streamTransport:true,auth:{user:'kitchen@example.invalid',pass:canary}}})
  add('debug flag',{...sample(),smtp:{host:'smtp.example.invalid',debug:true,auth:{user:'kitchen@example.invalid',pass:canary}}})
  add('weak tls',{...sample(),smtp:{host:'smtp.example.invalid',tls:{minVersion:'TLSv1',rejectUnauthorized:false}}})
  add('extra workerToken',{...sample(),workerToken:'secret-token'})
  add('extra database',{...sample(),database:join(d,'pilot.sqlite')})
  for(const [name,text] of cases){
    writePrivate(file,text.includes(canary)?text:text+'\n')
    let called=false
    await refuses(()=>loadDesktopAuth({
      file,createTransport(){called=true;return {async verify(){},async sendMail(){}}},
    }),authMessages.invalid,{home:d})
    assert.equal(called,false,name+' opened a transport')
    assert.equal(fs.readFileSync(join(d,'pilot.sqlite'),'utf8'),marker,name)
  }
})

test('local-auth: verify failure and a missing mail package fail closed',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  writePrivate(file,JSON.stringify(sample()))
  const host='smtp.example.invalid'
  await refuses(()=>loadDesktopAuth({
    file,
    createTransport:()=>({
      async verify(){throw Error('535 authentication failed for '+canary+' at '+host)},
      async sendMail(){throw Error('sent '+canary)},
    }),
  }),authMessages.verify,{home:d})
  await refuses(()=>loadDesktopAuth({
    file,
    importMail:async()=>{throw Object.assign(new Error('Cannot find package nodemailer '+d+' '+canary),{code:'ERR_MODULE_NOT_FOUND',path:d})},
  }),authMessages.mail,{home:d})
  await refuses(()=>loadDesktopAuth({
    file,importMail:async()=>({}),
  }),authMessages.mail,{home:d})
  let sent=false
  await refuses(()=>loadDesktopAuth({
    file,createTransport:()=>({verify:'no',async sendMail(){sent=true}}),
  }),authMessages.verify,{home:d})
  assert.equal(sent,false)
})

test('local-auth: group or other access is refused before the file is parsed',{skip:posix},async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  for(const mode of [0o640,0o604,0o606,0o660,0o644]){
    writePrivate(file,'not-json '+canary,mode)
    let called=false
    const opens=[]
    const f={...fs,openSync(p,fl){opens.push(fl);return fs.openSync(p,fl)}}
    await refuses(()=>loadDesktopAuth({file,fs:f,createTransport(){called=true}}),authMessages.access,{home:d})
    assert.equal(called,false,mode.toString(8))
    assert.equal(opens.length,1,mode.toString(8))
  }
  writePrivate(file,JSON.stringify(sample()),0o400)
  const auth=await loadDesktopAuth({file,createTransport:()=>({async verify(){},async sendMail(){}})})
  assert.equal(auth.email,true)
  fs.chmodSync(file,0o600)
  writePrivate(file,JSON.stringify(sample()),0o700)
  const again=await loadDesktopAuth({file,createTransport:()=>({async verify(){},async sendMail(){}})})
  assert.equal(again.email,true)
})

test('local-auth: another owner is refused',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  writePrivate(file,JSON.stringify(sample()))
  const uid=fs.statSync(file).uid
  let called=false
  await refuses(()=>loadDesktopAuth({
    file,platform:'linux',getuid:()=>uid+1,createTransport(){called=true},
  }),authMessages.access,{home:d})
  assert.equal(called,false)
})

test('local-auth: a symlink, a directory, an extra hard link, and an oversized file are refused',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  const target=join(d,'target.json')
  writePrivate(target,JSON.stringify(sample()))
  fs.mkdirSync(join(d,'as-dir'))
  let called=false
  await refuses(()=>loadDesktopAuth({file:join(d,'as-dir'),createTransport(){called=true}}),authMessages.file,{home:d})
  assert.equal(called,false)
  writePrivate(file,Buffer.alloc(maxAuthBytes+1))
  await refuses(()=>loadDesktopAuth({file,createTransport(){called=true}}),authMessages.file,{home:d})
  assert.equal(called,false)
  writePrivate(file,Buffer.alloc(maxAuthBytes,0x78))
  await refuses(()=>loadDesktopAuth({file,createTransport(){called=true}}),authMessages.invalid,{home:d})
  if(process.platform!=='win32'){
    const link=join(d,'linked.json')
    fs.linkSync(target,link)
    assert.ok(fs.lstatSync(link).nlink>1)
    await refuses(()=>loadDesktopAuth({file:link,createTransport(){called=true}}),authMessages.file,{home:d})
    assert.equal(called,false)
    fs.rmSync(file)
    try{fs.symlinkSync(target,file)}
    catch(e){if(e.code==='EPERM')return;throw e}
    let opened=0
    const f={...fs,openSync(p,fl){opened++;return fs.openSync(p,fl)}}
    await refuses(()=>loadDesktopAuth({file,fs:f,createTransport(){called=true}}),authMessages.file,{home:d})
    assert.equal(opened,0)
    assert.equal(called,false)
    if(fs.constants.O_NOFOLLOW){
      const lied={...fs,lstatSync(p,o){return p===file?fs.lstatSync(target,o):fs.lstatSync(p,o)}}
      await refuses(()=>loadDesktopAuth({file,fs:lied,createTransport(){called=true}}),authMessages.file,{home:d})
      assert.equal(called,false)
    }
  }
})

test('local-auth: a named pipe swapped in after lstat is refused at once',{skip:posix,timeout:20000},async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  writePrivate(file,JSON.stringify(sample()))
  const script=[
    "import * as fs from 'node:fs'",
    "import {spawnSync} from 'node:child_process'",
    "import {loadDesktopAuth,authMessages} from "+JSON.stringify(new URL('./local-auth.mjs',import.meta.url).href),
    "const file=process.argv[1];let done=false",
    "const f={...fs,lstatSync(p,o){const r=fs.lstatSync(p,o);if(!done){done=true;fs.rmSync(p);if(spawnSync('mkfifo',[p]).status!==0)process.exit(9)}return r}}",
    "try{await loadDesktopAuth({file,fs:f,createTransport(){console.log('TRANSPORT');return{async verify(){},async sendMail(){}}}});console.log('READ')}",
    "catch(e){console.log('REFUSED '+e.message);console.log('CODE '+(e.code||''));console.log('PATH '+(e.path||''))}",
  ].join('\n')
  const r=spawnSync(process.execPath,['--input-type=module','-e',script,file],{encoding:'utf8',timeout:5000})
  if(r.status===9){t.skip('mkfifo is not available');return}
  assert.equal(r.signal,null,'the open blocked on the named pipe: '+(r.stderr||''))
  assert.equal(r.stdout.trim(),'REFUSED '+authMessages.file+'\nCODE \nPATH')
  assert.ok(!r.stdout.includes(canary)&&!r.stderr.includes(canary)&&!r.stdout.includes(d))
  assert.equal(r.stdout.includes('TRANSPORT'),false)
  void d
})

test('local-auth: a swapped file, a growing read, and raw IO errors stay generic',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  writePrivate(file,JSON.stringify(sample()))
  const real=fs.lstatSync(file)
  const swapped={...fs,lstatSync(p,o){
    if(p!==file)return fs.lstatSync(p,o)
    return Object.assign(Object.create(Object.getPrototypeOf(real)),real,{ino:real.ino+1})
  }}
  await refuses(()=>loadDesktopAuth({file,fs:swapped,createTransport(){throw Error('called')}}),authMessages.file,{home:d})
  const growing={...fs,readSync(fd,buf,offset,length){
    buf.fill(0x61,offset,offset+length)
    return length
  }}
  await refuses(()=>loadDesktopAuth({file,fs:growing,createTransport(){throw Error('called')}}),authMessages.file,{home:d})
  const raw=(code)=>{const e=new Error(code+': failed '+file+' '+canary);e.code=code;e.path=file;return e}
  let closed=0
  const busted={...fs,
    fstatSync(){throw raw('EIO')},
    closeSync(fd){closed++;return fs.closeSync(fd)},
  }
  await refuses(()=>loadDesktopAuth({file,fs:busted}),authMessages.unreadable,{home:d})
  assert.equal(closed,1)
  const denied={...fs,lstatSync(){throw raw('EACCES')}}
  await refuses(()=>loadDesktopAuth({file,fs:denied}),authMessages.unreadable,{home:d})
  const vanished={...fs,openSync(){throw raw('ENOENT')}}
  let imported=false
  await refuses(()=>loadDesktopAuth({file,fs:vanished,importMail:async()=>{imported=true;throw Error('imported')}}),authMessages.unreadable,{home:d})
  assert.equal(imported,false)
})

test('local-auth: Windows refuses a link, another owner, or broad access and warns on the rest',async t=>{
  const d=await dir(t)
  const file=join(d,'local-auth.json')
  writePrivate(file,JSON.stringify(sample()),0o666)
  const clean={link:false,ownerOk:true,everyone:0,capability:0,builtin:0,account:0,other:0}
  const transport=()=>({async verify(){},async sendMail(){}})
  const warns=[]
  const ok=await loadDesktopAuth({
    file,platform:'win32',warn:w=>warns.push(w),windowsCheck:()=>clean,createTransport:transport,
  })
  assert.equal(ok.email,true)
  assert.deepEqual(warns,[])
  const noted=[]
  const mixed={...clean,builtin:2,other:1}
  const still=await loadDesktopAuth({
    file,platform:'win32',warn:w=>noted.push(w),windowsCheck:()=>mixed,createTransport:transport,
  })
  assert.equal(still.email,true)
  assert.deepEqual(noted,authFileWarnings(mixed))
  assert.match(noted[0],/2 other built-in group entries, 1 other entry/)
  for(const w of noted)assert.ok(!w.includes(d)&&!w.includes(canary)&&!/S-1-/.test(w))
  const refused=[
    [{...clean,link:true},authMessages.file],
    [{...clean,ownerOk:false},authMessages.access],
    [{...clean,everyone:1},authMessages.access],
    [{...clean,account:1},authMessages.access],
    [{...clean,capability:1},authMessages.access],
  ]
  for(const [report,message] of refused){
    assert.equal(windowsAuthRefusal(report),message)
    let called=false
    await refuses(()=>loadDesktopAuth({
      file,platform:'win32',windowsCheck:()=>report,createTransport(){called=true;return transport()},
    }),message,{home:d})
    assert.equal(called,false)
  }
  const failed=[]
  await loadDesktopAuth({
    file,platform:'win32',warn:w=>failed.push(w),
    windowsCheck(){throw Error('S-1-5-21-100 '+d+' '+canary)},
    createTransport:transport,
  })
  assert.deepEqual(failed,['Warning: could not check the permissions on local-auth.json.'])
})

test('local-auth: the Windows helper only reports counts and the desktop wires the file',()=>{
  const ps=fs.readFileSync(fileURLToPath(new URL('./local-auth.ps1',import.meta.url)),'utf8')
  const mjs=fs.readFileSync(fileURLToPath(new URL('./local-auth.mjs',import.meta.url)),'utf8')
  const desktop=fs.readFileSync(fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'utf8')
  const doc=fs.readFileSync(fileURLToPath(new URL('../DESKTOP.md',import.meta.url)),'utf8')
  assert.match(ps,/\$env:KITCHEN_AUTH_FILE/)
  assert.doesNotMatch(ps,/SetAccessControl|Set-Acl|icacls|AddAccessRule|SetOwner/i)
  const out=ps.slice(ps.indexOf('[pscustomobject]'))
  assert.doesNotMatch(out,/IdentityReference|\$v\b|FullName|\$env:/)
  assert.match(out,/ownerOk = \(\$owner -eq \$me\.Value -or \$owner -eq \$admins\.Value\)/)
  assert.doesNotMatch(out,/= \$owner\b|= \$me\b/)
  assert.match(mjs,/O_RDONLY\|noFollow\|noBlock/)
  assert.match(mjs,/await import\('nodemailer'\)/)
  assert.doesNotMatch(mjs,/^import nodemailer|from 'nodemailer'/m)
  assert.match(mjs,/requireTLS:true/)
  assert.match(mjs,/rejectUnauthorized:true/)
  assert.match(mjs,/disableFileAccess:true/)
  assert.match(mjs,/disableUrlAccess:true/)
  assert.doesNotMatch(mjs,/unlinkSync|rmSync|truncateSync|writeFileSync/)
  assert.match(desktop,/loadDesktopAuth\(\{file:join\(folder,'local-auth\.json'\),review:!!build\?\.review\}\)/)
  assert.match(desktop,/startupLines\(\{email:auth\.email,origin,phone\}\)/)
  assert.match(desktop,/^ensurePilotFolder\(directory\)$/m)
  assert.doesNotMatch(desktop,/unlinkSync|rmSync|truncateSync/)
  assert.match(doc,/local-auth\.json/)
  assert.match(doc,/does not read `local-auth\.json` at all/)
  assert.match(doc,/does not delete `pilot\.sqlite`/)
  assert.match(doc,/example\.invalid/)
  assert.doesNotMatch(doc,/@[a-z0-9.-]+\.(com|net|org)\b/i)
})

test('local-auth: the real Windows helper accepts a user-only file and refuses Everyone',{skip:process.platform==='win32'?false:'needs Windows',timeout:30000},async()=>{
  const d=await mkdtemp(join(tmpdir(),'kitchen-local-auth-win-'))
  const text=JSON.stringify(sample())
  const transport=()=>({async verify(){},async sendMail(){}})
  try{
    const locked=join(d,'private.json')
    const shared=join(d,'shared.json')
    fs.writeFileSync(locked,text)
    fs.writeFileSync(shared,text)
    lockDown(locked,false)
    lockDown(shared,false)
    const report=windowsAuthReport(locked)
    assert.equal(report.link,false)
    assert.equal(report.ownerOk,true)
    assert.equal(report.everyone,0)
    assert.equal(report.account,0)
    assert.equal(report.capability,0)
    assert.equal(readAuthFile(locked).toString('utf8'),text)
    const auth=await loadDesktopAuth({file:locked,createTransport:transport})
    assert.equal(auth.email,true)
    grantEveryoneRead(shared)
    const opened=windowsAuthReport(shared)
    assert.ok(opened.everyone>0)
    let called=false
    await refuses(()=>loadDesktopAuth({
      file:shared,createTransport(){called=true;return transport()},
    }),authMessages.access,{home:d})
    assert.equal(called,false)
  }finally{
    await rm(d,{recursive:true,force:true})
  }
})

function pilotFolder(home,name){
  const base=process.platform==='win32'?home:join(home,'.local','share')
  return join(base,'FarmKitchen',name)
}
function stopDesktop(child){
  if(child.exitCode!==null||child.signalCode!==null)return
  if(process.platform==='win32'){
    spawnSync(join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true})
  }else child.kill()
}
async function releaseDesktop(child,exit){
  if(!child)return
  stopDesktop(child)
  if(exit)await Promise.race([exit,new Promise(ok=>setTimeout(ok,5000))])
  child.stdout.destroy()
  child.stderr.destroy()
  child.unref()
}
function runDesktop(t,home,extra={}){
  const env={...process.env,HOME:home,LOCALAPPDATA:home,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid',KITCHEN_PILOT_ORIGIN:'',...extra}
  const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'--pilot'],{env})
  let stdout='',stderr=''
  child.stdout.on('data',s=>stdout+=s)
  child.stderr.on('data',s=>stderr+=s)
  const exit=once(child,'exit')
  const release=()=>releaseDesktop(child,exit)
  t.after(release)
  return {child,exit,release,out:()=>stdout,err:()=>stderr,text:()=>stdout+stderr}
}

test('local-auth: a review build ignores the preview file and keeps the console PIN',{timeout:25000},async t=>{
  // after hooks run in registration order and stop at the first throw. Register
  // the process stop before dir()'s delete, or a locked pilot.sqlite fails the
  // delete and the desktop process keeps the runner alive.
  let release=async()=>{}
  t.after(()=>release())
  const home=await dir(t)
  const folder=pilotFolder(home,previewFolder)
  const body=JSON.stringify({
    from:'kitchen@example.invalid',
    users:[{id:'owner',name:'Owner',email:member}],
    smtp:{host:'smtp.example.invalid',auth:{user:'kitchen@example.invalid',pass:canary}},
  })
  writePrivate(join(folder,'local-auth.json'),body)
  const p=runDesktop(t,home,{KITCHEN_LIVE_BUILD:JSON.stringify({sha:'c'.repeat(40),review:true})})
  release=p.release
  try{
  for(let i=0;i<200&&p.child.exitCode===null&&!/Ctrl\+C/.test(p.out());i++)await new Promise(ok=>setTimeout(ok,35))
  assert.match(p.out(),/No email is sent/,p.text())
  assert.match(p.out(),/Sign in as owner@example\.invalid and read the PIN here\./)
  assert.doesNotMatch(p.text(),/Email sign-in is enabled/)
  assert.ok(!p.text().includes(canary)&&!p.text().includes(member)&&!p.text().includes(home),p.text())
  const origin=loopbackOrigin
  const email='owner@example.invalid'
  const res=await fetch(origin+'/pin',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({email})})
  assert.equal(res.status,202)
  await res.body?.cancel()
  for(let i=0;i<200&&p.child.exitCode===null&&!/PIN \d{6}/.test(p.out());i++)await new Promise(ok=>setTimeout(ok,35))
  const code=p.out().match(/PIN (\d{6})/)
  assert.ok(code,p.text().replace(/PIN \d+/g,'PIN ******'))
  assert.ok(p.out().includes('Local sign-in for '+email+'   PIN '+code[1]))
  assert.doesNotMatch(p.err(),/PIN \d|canary|member@/)
  }finally{await release()}
})

test('local-auth: a bad file refuses to start and leaves pilot.sqlite unchanged',{timeout:20000},async t=>{
  const home=await dir(t)
  const folder=pilotFolder(home,'DesktopPilot-v3')
  writePrivate(join(folder,'local-auth.json'),JSON.stringify({
    from:'Farm Kitchen <kitchen@example.invalid>',
    users:[{id:'owner',name:'Owner',email:member}],
    smtp:{host:'smtp.example.invalid',pass:canary},
  }))
  const marker='keep-sqlite-v1\n'
  fs.writeFileSync(join(folder,'pilot.sqlite'),marker)
  const p=runDesktop(t,home)
  const finished=await Promise.race([
    p.exit.then(([code,signal])=>({done:true,code,signal})),
    new Promise(ok=>setTimeout(()=>ok({done:false}),8000)),
  ])
  assert.equal(finished.done,true,p.text())
  assert.equal(finished.signal,null)
  assert.equal(finished.code,1)
  assert.equal(p.err().trim(),authMessages.invalid)
  assert.equal(p.out(),'')
  assert.equal(fs.readFileSync(join(folder,'pilot.sqlite'),'utf8'),marker)
  assert.ok(!p.text().includes(canary)&&!p.text().includes(member)&&!p.text().includes(home))
  assert.equal(typeof readAuthFile,'function')
})
