// Browser helpers for identity context changes. Server originals and drafts stay intact.
export function clearPrivateClientState(userId){
  const id=typeof userId==='string'?userId:''
  const localKeys=[
    'hcf-review-v1','hcf-recipes-seen-v1','hcf-preview-v1',
    id?'hcf-review-v1-'+id:'',id?'hcf-recipes-seen-v1-'+id:''
  ].filter(Boolean)
  try{
    for(const key of localKeys)localStorage.removeItem(key)
  }catch{}
  const sessionKeys=['hcf-review-focus','hcf-review-from','hcf-review-notice','hcf-review-next','hcf-resume-hint','hcf-private-view']
  try{
    for(const key of sessionKeys)sessionStorage.removeItem(key)
  }catch{}
  if(!id||typeof indexedDB==='undefined')return Promise.resolve()
  return new Promise(resolve=>{
    const open=indexedDB.open('hcf-originals-v1-'+id,1)
    open.onupgradeneeded=()=>open.result.createObjectStore('sources')
    open.onerror=open.onblocked=()=>resolve()
    open.onsuccess=()=>{
      const db=open.result
      try{
        const tx=db.transaction('sources','readwrite')
        tx.oncomplete=()=>resolve()
        tx.onabort=()=>resolve()
        tx.objectStore('sources').clear()
      }catch{resolve()}
      finally{db.close()}
    }
  })
}

if(typeof window!=='undefined'){
  window.KitchenIdentity={clearPrivateClientState}
}
