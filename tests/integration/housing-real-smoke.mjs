import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createGatewayServer} from '../../gateway/server.mjs';
const samples=JSON.parse(await readFile('staging/housing-lookup-samples.json','utf8'));
const {server}=createGatewayServer({registryOperators:{}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 const base='http://127.0.0.1:'+server.address().port;
 const meta=await fetch(base+'/api/data-status').then(r=>r.json());
 assert.equal(meta.sources.housing.status,'available');
 assert.equal(meta.sources.housing.referencePeriod,'2026-08');
 for(const [kind,sample] of Object.entries(samples)){
  const response=await fetch(base+'/api/housing/lookup?'+new URLSearchParams({id:sample.id}));
  assert.equal(response.status,200);
  const d=await response.json();
  assert.equal(d.snapshotDateKind,'publication');assert.equal(d.referencePeriod,'2026-08');
  assert.equal(d.items.length,1);assert.equal(d.items[0].attributes.address,sample.address);
  assert.equal(d.matchType,kind==='fias'?'fias_id':'cadastral_number');
  console.log('Actual publisher '+kind+' lookup verified against source CSV.');
 }
 const missing=await fetch(base+'/api/housing/lookup?id=not-an-id');
 assert.equal(missing.status,400);
 const report=JSON.parse(await readFile('housing-real-report.json','utf8'));
 assert.equal(meta.sources.housing.count,report.stats.indexed_rows);
 console.log('Housing API real-data verification PASS.');
}finally{await new Promise(r=>server.close(r))}
