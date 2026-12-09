// Conservative, deterministic candidate extraction from human/OCR transcription.
// This is not approval or a canonical ingredient catalog. All candidates require review.
const fractions={'½':'1/2','⅓':'1/3','⅔':'2/3','¼':'1/4','¾':'3/4','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8','⅙':'1/6','⅚':'5/6','⅕':'1/5','⅖':'2/5','⅗':'3/5','⅘':'4/5'};
const unitMap={cups:'cup',cup:'cup',tbsp:'tbsp',tablespoon:'tbsp',tablespoons:'tbsp',tsp:'tsp',teaspoon:'tsp',teaspoons:'tsp',g:'g',gram:'g',grams:'g',kg:'kg',ml:'ml',l:'l',oz:'oz',ounce:'oz',ounces:'oz',lb:'lb',lbs:'lb',pound:'lb',pounds:'lb',clove:'clove',cloves:'clove',qt:'qt',quart:'qt',quarts:'qt',stick:'stick',sticks:'stick'};
const heading=/^(?:(?:for\s+(?:the\s+)?)?(?:(?:brown sugar|jam|chocolate|cream cheese|optional)\s+)?(?:dough|filling|crust|mash|topping|sauce|glaze|icing|frosting|batter|dry rub|seasoning|cajun blend|grits|egg wash|garnish|pastry))(?:\s*\(alternative\))?$/i;
function parts(s){const out=[];let buf='',depth=0;for(const c of s){if(c==='('||c==='[')depth++;if(c===')'||c===']')depth=Math.max(0,depth-1);if(c===';'&&depth===0){out.push(buf.trim());buf=''}else buf+=c}out.push(buf.trim());return out.filter(Boolean)}
function amount(s){const n=s.replace(/[½⅓⅔¼¾⅛⅜⅝⅞⅙⅚⅕⅖⅗⅘]/g,c=>' '+fractions[c]).trim();const m=n.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)(?=\s|$)\s*(.*)$/);if(!m)return null;const raw=m[1];if(raw.includes('/')){const v=raw.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);if(!v||Number(v[3])===0)return null;return {quantity:raw,rest:m[2]}}return {quantity:raw,rest:m[2]}}
export function extractCandidate(raw){
 const result={version:1,components:[],ingredients:[],steps:[],issues:[],state:'candidate_only'};
 const issue=(code,line,message,rowId=null)=>result.issues.push({code,line,message,rowId});
 let section=null,component=null,recognized=false;const rows=String(raw||'').split(/\r?\n/);
 function group(label,line){const id='c'+(result.components.length+1);result.components.push({id,label,sourceLine:line});component=id;if(/alternative|^(brown sugar|jam)\s+(filling|glaze)/i.test(label))issue('VARIANT_REQUIRED',line,'Confirm which recipe version uses this group.')}
 function add(text,line){const id='i'+(result.ingredients.length+1),row={id,componentId:component,sourceLine:line,originalText:text,quantity:null,unit:null,ingredientText:null,optional:/\boptional\b/i.test(text),shoppingComponents:[]};
 // Do not split ambiguously quantified alternatives or ranges into false exact amounts.
 const parsed=amount(text);
 if(parsed){const unit=parsed.rest.match(/^([A-Za-z]+)\b\.?\s*(.*)$/);row.quantity=parsed.quantity;row.unit=unit&&unitMap[unit[1].toLowerCase()]||null;row.ingredientText=(row.unit?unit[2]:parsed.rest).trim()||null}
 if(/\d\s*[–—-]\s*\d|\b(?:or|each|to taste|as needed)\b/i.test(text)){issue('CHECK_QUANTITY_OR_CHOICE',line,'Confirm amount or ingredient alternative.',id)}
 if(!row.quantity||!row.ingredientText){issue('CHECK_INGREDIENT',line,'Identify the ingredient and amount, or explicitly mark an unmeasured amount.',id)}
 const blend=text.match(/\((\d+(?:\.\d+)?)\s*g\)\s*(?:fresh(?:ly)?[ -]milled flour)\s*,\s*half hard white wheat and half Kamut\b/i);
 if(blend){const total=Number(blend[1]);if(total>0&&Number.isSafeInteger(total)){const half=total%2===0?String(total/2):String(total)+'/2';row.shoppingComponents=[{ingredientText:'hard white wheat berries',quantity:half,unit:'g'},{ingredientText:'Kamut wheat berries',quantity:half,unit:'g'}];issue('CONFIRM_BLEND',line,'Confirm the two grain weights against the source.',id)}}
 else if(/\b(?:blend|half .*half|flour\s*:|homemade seasoning)\b/i.test(text)){issue('CHECK_COMPONENT',line,'Confirm separate purchasing ingredients without counting the parent twice.',id)}
 result.ingredients.push(row);
 }
 for(const [index,original] of rows.entries()){
 const line=index+1,s=original.trim();if(!s)continue;
 const header=s.match(/^(ingredients|instructions|directions|method|preparation|steps|notes|nutrition|tips)\s*(?::\s*(.*))?$/i);
 let value=s;
 if(header){recognized=true;section=/^ingredients$/i.test(header[1])?'ingredients':/^(notes|nutrition|tips)$/i.test(header[1])?'notes':'steps';component=null;value=(header[2]||'').trim();if(!value)continue}
 if(section==='ingredients'){
 const pref=value.match(/^([^:]+):\s*(.*)$/);
 if(pref&&heading.test(pref[1].trim())){group(pref[1].trim(),line);value=pref[2];if(!value)continue}
 else if(heading.test(value)){group(value,line);continue}
 for(const piece of parts(value))add(piece,line);
 }else if(section==='steps'){
 if(/\bcontinued\b/i.test(value)&&value.length<100){issue('CHECK_CONTINUATION',line,'Confirm whether this is a repeated page title.');continue}
 result.steps.push({id:'s'+(result.steps.length+1),sourceLine:line,text:value,ingredientIds:[]});
 }
 }
 if(!recognized)issue('SECTION_HEADINGS_MISSING',null,'Add Ingredients and Directions headings, or enter the recipe manually.');
 if(!result.ingredients.length)issue('INGREDIENTS_MISSING',null,'Add the ingredients.');
 if(!result.steps.length)issue('DIRECTIONS_MISSING',null,'Add the directions.');
 if(result.steps.length)issue('STEP_LINKS_PENDING',null,'Confirm which ingredients are used in each step.');
 return result;
}
