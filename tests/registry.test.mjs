import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyRegistry,inspectRegistry,reviewBuilding,loadRegistry,persistRegistry,REGISTRY_KEY} from '../site/registry.mjs';
const a='12345678-1234-1234-1234-123456789012',b='12345678-1234-1234-1234-123456789013',cad='61:44:0000001:1';
const make=(id='way/1')=>({type:'Feature',geometry:{type:'Polygon',coordinates:[[[39,47],[39.1,47],[39.1,47.1],[39,47]]]},properties:{_source:'comparison',status:'strong_candidate',sources:[{source:'osm',id}],geometrySource:{source:'osm',id},candidates:[{id:cad,iou:1,evidence:[]}]}});
test('persistent identity, review history, conflicting claim and revoke',()=>{
 const f=make(),s=emptyRegistry();
 const one=reviewBuilding(s,f,{action:'register',id:a});
 assert.equal(s.records.length,0);assert.equal(inspectRegistry(one,f).record.id,a);
 assert.throws(()=>reviewBuilding(one,f,{action:'accept',candidate:cad,note:''}),/основание/);
 const two=reviewBuilding(one,f,{action:'accept',candidate:cad,note:'Сверены документы'});
 assert.equal(two.records[0].accepted,cad);assert.equal(two.records[0].history.length,2);
 assert.throws(()=>reviewBuilding(two,make('way/2'),{action:'accept',candidate:cad,note:'проверка',id:b}),/другой группы/);
 const changed=make();changed.properties.candidates[0].iou=.8;
 assert.equal(inspectRegistry(two,changed).status,'needs_review');
 changed.properties.sources.push({source:'overture',id:'gers-1'});
 assert.equal(inspectRegistry(two,changed).status,'identity_conflict');
 assert.throws(()=>reviewBuilding(two,changed,{action:'accept',candidate:cad,note:'x'}),/состав источников|Состав источников/);
 const three=reviewBuilding(two,f,{action:'revoke',note:'Ошибка в документе'});
 assert.equal(three.records[0].accepted,null);assert.equal(three.records[0].history.length,3);
});
test('local storage round trip and corrupted data fail closed',()=>{
 const m=new Map(),storage={getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)};
 const s=reviewBuilding(emptyRegistry(),make(),{action:'register',id:a});
 persistRegistry(storage,s);assert.deepEqual(loadRegistry(storage),s);
 m.set(REGISTRY_KEY,'{"schema":999}');assert.throws(()=>loadRegistry(storage));assert.equal(m.get(REGISTRY_KEY),'{"schema":999}');
});

test('rejecting another candidate never refreshes a stale accepted association',()=>{
 const f=make(),s=reviewBuilding(emptyRegistry(),f,{action:'accept',candidate:cad,note:'verified',id:a});
 const changed=make();changed.properties.candidates[0].iou=.8;
 changed.properties.candidates.push({id:'61:44:0000001:2',iou:.5,evidence:[]});
 const updated=reviewBuilding(s,changed,{action:'reject',candidate:'61:44:0000001:2',note:'not this one'});
 assert.equal(updated.records[0].accepted,cad);
 assert.equal(inspectRegistry(updated,changed).status,'needs_review');
});
