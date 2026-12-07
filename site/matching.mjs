import './vendor/polygon-clipping-0.15.7.mjs';
import {factualProperties} from './core.mjs';
const clipping=globalThis.polygonClipping;
const maxVertices=3000;
export function isFactualBuilding(f){
 const p=factualProperties(f);
 return ['Polygon','MultiPolygon'].includes(f.geometry?.type)&&((p._source==='osm'&&p.building&&p.building!=='no'&&!p['building:part']&&p._geometry!=='display_tile_fragment')||(p._source==='overture'&&p._geometry==='full_geoparquet'&&typeof f.id==='string'&&!!p._release));
}
export function cadastralId(f){
 const p=f.properties||{},o=p.options||{};
 const id=o.cad_num??o.cadastral_number??p.cad_num??p.cadastral_number;
 return typeof id==='string'&&/^\d{2}:\d{2}:\d{6,7}:\d+$/.test(id)?id:null;
}
export function isCadastralBuilding(f){
 const p=f.properties||{};
 return (p._source==='nspd'||p._source==='cadastre_import'&&p._operator_supplied===true&&typeof p._snapshot?.label==='string'&&typeof p._snapshot?.date==='string'&&/^[a-f0-9]{64}$/.test(p._snapshot?.sha256||''))&&Number(p._category)===36369&&!!cadastralId(f)&&['Polygon','MultiPolygon'].includes(f.geometry?.type);
}
function prepare(f){
 const g=f.geometry;
 const polygons=g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:null;
 if(!polygons?.length)throw Error('Не полигон');
 let w=Infinity,s=Infinity,e=-Infinity,n=-Infinity,count=0;
 for(const poly of polygons){
  if(!poly.length)throw Error('Пустой полигон');
  for(const ring of poly){
   if(ring.length<4||ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw Error('Незамкнутое кольцо');
   for(const p of ring){
    if(++count>maxVertices||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>85)throw Error('Сложная или некорректная геометрия');
    w=Math.min(w,p[0]);e=Math.max(e,p[0]);s=Math.min(s,p[1]);n=Math.max(n,p[1]);
   }
  }
 }
 if(e-w>0.1||n-s>0.1||w===e||s===n)throw Error('Объект вне допустимого размера');
 return {polygons,bbox:[w,s,e,n]};
}
export function validateMatchGeometry(f){try{const a=prepare(f);return a.bbox[0]>=38&&a.bbox[1]>=45.9&&a.bbox[2]<=44.4&&a.bbox[3]<=50.4&&area(clipping.union(a.polygons))>0}catch{return false}}
function eligibleCadastre(features,mode='nspd'){if(!['nspd','cadastre_import'].includes(mode))throw Error('Invalid cadastral source mode');return features.filter(f=>f.properties?._source===mode&&isCadastralBuilding(f))}
function basisMetadata(features,mode){
 if(mode==='nspd')return {source:mode,loaded:features.length};
 const snapshots=[...new Map(features.map(f=>[JSON.stringify(f.properties._snapshot),f.properties._snapshot])).values()];
 if(snapshots.length>1)throw Error('Для одного сравнения допустим только один импортированный снимок.');
 return {source:mode,loaded:features.length,operatorSupplied:true,snapshot:snapshots[0]??null};
}
function cadastreReference(f){return {source:f.properties._source,id:cadastralId(f),...(f.properties._source==='cadastre_import'?{snapshot:f.properties._snapshot,operatorSupplied:true}:{})}}
function area(multi){
 return multi.reduce((sum,poly)=>sum+poly.reduce((a,ring,i)=>{
  let v=0;for(let j=1;j<ring.length;j++)v+=ring[j-1][0]*ring[j][1]-ring[j][0]*ring[j-1][1];
  return a+(i===0?1:-1)*Math.abs(v)/2;
 },0),0);
}
function overlaps(a,b){return a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3]}
function measure(a,b){
 if(!overlaps(a.bbox,b.bbox))return null;
 const [lon,lat]=a.bbox,k=Math.cos(lat*Math.PI/180);
 const local=p=>p.polygons.map(poly=>poly.map(ring=>ring.map(([x,y])=>[(x-lon)*k*111195,(y-lat)*111195])));
 // Normalize overlapping multipolygon parts before calculating intersection.
 const x=clipping.union(local(a)),y=clipping.union(local(b));
 const ax=area(x),ay=area(y),i=area(clipping.intersection(x,y));
 if(!(ax>0&&ay>0&&i>0))return null;
 const iou=Math.min(1,i/(ax+ay-i));
 return {iou,coverageFactual:Math.min(1,i/ax),coverageCadastre:Math.min(1,i/ay)};
}
export function compareBuilding(f,features,mode='nspd'){
 if(!isFactualBuilding(f))return {status:'unsupported',candidates:[],skipped:0};
 let a;try{a=prepare(f)}catch{return {status:'invalid_geometry',candidates:[],skipped:0}}
 const eligible=eligibleCadastre(features,mode),cadastreBasis=basisMetadata(eligible,mode);
 if(eligible.length>10000)return {status:'limit',candidates:[],skipped:0};
 const candidates=[];let skipped=0,comparisons=0;
 for(const c of eligible){
  try{
   const b=prepare(c);if(!overlaps(a.bbox,b.bbox))continue;
   if(++comparisons>100)return {status:'limit',candidates:[],skipped};
   const m=measure(a,b);if(m)candidates.push({id:cadastralId(c),feature:c,cadastre:cadastreReference(c),...m});
  }catch{skipped++}
 }
 candidates.sort((a,b)=>b.iou-a.iou||a.id.localeCompare(b.id));
 const first=candidates[0],ambiguous=candidates.filter(c=>c.iou>=.2||c.coverageFactual>=.25).length>1;
 const status=!eligible.length?'no_cadastre_loaded':!first?'no_overlap':ambiguous?'ambiguous':first.iou>=.75&&!skipped?'strong_candidate':'weak_candidate';
 return {status,candidates:candidates.slice(0,10),skipped,eligible:eligible.length,truncated:candidates.length>10,cadastreBasis};
}

function indexFeatures(features){
 const entries=[],grid=new Map(),cell=.002;
 let skipped=0;
 function cells(b){
  const [w,s,e,n]=b.map(x=>Math.floor(x/cell));
  if((e-w+1)*(n-s+1)>3000)throw Error('Large geometry');
  const keys=[];for(let i=w;i<=e;i++)for(let j=s;j<=n;j++)keys.push(i+':'+j);return keys;
 }
 for(const f of features){
  try{const a=prepare(f),ks=cells(a.bbox),entry={f,a};entries.push(entry);for(const k of ks){if(!grid.has(k))grid.set(k,[]);grid.get(k).push(entry)}}catch{skipped++}
 }
 return {entries,skipped,near(a){const result=new Set();for(const k of cells(a.bbox))for(const e of grid.get(k)||[])if(overlaps(a.bbox,e.a.bbox))result.add(e);return [...result]}};
}
const sourceOf=f=>f.properties?._source;
function reference(f){return {source:sourceOf(f),id:f.id??factualProperties(f).id??null,release:f.properties?._release??null};}
function ranked(entry,index){
 let near;try{near=index.near(entry.a)}catch{return {items:[],skipped:1,limited:true}}
 if(near.length>100)return {items:[],skipped:0,limited:true};
 const items=[];let skipped=0;
 for(const e of near){try{const m=measure(entry.a,e.a);if(m)items.push({entry:e,...m})}catch{skipped++}}
 items.sort((a,b)=>b.iou-a.iou);
 return {items,skipped,limited:false};
}
function strongOnly(r){
 const x=r.items[0];
 return !r.limited&&!r.skipped&&x?.iou>=.75&&r.items.filter(c=>c.iou>=.2||c.coverageFactual>=.25).length===1?x:null;
}
export function batchBuildings(features,extent,mode='nspd'){
 if(!Array.isArray(extent)||extent.length!==4||!extent.every(Number.isFinite)||extent[0]>=extent[2]||extent[1]>=extent[3])throw Error('Invalid comparison bounds');
 const fs=features.filter(isFactualBuilding),cs=eligibleCadastre(features,mode),cadastreBasis=basisMetadata(cs,mode);
 if(fs.length>4000||cs.length>10000)throw Error('Слишком много объектов. Очистите данные и выберите меньший квартал.');
 const osm=indexFeatures(fs.filter(f=>sourceOf(f)==='osm')),ov=indexFeatures(fs.filter(f=>sourceOf(f)==='overture')),cad=indexFeatures(cs);
 const used=new Set(),groups=[],inView=e=>overlaps(e.a.bbox,extent);
 const ovRanks=new Map();
 for(const x of ov.entries)if(inView(x))ovRanks.set(x,ranked(x,osm));
 for(const x of osm.entries)if(inView(x)){
  const a=strongOnly(ranked(x,ov));
  const b=a&&strongOnly(ovRanks.get(a.entry)||ranked(a.entry,osm));
  if(b?.entry===x&&!osm.skipped&&!ov.skipped){used.add(a.entry);groups.push([x,a.entry])}else groups.push([x]);
 }
 for(const x of ov.entries)if(inView(x)&&!used.has(x))groups.push([x]);
 const result=[];
 for(const group of groups){
  // OSM is preferred only for the display polygon; all source references are retained.
  const primary=group[0],rs=group.map(x=>ranked(x,cad)),byId=new Map();
  for(let i=0;i<rs.length;i++)for(const c of rs[i].items){
   const id=cadastralId(c.entry.f),prev=byId.get(id);
   const evidence={source:sourceOf(group[i].f),cadastre:cadastreReference(c.entry.f),iou:c.iou,coverageFactual:c.coverageFactual,coverageCadastre:c.coverageCadastre};
   if(prev){prev.evidence.push(evidence);prev.iou=Math.max(prev.iou,c.iou)}
   else byId.set(id,{id,iou:c.iou,evidence:[evidence]});
  }
  const candidates=[...byId.values()].sort((a,b)=>b.iou-a.iou||a.id.localeCompare(b.id));
  const top=candidates[0],strong=rs.map(strongOnly);
  const conflict=candidates.filter(c=>c.evidence.some(e=>e.iou>=.2||e.coverageFactual>=.25)).length>1;
  const status=rs.some(r=>r.limited)?'limit':!cs.length?'no_cadastre_loaded':conflict?'ambiguous':!top?'no_overlap':
    !cad.skipped&&strong.every(c=>c&&cadastralId(c.entry.f)===top.id)?'strong_candidate':'weak_candidate';
  result.push({type:'Feature',geometry:primary.f.geometry,properties:{_source:'comparison',status,
    sources:group.map(x=>reference(x.f)),geometrySource:reference(primary.f),cadastreMode:mode,cadastreBasis,candidateCount:candidates.length,candidates:candidates.slice(0,10)}});
 }
 // A cadastral building can be a strong candidate for several factual groups. Downgrade all such conflicts.
 const claims=new Map();
 for(const f of result){const p=f.properties;if(p.status==='strong_candidate'){const id=p.candidates[0].id;claims.set(id,(claims.get(id)||0)+1)}}
 for(const f of result){const p=f.properties;if(p.status==='strong_candidate'&&claims.get(p.candidates[0].id)>1)p.status='ambiguous'}
 return {type:'FeatureCollection',features:result,metadata:{extent,sourceCounts:{osm:osm.entries.length,overture:ov.entries.length,cadastre:cad.entries.length},skipped:osm.skipped+ov.skipped+cad.skipped,groups:groups.length,paired:groups.filter(g=>g.length===2).length,scope:'loaded_vectors_only',cadastreMode:mode,cadastreBasis,method:'reciprocal_unique_iou_0.75',legalConfirmation:false}};
}
