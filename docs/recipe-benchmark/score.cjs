'use strict';
const fs=require('node:fs');
const groups=['print','book','block','cursive','card','multipage'];
const styles=['print','hand','cursive'];
const valid=s=>typeof s==='string'&&s.trim().length>0;
const hash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
function index(rows){
  if(!Array.isArray(rows))throw Error('Expected array');
  const map=new Map();
  for(const row of rows){
    if(!valid(row?.id)||map.has(row.id))throw Error('Missing or duplicate ID');
    map.set(row.id,row);
  }
  return map;
}
function count(){return {expected:0,correct:0,missing:0,abstained:0,wrong:0}}
function score(ref,run){
  const cases=index(ref),outputs=index(run);
  const buckets=Object.fromEntries(groups.map(k=>[k,0]));
  const byStyle=Object.fromEntries(styles.map(k=>[k,count()]));
  const byGroup=Object.fromEntries(groups.map(k=>[k,count()]));
  const handwritten=count(),sources=new Set();
  let expectedFiles=0,recovered=0,extra=0,unflaggedWrong=0;
  for(const [id,r] of cases){
    if(!groups.includes(r.group))throw Error('Unknown group');
    buckets[r.group]++;
    const o=outputs.get(id);
    outputs.delete(id);
    if(!Array.isArray(r.hashes)||!r.hashes.length||!r.hashes.every(hash))throw Error('Missing reference files');
    if(r.hashes.some(h=>sources.has(h)))throw Error('Source reused across recipes');
    for(const h of r.hashes)sources.add(h);
    expectedFiles+=r.hashes.length;
    if(o?.restored?.length===r.hashes.length)
      recovered+=r.hashes.filter((h,i)=>o.restored[i]===h).length;
    const fields=index(r.fields),pred=index(o?o.fields:[]);
    if(!fields.size)throw Error('Missing reference amounts');
    for(const [key,f] of fields){
      if(!styles.includes(f.style)||!valid(f.amount)||!valid(f.unit))throw Error('Invalid reference field');
      const p=pred.get(key);
      pred.delete(key);
      if(p?.abstain===true&&(p.amount!=null||p.unit!=null))throw Error('Abstention contains a guess');
      const result=!p?'missing':p.abstain===true?'abstained':
        p.amount===f.amount&&p.unit===f.unit?'correct':'wrong';
      if(result==='wrong'&&p.uncertain!==true)unflaggedWrong++;
      const counters=[byStyle[f.style],byGroup[r.group]];
      if(f.style!=='print')counters.push(handwritten);
      for(const bucket of counters){bucket.expected++;bucket[result]++}
    }
    extra+=pred.size;
  }
  if(outputs.size)throw Error('Unexpected recipe ID');
  const coverage=Object.values(buckets).every(n=>n===5)&&Object.values(byStyle).every(c=>c.expected>0);
  const meets=(c,percent)=>c.expected>0&&100*c.correct>=percent*c.expected;
  const pass=coverage&&meets(byStyle.print,99)&&meets(handwritten,95)&&
    !extra&&!unflaggedWrong&&recovered===expectedFiles;
  return {buckets,byStyle,byGroup,handwritten,expectedFiles,recovered,extra,unflaggedWrong,
    status:pass?'MANUAL_REVIEW_REQUIRED':'HOLD'};
}
module.exports={score,groups};
if(require.main===module){
  try{
    const read=path=>JSON.parse(fs.readFileSync(path,'utf8'));
    const report=score(read(process.argv[2]),read(process.argv[3]));
    console.log(JSON.stringify(report,null,2));
    if(report.status==='HOLD')process.exitCode=1;
  }catch{console.error('Invalid private benchmark input. Check the schema, case IDs and source hashes.');process.exitCode=2}
}
