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
      } else if (method==='DELETE') {
        body=undefined
      } else {
        headers['Content-Type']='application/json'
        body=JSON.stringify(body??{})
      }
    }
    const response=await fetch(url,{method,headers,body,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(90000)})
    if (!response.ok) {
      if (response.status===401) FamilyKitchen.leave()
      const message={
        401:'Sign in again to resume.',403:'Check your sign-in before retrying.',
        404:'This draft is unavailable.',409:'Another save came first. Your changes are still here. Unpublish a cookbook recipe before deleting its draft.',
        413:'The file count or size limit was exceeded.',415:'Check the original file format.',
        429:'The cloud re-read limit is reached. Local reading is unchanged.'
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
    list:async()=>{
      const data=await call('/api/captures')
      return Array.isArray(data)?data:Array.isArray(data?.captures)?data.captures:[]
    },
    counts:async()=>{
      const data=await call('/api/captures')
      return data&&data.counts?data.counts:{waiting:0,active:0,readyForReview:0,completed:0}
    },
    create:clientId=>call('/api/captures','POST',{clientId}),
    read:id=>call(path(id)),
    pending:async()=>{
      const data=await call('/api/captures');
      const rows=Array.isArray(data)?data:Array.isArray(data?.captures)?data.captures:[];
      return rows.filter(row=>row&&row.job&&(row.job.state==='queued'||row.job.state==='leased'||row.job.state==='done'||row.job.state==='manual'));
    },
    save:(id,changes)=>call(path(id),'PATCH',changes),
    remove:id=>call(path(id),'DELETE'),
    submit:(id,version,retry=false)=>call(path(id)+'/submit','POST',{version,retry}),
    cloudReread:(id,version)=>call(path(id)+'/cloud-reread','POST',{version,confirm:true}),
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
