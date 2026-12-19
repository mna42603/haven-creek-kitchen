'use strict';
(function(root){
 const pending=job=>job&&(job.state==='queued'||job.state==='leased');
 function view(job){
  if(!job||typeof job!=='object')return null;
  const stage=typeof job.stage==='string'?job.stage:(job.state==='done'?'ready':job.state==='manual'?'manual':job.state==='leased'?'reading_pages':job.state==='queued'?'queued':null);
  const pct=Number.isFinite(job.progressPct)?Math.max(0,Math.min(100,job.progressPct)):
   stage==='ready'||stage==='manual'||stage==='failed'?100:stage==='zoom_checking'?95:stage==='verifying'?90:stage==='structuring'?78:stage==='reading_pages'?40:8;
  const stageLabel=typeof job.stageLabel==='string'&&job.stageLabel?job.stageLabel:
   stage==='reading_pages'&&job.page&&job.totalPages>1?'Reading page '+job.page+' of '+job.totalPages:
   stage==='structuring'?'Structuring recipe…':
   stage==='verifying'?'Verifying ingredients & quantities…':
   stage==='zoom_checking'?'Checking fractions up close…':
   stage==='ready'?'Ready for review':
   stage==='failed'||stage==='manual'?'Type the recipe, or retry the reader':
   job.state==='leased'?'Reading now':'Queued for the reader';
  let availability=typeof job.availability==='string'?job.availability:'';
  if(!availability){
   if(job.workerOnline===false&&pending(job))
    availability='Waiting for desktop reader — your scan is safely saved and will start automatically when the desktop reader comes online';
   else if(job.state==='queued'&&job.queuePosition>=1)
    availability=job.queuePosition===1?'1 recipe ahead in queue':job.queuePosition+' recipes ahead in queue';
   else if(pending(job))availability='Usually ready in about a minute';
   else if(stage==='ready')availability='Ready for review';
   else if(stage==='failed'||stage==='manual')availability='The reader could not finish. Type the recipe, or retry when you are ready.';
  }
  const elapsed=Number.isFinite(job.elapsedSec)&&job.elapsedSec>0?' Working for '+job.elapsedSec+'s.':'';
  return {
   pending:pending(job),
   ready:job.state==='done'||stage==='ready',
   failed:job.state==='manual'||stage==='failed'||stage==='manual',
   stage,stageLabel,availability:availability+elapsed,progressPct:pct,
   review:job.state==='done'||stage==='ready'
  };
 }
 root.ScanProgress={view,pending};
})(globalThis);
