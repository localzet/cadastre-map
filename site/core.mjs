export const R=6378137;
export const catalog=[
{id:36048,category:36368,name:'Земельные участки',on:true},
{id:36049,category:36369,name:'Здания',on:true},
{id:36328,category:36383,name:'Сооружения'},
{id:36329,category:36384,name:'Незавершённое строительство'},
{id:36327,name:'Подписи участков'},
{id:36326,name:'Подписи зданий'},
{id:36279,name:'Муниципальные границы'},
{id:37316,name:'Границы населённых пунктов'},
{id:36315,name:'Территориальные зоны'},
{id:36317,name:'ООПТ'},
{id:36314,name:'Лесничества'},
{id:36469,name:'Границы водных объектов'}
];
export function project([lon,lat]){return [R*lon*Math.PI/180,R*Math.log(Math.tan(Math.PI/4+Math.max(-85.05112878,Math.min(85.05112878,lat))*Math.PI/360))]}
export function unproject([x,y,...rest]){return [x/R*180/Math.PI,(2*Math.atan(Math.exp(y/R))-Math.PI/2)*180/Math.PI,...rest]}
export function boundsPolygon([w,s,e,n]){return [[w,s],[e,s],[e,n],[w,n],[w,s]]}
export function validBounds([w,s,e,n]){return [w,s,e,n].every(Number.isFinite)&&w>=-180&&e<=180&&s>=-85.052&&n<=85.052&&w<e&&s<n}
export function featureCollection(features){return {type:'FeatureCollection',features}}
function crsCode(crs){const name=crs?.properties?.name||crs?.name||'';if(/3857|900913|102100/.test(name))return 3857;if(/4326|CRS84/i.test(name))return 4326;return name?null:undefined}
function mapCoords(c,fn){if(!Array.isArray(c)||!c.length)throw Error('Пустые координаты');if(typeof c[0]==='number'){if(c.length<2||!c.every(Number.isFinite))throw Error('Некорректные координаты');return fn(c)}return c.map(x=>mapCoords(x,fn))}
export function normalizeFeature(f,defaultCrs=4326,source='import'){
 if(f?.type!=='Feature'||!f.geometry)return null;
 const g=f.geometry, code=crsCode(g.crs??f.crs)??defaultCrs;
 if(crsCode(g.crs??f.crs)===null||![3857,4326].includes(code))throw Error('Неизвестная CRS');
 const fn=p=>{const q=code===3857?unproject(p):p;if(!Number.isFinite(q[0])||!Number.isFinite(q[1])||Math.abs(q[0])>180.00001||Math.abs(q[1])>90)throw Error('Координаты вне WGS84');return q};
 const geom=v=>v.type==='GeometryCollection'?{type:v.type,geometries:v.geometries.map(geom)}:{type:v.type,coordinates:mapCoords(v.coordinates,fn)};
 if(!['Point','MultiPoint','LineString','MultiLineString','Polygon','MultiPolygon','GeometryCollection'].includes(g.type))throw Error('Неподдерживаемая геометрия');
 return {type:'Feature',...(f.id!=null?{id:f.id}:{}),geometry:geom(g),properties:{...f.properties,_source:source}};
}
export function extractFeatures(body,defaultCrs=3857,source='nspd'){
 const data=body?.data??body;const list=Array.isArray(data)?data:data?.features;
 if(!Array.isArray(list))throw Error('Неизвестный формат ответа: список объектов отсутствует');
 const inherited=crsCode(data.crs??body.crs);if(inherited===null)throw Error('Неизвестная CRS набора');
 const out=[];let omitted=0;for(const f of list){try{const v=normalizeFeature(f,inherited??defaultCrs,source);if(v)out.push(v);else omitted++}catch{omitted++}}
 return {features:out,omitted,rawCount:list.length};
}
export function key(f){const p=f.properties||{},o=p.options||{};return JSON.stringify([p._source,p.category??p.categoryName??'',o.cad_num??o.cadastral_number??p.cad_num??f.id??p.id??f.geometry]);}
export function nspdBody(bounds,category){return {geom:featureCollection([{type:'Feature',geometry:{type:'Polygon',crs:{type:'name',properties:{name:'EPSG:3857'}},coordinates:[boundsPolygon(bounds).map(project)]},properties:{}}]),categories:[{id:category}]}}
export function params(url,values){const u=new URL(url);for(const [k,v] of Object.entries(values))u.searchParams.set(k,String(v));return u.toString()}
export function wmsInfo(url,id,bounds,width,height,i,j){return params(url,{SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetFeatureInfo',CRS:'EPSG:3857',BBOX:bounds.join(','),WIDTH:width,HEIGHT:height,I:i,J:j,LAYERS:id,QUERY_LAYERS:id,STYLES:'',FORMAT:'image/png',INFO_FORMAT:'application/json',FEATURE_COUNT:50})}
export function splitBounds([w,s,e,n]){const x=(w+e)/2,y=(s+n)/2;return [[w,s,x,y],[x,s,e,y],[w,y,x,n],[x,y,e,n]]}
