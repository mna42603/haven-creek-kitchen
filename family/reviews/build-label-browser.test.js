import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {kitchen} from '../server.js'
import {skip} from './browser-fixture.js'

// Live pilot (#96): the running build shows in the footer and the More menu, under the page's CSP.
test('the live pilot build label shows the short SHA and PR number without inline styles',{skip},async t=>{
  const {createRequire}=await import('node:module')
  const {chromium}=createRequire(import.meta.url)('playwright-core')
  const inbox=new Map()
  const {createServer}=await import('node:net')
  const reserve=createServer().listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const {port}=reserve.address()
  await new Promise(ok=>reserve.close(ok))
  const origin='http://127.0.0.1:'+port
  const dir=await mkdtemp(join(tmpdir(),'kitchen-build-'))
  const server=kitchen({origin,database:join(dir,'t.db'),send:(e,c)=>inbox.set(e,c),
    users:[{id:'cook',name:'Cook',email:'cook@example.invalid'}],groups:[{id:'g',name:'G',members:['cook']}],
    build:{sha:'0123456',pr:96}})
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
  t.after(async()=>{await browser.close();await new Promise(ok=>{server.close(ok);server.closeAllConnections()});await rm(dir,{recursive:true,force:true})})
  const errors=[]
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(/Content Security Policy|Refused/i.test(m.text()))errors.push(m.text())})
  const request=page.context().request
  const email='cook@example.invalid'
  for(const path of ['/pin','/verify'])
    assert.ok((await request.post(origin+path,{headers:{Origin:origin},data:{email,code:inbox.get(email)}})).ok())
  for(const path of ['/','/scan.html'])
  {
    await page.goto(origin+path)
    const tags=page.locator('.build-tag')
    await tags.first().waitFor({state:'attached'})
    assert.ok(await tags.count()>=1)
    for(const text of await tags.allTextContents())assert.equal(text,'Build 0123456 · PR #96')
    assert.equal(await page.locator('.build-tag[style]').count(),0,'no inline styles')
    assert.equal(await page.locator('.nav-more-panel .build-tag').count(),1,path+': in the More menu')
    await page.locator('.nav-more summary').first().click()
    assert.ok(await page.locator('.nav-more-panel .build-tag').isVisible(),path+': visible when More opens')
  }
  assert.deepEqual(errors,[])
})

test('a review build is marked as unreviewed in the More menu',{skip},async t=>{
  const {createRequire}=await import('node:module')
  const {chromium}=createRequire(import.meta.url)('playwright-core')
  const inbox=new Map()
  const {createServer}=await import('node:net')
  const reserve=createServer().listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const {port}=reserve.address()
  await new Promise(ok=>reserve.close(ok))
  const origin='http://127.0.0.1:'+port
  const dir=await mkdtemp(join(tmpdir(),'kitchen-build-'))
  const server=kitchen({origin,database:join(dir,'t.db'),send:(e,c)=>inbox.set(e,c),
    users:[{id:'cook',name:'Cook',email:'cook@example.invalid'}],groups:[{id:'g',name:'G',members:['cook']}],
    build:{sha:'0123456',pr:97,review:true}})
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
  t.after(async()=>{await browser.close();await new Promise(ok=>{server.close(ok);server.closeAllConnections()});await rm(dir,{recursive:true,force:true})})
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  const email='cook@example.invalid'
  for(const path of ['/pin','/verify'])
    assert.ok((await page.context().request.post(origin+path,{headers:{Origin:origin},data:{email,code:inbox.get(email)}})).ok())
  await page.goto(origin+'/')
  const tag=page.locator('.nav-more-panel .build-tag')
  await tag.waitFor({state:'attached'})
  assert.equal(await tag.textContent(),'Review build (unreviewed) 0123456 · PR #97')
  assert.equal(await tag.getAttribute('class'),'build-tag review-build')
  assert.equal(await page.locator('.build-tag[style]').count(),0)
})
