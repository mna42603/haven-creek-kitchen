// Pilot accepts only simple quantities with unambiguous units.
// Keep complex source wording and show a manual check instead of guessing.
const glyphs={'½':'1/2','¼':'1/4','¾':'3/4','⅓':'1/3','⅔':'2/3','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'}
const units=new Map(Object.entries({
  cup:'cup',cups:'cup',tsp:'tsp',teaspoon:'tsp',teaspoons:'tsp',
  tbsp:'tbsp',tablespoon:'tbsp',tablespoons:'tbsp',
  g:'g',gram:'g',grams:'g',kg:'kg',kilogram:'kg',kilograms:'kg',
  oz:'oz',ounce:'oz',ounces:'oz',lb:'lb',lbs:'lb',pound:'lb',pounds:'lb',
  ml:'ml',l:'l',qt:'qt',quart:'qt',quarts:'qt',count:'count',
  slice:'slice',slices:'slice'
}))
function pair(s){
  const m=s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/)
  if(m)return [BigInt(m[1]||0)*BigInt(m[3])+BigInt(m[2]),BigInt(m[3])]
  if(!/^\d+(?:\.\d+)?$/.test(s))return [0n,0n]
  return [BigInt(s.replace('.','')),10n**BigInt((s.split('.')[1]||'').length)]
}
export function agrees(text,line){
  const raw=text.trim().replace(/[½¼¾⅓⅔⅛⅜⅝⅞]/g,g=>' '+glyphs[g]).trim()
  const m=raw.match(/^((?:\d+\s+)?\d+\/\d+|\d+(?:\.\d+)?)\s+([a-z]+)\.?(?:\s+(.+))?$/i)
  if(!m||m[1].length>32||line.quantity.length>32||/\b(?:or|to|through|plus|minus|optional|each)\b/i.test(raw))return false
  const unit=units.get(m[2].toLowerCase())
  if(unit?unit!==line.unit||!m[3]:line.unit!=='count'||!/^eggs?$/i.test(m[2])||m[3])return false
  const [a,b]=pair(m[1]),[c,d]=pair(line.quantity)
  return a>0n&&b>0n&&c>0n&&d>0n&&a*d===b*c
}
