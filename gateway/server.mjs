import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

const assets=new Map([
 ['/',['index.html','text/html']],['/index.html',['index.html','text/html']],
 ['/style.css',['style.css','text/css']],['/app.mjs',['app.mjs','text/javascript']],
 ['/core.mjs',['core.mjs','text/javascript']],['/config.mjs',['config.mjs','text/javascript']],
 ['/favicon.svg',['favicon.svg','image/svg+xml']]
]);
const host='https://nspd.gov.ru';
const origins=new Set((process.env.ALLOWED_ORIGINS||'https://localzet.github.io').split(',').map(s=>s.trim()).filter(Boolean));
for(const port of [process.env.PORT||'8080',process.env.CADASTRE_PORT||'']){
 if(/^\d{1,5}$/.test(port)&&Number(port)>0&&Number(port)<=65535)for(const name of ['localhost','127.0.0.1','[::1]'])origins.add('http://'+name+':'+port);
}
const userAgent=process.env.NSPD_USER_AGENT||'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const referer=process.env.NSPD_REFERER||'https://nspd.gov.ru/map?thematic=Default&active_layers={layer}';
const lang=process.env.NSPD_ACCEPT_LANGUAGE||'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7';
const allowedIds=new Set([36048,36049,36328,36329,36327,36326,36279,37316,36315,36317,36314,36469].map(String));
const MAX_BYTES=20*1024*1024,MAX_BODY=64*1024;

function envInt(name,fallback,min,max){
 const n=Number(process.env[name]);
 return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;
}
export function parseRetryAfter(value,now=Date.now()){
 if(value==null||value==='')return null;
 const seconds=Number(value);
 if(Number.isFinite(seconds))return Math.min(86400000,Math.max(0,seconds*1000));
 const date=Date.parse(value);
 return Number.isFinite(date)?Math.min(86400000,Math.max(0,date-now)):null;
}
function abortError(){const e=new Error('Upstream request aborted');e.name='AbortError';return e}

/** A bounded, abort-aware queue shared by every request to the upstream provider. */
export function createUpstreamScheduler({minIntervalMs=500,maxConcurrent=2,maxQueue=200}={}){
 const queue=[];let active=0,lastStartedAt=0,blockedUntil=0,timer=null;
 function pump(){
  if(timer)return;
  while(active<maxConcurrent&&queue.length){
   const item=queue[0];
   if(item.signal?.aborted){queue.shift();item.cleanup?.();item.reject(abortError());continue}
   const now=Date.now(),readyAt=Math.max(lastStartedAt+minIntervalMs,blockedUntil);
   if(readyAt>now){
    timer=setTimeout(()=>{timer=null;pump()},readyAt-now);
    timer.unref?.();
    return;
   }
   queue.shift();item.cleanup?.();lastStartedAt=Date.now();active++;
   Promise.resolve().then(item.task).then(item.resolve,item.reject).finally(()=>{active--;pump()});
  }
 }
 function schedule(task,signal){
  if(signal?.aborted)return Promise.reject(abortError());
  if(queue.length>=maxQueue){const e=new Error('Upstream request queue is full');e.code='QUEUE_FULL';return Promise.reject(e)}
  return new Promise((resolve,reject)=>{
   const item={task,signal,resolve,reject,cleanup:null};
   if(signal){
    const onAbort=()=>{const i=queue.indexOf(item);if(i!==-1){queue.splice(i,1);item.cleanup?.();reject(abortError());pump()}};
    signal.addEventListener('abort',onAbort,{once:true});
    item.cleanup=()=>signal.removeEventListener('abort',onAbort);
   }
   queue.push(item);pump();
  });
 }
 function block(ms){
  if(!Number.isFinite(ms)||ms<=0)return;
  blockedUntil=Math.max(blockedUntil,Date.now()+ms);
  if(timer){clearTimeout(timer);timer=null}
  pump();
 }
 return {schedule,block,stats:()=>({active,queued:queue.length,blockedUntil})};
}

export function route(url,method){
 const layer=url.pathname.match(/^\/api\/aeggis\/v3\/(\d+)\/wms$/);
 if(layer&&allowedIds.has(layer[1])&&method==='GET'){
  const p=new Map([...url.searchParams].map(([k,v])=>[k.toUpperCase(),v]));
  const operation=(p.get('REQUEST')||'').toUpperCase();
  if(!['GETMAP','GETFEATUREINFO'].includes(operation))return null;
  if(p.get('LAYERS')!==layer[1]||operation==='GETFEATUREINFO'&&p.get('QUERY_LAYERS')!==layer[1])return null;
  const keys=new Set(['SERVICE','VERSION','REQUEST','LAYERS','QUERY_LAYERS','STYLES','FORMAT','TRANSPARENT','CRS','SRS','BBOX','WIDTH','HEIGHT','I','J','X','Y','INFO_FORMAT','FEATURE_COUNT','EXCEPTIONS']);
  if([...p.keys()].some(k=>!keys.has(k)))return null;
  const width=Number(p.get('WIDTH')),height=Number(p.get('HEIGHT'));
  const box=(p.get('BBOX')||'').split(',').map(Number);
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>2048||height>2048||box.length!==4||!box.every(Number.isFinite))return null;
  if(Number(p.get('FEATURE_COUNT')||1)>100)return null;
  return {layer:layer[1],path:url.pathname,query:url.search,operation,cacheable:operation==='GETMAP'};
 }
 if(url.pathname==='/api/geoportal/v2/search/geoportal'&&method==='GET'&&[...url.searchParams.keys()].every(k=>['thematicSearchId','query'].includes(k))&&(url.searchParams.get('query')||'').length<=256)return {path:url.pathname,query:url.search,operation:'SEARCH',cacheable:false};
 if(url.pathname==='/api/geoportal/v1/intersects'&&method==='POST'&&!url.search)return {path:url.pathname,query:'',operation:'INTERSECTS',cacheable:false};
 return null;
}
function send(res,code,message,headers={}){
 if(res.headersSent){res.destroy();return}
 res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});
 res.end(JSON.stringify({ok:code>=200&&code<300,message}));
}
function cors(req,res){
 const origin=req.headers.origin;
 let localSameOrigin=false;
 if(origin&&req.headers.host){
  try{const u=new URL(origin);localSameOrigin=u.origin===origin&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&u.host.toLowerCase()===req.headers.host.toLowerCase()}catch{}
 }
 res.setHeader('Vary','Origin');
 if(origin&&!origins.has(origin)&&!localSameOrigin)return false;
 if(origin)res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
 res.setHeader('Access-Control-Allow-Headers','Content-Type, Accept');
 res.setHeader('Access-Control-Max-Age','600');
 return true;
}
async function body(req){
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw Error('Request body too large');chunks.push(chunk)}
 const raw=Buffer.concat(chunks);JSON.parse(raw.toString('utf8'));return raw;
}
async function waitFor(ms,signal){
 if(ms<=0)return;
 if(signal.aborted)throw abortError();
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(done,ms);
  function cleanup(){signal.removeEventListener('abort',cancel)}
  function done(){cleanup();resolve()}
  function cancel(){clearTimeout(timer);cleanup();reject(abortError())}
  signal.addEventListener('abort',cancel,{once:true});
 });
}
async function discard(response){try{await response.body?.cancel()}catch{}}
async function readBounded(response,maxBytes){
 if(!response.body)return Buffer.alloc(0);
 const chunks=[];let size=0;
 for await(const chunk of response.body){
  const part=Buffer.from(chunk);size+=part.length;
  if(size>maxBytes)throw Error('Upstream response too large');
  chunks.push(part);
 }
 return Buffer.concat(chunks,size);
}
export function upstreamHeaders(layer,method){
 const h={'Accept':'*/*','Accept-Language':lang,'User-Agent':userAgent};
 if(referer)h.Referer=referer.replaceAll('{layer}',layer||'36048');
 if(method==='POST')h['Content-Type']='application/json';
 return h;
}
function canonicalCacheKey(target,base){
 const u=new URL(target.path+target.query,base);u.searchParams.sort();
 return u.pathname+'?'+u.searchParams.toString();
}
export function createGatewayServer({
 upstreamBase=host,fetchImpl=globalThis.fetch,
 minIntervalMs=envInt('NSPD_MIN_INTERVAL_MS',500,0,60000),
 maxConcurrent=envInt('NSPD_MAX_CONCURRENT',2,1,8),
 maxQueue=envInt('NSPD_MAX_QUEUE',200,1,2000),
 cacheTtlMs=envInt('NSPD_WMS_CACHE_TTL_MS',300000,0,86400000),
 cacheMaxBytes=envInt('NSPD_WMS_CACHE_MAX_BYTES',64*1024*1024,0,512*1024*1024),
 retryAfterDefaultMs=envInt('NSPD_RETRY_AFTER_DEFAULT_MS',5000,1000,600000)
}={}){
 const base=upstreamBase.replace(/\/$/,'');
 const scheduler=createUpstreamScheduler({minIntervalMs,maxConcurrent,maxQueue});
 const cache=new Map();let cacheBytes=0;
 function getCached(key){
  const item=cache.get(key);if(!item)return null;
  if(item.expiresAt<=Date.now()){cache.delete(key);cacheBytes-=item.body.length;return null}
  cache.delete(key);cache.set(key,item);return item;
 }
 function putCached(key,item){
  if(!cacheTtlMs||item.body.length>cacheMaxBytes||!cacheMaxBytes)return;
  const old=cache.get(key);if(old){cacheBytes-=old.body.length;cache.delete(key)}
  cache.set(key,{...item,expiresAt:Date.now()+cacheTtlMs});cacheBytes+=item.body.length;
  while(cacheBytes>cacheMaxBytes&&cache.size){
   const first=cache.keys().next().value,removed=cache.get(first);cache.delete(first);cacheBytes-=removed.body.length;
  }
 }
 const server=http.createServer(async(req,res)=>{
  let url;try{url=new URL(req.url,'http://localhost')}catch{return send(res,400,'Invalid URL')}
  const asset=assets.get(url.pathname);
  if(asset&&['GET','HEAD'].includes(req.method)){
   try{const data=await readFile(new URL('../site/'+asset[0],import.meta.url));res.writeHead(200,{'Content-Type':asset[1]+'; charset=utf-8','Content-Length':data.length,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*'});return res.end(req.method==='HEAD'?undefined:data)}catch{return send(res,500,'Frontend asset unavailable')}
  }
  if(url.pathname==='/favicon.ico'&&['GET','HEAD'].includes(req.method)){res.writeHead(204);return res.end()}
  if(!cors(req,res))return send(res,403,'Origin not allowed');
  if(url.pathname==='/health'&&req.method==='GET'){
   const stats=scheduler.stats();
   return send(res,200,'Gateway ready; upstream not tested',{'X-Upstream-Queue':String(stats.queued),'X-Upstream-Active':String(stats.active)});
  }
  if(req.method==='OPTIONS'){res.writeHead(204);return res.end()}
  const target=route(url,req.method);
  if(!target)return send(res,404,'Route not allowed');
  let payload;
  if(req.method==='POST'){
   if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,'JSON expected');
   try{payload=await body(req)}catch{return send(res,400,'Invalid or oversized JSON body')}
  }
  const key=target.cacheable?canonicalCacheKey(target,base):null;
  if(key){
   const cached=getCached(key);
   if(cached){
    const remaining=Math.max(0,Math.floor((cached.expiresAt-Date.now())/1000));
    res.writeHead(200,{'Content-Type':cached.type,'Content-Length':cached.body.length,'Cache-Control':'public, max-age='+remaining,'X-Cadastre-Cache':'HIT','X-Content-Type-Options':'nosniff'});
    return res.end(cached.body);
   }
  }
  const disconnected=new AbortController();
  res.on('close',()=>{if(!res.writableFinished)disconnected.abort()});
  const requestSignal=AbortSignal.any([disconnected.signal,AbortSignal.timeout(120000)]);
  let result;
  try{
   result=await scheduler.schedule(async()=>{
    const fetchOnce=()=>fetchImpl(base+target.path+target.query,{
     method:req.method,headers:upstreamHeaders(target.layer,req.method),body:payload,
     redirect:'manual',signal:requestSignal
    });
    let upstream=await fetchOnce();
    if(upstream.status===429||upstream.status===503){
     const retryMs=parseRetryAfter(upstream.headers.get('retry-after'))??retryAfterDefaultMs;
     scheduler.block(retryMs);
     // A failed WMS image tile is not retried by Leaflet. Respect short provider
     // cooldowns and retry that idempotent GET once; never retry POST/search calls.
     if(target.cacheable&&retryMs<=10000){
      await discard(upstream);
      await waitFor(retryMs,requestSignal);
      upstream=await fetchOnce();
      if(upstream.status===429||upstream.status===503){
       const nextRetry=parseRetryAfter(upstream.headers.get('retry-after'))??retryAfterDefaultMs;
       scheduler.block(nextRetry);
      }
     }else{
      await discard(upstream);return {upstream,kind:'retry'};
     }
    }
    if(upstream.status===429||upstream.status===503){await discard(upstream);return {upstream,kind:'retry'}}
    if(upstream.status>=300&&upstream.status<400){await discard(upstream);return {upstream,kind:'redirect'}}
    if(upstream.status===401||upstream.status===403){await discard(upstream);return {upstream,kind:'denied'}}
    if(!upstream.ok){await discard(upstream);return {upstream,kind:'status'}}
    const type=upstream.headers.get('content-type')||'application/octet-stream';
    if(!/^(image\/(png|jpeg|webp)|application\/(json|geo\+json|xml|vnd\.ogc\.[\w.+-]+)|text\/(xml|plain))(?:;|$)/i.test(type)){
     await discard(upstream);return {upstream,kind:'content'};
    }
    const length=Number(upstream.headers.get('content-length'));
    if(Number.isFinite(length)&&length>MAX_BYTES){await discard(upstream);return {upstream,kind:'size'}}
    const bytes=await readBounded(upstream,MAX_BYTES);
    if(key&&upstream.status===200&&/^image\/(png|jpeg|webp)(?:;|$)/i.test(type))putCached(key,{type,body:bytes});
    return {upstream,type,bytes,kind:'ok'};
   },requestSignal);
  }catch(e){
   if(disconnected.signal.aborted||res.destroyed)return;
   if(requestSignal.aborted)return send(res,504,'Upstream request timed out');
   if(e.code==='QUEUE_FULL')return send(res,503,'Upstream queue is full; retry later',{'Retry-After':'5'});
   return send(res,502,e.message==='Upstream response too large'?'Upstream response too large':'Upstream unavailable: '+(e.cause?.code||e.name||'network error'));
  }
  const {upstream,type,bytes,kind}=result;
  if(kind==='redirect')return send(res,502,'Unexpected upstream redirect');
  if(kind==='denied')return send(res,upstream.status,'Upstream denied access; verify provider permissions',{'X-Upstream-Status':String(upstream.status)});
  if(kind==='retry'){
   const retry=upstream.headers.get('retry-after')||String(Math.ceil(retryAfterDefaultMs/1000));
   return send(res,upstream.status,upstream.status===429?'Provider rate limit reached; gateway paused queued requests':'Provider temporarily unavailable; gateway paused queued requests',{'Retry-After':retry,'X-Upstream-Status':String(upstream.status)});
  }
  if(kind==='status')return send(res,upstream.status,'Upstream HTTP '+upstream.status,{'X-Upstream-Status':String(upstream.status)});
  if(kind==='content')return send(res,502,'Unexpected upstream content type');
  if(kind==='size')return send(res,502,'Upstream response too large');
  const headers={'Content-Type':type,'Content-Length':bytes.length,'X-Content-Type-Options':'nosniff'};
  if(key&&upstream.status===200&&/^image\/(png|jpeg|webp)(?:;|$)/i.test(type)){
   if(cacheTtlMs&&cacheMaxBytes){headers['Cache-Control']='public, max-age='+Math.floor(cacheTtlMs/1000);headers['X-Cadastre-Cache']='MISS'}
   else headers['Cache-Control']='no-store';
  }else headers['Cache-Control']='no-store';
  res.writeHead(upstream.status,headers);return res.end(bytes);
 });
 return {server,scheduler,cacheStats:()=>({entries:cache.size,bytes:cacheBytes})};
}
const gateway=createGatewayServer();
export const server=gateway.server;
export const scheduler=gateway.scheduler;
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const port=Number(process.env.PORT||8080);
 server.listen(port,process.env.HOST||'127.0.0.1',()=>console.log('Cadastre Map: http://localhost:'+port));
}
