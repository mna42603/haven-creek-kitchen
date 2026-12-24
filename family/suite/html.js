import {escapeHtml,joinBase,suitePages} from './config.js'

function asset(suite,file){
  return escapeHtml(joinBase(suite.basePath,'family/suite/'+file))
}

function railMarkup(suite){
  const home=escapeHtml(suite.homeHref)
  const links=suite.apps.map(app=>{
    const current=app.id==='kitchen'
    const href=escapeHtml(app.href)
    const label=escapeHtml(app.label)
    const currentAttr=current?' aria-current="page"':''
    return '<a href="'+href+'"'+currentAttr+'>'+label+'</a>'
  }).join('')
  const menu=suite.apps.map(app=>{
    const current=app.id==='kitchen'
    const href=escapeHtml(app.href)
    const label=escapeHtml(app.label)
    const currentAttr=current?' aria-current="page"':''
    const check=current?'<span class="suite-check" aria-hidden="true">✓</span>':''
    return '<li><a href="'+href+'"'+currentAttr+'>'+check+label+'</a></li>'
  }).join('')
  return '<a class="suite-skip" href="#kitchen-content">Skip to Kitchen content</a>'+
    '<nav class="suite-rail" aria-label="Homestead OS suite">'+
    '<div class="suite-rail-start">'+
    '<a class="suite-home" href="'+home+'"><span class="suite-home-mark" aria-hidden="true">⌂</span> Homestead OS</a>'+
    '<span class="suite-crumb-sep" aria-hidden="true">/</span>'+
    '<span class="suite-current-app">Kitchen</span>'+
    '</div>'+
    '<div class="suite-rail-apps">'+
    '<div class="suite-app-links">'+links+'</div>'+
    '<details class="suite-apps">'+
    '<summary>Apps <span aria-hidden="true">⌄</span></summary>'+
    '<ul>'+menu+'</ul>'+
    '</details>'+
    '</div>'+
    '</nav>'
}

export function applySuiteShell(html,path,suite){
  if(!suite||!suitePages(path)||typeof html!=='string')return html
  const head='<link rel="stylesheet" href="'+asset(suite,'suite-rail.css')+'">'+
    '<link rel="stylesheet" href="'+asset(suite,'theme.css')+'">'+
    '<script defer src="'+asset(suite,'suite-rail.js')+'"></script>'+
    '<script defer src="'+asset(suite,'theme-client.js')+'"></script>'
  let out=html
  if(!out.includes('suite-rail.css'))out=out.replace('</head>',head+'</head>')
  const base=escapeHtml(suite.basePath||'/')
  out=out.replace(/<body([^>]*)>/,(full,attrs)=>'<body'+attrs+' data-suite="homestead" data-suite-base="'+base+'">')
  if(!/<main[^>]*id="kitchen-content"/.test(out))
    out=out.replace(/<main(\s|>)/,'<main id="kitchen-content" tabindex="-1"$1')
  if(path!=='/display.html')
    out=out.replace(/<header class="farm-masthead">/,railMarkup(suite)+'<header class="farm-masthead">')
  else if(!out.includes('suite-rail'))
    out=out.replace(/<body([^>]*)>/,full=>full+railMarkup(suite))
  return out
}
