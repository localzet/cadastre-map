import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
const maxFeatures=4000,maxBytes=16*1024*1024;
export function overtureLookup(path,params){
 const raw=params.get('bbox')||'',parts=raw.split(',');
 const b=parts.map(Number),[w,s,e,n]=b;
 if(params.size!==1||parts.length!==4||parts.some(x=>!x.trim())||!b.every(Number.isFinite)||w<38||s<45.9||e>44.4||n>50.4||w>=e||s>=n||e-w>.08||n-s>.08||(e-w)*(n-s)>.003)
  return {status:400,message:'Требуется небольшой bbox в демо-области Ростовской области.'};
 if(!path||!existsSync(path))return {status:503,message:'Полный индекс Overture не загружен. Сформируйте data/overture61.sqlite.'};
 let db;
 try{
  db=new DatabaseSync(path,{readOnly:true});
  const m=Object.fromEntries(db.prepare('SELECT key,value FROM metadata').all().map(row=>[row.key,row.value]));
  if(m.schema!=='1'||!m.release)throw Error('Unsupported index');
  const extent=JSON.parse(m.bounds);
  if(!Array.isArray(extent)||extent.length!==4||!extent.every(Number.isFinite))throw Error('Invalid extent');
  if(w<extent[0]||s<extent[1]||e>extent[2]||n>extent[3])return {status:409,message:'Видимая область выходит за пределы загруженного снимка Overture.',extent};
  const rows=db.prepare('SELECT b.feature FROM spatial s JOIN buildings b ON b.rowid=s.rowid WHERE s.w<=? AND s.e>=? AND s.s<=? AND s.n>=? LIMIT ?').iterate(e,w,n,s,maxFeatures+1);
  const features=[];let bytes=0;
  for(const row of rows){
   bytes+=Buffer.byteLength(row.feature);
   if(features.length>=maxFeatures||bytes>maxBytes)return {status:413,message:'Слишком много полных контуров. Приблизьте карту.'};
   const f=JSON.parse(row.feature);
   f.properties={...f.properties,_source:'overture',_geometry:'full_geoparquet',_release:m.release,_cadastre_status:'not_checked'};
   features.push(f);
  }
  return {status:200,data:{type:'FeatureCollection',features,source:m.source,release:m.release,extent}};
 }catch{return {status:503,message:'Индекс Overture недоступен или имеет несовместимую схему.'}}finally{db?.close()}
}
