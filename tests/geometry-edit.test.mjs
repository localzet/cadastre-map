import test from 'node:test';
import assert from 'node:assert/strict';
import {validateDraft} from '../site/geometry-edit.mjs';
import {reviewBuilding,emptyRegistry,reviewManualBuilding} from '../site/registry.mjs';
const ring=[[39.7,47.22],[39.701,47.22],[39.701,47.221],[39.7,47.221],[39.7,47.22]],g={type:'Polygon',coordinates:[ring]};
test('draft validation rejects crossing, open and out-of-region rings',()=>{
 assert.deepEqual(validateDraft(g),g);
 assert.throws(()=>validateDraft({type:'Polygon',coordinates:[[ring[0],ring[2],ring[1],ring[3],ring[0]]]}),/Самопересечение/);
 assert.throws(()=>validateDraft({type:'Polygon',coordinates:[ring.slice(0,-1)]}),/замкнут/);
 assert.throws(()=>validateDraft({type:'Polygon',coordinates:[ring.map(([x,y])=>[x+20,y])]}),/демо/);
});
test('editing never changes source evidence or sets a cadastral number',()=>{
 const f={type:'Feature',geometry:g,properties:{_source:'comparison',status:'no_overlap',sources:[{source:'osm',id:'way/1'}],geometrySource:{source:'osm',id:'way/1'},candidates:[]}},id='12345678-1234-1234-1234-123456789012';
 const draft={type:'Polygon',coordinates:[ring.map(([x,y])=>[x+.0001,y])]},before=JSON.stringify(f);
 const a=reviewBuilding(emptyRegistry(),f,{action:'edit_geometry',note:'field survey',draft,id});
 assert.deepEqual(a.records[0].draftGeometry,draft);assert.deepEqual(a.records[0].history[0].evidence.geometry,g);assert.equal(a.records[0].accepted,null);assert.equal(JSON.stringify(f),before);
 const b=reviewBuilding(a,f,{action:'reset_geometry',note:'restore'});
 assert.equal(b.records[0].draftGeometry,null);assert.equal(b.records[0].history.length,2);
});

test('independent manual object has stable identity, no cadastral candidate and archive history',()=>{
 const id='12345678-1234-1234-1234-123456789012';
 const a=reviewManualBuilding(emptyRegistry(),{action:'create_manual',id,draft:g,note:'survey'});
 assert.equal(a.records[0].kind,'manual');assert.equal(a.records[0].accepted,null);
 assert.equal(a.records[0].history[0].evidence.source,'manual_observation');
 const b=reviewManualBuilding(a,{action:'edit_manual',recordId:id,draft:g,note:'corrected'});
 assert.equal(b.records[0].id,id);assert.equal(b.records[0].history.length,2);
 const c=reviewManualBuilding(b,{action:'archive_manual',recordId:id,note:'removed'});
 assert.equal(c.records[0].archived,true);assert.equal(c.records[0].draftGeometry,null);assert.equal(c.records[0].history.length,3);
 assert.throws(()=>reviewManualBuilding(c,{action:'edit_manual',recordId:id,draft:g,note:'x'}),/архивирован/);
});
