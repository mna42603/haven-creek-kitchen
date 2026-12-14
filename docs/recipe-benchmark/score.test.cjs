const {test}=require('node:test'),assert=require('node:assert/strict');
const {score,groups}=require('./score.cjs');
function fixture(){
  const ref=Array.from({length:30},(_,i)=>({
    id:String(i),group:groups[Math.floor(i/5)],hashes:[String(i).padStart(64,'0')],
    fields:[{id:'a',amount:'1/2',unit:'cup',style:i<10?'print':i<20?'hand':'cursive'}]
  }));
  const run=ref.map(r=>({id:r.id,restored:[...r.hashes],fields:[{...r.fields[0]}]}));
  return {ref,run};
}
test('complete synthetic data never grants automatic release',()=>{
  const {ref,run}=fixture();
  assert.equal(score(ref,run).status,'MANUAL_REVIEW_REQUIRED');
  assert.equal(score(ref.slice(1),run.slice(1)).status,'HOLD');
});
test('absent cases and explicit abstentions stay in the denominator',()=>{
  const {ref,run}=fixture();
  run.pop();run[10].fields=[{id:'a',abstain:true}];
  const r=score(ref,run);
  assert.deepEqual(r.handwritten,{expected:20,correct:18,missing:1,abstained:1,wrong:0});
  assert.equal(r.byStyle.cursive.missing,1);
  assert.equal(r.status,'HOLD');
});
test('exact threshold and unflagged substitutions',()=>{
  const {ref,run}=fixture();
  Object.assign(run[20].fields[0],{amount:'112',uncertain:true});
  assert.equal(score(ref,run).status,'MANUAL_REVIEW_REQUIRED');
  run[20].fields[0].uncertain=false;
  assert.equal(score(ref,run).status,'HOLD');
});
test('unrounded print rate, unit changes and extra fields',()=>{
  const {ref,run}=fixture();
  for(let i=1;i<90;i++){
    const f={...ref[0].fields[0],id:String(i)};
    ref[0].fields.push(f);run[0].fields.push({...f});
  }
  Object.assign(run[0].fields[0],{unit:'tbsp',uncertain:true});
  assert.equal(score(ref,run).byStyle.print.correct,98);
  assert.equal(score(ref,run).status,'HOLD');
  run[0].fields[0].unit='cup';
  run[0].fields.push({id:'extra',amount:'1',unit:'g'});
  assert.equal(score(ref,run).extra,1);
  assert.equal(score(ref,run).status,'HOLD');
});
test('restore mismatch and duplicate IDs cannot pass',()=>{
  const {ref,run}=fixture();
  run[0].restored=[];
  assert.equal(score(ref,run).recovered,29);
  assert.equal(score(ref,run).status,'HOLD');
  assert.throws(()=>score(ref,[...run,run[0]]));
  assert.throws(()=>score(ref,[{...run[1],fields:[{id:'a',abstain:true,amount:'1'}]}]));
});
