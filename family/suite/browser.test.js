import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {kitchen} from '../server.js'

const require=createRequire(import.meta.url)
let chromium
try{({chromium}=require('playwright-core'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}
const skip=!chromium?'Supply playwright-core via NODE_PATH':
  !existsSync(process.env.CHROME_PATH||'') && !existsSync('/usr/bin/google-chrome')?'Chrome is required':false

let starting=Promise.resolve()
function serialize(task){
  const run=starting.then(task,task)
  starting=run.catch(()=>{})
  return run
}

const SUITE={
  enabled:true,homeHref:'/',basePath:'/',
  apps:[
    {id:'pantry',label:'Pantry',href:'/pantry/'},
    {id:'garden',label:'Garden',href:'/garden/'},
    {id:'haven-view',label:'Haven View',href:'/haven-view/'}
  ]
}

async function withKitchen(t,suite){
  return serialize(async()=>{
  const root=await mkdtemp(join(tmpdir(),'suite-ui-'))
  const inbox=new Map()
  const users=['cook','guest'].map(id=>({id,name:id,email:id+'@example.invalid',admin:id==='cook'}))
  const {createServer}=await import('node:http')
  const reserve=createServer()
  reserve.listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const {port}=reserve.address()
  await new Promise(resolve=>reserve.close(resolve))
  const origin='http://127.0.0.1:'+port
  const app=kitchen({
    origin,database:join(root,'live.db'),
    send:(email,pin)=>inbox.set(email,pin),users,
    groups:[{id:'one',name:'One',members:['cook','guest']}],
    suite
  })
  app.listen(port,'127.0.0.1')
  await once(app,'listening')
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome'})
  t.after(async()=>{
    await browser.close()
    await new Promise(resolve=>{app.close(resolve);app.closeAllConnections()})
    await rm(root,{recursive:true,force:true})
  })
  async function login(width,height){
    const page=await browser.newPage({viewport:{width,height}})
    page.setDefaultTimeout(8000)
    const email='cook@example.invalid'
    const request=page.context().request
    await request.post(origin+'/pin',{headers:{Origin:origin},data:{email}})
    const verified=await request.post(origin+'/verify',{headers:{Origin:origin},data:{email,code:inbox.get(email)}})
    if(!verified.ok())throw Error('verify failed '+verified.status()+' '+await verified.text()+' pin='+inbox.get(email))
    await page.goto(origin+'/')
    return page
  }
  return {login,origin,browser}
  })
}

async function noOverflow(page){
  const size=await page.evaluate(()=>{
    const rail=document.querySelector('.suite-rail')
    const suiteNodes=[...document.querySelectorAll('[data-suite] .suite-rail, [data-suite] .suite-rail *')]
    const sticking=suiteNodes.filter(node=>{
      const box=node.getBoundingClientRect()
      return box.width>0 && (box.right>innerWidth+1 || box.left<-1)
    }).map(node=>node.className||node.tagName)
    return {railScroll:rail.scrollWidth,railClient:rail.clientWidth,sticking,inner:innerWidth}
  })
  assert.equal(size.railScroll<=size.railClient+1,true,JSON.stringify(size))
  assert.deepEqual(size.sticking,[])
}

async function tapTargets(page){
  const boxes=await page.locator('[data-suite] .suite-home, [data-suite] .suite-apps summary, [data-suite] .suite-app-links a').evaluateAll(nodes=>
    nodes.filter(node=>node.offsetParent!==null).map(node=>{
      const box=node.getBoundingClientRect()
      return {h:box.height,w:box.width}
    })
  )
  for(const box of boxes)assert.ok(box.h>=44,JSON.stringify(box))
}

test('standalone Kitchen pages stay free of the suite rail',{skip},async t=>{
  const {login}=await withKitchen(t)
  const page=await login(1280,800)
  assert.equal(await page.locator('[data-suite]').count(),0)
  assert.equal(await page.locator('.suite-rail').count(),0)
  assert.equal(await page.locator('link[href*="suite-rail.css"]').count(),0)
  await page.goto(page.url().split('?')[0]+'?suite=1')
  assert.equal(await page.locator('.suite-rail').count(),0)
})

test('suite rail fits required viewports at 100% and 200% text',{skip},async t=>{
  const {login}=await withKitchen(t,SUITE)
  const page=await login(1280,800)
  for(const width of [1280,1024,768,390,360,320]){
    for(const scale of [1,2]){
      await page.setViewportSize({width,height:width<500?720:800})
      await page.evaluate(size=>{document.documentElement.style.fontSize=size},scale===2?'200%':'')
      await page.locator('.suite-rail').waitFor()
      await noOverflow(page)
      await tapTargets(page)
      assert.equal(await page.locator('.farm-masthead').count(),1)
      assert.equal(await page.locator('nav[aria-label="Kitchen"]').count(),1)
      assert.equal(await page.locator('.suite-rail').count(),1)
      if(width<=390){
        assert.equal(await page.locator('.suite-apps').isVisible(),true)
        assert.equal(await page.locator('.suite-app-links').isVisible(),false)
      }
    }
  }
})

test('keyboard skip link, rail, Apps disclosure and Escape',{skip},async t=>{
  const {login}=await withKitchen(t,SUITE)
  const page=await login(390,720)
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(()=>document.activeElement?.className.includes('suite-skip')),true)
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>document.activeElement?.id==='kitchen-content'||location.hash==='#kitchen-content')
  assert.equal(await page.evaluate(()=>document.getElementById('kitchen-content')!==null),true)
  await page.goto(page.url().split('#')[0])
  await page.locator('.suite-home').focus()
  assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('suite-home')),true)
  const apps=page.locator('.suite-apps summary')
  await apps.focus()
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('.suite-apps').evaluate(node=>node.open),true)
  assert.equal(await page.locator('.suite-apps [aria-current="page"]').count(),1)
  assert.match(await page.locator('.suite-apps').innerText(),/✓/)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.suite-apps').evaluate(node=>node.open),false)
  assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'SUMMARY')
})

test('status card renders approved states without leaking management data on shared view',{skip},async t=>{
  const {browser,origin}=await withKitchen(t,SUITE)
  const page=await browser.newPage({viewport:{width:390,height:844}})
  const css=await readFile(new URL('./suite-card.css',import.meta.url),'utf8')
  const js=await readFile(new URL('./suite-card.js',import.meta.url),'utf8')
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="card"></div></body></html>')
  await page.addStyleTag({content:css})
  await page.addScriptTag({content:js})
  const payload={
    contractVersion:1,
    app:{id:'kitchen',name:'Kitchen',href:'/'},
    generatedAt:'2026-12-19T18:00:00.000Z',
    freshUntil:'2026-12-19T18:05:00.000Z',
    meal:{day:'2026-12-19',dinner:{title:'Classic Pot Roast with Carrots and Onions',serves:6},state:'planned'},
    service:{health:'ok',version:'1'},
    grocery:{needed:6},
    scans:{counts:{waiting:4,active:1,readyForReview:1,completed:12},activeStage:'reading_pages',activeStageLabel:'Reading handwriting',readerOnline:true},
    actions:[{id:'add-recipe',label:'Add Recipe',href:'/scan.html'},{id:'review',label:'Review 1 recipe',href:'/review.html'},{id:'open',label:'Open Kitchen',href:'/'}]
  }
  const render=async input=>page.evaluate(data=>SuiteCard.render(document.getElementById('card'),data),input)
  await render({payload,view:'management',now:Date.parse('2026-12-19T18:01:00Z')})
  assert.match(await page.locator('#card').innerText(),/Reading recipes/)
  assert.match(await page.locator('#card').innerText(),/Reading handwriting/)
  await render({payload:{...payload,scans:{...payload.scans,readerOnline:false,counts:{...payload.scans.counts,active:0,waiting:2}}},view:'management',now:Date.parse('2026-12-19T18:01:00Z')})
  assert.match(await page.locator('#card').innerText(),/Scanner offline/)
  assert.match(await page.locator('#card').innerText(),/Photos are saved/)
  await render({payload:{...payload,scans:{counts:{waiting:0,active:0,readyForReview:0,completed:12},activeStage:null,activeStageLabel:null,readerOnline:true}},view:'management',now:Date.parse('2026-12-19T18:01:00Z')})
  assert.match(await page.locator('#card').innerText(),/Up to date/)
  await render({payload,view:'management',now:Date.parse('2026-12-19T18:40:00Z')})
  assert.match(await page.locator('#card').innerText(),/Updated 40 min ago/)
  await render({reachable:false,lastKnown:payload,now:Date.parse('2026-12-19T18:01:00Z')})
  assert.match(await page.locator('#card').innerText(),/Can't reach Kitchen/)
  assert.match(await page.locator('#card').innerText(),/Last known/)
  await render({signedIn:false})
  assert.match(await page.locator('#card').innerText(),/Sign in to see Kitchen/)
  assert.equal((await page.locator('#card').innerText()).includes('grocery'),false)
  await render({disabled:true})
  assert.equal(await page.locator('#card').isHidden(),true)
  await render({payload:{contractVersion:1,app:payload.app,generatedAt:payload.generatedAt,freshUntil:payload.freshUntil,meal:payload.meal},view:'shared',now:Date.parse('2026-12-19T18:01:00Z')})
  const shared=await page.locator('#card').innerText()
  assert.match(shared,/Classic Pot Roast/)
  assert.equal(shared.includes('grocery'),false)
  assert.equal(shared.includes('Reading'),false)
  await page.close()
})
