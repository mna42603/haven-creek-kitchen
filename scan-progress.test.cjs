'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('./scan-progress.js');
const {view,tracker,chipLabels,countsOf}=globalThis.ScanProgress;

test('scan progress view covers queued, active, offline, ready and failed states',()=>{
 const queued=view({state:'queued',stage:'queued',stageLabel:'Waiting for the desktop reader',
  progressPct:8,availability:'Usually ready in about a minute',workerOnline:true,queuePosition:0});
 assert.equal(queued.pending,true);
 assert.match(queued.stageLabel,/Waiting for the desktop reader/);
 assert.match(queued.availability,/about a minute/);

 const reading=view({state:'leased',stage:'reading_pages',page:2,totalPages:3,
  stageLabel:'Reading page 2 of 3',progressPct:46,availability:'Usually ready in about a minute',elapsedSec:12});
 assert.equal(reading.stageLabel,'Reading page 2 of 3');
 assert.match(reading.availability,/Working for 12s/);
 assert.equal(reading.progressPct,46);

 const offline=view({state:'queued',stage:'queued',workerOnline:false,progressPct:8});
 assert.match(offline.availability,/Waiting for desktop reader|Waiting for scanner/);
 assert.match(offline.availability,/safely saved|saved safely/);

 const ready=view({state:'done',stage:'ready',stageLabel:'Ready for review',progressPct:100});
 assert.equal(ready.ready,true);
 assert.equal(ready.review,true);
 assert.equal(ready.pending,false);

 const failed=view({state:'manual',stage:'manual',progressPct:100});
 assert.equal(failed.failed,true);
 assert.match(failed.availability,/could not finish/);
});

test('pizza tracker maps the five #135 stages and failure states',()=>{
 assert.equal(tracker(null,{uploaded:false}).label,'Uploaded');
 assert.equal(tracker({state:'queued',stage:'queued'}).label,'Queued');
 const reading=tracker({state:'leased',stage:'reading_pages',page:2,totalPages:3});
 assert.equal(reading.label,'Reading handwriting');
 assert.match(reading.live,/Reading page 2 of 3/);
 assert.equal(tracker({state:'leased',stage:'structuring'}).label,'Checking measurements');
 assert.equal(tracker({state:'leased',stage:'verifying'}).label,'Checking measurements');
 assert.equal(tracker({state:'leased',stage:'zoom_checking'}).label,'Checking measurements');
 const ready=tracker({state:'done',stage:'ready',flaggedCount:3});
 assert.equal(ready.label,'Ready to review');
 assert.equal(ready.flaggedCount,3);
 assert.match(ready.live,/3 ingredients to double-check/);
 const offline=tracker({state:'queued',stage:'queued',workerOnline:false});
 assert.match(offline.live,/Waiting for scanner/);
 assert.match(offline.live,/saved safely/);
 const failed=tracker({state:'manual',stage:'failed'});
 assert.equal(failed.failed,true);
 assert.match(failed.live,/Couldn't read this one/);
 const upload=tracker(null,{uploadFailed:true});
 assert.equal(upload.uploadFailed,true);
 assert.match(upload.live,/Couldn't upload yet/);
});

test('batch chips bind to waiting, readyForReview and completed counts',()=>{
 assert.deepEqual(countsOf({counts:{waiting:4,active:1,readyForReview:1,completed:0}}),
  {waiting:4,active:1,readyForReview:1,completed:0});
 assert.deepEqual(chipLabels({waiting:4,readyForReview:1,completed:0}).map(c=>c.label),
  ['4 waiting','1 ready to review']);
 assert.deepEqual(chipLabels({waiting:0,readyForReview:0,completed:2}).map(c=>c.label),
  ['0 waiting','0 ready to review','2 completed']);
});
