import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const sample=JSON.parse(await readFile('staging/cross-source-sample.json','utf8'));
const base=process.argv[2]||'http://127.0.0.1:8080';
const meta=await fetch(base+'/api/data-status').then(r=>r.json());
for(const [kind,count] of Object.entries({gar:1127708,housing:21725,overture:6454544})){
 assert.equal(meta.sources[kind].status,'available');assert.equal(meta.sources[kind].count,count);
}
assert.equal(meta.sources.gar.snapshotDate,'2026-12-08');assert.equal(meta.sources.housing.referencePeriod,'2026-08');
for(const [type,id] of Object.entries({fias:sample.fias,cadastre:sample.cadastre})){
 for(const kind of ['gar','housing']){
  const r=await fetch(base+'/api/'+kind+'/lookup?'+new URLSearchParams({id}));assert.equal(r.status,200);const d=await r.json();assert.equal(d.items.length,1);
  if(kind==='gar'){assert.equal(d.items[0].guid,sample.fias);assert.equal(d.items[0].address,sample.garAddress);assert.ok(d.items[0].cadastralNumbers.includes(sample.cadastre))}
  else{assert.equal(d.items[0].fias,sample.fias);assert.equal(d.items[0].cadastre,sample.cadastre)}
  console.log('Independent real '+kind+' '+type+' lookup PASS');
 }
}
const r=await fetch(base+'/api/overture/buildings?bbox=39.704,47.224,39.708,47.228');assert.equal(r.status,200);const data=await r.json();assert.ok(data.features.length);assert.ok(data.features.every(f=>f.properties._geometry==='full_geoparquet'));
console.log('All three installed real regional indexes PASS; live NSPD not tested by this job.');
