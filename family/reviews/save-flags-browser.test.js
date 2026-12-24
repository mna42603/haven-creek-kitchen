import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

const GUIDE='Tap Looks right or Edit on the highlighted ingredient, then save.'

async function readFlagged(page,worker,saved){
  await page.evaluate(async c=>{
    await FamilyKitchen.captureAPI.save(c.id,{version:c.version,
      fields:{title:'',yield:'',ingredients:'',instructions:''},pages:c.pages})
  },saved)
  await page.evaluate(async id=>{
    const capture=await FamilyKitchen.captureAPI.read(id)
    return FamilyKitchen.captureAPI.submit(id,capture.version)
  },saved.id)
  const leased=await worker('lease',{pipelines:['v1']})
  assert.equal(leased.status,200)
  const job=leased.data
  const result=await worker(job.id+'/result',{
    lease:job.lease,version:job.version,hashes:job.pages.map(p=>p.sha256),pipeline:'v1',
    evidence:[{pageId:job.pages[0].id,box:[0.1,0.2,0.4,0.08],raw:'1/2 cup oats',alternatives:[],
      engine:'four-pass/1',uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']}],
    recipe:{title:'Oat bowl',yield:'1 bowl',ingredients:[
      {raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']}
    ],steps:['Stir.'],uncertain_spans:[],abstained:false},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:1,flagged_count:1,flagged_ratio:1,
      pass3_used:false,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,abstained:false,uncertain_spans_count:0}
  })
  assert.equal(result.status,200)
}

async function openReview(page,origin,captureId,zoom){
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(captureId))
  if(zoom)await page.addStyleTag({content:'html{font-size:32px !important}'})
  await page.locator('#review-confirm').getByText(/ingredient to double-check/).waitFor()
}

async function publishedOatBowl(page){
  return page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json())
    .some(recipe=>recipe.title==='Oat bowl'&&recipe.familyRevision))
}

test('save with an unchecked flagged ingredient guides to Looks right or Edit',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const phone=await login('cook',390,844,true)
  phone.setDefaultTimeout(15000)
  const saved=await seed(phone)
  await readFlagged(phone,worker,saved)

  for(const [width,height] of [[390,844],[1280,800]]){
    await phone.setViewportSize({width,height})
    for(const zoom of [false,true]){
      await openReview(phone,origin,saved.id,zoom)
      const confirm=phone.locator('#review-confirm')
      await confirm.getByRole('button',{name:'Done'}).click()
      await confirm.locator('.confirm-save-hint').getByText(GUIDE).waitFor()
      await phone.locator('#private-status').getByText(GUIDE).waitFor()
      assert.equal(await phone.locator('#save-anyway-dialog').count(),0)
      assert.equal(await phone.getByText('Save anyway?').count(),0)
      assert.equal(await phone.getByText(/Still needs a check/).count(),0)
      const flagged=confirm.locator('.confirm-flagged').first()
      await flagged.waitFor()
      assert.equal(await flagged.evaluate(node=>node.classList.contains('is-needed')),true)
      const focused=await flagged.evaluate(node=>node===document.activeElement||node.contains(document.activeElement))
      assert.equal(focused,true,'first unchecked ingredient should receive focus')
      const inView=await flagged.evaluate(node=>{
        const box=node.getBoundingClientRect()
        return box.height>0&&box.bottom>0&&box.top<innerHeight
      })
      assert.equal(inView,true,'first unchecked ingredient should scroll into view')
      const hintInView=await confirm.locator('.confirm-save-hint').evaluate(node=>{
        const box=node.getBoundingClientRect()
        return box.height>0&&box.top>=0&&box.bottom<=innerHeight
      })
      assert.equal(hintInView,true,'save guidance should stay fully visible with the highlighted ingredient')
      assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true,
        'overflow at '+width+'x'+height+' '+(zoom?'200%':'100%'))
      assert.equal(await publishedOatBowl(phone),false)
      await confirm.getByText('Check this').waitFor()
    }
  }

  await openReview(phone,origin,saved.id,false)
  const confirm=phone.locator('#review-confirm')
  await confirm.getByRole('button',{name:'Looks right'}).click()
  await confirm.getByText('Nothing to double-check. Review and save.').waitFor()
  await confirm.getByRole('button',{name:'Done'}).click()
  await phone.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  assert.equal(await publishedOatBowl(phone),true)
})
