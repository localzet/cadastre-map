import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {server} from '../../gateway/server.mjs';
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
} finally {
 await browser?.close();
 await new Promise(resolve=>server.close(resolve));
}
