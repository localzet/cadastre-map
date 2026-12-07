import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {createGatewayServer} from '../../gateway/server.mjs';
import {ROSTOV_PRESETS} from '../../site/core.mjs';
import {isFactualBuilding,batchBuildings} from '../../site/matching.mjs';
const path=resolve(process.argv[2]||'data/overture61.sqlite');
const {server}=createGatewayServer({overturePath:path,registryOperators:{}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
try{
 const meta=await fetch(base+'/api/data-status').then(r=>r.json());
 const o=meta.sources.overture;
 assert.equal(o.status,'available');
 assert.equal(o.release,'2026-11-18.0');
 assert.equal(o.count,6454544);
 assert.deepEqual(o.extent,[38,45.9,44.4,50.4]);
 for(const city of ['rostov','taganrog','novocherkassk','shakhty','volgodonsk']){
  const [lat,lon]=ROSTOV_PRESETS[city],d=.003;
  const extent=[lon-d,lat-d,lon+d,lat+d];
  const response=await fetch(base+'/api/overture/buildings?bbox='+extent.join(','));
  assert.equal(response.status,200,city);
  const data=await response.json();
  assert.equal(data.release,o.release);
  assert.ok(data.features.length>0,city);
  assert.equal(new Set(data.features.map(f=>f.id)).size,data.features.length,city);
  assert.ok(data.features.every(f=>isFactualBuilding(f)&&f.properties._geometry==='full_geoparquet'&&f.properties._release===o.release),city);
  // A geometry match with no loaded cadastral vectors must never be treated as an unregistered building.
  const compared=batchBuildings(data.features,extent);
  assert.ok(compared.features.length>0,city);
  assert.ok(compared.features.every(f=>f.properties.status==='no_cadastre_loaded'&&f.properties.candidates.length===0),city);
  console.log(city+': '+data.features.length+' original buildings; '+compared.features.length+' comparison groups; '+compared.metadata.skipped+' skipped');
 }
 console.log('Real regional Overture API and independent comparison verified.');
}finally{await new Promise(r=>server.close(r))}
