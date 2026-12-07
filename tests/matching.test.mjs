import test from 'node:test';
import assert from 'node:assert/strict';
import {compareBuilding,isFactualBuilding,isCadastralBuilding} from '../site/matching.mjs';
const ring=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const poly=(rings,properties)=>({type:'Feature',geometry:{type:'Polygon',coordinates:rings},properties});
const osm=(rings=[ring(39,47,.001,.001)],tags={})=>poly(rings,{_source:'osm',tags:{building:'yes',...tags}});
const cad=(rings=[ring(39,47,.001,.001)],id='61:44:0000001:1',category=36369)=>poly(rings,{_source:'nspd',_category:category,options:{cad_num:id}});
test('matching excludes parcels, unknown categories, fragments and building parts',()=>{
 const f=osm(),parcel=cad(undefined,'61:44:0000001:2',36368),unknown=cad(undefined,'61:44:0000001:3',0);
 assert.equal(isCadastralBuilding(parcel),false);assert.equal(isCadastralBuilding(unknown),false);
 assert.equal(isFactualBuilding(osm(undefined,{'building:part':'yes'})),false);
 assert.equal(compareBuilding({...f,properties:{...f.properties,_source:'overture',_geometry:'display_tile_fragment'}},[cad()]).status,'unsupported');
 assert.equal(compareBuilding(f,[parcel,unknown]).status,'no_cadastre_loaded');
});
test('real intersection score, no mutation or automatic cadastral link',()=>{
 const f=osm(),before=JSON.stringify(f);
 const result=compareBuilding(f,[cad()]);
 assert.equal(result.status,'strong_candidate');assert.equal(result.candidates[0].iou,1);
 assert.equal(JSON.stringify(f),before);
 const half=compareBuilding(f,[cad([ring(39.0005,47,.001,.001)])]);
 assert.equal(half.status,'weak_candidate');assert.ok(Math.abs(half.candidates[0].iou-1/3)<1e-8);
 assert.equal(compareBuilding(f,[cad([ring(39.002,47,.001,.001)])]).status,'no_overlap');
});
test('multiple candidates, holes and multipolygons',()=>{
 const f=osm(),a=cad(),b=cad([ring(39.0005,47,.0005,.001)],'61:44:0000001:2');
 assert.equal(compareBuilding(f,[a,b]).status,'ambiguous');
 const donut=osm([ring(39,47,.001,.001),ring(39.00025,47.00025,.0005,.0005)]);
 assert.equal(compareBuilding(donut,[cad([ring(39.0003,47.0003,.0002,.0002)])]).status,'no_overlap');
 const multi={...a,geometry:{type:'MultiPolygon',coordinates:[a.geometry.coordinates,[ring(39.002,47,.001,.001)]]}};
 assert.ok(Math.abs(compareBuilding(f,[multi]).candidates[0].iou-.5)<1e-8);
});
