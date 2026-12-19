import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
const fixture=existsSync(new URL('./browser-fixture.js',import.meta.url))?await import('./browser-fixture.js'):null

test('owner deliberately shares a credited thumbnail and another household plans that revision',{
  skip:fixture?fixture.skip:'Requires #35'
},async t=>{
  const {login,origin}=await fixture.browsers(t)
  const cook=await login('cook',390,844,true)
  const capture=await fixture.seed(cook)
  const approved=await cook.evaluate(async capture=>{
    async function send(path,body){
      const r=await fetch('/api/revisions'+path,{method:'POST',headers:{'Content-Type':'application/json',
        'X-Kitchen-Guard':FamilyKitchen.guard},body:JSON.stringify(body)})
      if(!r.ok)throw Error('Setup '+r.status)
      return r.json()
    }
    let rev=await send('',{captureId:capture.id,version:capture.version})
    for(const q of rev.questions)rev=await send('/'+rev.id+'/decisions',{field:q.field,outcome:'yes',version:rev.version,
      line:q.kind==='ingredient'?{kind:'exact',name:'oats',unit:'cup',quantity:'1'}:undefined})
    return send('/'+rev.id+'/approve',{version:rev.version})
  },capture)
  await cook.goto(origin+'/review.html')
  await cook.locator('#private-work').getByText(/View approved recipe/).tap()
  await cook.locator('#family-publication summary').tap()
  const png=await cook.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=800;canvas.height=600
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#887766';ctx.fillRect(0,0,800,600)
    ctx.fillStyle='#ffeedd';ctx.beginPath();ctx.arc(400,300,145,0,2*Math.PI);ctx.fill()
    return canvas.toDataURL().split(',')[1]
  })
  await cook.setInputFiles('#dish-photo',{name:'dish.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await cook.locator('#dish-preview').waitFor()
  assert.equal(await cook.locator('#family-publish').isDisabled(),true)
  await cook.fill('#dish-credit','Test cook')
  await cook.check('#dish-approved')
  assert.ok(await cook.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const response=cook.waitForResponse(r=>r.url().endsWith('/publish')&&r.request().method()==='POST')
  await cook.tap('#family-publish')
  assert.equal((await response).status(),200)
  await cook.locator('#publish-status a').waitFor()
  const other=await login('other',1280,800,true)
  await other.goto(origin+'/index.html#cookbook')
  await other.fill('#search','Oat bowl')
  const card=other.locator('article').filter({hasText:'Oat bowl'}).first()
  await card.getByText('Contributed by cook').waitFor()
  await card.getByText(/Photo by Test cook/).waitFor()
  await card.scrollIntoViewIfNeeded()
  const img=card.locator('img')
  await img.evaluate(img=>img.decode())
  assert.deepEqual(await img.evaluate(i=>[i.naturalWidth,i.naturalHeight]),[640,480])
  await card.getByRole('button',{name:'Add Oat bowl to meal plan'}).tap()
  assert.equal(await other.inputValue('#choose'),'family-'+approved.id)
  await other.fill('#choose-batches','2')
  await other.tap('#add')
  await other.locator('#requirements').getByText(/2 cup oats/).first().waitFor()
  assert.ok(await other.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})
