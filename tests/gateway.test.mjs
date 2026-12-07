import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {route,upstreamHeaders,createGatewayServer,parseRetryAfter} from '../gateway/server.mjs';

const u=p=>new URL(p,'http://localhost');
const wms=(bbox='1,2,3,4')=>{
 const q=new URLSearchParams({service:'WMS',request:'GetMap',layers:'36048',styles:'',format:'image/png',transparent:'true',version:'1.3.0',width:'256',height:'256',crs:'EPSG:3857',bbox});
 return '/api/aeggis/v3/36048/wms?'+q;
};
async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port}
async function close(server){if(server.listening)await new Promise(resolve=>server.close(resolve))}

test('allow only intended upstream API routes',()=>{
 assert.ok(route(u('/api/geoportal/v1/intersects'),'POST'));
 assert.ok(route(u('/api/geoportal/v2/search/geoportal?query=123&thematicSearchId=1'),'GET'));
 assert.equal(route(u('/api/geoportal/v1/intersects'),'GET'),null);
 assert.equal(route(u('/anything'),'GET'),null);
 assert.equal(route(u('/api/geoportal/v2/search/geoportal?url=https://example.org'),'GET'),null);
});
test('WMS allowlist, operation and limits',()=>{
 const target=route(u(wms()),'GET');
 assert.ok(target);assert.equal(target.operation,'GETMAP');assert.equal(target.cacheable,true);
 assert.equal(route(u(wms().replace('width=256','width=3000')),'GET'),null);
 assert.equal(route(u(wms().replace('layers=36048','layers=1')),'GET'),null);
 assert.equal(route(u(wms().replace('request=GetMap','request=GetCapabilities')),'GET'),null);
});
test('server supplies configured user agent and language',()=>{
 const h=upstreamHeaders('36048','POST');
 assert.ok(h['User-Agent'].startsWith('Mozilla/5.0'));assert.match(h.Referer,/active_layers=36048/);assert.ok(h['Accept-Language']);assert.equal(h['Content-Type'],'application/json');
 assert.match(upstreamHeaders('36049','GET').Referer,/active_layers=36049/);
});
test('Retry-After accepts seconds and HTTP dates',()=>{
 assert.equal(parseRetryAfter('3',1000),3000);
 assert.equal(parseRetryAfter(new Date(5000).toUTCString(),1000),4000);
 assert.equal(parseRetryAfter('not-a-date',1000),null);
});
test('WMS GetMap responses are cached and cache hits avoid upstream requests',async t=>{
 let hits=0;
 const upstream=http.createServer((req,res)=>{hits++;res.writeHead(200,{'Content-Type':'image/png'});res.end(Buffer.from('tile-bytes'))});
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:0,maxConcurrent:1,cacheTtlMs:60000,cacheMaxBytes:1024});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const first=await fetch(base+wms());assert.equal(first.status,200);assert.equal(first.headers.get('x-cadastre-cache'),'MISS');assert.equal(await first.text(),'tile-bytes');
 const second=await fetch(base+wms());assert.equal(second.status,200);assert.equal(second.headers.get('x-cadastre-cache'),'HIT');assert.equal(await second.text(),'tile-bytes');
 assert.equal(hits,1);assert.equal(app.cacheStats().entries,1);
});
test('429 is preserved and Retry-After pauses the shared upstream queue',async t=>{
 let hits=0,secondStarted=0;
 const upstream=http.createServer((req,res)=>{
  hits++;
  if(hits===1){res.writeHead(429,{'Retry-After':'1','Content-Type':'application/json'});res.end('slow down');return}
  secondStarted=Date.now();res.writeHead(200,{'Content-Type':'image/png'});res.end('ok');
 });
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:0,maxConcurrent:1,cacheTtlMs:0,retryAfterDefaultMs:1000});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const started=Date.now();
 const firstPromise=fetch(base+'/api/geoportal/v2/search/geoportal?query=one&thematicSearchId=1');
 const secondPromise=fetch(base+'/api/geoportal/v2/search/geoportal?query=two&thematicSearchId=1');
 const responses=await Promise.all([firstPromise,secondPromise]);
 const limited=responses.find(r=>r.status===429),ok=responses.find(r=>r.status===200);
 assert.ok(limited);assert.equal(limited.headers.get('retry-after'),'1');assert.ok(ok);
 assert.ok(secondStarted-started>=850);assert.equal(hits,2);
});
test('WMS tile retries once after a short Retry-After',async t=>{
 let hits=0;
 const upstream=http.createServer((req,res)=>{
  hits++;
  if(hits===1){res.writeHead(429,{'Retry-After':'1','Content-Type':'application/json'});res.end('slow down');return}
  res.writeHead(200,{'Content-Type':'image/png'});res.end('tile');
 });
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:0,maxConcurrent:1,cacheTtlMs:60000,retryAfterDefaultMs:1000});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const started=Date.now(),response=await fetch(base+wms());
 assert.equal(response.status,200);assert.equal(await response.text(),'tile');
 assert.equal(response.headers.get('x-cadastre-cache'),'MISS');assert.equal(hits,2);assert.ok(Date.now()-started>=850);
});
test('scheduler holds its concurrency slot until the upstream body is fully read',async t=>{
 let active=0,maxActive=0;
 const upstream=http.createServer((req,res)=>{
  active++;maxActive=Math.max(maxActive,active);
  res.writeHead(200,{'Content-Type':'application/json'});
  res.write('{"ok":');
  setTimeout(()=>{res.end('true}');active--},100);
 });
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:0,maxConcurrent:1,cacheTtlMs:0});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const one=fetch(base+'/api/geoportal/v2/search/geoportal?query=one&thematicSearchId=1');
 const two=fetch(base+'/api/geoportal/v2/search/geoportal?query=two&thematicSearchId=1');
 const [r1,r2]=await Promise.all([one,two]);
 assert.equal(r1.status,200);assert.equal(r2.status,200);assert.equal(maxActive,1);
});
test('aborted queued requests are removed before reaching upstream',async t=>{
 let hits=0;
 const upstream=http.createServer((req,res)=>{hits++;setTimeout(()=>{if(!res.destroyed){res.writeHead(200,{'Content-Type':'image/png'});res.end('ok')}},80)});
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:200,maxConcurrent:1,cacheTtlMs:0});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const first=fetch(base+wms('1,2,3,4'));
 const controller=new AbortController();
 const second=fetch(base+wms('5,6,7,8'),{signal:controller.signal}).catch(()=>null);
 controller.abort();
 await first;await second;
 await new Promise(resolve=>setTimeout(resolve,250));
 assert.equal(hits,1);
});
