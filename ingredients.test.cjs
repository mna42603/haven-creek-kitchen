'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const KT=vm.runInNewContext(fs.readFileSync(__dirname+'/ingredients.js','utf8')+'\nKitchenTotals');
for(const [n,u,expected] of [[0.6666667,"cup","⅔"],[1.3333333,"cup","1 ⅓"],[2.75,"cup","2 ¾"],[0.0625,"tsp","1/16"],[1.1666666667,"cup","1 ⅙"],[1.234567,"cup","≈ 1 ¼"],[0.001,"tsp","< 1/16"],[12.34567,"g","≈ 12.35"],[0.5,"kg","0.5"],[3,"cup","3"]])assert.equal(KT.fmt(n,u),expected);
const recipe={title:'Test recipe',ingredients:[{text:'1 cup flour',quantity_text:'1',unit:'cup',ingredient:'flour'}]};
const groups=KT.analyze([{recipe,batches:2/3},{recipe,batches:1}]).groups;
assert.equal(KT.fmt(groups[0].amount/groups[0].factor,groups[0].unit),'1 ⅔');
const stock={[groups[0].key]:{baseAmount:48}};
assert.equal(KT.shopping(groups,stock)[0].text,'⅔ cup flour');
assert.equal(KT.shopping(groups,{})[0].text,'1 ⅔ cup flour');
assert.ok(Math.abs(groups[0].amount-80)<1e-9);
console.log('Fraction formatting, combined totals, and pantry subtraction passed.');

const row=(text,extra={})=>({text,quantity_text:null,ingredient:null,unit:null,...extra});
const calculate=(ingredients,batches=1)=>KT.analyze([{recipe:{title:'Sample',ingredients},batches}]).groups;
const original=row('1½ cups (180 g) all-purpose flour');
for(const scale of [.5,1,2,3]){
 const groups=calculate([original,row('2 tablespoons all-purpose flour')],scale);
 assert.equal(groups.length,1);
 assert.equal(groups[0].amount,78*scale);
 assert.ok(groups[0].details[0].endsWith(original.text));
}
assert.equal(original.quantity_text,null);
assert.equal(calculate([row('1 1/2 kg sugar'),row('500 g sugar')])[0].amount,2000);
assert.equal(calculate([row('1 cup sugar'),row('100 g sugar')]).length,2);
assert.equal(calculate([row('1/2 cup softened butter'),row('4 tbsp melted butter')])[0].amount,36);
for(const line of [row('1–2 tbsp cider'),row('1 to 2 cups milk'),row('½ cup honey or sugar'),
 row('1 cup each walnuts and almonds'),row('2 oz can tomatoes'),row('1/0 cup milk'),
 row('1 cup jam',{group:'Jam filling (alternative)'}),row('salt to taste'),
 row('1 cup oats',{ingredient:'oats'}),row('1 tbsp salt, divided')])
 assert.equal(calculate([line])[0].manual,true,line.text);
assert.equal(calculate([row('1 cup sugar',{group:'Optional topping'})]).length,0);
assert.equal(calculate([row('1 cup flour',{shopping_components:[row('120 g wheat')]})])[0].amount,120);
console.log('Normalization and scaling passed.');
