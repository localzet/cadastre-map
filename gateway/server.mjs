import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const assets=new Map([['/',['index.html','text/html']],['/index.html',['index.html','text/html']],['/style.css',['style.css','text/css']],['/app.mjs',['app.mjs','text/javascript']],['/core.mjs',['core.mjs','text/javascript']],['/config.mjs',['config.mjs','text/javascript']],['/favicon.svg',['favicon.svg','image/svg+xml']]]);

import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const host='https://nspd.gov.ru';
const origins=new Set((process.env.ALLOWED_ORIGINS||'https://localzet.github.io').split(',').map(s=>s.trim()).filter(Boolean));
for(const port of [process.env.PORT||'8080',process.env.CADASTRE_PORT||'']){
 if(/^\d{1,5}$/.test(port)&&Number(port)>0&&Number(port)<=65535)for(const name of ['localhost','127.0.0.1','[::1]'])origins.add('http://'+name+':'+port);
}
const userAgent=process.env.NSPD_USER_AGENT||'CadastreMap/1.0 (+https://github.com/localzet/cadastre-map)';
const referer=process.env.NSPD_REFERER||'';
const lang=process.env.NSPD_ACCEPT_LANGUAGE||'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7';
const allowedIds=new Set([36048,36049,36328,36329,36327,36326,36279,37316,36315,36317,36314,36469].map(String));
let active=0, tokens=60, last=Date.now();
const MAX_ACTIVE=8, MAX_BYTES=20*1024*1024, MAX_BODY=64*1024;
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
   return {layer:layer[1],path:url.pathname,query:url.search};
 }
 if(url.pathname==='/api/geoportal/v2/search/geoportal'&&method==='GET'&&[...url.searchParams.keys()].every(k=>['thematicSearchId','query'].includes(k))&&(url.searchParams.get('query')||'').length<=256)return {path:url.pathname,query:url.search};
 if(url.pathname==='/api/geoportal/v1/intersects'&&method==='POST'&&!url.search)return {path:url.pathname,query:''};
 return null;
}
function send(res,code,message){if(res.headersSent){res.destroy();return}res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify({ok:code===200,message}))}
function cors(req,res){
 const origin=req.headers.origin;
 // Match the browser's external Host, not the container's internal listening port.
 let localSameOrigin=false;
 if(origin&&req.headers.host){
  try{
   const u=new URL(origin);
   localSameOrigin=u.origin===origin&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&u.host.toLowerCase()===req.headers.host.toLowerCase();
  }catch{}
 }
 res.setHeader('Vary','Origin');
 if(origin&&!origins.has(origin)&&!localSameOrigin)return false;
 if(origin)res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
 res.setHeader('Access-Control-Allow-Headers','Content-Type, Accept');
 res.setHeader('Access-Control-Max-Age','600');
 return true;
}
function admit(){
 const now=Date.now();tokens=Math.min(60,tokens+(now-last)*.005);last=now;
 if(tokens<1||active>=MAX_ACTIVE)return false;tokens--;return true;
}
async function body(req){
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw Error('Request body too large');chunks.push(chunk)}
 const raw=Buffer.concat(chunks);JSON.parse(raw.toString('utf8'));return raw;
}
export function upstreamHeaders(layer,method){
 const h={'Accept':'*/*','Accept-Language':lang,'User-Agent':userAgent};
 if(referer)h.Referer=referer.replaceAll('{layer}',layer||'36048');
 if(method==='POST')h['Content-Type']='application/json';
 return h;
}
export const server=http.createServer(async(req,res)=>{
 let url;try{url=new URL(req.url,'http://localhost')}catch{return send(res,400,'Invalid URL')}
 const asset=assets.get(url.pathname);
 if(asset&&['GET','HEAD'].includes(req.method)){
  try{const data=await readFile(new URL('../site/'+asset[0],import.meta.url));res.writeHead(200,{'Content-Type':asset[1]+'; charset=utf-8','Content-Length':data.length,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*'});return res.end(req.method==='HEAD'?undefined:data)}catch{return send(res,500,'Frontend asset unavailable')}
 }
 if(url.pathname==='/favicon.ico'&&['GET','HEAD'].includes(req.method)){res.writeHead(204);return res.end()}
 // Public static assets contain no credentials; restrict only the API and health routes.
 if(!cors(req,res))return send(res,403,'Origin not allowed');
 if(url.pathname==='/health'&&req.method==='GET')return send(res,200,'Gateway ready; upstream not tested');
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end()}
 const target=route(url,req.method);
 if(!target)return send(res,404,'Route not allowed');
 if(!admit()){res.setHeader('Retry-After','3');return send(res,429,'Gateway rate limit')}
 active++;
 try{
   let payload;
   if(req.method==='POST'){
    if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,'JSON expected');
    try{payload=await body(req)}catch{return send(res,400,'Invalid or oversized JSON body')}
   }
   const abort=new AbortController();
   res.on('close',()=>{if(!res.writableFinished)abort.abort()});
   const upstream=await fetch(host+target.path+target.query,{method:req.method,headers:upstreamHeaders(target.layer,req.method),body:payload,redirect:'manual',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])});
   if(upstream.status>=300&&upstream.status<400){await upstream.body?.cancel();return send(res,502,'Unexpected upstream redirect')}
   if(upstream.status===401||upstream.status===403){await upstream.body?.cancel();return send(res,upstream.status,'Upstream denied access; verify permissions')}
   if(Number(upstream.headers.get('content-length'))>MAX_BYTES){await upstream.body?.cancel();return send(res,502,'Upstream response too large')}
   const type=upstream.headers.get('content-type')||'application/octet-stream';
   if(!/^(image\/(png|jpeg|webp)|application\/(json|geo\+json|xml|vnd\.ogc\.[\w.+-]+)|text\/(xml|plain))(?:;|$)/i.test(type)){await upstream.body?.cancel();return send(res,502,'Unexpected upstream content type')}
   res.writeHead(upstream.status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   if(!upstream.body)return res.end();
   let received=0;
   const limit=new Transform({transform(chunk,enc,cb){received+=chunk.length;cb(received>MAX_BYTES?Error('Upstream response too large'):null,chunk)}});
   await pipeline(Readable.fromWeb(upstream.body),limit,res);
 }catch(e){if(!res.destroyed)send(res,502,'Upstream unavailable: '+(e.cause?.code||e.name||'network error'))}
 finally{active--}
});
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){const port=Number(process.env.PORT||8080);server.listen(port,process.env.HOST||'127.0.0.1',()=>console.log('Cadastre Map: http://localhost:'+port))}
