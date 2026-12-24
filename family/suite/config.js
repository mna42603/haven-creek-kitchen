// Suite mode comes from server config only. Query strings, cookies and Referer never enable it.

const APP_ID=/^[a-z][a-z0-9-]{0,31}$/
const LABEL=/^[\w .,&'+/-]{1,40}$/

export function escapeHtml(value){
  return String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
}

export function safePath(value){
  if(typeof value!=='string')return null
  const path=value.trim()
  if(!path.startsWith('/')||path.startsWith('//')||path.length>200)return null
  if(/[:\\?#\s<>'"]/.test(path)||path.includes('..')||path.includes('//'))return null
  if(path!=='/'&&!/^\/[A-Za-z0-9._~!$&()*+,;=@%-]+(?:\/[A-Za-z0-9._~!$&()*+,;=@%-]+)*\/?$/.test(path))return null
  return path
}

export function safeBasePath(value){
  if(value===undefined||value===null||value==='')return '/'
  const path=safePath(value)
  if(!path)return null
  return path.endsWith('/')?path:path+'/'
}

export function joinBase(basePath,rel=''){
  const base=safeBasePath(basePath)||'/'
  const tail=String(rel||'').replace(/^\/+/,'')
  if(!tail)return base
  return (base.endsWith('/')?base:base+'/')+tail
}

function safeApp(entry,basePath){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return null
  const id=typeof entry.id==='string'?entry.id.trim():''
  const label=typeof entry.label==='string'?entry.label.trim():''
  const href=safePath(entry.href)
  if(!APP_ID.test(id)||!LABEL.test(label)||!href)return null
  return {id,label,href}
}

export function resolveSuite(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.enabled!==true)return null
  const homeHref=safePath(raw.homeHref)
  const basePath=safeBasePath(raw.basePath===undefined?'/':raw.basePath)
  if(!homeHref||!basePath)return null
  const apps=[]
  const seen=new Set()
  const kitchenHref=joinBase(basePath)
  const kitchen={id:'kitchen',label:'Kitchen',href:kitchenHref}
  apps.push(kitchen)
  seen.add('kitchen')
  if(Array.isArray(raw.apps)){
    for(const entry of raw.apps){
      const app=safeApp(entry,basePath)
      if(!app||seen.has(app.id))continue
      seen.add(app.id)
      apps.push(app)
    }
  }
  return {enabled:true,homeHref,basePath,apps,kitchenHref}
}

export function suitePages(path){
  return path==='/'||path==='/index.html'||path==='/plan'||path==='/scan.html'||path==='/review.html'||path==='/display.html'
}

export function stripBasePath(pathname,basePath){
  const base=safeBasePath(basePath)
  if(!base||base==='/'||typeof pathname!=='string')return pathname
  const prefix=base.endsWith('/')?base.slice(0,-1):base
  if(pathname===prefix)return '/'
  if(pathname.startsWith(prefix+'/'))return pathname.slice(prefix.length)||'/'
  return pathname
}
