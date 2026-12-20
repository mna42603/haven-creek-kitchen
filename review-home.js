'use strict';
Promise.all(['recipes-preview.json','review-data.json'].map(p=>fetch(p,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json();}))).then(([recipes,meta])=>{let events=[],seen;try{events=JSON.parse(localStorage.getItem((globalThis.FamilyKitchen?.key('hcf-review-v1')??'hcf-review-v1'))||'{}').events||[];seen=JSON.parse(localStorage.getItem((globalThis.FamilyKitchen?.key('hcf-recipes-seen-v1')??'hcf-recipes-seen-v1'))||'null');}catch{}const latest=new Map(events.map(e=>[e.recipeId,e.after]));const questionIds=new Set(meta.records.filter(r=>r.questions.length).map(r=>r.id));const pending=recipes.filter(r=>{const local=latest.get(r.id);return local?['pending','working'].includes(local.state):r.status==='draft'||questionIds.has(r.id);}).length;const extra=[...latest].filter(([id])=>!recipes.some(r=>r.id===id));if(!Array.isArray(seen)){seen=meta.records.filter(r=>!r.recent).map(r=>r.id);try{localStorage.setItem((globalThis.FamilyKitchen?.key('hcf-recipes-seen-v1')??'hcf-recipes-seen-v1'),JSON.stringify(seen));}catch{}}const fresh=recipes.filter(r=>!seen.includes(r.id)).length;const done=[...latest.values()].filter(x=>x.state==='done').length;document.getElementById('review-count').textContent=(pending+extra.filter(([,x])=>x.state!=='done').length)+' recipes need a check';document.getElementById('new-count').textContent=(fresh+extra.filter(([id])=>!seen?.includes(id)).length)+' new recipes';document.getElementById('local-count').textContent=done?done+' ready to send on this device':'';document.getElementById('review-alert').hidden=false;}).catch(()=>{});

(function watchFamilyScans(){
 const family=globalThis.FamilyKitchen,api=family?.captureAPI;
 if(!family?.captures||!api?.list)return;
 let timer=null,wait=4000,stopped=false;
 const host=document.getElementById('review-alert');
 function box(){
  let el=document.getElementById('scan-home-progress');
  if(el)return el;
  el=document.createElement('div');
  el.id='scan-home-progress';
  el.className='scan-home-progress';
  el.hidden=true;
  if(host&&host.after)host.after(el);else document.body.append(el);
  return el;
 }
 function stop(){stopped=true;if(timer)clearTimeout(timer);timer=null;}
 function activeRow(rows){
  return rows.find(r=>r&&r.job&&r.job.state==='leased')
   ||rows.find(r=>r&&r.job&&r.job.state==='queued')
   ||rows.find(r=>r&&r.job&&r.job.state==='done')
   ||rows.find(r=>r&&r.job&&r.job.state==='manual')
   ||null;
 }
 async function tick(){
  timer=null;
  if(stopped||document.hidden){if(!stopped)timer=setTimeout(tick,wait);return;}
  let rows=[],counts={waiting:0,active:0,readyForReview:0,completed:0};
  try{rows=await api.list();}catch{rows=[];}
  try{if(api.counts)counts=await api.counts();}catch{}
  rows=Array.isArray(rows)?rows:[];
  const current=activeRow(rows);
  const el=box();
  if(!current){el.hidden=true;el.replaceChildren();wait=Math.min(12000,Math.round(wait*1.3));timer=setTimeout(tick,wait);return;}
  el.hidden=false;
  wait=4000;
  if(globalThis.ScanProgress){
   const previous=el.querySelector('.pizza-batch-drawer');
   const drawerOpen=!!(previous&&!previous.hidden);
   ScanProgress.mount(el,{
    job:current.job,counts,uploaded:true,captureId:current.id,title:current.title,showAddAnother:true,pages:current.pages,
    onBatch:drawer=>ScanProgress.fillBatch(drawer,rows)
   });
   if(drawerOpen){
    const drawer=el.querySelector('.pizza-batch-drawer');
    if(drawer){
     drawer.hidden=false;
     for(const chip of el.querySelectorAll('.pizza-chip'))chip.setAttribute('aria-expanded','true');
     ScanProgress.fillBatch(drawer,rows);
    }
   }
  }
  timer=setTimeout(tick,wait);
 }
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!stopped){if(timer)clearTimeout(timer);tick();}});
 addEventListener('pagehide',stop);
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',tick,{once:true});
 else tick();
})();
