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
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  await confirm.getByText(/private recipe photo to the configured external vision provider outside this home network/).waitFor()
  assert.equal(await confirm.getByRole('button',{name:'Send photo to Cloud AI'}).count(),1)
  await confirm.getByRole('button',{name:'Keep local reading'}).tap()
  assert.equal(await confirm.locator('.cloud-reread-notice').isHidden(),true)
  await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).tap()
  await confirm.getByRole('button',{name:'Send photo to Cloud AI'}).tap()
  await page.getByText(/Cloud re-read queued/).waitFor()
  const job=await page.evaluate(async id=>(await FamilyKitchen.captureAPI.read(id)).job,saved.id)
  assert.equal(job.readerMode,'cloud_fallback')
  assert.equal(job.state,'queued')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const tap=await confirm.getByRole('button',{name:'Re-read with Cloud AI'}).boundingBox()
  assert.ok(tap && tap.height>=44 && tap.width>=44)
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
