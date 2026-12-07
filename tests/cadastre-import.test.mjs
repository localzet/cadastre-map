import test from 'node:test';
import assert from 'node:assert/strict';
import {importCadastreSnapshot} from '../site/cadastre-import.mjs';
import {compareBuilding,batchBuildings} from '../site/matching.mjs';
const r=[[39.7,47.22],[39.701,47.22],[39.701,47.221],[39.7,47.221],[39.7,47.22]];
const geo={type:'Polygon',coordinates:[r]},id='61:44:0000001:1';
const f=(properties)=>({type:'Feature',geometry:geo,properties});
const meta={label:'authorized test',date:'2026-12-01',sha256:'a'.repeat(64)};
const fc=features=>({type:'FeatureCollection',features});
test('offline snapshot admits only explicit regional buildings and preserves provenance',()=>{
 const data=fc([f({object_type:'building',cad_num:id}),f({_category:36368,cad_num:'61:44:0000001:2'}),f({cad_num:'61:44:0000001:3'})]);
 const imported=importCadastreSnapshot(data,meta);
 assert.equal(imported.features.length,1);assert.equal(imported.omitted,2);
 assert.deepEqual(imported.features[0].properties._snapshot,meta);
 assert.throws(()=>importCadastreSnapshot(fc([data.features[0],data.features[0]]),meta),/Повтор/);
 assert.throws(()=>importCadastreSnapshot(data,{...meta,date:'2026-02-31'}),/дату/);
});
test('live and offline cadastral bases never mix; exported evidence identifies snapshot',()=>{
 const imported=importCadastreSnapshot(fc([f({object_type:'building',cad_num:id})]),meta).features[0];
 const osm={...f({_source:'osm',building:'yes'}),id:'way/1'},live=f({_source:'nspd',_category:36369,cad_num:id});
 assert.equal(compareBuilding(osm,[imported]).status,'no_cadastre_loaded');
 assert.equal(compareBuilding(osm,[live,imported],'cadastre_import').candidates.length,1);
 const result=batchBuildings([osm,live,imported],[39.69,47.21,39.72,47.24],'cadastre_import');
 assert.equal(result.features[0].properties.status,'strong_candidate');
 assert.equal(result.metadata.sourceCounts.cadastre,1);
 assert.deepEqual(result.features[0].properties.candidates[0].evidence[0].cadastre.snapshot,meta);
});

test('negative results retain the chosen snapshot and cannot combine multiple snapshots',()=>{
 const imported=importCadastreSnapshot(fc([f({object_type:'building',cad_num:id})]),meta).features[0];
 const osm={...f({_source:'osm',building:'yes'}),id:'way/1',geometry:{type:'Polygon',coordinates:[r.map(([x,y])=>[x+.005,y])]}};
 const extent=[39.69,47.21,39.72,47.24];
 const result=batchBuildings([osm,imported],extent,'cadastre_import');
 assert.equal(result.features[0].properties.status,'no_overlap');
 assert.deepEqual(result.features[0].properties.cadastreBasis.snapshot,meta);
 assert.deepEqual(result.metadata.cadastreBasis.snapshot,meta);
 assert.deepEqual(compareBuilding(osm,[imported],'cadastre_import').cadastreBasis.snapshot,meta);
 const other={...imported,properties:{...imported.properties,_snapshot:{...meta,sha256:'b'.repeat(64)}}};
 assert.throws(()=>batchBuildings([osm,imported,other],extent,'cadastre_import'),/только один/);
});
