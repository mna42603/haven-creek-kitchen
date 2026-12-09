import {mkdir,rm,copyFile,readdir,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const root=resolve(import.meta.dirname,'..'),mirror=process.argv.includes('--public-mirror'),dest=join(root,mirror?'dist-mirror':'dist-family');
if(mirror&&!process.argv.includes('--approved-existing-public-content'))throw Error('Public mirror requires explicit publication review.');
await rm(dest,{recursive:true,force:true});await mkdir(dest,{recursive:true});
async function copy(p,target=p){const to=join(dest,target);await mkdir(resolve(to,'..'),{recursive:true});await copyFile(join(root,p),to)}
if(!mirror){for(const p of ['index.html','family.js','family.css'])await copy('cloudflare/family/'+p,p)}
else{
 for(const p of ['index.html','scan.html','review.html','print.html','style.css','header.css','farm-editorial.css','farm-masthead.css','farm-polish.css','kitchen.css','recipe-reader.css','review.css','print.css','header-menu.js','ingredients.js','kitchen.js','meal-choices.js','recipe-media.js','recipe-steps.js','review-home.js','review.js','scanner.js','print.js','recipes-preview.json','review-data.json'])await copy(p);
 async function assets(dir){for(const entry of await readdir(join(root,dir),{withFileTypes:true})){const p=dir+'/'+entry.name;if(entry.isDirectory())await assets(p);else{if(!entry.isFile()||!/^assets\/[a-zA-Z0-9_./-]+\.(webp|png|jpg|jpeg|svg)$/i.test(p))throw Error('Unapproved asset '+p);if((await stat(join(root,p))).size>25*1024*1024)throw Error('Asset too large '+p);await copy(p)}}}await assets('assets');
}console.log('Built '+dest+' from explicit allowlist.');
