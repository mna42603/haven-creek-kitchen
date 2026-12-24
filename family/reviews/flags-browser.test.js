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
  await confirm.getByText('Check this').first().waitFor()
  await confirm.getByText('<img src=x onerror=alert(1)>').first().waitFor()
  assert.equal(await confirm.locator('img[src="x"]').count(),0)
  await confirm.getByRole('button',{name:'Looks right'}).click()
  await confirm.getByText('Nothing to double-check. Review and save.').waitFor()
  await confirm.getByText('More details').click()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.ok(submitted)
})

test('save to cookbook keeps ingredient edits, looks-right checks, yield and directions after reload',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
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
    evidence:[
      {pageId:job.pages[0].id,box:[0,0,1,1],raw:'1/2 cup oats',alternatives:[],engine:'four-pass/1',
        uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']},
      {pageId:job.pages[0].id,box:[0,0,1,1],raw:'1 pinch salt',alternatives:[],engine:'four-pass/1',
        uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the pinch']}
    ],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[
      {raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']},
      {raw:'1 pinch salt',quantity:'1',unit:'count',item:'salt',uncertain:true,review_reasons:['Check the pinch']}
    ],steps:['Stir.'],uncertain_spans:[],abstained:false},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:2,flagged_count:2,flagged_ratio:1,
      pass3_used:true,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,abstained:false,uncertain_spans_count:0}
  })
  assert.equal(result.status,200)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByText(/to double-check/).waitFor()
  const oats=confirm.locator('.confirm-line').filter({hasText:'1/2 cup oats'})
  await oats.getByRole('button',{name:'Edit'}).click()
  await oats.getByLabel('Amount').fill('3/4 cup oats')
  await oats.getByRole('button',{name:'Save edit'}).click()
  await confirm.locator('.confirm-line-text',{hasText:'1 pinch salt'}).waitFor()
  await confirm.getByRole('button',{name:'Looks right'}).click()
  await confirm.getByText('Nothing to double-check. Review and save.').waitFor()
  await confirm.getByLabel('Yield').fill('2 bowls')
  await confirm.getByLabel('Step 1',{exact:true}).fill('Stir well and serve.')
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  const stored=await page.evaluate(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    return fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
  },saved.id)
  assert.equal(stored.fields.ingredients,'3/4 cup oats\n1 pinch salt')
  assert.equal(stored.fields.yield,'2 bowls')
  assert.equal(stored.fields.instructions,'Stir well and serve.')
  assert.equal(stored.questions.find(q=>q.field==='ingredient.0')?.outcome,'yes')
  assert.equal(stored.questions.find(q=>q.field==='ingredient.1')?.outcome,'yes')
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await confirm.getByLabel('Yield').waitFor()
  assert.equal(await confirm.getByLabel('Yield').inputValue(),'2 bowls')
  assert.equal(await confirm.getByLabel('Step 1',{exact:true}).inputValue(),'Stir well and serve.')
  await confirm.locator('.confirm-line-text',{hasText:'3/4 cup oats'}).waitFor()
  await confirm.locator('.confirm-line-text',{hasText:'1 pinch salt'}).waitFor()
  await confirm.getByText('Nothing to double-check. Review and save.').waitFor()
  assert.equal(await confirm.getByText('Check this').count(),0)
  const published=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).some(r=>r.title==='Oat bowl'&&r.familyRevision))
  assert.equal(published,true)
  assert.ok(submitted)
})
