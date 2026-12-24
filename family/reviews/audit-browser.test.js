import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

async function readRecipe(page,worker,recipe,evidence=[]){
  const saved=await seed(page)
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
    evidence,recipe,quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',
      ingredient_count:(recipe.ingredients||[]).length,flagged_count:(recipe.ingredients||[]).filter(i=>i.uncertain).length,
      flagged_ratio:0,pass3_used:false,pass4_triggered:false,pass4_checked_count:0,pass4_added_flags:0,
      abstained:false,uncertain_spans_count:0}
  })
  assert.equal(result.status,200)
  return saved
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

test('audit #159 wall timer labels stay readable and Escape closes the preset picker',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const page=await login('cook',390,844,true)
  await page.goto(origin+'/index.html?view=wall')
  await page.locator('#wall-hero-title').waitFor()
  await page.getByRole('button',{name:'+ New timer'}).click()
  const add=page.getByRole('button',{name:'+ New timer'})
  const addStyle=await add.evaluate(el=>{
    const s=getComputedStyle(el)
    return {color:s.color,bg:s.backgroundColor}
  })
  assert.ok(contrastRatio(addStyle.color,addStyle.bg)>=4.5,JSON.stringify(addStyle))
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#timer-picker').isHidden(),true)
  assert.equal(await add.evaluate(el=>el===document.activeElement),true)
  await page.waitForTimeout(700)
  assert.equal(await page.getByRole('button',{name:'+ New timer'}).evaluate(el=>el===document.activeElement),true)
  await page.getByRole('button',{name:'+ New timer'}).click()
  await page.getByRole('button',{name:'1 min'}).click()
  const plus=page.locator('.timer-card').getByRole('button',{name:'+1 min'})
  await plus.waitFor()
  const plusStyle=await plus.evaluate(el=>{
    const s=getComputedStyle(el)
    return {color:s.color,bg:s.backgroundColor}
  })
  assert.ok(contrastRatio(plusStyle.color,plusStyle.bg)>=4.5,JSON.stringify(plusStyle))
})

test('audit #160 meal plan fits 390px at 150% and 200% text',{skip},async t=>{
  const {login,origin}=await browsers(t,{users:[
    {id:'cook',name:'cook',email:'cook@example.invalid',admin:true},
    {id:'guest',name:'guest',email:'guest@example.invalid'},
    {id:'other',name:'other',email:'other@example.invalid'}
  ]})
  const page=await login('cook',390,844,true)
  await page.goto(origin+'/index.html#plan')
  await page.locator('#plan').waitFor()
  for(const size of ['24px','32px']){
    await page.evaluate(px=>{document.documentElement.style.fontSize=px},size)
    const metrics=await page.evaluate(()=>{
      const word=document.querySelector('.masthead-wordmark strong')
      const nav=[...document.querySelectorAll('.masthead-nav .phone-name, .masthead-nav > button, .masthead-nav > a, .nav-more summary')]
      const select=document.querySelector('.view-as select')
      return {
        overflow:document.documentElement.scrollWidth-innerWidth,
        wordWrap:getComputedStyle(word).overflowWrap,
        navWrap:nav.map(el=>getComputedStyle(el).overflowWrap),
        selectRight:select?select.getBoundingClientRect().right:0,
        inner:innerWidth
      }
    })
    assert.ok(metrics.overflow<=1,'overflow at '+size+': '+metrics.overflow)
    assert.equal(metrics.wordWrap,'normal')
    assert.ok(metrics.navWrap.every(v=>v==='normal'))
    if(metrics.selectRight)assert.ok(metrics.selectRight<=metrics.inner+1)
  }
})

test('audit #161 malformed fraction amounts stay in the panel with a message',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  const saved=await readRecipe(page,worker,{
    title:'Brown sugar cake',yield:'1 cake',
    ingredients:[{raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true,review_reasons:['Check the fraction']}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  },[{pageId:'p',box:[0.12,0.34,0.4,0.08],raw:'1/3 cup brown sugar',alternatives:[],engine:'four-pass/1',uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']}])
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByRole('button',{name:'Edit'}).click()
  await confirm.getByLabel('Amount').fill('1//3 cup')
  await confirm.getByRole('button',{name:'Save edit'}).click()
  await confirm.getByText('Enter a valid amount, such as 1/3 cup.').waitFor()
  assert.equal(await confirm.getByLabel('Amount').inputValue(),'1//3 cup')
  assert.equal(await confirm.getByRole('button',{name:'Edit',exact:true}).count(),1)
  await confirm.getByLabel('Amount').fill('')
  await confirm.getByRole('button',{name:'Save edit'}).click()
  await confirm.getByText(/Enter an amount/).waitFor()
  assert.equal(await confirm.getByText('Check this').count()>0,true)
})

test('audit #162 add family recipe focuses the name field and exposes ARIA',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const page=await login('cook',390,844,true)
  await page.goto(origin+'/review.html?view=archive')
  const button=page.getByRole('button',{name:'+ Add a family recipe'})
  assert.equal(await button.getAttribute('aria-expanded'),'false')
  assert.equal(await button.getAttribute('aria-controls'),'editor')
  await button.click()
  assert.equal(await button.getAttribute('aria-expanded'),'true')
  await page.locator('#editor h2',{hasText:'Add a family recipe'}).waitFor()
  const focused=await page.evaluate(()=>document.activeElement&&document.activeElement.closest('#editor')&&document.activeElement.tagName)
  assert.equal(focused,'INPUT')
  const name=page.locator('#editor .edit-grid input').first()
  assert.equal(await name.evaluate(el=>el===document.activeElement),true)
  await page.evaluate(()=>window.scrollTo(0,0))
  await button.click()
  assert.ok(await page.evaluate(()=>window.scrollY>0||document.getElementById('editor').getBoundingClientRect().top<innerHeight))
  assert.equal(await name.evaluate(el=>el===document.activeElement),true)
})

test('audit #163 save to cookbook confirms remaining checks and publishes',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  page.setDefaultTimeout(15000)
  const saved=await readRecipe(page,worker,{
    title:'Sample Oat Bowl',yield:'1 bowl',
    ingredients:[
      {raw:'1/2 cup oats',quantity:'1/2',unit:'cup',item:'oats',uncertain:true,review_reasons:['Check the fraction']},
      {raw:'1 cup milk',quantity:'1',unit:'cup',item:'milk',uncertain:false},
      {raw:'1 tbsp honey',quantity:'1',unit:'tbsp',item:'honey',uncertain:true,review_reasons:['Check the honey']}
    ],
    steps:['Simmer gently.'],uncertain_spans:[],abstained:false
  },[
    {pageId:'p',box:[0.1,0.2,0.4,0.08],raw:'1/2 cup oats',alternatives:[],engine:'four-pass/1',uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the fraction']},
    {pageId:'p',box:[0.1,0.3,0.4,0.08],raw:'1 cup milk',alternatives:[],engine:'four-pass/1',uncertain:false},
    {pageId:'p',box:[0.1,0.4,0.4,0.08],raw:'1 tbsp honey',alternatives:[],engine:'four-pass/1',uncertain:true,reason:'quantity_uncertain',review_reasons:['Check the honey']},
    {pageId:'p',box:[0.1,0.5,0.5,0.08],raw:'Simmer gently.',alternatives:['Simmer quickly.'],engine:'four-pass/1',uncertain:true,reason:'unclear_word'}
  ])
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByText(/to double-check/).waitFor()
  const before=await confirm.locator('.confirm-counter').textContent()
  assert.notEqual(before,'Nothing to double-check. Review and save.')
  await confirm.getByText('Simmer quickly.').waitFor()
  while(await confirm.locator('.confirm-flagged').count()){
    await confirm.locator('.confirm-flagged').first().getByRole('button',{name:'Looks right'}).click()
    await confirm.locator('.confirm-counter').waitFor()
  }
  await confirm.getByRole('button',{name:'Simmer gently.'}).click()
  const chosen=confirm.locator('.confirm-reading button[aria-pressed="true"]')
  const readChoice=async()=>{
    await chosen.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))))
    return chosen.evaluate(el=>{
      const s=getComputedStyle(el)
      return {color:s.color,bg:s.backgroundColor}
    })
  }
  await chosen.hover()
  const hoverStyle=await readChoice()
  assert.ok(contrastRatio(hoverStyle.color,hoverStyle.bg)>=4.5,JSON.stringify(hoverStyle))
  await chosen.focus()
  const focusStyle=await readChoice()
  assert.ok(contrastRatio(focusStyle.color,focusStyle.bg)>=4.5,JSON.stringify(focusStyle))
  await chosen.hover()
  await page.mouse.down()
  const activeStyle=await readChoice()
  await page.mouse.up()
  assert.ok(contrastRatio(activeStyle.color,activeStyle.bg)>=4.5,JSON.stringify(activeStyle))
  await confirm.getByRole('button',{name:'Done'}).click()
  if(await page.locator('#save-anyway-dialog').count())
    throw Error('Save asked to skip remaining flags: '+(await page.locator('#private-status').textContent())+' / '+(await confirm.locator('.confirm-counter').textContent()))
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  const published=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).find(r=>r.title==='Sample Oat Bowl'))
  assert.equal(published?.familyRevision,true)
})

test('audit #164 editing yield keeps earlier answers and republishes',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  page.setDefaultTimeout(15000)
  const saved=await readRecipe(page,worker,{
    title:'Sample Wipe Test',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  })
  const ready=await page.evaluate(async id=>{
    async function send(path,body){
      const r=await fetch('/api/revisions'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard},body:JSON.stringify(body)})
      if(!r.ok)throw Error('setup '+r.status)
      return r.json()
    }
    const capture=await FamilyKitchen.captureAPI.read(id)
    let rev=await send('',{captureId:id,version:capture.version})
    for(const q of rev.questions)rev=await send('/'+rev.id+'/decisions',{field:q.field,outcome:'yes',version:rev.version,line:q.kind==='ingredient'?{kind:'manual'}:undefined})
    rev=await send('/'+rev.id+'/approve',{version:rev.version})
    await fetch('/api/revisions/'+rev.id+'/publish',{method:'POST',headers:{'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard},body:JSON.stringify({version:rev.version})})
    return rev
  },saved.id)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByLabel('Yield').waitFor()
  assert.equal(await confirm.getByLabel('Yield').inputValue(),'1 bowl')
  assert.equal(await confirm.getByRole('button',{name:'Done'}).count(),1)
  assert.equal(await confirm.getByRole('button',{name:'Delete draft'}).count(),0)
  await confirm.getByText('In the cookbook',{exact:true}).waitFor()
  await confirm.getByRole('link',{name:'Open in cookbook'}).waitFor()
  const stored=await page.evaluate(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    return fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
  },saved.id)
  assert.equal(stored.fields.yield,'1 bowl')
  assert.equal(stored.approved,true)
  assert.equal(stored.activelyPublished,true)
  const catalog=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).filter(r=>r.title==='Sample Wipe Test'))
  assert.equal(catalog.length,1)
  assert.equal(catalog[0].yield,'1 bowl')
  assert.ok(ready.id)
})

test('audit #165 blank yield can be marked not on the card and unsure stays pending',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  const saved=await readRecipe(page,worker,{
    title:'Sample Blank Yield',yield:'',
    ingredients:[{raw:'2 cup flour',quantity:'2',unit:'cup',item:'flour',uncertain:false}],
    steps:['Mix.'],uncertain_spans:[],abstained:false
  })
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByLabel('Yield').waitFor()
  assert.equal(await confirm.getByLabel('Yield').inputValue(),'')
  await confirm.getByText('Leave blank if the yield is not on the card.').waitFor()
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  const stored=await page.evaluate(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    return fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
  },saved.id)
  assert.equal(stored.fields.yield,'')
  assert.equal(stored.published,true)
})

test('audit #166 cleared title is rejected and empty ingredients can be added',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const titled=await readRecipe(page,worker,{
    title:'Sample Title Keep',yield:'1 bowl',
    ingredients:[{raw:'1 cup corn',quantity:'1',unit:'cup',item:'corn',uncertain:false}],
    steps:['Pop.'],uncertain_spans:[],abstained:false
  })
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(titled.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByLabel('Recipe title').fill('   ')
  await confirm.getByLabel('Step 1',{exact:true}).fill('')
  await confirm.getByRole('button',{name:'Done'}).click()
  await confirm.getByText('Recipe title cannot be empty.').waitFor()
  assert.equal(await page.locator('#private-status').getByText('Saved to the cookbook.').count(),0)
  const empty=await readRecipe(page,worker,{
    title:'Sample No Ingredients',yield:'',ingredients:[],steps:[],uncertain_spans:[],abstained:false
  })
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(empty.id))
  await confirm.getByLabel('Ingredients, one per line').fill('1 cup oats')
  await confirm.getByLabel('Directions').fill('Stir.')
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
})

test('B1 republish keeps a credited dish photo when no new photo is chosen',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  page.setDefaultTimeout(15000)
  const saved=await readRecipe(page,worker,{
    title:'Sample Photo Keep',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  })
  await page.evaluate(async id=>{
    async function send(path,body){
      const r=await fetch('/api/revisions'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard},body:JSON.stringify(body)})
      if(!r.ok)throw Error('setup '+r.status)
      return r.json()
    }
    const capture=await FamilyKitchen.captureAPI.read(id)
    let rev=await send('',{captureId:id,version:capture.version})
    for(const q of rev.questions)rev=await send('/'+rev.id+'/decisions',{field:q.field,outcome:'yes',version:rev.version,line:q.kind==='ingredient'?{kind:'manual'}:undefined})
    return send('/'+rev.id+'/approve',{version:rev.version})
  },saved.id)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await page.locator('#family-publication summary').click()
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=800;canvas.height=600
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#887766';ctx.fillRect(0,0,800,600)
    ctx.fillStyle='#ffeedd';ctx.beginPath();ctx.arc(400,300,145,0,2*Math.PI);ctx.fill()
    return canvas.toDataURL().split(',')[1]
  })
  await page.setInputFiles('#dish-photo',{name:'dish.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await page.locator('#dish-preview').waitFor()
  await page.fill('#dish-credit','Test cook')
  await page.check('#dish-approved')
  await page.locator('#family-publish').click()
  await page.locator('#publish-status a').waitFor()
  const before=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).find(r=>r.title==='Sample Photo Keep'))
  assert.equal(!!before.familyPhoto,true)
  assert.equal(before.familyPhoto.credit,'Test cook')
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByText('In the cookbook',{exact:true}).waitFor()
  assert.equal(await confirm.getByRole('button',{name:'Done'}).count(),1)
  assert.equal(await confirm.getByRole('button',{name:'Delete draft'}).count(),0)
  const after=await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).find(r=>r.title==='Sample Photo Keep'))
  assert.equal(after.yield,'1 bowl')
  assert.equal(!!after.familyPhoto,true)
  assert.equal(after.familyPhoto.credit,'Test cook')
  assert.equal(after.familyPhoto.data,before.familyPhoto.data)
})

test('B3 confirm-view publish asks before sharing and keeps a declined recipe private',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',1280,800)
  page.setDefaultTimeout(15000)
  const saved=await readRecipe(page,worker,{
    title:'Sample Share Prompt',yield:'1 bowl',
    ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats',uncertain:false}],
    steps:['Stir.'],uncertain_spans:[],abstained:false
  })
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.getByRole('button',{name:'Done'}).waitFor()
  page.removeAllListeners('dialog')
  const dialogs=[]
  page.on('dialog',dialog=>{dialogs.push(dialog.message());dialog.dismiss()})
  await confirm.getByRole('button',{name:'Done'}).click()
  await page.locator('#private-status').getByText(/stays private until you publish/).waitFor()
  assert.equal(dialogs.length,1)
  assert.match(dialogs[0],/Share this approved revision of “Sample Share Prompt” with every household in the family cookbook\?/)
  const stored=await page.evaluate(async id=>{
    const rows=await fetch('/api/revisions',{cache:'no-store'}).then(r=>r.json())
    const row=rows.find(item=>item.captureId===id)
    return fetch('/api/revisions/'+row.id,{cache:'no-store'}).then(r=>r.json())
  },saved.id)
  assert.equal(stored.approved,true)
  assert.equal(stored.published,false)
  assert.equal(await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).some(r=>r.title==='Sample Share Prompt')),false)
  const publish=page.locator('#confirm-publish')
  await publish.waitFor()
  page.removeAllListeners('dialog')
  page.on('dialog',dialog=>dialog.accept())
  await publish.click()
  await page.locator('#private-status').getByText('Saved — all caught up! No more recipes waiting for review.').waitFor()
  assert.equal(await page.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).some(r=>r.title==='Sample Share Prompt'&&r.familyRevision)),true)
})

test('audit #167 cookbook review links open the checklist without a capture 404',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const page=await login('cook',1280,800)
  const failed=[]
  page.on('response',res=>{if(res.status()===404&&res.url().includes('/api/captures/'))failed.push(res.url())})
  await page.goto(origin+'/index.html#cookbook')
  await page.getByRole('button',{name:'View recipe'}).first().click()
  const link=page.getByRole('link',{name:/Help check this recipe|Edit \/ check recipe/})
  await link.click()
  await page.locator('#editor').waitFor()
  await page.getByText('Pick a recipe to start.').waitFor({state:'detached'}).catch(()=>{})
  assert.equal(await page.getByText('This recipe is not ready to review yet.').count(),0)
  assert.deepEqual(failed,[])
  assert.ok(await page.locator('#editor h2').count())
})
