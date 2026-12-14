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
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const a=Math.max(0,x-18),b=Math.min(w,x+19),c=Math.max(0,y-18),d=Math.min(h,y+19);
   const mean=(sums[d*stride+b]-sums[c*stride+b]-sums[d*stride+a]+sums[c*stride+a])/((b-a)*(d-c));
   const i=4*(y*w+x);
   data[i]=data[i+1]=data[i+2]=(data[i]+2*data[i+1]+data[i+2])/4<mean-22?0:255;
  }
  const text=OCRAD(page).trim();
  if(!/[a-z]{3}/i.test(text))throw Error();
  postMessage({text});
 }catch{postMessage({error:'No clear print found. Try a closer, straight photo with even light.'});}
};
