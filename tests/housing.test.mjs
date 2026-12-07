import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {housingLookup} from '../gateway/housing.mjs';
test('housing exact identifier lookup is reference-only and missing source differs from no match',t=>{
 const dir=mkdtempSync(join(tmpdir(),'housing-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'h.sqlite'),db=new DatabaseSync(file);
 db.exec("CREATE TABLE metadata(key,value); CREATE TABLE houses(fias,cadastre,attrs); INSERT INTO metadata VALUES('schema','1'),('region','61'),('source','GIS ЖКХ'),('snapshot_date','2026-08-01'),('license','fixture'),('source_url','https://dom.gosuslugi.ru/');");
 db.prepare('INSERT INTO houses VALUES(?,?,?)').run('12345678-1234-1234-1234-123456789012','61:44:0000001:1','{"address":"Ростов-на-Дону","year":"1980"}');db.close();
 const q=id=>housingLookup(file,new URLSearchParams({id}));
 assert.equal(q('61:44:0000001:1').data.items[0].attributes.year,'1980');
 assert.equal(q('12345678-1234-1234-1234-123456789012').data.items.length,1);
 assert.equal(q('61:44:0000001:2').data.items.length,0);
 assert.equal(q('77:44:0000001:1').status,400);
 assert.equal(housingLookup(join(dir,'missing'),new URLSearchParams({id:'61:44:0000001:1'})).status,503);
});
