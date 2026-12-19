'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('./scan-progress.js');
const {view}=globalThis.ScanProgress;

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
 assert.match(offline.availability,/Waiting for desktop reader/);
 assert.match(offline.availability,/safely saved/);

 const ready=view({state:'done',stage:'ready',stageLabel:'Ready for review',progressPct:100});
 assert.equal(ready.ready,true);
 assert.equal(ready.review,true);
 assert.equal(ready.pending,false);

 const failed=view({state:'manual',stage:'manual',progressPct:100});
 assert.equal(failed.failed,true);
 assert.match(failed.availability,/could not finish/);
});
