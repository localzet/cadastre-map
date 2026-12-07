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
 return p._source==='nspd'&&Number(p._category)===36369&&!!cadastralId(f)&&['Polygon','MultiPolygon'].includes(f.geometry?.type);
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
export function compareBuilding(f,features){
 if(!isFactualBuilding(f))return {status:'unsupported',candidates:[],skipped:0};
 let a;try{a=prepare(f)}catch{return {status:'invalid_geometry',candidates:[],skipped:0}}
 const eligible=features.filter(isCadastralBuilding);
 if(eligible.length>10000)return {status:'limit',candidates:[],skipped:0};
 const candidates=[];let skipped=0,comparisons=0;
 for(const c of eligible){
  try{
   const b=prepare(c);if(!overlaps(a.bbox,b.bbox))continue;
   if(++comparisons>100)return {status:'limit',candidates:[],skipped};
   const m=measure(a,b);if(m)candidates.push({id:cadastralId(c),feature:c,...m});
  }catch{skipped++}
 }
 candidates.sort((a,b)=>b.iou-a.iou||a.id.localeCompare(b.id));
 const first=candidates[0],ambiguous=candidates.filter(c=>c.iou>=.2||c.coverageFactual>=.25).length>1;
 const status=!eligible.length?'no_cadastre_loaded':!first?'no_overlap':ambiguous?'ambiguous':first.iou>=.75&&!skipped?'strong_candidate':'weak_candidate';
 return {status,candidates:candidates.slice(0,10),skipped,eligible:eligible.length,truncated:candidates.length>10};
}
