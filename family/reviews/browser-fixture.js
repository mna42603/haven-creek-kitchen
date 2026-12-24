import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {kitchen} from '../server.js'

const require=createRequire(import.meta.url)
let chromium
try{({chromium}=require('playwright-core'))}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e}
export const skip=!chromium?'Supply playwright-core via NODE_PATH':
  !existsSync(new URL('../captures/store.js',import.meta.url))?'Requires #31':false

export async function browsers(t, extra={}) {
  const root=await mkdtemp(join(tmpdir(),'kitchen-ui-'))
  const reserve=createServer()
  reserve.listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const {port}=reserve.address()
  await new Promise(resolve=>reserve.close(resolve))
  const origin='http://127.0.0.1:'+port
  const inbox=new Map()
  const users=['cook','guest','other'].map(id=>({id,name:id,email:id+'@example.invalid'}))
  const workerToken='synthetic-'.repeat(4)
  const app=kitchen({enableReviews:true,enablePublication:true,origin,database:join(root,'test.db'),captureDirectory:join(root,'originals'),
    workerToken,send:(email,pin)=>inbox.set(email,pin),users,groups:[
      {id:'one',name:'One',members:['cook','guest']},{id:'two',name:'Two',members:['other']}],...extra})
  app.listen(port,'127.0.0.1')
  await once(app,'listening')
  let browser
  const errors=[]
  t.after(async()=>{
    await browser?.close()
    await new Promise(resolve=>{app.close(resolve);app.closeAllConnections()})
    await rm(root,{recursive:true,force:true})
    if (errors.length) throw Error(errors.join(', '))
  })
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
  async function login(id,width,height,touch=false) {
    const page=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:width<500})
    page.setDefaultTimeout(6000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('dialog',d=>d.accept())
    const email=id+'@example.invalid',request=page.context().request
    for (const path of ['/pin','/verify']){
      const res=await request.post(origin+path,{headers:{Origin:origin},data:{email,code:inbox.get(email)}})
      if(!res.ok())throw Error(path+' failed')
    }
    await page.goto(origin+'/review.html')
    return page
  }
  async function worker(path,body,headers={}) {
    const res=await fetch(origin+'/internal/jobs/'+path,{method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+workerToken,'Content-Type':'application/json',...headers},
      body:body?JSON.stringify(body):undefined})
    return {status:res.status,data:res.status===204?null:await res.json().catch(()=>null)}
  }
  return {login,origin,worker}
}

export async function seed(page) {
  await page.goto(new URL('/scan.html',page.url()).href)
  return page.evaluate(async()=>{
    const api=FamilyKitchen.captureAPI
    const c=await api.create('browser-test')
    const canvas=document.createElement('canvas')
    canvas.width=400;canvas.height=240
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff';ctx.fillRect(0,0,400,240)
    ctx.fillStyle='#111';ctx.font='22px serif';ctx.fillText('1/2 cup oats',30,70)
    const blob=await new Promise(resolve=>canvas.toBlob(resolve))
    const file=await api.upload(c.id,'front',new File([blob],'oats.png',{type:'image/png'}))
    return api.save(c.id,{version:c.version,fields:{title:'Oat bowl',yield:'1 bowl',ingredients:'1 cup oats',instructions:'Stir.'},
      pages:[{id:'p',sourceId:file.id,crop:[0,0,0.5,0.5]}]})
  })
}
