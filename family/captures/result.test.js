import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {workerResult} from './result.js'

const pages=[{id:'p1'}]
const line={pageId:'p1',box:[0,0,1,1],engine:'synthetic',uncertain:false,reason:null,raw:'oats',alternatives:[]}

test('worker results keep allow-listed cloud metadata and drop unknown keys',()=>{
  const saved=workerResult({
    version:2,pipeline:'v1',hashes:['abc'],worker:'demo',resultId:'r1',timingMs:12,
    ignored:'PRIVATE',
    engines:[{name:'cloud',version:'1',failed:false,extra:'PRIVATE'}],
    pages:[{pageId:'p1',status:'ok',extra:'PRIVATE'}],
    evidence:[{...line,hidden:'PRIVATE'}],
    recipe:{title:'Oats',ingredients:[{raw:'1 cup oats',quantity:'1',unit:'cup',item:'oats'}],steps:['Stir.']},
    quality:{pipeline_version:'four-pass-1',pass2_json_status:'ok',ingredient_count:1,flagged_count:0},
    transcription:'1 cup oats',
    readerEngine:'cloud_fallback',readerModel:'synthetic-flagship',readerTier:'flagship',readerReason:'manual'
  },pages)
  assert.equal(saved.readerEngine,'cloud_fallback')
  assert.equal(saved.readerModel,'synthetic-flagship')
  assert.equal(saved.readerTier,'flagship')
  assert.equal(saved.readerReason,'manual')
  assert.equal(saved.recipe.title,'Oats')
  assert.equal(saved.quality.pipeline_version,'four-pass-1')
  assert.equal(saved.transcription,'1 cup oats')
  assert.deepEqual(saved.engines,[{name:'cloud',version:'1',failed:false}])
  assert.deepEqual(saved.evidence,[line])
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE/)
})

test('worker results reject oversized evidence and readings',()=>{
  assert.equal(workerResult({evidence:[{...line,raw:'a'.repeat(501)}]},pages),null)
  assert.equal(workerResult({evidence:[{...line,reason:'b'.repeat(129),uncertain:true}]},pages),null)
  assert.equal(workerResult({evidence:[{...line,confidence:2}]},pages),null)
  assert.equal(workerResult({evidence:[{...line,alternatives:Array(6).fill('x')}]},pages),null)
  assert.equal(workerResult({evidence:Array(4097).fill(line)},pages),null)
})

test('recorded synthetic worker fixture still round-trips',()=>{
  const recorded=JSON.parse(readFileSync(new URL('../fixtures/worker-result.json',import.meta.url)))
  const saved=workerResult(recorded,[{id:'p1'}])
  assert.ok(saved)
  assert.equal(saved.evidence.length,recorded.evidence.length)
  assert.equal(saved.readerEngine,'local')
  assert.equal(saved.resultId,recorded.resultId)
})
