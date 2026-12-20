'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const FractionReview=require('./fraction-review.js');
require('./scan-progress.js');
const {lensMotion,sceneMode,tracker}=globalThis.ScanProgress;

const pages=[{id:'page-front',sourceId:'src-front'},{id:'page-back',sourceId:'src-back'}];

test('matches a flagged amount only when evidence has a real pageId and box',()=>{
 const ingredient={raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true};
 const evidence=[{pageId:'page-front',box:[0.12,0.34,0.4,0.08],raw:'1/3 cup brown sugar'}];
 const hit=FractionReview.matchIngredient(ingredient,evidence,pages);
 assert.equal(hit.pageId,'page-front');
 assert.deepEqual(hit.box,[0.12,0.34,0.4,0.08]);
 assert.equal(hit.matched,'evidence');
});

test('does not invent a location when only a flagged count exists',()=>{
 const job={state:'done',stage:'ready',flaggedCount:1,result:{recipe:{ingredients:[
  {raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true}
 ]}}};
 const plan=FractionReview.reviewPlan(job,pages);
 assert.equal(plan.flaggedCount,1);
 assert.equal(plan.hasFieldEvidence,false);
 assert.equal(plan.fallback,true);
 assert.equal(plan.regions[0].region,null);
 assert.equal(FractionReview.matchIngredient({raw:'1/3 cup brown sugar',pageId:'missing',box:[0.1,0.1,0.2,0.2]},[],pages),null);
 assert.equal(FractionReview.validBox([0.1,0.1,0,0.2]),false);
});

test('uses field-level pageId and box when the ingredient itself carries them',()=>{
 const hit=FractionReview.matchIngredient({
  raw:'1/3 cup brown sugar',pageId:'page-back',box:[0.2,0.5,0.3,0.1],uncertain:true
 },[],pages);
 assert.equal(hit.pageId,'page-back');
 assert.equal(hit.matched,'field');
});

test('rejects four-pass placeholder boxes as no measured location',()=>{
 const ingredient={raw:'1/3 cup brown sugar',quantity:'1/3',unit:'cup',item:'brown sugar',uncertain:true};
 for(const box of [[0,0,1,0.5],[0,0.5,1,0.5],[0,0.4,1,0.01],[0,0,1,1]]){
  assert.equal(FractionReview.placeholderBox(box),true,JSON.stringify(box));
  assert.equal(FractionReview.measuredBox(box),false,JSON.stringify(box));
  assert.equal(FractionReview.matchIngredient(ingredient,[{pageId:'page-front',box,raw:'1/3 cup brown sugar'}],pages),null);
 }
 const plan=FractionReview.reviewPlan({
  state:'done',stage:'ready',flaggedCount:1,
  result:{
   evidence:[{pageId:'page-front',box:[0,0.4,1,0.01],raw:'1/3 cup brown sugar'}],
   recipe:{ingredients:[ingredient]}
  }
 },pages);
 assert.equal(plan.hasFieldEvidence,false);
 assert.equal(plan.fallback,true);
 assert.equal(plan.regions[0].region,null);
 assert.equal(FractionReview.measuredBox([0.12,0.34,0.42,0.08]),true);
 assert.equal(FractionReview.matchIngredient(ingredient,[{pageId:'page-front',box:[0.12,0.34,0.42,0.08],raw:'1/3 cup brown sugar'}],pages).pageId,'page-front');
});

test('substring evidence matches only when uniquely unambiguous',()=>{
 const ingredient={raw:'1/3 cup brown sugar',uncertain:true};
 const unique=FractionReview.matchIngredient(ingredient,[
  {pageId:'page-front',box:[0.12,0.34,0.42,0.08],raw:'brown sugar'}
 ],pages);
 assert.equal(unique.pageId,'page-front');
 const ambiguous=FractionReview.matchIngredient(ingredient,[
  {pageId:'page-front',box:[0.12,0.34,0.42,0.08],raw:'brown sugar'},
  {pageId:'page-back',box:[0.2,0.5,0.3,0.1],raw:'1/3 cup brown sugar extra'}
 ],pages);
 assert.equal(ambiguous,null);
});

test('rejects malformed fraction amounts and blank corrections',()=>{
 assert.equal(FractionReview.amountIssue('1/3 cup'),'');
 assert.equal(FractionReview.amountIssue('1//3 cup'),'malformed');
 assert.equal(FractionReview.amountIssue('1/0 cup'),'malformed');
 assert.equal(FractionReview.amountIssue(''),'empty');
});

test('lens stays still when offline, waiting, paused or failed',()=>{
 assert.equal(lensMotion({state:'leased',stage:'zoom_checking',workerOnline:true},{},'zoom'),'active');
 assert.equal(lensMotion({state:'leased',stage:'zoom_checking',workerOnline:false},{},'zoom'),'still');
 assert.equal(lensMotion({state:'queued',stage:'queued',workerOnline:true},{},'zoom'),'still');
 assert.equal(lensMotion({state:'leased',stage:'zoom_checking',workerOnline:true},{paused:true},'zoom'),'still');
 assert.equal(lensMotion({state:'leased',stage:'reading_pages'},{},'reading'),'off');
 assert.equal(sceneMode(tracker({state:'leased',stage:'zoom_checking'}),{id:'checking'},{state:'leased',stage:'zoom_checking'}),'zoom');
 assert.equal(sceneMode(tracker({state:'leased',stage:'structuring'}),{id:'checking'},{state:'leased',stage:'structuring'}),'structuring');
 assert.equal(sceneMode(tracker({state:'leased',stage:'verifying'}),{id:'checking'},{state:'leased',stage:'verifying'}),'verifying');
});
