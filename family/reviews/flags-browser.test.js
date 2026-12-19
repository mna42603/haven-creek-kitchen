import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

test('review UI shows uncertain ingredient badges and reasons as text',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  const saved=await seed(page)
  await page.evaluate(async c=>{
    await FamilyKitchen.captureAPI.save(c.id,{version:c.version,
      fields:{title:'',yield:'',ingredients:'',instructions:''},
      pages:c.pages})
  },saved)
  const submitted=await page.evaluate(async id=>{
    const capture=await FamilyKitchen.captureAPI.read(id)
    return FamilyKitchen.captureAPI.submit(id,capture.version)
  },saved.id)
  const leased=await worker('lease',{pipelines:['v1']})
  assert.equal(leased.status,200)
  const job=leased.data
  const result=await worker(job.id+'/result',{
    lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:[{pageId:job.pages[0].id,box:[0,0,1,1],raw:'1/2 cup oats',alternatives:[],engine:'four-pass/1',
      uncertain:true,reason:'quantity_uncertain',review_reasons:['<img src=x onerror=alert(1)>']}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[{raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',
      uncertain:true,review_reasons:['<img src=x onerror=alert(1)>']}],steps:['Stir.'],uncertain_spans:[],abstained:false},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:1,flagged_count:1,flagged_ratio:1,
      pass3_used:true,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,abstained:false,uncertain_spans_count:0}
  })
  assert.equal(result.status,200)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByText('1 to double-check').waitFor()
  await confirm.getByText('Check this').first().waitFor()
  await confirm.getByText('<img src=x onerror=alert(1)>').first().waitFor()
  assert.equal(await confirm.locator('img[src="x"]').count(),0)
  await confirm.getByRole('button',{name:'Looks right'}).click()
  await confirm.getByText('0 to double-check').waitFor()
  await confirm.getByText('More details').click()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.ok(submitted)
})
