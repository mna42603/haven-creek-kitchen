import {test} from 'node:test'
import assert from 'node:assert/strict'
import {allowedStage, allowedWorkerStage, availability, progressPct, stageLabel} from './progress.js'

test('stage labels stay on the allow-list and describe page reads',()=>{
  assert.equal(allowedStage('reading_pages'),true)
  assert.equal(allowedStage('queued'),true)
  assert.equal(allowedWorkerStage('structuring'),true)
  assert.equal(allowedWorkerStage('zoom_checking'),true)
  assert.equal(allowedStage('zoom_checking'),true)
  assert.equal(allowedWorkerStage('queued'),false)
  assert.equal(allowedStage('DROP TABLE'),false)
  assert.equal(allowedStage('x'.repeat(40)),false)
  assert.equal(stageLabel('reading_pages',2,3),'Reading page 2 of 3')
  assert.equal(stageLabel('reading_pages',1,1),'Reading recipe page…')
  assert.equal(stageLabel('structuring'),'Structuring recipe…')
  assert.equal(stageLabel('verifying'),'Verifying ingredients & quantities…')
  assert.equal(stageLabel('zoom_checking'),'Checking fractions up close…')
  assert.equal(stageLabel('ready'),'Ready for review')
  assert.ok(progressPct('reading_pages',2,3)>progressPct('queued'))
  assert.ok(progressPct('zoom_checking')>progressPct('verifying'))
  assert.equal(progressPct('ready'),100)
})

test('availability messages cover queue, offline reader and retry',()=>{
  assert.match(availability({state:'queued',stage:'queued',workerOnline:false,queuePosition:0,now:0}),
    /Waiting for desktop reader/)
  assert.equal(availability({state:'queued',stage:'queued',workerOnline:true,queuePosition:1,now:0}),
    '1 recipe ahead in queue')
  assert.equal(availability({state:'queued',stage:'queued',workerOnline:true,queuePosition:0,now:0}),
    'Usually ready in about a minute')
  assert.match(availability({state:'manual',stage:'manual',workerOnline:true,queuePosition:0,now:0}),
    /could not finish/)
})
