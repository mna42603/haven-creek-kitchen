'use strict';
// Executable specification for reviewed revisions. Never infer approval from OCR.
const fractions = {'½':'1/2','¼':'1/4','¾':'3/4','⅓':'1/3','⅔':'2/3','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'};
const units = new Map(Object.entries({
  cup:'cup',cups:'cup',teaspoon:'tsp',teaspoons:'tsp',tsp:'tsp',
  tablespoon:'tbsp',tablespoons:'tbsp',tbsp:'tbsp',g:'g',kg:'kg',oz:'oz',
  lb:'lb',ml:'ml',l:'l',qt:'qt',count:'count'
}));
function rational(n,d){
  if(n<=0n||d<=0n)throw Error('quantity');
  let a=n,b=d;
  while(b)[a,b]=[b,a%b];
  return [n/a,d/a];
}
function amount(value){
  if(typeof value!=='string'||value.length>32)throw Error('quantity');
  const s=value.replace(/[½¼¾⅓⅔⅛⅜⅝⅞]/g,c=>' '+fractions[c]).trim();
  const m=s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
  if(m)return rational(BigInt(m[1]||0)*BigInt(m[3])+BigInt(m[2]),BigInt(m[3]));
  if(!/^\d+(?:\.\d+)?$/.test(s))throw Error('quantity');
  return rational(BigInt(s.replace('.','')),10n**BigInt((s.split('.')[1]||'').length));
}
function times([a,b],[c,d]){return rational(a*c,b*d)}
function format([a,b]){return b===1n?String(a):a+'/'+b}
function evaluate(root,catalog,batches='1',includeOptional=false){
  const checks=[],manual=[],lines=[],seen=new Set();
  function visit(id,scale,ancestors){
    const r=catalog.get(id);
    if(!r){checks.push('missing component');return}
    if(ancestors.has(id)){checks.push('cycle');return}
    if(!id||r.approved!==id||r.published!==id||r.openEssential!==0||
       !Array.isArray(r.lines)||!r.lines.length){checks.push('revision');return}
    const path=new Set([...ancestors,id]);
    for(const line of r.lines){
      if(!line?.key||seen.has(line.key)){checks.push('overlap');continue}
      seen.add(line.key);
      if(line.optional===true&&!includeOptional)continue;
      const ev=line.evidence;
      const uncertain=ev&&(ev.abstain||ev.uncertain||ev.struck||!ev.raw||ev.alternatives?.length);
      if(line.confirmed!==true||!line.raw?.trim()||(uncertain&&line.resolved!==true)){
        checks.push('review');continue
      }
      if(line.kind==='manual'){manual.push(line.raw);continue}
      if(line.kind==='component'){
        if(!line.ref||line.quantity||line.unit){checks.push('component');continue}
        visit(line.ref,times(scale,amount(line.batches)),path);
        continue
      }
      const unit=units.get(line.unit);
      if(line.kind!=='exact'||!unit||!line.name?.trim()||line.ref||line.range||line.choice){
        checks.push('unresolved');continue
      }
      const quantity_text=format(times(scale,amount(line.quantity)));
      lines.push({text:line.raw,ingredient:line.name,quantity_text,unit,group:line.group||''});
    }
  }
  try{visit(root,amount(batches),new Set())}catch{checks.push('invalid input')}
  return {eligible:!checks.length,checks,manual,lines:checks.length?[]:lines};
}
module.exports={evaluate};
