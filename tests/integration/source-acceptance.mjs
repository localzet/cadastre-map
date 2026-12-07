// Read-only bounded acceptance check. No bypasses, no bulk NSPD requests.
import {createGatewayServer} from '../../gateway/server.mjs';
import {project,nspdBody,extractFeatures} from '../../site/core.mjs';
import {isCadastralBuilding} from '../../site/matching.mjs';
import {writeFile} from 'node:fs/promises';
const args=process.argv.slice(2);
const option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1]};
const gateway=option('--gateway');
const reportPath=option('--report')||'acceptance.json';
const garId=option('--gar-id'),housingId=option('--housing-id');
const report={checkedAt:new Date().toISOString(),target:gateway?'configured_gateway':'local_gateway_with_live_upstream',checks:{}};
const checks=report.checks;
let server,base;
if(gateway){
 const u=new URL(gateway);
 if(u.username||u.password||u.search||u.hash||u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('Use HTTPS or loopback HTTP gateway URL');
 base=u.href.replace(/\/$/,'');
}else{
 ({server}=createGatewayServer());
 await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
}
async function request(path,init={}){
 const response=await fetch(base+path,{...init,signal:AbortSignal.timeout(125000),redirect:'error'});
 const info={http:response.status,upstream:response.headers.get('X-Upstream-Status'),requestId:response.headers.get('X-Request-Id')};
 if(!response.ok){
  let body;try{body=await response.json()}catch{}
  const error=new Error(body?.message||'HTTP '+response.status);error.diagnostics={...info,errorCode:body?.errorCode||null};throw error;
 }
 return {response,info};
}
async function check(name,run){try{checks[name]={status:'pass',...await run()}}catch(e){checks[name]={status:'fail',message:e.message,...e.diagnostics}}console.log(name,JSON.stringify(checks[name]));}
const bounds=[39.705,47.225,39.707,47.227],p1=project(bounds.slice(0,2)),p2=project(bounds.slice(2));
try{
 await check('gateway',async()=>{const {response,info}=await request('/health');if(!(await response.json()).ok)throw Error('Gateway unhealthy');return info});
 await check('nspd_wms',async()=>{
  const q=new URLSearchParams({SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetMap',LAYERS:'36049',STYLES:'',FORMAT:'image/png',TRANSPARENT:'TRUE',CRS:'EPSG:3857',BBOX:[...p1,...p2].join(','),WIDTH:'256',HEIGHT:'256'});
  const {response,info}=await request('/api/aeggis/v3/36049/wms?'+q);
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))throw Error('Invalid PNG');
  return {...info,bytes:bytes.length,note:'PNG response only; not proof of cadastral coverage'};
 });
 await check('nspd_buildings',async()=>{
  const {response,info}=await request('/api/geoportal/v1/intersects?typeIntersect=fullObject',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(nspdBody(bounds,36369))});
  const data=extractFeatures(await response.json());
  const features=data.features.map(f=>({...f,properties:{...f.properties,_category:36369}})).filter(isCadastralBuilding);
  if(!features.length){const e=Error('No valid cadastral building polygons returned in test block; coverage unconfirmed');e.diagnostics={...info,rawCount:data.rawCount,omitted:data.omitted};throw e}
  return {...info,buildingPolygons:features.length,rawCount:data.rawCount,omitted:data.omitted,note:'One small block only'};
 });
 if(args.includes('--nspd-only'))checks.overture={status:'not_checked',message:'Regional API verified separately; no index installed in this job'};
 else await check('overture',async()=>{
  const {response,info}=await request('/api/overture/buildings?bbox='+bounds.join(','));
  const d=await response.json();
  if(!d.features?.length||!d.features.every(f=>f.properties?._geometry==='full_geoparquet'))throw Error('No original Overture polygons');
  return {...info,release:d.release,buildings:d.features.length};
 });
 for(const [name,id,path] of [['gar',garId,'/api/gar/lookup'],['housing',housingId,'/api/housing/lookup']]){
  if(!id){checks[name]={status:'not_checked',message:'Provide a known exact identifier from the independently acquired real dataset'};continue}
  await check(name,async()=>{const {response,info}=await request(path+'?'+new URLSearchParams({id}));const d=await response.json();if(!d.items?.length)throw Error('No exact identifier match in installed snapshot');return {...info,source:d.source,snapshotDate:d.snapshotDate,count:d.items.length}});
 }
 const required=args.includes('--all')?['gateway','nspd_wms','nspd_buildings','overture','gar','housing']:['gateway','nspd_wms','nspd_buildings'];
 report.passed=required.every(k=>checks[k]?.status==='pass');
 await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
 console.log('Acceptance:',report.passed?'PASS':'BLOCKED');
 if(!report.passed)process.exitCode=1;
}finally{if(server)await new Promise(r=>server.close(r))}
