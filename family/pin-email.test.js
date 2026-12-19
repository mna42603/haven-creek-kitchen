import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {request} from 'node:http'
import {kitchen} from './server.js'
import {detectWebmail, emailDomain, inboxAction, openDetectedWebmail} from './webmail.js'
import {escapeHtml, pinMail} from './pin-mail.js'
import {bindLogin, showInboxLink} from './login.js'

const root=join(dirname(fileURLToPath(import.meta.url)),'..')
const loginHtml=readFileSync(new URL('./login.html',import.meta.url),'utf8')
const loginJs=readFileSync(new URL('./login.js',import.meta.url),'utf8')
const serverJs=readFileSync(new URL('./server.js',import.meta.url),'utf8')

const known=[
  ['gmail.com','https://mail.google.com','Open Gmail'],
  ['googlemail.com','https://mail.google.com','Open Gmail'],
  ['outlook.com','https://outlook.live.com','Open Outlook'],
  ['hotmail.com','https://outlook.live.com','Open Outlook'],
  ['live.com','https://outlook.live.com','Open Outlook'],
  ['msn.com','https://outlook.live.com','Open Outlook'],
  ['yahoo.com','https://mail.yahoo.com','Open Yahoo Mail'],
  ['ymail.com','https://mail.yahoo.com','Open Yahoo Mail'],
  ['rocketmail.com','https://mail.yahoo.com','Open Yahoo Mail'],
  ['yahoo.co.uk','https://mail.yahoo.com','Open Yahoo Mail'],
  ['yahoo.co.jp','https://mail.yahoo.com','Open Yahoo Mail'],
  ['icloud.com','https://www.icloud.com/mail','Open iCloud Mail'],
  ['me.com','https://www.icloud.com/mail','Open iCloud Mail'],
  ['mac.com','https://www.icloud.com/mail','Open iCloud Mail'],
  ['proton.me','https://mail.proton.me','Open Proton Mail'],
  ['protonmail.com','https://mail.proton.me','Open Proton Mail'],
  ['pm.me','https://mail.proton.me','Open Proton Mail'],
  ['fastmail.com','https://app.fastmail.com','Open Fastmail'],
  ['fastmail.fm','https://app.fastmail.com','Open Fastmail']
]

function fakeLogin(){
  const pinParent={hidden:true}
  return {
    form:{onsubmit:null},
    email:{value:'',readOnly:false},
    pin:{value:'',required:false,parentElement:pinParent,focus(){this.focused=true}},
    statusLine:{textContent:''},
    submit:{disabled:false,textContent:'Send my PIN'},
    again:{hidden:true,onclick:null},
    openMail:{hidden:true},
    openMailLink:{href:'mailto:',target:'',rel:'',textContent:'Open your email'}
  }
}

async function submitPin(ui,extra={}){
  const opened=[]
  const calls=[]
  bindLogin({
    ...ui,
    fetchImpl:async (path,opts)=>{
      calls.push({path,body:JSON.parse(opts.body),openedBeforeFetch:opened.length})
      return extra.response||{ok:true,status:202}
    },
    openWindow:(url,target,features)=>{
      opened.push({url,target,features})
      if(extra.openThrows)throw Error('blocked')
      if(extra.openNull)return null
      return {closed:false}
    },
    reload(){ui.reloaded=true},
    replace(url){ui.replaced=url},
    BroadcastChannelImpl:null
  })
  await ui.form.onsubmit({preventDefault(){}})
  return {opened,calls}
}

function freePort(){
  return new Promise((resolve,reject)=>{
    const server=createServer()
    server.on('error',reject)
    server.listen(0,'127.0.0.1',()=>{
      const {port}=server.address()
      server.close(()=>resolve(port))
    })
  })
}

function http(port,path,body,host='kitchen.example.invalid'){
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,method:body?'POST':'GET',headers:{
      Host:host,Origin:'https://'+host,'Content-Type':'application/json'
    }},res=>{
      let data=''
      res.setEncoding('utf8')
      res.on('data',chunk=>data+=chunk)
      res.on('end',()=>resolve({status:res.statusCode,data,type:res.headers['content-type'],csp:res.headers['content-security-policy']}))
    })
    req.on('error',reject)
    req.end(body?JSON.stringify(body):undefined)
  })
}

test('webmail detection covers required domains, case, whitespace, and unknown fallback',()=>{
  for(const [domain,url,label] of known){
    const email='  Cook@'+domain.toUpperCase()+'  '
    const provider=detectWebmail(email)
    assert.equal(provider.url,url,domain)
    assert.equal(provider.label,label,domain)
    assert.deepEqual(inboxAction(email),{href:url,label,webmail:true,provider:provider.id})
  }
  assert.equal(emailDomain('  Pat@Example.INVALID '),'example.invalid')
  assert.deepEqual(inboxAction('pat@example.invalid'),{
    href:'mailto:pat@example.invalid',label:'Open your email',webmail:false,provider:null
  })
  assert.equal(detectWebmail('cook@gmail.com.example.invalid'),null)
  assert.equal(detectWebmail('cook@notgmail.com'),null)
  for(const bad of ['', '   ', 'not-an-email', '@gmail.com', 'cook@', null, undefined, 12]){
    assert.equal(detectWebmail(bad),null)
    assert.equal(inboxAction(bad).href,'mailto:')
    assert.equal(inboxAction(bad).label,'Open your email')
  }
})

test('openDetectedWebmail uses a new tab only for known providers and survives a blocked popup',()=>{
  const calls=[]
  const open=(url,target,features)=>{calls.push({url,target,features});return {ok:true}}
  assert.deepEqual(openDetectedWebmail('  Pat@Gmail.COM ',open),{ok:true})
  assert.deepEqual(calls,[{url:'https://mail.google.com',target:'_blank',features:'noopener,noreferrer'}])
  calls.length=0
  assert.equal(openDetectedWebmail('pat@example.invalid',open),null)
  assert.equal(openDetectedWebmail('',open),null)
  assert.deepEqual(calls,[])
  assert.equal(openDetectedWebmail('pat@outlook.com',()=>null),null)
  assert.equal(openDetectedWebmail('pat@outlook.com',()=>{throw Error('blocked')}),null)
})

test('login page markup stays CSP-safe and exposes a warm inbox link',()=>{
  assert.match(loginHtml,/<script type="module" src="\/family\/login.js"><\/script>/)
  assert.equal(/on(click|submit|load)=/i.test(loginHtml),false)
  assert.equal(loginHtml.includes('<script>'),false)
  assert.match(loginHtml,/id="open-mail"/)
  assert.match(loginHtml,/id="open-mail-link"/)
  assert.match(loginHtml,/target="_blank"/)
  assert.match(loginHtml,/rel="noopener noreferrer"/)
  assert.match(loginHtml,/Open your email/)
  assert.match(loginHtml,/Email me a code/)
  assert.match(loginHtml,/Text me a code/)
  assert.equal(loginHtml.includes('innerHTML'),false)
  assert.equal(loginJs.includes('innerHTML'),false)
  assert.match(loginJs,/openDetectedWebmail\(email\.value,open\)/)
  assert.match(loginJs,/from '\.\/webmail\.js'/)
  assert.match(serverJs,/path==='\/family\/webmail\.js'/)
  assert.match(serverJs,/script-src|default-src 'self'/)
})

test('PIN request opens detected webmail from the submit gesture and shows the inbox link',async()=>{
  const ui=fakeLogin()
  ui.email.value='  Cook@Gmail.COM '
  const {opened,calls}=await submitPin(ui)
  assert.deepEqual(opened,[{url:'https://mail.google.com',target:'_blank',features:'noopener,noreferrer'}])
  assert.equal(calls[0].path,'/pin')
  assert.equal(calls[0].openedBeforeFetch,1)
  assert.equal(ui.openMail.hidden,false)
  assert.equal(ui.openMailLink.href,'https://mail.google.com')
  assert.equal(ui.openMailLink.target,'_blank')
  assert.equal(ui.openMailLink.rel,'noopener noreferrer')
  assert.equal(ui.openMailLink.textContent,'Open Gmail')
  assert.equal(ui.pin.required,true)
  assert.equal(ui.submit.textContent,'Open my kitchen')
})

test('custom domains keep the PIN flow and use a mailto inbox fallback',async()=>{
  const ui=fakeLogin()
  ui.email.value=' cook@example.invalid '
  const {opened}=await submitPin(ui)
  assert.deepEqual(opened,[])
  assert.equal(ui.openMail.hidden,false)
  assert.equal(ui.openMailLink.href,'mailto:cook@example.invalid')
  assert.equal(ui.openMailLink.textContent,'Open your email')
  assert.equal(ui.openMailLink.target,'_blank')
  assert.equal(ui.openMailLink.rel,'noopener noreferrer')
})

test('blocked or missing popups still complete the PIN request',async()=>{
  for(const extra of [{openNull:true},{openThrows:true}]){
    const ui=fakeLogin()
    ui.email.value='cook@proton.me'
    const {opened,calls}=await submitPin(ui,extra)
    assert.equal(opened[0].url,'https://mail.proton.me')
    assert.equal(calls.length,1)
    assert.equal(ui.openMailLink.textContent,'Open Proton Mail')
    assert.match(ui.statusLine.textContent,/PIN|code/)
  }
})

test('verify submit does not open webmail again',async()=>{
  const ui=fakeLogin()
  ui.email.value='cook@gmail.com'
  await submitPin(ui)
  ui.pin.required=true
  ui.pin.value='123456'
  const opened=[]
  bindLogin({
    ...ui,
    fetchImpl:async()=>({ok:true,status:200}),
    openWindow:(...args)=>{opened.push(args);return {}},
    reload(){},
    replace(url){ui.replaced=url},
    BroadcastChannelImpl:null
  })
  await ui.form.onsubmit({preventDefault(){}})
  assert.deepEqual(opened,[])
  assert.equal(ui.replaced,'/')
})

test('showInboxLink writes labels as text and never interpolates markup',()=>{
  const openMail={hidden:true}
  const openMailLink={href:'',target:'',rel:'',textContent:''}
  showInboxLink('"><script>alert(1)</script>@gmail.com',openMail,openMailLink)
  assert.equal(openMailLink.textContent,'Open Gmail')
  assert.equal(openMailLink.href,'https://mail.google.com')
  showInboxLink('cook+tag@example.invalid',openMail,openMailLink)
  assert.equal(openMailLink.textContent,'Open your email')
  assert.equal(openMailLink.href,'mailto:cook%2Btag@example.invalid')
})

test('PIN email keeps the plain-text contract and renders escaped warm HTML',()=>{
  const mail=pinMail('246810')
  assert.equal(mail.subject,'Your Farm Kitchen sign-in code')
  assert.equal(mail.text,'Your Haven Creek Farm Kitchen PIN is 246810. It expires in 10 minutes and works once. Never share this code. If you did not request it, ignore this email.')
  assert.match(mail.html,/Haven Creek Farm Kitchen/)
  assert.match(mail.html,/246810/)
  assert.match(mail.html,/expires in 10 minutes/)
  assert.match(mail.html,/works once/)
  assert.match(mail.html,/Never share this code/)
  assert.match(mail.html,/role="presentation"/)
  assert.match(mail.html,/letter-spacing/)
  assert.equal(mail.html.includes('<script'),false)
  assert.equal(/https?:\/\//.test(mail.html),false)
  assert.equal(mail.html.includes('ts.net'),false)
  const injected=pinMail('12<script>alert(1)</script>&"\'')
  assert.equal(injected.html.includes('<script>alert(1)</script>'),false)
  assert.match(injected.html,/12&lt;script&gt;alert\(1\)&lt;\/script&gt;&amp;&quot;&#39;/)
  assert.equal(escapeHtml('<&>"\''),'&lt;&amp;&gt;&quot;&#39;')
  assert.match(injected.text,/PIN is 12<script>/)
})

test('unauthenticated sign-in can load login.js and webmail.js under the existing CSP',async t=>{
  const users=[{id:'one',name:'One',email:'one@example.invalid',admin:true}]
  const app=kitchen({origin:'https://kitchen.example.invalid',users,groups:[{id:'home',name:'House',members:['one']}],database:':memory:',send(){}})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  const port=app.address().port
  const page=await http(port,'/')
  assert.equal(page.status,200)
  assert.match(page.data,/\/family\/login\.js/)
  assert.match(page.csp,/default-src 'self'/)
  assert.equal(page.csp.includes('unsafe-inline')&&page.csp.includes("style-src 'self' 'unsafe-inline'"),true)
  assert.equal((await http(port,'/family/login.js')).status,200)
  const helper=await http(port,'/family/webmail.js')
  assert.equal(helper.status,200)
  assert.match(helper.type,/javascript/)
  assert.match(helper.data,/detectWebmail/)
})

test('start.js log transport records plain text and HTML PIN mail',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kitchen-pin-mail-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const data=join(dir,'data')
  mkdirSync(data,{recursive:true,mode:0o700})
  const port=await freePort()
  const mail=join(dir,'mail.log')
  const configPath=join(dir,'kitchen.json')
  writeFileSync(configPath,JSON.stringify({
    origin:'https://kitchen.example.invalid',
    database:join(data,'kitchen.sqlite'),
    port,
    from:'Farm Kitchen <kitchen@example.invalid>',
    replyTo:'owner@example.invalid',
    smtp:{transport:'log',file:mail},
    users:[{id:'a',name:'Member A',email:'a@example.invalid',admin:true}],
    groups:[{id:'house1',name:'Household 1',members:['a']}]
  }),{mode:0o600})
  const child=spawn(process.execPath,['family/start.js'],{
    cwd:root,
    env:{...process.env,KITCHEN_CONFIG:configPath,KITCHEN_BIND:'127.0.0.1',KITCHEN_IMAGE_REV:'pin-mail',NODE_ENV:'test'},
    stdio:['ignore','pipe','pipe']
  })
  let logs=''
  child.stdout.on('data',buf=>{logs+=buf})
  child.stderr.on('data',buf=>{logs+=buf})
  t.after(()=>{if(child.exitCode==null)child.kill('SIGTERM')})
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('start.js did not listen\n'+logs)),15000)
    const check=()=>{
      if(logs.includes('kitchen-listening')){clearTimeout(timer);resolve()}
      else if(child.exitCode!=null){clearTimeout(timer);reject(Error('start.js exited\n'+logs))}
    }
    child.stdout.on('data',check)
    child.stderr.on('data',check)
    child.on('exit',check)
    check()
  })
  assert.equal((await http(port,'/pin',{email:'a@example.invalid'})).status,202)
  let row
  for(let i=0;i<50;i++){
    if(existsSync(mail)){
      row=readFileSync(mail,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(item=>item.to==='a@example.invalid')
      if(row?.text)break
    }
    await new Promise(resolve=>setTimeout(resolve,20))
  }
  const code=row?.text?.match(/PIN is (\d{6})/)?.[1]
  assert.match(code,/^\d{6}$/)
  assert.equal(row.subject,'Your Farm Kitchen sign-in code')
  assert.equal(row.text,pinMail(code).text)
  assert.equal(row.html,pinMail(code).html)
  assert.match(row.html,/Haven Creek Farm Kitchen/)
  child.kill('SIGTERM')
})
