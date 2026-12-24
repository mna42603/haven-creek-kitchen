'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const load=name=>fs.readFileSync(__dirname+'/'+name,'utf8');
const src=vm.runInNewContext(load('recipe-sources.js')+'\nRecipeSources',{TextDecoder,DecompressionStream});
const scanner=load('scanner.js');
assert.doesNotMatch(scanner+load('scan.html')+load('recipe-sources.js'),/tesseract|jsdelivr|createWorker|fetch\(/i);
async function test(){
 const txt=new File(['Pie\nIngredients\n½ cup sugar'],'recipe.txt');
 assert.equal((await src.read(txt)).text,await txt.text());
 const pdf=new File(['%PDF-1.7'],'scan.pdf');
 assert.equal((await src.read(pdf)).kind,'pdf');
 for(const [sig,kind] of [['ffd8ff','jpg'],['89504e470d0a1a0a','png'],['524946460000000057454250','webp']]){
  assert.equal((await src.read(new File([Buffer.from(sig,'hex')],'image'))).kind,kind);
 }
 const zip=new File([Buffer.from('UEsDBBQAAAAIAOWujF1E/8wrcgAAAJUAAAARAAAAd29yZC9kb2N1bWVudC54bWxFzjEOwjAMBdCroB4AVwwMUcgZuEJITBuptiM7KHB7mjKwvG/Lf7DvLkt6EXI7vWljc/02ra1VB2BpRYp2loq8356iFNu+6gJdNFeVhGaFF9rgMs9XoFh4Cr67h+TPyDrQQQv3gh7GMNTDevgrw/+R8AVQSwECFAMUAAAACADlroxdRP/MK3IAAACVAAAAEQAAAAAAAAAAAAAAgAEAAAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAEAAQA/AAAAoQAAAAAA','base64')],'pie.docx');
 assert.match(await src.documentXML(zip),/<w:t>Pie<\/w:t>/);
 for(const file of [new File(['PK'],'bad.docx'),new File(['<html>'],'bad.pdf'),new File([],'empty.txt'),new File(['a\0'],'binary.txt')])await assert.rejects(src.read(file));
 const fields={},el=id=>fields[id]??={value:'',replaceChildren(){},append(){}};
 const saved=new Map(),files=new Map();
 const api=vm.runInNewContext(scanner+'\n({addFiles})',{
  File,structuredClone,document:{getElementById:el,createElement:()=>({append(){},setAttribute(){}}),querySelectorAll:()=>[]},
  crypto:require('node:crypto').webcrypto,
  localStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},
  RecipeSources:{...src,preview(){},storage:async(id,list)=>{if(!files.size&&!fields.retry)throw Error('quota');files.set(id,list);}}
 });
 await api.addFiles({files:[txt,pdf]});
 assert.equal(el('raw').value,await txt.text());
 el('title').value='Pie';el('contributor').value='Cook';
 await el('queue').onclick();assert.equal(saved.size,0);assert.equal(el('queue').disabled,false);
 fields.retry=true;
 await el('queue').onclick();
 const event=JSON.parse(saved.get('hcf-review-v1')).events[0];
 assert.equal(files.get(event.recipeId).length,2);
 assert.equal(event.source.localFiles,2);assert.equal(event.after.state,'pending');
 console.log('Source formats, DOCX decompression, failed save, retry and draft linkage passed.');
}
test().catch(e=>{console.error(e);process.exitCode=1});

const printTools=vm.runInNewContext(scanner.slice(scanner.indexOf('function markPrint'),scanner.indexOf('async function printedText'))+
 scanner.slice(scanner.indexOf('function splitText'),scanner.indexOf('function splitText')+scanner.slice(scanner.indexOf('function splitText')).indexOf('\n}\n')+3)+'\n({markPrint,splitText,clearPrint})',
 {lines:text=>text.split('\n')});
const printed=printTools.splitText(printTools.markPrint('Cake\nlngredients\nl cup flour\n112 cup sugar\n2 eggs\nDirections\nStir.'));
assert.equal(printed.ingredients.join('\n'),'[check l] cup flour\n[check 112] cup sugar\n2 eggs');
assert.equal(printed.instructions[0],'Stir.');
assert.equal(printTools.markPrint('1/2 cup flour'),'1/2 cup flour');
assert.equal(printTools.clearPrint(' . . _ . _ ; _ .. S_ gar _ 31 l_ . . ___ '),false);
assert.equal(printTools.clearPrint('Pie\nIngredients\n1/2 cup sugar\nDirections\nMix.'),true);
const parsed=printTools.splitText('Farm / Recipe Collection\nBread\nServes 2 | Oven: 350°F\nIngredients\n1 cup flour\nDirections\nBake.\nNotes\nCool first.');
assert.equal(parsed.title,'Bread');
assert.equal(parsed.yield,'Serves 2');
assert.equal(parsed.notes.join(' '),'Oven: 350°F Cool first.');
assert.equal(parsed.instructions.join(' '),'Bake.');
