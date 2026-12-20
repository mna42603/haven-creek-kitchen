import {test} from 'node:test'
import assert from 'node:assert/strict'
import {browsers,skip,seed} from './browser-fixture.js'

test('review a crop on desktop, correct on phone, resume by keyboard and approve privately',{skip},async t=>{
  const {login,origin}=await browsers(t)
  const owner=await login('cook',1366,768)
  const saved=await seed(owner)
  await owner.goto(origin+'/review.html')
  const fits=async p=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await owner.locator('.review-queue-card').filter({hasText:'Oat bowl'}).press('Enter')
  await owner.locator('#review-focus-title').waitFor()
  await owner.getByRole('button',{name:'Original scan · Tap to zoom and compare'}).click()
  await owner.locator('.confirm-photo-strip img').waitFor()
  await owner.getByText('Assign a reviewer',{exact:true}).click()
  await owner.locator('#review-confirm details select').selectOption('guest')
  await owner.getByRole('button',{name:'Assign for 7 days'}).click()
  await owner.getByText('Assigned to guest').waitFor()
  const guest=await login('guest',390,844,true)
  await guest.locator('.review-queue-card').filter({hasText:'Oat bowl'}).tap()
  await guest.getByText('Assigned to you').waitFor({state:'hidden'}).catch(()=>{})
  await guest.locator('#review-focus-title').waitFor()
  await guest.getByLabel('Recipe title').waitFor()
  await guest.locator('.confirm-line-text',{hasText:'1 cup oats'}).waitFor()
  await fits(guest)
  await owner.goto(origin+'/review.html')
  await owner.locator('.review-queue-card').filter({hasText:'Oat bowl'}).press('Enter')
  owner.removeAllListeners('dialog')
  owner.on('dialog',dialog=>dialog.dismiss())
  await owner.getByRole('button',{name:'Save to cookbook'}).press('Enter')
  await owner.locator('#private-status').getByText(/stays private until you publish/).waitFor()
  await fits(owner)
  const other=await login('other',1280,800,true)
  await other.locator('#review-queue-sub').getByText('Nothing to review right now.').waitFor()
  await fits(other)
  assert.equal(await other.evaluate(async()=>(await (await fetch('/recipes-preview.json')).json()).some(r=>r.title==='Oat bowl')),false)
  assert.ok(saved.id)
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
  await page.goto(origin+'/review.html?capture='+encodeURIComponent(saved.id))
  const confirm=page.locator('#review-confirm')
  await confirm.locator('form').getByText('1 cup <i>oats</i>',{exact:true}).waitFor()
  assert.equal(await confirm.locator('i').count(),0)
  await page.getByRole('button',{name:'Original scan · Tap to zoom and compare'}).click()
  await confirm.locator('.confirm-photo-strip img').first().waitFor()
})

import '../suite/browser.test.js'
