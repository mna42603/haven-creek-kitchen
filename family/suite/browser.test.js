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
  for(const [width,height] of [[1280,800],[1024,768],[768,1024],[390,844],[844,390],[360,720],[320,720],[1920,1080]]){
    for(const scale of [1,2]){
      await page.setViewportSize({width,height})
      await page.evaluate(size=>{document.documentElement.style.fontSize=size},scale===2?'32px':'')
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
  assert.match(await page.locator('#card').innerText(),/Meal summary is stale/)
  assert.equal((await page.locator('#card').innerText()).includes('Classic Pot Roast'),false)
  await render({payload:{...payload,expiresAt:'2026-12-19T18:10:00.000Z'},view:'shared',now:Date.parse('2026-12-19T18:20:00Z')})
  assert.match(await page.locator('#card').innerText(),/expired/)
  await render({revoked:true})
  assert.match(await page.locator('#card').innerText(),/revoked/)
  await render({locked:true})
  assert.match(await page.locator('#card').innerText(),/locked/)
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

test('display adapter restores day and focused tile after read-only recipe Back',{skip},async t=>{
  const {login,origin}=await withKitchen(t,SUITE)
  const page=await login(1280,800)
  const boot=await page.evaluate(()=>JSON.parse(document.getElementById('family-data').textContent))
  const saved=await page.context().request.post(origin+'/plan',{
    headers:{Origin:origin,'Content-Type':'application/json'},
    data:{guard:boot.guard,space:boot.space,rev:0,data:{
      plan:[{id:'classic-pot-roast-with-carrots-and-onions',batches:1,day:'Saturday',meal:'Dinner'}],
      weeks:{},pantry:'flour',stock:{},bought:{}
    }}
  })
  assert.equal(saved.ok(),true)
  await page.goto(origin+'/display.html?day=2026-12-19&focus=meal-dinner&from=calendar')
  await page.locator('#meal-dinner').waitFor()
  assert.match(await page.locator('#meal-dinner').innerText(),/Classic Pot Roast/)
  await page.locator('#meal-dinner').click()
  await page.getByRole('button',{name:'Back'}).waitFor()
  assert.match(await page.locator('.suite-display-recipe').innerText(),/Classic Pot Roast/)
  assert.equal((await page.locator('body').innerText()).includes('Scan'),false)
  await page.keyboard.press('Escape')
  await page.locator('#meal-dinner').waitFor()
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'meal-dinner')
  assert.match(page.url(),/day=2026-12-19/)
  assert.match(page.url(),/focus=meal-dinner/)
  await page.goto(origin+'/display.html?returnTo=https://evil.example/')
  assert.equal(await page.locator('body').innerText().then(text=>text.includes('Classic Pot Roast')),false)
})

test('display and suite layouts keep contrast, targets and no overflow at required viewports',{skip},async t=>{
  const {login,origin}=await withKitchen(t,SUITE)
  const page=await login(1280,800)
  for(const [width,height] of [[1280,800],[390,844],[844,390],[1920,1080]]){
    for(const size of ['','32px']){
      await page.setViewportSize({width,height})
      await page.evaluate(font=>{document.documentElement.style.fontSize=font},size)
      await page.goto(origin+'/')
      await page.locator('.suite-rail').waitFor()
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
      assert.equal(overflow<=0,true,width+'x'+height+' overflow '+overflow)
      const contrast=await page.evaluate(()=>{
        function lum(hex){
          const n=hex.replace('#','')
          const rgb=[0,2,4].map(i=>parseInt(n.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4)
          return 0.2126*rgb[0]+0.7152*rgb[1]+0.0722*rgb[2]
        }
        function ratio(a,b){
          const L1=lum(a),L2=lum(b)
          return (Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05)
        }
        return {text:ratio('#123333','#efe6d3'),ui:ratio('#6b5a3e','#efe6d3'),card:ratio('#6b5a3e','#faf5eb')}
      })
      assert.ok(contrast.text>=4.5,JSON.stringify(contrast))
      assert.ok(contrast.ui>=3,JSON.stringify(contrast))
      assert.ok(contrast.card>=3,JSON.stringify(contrast))
      await page.goto(origin+'/display.html?day=2026-12-19&focus=meal-dinner&from=calendar')
      const displayOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
      assert.equal(displayOverflow<=0,true,'display overflow '+displayOverflow)
      const tileBorder=await page.locator('.suite-display-tile').evaluate(node=>getComputedStyle(node).borderTopColor)
      assert.match(tileBorder,/rgb\(107,\s*90,\s*62\)/)
    }
  }
})

test('five-way remote and keyboard move display focus',{skip},async t=>{
  const {login,origin}=await withKitchen(t,SUITE)
  const page=await login(1920,1080)
  await page.goto(origin+'/display.html?day=2026-12-19&focus=meal-dinner&from=calendar')
  await page.locator('[data-suite-focus]').first().waitFor()
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset?.suiteFocus),'meal-dinner')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset?.suiteFocus),'meal-dinner')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-suite-focus')!==null),true)
})

test('Apps menu stays inside 390x844 at 200% text',{skip},async t=>{
  const {login}=await withKitchen(t,SUITE)
  const page=await login(390,844)
  await page.setViewportSize({width:390,height:844})
  await page.evaluate(()=>{document.documentElement.style.fontSize='32px'})
  await page.locator('.suite-apps summary').click()
  const rect=await page.locator('.suite-apps ul').evaluate(node=>{
    const box=node.getBoundingClientRect()
    return {left:box.left,right:box.right}
  })
  assert.equal(rect.left>=0 && rect.right<=390,true,JSON.stringify(rect))
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
  assert.equal(overflow<=0,true,'overflow '+overflow)
  for(const [width,height,size] of [[390,844,''],[1280,800,''],[1280,800,'32px']]){
    await page.setViewportSize({width,height})
    await page.evaluate(font=>{document.documentElement.style.fontSize=font},size)
    if(await page.locator('.suite-apps').isVisible()){
      await page.locator('.suite-apps summary').click()
      const box=await page.locator('.suite-apps ul').evaluate(node=>{
        const rect=node.getBoundingClientRect()
        return {left:rect.left,right:rect.right}
      })
      assert.equal(box.left>=0 && box.right<=width,true,JSON.stringify({width,height,size,box}))
      await page.keyboard.press('Escape')
    }
    const extra=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
    assert.equal(extra<=0,true,width+'x'+height+' overflow '+extra)
  }
})
