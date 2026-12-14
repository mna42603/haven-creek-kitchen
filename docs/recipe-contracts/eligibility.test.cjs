const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const kt=vm.runInNewContext(fs.readFileSync(__dirname+'/../../ingredients.js','utf8')+'\nKitchenTotals');
const {evaluate}=require('./eligibility.cjs');
const oats={key:'a',raw:'½ cup oats',confirmed:true,kind:'exact',name:'oats',unit:'cup',quantity:'½',group:'Filling'};
const rev=(id,lines)=>({approved:id,published:id,openEssential:0,lines});
const run=(lines,opts={},scale='1',optional=false)=>evaluate('v1',new Map([['v1',{...rev('v1',lines),...opts}]]),scale,optional);
test('exact batch scaling flows into existing calculator once',()=>{
  for(const [b,q] of [['1/2','1/4'],['2','1'],['3','3/2']]){
    const {lines}=run([oats],{},b);
    assert.equal(lines[0].quantity_text,q);
    assert.equal(lines[0].group,'Filling');
    const totals=kt.analyze([{recipe:{title:'Fixture',ingredients:lines},batches:1}]);
    assert.equal(totals.groups[0].amount,({'1/2':12,'2':48,'3':72})[b]);
  }
  assert.equal(run([{...oats,quantity:'1 1/3'}],{},'3').lines[0].quantity_text,'4');
  assert.equal(run([{...oats,quantity:'0.25'}]).lines[0].quantity_text,'1/4');
});
test('revision-specific approval, testing and publication are independent',()=>{
  for(const flags of [{approved:'old'},{published:null},{openEssential:1},{approved:null,tested:true}])
    assert.equal(run([oats],flags).eligible,false);
  assert.equal(run([oats],{tested:false}).eligible,true);
});
test('recognition disagreement, strikes and abstentions require a human decision',()=>{
  for(const evidence of [{raw:'112',alternatives:['1/2']},{raw:null,abstain:true},{raw:'2',struck:true},{raw:'1',uncertain:true}]){
    const bad={...oats,quantity:'112',evidence};
    assert.equal(run([bad]).eligible,false);
    assert.equal(run([{...bad,resolved:true,quantity:'1/2'}]).lines[0].quantity_text,'1/2');
  }
});
test('unresolved options and overlapping sources never give partial totals',()=>{
  for(const change of [{quantity:'1–2'},{quantity:'1/0'},{choice:['A','B']},{unit:'T'},{unit:'can'},{key:'a'},{kind:'formula'},{confirmed:false}]){
    const r=run([oats,{...oats,key:'b',...change}]);
    assert.equal(r.eligible,false);assert.deepEqual(r.lines,[]);
  }
  const salt={raw:'salt to taste',key:'s',confirmed:true,kind:'manual',optional:true};
  assert.deepEqual(run([oats,salt]).manual,[]);
  assert.deepEqual(run([oats,salt],{},'1',true).manual,[salt.raw]);
});
test('volume conversions preserve tsp vs tbsp and keep grams separate',()=>{
  const {lines}=run(['teaspoons','tbsp','g'].map((unit,i)=>({...oats,unit,key:String(i),quantity:'1',raw:'1 '+unit+' oats'})));
  const totals=kt.analyze([{recipe:{title:'Fixture',ingredients:lines},batches:1}]);
  assert.deepEqual(Array.from(totals.groups,g=>g.amount).sort(),[1,4]);
});
test('missing seasoning, conversion, cycles and repeated component evidence',()=>{
  const link={key:'link',kind:'component',ref:'blend',batches:'1/2',raw:'half a batch of seasoning',confirmed:true};
  const map=new Map([['main',rev('main',[link])]]);
  assert.equal(evaluate('main',map).eligible,false);
  map.set('blend',rev('blend',[oats]));
  assert.equal(evaluate('main',map,'3').lines[0].quantity_text,'3/4');
  assert.equal(evaluate('main',map).lines.length,1);
  map.get('main').lines.push({...link,key:'other'});
  assert.deepEqual(evaluate('main',map).checks,['overlap']);
  map.get('main').lines.pop();
  map.set('blend',rev('blend',[{...link,key:'back',ref:'main'}]));
  assert.deepEqual(evaluate('main',map).checks,['cycle']);
});
