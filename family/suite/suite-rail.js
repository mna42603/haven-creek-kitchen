(function(){
  const rail=document.querySelector('[data-suite] .suite-apps')
  if(!rail)return
  const summary=rail.querySelector('summary')
  rail.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!rail.open)return
    event.preventDefault()
    rail.open=false
    if(summary)summary.focus()
  })
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!rail.open)return
    rail.open=false
    if(summary)summary.focus()
  })
})()
