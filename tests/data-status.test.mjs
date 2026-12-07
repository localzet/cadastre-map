import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {dataStatus} from '../gateway/data-status.mjs';
test('data diagnostics distinguish missing, invalid, available and untested sources',t=>{
 const dir=mkdtempSync(join(tmpdir(),'status-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const gar=join(dir,'gar.sqlite'),housing=join(dir,'housing.sqlite');
 writeFileSync(housing,'invalid');
 const db=new DatabaseSync(gar);
 db.exec("CREATE TABLE metadata(key,value); CREATE TABLE houses(id); CREATE TABLE cadastre(id); INSERT INTO metadata VALUES('schema','1'),('region','61'),('snapshot_date','2026-12-04'),('houses','42');");db.close();
 const s=dataStatus({gar,housing,overture:join(dir,'missing')},false).sources;
 assert.equal(s.gar.status,'available');assert.equal(s.gar.count,42);
 assert.equal(s.housing.status,'invalid');assert.equal(s.overture.status,'missing');assert.equal(s.nspd.status,'not_checked');assert.equal(s.registry.status,'disabled');
});
