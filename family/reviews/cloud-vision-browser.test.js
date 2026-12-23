import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

async function finishScan(page,worker,saved){
  const submitted=await page.evaluate(async id=>{
    const capture=await FamilyKitchen.captureAPI.read(id)
    return FamilyKitchen.captureAPI.submit(id,capture.version)
  },saved.id)
  const leased=await worker('lease',{pipelines:['v1']})
  assert.equal(leased.status,200)
  const job=leased.data
  const result=await worker(job.id+'/result',{
    lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:[{pageId:job.pages[0].id,box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'local/1',
      uncertain:false,reason:null}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',
      uncertain:false,review_reasons:[]}],steps:['Stir.'],uncertain_spans:[],abstained:false},
    readerEngine:'local',readerModel:'local-model'
  })
  assert.equal(result.status,200)
  return submitted
}

test('cloud re-read stays hidden when the server flag is off',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  const saved=await seed(page)
  await finishScan(page,worker,saved)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await page.locator('#review-confirm').getByText('Read locally').waitFor()
  await page.getByText('Read locally').waitFor()
  await page.getByText('Cloud AI re-read is off. Local reading stays on this computer.').waitFor()
  assert.equal(await page.getByRole('button',{name:'Re-read with Cloud AI'}).count(),0)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})

test('enabled review shows a privacy notice before a cloud re-read',{skip},async t=>{
  const {login,origin,worker}=await browsers(t,{cloudVisionEnabled:true})
  const page=await login('cook',390,844,true)
  const saved=await seed(page)
  await finishScan(page,worker,saved)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByText('Read locally').waitFor()
  await confirm.getByText('Read locally').waitFor()
  await page.evaluate(()=>{document.documentElement.style.fontSize='32px'})
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  const notice=confirm.locator('.cloud-reread-notice')
  await notice.getByText(/This sends the private recipe photo/).waitFor()
  const noticeBox=await notice.boundingBox()
  assert.ok(noticeBox && noticeBox.y>=-1, 'privacy notice starts inside the viewport')
  assert.equal(await page.evaluate(()=>document.activeElement&&document.activeElement.classList.contains('cloud-reread-notice')),true)
  assert.equal(await confirm.getByRole('button',{name:'Send photo to Cloud AI'}).count(),1)
  await confirm.getByRole('button',{name:'Keep local reading'}).tap()
  assert.equal(await confirm.locator('.cloud-reread-notice').isHidden(),true)
  await page.evaluate(()=>{document.documentElement.style.fontSize='16px'})
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  await page.route('**/cloud-reread',async route=>{
    await new Promise(resolve=>setTimeout(resolve,400))
    await route.continue()
  })
  const send=confirm.locator('.cloud-reread-notice button.primary')
  const pending=send.tap()
  await confirm.getByRole('button',{name:'Sending…'}).waitFor()
  assert.equal(await confirm.locator('.cloud-reread-notice button.primary').isDisabled(),true)
  assert.equal(await confirm.locator('.cloud-reread').getAttribute('aria-busy'),'true')
  await pending
  await page.unroute('**/cloud-reread')
  const queued=confirm.locator('.cloud-reread-status')
  await queued.getByText(/Cloud re-read queued/).waitFor()
  assert.equal(await confirm.locator('.cloud-reread-notice').isHidden(),true)
  const queuedBox=await queued.boundingBox()
  assert.ok(queuedBox && queuedBox.y>=0 && queuedBox.y<844, 'queued message is visible')
  assert.equal(await page.evaluate(()=>document.activeElement&&document.activeElement.classList.contains('cloud-reread-status')),true)
  const job=await page.evaluate(async id=>(await FamilyKitchen.captureAPI.read(id)).job,saved.id)
  assert.equal(job.readerMode,'cloud_fallback')
  assert.equal(job.state,'queued')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})

async function cloudErrorCopy(page,handler){
  await page.route('**/cloud-reread',handler)
  const confirm=page.locator('#review-confirm')
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  await confirm.getByRole('button',{name:'Send photo to Cloud AI'}).tap()
  const status=confirm.locator('.cloud-reread-status')
  await confirm.getByText(/Local reading is unchanged|Check your connection/).waitFor()
  const text=await status.textContent()
  await page.unroute('**/cloud-reread')
  assert.equal(await confirm.getByRole('button',{name:'Send photo to Cloud AI'}).isDisabled(),false)
  return text
}

test('cloud re-read errors stay inline and keep local reading',{skip},async t=>{
  const {login,origin,worker}=await browsers(t,{cloudVisionEnabled:true})
  const page=await login('cook',390,844,true)
  const saved=await seed(page)
  await finishScan(page,worker,saved)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await page.locator('#review-confirm').getByText('Read locally').waitFor()
  assert.equal(await cloudErrorCopy(page,route=>route.fulfill({status:429,contentType:'application/json',body:'{}'})),
    'The daily or monthly cloud limit is reached. Local reading is unchanged.')
  assert.equal(await cloudErrorCopy(page,route=>route.fulfill({status:500,contentType:'application/json',body:'{}'})),
    'Cloud re-read is unavailable. Local reading is unchanged.')
  assert.equal(await cloudErrorCopy(page,route=>route.abort()),
    'Could not finish. Check your connection and try again.')
})

test('after a cloud result the detail pill shows cloud fallback',{skip},async t=>{
  const {login,origin,worker}=await browsers(t,{cloudVisionEnabled:true})
  const page=await login('cook',390,844,true)
  const saved=await seed(page)
  await finishScan(page,worker,saved)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByText('Read locally').waitFor()
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  await confirm.getByRole('button',{name:'Send photo to Cloud AI'}).tap()
  await confirm.locator('.cloud-reread-status').getByText(/Cloud re-read queued/).waitFor()
  const leased=await worker('lease',{pipelines:['v1']})
  assert.equal(leased.status,200)
  const job=leased.data
  assert.equal(job.readerMode,'cloud_fallback')
  assert.equal((await worker(job.id+'/result',{
    lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:[{pageId:job.pages[0].id,box:[0,0,1,1],raw:'1 cup oats',alternatives:[],engine:'cloud_fallback/1',
      uncertain:false,reason:null}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',
      uncertain:false,review_reasons:[]}],steps:['Stir.'],uncertain_spans:[],abstained:false},
    readerEngine:'cloud_fallback',readerModel:'synthetic-flagship',readerTier:'flagship',readerReason:'manual'
  })).status,200)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await confirm.getByText('Cloud fallback · flagship').waitFor()
  await confirm.getByText('Cloud fallback reason: Asked from this review').waitFor()
  assert.equal(await confirm.getByText('Read locally').count(),0)
  await page.setViewportSize({width:390,height:844})
  await page.evaluate(()=>{document.documentElement.style.fontSize='32px'})
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  const notice=confirm.locator('.cloud-reread-notice')
  const box=await notice.boundingBox()
  assert.ok(box && box.y>=-1)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})

async function overflowAt(page,width,height,rootPx){
  await page.setViewportSize({width,height})
  await page.evaluate(px=>{document.documentElement.style.fontSize=px+'px'},rootPx)
  return page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)
}

test('cloud review controls stay within the viewport at desktop and phone sizes',{skip},async t=>{
  const {login,origin,worker}=await browsers(t,{cloudVisionEnabled:true})
  const page=await login('cook',1280,800)
  const saved=await seed(page)
  await finishScan(page,worker,saved)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await page.locator('#review-confirm').getByText('Read locally').waitFor()
  for(const [width,height] of [[1280,800],[390,844]]){
    for(const root of [16,32]){
      assert.equal(await overflowAt(page,width,height,root),true,width+'x'+height+' @'+root)
    }
  }
})
