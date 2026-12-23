import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

const GUIDE='Tap Looks right or Edit on the highlighted ingredient, then save.'

async function readFlagged(page,worker,saved,recipe,evidence){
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
  await page.locator('#review-confirm').getByText(/to double-check|Nothing to double-check/).waitFor()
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

async function waitIdle(page){
  await page.locator('#review-confirm .confirm-line.is-saving').waitFor({state:'hidden'}).catch(()=>{})
}

test('review labels, snappy checks, add line items, and tap targets',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readFlagged(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[
      {raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']},
      {raw:'1 pinch salt',quantity:'1',unit:'count',item:'salt',uncertain:true,review_reasons:['Check the pinch']}
    ],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  },[
    {pageId:'p',box:[0.1,0.2,0.4,0.08],raw:'1/2 cup oats',alternatives:[],engine:'four-pass/1',
      uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']},
    {pageId:'p',box:[0.1,0.3,0.4,0.08],raw:'1 pinch salt',alternatives:[],engine:'four-pass/1',
      uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the pinch']}
  ])

  await openReview(page,origin,saved.id,false)
  const confirm=page.locator('#review-confirm')
  await confirm.getByRole('button',{name:'Looks right'}).first().waitFor()
  await confirm.getByRole('button',{name:'Edit'}).first().waitFor()
  assert.equal(await confirm.getByRole('button',{name:'Confirm'}).count(),0)
  assert.equal(await confirm.getByRole('button',{name:'Correct'}).count(),0)
  await confirm.getByRole('button',{name:'Save to cookbook'}).click()
  await confirm.locator('.confirm-save-hint').getByText(GUIDE).waitFor()

  for(const [width,height] of [[390,844],[1280,800]]){
    await page.setViewportSize({width,height})
    for(const zoom of [false,true]){
      await openReview(page,origin,saved.id,zoom)
      const metrics=await page.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth
      }))
      assert.ok(metrics.overflow<=1,'overflow at '+width+'x'+height+' '+(zoom?'200%':'100%'))
      for(const name of ['Looks right','Edit','+ Add ingredient','+ Add step']){
        const box=await page.locator('#review-confirm').getByRole('button',{name,exact:true}).first().evaluate(node=>{
          const rect=node.getBoundingClientRect()
          return {height:rect.height}
        })
        assert.ok(box.height>=44,name+' height '+box.height+' at '+width+' '+(zoom?'200%':'100%'))
      }
    }
  }
  await page.setViewportSize({width:390,height:844})
  await openReview(page,origin,saved.id,false)

  const oats=confirm.locator('.confirm-line').filter({hasText:'1/2 cup oats'})
  await oats.getByRole('button',{name:'Edit'}).click()
  assert.equal(await oats.getByLabel('Amount').evaluate(node=>node===document.activeElement),true)
  await oats.getByLabel('Amount').fill('3/4 cup oats')
  await oats.getByRole('button',{name:'Save edit'}).click()
  await confirm.locator('.confirm-line-text',{hasText:'3/4 cup oats'}).waitFor()
  await waitIdle(page)

  const salt=confirm.locator('.confirm-line').filter({hasText:'1 pinch salt'})
  await page.route('**/api/revisions/*/decisions',route=>route.fulfill({status:500,contentType:'application/json',body:'{}'}))
  await salt.getByRole('button',{name:'Looks right'}).click()
  await salt.locator('.confirm-row-error').getByText(/Could not save/).waitFor()
  await salt.getByText('Check this').waitFor()
  await confirm.getByText('1 ingredient to double-check').waitFor()
  assert.notEqual(await page.evaluate(()=>document.activeElement&&document.activeElement.tagName),'BODY')
  await page.unroute('**/api/revisions/*/decisions')

  await page.route('**/api/revisions/*/decisions',async route=>{
    await new Promise(resolve=>setTimeout(resolve,1200))
    await route.continue()
  })
  const started=Date.now()
  await salt.getByRole('button',{name:'Looks right'}).click()
  await confirm.getByText('Nothing to double-check. Review and save.').waitFor()
  assert.ok(Date.now()-started<1000,'Looks right should update the counter before the server round-trip finishes')
  assert.equal(await confirm.locator('.confirm-flagged').count(),0)
  assert.notEqual(await page.evaluate(()=>document.activeElement&&document.activeElement.tagName),'BODY')
  await waitIdle(page)
  await page.unroute('**/api/revisions/*/decisions')

  await confirm.getByRole('button',{name:'+ Add ingredient'}).click()
  assert.equal(await confirm.getByLabel('New ingredient').evaluate(node=>node===document.activeElement),true)
  await confirm.getByRole('button',{name:'Save to cookbook'}).click()
  await page.locator('#private-status').getByText('Enter the new ingredient before saving.').waitFor()
  await confirm.getByLabel('New ingredient').fill('1 tsp cinnamon')
  await confirm.getByRole('button',{name:'+ Add step'}).click()
  assert.equal(await confirm.getByLabel('New step').evaluate(node=>node===document.activeElement),true)
  await confirm.getByRole('button',{name:'Save to cookbook'}).click()
  await page.locator('#private-status').getByText('Enter the new step before saving.').waitFor()
  await confirm.getByLabel('New step').fill('Serve warm.')
  await confirm.getByRole('button',{name:'Save to cookbook'}).click()
  await page.locator('#private-status').getByText('Saved to the cookbook.').waitFor()
  const stored=await page.evaluate(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    return fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
  },saved.id)
  assert.equal(stored.fields.ingredients,'3/4 cup oats\n1 pinch salt\n1 tsp cinnamon')
  assert.match(stored.fields.instructions,/Serve warm/)
  assert.equal(stored.openEssential,0)
  const published=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).find(recipe=>recipe.title==='Oat bowl'&&recipe.familyRevision))
  assert.equal(published?.ingredients?.some(item=>/cinnamon/i.test(item.text||'')),true)
  assert.equal((published?.instructions||[]).some(step=>/Serve warm/.test(step)),true)
})

test('Looks right and Edit stay at least 44px with distinct contrast',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await readFlagged(page,worker,saved,{
    title:'Oat bowl',yield:'1 bowl',
    ingredients:[{raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  },[{pageId:'p',box:[0.1,0.2,0.4,0.08],raw:'1/2 cup oats',alternatives:[],engine:'four-pass/1',
    uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']}])
  for(const zoom of [false,true]){
    await openReview(page,origin,saved.id,zoom)
    for(const name of ['Looks right','Edit']){
      const button=page.locator('#review-confirm').getByRole('button',{name})
      const box=await button.evaluate(node=>{
        const rect=node.getBoundingClientRect()
        const s=getComputedStyle(node)
        return {height:rect.height,color:s.color,bg:s.backgroundColor,border:s.borderTopColor}
      })
      assert.ok(box.height>=44,name+' height '+box.height)
      assert.ok(contrastRatio(box.color,box.bg)>=4.5,name+' text contrast '+JSON.stringify(box))
      const surface=await button.evaluate(node=>getComputedStyle(node.closest('.confirm-flagged')||document.body).backgroundColor)
      assert.ok(contrastRatio(box.border,surface)>=3,name+' border contrast against '+surface+' '+JSON.stringify(box))
    }
    const looks=await page.locator('#review-confirm .looks-right').evaluate(node=>getComputedStyle(node).backgroundColor)
    const edit=await page.locator('#review-confirm .edit-line').evaluate(node=>getComputedStyle(node).backgroundColor)
    assert.notEqual(looks,edit)
  }
})
