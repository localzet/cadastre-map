import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createGatewayServer} from '../../gateway/server.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const dir=mkdtempSync(join(tmpdir(),'registry-browser-')),token='a'.repeat(64);
const {server}=createGatewayServer({registryPath:join(dir,'registry.sqlite'),registryOperators:{alice:createHash('sha256').update(token).digest('hex')}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try {
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:800}});
 page.on('pageerror',e=>console.error('page error:',e.message));
 // Simulate unavailable NSPD. Overture should still load real public tiles.
 await page.route('**/api/aeggis/**',route=>route.abort());
 await page.route('**/api/geoportal/**',route=>route.abort());
 await page.goto(base+'/#lat=47.225995&lon=39.706253&z=16',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>/фрагментов|Overture недоступен/.test(document.querySelector('#overtureStatus')?.textContent||''),{},{timeout:90000});
 const state=await page.locator('#overtureStatus').innerText();
 console.log(state);
 assert.match(state,/:[ ]+[1-9][0-9]* фрагментов; 0 ошибок тайлов/);
 assert.equal(await page.locator('#count').innerText(),'Векторных объектов: 0');
 await page.locator('#export').click();
 assert.match(await page.locator('#status').innerText(),/Нет векторных объектов/);
 await page.locator('#overture').uncheck();
 assert.equal(await page.locator('#overtureStatus').innerText(),'Выключено');
 await page.locator('#demo').selectOption('region');
 await page.waitForFunction(()=>/z[3-8]$/.test(document.querySelector('#coords')?.textContent||''));
 // Controlled geometry fixture: the parcel has the same outline but must not be a candidate.
 await page.unroute('**/api/geoportal/**');
 const lon=39.706253,lat=47.225995,d=.00012;
 const ring=[[lon-d,lat-d],[lon+d,lat-d],[lon+d,lat+d],[lon-d,lat+d],[lon-d,lat-d]];
 await page.route('**/api/geoportal/v1/intersects?*',async route=>{
  const cat=route.request().postDataJSON().categories[0].id;
  await route.fulfill({json:{type:'FeatureCollection',crs:{type:'name',properties:{name:'EPSG:4326'}},features:[{type:'Feature',id:String(cat),geometry:{type:'Polygon',coordinates:[ring]},properties:{options:{cad_num:cat===36369?'61:44:0000001:1':'61:44:0000001:2'}}}]}});
 });
 await page.route('https://overpass-api.de/api/interpreter',async route=>{
  await route.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:{elements:[
   ...ring.slice(0,4).map(([lon,lat],i)=>({type:'node',id:i+1,lat,lon})),
   {type:'way',id:10,nodes:[1,2,3,4,1],tags:{building:'yes','addr:street':'Садовая','addr:housenumber':'42'}}
  ]}});
 });
 await page.locator('#demo').selectOption('rostov');
 await page.locator('#area').click();
 await page.waitForFunction(()=>document.querySelector('#count')?.textContent==='Векторных объектов: 2'&&document.querySelector('#status')?.textContent.startsWith('НСПД: получено'));
 await page.locator('#osm').click();
 await page.waitForFunction(()=>document.querySelector('#count')?.textContent==='Векторных объектов: 3');
 const mapBox=await page.locator('#map').boundingBox();
 await page.mouse.click(mapBox.x+mapBox.width/2,mapBox.y+mapBox.height/2);
 await page.getByRole('button',{name:'Сопоставить с загруженными зданиями ЕГРН'}).click();
 const popup=page.locator('.leaflet-popup-content');
 await popup.getByText('Сильный геометрический кандидат, не подтверждённая привязка.').waitFor();
 assert.match(await popup.innerText(),/61:44:0000001:1 · IoU 100%/);
 assert.doesNotMatch(await popup.innerText(),/61:44:0000001:2/);
 console.log('Geometry fixture: building candidate IoU 100%, parcel excluded.');
 // A full GeoParquet feature is served independently of the overview PMTiles.
 await page.route('**/api/overture/buildings?*',route=>route.fulfill({json:{type:'FeatureCollection',release:'2026-11-18.0',features:[{type:'Feature',id:'gers-fixture',geometry:{type:'Polygon',coordinates:[ring]},properties:{_source:'overture',_geometry:'full_geoparquet',_release:'2026-11-18.0',sources:[{dataset:'fixture'}]}}]}}));
 await page.locator('#overtureFull').click();
 await page.waitForFunction(()=>document.querySelector('#count')?.textContent==='Векторных объектов: 4');
 await page.locator('#comparison').click();
 await page.waitForFunction(()=>document.querySelector('#comparisonStatus')?.textContent.includes('Групп: 1; пар OSM/Overture: 1; сильных кандидатов: 1'));
 assert.equal(await page.locator('#comparisonExport').isEnabled(),true);
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#comparisonExport').click()]);
 assert.equal(download.suggestedFilename(),'building-comparison.geojson');
 const stream=await download.createReadStream(),chunks=[];
 for await(const chunk of stream)chunks.push(chunk);
 const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 assert.equal(result.features.length,1);
 assert.equal(result.features[0].properties.sources.length,2);
 assert.equal(result.features[0].properties.candidates[0].id,'61:44:0000001:1');
 assert.equal(result.features[0].properties.cad_num,undefined);
 // Operator history is explicit and survives reload in local storage.
 await page.locator('#demo').selectOption('rostov');
 const m=await page.locator('#map').boundingBox();
 await page.mouse.click(m.x+m.width/2,m.y+m.height/2);
 await page.getByRole('button',{name:'Зарегистрировать группу'}).click();
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('Локальных групп: 1'));
 const review=page.locator('.leaflet-popup-content');
 await review.locator('textarea').fill('Сверено по тестовым документам');
 await review.getByRole('button',{name:'Принять 61:44:0000001:1',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('принятых оператором: 1'));
 const registryState=await page.evaluate(()=>JSON.parse(localStorage.getItem('cadastre-map.operator-registry.v1')));
 assert.equal(registryState.records[0].history.length,2);
 assert.equal(registryState.records[0].accepted,'61:44:0000001:1');
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('принятых оператором: 1'));
 console.log('Operator fixture: UUID, explicit acceptance and persisted history verified.');
 // Remote mode authenticates and persists independently from the local browser registry.
 await page.locator('#registryToken').fill(token);
 await page.locator('#registryConnect button').click();
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('Сервер · alice · ревизия 0'));
 await page.locator('#area').click();
 await page.waitForFunction(()=>document.querySelector('#count')?.textContent==='Векторных объектов: 2'&&document.querySelector('#status')?.textContent.startsWith('НСПД: получено'));
 await page.locator('#osm').click();
 await page.waitForFunction(()=>document.querySelector('#count')?.textContent==='Векторных объектов: 3');
 await page.locator('#overtureFull').click();
 await page.waitForFunction(()=>document.querySelector('#count')?.textContent==='Векторных объектов: 4');
 await page.locator('#comparison').click();
 await page.waitForFunction(()=>document.querySelector('#comparisonStatus')?.textContent.includes('Групп: 1; пар OSM/Overture: 1; сильных кандидатов: 1'));
 await page.locator('#demo').selectOption('rostov');
 const m2=await page.locator('#map').boundingBox();
 await page.mouse.click(m2.x+m2.width/2,m2.y+m2.height/2);
 await page.getByRole('button',{name:'Зарегистрировать группу'}).click();
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('ревизия 1'));
 await page.locator('.leaflet-popup-content textarea').fill('Серверное тестовое решение');
 await page.getByRole('button',{name:'Принять 61:44:0000001:1',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('ревизия 2'));
 const persisted=await fetch(base+'/api/registry',{headers:{Authorization:'Bearer '+token}}).then(r=>r.json());
 assert.equal(persisted.state.records[0].history.at(-1).operator,'alice');
 assert.equal(persisted.state.records[0].accepted,'61:44:0000001:1');
 await page.locator('#registryLocal').click();
 await page.waitForFunction(()=>document.querySelector('#registryStatus')?.textContent.includes('Локальных групп: 1'));
 console.log('Shared registry fixture: authenticated remote history and separate local state verified.');
 // Local manual geometry is a separate revision, not a changed original contour.
 await page.locator('#demo').selectOption('rostov');
 // Preview refreshes may reorder source paths, but never cover the comparison interaction plane.
 await page.locator('#overture').check();
 await page.waitForFunction(()=>/фрагментов; 0 ошибок тайлов/.test(document.querySelector('#overtureStatus')?.textContent||''),{},{timeout:90000});
 const comparisonPath=page.locator('.leaflet-comparison-pane path.leaflet-interactive');
 await comparisonPath.waitFor({state:'visible'});
 assert.equal(await page.locator('.leaflet-comparison-pane').evaluate(el=>getComputedStyle(el).zIndex),'430');
 await comparisonPath.click();
 await page.locator('.leaflet-popup-content').getByText(/Группа контуров/).waitFor();
 await page.getByRole('button',{name:'Редактировать пользовательский контур'}).click();
 await page.locator('#overture').uncheck();
 await page.locator('#editPanel').waitFor({state:'visible'});
 await page.locator('#editNote').fill('Контур для теста, отдельно от исходного');
 await page.locator('#editSave').click();
 await page.locator('#editPanel').waitFor({state:'hidden'});
 const edited=await page.evaluate(()=>JSON.parse(localStorage.getItem('cadastre-map.operator-registry.v1')));
 assert.equal(edited.records[0].history.at(-1).action,'edit_geometry');
 assert.equal(edited.records[0].draftGeometry.type,'Polygon');
 assert.equal(edited.records[0].accepted,'61:44:0000001:1');
 assert.equal(edited.records[0].history.at(-1).evidence.geometry.type,'Polygon');
 await page.locator('#dataRefresh').click();
 await page.waitForFunction(()=>document.querySelector('#dataStatus')?.textContent.includes('ГИС ЖКХ: индекс отсутствует'));
 assert.equal(await page.locator('#housingForm button').isEnabled(),false);
 assert.equal(await page.locator('#garForm button').isEnabled(),false);
 assert.match(await page.locator('#housingAvailability').innerText(),/региональные данные ещё не загружены/);
 assert.equal(await page.locator('#housingResult').innerText(),'');
 // Controlled availability/lookup responses only; not evidence of live source access.
 await page.route('**/api/data-status',route=>route.fulfill({json:{sources:{gar:{status:'available',snapshotDate:'2026-12-01',count:1},housing:{status:'available',snapshotDate:'2026-12-01',count:1}}}}));
 await page.route('**/api/housing/lookup?*',route=>route.fulfill({json:{source:'Тестовый ЖКХ',snapshotDate:'2026-12-01',license:'fixture',items:[{attributes:{year:'1980'}}]}}));
 await page.route('**/api/gar/lookup?*',route=>route.fulfill({json:{snapshotDate:'2026-12-01',matchType:'address_candidate',items:[{address:'Тестовая улица, 42',guid:'00000000-0000-4000-8000-000000000001',cadastralNumbers:[]}]}}));
 await page.locator('#dataRefresh').click();
 await page.waitForFunction(()=>!document.querySelector('#housingForm button').disabled&&!document.querySelector('#garForm button').disabled&&document.querySelector('#housingAvailability').textContent.includes('Данные доступны'));
 await page.locator('#housingId').fill('61:44:0000001:1');
 await page.locator('#housingForm button').click();
 await page.waitForFunction(()=>document.querySelector('#housingResult')?.textContent.includes('1980'));
 await page.locator('#garId').fill('61:44:0000001:1');
 await page.locator('#garForm button').click();
 await page.waitForFunction(()=>document.querySelector('#garResult')?.textContent.includes('Тестовая улица, 42'));
 await page.unroute('**/api/gar/lookup?*');
 await page.route('**/api/gar/lookup?*',route=>route.fulfill({json:{snapshotDate:'2026-12-01',matchType:'cadastral_number',items:[],truncated:false}}));
 await page.locator('#garForm button').click();
 await page.waitForFunction(()=>document.querySelector('#garResult')?.textContent.includes('Совпадений в загруженном индексе нет.'));
 await page.unroute('**/api/data-status');await page.unroute('**/api/housing/lookup?*');await page.unroute('**/api/gar/lookup?*');
 await page.locator('#dataRefresh').click();
 await page.waitForFunction(()=>document.querySelector('#housingForm button').disabled&&document.querySelector('#garForm button').disabled);
 assert.equal(await page.locator('#housingResult').innerText(),'');
 assert.equal(await page.locator('#garResult').innerText(),'');
 console.log('Manual geometry revision and source availability transitions verified with controlled lookup fixtures.');
 await page.locator('#manualNew').click();
 await page.locator('#editPanel').waitFor({state:'visible'});
 const b3=await page.locator('#map').boundingBox();
 for(const [x,y] of [[-60,-60],[-30,-60],[-30,-30],[-60,-30]])await page.mouse.click(b3.x+b3.width/2+x,b3.y+b3.height/2+y);
 await page.locator('#editNote').fill('Независимое тестовое наблюдение');
 await page.locator('#editSave').click();
 await page.locator('#editPanel').waitFor({state:'hidden'});
 const manual=await page.evaluate(()=>JSON.parse(localStorage.getItem('cadastre-map.operator-registry.v1')).records.find(r=>r.kind==='manual'));
 assert.equal(manual.accepted,null);assert.equal(manual.history[0].action,'create_manual');
 console.log('Standalone manual building verified; no cadastral identity assigned.');
 // Offline basis is explicitly selected; identical live and imported numbers are not mixed.
 await page.locator('#cadastreSnapshot').locator('..').locator('summary').click();
 await page.locator('#cadastreLabel').fill('Контролируемая тестовая выгрузка');
 await page.locator('#cadastreDate').fill('2026-12-01');
 await page.locator('#cadastreFile').setInputFiles({name:'fixture.geojson',mimeType:'application/geo+json',buffer:Buffer.from(JSON.stringify({type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'Polygon',coordinates:[ring]},properties:{object_type:'building',cad_num:'61:44:0000001:1'}}]}))});
 await page.locator('#cadastreSnapshot button').click();
 await page.waitForFunction(()=>document.querySelector('#cadastreMode').value==='cadastre_import'&&document.querySelector('#status').textContent.includes('SHA-256'));
 await page.locator('#comparison').click();
 await page.waitForFunction(()=>document.querySelector('#comparisonStatus').textContent.includes('сильных кандидатов: 1'));
 const [offlineDownload]=await Promise.all([page.waitForEvent('download'),page.locator('#comparisonExport').click()]);
 const offlineChunks=[];for await(const chunk of await offlineDownload.createReadStream())offlineChunks.push(chunk);
 const offline=JSON.parse(Buffer.concat(offlineChunks).toString('utf8'));
 assert.equal(offline.metadata.cadastreMode,'cadastre_import');
 assert.equal(offline.features[0].properties.candidates[0].evidence[0].cadastre.source,'cadastre_import');
 assert.match(offline.features[0].properties.candidates[0].evidence[0].cadastre.snapshot.sha256,/^[a-f0-9]{64}$/);
 console.log('Offline cadastral snapshot basis and provenance verified.');




 await page.locator('#clear').click();
 assert.equal(await page.locator('#comparisonExport').isEnabled(),false);
 console.log('Batch fixture: one group, two sources, one strong candidate; comparison export verified.');
} finally {
 await browser?.close();
 await new Promise(resolve=>server.close(resolve));
 rmSync(dir,{recursive:true,force:true});
}
