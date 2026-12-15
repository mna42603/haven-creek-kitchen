// Injected by the private service only. Keep the public scanner network-free.
window.FamilyKitchen.captureAPI=(()=>{
  const path=id=>'/api/captures/'+encodeURIComponent(id)
  async function call(url,method='GET',body,binary=false) {
    const headers={}
    if (method!=='GET') {
      headers['X-Kitchen-Guard']=FamilyKitchen.guard
      if (method==='PUT') {
        headers['Content-Type']=body.type
        headers['X-Source-Name']=encodeURIComponent(body.name)
      } else {
        headers['Content-Type']='application/json'
        body=JSON.stringify(body)
      }
    }
    const response=await fetch(url,{method,headers,body,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(90000)})
    if (!response.ok) {
      const message={
        401:'Sign in again to resume.',403:'Check your sign-in before retrying.',
        404:'This draft is unavailable.',409:'Another save came first. Your changes are still here.',
        413:'The file count or size limit was exceeded.',415:'Check the original file format.'
      }[response.status]
      throw Object.assign(Error(message||'Could not save. Check the connection.'),{status:response.status})
    }
    return binary?response.blob():response.json()
  }
  async function verify(file,record) {
    const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
    const hex=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
    if (record.size!==file.size || hex!==record.sha256) throw Error('The original did not match. Retry the transfer.')
  }
  return {
    list:()=>call('/api/captures'),
    create:clientId=>call('/api/captures','POST',{clientId}),
    read:id=>call(path(id)),
    remove:(id,version)=>call(path(id),'DELETE',{version}),
    save:(id,changes)=>call(path(id),'PATCH',changes),
    submit:(id,version,retry=false)=>call(path(id)+'/submit','POST',{version,retry}),
    async upload(id,key,file) {
      const record=await call(path(id)+'/sources/'+encodeURIComponent(key),'PUT',file)
      await verify(file,record)
      return record
    },
    async source(id,record) {
      const blob=await call(path(id)+'/sources/'+encodeURIComponent(record.id),'GET',undefined,true)
      await verify(blob,record)
      return new File([blob],record.name||'original',{type:record.type})
    }
  }
})()

// The private scanner supplies the saved-scan picker. Leave other pages alone.
document.addEventListener('DOMContentLoaded',()=>{
  const archive=document.getElementById('archive'),picker=document.getElementById('drafts')
  if(!archive||!picker)return
  const button=document.createElement('button')
  button.type='button'
  button.textContent='Delete saved scan'
  archive.append(button)
  button.onclick=async()=>{
    const id=picker.value
    if(!id||button.disabled)return
    button.disabled=true
    const api=FamilyKitchen.captureAPI
    try{
      const draft=await api.read(id)
      if(!confirm('Delete “'+(draft.fields.title||'Untitled scan')+'” and its private originals and reviews? Published recipes stay in the cookbook. This reloads the scanner and cannot be undone.'))return
      const result=await api.remove(id,draft.version)
      for(const option of [...picker.options])if(option.value===id)option.remove()
      archive.hidden=!picker.options.length
      if(result.cleanupPending)alert('Scan removed. Local file cleanup is pending. Restart the service to retry.')
      try{
        const copy=await RecipeSources.storage('capture-in-progress')
        if(copy?.draft?.id===id)await RecipeSources.storage('capture-in-progress',null)
      }catch{alert('Scan removed. Sign out to clear your local copy.')}
      location.reload()
    }catch(err){
      alert(err.status===409?'This scan changed. Reopen it before deleting.':'Could not confirm deletion. Refresh your saved scans.')
    }finally{button.disabled=false}
  }
})
