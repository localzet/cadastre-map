import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import {server} from '../gateway/server.mjs';
test('same-origin frontend and health endpoint',async t=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const page=await fetch(base+'/');assert.equal(page.status,200);const html=await page.text();assert.match(html,/CADASTRE/);assert.match(html,/Ростовская область/);assert.match(html,/id="overture"/);
 // Module scripts send an Origin header, including same-origin module requests.
 const js=await fetch(base+'/app.mjs',{headers:{Origin:base}});assert.equal(js.status,200);assert.match(js.headers.get('content-type'),/javascript/);assert.equal(js.headers.get('access-control-allow-origin'),'*');
 const external='http://localhost:8081';
 const forwarded=await new Promise((resolve,reject)=>{
  http.get(base+'/app.mjs',{headers:{Host:'localhost:8081',Origin:external}},res=>{
   res.resume();res.on('end',()=>resolve({status:res.statusCode,origin:res.headers['access-control-allow-origin']}));
  }).on('error',reject);
 });
 assert.equal(forwarded.status,200);assert.equal(forwarded.origin,'*');
 assert.equal((await fetch(base+'/health',{headers:{Origin:base}})).status,200);
 for(const path of ['/','/app.mjs','/core.mjs','/matching.mjs','/cadastre-import.mjs','/registry.mjs','/geometry-edit.mjs','/vendor/polygon-clipping-0.15.7.mjs','/vendor/polygon-clipping-LICENSE.txt','/config.mjs','/style.css','/favicon.svg','/vendor/osmtogeojson-3.0.0-beta.5.js','/vendor/osmtogeojson-LICENSE.txt']){
  const asset=await fetch(base+path,{headers:{Origin:'http://localhost:9999'}});
  assert.equal(asset.status,200,path);assert.equal(asset.headers.get('access-control-allow-origin'),'*',path);
 }
 const config=await (await fetch(base+'/config.mjs')).text();assert.match(config,/SAME_ORIGIN_GATEWAY = true/);
 assert.match(html,/id="garAvailability"/);assert.match(html,/id="housingAvailability"/);
 const source=await (await fetch(base+'/app.mjs')).text();assert.doesNotMatch(source,/Подключите шлюз с индексом ЖКХ|Для поиска ГАР подключите шлюз с региональным индексом/);
 assert.equal((await fetch(base+'/favicon.ico')).status,204);
 assert.equal((await fetch(base+'/health',{headers:{Origin:'https://example.invalid'}})).status,403);
 assert.equal((await fetch(base+'/health').then(r=>r.json())).ok,true);
 assert.equal((await fetch(base+'/.env')).status,404);
 assert.equal((await fetch(base+'/api/geoportal/v1/intersects',{method:'POST',headers:{Origin:'https://example.invalid','Content-Type':'application/json'},body:'{}'})).status,403);
});
