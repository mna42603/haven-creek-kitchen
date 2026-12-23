// Versioned household theme tokens. Local accessibility overrides stay on the device.

import {safePath} from './config.js'

export const THEME_VERSION=1
const HEX=/^#[0-9a-fA-F]{6}$/
const FONT_OK=new Set([
  'system-ui, sans-serif',
  'Georgia, "Times New Roman", serif',
  'Georgia, serif',
  '"Times New Roman", serif'
])
const LOGO_OK=new Set(['/assets/haven-creek-logo.png','/assets/favicon-64.png'])
const SPACE=/^\d+(\.\d+)?rem$/

export const DEFAULT_TOKENS={
  colors:{
    ink:'#342c24',
    muted:'#574c3f',
    paper:'#faf5eb',
    cream:'#fffaf0',
    line:'#d8c8ab',
    deep:'#123333',
    evergreen:'#203b2d',
    gold:'#b29a70',
    sage:'#dce1ce',
    rust:'#9a4320',
    rail:'#efe6d3'
  },
  fonts:{
    body:'system-ui, sans-serif',
    heading:'Georgia, "Times New Roman", serif'
  },
  logo:{src:'/assets/haven-creek-logo.png',alt:'Haven Creek Farm'},
  spacing:{rail:'0.85rem',gap:'0.65rem',target:'2.75rem'},
  focus:{width:'0.1875rem',color:'#9a4320',halo:'#fff9ed'},
  accent:{kitchen:'#9a4320'}
}

function clone(value){
  return JSON.parse(JSON.stringify(value))
}

function hex(value){
  return typeof value==='string'&&HEX.test(value)?value.toLowerCase():null
}

function space(value){
  return typeof value==='string'&&SPACE.test(value)?value:null
}

export function validateTokens(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {error:'malformed'}
  const text=JSON.stringify(raw)
  if(/url\s*\(|expression\s*\(|javascript:|@import|<\/style/i.test(text))return {error:'executable-style'}
  const colors={}
  for(const key of Object.keys(DEFAULT_TOKENS.colors)){
    const value=hex(raw.colors?.[key]??DEFAULT_TOKENS.colors[key])
    if(!value)return {error:'invalid-color'}
    colors[key]=value
  }
  const body=typeof raw.fonts?.body==='string'?raw.fonts.body:DEFAULT_TOKENS.fonts.body
  const heading=typeof raw.fonts?.heading==='string'?raw.fonts.heading:DEFAULT_TOKENS.fonts.heading
  if(!FONT_OK.has(body)||!FONT_OK.has(heading))return {error:'unapproved-font'}
  const logoSrc=safePath(raw.logo?.src??DEFAULT_TOKENS.logo.src)
  if(!logoSrc||!LOGO_OK.has(logoSrc))return {error:'invalid-logo'}
  const logoAlt=typeof raw.logo?.alt==='string'?raw.logo.alt.trim().slice(0,80):DEFAULT_TOKENS.logo.alt
  if(!logoAlt)return {error:'invalid-logo'}
  const spacing={}
  for(const key of Object.keys(DEFAULT_TOKENS.spacing)){
    const value=space(raw.spacing?.[key]??DEFAULT_TOKENS.spacing[key])
    if(!value)return {error:'invalid-spacing'}
    spacing[key]=value
  }
  const focusWidth=space(raw.focus?.width??DEFAULT_TOKENS.focus.width)
  const focusColor=hex(raw.focus?.color??DEFAULT_TOKENS.focus.color)
  const focusHalo=hex(raw.focus?.halo??DEFAULT_TOKENS.focus.halo)
  if(!focusWidth||!focusColor||!focusHalo)return {error:'invalid-focus'}
  const accent=hex(raw.accent?.kitchen??DEFAULT_TOKENS.accent.kitchen)
  if(!accent)return {error:'invalid-accent'}
  return {tokens:{
    colors,fonts:{body,heading},logo:{src:logoSrc,alt:logoAlt},spacing,
    focus:{width:focusWidth,color:focusColor,halo:focusHalo},
    accent:{kitchen:accent}
  }}
}

export function tokensEqual(a,b){
  return JSON.stringify(a)===JSON.stringify(b)
}

export function themeStore(db,now){
  const sql=q=>db.prepare(q)
  db.exec(`CREATE TABLE IF NOT EXISTS suite_theme(
    space TEXT PRIMARY KEY, revision INTEGER NOT NULL, tokens TEXT NOT NULL, updated_at INTEGER NOT NULL)`)
  db.exec(`CREATE TABLE IF NOT EXISTS suite_theme_history(
    space TEXT NOT NULL, revision INTEGER NOT NULL, tokens TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(space, revision))`)

  function read(space){
    const row=sql('SELECT * FROM suite_theme WHERE space=?').get(space)
    if(!row){
      const tokens=clone(DEFAULT_TOKENS)
      sql('INSERT INTO suite_theme(space,revision,tokens,updated_at) VALUES(?,?,?,?)').run(space,1,JSON.stringify(tokens),now())
      sql('INSERT INTO suite_theme_history(space,revision,tokens,updated_at) VALUES(?,?,?,?)').run(space,1,JSON.stringify(tokens),now())
      return {contractVersion:THEME_VERSION,revision:1,tokens,previousRevision:null}
    }
    return {
      contractVersion:THEME_VERSION,
      revision:row.revision,
      tokens:JSON.parse(row.tokens),
      previousRevision:row.revision>1?row.revision-1:null
    }
  }

  function write(space,expectedRevision,rawTokens){
    const current=read(space)
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision!==current.revision)
      return {status:409,body:{error:'revision-conflict',revision:current.revision,contractVersion:THEME_VERSION}}
    const parsed=validateTokens(rawTokens)
    if(parsed.error)return {status:400,body:{error:parsed.error}}
    if(tokensEqual(parsed.tokens,current.tokens))
      return {status:200,body:current}
    const revision=current.revision+1
    sql('INSERT OR REPLACE INTO suite_theme(space,revision,tokens,updated_at) VALUES(?,?,?,?)')
      .run(space,revision,JSON.stringify(parsed.tokens),now())
    sql('INSERT OR REPLACE INTO suite_theme_history(space,revision,tokens,updated_at) VALUES(?,?,?,?)')
      .run(space,revision,JSON.stringify(parsed.tokens),now())
    return {status:200,body:{contractVersion:THEME_VERSION,revision,tokens:parsed.tokens,previousRevision:current.revision}}
  }

  function rollback(space,expectedRevision,toRevision){
    const current=read(space)
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision!==current.revision)
      return {status:409,body:{error:'revision-conflict',revision:current.revision,contractVersion:THEME_VERSION}}
    const target=Number.isSafeInteger(toRevision)?toRevision:current.previousRevision
    if(!target||target<1||target>=current.revision)
      return {status:400,body:{error:'invalid-rollback'}}
    const row=sql('SELECT * FROM suite_theme_history WHERE space=? AND revision=?').get(space,target)
    if(!row)return {status:404,body:{error:'missing-revision'}}
    const revision=current.revision+1
    sql('INSERT OR REPLACE INTO suite_theme(space,revision,tokens,updated_at) VALUES(?,?,?,?)')
      .run(space,revision,row.tokens,now())
    sql('INSERT OR REPLACE INTO suite_theme_history(space,revision,tokens,updated_at) VALUES(?,?,?,?)')
      .run(space,revision,row.tokens,now())
    return {status:200,body:{
      contractVersion:THEME_VERSION,revision,tokens:JSON.parse(row.tokens),previousRevision:current.revision,rolledBackTo:target
    }}
  }

  return {read,write,rollback}
}

export function cssVariables(tokens){
  const t=validateTokens(tokens).tokens||DEFAULT_TOKENS
  return {
    '--suite-ink':t.colors.ink,
    '--suite-muted':t.colors.muted,
    '--suite-paper':t.colors.paper,
    '--suite-cream':t.colors.cream,
    '--suite-line':t.colors.line,
    '--suite-deep':t.colors.deep,
    '--suite-evergreen':t.colors.evergreen,
    '--suite-gold':t.colors.gold,
    '--suite-sage':t.colors.sage,
    '--suite-rust':t.colors.rust,
    '--suite-rail':t.colors.rail,
    '--suite-font-body':t.fonts.body,
    '--suite-font-heading':t.fonts.heading,
    '--suite-target':t.spacing.target,
    '--suite-gap':t.spacing.gap,
    '--suite-focus-width':t.focus.width,
    '--suite-focus':t.focus.color,
    '--suite-focus-halo':t.focus.halo,
    '--suite-accent':t.accent.kitchen
  }
}
