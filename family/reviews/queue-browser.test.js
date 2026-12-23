import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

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

async function overflow(page){
  return page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)
}

async function openQueue(page,origin,zoom){
  await page.goto(origin+'/review.html')
  if(zoom)await page.addStyleTag({content:'html{font-size:32px !important}'})
  await page.locator('#review-queue-title').waitFor()
}

test('mobile review queue opens each waiting scan with one matching count',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const first=await seed(page)
  await finish(page,worker,first,{
    title:'Skillet Buttermilk Biscuits',yield:'8 biscuits',
    ingredients:[{raw:'2 cups flour',quantity:'2',unit:'cup',item:'flour',uncertain:true,review_reasons:['Check the flour']}],
    steps:['Bake.'],uncertain_spans:[],abstained:false
  })
  const second=await page.evaluate(async()=>{
    const api=FamilyKitchen.captureAPI
    const c=await api.create('toast-queue')
    const canvas=document.createElement('canvas')
    canvas.width=320;canvas.height=200
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff';ctx.fillRect(0,0,320,200)
    ctx.fillStyle='#111';ctx.font='20px serif';ctx.fillText('Cinnamon Sugar Toast',16,60)
    const blob=await new Promise(resolve=>canvas.toBlob(resolve))
    const file=await api.upload(c.id,'front',new File([blob],'toast.png',{type:'image/png'}))
    return api.save(c.id,{version:c.version,fields:{title:'Cinnamon Sugar Toast',yield:'2 slices',
      ingredients:'2 slices bread',instructions:'Toast.'},pages:[{id:'p',sourceId:file.id,crop:[0,0,1,1]}]})
  })
  await finish(page,worker,second,{
    title:'Cinnamon Sugar Toast',yield:'2 slices',
    ingredients:[{raw:'2 slices bread',quantity:'2',unit:'slice',item:'bread',uncertain:false,review_reasons:[]}],
    steps:['Toast.'],uncertain_spans:[],abstained:false
  })

  for(const zoom of [false,true]){
    await openQueue(page,origin,zoom)
    assert.equal(await overflow(page),true,'overflow at '+(zoom?'200%':'100%'))
    const cards=page.locator('.review-queue-card')
    await cards.first().waitFor()
    const count=await cards.count()
    const sub=await page.locator('#review-queue-sub').textContent()
    assert.match(sub,new RegExp('^'+count+' scanned recipes? (is|are) waiting for you\\.$'))
    assert.equal(await page.locator('#review-tracker').count(),0)
    assert.equal(await page.locator('.pizza-batch-drawer').count(),0)
    for(let i=0;i<count;i++){
      const card=cards.nth(i)
      const title=await card.locator('strong').textContent()
      const pill=await card.locator('.review-status-pill').textContent()
      await card.tap()
      await page.locator('#review-focus-title').waitFor()
      assert.equal(await page.locator('#review-focus-title').textContent(),title)
      const counters=page.locator('.confirm-counter')
      assert.equal(await counters.count(),1)
      const text=await counters.textContent()
      assert.match(text,/^(Nothing to double-check\. Review and save\.|1 ingredient to double-check|\d+ ingredients to double-check)$/)
      assert.equal(await page.getByText(/to double-check|Nothing to double-check/).count(),1)
      if(pill==='Ready to save')assert.equal(text,'Nothing to double-check. Review and save.')
      else{
        const n=pill==='1 ingredient to check'?1:+pill.split(' ')[0]
        assert.equal(text,n===1?'1 ingredient to double-check':n+' ingredients to double-check')
      }
      assert.equal((await page.locator('#private-status').textContent()).includes('Working...'),false)
      assert.equal(await overflow(page),true)
      await page.getByRole('link',{name:/Back to queue/}).tap()
      await page.locator('#review-queue-title').waitFor()
      const opened=page.locator('.review-queue-card').filter({hasText:title})
      await opened.waitFor()
      const captureId=await opened.getAttribute('data-capture')
      await page.waitForFunction(id=>document.activeElement&&document.activeElement.dataset.capture===id,captureId)
      assert.equal(await page.evaluate(()=>document.activeElement&&document.activeElement.dataset.capture||document.activeElement.id),
        captureId)
    }
    await page.locator('#review-completed-link').tap()
    await page.locator('#review-completed-title').waitFor()
    await page.getByRole('link',{name:'← Back to queue'}).tap()
    await page.locator('#review-queue-title').waitFor()
    await page.locator('#review-archive-link').tap()
    await page.locator('#queue').waitFor()
    await page.getByRole('button',{name:'Save a file to share'}).waitFor()
    await page.getByRole('link',{name:'← Back to Ready to review'}).tap()
    await page.locator('#review-queue-title').waitFor()
  }
})

test('delete draft dialog cancels with Escape and removes the draft',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await finish(page,worker,saved,{
    title:'Skillet Buttermilk Biscuits',yield:'8 biscuits',
    ingredients:[{raw:'2 cups flour',quantity:'2',unit:'cup',item:'flour',uncertain:false,review_reasons:[]}],
    steps:['Bake.'],uncertain_spans:[],abstained:false
  })
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await page.addStyleTag({content:'html{font-size:32px !important}'})
  const trigger=page.getByRole('button',{name:'Delete draft'})
  await trigger.waitFor()
  await trigger.tap()
  const dialog=page.locator('#delete-draft-dialog')
  await dialog.waitFor()
  assert.equal(await dialog.evaluate(el=>el.scrollTop),0)
  assert.equal(await page.locator('#delete-draft-title').evaluate(el=>el===document.activeElement),true)
  assert.equal(await overflow(page),true)
  await page.keyboard.press('Escape')
  assert.equal(await dialog.evaluate(el=>el.open),false)
  assert.equal(await trigger.evaluate(el=>el===document.activeElement),true)
  await trigger.tap()
  await page.locator('#delete-draft-confirm').tap()
  await page.locator('#review-queue-title').waitFor()
  const notice=page.locator('#private-status').getByText('Draft deleted.')
  await notice.waitFor()
  assert.equal(await notice.isVisible(),true)
  assert.equal((await page.locator('#private-status').textContent()).includes('Working...'),false)
  assert.equal(await page.locator('.review-queue-card').count(),0)
  assert.match(await page.locator('#review-queue-sub').textContent(),/Nothing to review right now/)
})

test('unpublished cookbook drafts show Delete draft and can be removed',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await finish(page,worker,saved,{
    title:'Cinnamon Sugar Toast',yield:'2 slices',
    ingredients:[{raw:'2 slices bread',quantity:'2',unit:'slice',item:'bread',uncertain:false,review_reasons:[]}],
    steps:['Toast.'],uncertain_spans:[],abstained:false
  })
  const published=await page.evaluate(async id=>{
    async function send(path,body){
      const response=await fetch('/api/revisions'+path,{method:'POST',headers:{
        'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard
      },body:JSON.stringify(body)})
      if(!response.ok)throw Error(path+' '+response.status)
      return response.json()
    }
    const capture=await FamilyKitchen.captureAPI.read(id)
    let rev=await send('',{captureId:id,version:capture.version})
    for(const q of rev.questions)rev=await send('/'+rev.id+'/decisions',{field:q.field,outcome:'yes',version:rev.version,
      line:q.kind==='ingredient'?{kind:'manual'}:undefined})
    rev=await send('/'+rev.id+'/approve',{version:rev.version})
    await fetch('/api/revisions/'+rev.id+'/publish',{method:'POST',headers:{
      'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard
    },body:JSON.stringify({version:rev.version})})
    return rev
  },saved.id)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  await page.locator('#review-focus-title').waitFor()
  assert.equal(await page.getByRole('button',{name:'Delete draft'}).count(),0)
  assert.equal(await page.getByRole('button',{name:'Save to cookbook'}).count(),0)
  await page.getByText('In the cookbook',{exact:true}).waitFor()
  await page.getByRole('link',{name:'Open in cookbook'}).waitFor()
  await page.evaluate(async rev=>{
    const response=await fetch('/api/revisions/'+rev.id+'/unpublish',{method:'POST',headers:{
      'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard
    },body:JSON.stringify({version:rev.version})})
    if(!response.ok)throw Error('unpublish '+response.status)
  },published)
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const trigger=page.getByRole('button',{name:'Delete draft'})
  await trigger.waitFor()
  assert.equal(await trigger.isVisible(),true)
  await trigger.tap()
  await page.locator('#delete-draft-confirm').tap()
  await page.locator('#review-queue-title').waitFor()
  const notice=page.locator('#private-status').getByText('Draft deleted.')
  await notice.waitFor()
  assert.equal(await notice.isVisible(),true)
  const gone=await page.evaluate(async id=>{
    const response=await fetch('/api/captures/'+encodeURIComponent(id),{cache:'no-store'})
    return response.status
  },saved.id)
  assert.equal(gone,404)
})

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

test('queue header contrast, status clearing and older tools stack',{skip},async t=>{
  const {login,origin,worker}=await browsers(t)
  const page=await login('cook',390,844,true)
  page.setDefaultTimeout(15000)
  const saved=await seed(page)
  await finish(page,worker,saved,{
    title:'Skillet Buttermilk Biscuits',yield:'8 biscuits',
    ingredients:[{raw:'2 cups flour',quantity:'2',unit:'cup',item:'flour',uncertain:true,review_reasons:['Check the flour']}],
    steps:['Bake.'],uncertain_spans:[],abstained:false
  })
  for(const size of [{width:390,height:844},{width:1280,height:800}]){
    await page.setViewportSize(size)
    await page.goto(origin+'/review.html')
    await page.locator('#review-queue-title').waitFor()
    await page.locator('.review-queue-card').first().waitFor()
    const header=await page.locator('.review-queue-head').evaluate(el=>{
      const s=getComputedStyle(el)
      const h1=getComputedStyle(el.querySelector('h1'))
      const sub=getComputedStyle(el.querySelector('#review-queue-sub'))
      const privacy=getComputedStyle(el.querySelector('.review-privacy'))
      const pageBg=getComputedStyle(document.body).backgroundColor
      return {bg:s.backgroundColor,h1:h1.color,sub:sub.color,privacy:privacy.color,pageBg}
    })
    assert.notEqual(header.bg,'rgb(22, 56, 46)')
    const surface=header.bg==='rgba(0, 0, 0, 0)'||header.bg==='transparent'?header.pageBg:header.bg
    assert.ok(contrastRatio(header.h1,surface)>=4.5,JSON.stringify(header))
    assert.ok(contrastRatio(header.sub,surface)>=4.5,JSON.stringify(header))
    assert.ok(contrastRatio(header.privacy,surface)>=4.5,JSON.stringify(header))
    assert.equal((await page.locator('#private-status').textContent()).includes('Working...'),false)
    const layout=await page.evaluate(()=>{
      const completed=document.getElementById('review-completed-link').getBoundingClientRect()
      const older=document.querySelector('.review-older-label').getBoundingClientRect()
      return {completedBottom:completed.bottom,olderTop:older.top,direction:getComputedStyle(document.querySelector('.review-secondary')).flexDirection}
    })
    assert.equal(layout.direction,'column')
    assert.ok(layout.olderTop>=layout.completedBottom-1,JSON.stringify(layout))
    await page.locator('.review-queue-card').first().tap()
    await page.locator('#review-focus-title').waitFor()
    assert.equal((await page.locator('#private-status').textContent()).includes('Working...'),false)
    const before=await page.locator('.confirm-counter').textContent()
    if(before==='1 ingredient to double-check'){
     await page.getByRole('button',{name:'Looks right'}).tap()
     await page.locator('.confirm-counter').getByText('Nothing to double-check. Review and save.').waitFor()
     await page.locator('.confirm-line.is-saving').waitFor({state:'hidden'}).catch(()=>{})
    }else assert.equal(before,'Nothing to double-check. Review and save.')
  }
})
