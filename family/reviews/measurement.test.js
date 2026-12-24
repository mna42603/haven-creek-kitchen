import {test} from 'node:test'
import assert from 'node:assert/strict'
import {decision} from './decisions.js'
function answer(value,quantity,unit='cup'){
  return decision({kind:'ingredient',value},{outcome:'yes',line:{kind:'exact',name:'fixture',quantity,unit}}, {})
}
test('refuse conflicting amounts and units before approval',()=>{
  for(const args of [['1/2 cup oats','112'],['½ cup oats','112'],['112 cups oats','1/2'],['1 tsp salt','1','tbsp'],['2 g flour','2','cup'],['1–2 cups water','1'],['2 T oil','2','tsp'],['1 cup or 2 cups water','1']])
    assert.throws(()=>answer(...args),{status:400})
})
test('allow equivalent exact quantities and deliberate manual checks',()=>{
  assert.equal(answer('1½ cups oats','1.5').line.quantity,'1.5')
  assert.equal(answer('1/2 cup oats','2/4').line.unit,'cup')
  assert.equal(answer('2 eggs','2','count').line.unit,'count')
  assert.equal(decision({kind:'ingredient',value:'Salt to taste'},{outcome:'yes',line:{kind:'manual'}},{}).line.kind,'manual')
})
