/* Optional art layer for issue #153. Hand the caller-owned canvas and an already
   authorized local preview to paint(). No polling, controls, persistence or timers. */
(function (host) {
 'use strict';
 const layers = ['source-card','ink-strokes','brass-lens','flag-line','review-frame','draft-rules','bookmark','icon-attention','icon-hold'];
 function preload(base='assets/scan/', width=1536){
   const files=[['book',width<=768?'cookbook-768.webp':'cookbook-1536.webp'],...layers.map(k=>[k,k+'.svg'])];
   return Promise.all(files.map(([key,file])=>new Promise((ok,fail)=>{
     const image=new Image();
     image.onload=()=>ok([key,image]);
     image.onerror=()=>fail(new Error('Unavailable cookbook layer '+key));
     image.src=base+file;
   }))).then(rows=>Object.fromEntries(rows));
 }
 function paint(canvas,assets,input={}){
   const ctx=canvas.getContext('2d');
   const {mode,preview,point,title,lines,stamp,flagIndex}=input;
   const layer=(key,x,y,w,h)=>ctx.drawImage(assets[key],x,y,w,h);
   const hasPage=preview&&(preview.naturalWidth||preview.width)>0&&(preview.naturalHeight||preview.height)>0;
   const zoom=mode==='zoom',review=mode==='ready',hold=mode==='offline'||mode==='queued';
   const failed=mode==='manual'||mode==='uploadFailed';
   const drawText=(s,x,y,font,color,maxWidth,center=false)=>{
     ctx.font=font;ctx.fillStyle=color;ctx.textAlign=center?'center':'left';
     let chars=Array.from(String(s).slice(0,200));
     if(ctx.measureText(chars.join('')).width>maxWidth){
       while(chars.length && ctx.measureText(chars.join('')+'…').width>maxWidth)chars.pop();
       chars.push('…');
     }
     ctx.fillText(chars.join(''),x,y);
   };
   ctx.save();
   try {
     ctx.setTransform(canvas.width/1536,0,0,canvas.height/1024,0,0);
     ctx.clearRect(0,0,1536,1024);layer('book',0,0,1536,1024);
     if(hasPage){
       const pw=preview.naturalWidth||preview.width,ph=preview.naturalHeight||preview.height;
       const scale=Math.min(494/pw,561/ph),w=pw*scale,h=ph*scale;
       const x=463-w/2,y=479-h/2;
       ctx.drawImage(preview,x,y,w,h);
       // Require a verified point in the exact, orientation-corrected preview.
       if(zoom&&point&&[point.x,point.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)){
         const cx=x+point.x*w,cy=y+point.y*h;
         const lx=Math.min(589,Math.max(330,cx)),ly=Math.min(644,Math.max(273,cy));
         ctx.save();
         ctx.beginPath();ctx.arc(lx,ly,101,0,Math.PI*2);ctx.clip();
         ctx.fillStyle='#fff8e8';ctx.fillRect(lx-102,ly-102,204,204);
         ctx.drawImage(preview,lx-(cx-x)*2.25,ly-(cy-y)*2.25,w*2.25,h*2.25);ctx.restore();
         layer('brass-lens',lx-126,ly-126,355,380);
       }
     }else{
       ctx.save();ctx.translate(461,483);ctx.rotate(-.055);
       layer('source-card',-263,-218,526,405);
       if(!['upload','uploadFailed'].includes(mode))layer('ink-strokes',-263,-218,526,405);
       ctx.restore();
     }
     if(hold)layer('bookmark',1015,87,120,248);
     if(hold||failed)layer(failed?'icon-attention':'icon-hold',1003,419,144,144);
     if(['upload','saved','unknown'].includes(mode)||hold||failed)return;
     if(title)drawText(title,1066,267,'italic bold 64px Georgia, serif','#203b2d',469,true);
     if(Array.isArray(lines)&&lines.length){
       for(const [i,line] of lines.slice(0,5).entries()){
         if(i===flagIndex&&(zoom||review)) layer('flag-line',822,314+67*i,492,74.8);
         drawText(line,839,364+i*67,'44px "Liberation Serif", Georgia, "DejaVu Serif", serif','#283b2b',i===flagIndex?377:472);
       }
     }else layer('draft-rules',821,273,497,457);
     if(review&&stamp){
       ctx.save();ctx.translate(1067,754);ctx.rotate(-.055);
       layer('review-frame',-198,-52,396,104);
       drawText(stamp,0,14,'bold 43px sans-serif','#38593b',345,true);ctx.restore();
     }
   } finally {ctx.restore();}
 }
 const moduleAPI={preload,paint};
 if(typeof module!=='undefined'&&module.exports)module.exports=moduleAPI;
 else host.CookbookArt=moduleAPI;
})(globalThis);
