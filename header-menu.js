'use strict';
document.addEventListener('click',event=>{
 const target=event.target;
 if(!(target instanceof Element))return;
 for(const menu of document.querySelectorAll('.nav-more[open]')){
  if(!menu.contains(target)||target.closest('.nav-more-panel button,.nav-more-panel a'))menu.open=false;
 }
});
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 const menu=document.querySelector('.nav-more[open]');
 if(menu){menu.open=false;menu.querySelector('summary').focus();}
});
