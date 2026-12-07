import test from 'node:test';
import assert from 'node:assert/strict';
import {ROSTOV_DEMO,ROSTOV_PRESETS,OVERTURE_ARCHIVE,OVERTURE_RELEASE,viewTiles,tileBuilding,factualProperties} from '../site/core.mjs';
test('Rostov region navigation is not a geographic filter',()=>{
 assert.equal(ROSTOV_DEMO.zoom,8);assert.equal(ROSTOV_PRESETS.rostov[2],16);
 assert.match(OVERTURE_ARCHIVE,/2026-11-18\.0\/buildings\.pmtiles$/);
});
test('bounded XYZ tiles and invalid extents',()=>{
 const tiles=viewTiles([39.70,47.22,39.71,47.23],14);
 assert.ok(tiles.length>0&&tiles.length<=36);
 assert.equal(new Set(tiles.map(t=>t.x+':'+t.y)).size,tiles.length);
 assert.ok(tiles.every(t=>t.z===14&&t.x>=0&&t.x<16384&&t.y>=0&&t.y<16384));
 assert.throws(()=>viewTiles([-180,-80,180,80],14),/большая область/);
 assert.throws(()=>viewTiles([170,10,-170,20],14));
 assert.deepEqual(viewTiles([-180,-85,180,85],0),[{z:0,x:0,y:0}]);
});
test('tile fragments never assert cadastral identity',()=>{
 const f=tileBuilding({type:'Feature',id:'example',properties:{height:12},geometry:{type:'Polygon',coordinates:[[[39,47],[39.1,47],[39.1,47.1],[39,47]]]}});
 assert.equal(f.properties._source,'overture');assert.equal(f.properties._release,OVERTURE_RELEASE);
 assert.equal(f.properties._geometry,'display_tile_fragment');assert.equal(f.properties._cadastre_status,'not_checked');
 assert.equal(tileBuilding({geometry:{type:'Point',coordinates:[39,47]}}),null);
});
test('OSM nested address tags are available without inventing addresses',()=>{
 assert.equal(factualProperties({properties:{tags:{'addr:street':'Садовая','addr:housenumber':'42'}}}).address,'Садовая, 42');
 assert.equal(factualProperties({properties:{tags:{'addr:street':'Садовая'}}}).address,undefined);
});
