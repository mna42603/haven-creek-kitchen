'use strict';
// One short-lived worker per page keeps image buffers off the UI thread.
// GNU Ocrad uses character shapes, with no learned model. Source and GPLv3:
// https://registry.npmjs.org/ocrad.js/-/ocrad.js-0.0.1.tgz
self.onmessage=async ({data:page})=>{
 try{
  importScripts('assets/ocrad.js');
 }catch{postMessage({error:'Could not load the print reader. Check your connection or paste the text.'});return;}
 try{
  const {width:w,height:h,data}=page;
  // Threshold against the surrounding paper to reduce shadows.
  const stride=w+1, sums=new Uint32Array(stride*(h+1));
  for(let y=0;y<h;y++){
   let total=0;
   for(let x=0;x<w;x++){
    const i=4*(y*w+x),k=(y+1)*stride+x+1;
    total+=(data[i]+2*data[i+1]+data[i+2])>>2;
    sums[k]=sums[k-stride]+total;
   }
  }
  // Look for a continuous light sheet surrounded by darker, textured edges.
  const avg=(x,y)=>{
   const k=y*stride+x;
   return (sums[k+12*stride+12]-sums[k+12*stride]-sums[k+12]+sums[k])/144;
  };
  const center=[],edge=[];
  for(let y=0;y+12<h;y+=12)for(let x=0;x+12<w;x+=12){
   const dist=Math.min(x/w,y/h,(w-x-12)/w,(h-y-12)/h);
   if(dist>.2)center.push(avg(x,y));
   else if(dist<.04)edge.push(avg(x,y));
  }
  function median(values){return values.sort((a,b)=>a-b)[values.length>>1];}
  const paper=median(center),border=median(edge);
  const framed=paper-border>30;
  const cutoff=border+(paper-border)*.38;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const a=Math.max(0,x-18),b=Math.min(w,x+19),c=Math.max(0,y-18),d=Math.min(h,y+19);
   const mean=(sums[d*stride+b]-sums[c*stride+b]-sums[d*stride+a]+sums[c*stride+a])/((b-a)*(d-c));
   const i=4*(y*w+x);
   data[i]=data[i+1]=data[i+2]=(!framed||mean>cutoff)&&(data[i]+2*data[i+1]+data[i+2])/4<mean-(framed?36:22)?0:255;
  }
  const text=OCRAD(page).trim();
  if(!/[a-z]{3}/i.test(text))throw Error();
  postMessage({text});
 }catch{postMessage({error:'No clear print found. Try a closer, straight photo with even light.'});}
};
