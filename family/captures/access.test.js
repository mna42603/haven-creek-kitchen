import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmodSync,linkSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {privateRoot,writePrivate} from './access.js'
import './cleanup.test.js'

const windows=process.platform==='win32'
function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'private-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
function share(path){
  if(windows)execFileSync('icacls.exe',[path,'/grant','*S-1-1-0:(R)'],{stdio:'ignore'})
  else chmodSync(path,statSync(path).isDirectory()?0o750:0o640)
}
test('private root, inherited files, restart and isolated restore',t=>{
  const dir=sandbox(t),root=privateRoot(join(dir,'source'))
  const file=join(root,'example.part')
  writePrivate(file,'sample')
  assert.throws(()=>writePrivate(file,'second'),{code:'EEXIST'})
  assert.equal(privateRoot(root),root)
  const restored=privateRoot(join(dir,'restored'))
  writePrivate(join(restored,'example'),readFileSync(file))
  assert.equal(privateRoot(restored),restored)
  assert.equal(readFileSync(join(restored,'example'),'utf8'),'sample')
})
for(const entry of ['','original','staged.part']){
  test('refuse shared '+(entry||'directory')+' without changing it',t=>{
    const root=privateRoot(join(sandbox(t),'private'))
    if(entry)writePrivate(join(root,entry),'sample')
    assert.equal(privateRoot(root),root)
    share(join(root,entry))
    assert.throws(()=>privateRoot(root),/Private capture/)
    assert.throws(()=>privateRoot(root),/Private capture/)
  })
}
test('refuse a linked root, redirected ancestor and hard-linked original',t=>{
  const base=sandbox(t),root=privateRoot(join(base,'root')),link=join(base,'alias')
  symlinkSync(root,link,windows?'junction':'dir')
  assert.throws(()=>privateRoot(link),/Private capture/)
  assert.throws(()=>privateRoot(join(link,'child')),/Private capture/)
  writeFileSync(join(base,'other'),'sample',{mode:0o600})
  linkSync(join(base,'other'),join(root,'link'))
  assert.throws(()=>privateRoot(root),/Private capture/)
})
