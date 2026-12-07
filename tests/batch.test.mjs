import test from 'node:test';
import assert from 'node:assert/strict';
import {batchBuildings} from '../site/matching.mjs';
const box=[39,47,39.01,47.01],r=[[39.001,47.001],[39.002,47.001],[39.002,47.002],[39.001,47.002],[39.001,47.001]];
function f(source,id,geometry={type:'Polygon',coordinates:[r]}){
 return {type:'Feature',id,geometry,properties:source==='osm'?{_source:source,building:'yes'}:source==='overture'?{_source:source,_geometry:'full_geoparquet',_release:'2026-11-18.0'}:{_source:'nspd',_category:36369,cad_num:id}};
}
test('batch reciprocal grouping preserves sources and candidate evidence',()=>{
 const input=[f('osm','way/1'),f('overture','gers-1'),f('nspd','61:44:0000001:1')],before=JSON.stringify(input);
 const out=batchBuildings(input,box);assert.equal(out.features.length,1);assert.equal(out.metadata.paired,1);
 const p=out.features[0].properties;assert.equal(p.status,'strong_candidate');assert.equal(p.sources.length,2);assert.equal(p.candidates[0].evidence.length,2);assert.equal(p.geometrySource.source,'osm');assert.equal(p.cad_num,undefined);
 assert.equal(JSON.stringify(input),before);
});
test('batch ambiguous duplicates and unavailable cadastre are never forced into a pair',()=>{
 const osm=f('osm','way/1'),a=f('overture','gers-1'),b=f('overture','gers-2');
 const out=batchBuildings([osm,a,b,f('nspd','61:44:0000001:1')],box);
 assert.equal(out.metadata.paired,0);assert.equal(out.features.length,3);assert.ok(out.features.every(x=>x.properties.status==='ambiguous'));
 assert.equal(batchBuildings([osm],box).features[0].properties.status,'no_cadastre_loaded');
});
