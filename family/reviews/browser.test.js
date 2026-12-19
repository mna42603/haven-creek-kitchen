import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

test('review a crop on desktop, correct on phone, resume by keyboard and approve privately',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const owner=await login('cook',1366,768)
  await seed(owner)
  await owner.goto(origin+'/review.html')
  const work=p=>p.locator('#private-work')
  const button=(p,name)=>work(p).getByRole('button',{name,exact:true})
  const fits=async p=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await work(owner).getByText(/Start review/).press('Enter')
  await work(owner).locator('canvas').waitFor()
  assert.equal(await work(owner).locator('canvas').getAttribute('width'),'200')
  await button(owner,'Show whole page').click()
  await button(owner,'Show crop').waitFor()
  assert.equal(await work(owner).locator('canvas').getAttribute('width'),'400')
  await work(owner).getByText('Assign a reviewer',{exact:true}).click()
  await work(owner).locator('details select').selectOption('guest')
  await button(owner,'Assign for 7 days').click()
  await work(owner).getByText('Assigned to guest').waitFor()
  const guest=await login('guest',390,844,true)
  await work(guest).getByText(/Resume review/).tap()
  await button(guest,'Next').tap()
  await button(guest,'Next').tap()
  await button(guest,'Correct').tap()
  await work(guest).getByLabel(/Correct this answer/).fill('1/2 cup oats')
  await work(guest).getByLabel(/memory or note/).fill('Sunday breakfast')
  await fits(guest)
  await button(guest,'Save answer').tap()
  await guest.getByText(/Correction saved/).waitFor()
  await owner.reload()
  await work(owner).getByText(/Resume review/).press('Enter')
  for(let i=0;i<5;i++){
    await work(owner).getByText('Question '+(i+1)+' of 5').waitFor()
    await button(owner,'Yes').press('Enter')
    if(i===2){
      await work(owner).getByText('1/2 cup oats',{exact:true}).first().waitFor()
      await work(owner).getByLabel(/How should we shop/).selectOption('exact')
      await work(owner).getByLabel('Ingredient name').fill('oats')
      await work(owner).getByLabel('Quantity',{exact:true}).fill('1/2')
      await work(owner).locator('.review-measure select').selectOption('cup')
    }
    await button(owner,'Save answer').press('Enter')
  }
  await button(owner,'Approve this revision').press('Enter')
  await owner.getByText(/Revision approved/).waitFor()
  await fits(owner)
  const other=await login('other',1280,800,true)
  await other.getByText('No private scans are ready to check.').waitFor()
  await fits(other)
  assert.equal(await other.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).some(r=>r.title==='Oat bowl')),false)
})

test('reviewers choose a real ingredient page and recipe markup stays text',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const page=await login('cook',1280,800)
  const saved=await seed(page)
  await page.evaluate(async c=>{
    await FamilyKitchen.captureAPI.save(c.id,{version:c.version,
      fields:{...c.fields,ingredients:'1 cup <i>oats</i>'},
      pages:[c.pages[0],{...c.pages[0],id:'back',side:'back'}]})
  },saved)
  await page.goto(origin+'/review.html')
  const work=page.locator('#private-work')
  const press=label=>work.getByRole('button',{name:label,exact:true}).click()
  await work.getByText(/Start review/).click()
  await press('Next')
  await press('Next')
  await work.locator('form').getByText('1 cup <i>oats</i>',{exact:true}).waitFor()
  assert.equal(await work.locator('i').count(),0)
  const select=work.getByLabel('Original page')
  assert.equal(await select.inputValue(),'')
  await select.selectOption('back')
  await press('Yes')
  await work.getByLabel(/How should we shop/).selectOption('manual')
  await press('Save answer')
  await work.getByText('Question 4 of 5').waitFor()
  await press('Previous')
  assert.equal(await work.getByLabel('Original page').inputValue(),'back')
})

import '../suite/browser.test.js'
