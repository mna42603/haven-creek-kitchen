'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('./fraction-review.js');
require('./scan-progress.js');
const {view,tracker,chipLabels,countsOf,verifiedPoint}=globalThis.ScanProgress;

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
 assert.equal(tracker(null,{uploaded:false}).theme,'Saved');
 assert.equal(tracker({state:'queued',stage:'queued'}).label,'Queued');
 assert.equal(tracker({state:'queued',stage:'queued'}).theme,'Tucked In');
 const reading=tracker({state:'leased',stage:'reading_pages',page:2,totalPages:3});
 assert.equal(reading.label,'Reading handwriting');
 assert.equal(reading.theme,'Deciphering Script');
 assert.match(reading.live,/Reading page 2 of 3/);
 assert.equal(tracker({state:'leased',stage:'structuring'}).label,'Checking measurements');
 assert.match(tracker({state:'leased',stage:'structuring'}).live,/Organizing the recipe/);
 assert.equal(tracker({state:'leased',stage:'structuring'}).theme,'Typesetting Card');
 assert.equal(tracker({state:'leased',stage:'verifying'}).label,'Checking measurements');
 assert.match(tracker({state:'leased',stage:'verifying'}).live,/Verifying amounts/);
 assert.equal(tracker({state:'leased',stage:'zoom_checking'}).label,'Checking measurements');
 assert.match(tracker({state:'leased',stage:'zoom_checking'}).live,/Checking handwriting up close/);
 assert.equal(tracker(null,{uploaded:true}).saved,true);
 assert.match(tracker(null,{uploaded:true}).live,/reader has not started/);
 const failedPct=tracker({state:'manual',stage:'failed',progressPct:100});
 assert.equal(failedPct.failed,true);
 assert.equal(failedPct.ready,false);
 const ready=tracker({state:'done',stage:'ready',flaggedCount:3});
 assert.equal(ready.label,'Ready to review');
 assert.equal(ready.theme,'Fresh Off the Press!');
 assert.equal(ready.flaggedCount,3);
 assert.match(ready.live,/3 ingredients to double-check/);
 const offline=tracker({state:'queued',stage:'queued',workerOnline:false});
 assert.match(offline.live,/Waiting for scanner/);
 assert.match(offline.live,/saved safely/);
 const failed=tracker({state:'manual',stage:'failed'});
 assert.equal(failed.failed,true);
 assert.equal(failed.theme,'An ink blot over this line');
 assert.match(failed.live,/Couldn't read this one/);
 const upload=tracker(null,{uploadFailed:true});
 assert.equal(upload.uploadFailed,true);
 assert.match(upload.live,/Couldn't upload yet/);
});

test('batch chips bind to waiting, readyForReview and completed counts',()=>{
 assert.deepEqual(countsOf({counts:{waiting:4,active:1,readyForReview:1,completed:0}}),
  {waiting:4,active:1,readyForReview:1,completed:0});
 assert.deepEqual(chipLabels({waiting:4,active:1,readyForReview:1,completed:0}).map(c=>c.label),
  ['4 waiting','1 reading now','1 ready to review']);
 assert.deepEqual(chipLabels({waiting:0,readyForReview:0,completed:2}).map(c=>c.label),
  ['2 completed']);
 assert.deepEqual(chipLabels({waiting:2,readyForReview:1,completed:1}).map(c=>c.label),
  ['2 waiting','1 ready to review','1 completed']);
 assert.deepEqual(chipLabels({waiting:2,active:1,readyForReview:1,completed:1}).map(c=>c.id),
  ['waiting','active','readyForReview','completed']);
});

test('verifiedPoint ignores four-pass placeholder boxes and keeps measured boxes',()=>{
 const pages=[{id:'page-front',sourceId:'src-front'}];
 const ingredient={raw:'1/3 cup brown sugar',uncertain:true};
 for(const box of [[0,0,1,0.5],[0,0.5,1,0.5],[0,0.4,1,0.01]]){
  const point=verifiedPoint({
   state:'done',stage:'ready',flaggedCount:1,
   result:{evidence:[{pageId:'page-front',box,raw:'1/3 cup brown sugar'}],recipe:{ingredients:[ingredient]}}
  },{pages});
  assert.equal(point,null,JSON.stringify(box));
 }
 const measured=verifiedPoint({
  state:'done',stage:'ready',flaggedCount:1,
  result:{evidence:[{pageId:'page-front',box:[0.12,0.34,0.42,0.08],raw:'1/3 cup brown sugar'}],recipe:{ingredients:[ingredient]}}
 },{pages});
 assert.ok(measured);
 assert.equal(measured.x,0.12+0.42/2);
 assert.equal(measured.y,0.34+0.08/2);
 assert.match(tracker(null,{uploaded:true}).live,/Saved on this device/);
});
