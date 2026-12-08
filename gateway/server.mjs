import http from 'node:http';
import {garLookup} from './gar.mjs';
import {dataStatus} from './data-status.mjs';
import {housingLookup} from './housing.mjs';
import {createRegistryService} from './registry.mjs';
import {overtureLookup} from './overture.mjs';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

const assets=new Map([
 ['/',['index.html','text/html']],['/index.html',['index.html','text/html']],
 ['/style.css',['style.css','text/css']],['/app.mjs',['app.mjs','text/javascript']],
 ['/matching.mjs',['matching.mjs','text/javascript']],
 ['/cadastre-import.mjs',['cadastre-import.mjs','text/javascript']],
 ['/registry.mjs',['registry.mjs','text/javascript']],
 ['/geometry-edit.mjs',['geometry-edit.mjs','text/javascript']],
 ['/vendor/polygon-clipping-0.15.7.mjs',['vendor/polygon-clipping-0.15.7.mjs','text/javascript']],
 ['/vendor/polygon-clipping-LICENSE.txt',['vendor/polygon-clipping-LICENSE.txt','text/plain']],
 ['/core.mjs',['core.mjs','text/javascript']],['/config.mjs',['config.mjs','text/javascript']],
 ['/favicon.svg',['favicon.svg','image/svg+xml']],
 ['/vendor/osmtogeojson-3.0.0-beta.5.js',['vendor/osmtogeojson-3.0.0-beta.5.js','text/javascript']],
 ['/vendor/osmtogeojson-LICENSE.txt',['vendor/osmtogeojson-LICENSE.txt','text/plain']]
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
  if(p.get('SERVICE')!=='WMS'||p.get('VERSION')!=='1.3.0'||p.get('CRS')!=='EPSG:3857'||p.get('FORMAT')!=='image/png')return null;
  if(operation==='GETFEATUREINFO'&&p.get('INFO_FORMAT')!=='application/json')return null;
  const keys=new Set(['SERVICE','VERSION','REQUEST','LAYERS','QUERY_LAYERS','STYLES','FORMAT','TRANSPARENT','CRS','SRS','BBOX','WIDTH','HEIGHT','I','J','X','Y','INFO_FORMAT','FEATURE_COUNT','EXCEPTIONS']);
  if([...p.keys()].some(k=>!keys.has(k)))return null;
  const width=Number(p.get('WIDTH')),height=Number(p.get('HEIGHT'));
  const box=(p.get('BBOX')||'').split(',').map(Number);
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>2048||height>2048||box.length!==4||!box.every(Number.isFinite))return null;
  if(Number(p.get('FEATURE_COUNT')||1)>100)return null;
  return {layer:layer[1],path:url.pathname,query:url.search,operation,cacheable:operation==='GETMAP'};
 }
 if(url.pathname==='/api/geoportal/v2/search/geoportal'&&method==='GET'&&[...url.searchParams.keys()].every(k=>['thematicSearchId','query'].includes(k))&&(url.searchParams.get('query')||'').length<=256)return {path:url.pathname,query:url.search,operation:'SEARCH',cacheable:false};
 if(url.pathname==='/api/geoportal/v1/intersects'&&method==='POST'&&url.searchParams.size===1&&url.searchParams.get('typeIntersect')==='fullObject')return {path:url.pathname,query:url.search,operation:'INTERSECTS',cacheable:false};
 return null;
}
function send(res,code,message,headers={},payload){
 if(res.headersSent){res.destroy();return}
 res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});
 res.end(JSON.stringify(payload??{ok:code>=200&&code<300,message}));
}
function diagnosticHeaders(context,extra={}){
 return {'X-Request-Id':context.requestId,'X-Gateway-Operation':context.operation,
  ...(extra.upstreamStatus!=null?{'X-Upstream-Status':String(extra.upstreamStatus)}:{}),
  ...(extra.upstreamContentType?{'X-Upstream-Content-Type':extra.upstreamContentType}:{}),
  ...(extra.retryAfter!=null?{'X-Upstream-Retry-After':String(extra.retryAfter)}:{}),
  ...(extra.attempts?.length?{'X-Upstream-Attempt-Count':String(extra.attempts.length)}:{})};
}
function logRequest(entry){console.info(JSON.stringify({event:'upstream_request',...entry}));}
function sendApi(res,code,message,context,extra={}){
 const payload={ok:false,message,requestId:context.requestId,operation:context.operation,errorCode:extra.errorCode||'UPSTREAM_ERROR',upstreamStatus:extra.upstreamStatus??null};
 if(extra.retryAfter!=null)payload.retryAfter=extra.retryAfter;
 const headers={...diagnosticHeaders(context,extra),...(extra.retryAfter!=null?{'Retry-After':String(extra.retryAfter)}:{}),...(extra.headers||{})};
 logRequest({...context,durationMs:Date.now()-context.startedAt,status:code,upstreamStatus:payload.upstreamStatus,contentType:'application/json',upstreamContentType:extra.upstreamContentType,responseBytes:extra.responseBytes,errorCode:payload.errorCode,retryAfter:extra.retryAfter,attempts:extra.attempts,cache:extra.cache||'BYPASS'});
 return send(res,code,payload.message,headers,payload);
}
function errorCode(error){
 let e=error;for(let i=0;e&&i<4;i++,e=e.cause){if(e.code)return String(e.code);}
 return error?.name==='AbortError'?'ABORTED':error?.name||'NETWORK_ERROR';
}
function decodeXmlText(value){
 return value.replace(/<[^>]*>/g,' ').replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi,entity=>{
  const named={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"};
  if(named[entity.toLowerCase()])return named[entity.toLowerCase()];
  const n=entity[2]?.toLowerCase()==='x'?parseInt(entity.slice(3,-1),16):parseInt(entity.slice(2,-1),10);
  return Number.isInteger(n)&&n>=0&&n<=0x10ffff?String.fromCodePoint(n):'';
 }).replace(/\s+/g,' ').trim().slice(0,500);
}
function ogcException(bytes){
 const xml=bytes.toString('utf8');
 if(!/<(?:\w+:)?(?:ServiceExceptionReport|ExceptionReport)\b/i.test(xml))return null;
 const match=xml.match(/<(?:\w+:)?(?:ServiceException|ExceptionText)\b[^>]*>([\s\S]*?)<\/(?:\w+:)?(?:ServiceException|ExceptionText)>/i);
 return decodeXmlText(match?.[1]||'НСПД вернул OGC ServiceException.');
}
function upstreamJsonError(bytes,includeMessage=false){
 try{const data=JSON.parse(bytes.toString('utf8'));const err=data?.error??data?.errors;
  if(!err&&!includeMessage)return null;
  if(!err&&includeMessage){const message=data?.message??data?.detail??data?.description??data?.errorMessage;if(typeof message==='string')return message.slice(0,500)}
  if(!err)return null;
  if(typeof err==='string')return err.slice(0,500);
  const message=err.message??err.description??err.detail??err.title;
  return typeof message==='string'?message.slice(0,500):'НСПД вернул ошибку JSON.';
 }catch{return null}
}
function validImage(bytes,type){
 if(/^image\/png(?:;|$)/i.test(type))return bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(/^image\/jpeg(?:;|$)/i.test(type))return bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 if(/^image\/webp(?:;|$)/i.test(type))return bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
 return false;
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
 res.setHeader('Access-Control-Allow-Headers','Content-Type, Accept, Authorization');
 res.setHeader('Access-Control-Expose-Headers','X-Request-Id, X-Gateway-Operation, X-Upstream-Status, X-Upstream-Content-Type, X-Upstream-Retry-After, X-Upstream-Attempt-Count, X-Cadastre-Cache, Retry-After');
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
  if(size>maxBytes){const error=Error('Upstream response too large');error.code='UPSTREAM_RESPONSE_TOO_LARGE';throw error}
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
 upstreamBase=host,fetchImpl=globalThis.fetch,garPath=process.env.GAR_DB_PATH||resolve('data/gar61.sqlite'),overturePath=process.env.OVERTURE_DB_PATH||resolve('data/overture61.sqlite'),
 housingPath=process.env.HOUSING_DB_PATH||resolve('data/housing61.sqlite'),
 registryPath=process.env.REGISTRY_DB_PATH||resolve('registry/reviews.sqlite'),registryOperators=JSON.parse(process.env.REGISTRY_OPERATORS||'{}'),
 minIntervalMs=envInt('NSPD_MIN_INTERVAL_MS',500,0,60000),
 maxConcurrent=envInt('NSPD_MAX_CONCURRENT',2,1,8),
 maxQueue=envInt('NSPD_MAX_QUEUE',200,1,2000),
 cacheTtlMs=envInt('NSPD_WMS_CACHE_TTL_MS',300000,0,86400000),
 cacheMaxBytes=envInt('NSPD_WMS_CACHE_MAX_BYTES',64*1024*1024,0,512*1024*1024),
 retryAfterDefaultMs=envInt('NSPD_RETRY_AFTER_DEFAULT_MS',5000,1000,600000)
}={}){
 const registry=createRegistryService({path:registryPath,operators:registryOperators});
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
   try{const data=asset[0]==='config.mjs'?Buffer.from("export const DEFAULT_GATEWAY = '';\nexport const SAME_ORIGIN_GATEWAY = true;\n"):await readFile(new URL('../site/'+asset[0],import.meta.url));res.writeHead(200,{'Content-Type':asset[1]+'; charset=utf-8','Content-Length':data.length,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*'});return res.end(req.method==='HEAD'?undefined:data)}catch{return send(res,500,'Frontend asset unavailable')}
  }
  if(url.pathname==='/favicon.ico'&&['GET','HEAD'].includes(req.method)){res.writeHead(204);return res.end()}
  if(!cors(req,res))return send(res,403,'Origin not allowed');
  if(url.pathname==='/health'&&req.method==='GET'){
   const stats=scheduler.stats();
   return send(res,200,'Gateway ready; upstream not tested',{'X-Upstream-Queue':String(stats.queued),'X-Upstream-Active':String(stats.active)});
  }
  if(req.method==='OPTIONS'){res.writeHead(204);return res.end()}
  if(url.pathname==='/api/data-status'&&req.method==='GET'&&!url.search)return send(res,200,'',{},dataStatus({gar:garPath,overture:overturePath,housing:housingPath},registry.enabled));
  if(url.pathname==='/api/registry'){
   if(!registry.enabled)return send(res,503,'Серверный реестр не настроен.');
   const operator=registry.authenticate(req.headers.authorization);
   if(!operator)return send(res,401,'Требуется токен оператора.');
   if(url.search)return send(res,400,'Query parameters not supported');
   let payload;
   if(req.method==='POST'){
    if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,'JSON expected');
    try{payload=JSON.parse((await body(req)).toString('utf8'))}catch{return send(res,400,'Invalid or oversized JSON body')}
   }
   const result=registry.handle(req.method,operator,payload);
   return send(res,result.status,result.message,{},result.data);
  }
  if(url.pathname==='/api/overture/buildings'&&req.method==='GET'){
   const result=overtureLookup(overturePath,url.searchParams);
   return send(res,result.status,result.message,{},result.data);
  }
  if(url.pathname==='/api/housing/lookup'&&req.method==='GET'){
   const result=housingLookup(housingPath,url.searchParams);
   return send(res,result.status,result.message,{},result.data);
  }
  if(url.pathname==='/api/gar/lookup'&&req.method==='GET'){
   const result=garLookup(garPath,url.searchParams);
   return send(res,result.status,result.message,{},result.data);
  }
  const target=route(url,req.method);
  if(!target)return send(res,404,'Route not allowed');
  const context={requestId:randomUUID(),operation:target.operation==='GETMAP'||target.operation==='GETFEATUREINFO'?'WMS':target.operation,operationDetail:target.operation,startedAt:Date.now(),layer:target.layer};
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
    const headers={...diagnosticHeaders(context,{upstreamStatus:200,upstreamContentType:cached.type}), 'Content-Type':cached.type,'Content-Length':cached.body.length,'Cache-Control':'public, max-age='+remaining,'X-Cadastre-Cache':'HIT','X-Content-Type-Options':'nosniff'};
    logRequest({...context,durationMs:Date.now()-context.startedAt,status:200,upstreamStatus:200,contentType:cached.type,responseBytes:cached.body.length,cache:'HIT'});
    res.writeHead(200,headers);
    return res.end(cached.body);
   }
  }
  const disconnected=new AbortController();
  res.on('close',()=>{if(!res.writableFinished)disconnected.abort()});
  const requestSignal=AbortSignal.any([disconnected.signal,AbortSignal.timeout(120000)]);
  let result;const attempts=[],attemptInfo=new WeakMap();
  try{
   result=await scheduler.schedule(async()=>{
    const fetchOnce=async()=>{
     const startedAt=Date.now(),attempt=attempts.length+1;
     try{
      const upstream=await fetchImpl(base+target.path+target.query,{
       method:req.method,headers:upstreamHeaders(target.layer,req.method),body:payload,
       redirect:'manual',signal:requestSignal
      });
      const info={attempt,durationMs:Date.now()-startedAt,upstreamStatus:upstream.status,contentType:upstream.headers.get('content-type'),retryAfter:upstream.headers.get('retry-after')||undefined,responseBytes:Number(upstream.headers.get('content-length'))||null};
      attempts.push(info);attemptInfo.set(upstream,info);return upstream;
     }catch(error){attempts.push({attempt,durationMs:Date.now()-startedAt,errorCode:errorCode(error)});throw error}
    };
    const recordSize=(upstream,bytes)=>{const info=attemptInfo.get(upstream);if(info)info.responseBytes=bytes.length};
    let upstream=await fetchOnce();
    if(upstream.status===429||upstream.status===503){
     const retryMs=parseRetryAfter(upstream.headers.get('retry-after'))??retryAfterDefaultMs;
     scheduler.block(retryMs);
     // A failed WMS image tile is not retried by Leaflet. Respect short provider
     // cooldowns and retry that idempotent GET once; never retry POST/search calls.
     if(target.cacheable&&retryMs<=10000){
      const retryBytes=await readBounded(upstream,MAX_BYTES);recordSize(upstream,retryBytes);
      await waitFor(retryMs,requestSignal);
      upstream=await fetchOnce();
      if(upstream.status===429||upstream.status===503){
       const nextRetry=parseRetryAfter(upstream.headers.get('retry-after'))??retryAfterDefaultMs;
       scheduler.block(nextRetry);
      }
     }else{
      const type=upstream.headers.get('content-type')||'';
      const bytes=await readBounded(upstream,MAX_BYTES);recordSize(upstream,bytes);
      return {upstream,type,bytes,kind:'retry'};
     }
    }
    const type=upstream.headers.get('content-type')||'';
    const length=Number(upstream.headers.get('content-length'));
    if(Number.isFinite(length)&&length>MAX_BYTES){await discard(upstream);return {upstream,type,kind:'size'}}
    if(upstream.status>=300&&upstream.status<400){await discard(upstream);return {upstream,type,kind:'redirect'}}
    if(upstream.status===429||upstream.status===503||upstream.status===401||upstream.status===403||!upstream.ok){
     const bytes=await readBounded(upstream,MAX_BYTES);
     recordSize(upstream,bytes);
     const ogc=ogcException(bytes),jsonMessage=/json/i.test(type)?upstreamJsonError(bytes,true):null;
     return {upstream,type,bytes,responseBytes:bytes.length,kind:ogc?'ogc':upstream.status===429||upstream.status===503?'retry':upstream.status===401||upstream.status===403?'denied':'status',...(ogc?{message:ogc}:jsonMessage?{message:jsonMessage}:{})};
    }
    const responseType=type||'application/octet-stream';
    if(!/^(image\/(png|jpeg|webp)|application\/(json|geo\+json|xml|vnd\.ogc\.[\w.+-]+)|text\/(xml|plain))(?:;|$)/i.test(responseType)){
     await discard(upstream);return {upstream,type:responseType,kind:'content'};
    }
    const bytes=await readBounded(upstream,MAX_BYTES);
    recordSize(upstream,bytes);
    const ogc=ogcException(bytes);
    if(ogc)return {upstream,type:responseType,bytes,kind:'ogc',message:ogc};
    const jsonType=/^(application\/(json|geo\+json)|text\/plain)(?:;|$)/i.test(responseType);
    if(jsonType&&upstream.status===200){
     try{JSON.parse(bytes.toString('utf8'))}catch{return {upstream,type:responseType,bytes,kind:'json'}}
     const message=upstreamJsonError(bytes);if(message)return {upstream,type:responseType,bytes,kind:'upstreamJson',message};
    }
    if(target.operation==='GETMAP'&&!validImage(bytes,responseType))return {upstream,type:responseType,bytes,kind:'image'};
    if(target.operation!=='GETMAP'&&!jsonType)return {upstream,type:responseType,bytes,kind:'content'};
    if(key&&upstream.status===200&&/^image\/(png|jpeg|webp)(?:;|$)/i.test(responseType))putCached(key,{type:responseType,body:bytes});
    return {upstream,type:responseType,bytes,kind:'ok'};
   },requestSignal);
  }catch(e){
   if(disconnected.signal.aborted||res.destroyed)return;
   const code=e.code==='QUEUE_FULL'?'QUEUE_FULL':errorCode(e);
   if(code==='QUEUE_FULL')return sendApi(res,503,'Очередь запросов к НСПД заполнена. Повторите позже.',context,{errorCode:code,retryAfter:'5',attempts});
   if(code==='UPSTREAM_RESPONSE_TOO_LARGE')return sendApi(res,502,'Ответ НСПД превысил допустимый размер.',context,{errorCode:code,attempts});
   if(requestSignal.aborted||['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','ESOCKETTIMEDOUT'].includes(code))return sendApi(res,504,'Истекло время ожидания ответа НСПД.',context,{errorCode:requestSignal.aborted?'UPSTREAM_TIMEOUT':code,attempts});
   const status=502;
   const tlsError=/TLS|SSL|CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code);
   const message=tlsError?'Не удалось проверить TLS-сертификат НСПД ('+code+').':code==='ENOTFOUND'||code==='EAI_AGAIN'?'Не удалось разрешить DNS-имя НСПД.':code==='ECONNREFUSED'?'НСПД отклонил сетевое соединение.':code==='ETIMEDOUT'||code==='UND_ERR_CONNECT_TIMEOUT'?'Истекло время сетевого ожидания НСПД.':'Сетевое соединение с НСПД не установлено ('+code+').';
   return sendApi(res,status,message,context,{errorCode:code,attempts});
  }
  const {upstream,type,bytes,kind}=result;
  const upstreamStatus=upstream?.status, retryAfter=upstream?.headers.get('retry-after')||[...attempts].reverse().find(item=>item.retryAfter)?.retryAfter;
  const extra={upstreamStatus,upstreamContentType:type,retryAfter,responseBytes:result.responseBytes??bytes?.length,attempts,cache:key?'MISS':'BYPASS'};
  if(kind==='redirect')return sendApi(res,502,'НСПД вернул перенаправление вместо API-ответа.',context,{...extra,errorCode:'UPSTREAM_REDIRECT'});
  if(kind==='denied')return sendApi(res,upstream.status,result.message||'НСПД запретил доступ к запросу.',context,{...extra,errorCode:'UPSTREAM_ACCESS_DENIED'});
  if(kind==='retry'){
   const retry=retryAfter||String(Math.ceil(retryAfterDefaultMs/1000));
   return sendApi(res,upstream.status,result.message||(upstream.status===429?'НСПД ограничил частоту запросов.':'НСПД временно недоступен.'),context,{...extra,retryAfter:retry,errorCode:upstream.status===429?'UPSTREAM_RATE_LIMIT':'UPSTREAM_UNAVAILABLE'});
  }
  if(kind==='status')return sendApi(res,upstream.status||502,result.message||'Ошибка НСПД HTTP '+upstream.status+'.',context,{...extra,errorCode:'UPSTREAM_HTTP_ERROR'});
  if(kind==='ogc')return sendApi(res,502,'Ошибка WMS: '+result.message,context,{...extra,errorCode:'OGC_SERVICE_EXCEPTION'});
  if(kind==='upstreamJson')return sendApi(res,upstreamStatus||502,result.message,context,{...extra,errorCode:'UPSTREAM_JSON_ERROR'});
  if(kind==='json')return sendApi(res,502,'НСПД вернул некорректный JSON.',context,{...extra,errorCode:'INVALID_UPSTREAM_JSON'});
  if(kind==='image')return sendApi(res,502,'НСПД вернул некорректное изображение WMS.',context,{...extra,errorCode:'INVALID_WMS_IMAGE'});
  if(kind==='content')return sendApi(res,502,'НСПД вернул неподдерживаемый Content-Type.',context,{...extra,errorCode:'INVALID_UPSTREAM_CONTENT_TYPE'});
  if(kind==='size')return sendApi(res,502,'Ответ НСПД превысил допустимый размер.',context,{...extra,errorCode:'UPSTREAM_RESPONSE_TOO_LARGE'});
  const headers={...diagnosticHeaders(context,{...extra}), 'Content-Type':type,'Content-Length':bytes.length,'X-Content-Type-Options':'nosniff'};
  if(key&&upstream.status===200&&/^image\/(png|jpeg|webp)(?:;|$)/i.test(type)){
   if(cacheTtlMs&&cacheMaxBytes){headers['Cache-Control']='public, max-age='+Math.floor(cacheTtlMs/1000);headers['X-Cadastre-Cache']='MISS'}
   else headers['Cache-Control']='no-store';
  }else headers['Cache-Control']='no-store';
  logRequest({...context,durationMs:Date.now()-context.startedAt,status:upstream.status,upstreamStatus,contentType:type,responseBytes:bytes.length,retryAfter,attempts,cache:key&&upstream.status===200?'MISS':'BYPASS'});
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
