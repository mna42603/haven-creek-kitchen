import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'

test('desktop pilot uses isolated local data and console delivery, never production settings',{timeout:25000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kitchen-smoke-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const origin='http://127.0.0.1:43810'
  async function session(save,reader=false){
    const child=spawn(process.execPath,[fileURLToPath(new URL('./desktop.mjs',import.meta.url)),'--pilot',...(reader?['--reader','--native-pdf']:[])],{
      env:{...process.env,HOME:dir,LOCALAPPDATA:dir,KITCHEN_CONFIG:'missing.json',KITCHEN_BIND:'invalid'}
    })
    const exit=once(child,'exit')
    let output=''
    child.stdout.on('data',s=>output+=s)
    async function wait(re){
      for(let i=0;i<200&&child.exitCode===null;i++){
        const match=output.match(re)
        if(match)return match
        await new Promise(ok=>setTimeout(ok,35))
      }
      throw Error('Pilot did not respond. Check whether the desktop test port is occupied.')
    }
    try{
      await wait(/Ctrl\+C/)
      const email='owner@example.invalid'
      let cookie=''
      const post=(path,body)=>fetch(origin+path,{method:'POST',headers:{origin,cookie,'Content-Type':'application/json'},body:JSON.stringify(body)})
      assert.equal((await post('/pin',{email})).status,202)
      const code=(await wait(/PIN (\d{6})/))[1]
      const res=await post('/verify',{email,code})
      assert.equal(res.status,200)
      cookie=res.headers.get('set-cookie').split(';')[0]
      const html=await (await fetch(origin+'/',{headers:{cookie}})).text()
      const boot=JSON.parse(html.match(/id="family-data" type="application\/json">(.+?)<\/script>/)[1])
      assert.ok(boot.captures&&boot.reviews&&boot.publications)
      assert.equal(boot.recognition,reader)
      if(reader){
        const api=async(path,method='GET',data)=>{
          const pdf=Buffer.isBuffer(data)
          const r=await fetch(origin+'/api/captures'+path,{method,headers:{cookie,origin,
            'X-Kitchen-Guard':boot.guard,'Content-Type':pdf?'application/pdf':'application/json'},
            body:pdf?data:JSON.stringify(data)})
          assert.equal(r.status,200)
          return r.json()
        }
        const c=await api('','POST',{}),path='/'+c.id
        const {readFile}=await import('node:fs/promises')
        const file=await readFile(new URL('../worker/fixtures/clean_print.pdf',import.meta.url))
        const front=await api(path+'/sources/front','PUT',file)
        const saved=await api(path,'PATCH',{version:c.version,text:'Manual copy',pages:[{id:'front',sourceId:front.id}]})
        await api(path+'/submit','POST',{version:saved.version})
        child.stdin.write('\n')
        await wait(/Worker replied/)
        const result=await api(path)
        assert.equal(result.job.state,'done')
        assert.ok(result.job.result.evidence.length>0)
        assert.equal(result.text,'Manual copy')
        assert.doesNotMatch(output,/[a-f0-9]{64}/)
      }
      if(save){
        const data={plan:[],weeks:{},pantry:'test oats'}
        assert.equal((await post('/plan',{space:boot.space,guard:boot.guard,rev:0,data})).status,200)
      }else assert.equal(boot.initial.pantry,'test oats')
    }finally{
      if(child.exitCode===null)child.kill()
      await exit
    }
  }
  await session(true)
  await session(false)
  if(process.env.KITCHEN_TEST_PYTHON==='1')await session(false,true)
})
