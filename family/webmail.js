// Detect common webmail hosts from a sign-in email so the login page can open
// the inbox from the same click that requests a PIN. Unknown domains stay on mailto:.

const providers=[
  {id:'gmail',label:'Open Gmail',url:'https://mail.google.com',domains:['gmail.com','googlemail.com']},
  {id:'outlook',label:'Open Outlook',url:'https://outlook.live.com',domains:['outlook.com','hotmail.com','live.com','msn.com']},
  {id:'yahoo',label:'Open Yahoo Mail',url:'https://mail.yahoo.com',domains:[
    'yahoo.com','ymail.com','rocketmail.com',
    'yahoo.co.uk','yahoo.ca','yahoo.com.au','yahoo.co.nz','yahoo.co.in','yahoo.in',
    'yahoo.fr','yahoo.de','yahoo.es','yahoo.it','yahoo.co.jp','yahoo.com.br','yahoo.com.mx',
    'yahoo.com.ar','yahoo.com.sg','yahoo.com.hk','yahoo.ie','yahoo.nl','yahoo.se',
    'yahoo.com.ph','yahoo.co.id','yahoo.com.vn','yahoo.com.tw'
  ]},
  {id:'icloud',label:'Open iCloud Mail',url:'https://www.icloud.com/mail',domains:['icloud.com','me.com','mac.com']},
  {id:'proton',label:'Open Proton Mail',url:'https://mail.proton.me',domains:['proton.me','protonmail.com','pm.me']},
  {id:'fastmail',label:'Open Fastmail',url:'https://app.fastmail.com',domains:['fastmail.com','fastmail.fm']}
]

const byDomain=new Map()
for(const provider of providers)for(const domain of provider.domains)byDomain.set(domain,provider)

const plausible=/^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function emailDomain(email){
  if(typeof email!=='string')return ''
  const trimmed=email.trim()
  const at=trimmed.lastIndexOf('@')
  if(at<=0||at===trimmed.length-1)return ''
  return trimmed.slice(at+1).trim().toLowerCase()
}

export function detectWebmail(email){
  const domain=emailDomain(email)
  return domain?byDomain.get(domain)||null:null
}

function mailtoHref(email){
  if(typeof email!=='string')return 'mailto:'
  const trimmed=email.trim()
  if(!plausible.test(trimmed))return 'mailto:'
  return 'mailto:'+encodeURIComponent(trimmed).replace(/%40/g,'@')
}

export function inboxAction(email){
  const provider=detectWebmail(email)
  if(provider)return {href:provider.url,label:provider.label,webmail:true,provider:provider.id}
  return {href:mailtoHref(email),label:'Open your email',webmail:false,provider:null}
}

export function openDetectedWebmail(email,open){
  const provider=detectWebmail(email)
  if(!provider||typeof open!=='function')return null
  try{return open(provider.url,'_blank','noopener,noreferrer')??null}
  catch{return null}
}
