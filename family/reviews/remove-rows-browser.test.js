import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

async function readRecipe(page,worker,saved,recipe,evidence){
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
    evidence,recipe,
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',
      ingredient_count:(recipe.ingredients||[]).length,
      flagged_count:(recipe.ingredients||[]).filter(item=>item.uncertain).length,
      flagged_ratio:1,pass3_used:false,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,
      abstained:false,uncertain_spans_count:0}
  })
  assert.equal(result.status,200)
}

async function openReview(page,origin,captureId,zoom){
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(captureId))
  if(zoom)await page.addStyleTag({content:'html{font-size:32px !important}'})
  await page.locator('#review-confirm').getByRole('button',{name:'Done'}).waitFor()
}

async function storedRevision(page,captureId){
  return page.evaluate(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    return fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
  },captureId)
}

async function publishedTitle(page,title){
  return page.evaluate(async name=>(await (await fetch('/recipes-preview.json')).json())
    .some(recipe=>recipe.title===name&&recipe.familyRevision),title)
}

function contrastRatio(fg,bg){
  const parse=c=>{
    const m=String(c).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
    return m?[+m[1],+m[2],+m[3]]:null
  }
  const lum=rgb=>{
    const f=v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4}
    return 0.2126*f(rgb[0])+0.7152*f(rgb[1])+0.0722*f(rgb[2])
  }
  const a=parse(fg),b=parse(bg)
  if(!a||!b)return 0
  const L1=lum(a),L2=lum(b)
  return (Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05)
}

const flaggedRecipe={
  title:'Oat bowl',yield:'1 bowl',
  ingredients:[
    {raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']},
    {raw:'1 pinch salt',quantity:'1',unit:'count',item:'salt',uncertain:false}
  ],
  steps:['Stir.','Serve warm.'],uncertain_spans:[],abstained:false
}
const flaggedEvidence=[{pageId:'p',box:[0.1,0.2,0.4,0.08],raw:'1/2 cup oats',alternatives:[],engine:'four-pass/1',
  uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']}]

test('remove flagged ingredient, add replacements, and save',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readRecipe(page,worker,saved,flaggedRecipe,flaggedEvidence)

  for(const [width,height] of [[390,844],[1280,800]]){
    await page.setViewportSize({width,height})
    for(const zoom of [false,true]){
      await openReview(page,origin,saved.id,zoom)
      const metrics=await page.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth
      }))
      assert.ok(metrics.overflow<=1,'overflow at '+width+'x'+height+' '+(zoom?'200%':'100%'))
      const remove=page.locator('#review-confirm').getByRole('button',{name:'Remove ingredient 1'})
      const box=await remove.evaluate(node=>{
        const rect=node.getBoundingClientRect()
        const s=getComputedStyle(node)
        return {height:rect.height,color:s.color,bg:s.backgroundColor,border:s.borderTopColor}
      })
      assert.ok(box.height>=44,'Remove height '+box.height)
      assert.ok(contrastRatio(box.color,box.bg)>=4.5,'Remove text contrast '+JSON.stringify(box))
      const surface=await remove.evaluate(node=>getComputedStyle(node.closest('.confirm-line')||document.body).backgroundColor)
      assert.ok(contrastRatio(box.border,surface)>=3,'Remove border contrast '+JSON.stringify(box))
    }
  }

  await page.setViewportSize({width:390,height:844})
  await openReview(page,origin,saved.id,false)
  const confirm=page.locator('#review-confirm')
  await confirm.getByText('1 ingredient to double-check').waitFor()
  await confirm.getByRole('button',{name:'Remove ingredient 1'}).click()
  await confirm.locator('.confirm-line-text',{hasText:'1/2 cup oats'}).waitFor({state:'hidden'})
  await confirm.getByText('Nothing to double-check. Review and save.').waitFor()
  assert.notEqual(await page.evaluate(()=>document.activeElement&&document.activeElement.tagName),'BODY')
  await page.waitForFunction(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    const rev=await fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
    return rev.fields.ingredients==='1 pinch salt'
  },saved.id)
  const afterRemove=await storedRevision(page,saved.id)
  assert.equal(afterRemove.fields.ingredients,'1 pinch salt')
  assert.equal(afterRemove.questions.some(q=>q.kind==='ingredient'&&q.value==='1/2 cup oats'),false)
  assert.equal(afterRemove.questions.some(q=>q.field==='ingredient.0'&&q.uncertain),false)

  await confirm.getByRole('button',{name:'+ Add ingredient'}).click()
  await confirm.getByLabel('New ingredient').fill('1 cup milk')
  await confirm.getByRole('button',{name:'+ Add ingredient'}).click()
  await confirm.getByLabel('New ingredient').nth(1).fill('1 tsp cinnamon')
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  const stored=await storedRevision(page,saved.id)
  assert.equal(stored.fields.ingredients,'1 pinch salt\n1 cup milk\n1 tsp cinnamon')
  assert.equal(stored.openEssential,0)
  assert.equal(await publishedTitle(page,'Oat bowl'),true)
})

test('remove a scanned step row cleanly',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readRecipe(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false}],
    steps:['Stir.','Serve warm.'],uncertain_spans:[],abstained:false
  },[])
  await openReview(page,origin,saved.id,false)
  const confirm=page.locator('#review-confirm')
  await confirm.getByLabel('Step 1',{exact:true}).waitFor()
  await confirm.getByRole('button',{name:'Remove step 1'}).click()
  await confirm.getByLabel('Step 1',{exact:true}).waitFor()
  assert.equal(await confirm.getByLabel('Step 1',{exact:true}).inputValue(),'Serve warm.')
  assert.equal(await confirm.getByLabel('Step 2',{exact:true}).count(),0)
  assert.notEqual(await page.evaluate(()=>document.activeElement&&document.activeElement.tagName),'BODY')
  const stored=await storedRevision(page,saved.id)
  assert.equal(stored.fields.instructions,'Serve warm.')
})

test('saving with every ingredient removed stays unpublished',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readRecipe(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  },[])
  await openReview(page,origin,saved.id,false)
  const confirm=page.locator('#review-confirm')
  await confirm.getByRole('button',{name:'Remove ingredient 1'}).click()
  await confirm.locator('.confirm-line-text',{hasText:'1 cup oats'}).waitFor({state:'hidden'})
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Add at least one ingredient before saving.').waitFor()
  assert.equal(await confirm.getByRole('button',{name:'+ Add ingredient'}).evaluate(node=>node===document.activeElement),true)
  assert.equal(await publishedTitle(page,'Oat bowl'),false)
  const stored=await storedRevision(page,saved.id)
  assert.equal(stored.published,false)
  assert.notEqual(stored.fields.ingredients,'1 cup oats')
})

test('blank added ingredient and step boxes can be removed and do not block save',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readRecipe(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  },[])
  await openReview(page,origin,saved.id,false)
  const confirm=page.locator('#review-confirm')
  await confirm.getByRole('button',{name:'+ Add ingredient'}).click()
  await confirm.getByRole('button',{name:'Remove ingredient 2'}).click()
  assert.equal(await confirm.getByLabel('New ingredient').count(),0)
  await confirm.getByRole('button',{name:'+ Add step'}).click()
  await confirm.getByRole('button',{name:'Remove step 2'}).click()
  assert.equal(await confirm.getByLabel('New step').count(),0)
  await confirm.getByRole('button',{name:'+ Add ingredient'}).click()
  await confirm.getByRole('button',{name:'+ Add step'}).click()
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  const stored=await storedRevision(page,saved.id)
  assert.equal(stored.fields.ingredients,'1 cup oats')
  assert.equal(stored.fields.instructions,'Stir.')
  assert.equal(await publishedTitle(page,'Oat bowl'),true)
})

test('failed remove rolls back the row and shows an inline error',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readRecipe(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[
      {raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false},
      {raw:'1 pinch salt',quantity:'1',unit:'count',item:'salt',uncertain:false}
    ],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  },[])
  await openReview(page,origin,saved.id,false)
  const confirm=page.locator('#review-confirm')
  await page.route('**/api/revisions/*/decisions',route=>route.fulfill({status:500,contentType:'application/json',body:'{}'}))
  await confirm.getByRole('button',{name:'Remove ingredient 1'}).click()
  await confirm.locator('.confirm-row-error').getByText(/Could not remove this ingredient/).waitFor()
  await confirm.locator('.confirm-line-text',{hasText:'1 cup oats'}).waitFor()
  await confirm.locator('.confirm-line-text',{hasText:'1 pinch salt'}).waitFor()
  assert.notEqual(await page.evaluate(()=>document.activeElement&&document.activeElement.tagName),'BODY')
  const stored=await storedRevision(page,saved.id)
  assert.equal(stored.fields.ingredients,'1 cup oats\n1 pinch salt')
})
