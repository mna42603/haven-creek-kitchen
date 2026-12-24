import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

const CAUGHT_UP='Saved — all caught up! No more recipes waiting for review.'
const SAVED_NEXT='Saved. Opening the next recipe.'
const GUIDE='Tap Looks right or Edit on the highlighted ingredient, then save.'

async function finish(page,worker,saved,recipe){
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
    evidence:[{pageId:job.pages[0].id,box:[0.1,0.2,0.4,0.08],raw:recipe.ingredients[0].raw,alternatives:[],
      engine:'four-pass/1',uncertain:!!recipe.ingredients[0].uncertain,reason:recipe.ingredients[0].uncertain?'quantity_uncertain':null,
      review_reasons:recipe.ingredients[0].review_reasons||[]}],
    recipe,quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',
      ingredient_count:recipe.ingredients.length,flagged_count:recipe.ingredients.filter(i=>i.uncertain).length,
      flagged_ratio:0,pass3_used:false,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,
      abstained:false,uncertain_spans_count:0}
  })
  assert.equal(result.status,200)
}

async function seedNamed(page,title,ingredients,instructions){
  return page.evaluate(async spec=>{
    const api=FamilyKitchen.captureAPI
    const c=await api.create(spec.key)
    const canvas=document.createElement('canvas')
    canvas.width=320;canvas.height=200
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff';ctx.fillRect(0,0,320,200)
    ctx.fillStyle='#111';ctx.font='20px serif';ctx.fillText(spec.title,16,60)
    const blob=await new Promise(resolve=>canvas.toBlob(resolve))
    const file=await api.upload(c.id,'front',new File([blob],spec.key+'.png',{type:'image/png'}))
    return api.save(c.id,{version:c.version,fields:{title:spec.title,yield:'1 pan',
      ingredients:spec.ingredients,instructions:spec.instructions},
      pages:[{id:'p',sourceId:file.id,crop:[0,0,1,1]}]})
  },{key:title.toLowerCase().replace(/[^a-z0-9]+/g,'-'),title,ingredients,instructions})
}

async function openReview(page,origin,captureId,zoom){
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(captureId))
  if(zoom)await page.addStyleTag({content:'html{font-size:32px !important}'})
  await page.locator('#review-focus-title').waitFor()
}

async function overflowPx(page){
  return page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
}

async function focusedId(page){
  return page.evaluate(()=>{
    const node=document.activeElement
    if(!node||node===document.body)return 'BODY'
    return node.id||node.getAttribute('tabindex')||node.tagName
  })
}

test('Done opens the next pending recipe and returns to the board when caught up',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const first=await seed(page)
  await finish(page,worker,first,{
    title:'Skillet Buttermilk Biscuits',yield:'8 biscuits',
    ingredients:[{raw:'2 cups flour',quantity:'2',unit:'cup',item:'flour',uncertain:false,review_reasons:[]}],
    steps:['Bake.'],uncertain_spans:[],abstained:false
  })
  const second=await seedNamed(page,'Cinnamon Sugar Toast','2 slices bread','Toast.')
  await finish(page,worker,second,{
    title:'Cinnamon Sugar Toast',yield:'2 slices',
    ingredients:[{raw:'2 slices bread',quantity:'2',unit:'slice',item:'bread',uncertain:false,review_reasons:[]}],
    steps:['Toast.'],uncertain_spans:[],abstained:false
  })

  await openReview(page,origin,first.id,false)
  await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight))
  await page.locator('#review-confirm').getByRole('button',{name:'Done'}).click()
  await page.locator('#review-focus-title').getByText('Cinnamon Sugar Toast').waitFor()
  await page.locator('#private-status').getByText(SAVED_NEXT).waitFor()
  assert.equal(await focusedId(page),'review-focus-title')
  assert.equal(await page.evaluate(()=>window.scrollY<=1),true)
  assert.equal(await page.locator('#review-queue-view').isHidden(),true)
  const publishedFirst=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json())
    .some(recipe=>recipe.title==='Skillet Buttermilk Biscuits'&&recipe.familyRevision))
  assert.equal(publishedFirst,true)

  await page.locator('#review-confirm').getByRole('button',{name:'Done'}).click()
  await page.locator('#review-queue-title').waitFor()
  await page.locator('#private-status').getByText(CAUGHT_UP).waitFor()
  assert.equal(await focusedId(page),'review-queue-title')
  assert.equal(await page.locator('#review-confirm').isHidden(),true)
  const publishedSecond=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json())
    .some(recipe=>recipe.title==='Cinnamon Sugar Toast'&&recipe.familyRevision))
  assert.equal(publishedSecond,true)
})

test('Done stays on the current recipe when a check or save fails',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const flagged=await seed(page)
  await finish(page,worker,flagged,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[{raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  })
  const other=await seedNamed(page,'Cinnamon Sugar Toast','2 slices bread','Toast.')
  await finish(page,worker,other,{
    title:'Cinnamon Sugar Toast',yield:'2 slices',
    ingredients:[{raw:'2 slices bread',quantity:'2',unit:'slice',item:'bread',uncertain:false,review_reasons:[]}],
    steps:['Toast.'],uncertain_spans:[],abstained:false
  })

  await openReview(page,origin,flagged.id,false)
  await page.locator('#review-confirm').getByRole('button',{name:'Done'}).click()
  await page.locator('#review-confirm .confirm-save-hint').getByText(GUIDE).waitFor()
  await page.locator('#private-status').getByText(GUIDE).waitFor()
  assert.equal(await page.locator('#review-focus-title').textContent(),'Oat bowl')
  assert.notEqual(await focusedId(page),'BODY')
  assert.equal(await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json())
    .some(recipe=>recipe.title==='Oat bowl'&&recipe.familyRevision)),false)

  await page.locator('#review-confirm').getByRole('button',{name:'Looks right'}).click()
  await page.locator('#review-confirm').getByText('Nothing to double-check. Review and save.').waitFor()
  await page.route('**/api/revisions/*/approve',route=>route.fulfill({status:500,contentType:'application/json',body:'{}'}))
  await page.locator('#review-confirm').getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Could not save. Try again.').waitFor()
  assert.equal(await page.locator('#review-focus-title').textContent(),'Oat bowl')
  assert.equal(await page.locator('#review-queue-view').isHidden(),true)
  assert.notEqual(await focusedId(page),'BODY')
  await page.unroute('**/api/revisions/*/approve')
})

test('Done layout stays within the viewport at phone and desktop sizes',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await finish(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false,review_reasons:[]}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  })
  for(const [width,height] of [[390,844],[1280,800]]){
    await page.setViewportSize({width,height})
    for(const zoom of [false,true]){
      await openReview(page,origin,saved.id,zoom)
      const done=page.locator('#review-confirm').getByRole('button',{name:'Done'})
      await done.waitFor()
      const metrics=await done.evaluate(node=>{
        const rect=node.getBoundingClientRect()
        const style=getComputedStyle(node)
        return {height:rect.height,width:rect.width,color:style.color,bg:style.backgroundColor,border:style.borderTopColor}
      })
      assert.ok(metrics.height>=44,'Done height '+metrics.height+' at '+width+'x'+height+' '+(zoom?'200%':'100%'))
      assert.equal(await overflowPx(page)<=0,true,'overflow at '+width+'x'+height+' '+(zoom?'200%':'100%'))
      assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).fontSize==='32px'||getComputedStyle(document.documentElement).fontSize==='16px'),true)
    }
  }
})

test('archive Done stays put when a required check is still open, then advances after save',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const page=await login('cook',1280,800)
  page.setDefaultTimeout(15000)
  await page.goto(origin+'/review.html?view=archive')
  await page.locator('#queue button').first().waitFor()
  const pending=page.locator('#queue button')
  assert.ok(await pending.count()>=2,'archive needs two pending recipes')
  const firstTitle=await pending.nth(0).evaluate(node=>node.childNodes[0].textContent)
  await pending.nth(0).click()
  await page.locator('#review-editor-heading').waitFor()
  await page.locator('#editor').getByRole('button',{name:'Done'}).click()
  await page.locator('#msg').getByText('A question still needs an answer. You can save for later.').waitFor()
  assert.equal(await page.locator('#review-editor-heading').textContent(),firstTitle)
  assert.notEqual(await focusedId(page),'BODY')

  const yesButtons=page.locator('#editor .simple-question').getByRole('button',{name:'Yes'})
  while(await yesButtons.count()){
    await yesButtons.first().click()
    await page.locator('#editor .review-progress').waitFor()
  }
  await page.locator('#editor').getByRole('button',{name:'Done'}).click()
  await page.locator('#msg').getByText(SAVED_NEXT).waitFor()
  const opened=await page.locator('#review-editor-heading').textContent()
  assert.notEqual(opened,firstTitle)
  assert.equal(await focusedId(page),'review-editor-heading')
  assert.equal(await page.evaluate(()=>window.scrollY<=1),true)
})
