import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
const fixture=existsSync(new URL('./browser-fixture.js',import.meta.url))?await import('./browser-fixture.js'):null

async function publishFromPage(page,title){
  return page.evaluate(async title=>{
    const api=FamilyKitchen.captureAPI
    const capture=await api.create('unpublish-toast')
    const canvas=document.createElement('canvas')
    canvas.width=320;canvas.height=200
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff';ctx.fillRect(0,0,320,200)
    ctx.fillStyle='#111';ctx.font='20px serif';ctx.fillText(title,20,60)
    const blob=await new Promise(resolve=>canvas.toBlob(resolve))
    const file=await api.upload(capture.id,'front',new File([blob],'toast.png',{type:'image/png'}))
    const saved=await api.save(capture.id,{version:capture.version,fields:{
      title,yield:'1 serving',ingredients:'2 slices bread\n1 tbsp butter\n1 tsp cinnamon sugar',instructions:'Toast and spread.'
    },pages:[{id:'p',sourceId:file.id,crop:[0,0,1,1]}]})
    async function send(path,body){
      const response=await fetch('/api/revisions'+path,{method:'POST',headers:{
        'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard
      },body:JSON.stringify(body)})
      if(!response.ok)throw Error(path+' '+response.status)
      return response.json()
    }
    let rev=await send('',{captureId:saved.id,version:saved.version})
    const exact=[
      {kind:'exact',name:'bread',quantity:'2',unit:'slice'},
      {kind:'exact',name:'butter',quantity:'1',unit:'tbsp'},
      {kind:'exact',name:'cinnamon sugar',quantity:'1',unit:'tsp'}
    ]
    for(const q of rev.questions){
      rev=await send('/'+rev.id+'/decisions',{version:rev.version,field:q.field,outcome:'yes',
        line:q.kind==='ingredient'?exact[+q.field.split('.')[1]]:undefined})
    }
    rev=await send('/'+rev.id+'/approve',{version:rev.version})
    await fetch('/api/revisions/'+rev.id+'/publish',{method:'POST',headers:{
      'Content-Type':'application/json','X-Kitchen-Guard':FamilyKitchen.guard
    },body:JSON.stringify({version:rev.version})})
    return rev.id
  },title)
}

test('cookbook delete asks for confirmation, cancels with Escape, and removes the recipe',{
  skip:fixture?fixture.skip:'Requires browser fixture'
},async t=>{
  const {login,origin}=await fixture.browsers(t)
  const cook=await login('cook',390,844,true)
  await publishFromPage(cook,'Cinnamon Toast')
  await cook.goto(origin+'/index.html#cookbook')
  await cook.fill('#search','Cinnamon Toast')
  const card=cook.locator('article').filter({hasText:'Cinnamon Toast'}).first()
  await card.getByRole('button',{name:'View recipe'}).click()
  await cook.getByRole('button',{name:'Delete'}).click()
  const dialog=cook.locator('dialog.recipe-remove-dialog')
  await dialog.waitFor()
  assert.equal(await dialog.evaluate(el=>el.open),true)
  const box=await dialog.boundingBox()
  assert.ok(box.width<=390 && box.height<=844)
  await cook.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  await cook.evaluate(()=>{
    const style=document.createElement('style')
    style.textContent='html{font-size:32px !important}'
    document.head.append(style)
  })
  for(const name of ['Unpublish','Delete']){
    const trigger=cook.getByRole('button',{name,exact:true})
    await trigger.click()
    await dialog.waitFor()
    const opened=await dialog.evaluate(el=>{
      const title=el.querySelector('#recipe-remove-title')
      const titleBox=title.getBoundingClientRect()
      const dialogBox=el.getBoundingClientRect()
      return {
        scrollTop:el.scrollTop,
        titleVisible:titleBox.top>=dialogBox.top-1 && titleBox.bottom<=dialogBox.bottom+1 && titleBox.height>0,
        focused:document.activeElement===title
      }
    })
    assert.equal(opened.scrollTop,0,name+' '+JSON.stringify(opened))
    assert.equal(opened.titleVisible,true,name+' '+JSON.stringify(opened))
    assert.equal(opened.focused,true,name+' '+JSON.stringify(opened))
    await cook.keyboard.press('Escape')
    await dialog.waitFor({state:'detached'})
    assert.equal(await trigger.evaluate(el=>el===document.activeElement),true,name+' should regain focus')
  }
  await cook.getByRole('button',{name:'Delete'}).click()
  await cook.locator('dialog.recipe-remove-dialog').getByRole('button',{name:'Delete recipe'}).click()
  await cook.locator('dialog.recipe-remove-dialog').waitFor({state:'detached'})
  await cook.locator('#cookbook-library').waitFor()
  await cook.waitForFunction(async()=>!(await (await fetch('/recipes-preview.json')).json()).some(r=>r.familyRevision&&r.title==='Cinnamon Toast'))
  await cook.fill('#search','Cinnamon Toast')
  assert.equal(await cook.locator('#recipes article').filter({hasText:'Cinnamon Toast'}).count(),0)
})

test('GET /plan opens the meal plan and sign-out succeeds from an active session',{
  skip:fixture?fixture.skip:'Requires browser fixture'
},async t=>{
  const {login,origin}=await fixture.browsers(t)
  const cook=await login('cook',1280,800)
  const failed=[]
  cook.on('response',res=>{if(res.url().includes('/plan')&&res.status()===404)failed.push(res.url())})
  await cook.goto(origin+'/plan')
  await cook.locator('#plan').waitFor()
  assert.equal(await cook.locator('#plan').isHidden(),false)
  assert.deepEqual(failed,[])
  await cook.getByRole('button',{name:'Sign out'}).click()
  await cook.locator('#email').waitFor()
  const again=await cook.goto(origin+'/')
  assert.match(await again.text(),/Family sign-in/)
})
