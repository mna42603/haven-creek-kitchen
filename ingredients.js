'use strict';
const KitchenTotals=(()=>{
const aliases={'softened butter':'butter','warm water':'water','lukewarm water':'water','room-temperature water':'water','eggs':'egg','bananas':'banana','avocados':'avocado','onions':'onion','melted butter':'butter','cold butter':'butter','butter (optional)':'butter','ground cinnamon':'cinnamon','ground black pepper':'black pepper','cold water':'water','sharp cheddar':'cheddar cheese','shredded cheddar cheese':'cheddar cheese','finely grated parmesan cheese':'parmesan','honeycrisp apples':'honeycrisp apple'};
const norm=s=>String(s||'').toLowerCase().trim().replace(/\s+/g,' ');
const name=s=>aliases[norm(s)]||norm(s);
const fractions={'½':'1/2','⅓':'1/3','⅔':'2/3','¼':'1/4','¾':'3/4','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'};
function quantity(v){if(v==null)return null;let s=String(v).trim().replace(/[½⅓⅔¼¾⅛⅜⅝⅞]/g,m=>' '+fractions[m]).trim();if(/^\d+(?:\.\d+)?$/.test(s))return Number.isFinite(+s)?+s:null;let m=s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);return m&&+m[3]>0?+(m[1]||0)+ +m[2]/+m[3]:null;}
const aliasesU={cups:'cup',tablespoons:'tbsp',tablespoon:'tbsp',teaspoons:'tsp',teaspoon:'tsp',pounds:'lb',pound:'lb',lbs:'lb',ounces:'oz',ounce:'oz',cloves:'clove',ears:'ear',sticks:'stick',grams:'g',kilograms:'kg',milliliters:'ml',liters:'l',quarts:'qt',quart:'qt',slices:'slice'};
function measure(raw,n){const u=aliasesU[norm(raw)]||norm(raw);if(['cup','tbsp','tsp','qt'].includes(u)||(u==='stick'&&n==='butter'))return ['us-volume',{cup:48,tbsp:3,tsp:1,stick:24,qt:192}[u]];if(['lb','oz'].includes(u))return ['us-weight',u==='lb'?16:1];if(['g','kg'].includes(u))return ['metric-weight',u==='kg'?1000:1];if(['ml','l'].includes(u))return ['metric-volume',u==='l'?1000:1];return [u?'unit:'+u:'count',1];}
function display(d,n){if(d==='us-volume')return n>=48?['cup',48]:n>=3?['tbsp',3]:['tsp',1];if(d==='us-weight')return n>=16?['lb',16]:['oz',1];if(d==='metric-weight')return n>=1000?['kg',1000]:['g',1];if(d==='metric-volume')return n>=1000?['l',1000]:['ml',1];return [d==='count'?'':d.slice(5),1];}
// Format only at the presentation boundary; aggregation and pantry math stay numeric.
const fractionGlyphs={'1/2':'½','1/3':'⅓','2/3':'⅔','1/4':'¼','3/4':'¾','1/8':'⅛','3/8':'⅜','5/8':'⅝','7/8':'⅞','1/5':'⅕','2/5':'⅖','3/5':'⅗','4/5':'⅘','1/6':'⅙','5/6':'⅚','1/10':'⅒'};
const gcd=(a,b)=>b?gcd(b,a%b):a;
function mixed(top,bottom){const whole=Math.floor(top/bottom),rest=top%bottom;if(!rest)return String(whole);const g=gcd(rest,bottom),key=(rest/g)+'/'+(bottom/g);return (whole?whole+' ':'')+(fractionGlyphs[key]||key);}
function fmt(n,unit=''){if(!Number.isFinite(n)||n<0)return 'Check amount';if(n===0)return '0';const eps=0.000005;if(['g','kg','ml','l'].includes(unit)){const rounded=Math.round(n*100)/100;return rounded===0?'< 0.01':(Math.abs(n-rounded)>eps?'≈ ':'')+String(rounded);}
if(Math.abs(n-Math.round(n))<=eps&&Math.round(n)>0)return String(Math.round(n));
for(const d of [2,3,4,5,6,8,10,12,16,24,32,48,64]){const top=Math.round(n*d);if(top>0&&Math.abs(n-top/d)<=eps)return mixed(top,d);}
const rounded=Math.round(n*16);return rounded===0?'< 1/16':'≈ '+mixed(rounded,16);}
const cats=['Produce','Meat & seafood','Dairy & eggs','Baking & pantry','Herbs & seasonings','Other / check'];
function cat(n){if(/ground (beef|turkey)|chicken(?! broth)|pork|salmon|shrimp|lamb/.test(n))return cats[1];if(/\b(egg|butter|milk|cheese|cheddar|parmesan|monterey jack)\b/.test(n)&&!/almond milk|coconut milk|peanut butter/.test(n))return cats[2];if(/banana|apple|onion|garlic$|avocado|tomato(?! sauce)|bell pepper|jalapeño|arugula|corn$|lemon|lime|pear|lettuce|ginger root|cilantro|basil/.test(n)&&!/diced tomatoes|powder|juice/.test(n))return cats[0];if(/salt|pepper|oregano|parsley|paprika|cinnamon|marjoram|fennel|herb|powder|vanilla/.test(n)&&!/baking/.test(n))return cats[4];if(/flour|rice|oats|oil|sugar|syrup|honey|macaroni|broth|sauce|baking|nuts|seeds|vinegar|mustard|tortilla|diced tomatoes|almond milk|juice/.test(n))return cats[3];return cats[5];}
const choices={'ground beef or ground turkey':['ground beef','ground turkey'],'salt or seasoning salt':['salt','seasoning salt'],'white or black pepper':['white pepper','black pepper'],'gluten-free flour or regular flour':['gluten-free flour','all-purpose flour'],'honey or maple syrup':['honey','maple syrup']};
// Cooking flour totals are display rows; only their grain components count for shopping.
// The sandwich bread has three mutually exclusive formulas. Until formula selection
// is implemented, report one explicit manual action rather than summing all three.
function shoppingIngredients(r){
 if(r.id==='everyday-sandwich-bread-fresh-milled-flour')return [{text:'Choose ONE sandwich bread pan-size formula before shopping (4×8, 4½×8½, or 5×9 pans); see recipe.',ingredient:null,quantity_text:null,unit:null,group:null}];
 return r.ingredients.filter(x=>!(r.id==='southern-shrimp-and-grits'&&x.group==='Homemade Cajun blend (alternative to prepared seasoning)')).flatMap(x=>Array.isArray(x.shopping_components)&&x.shopping_components.length?x.shopping_components:[x]);
}
// Infer only an unstructured, single measurement. Keep the original line for review.
// A parenthesized gram equivalent never becomes a second purchase.
function normalizeLine(x){
 if(x.quantity_text!=null||x.unit||x.ingredient||x.shopping_components?.length)return x;
 const text=norm(x.text);
 if(/\b(?:alternative|either|suggested|adaptation)\b/i.test(x.group||''))return x;
 const match=text.match(/^((?:\d+\s+)?\d+\/\d+|\d+(?:\.\d+)?|(?:\d+\s*)?[½⅓⅔¼¾⅛⅜⅝⅞]) (cups?|tablespoons?|teaspoons?|tbsp|tsp|quarts?|qt|oz|ounces?|pounds?|lbs?|g|grams?|kg|kilograms?|ml|milliliters?|liters?|slices?) (?:\(([1-9]\d*) g\) )?([a-z]+(?:[ -][a-z]+)*)$/);
 if(!match)return x;
 const [,amount,unit,grams,item]=match;
 if(!(quantity(amount)>0)||!Number.isFinite(quantity(amount)))return x;
 if(grams&&!['us-volume','metric-volume'].includes(measure(unit,item)[0]))return x;
 if(/\b(?:and|or|to|through|plus|minus|each|for|as|about|approx|divided|optional|package|can|jar|box|packet|bag|more|less|additional|another|per|with|of|heaping|scant|omit|substitute|depending|needed|adjust|total|between|up|cups?|tbsp|tsp|oz|lb|grams?)\b/.test(item))return x;
 return {...x,quantity_text:amount,unit:aliasesU[unit]||unit,ingredient:item};
}
function analyze(entries,optional=false,selected={}){const map=new Map();let skipped=0;for(const {recipe:r,batches:b} of entries){if(!r||!Number.isFinite(b)||b<=0)continue;for(const line of shoppingIngredients(r)){const x=normalizeLine(line);if(!optional&&/\boptional\b/i.test(x.text+' '+(x.group||''))){skipped++;continue;}const raw=name(x.ingredient),choice=choices[raw]?.includes(selected[raw])?selected[raw]:null,n=name(choice||raw),q=quantity(x.quantity_text),manual=q===null||!n||(!choice&&/\bor\b/.test(raw))||/\bom(it|ission)\b|\bsubstitute\b/i.test(x.text);const [dim,factor]=measure(x.unit,n),key=JSON.stringify(manual?['check',raw||norm(x.text),dim]:[n,dim]);if(!map.has(key))map.set(key,{key,name:n||x.text,dim,amount:manual?null:0,details:[],manual,category:manual?cats[5]:cat(n)});const v=map.get(key);if(!manual)v.amount+=q*b*factor;v.details.push(r.title+' × '+fmt(b)+' — '+x.text+(choice?' [using '+choice+']':''));}}const groups=[...map.values()].map(x=>{const [unit,factor]=x.manual?['',1]:display(x.dim,x.amount);return {...x,unit,factor};}).sort((a,b)=>cats.indexOf(a.category)-cats.indexOf(b.category)||a.name.localeCompare(b.name));return {groups,skipped};}
const sig=x=>x.manual?JSON.stringify(x.details):String(x.amount);
function remaining(x,s){if(s?.covered===sig(x))return 0;if(x.manual)return null;const n=Number(s?.baseAmount||0);return Math.max(0,x.amount-(Number.isFinite(n)&&n>=0?n:0));}
function shopping(groups,stock){return groups.flatMap(x=>{const n=remaining(x,stock[x.key]);if(n!==null&&n<1e-8)return [];return [{key:x.key,category:x.category,text:x.manual?'CHECK: '+(x.details.length===1?x.details[0].split(' — ').slice(1).join(' — '):x.name):fmt(n/x.factor,x.unit)+' '+(x.unit?x.unit+' ':'')+x.name,details:x.details}];});}
return {normalizeLine,analyze,shopping,remaining,sig,fmt,name,choices};
})();