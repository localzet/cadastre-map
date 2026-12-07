import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {route,upstreamHeaders,createGatewayServer,parseRetryAfter} from '../gateway/server.mjs';

const u=p=>new URL(p,'http://localhost');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNwAAAABJRU5ErkJggg==','base64');
const wms=(bbox='1,2,3,4')=>{
 const q=new URLSearchParams({service:'WMS',request:'GetMap',layers:'36048',styles:'',format:'image/png',transparent:'true',version:'1.3.0',width:'256',height:'256',crs:'EPSG:3857',bbox});
 return '/api/aeggis/v3/36048/wms?'+q;
};
const featureInfo=(layer='36048')=>{
 const q=new URLSearchParams({service:'WMS',request:'GetFeatureInfo',layers:layer,query_layers:layer,styles:'',format:'image/png',info_format:'application/json',version:'1.3.0',width:'256',height:'256',crs:'EPSG:3857',bbox:'1,2,3,4',i:'10',j:'20'});
 return '/api/aeggis/v3/'+layer+'/wms?'+q;
};
async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port}
async function close(server){if(server.listening){const closed=new Promise(resolve=>server.close(resolve));server.closeAllConnections?.();await closed}}
function upstreamResponse(status,type,body,headers={}){
 return new Response(body,{status,headers:{'Content-Type':type,...headers}});
}
function assertDiagnostics(response,data,operation){
 assert.ok(data.requestId);assert.equal(data.operation,operation);
 assert.equal(response.headers.get('x-request-id'),data.requestId);
}
function assertDiagnosticHeaders(response,operation){
 assert.ok(response.headers.get('x-request-id'));
 assert.equal(response.headers.get('x-gateway-operation'),operation);
}
async function gatewayWith(fetchImpl,options={}){
 const app=createGatewayServer({upstreamBase:'https://upstream.invalid',fetchImpl,minIntervalMs:0,cacheTtlMs:0,...options});
 const base=await listen(app.server);
 return {app,base,close:()=>close(app.server)};
}

test('allow only intended upstream API routes',()=>{
 assert.ok(route(u('/api/geoportal/v1/intersects?typeIntersect=fullObject'),'POST'));
 assert.ok(route(u('/api/geoportal/v2/search/geoportal?query=123&thematicSearchId=1'),'GET'));
 assert.equal(route(u('/api/geoportal/v1/intersects?typeIntersect=fullObject'),'GET'),null);
 assert.equal(route(u('/api/geoportal/v1/intersects'),'POST'),null);
 assert.equal(route(u('/api/geoportal/v1/intersects?typeIntersect=unknown'),'POST'),null);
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
 const upstream=http.createServer((req,res)=>{hits++;res.writeHead(200,{'Content-Type':'image/png'});res.end(png)});
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:0,maxConcurrent:1,cacheTtlMs:60000,cacheMaxBytes:1024});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const first=await fetch(base+wms());assert.equal(first.status,200);assert.equal(first.headers.get('x-cadastre-cache'),'MISS');assertDiagnosticHeaders(first,'WMS');assert.deepEqual(Buffer.from(await first.arrayBuffer()),png);
 const second=await fetch(base+wms());assert.equal(second.status,200);assert.equal(second.headers.get('x-cadastre-cache'),'HIT');assertDiagnosticHeaders(second,'WMS');assert.deepEqual(Buffer.from(await second.arrayBuffer()),png);
 assert.equal(hits,1);assert.equal(app.cacheStats().entries,1);
});
test('429 is preserved and Retry-After pauses the shared upstream queue',async t=>{
 let hits=0,secondStarted=0;
 const upstream=http.createServer((req,res)=>{
  hits++;
  if(hits===1){res.writeHead(429,{'Retry-After':'1','Content-Type':'application/json'});res.end('slow down');return}
  secondStarted=Date.now();res.writeHead(200,{'Content-Type':'application/json'});res.end('{"results":[]}');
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
  res.writeHead(200,{'Content-Type':'image/png'});res.end(png);
 });
 const upstreamBase=await listen(upstream);
 const app=createGatewayServer({upstreamBase,minIntervalMs:0,maxConcurrent:1,cacheTtlMs:60000,retryAfterDefaultMs:1000});
 const base=await listen(app.server);
 t.after(async()=>{await close(app.server);await close(upstream)});
 const started=Date.now(),response=await fetch(base+wms());
 assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
 assert.equal(response.headers.get('x-cadastre-cache'),'MISS');assert.equal(response.headers.get('x-upstream-retry-after'),'1');assert.equal(response.headers.get('x-upstream-attempt-count'),'2');assert.equal(hits,2);assert.ok(Date.now()-started>=850);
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
 const upstream=http.createServer((req,res)=>{hits++;setTimeout(()=>{if(!res.destroyed){res.writeHead(200,{'Content-Type':'image/png'});res.end(png)}},80)});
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

test('GetFeatureInfo forwards the layer and returns the upstream JSON',async t=>{
 let seen;
 const g=await gatewayWith(async(url,init)=>{
  seen={url,init};return upstreamResponse(200,'application/json','{"features":[]}');
 });
 t.after(g.close);
 const response=await fetch(g.base+featureInfo());
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{features:[]});
 assertDiagnosticHeaders(response,'WMS');
 assert.match(seen.url,/36048\/wms\?/);assert.equal(seen.init.method,'GET');
 assert.equal(new URL(seen.url).searchParams.get('request'),'GetFeatureInfo');
});

test('intersects and search preserve upstream payloads and request method',async t=>{
 const seen=[];
 const g=await gatewayWith(async(url,init)=>{
  seen.push({url,init});
  return upstreamResponse(200,'application/json',init.method==='POST'?'{"features":[]}':'{"results":[]}');
 });
 t.after(g.close);
 const body={geometry:{type:'Polygon',coordinates:[]},categories:['build_record']};
 const intersects=await fetch(g.base+'/api/geoportal/v1/intersects?typeIntersect=fullObject',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(intersects.status,200);assert.deepEqual(await intersects.json(),{features:[]});
 const search=await fetch(g.base+'/api/geoportal/v2/search/geoportal?query=кадастр&thematicSearchId=1');
 assert.equal(search.status,200);assert.deepEqual(await search.json(),{results:[]});
 assertDiagnosticHeaders(intersects,'INTERSECTS');assertDiagnosticHeaders(search,'SEARCH');
 assert.equal(seen[0].init.method,'POST');assert.equal(seen[0].init.headers['Content-Type'],'application/json');
 assert.deepEqual(JSON.parse(seen[0].init.body),body);assert.equal(new URL(seen[0].url).searchParams.get('typeIntersect'),'fullObject');assert.equal(new URL(seen[1].url).searchParams.get('query'),'кадастр');
});

test('upstream authorization and availability statuses remain distinguishable',async t=>{
 for(const status of [401,403,503]){
  const g=await gatewayWith(async()=>upstreamResponse(status,'application/json','{}',status===503?{'Retry-After':'2'}:{}));
  t.after(g.close);
  const response=await fetch(g.base+'/api/geoportal/v2/search/geoportal?query=x&thematicSearchId=1');
  assert.equal(response.status,status);
  assert.equal(response.headers.get('x-upstream-status'),String(status));
  const body=await response.json();assert.ok(body.message);assert.equal(body.errorCode,status===503?'UPSTREAM_UNAVAILABLE':'UPSTREAM_ACCESS_DENIED');
  assertDiagnostics(response,body,status===503?'SEARCH':'SEARCH');assert.equal(body.upstreamStatus,status);
  if(status===503)assert.ok(response.headers.get('retry-after'));
 }
});

test('upstream JSON messages are preserved for HTTP error responses',async t=>{
 const g=await gatewayWith(async()=>upstreamResponse(400,'application/json','{"message":"Invalid geometry"}'));t.after(g.close);
 const response=await fetch(g.base+'/api/geoportal/v2/search/geoportal?query=x&thematicSearchId=1');
 const data=await response.json();assert.equal(response.status,400);assert.equal(data.message,'Invalid geometry');
 assert.equal(data.errorCode,'UPSTREAM_HTTP_ERROR');assert.equal(data.upstreamStatus,400);assertDiagnostics(response,data,'SEARCH');
});

test('network failures expose stable diagnostics instead of an opaque 502',async t=>{
 for(const [code,status] of [['ENOTFOUND',502],['ECONNRESET',502],['CERT_HAS_EXPIRED',502],['ETIMEDOUT',504]]){
  const failure=new Error('upstream request failed');failure.cause={code};
  const g=await gatewayWith(async()=>{throw failure});t.after(g.close);
  const response=await fetch(g.base+'/api/geoportal/v2/search/geoportal?query=x&thematicSearchId=1');
  const data=await response.json();
  assert.equal(response.status,status,code);
  assertDiagnostics(response,data,'SEARCH');assert.equal(data.errorCode,code);assert.equal(data.upstreamStatus,null);
 }
});

test('OGC service exceptions are returned as readable errors, not successful image tiles',async t=>{
 const xml='<ServiceExceptionReport><ServiceException code="LayerNotDefined">Layer is unavailable</ServiceException></ServiceExceptionReport>';
 const g=await gatewayWith(async()=>upstreamResponse(200,'application/vnd.ogc.se_xml',xml));t.after(g.close);
 const response=await fetch(g.base+wms());const data=await response.json();
 assert.equal(response.status,502);assert.match(data.message,/Layer is unavailable/);
 assertDiagnostics(response,data,'WMS');assert.equal(data.errorCode,'OGC_SERVICE_EXCEPTION');
});

test('malformed upstream JSON and unexpected content types are rejected',async t=>{
 const cases=[
  [()=>upstreamResponse(200,'application/json','{broken'),/JSON/i],
  [()=>upstreamResponse(200,'text/html','<html>login</html>'),/Content-Type/i]
 ];
 for(const [reply,message] of cases){
  const g=await gatewayWith(async()=>reply());t.after(g.close);
  const response=await fetch(g.base+'/api/geoportal/v2/search/geoportal?query=x&thematicSearchId=1');
  assert.equal(response.status,502);assert.match((await response.json()).message,message);
 }
});

test('oversized upstream responses are rejected before reaching the client',async t=>{
 const g=await gatewayWith(async()=>new Response(null,{status:200,headers:{'Content-Type':'image/png','Content-Length':String(20*1024*1024+1)}}));
 t.after(g.close);
 const response=await fetch(g.base+wms());assert.equal(response.status,502);
 assert.match((await response.json()).message,/размер/i);
});

test('one shared scheduler serializes requests across WMS layers',async t=>{
 let active=0,maxActive=0;const layers=[];
 const g=await gatewayWith(async url=>{
  active++;maxActive=Math.max(maxActive,active);layers.push(new URL(url).pathname);
  await new Promise(resolve=>setTimeout(resolve,35));active--;
  return upstreamResponse(200,'image/png',png);
 },{maxConcurrent:1});
 t.after(g.close);
 const second=wms().replaceAll('36048','36049');
 const [a,b]=await Promise.all([fetch(g.base+wms()),fetch(g.base+second)]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(maxActive,1);
 assert.deepEqual(new Set(layers),new Set(['/api/aeggis/v3/36048/wms','/api/aeggis/v3/36049/wms']));
});

test('disconnecting the client aborts an active upstream request',async t=>{
 let startedResolve,abortedResolve;
 const started=new Promise(resolve=>{startedResolve=resolve});
 const aborted=new Promise(resolve=>{abortedResolve=resolve});
 const g=await gatewayWith(async(_url,{signal})=>{
  startedResolve();
  return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{abortedResolve();reject(Object.assign(new Error('aborted'),{name:'AbortError'}))},{once:true}));
 });
 t.after(g.close);
 const controller=new AbortController();
 const request=fetch(g.base+wms('9,8,7,6'),{signal:controller.signal}).catch(()=>{});
 await started;controller.abort();await request;await aborted;
});
