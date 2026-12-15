'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const choices=require('./meal-choices.js')
const totals=vm.runInNewContext(fs.readFileSync(__dirname+'/ingredients.js','utf8')+'\nKitchenTotals')
const oats={kind:'exact',key:'o',name:'oats',unit:'cup',quantity:'1/2',raw:'1/2 cup oats',confirmed:true}
const manual={kind:'manual',key:'m',raw:'1 cup water',confirmed:true}
function family(id,lines) {
  return {familyRevision:true,id:'family-'+id,revisionId:id,status:'reviewed',title:'Oats',
    planning:{approved:id,published:id,openEssential:0,eligible:true,lines}}
}
const recipe=family('r1',[oats,manual])
test('private gating fails closed on pending, stale or unpublished records without changing legacy eligibility',()=>{
  for(const update of [{approved:null},{published:null},{approved:'old'},{openEssential:1},{eligible:false}]){
    const r={...recipe,planning:{...recipe.planning,...update}}
    assert.equal(choices.ready(r),false)
    assert.equal(choices.find([r],'Prep').length,0)
    assert.deepEqual(choices.shoppingEntries([{id:r.id,batches:1}],[r]),[])
  }
  for(const r of require('./recipes-preview.json'))assert.equal(choices.ready(r),r.status==='reviewed')
})
test('projection scales exactly once, manual measurements stay manual and pantry state stays separate',()=>{
  for(const [batches,expected] of [[0.5,12],[2,48],[3,72]]){
    const entries=choices.shoppingEntries([{id:recipe.id,batches}],[recipe])
    assert.equal(entries[0].batches,1)
    const {groups}=totals.analyze(entries)
    const exact=groups.find(x=>!x.manual),check=groups.find(x=>x.manual)
    assert.equal(groups.length,2)
    assert.equal(exact.amount,expected)
    assert.match(check.details[0],/1 cup water/)
    assert.equal(totals.shopping(groups,{[exact.key]:{baseAmount:expected}}).length,1)
    assert.equal(totals.shopping(groups,{}).length,2)
  }
})
test('missing or overlapping components contribute no partial totals',()=>{
  const link={kind:'component',key:'a',raw:'half batch',ref:'r1',batches:'1/2',confirmed:true}
  const parent=family('r2',[link])
  const entries=()=>choices.shoppingEntries([{id:parent.id,batches:3}],[parent,recipe])
  assert.equal(totals.analyze(entries()).groups.find(x=>!x.manual).amount,36)
  for(const ref of ['missing','r2','r1']){
    parent.planning.lines=[link,{...link,key:'b',ref}]
    assert.ok(totals.analyze(entries()).groups.every(x=>x.manual))
  }
})
test('thumbnail upload rejects unapproved, mislabeled or malformed files',async()=>{
  const {thumbnail}=await import('./family/reviews/publication.js')
  assert.equal(thumbnail(undefined),null)
  for(const photo of [null,{}, {approved:true,credit:'Demo',data:'file.jpg'},
    {approved:true,credit:'Demo',data:'data:image/jpeg;base64,'+Buffer.alloc(120).toString('base64')}])
    assert.throws(()=>thumbnail(photo,'Test',1),{status:400})
})
