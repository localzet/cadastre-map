import {extractFeatures} from './core.mjs';
import {cadastralId,validateMatchGeometry} from './matching.mjs';
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
export function importCadastreSnapshot(data,{label,date,sha256}){
 if(typeof label!=='string'||!label.trim()||label.length>250||!datePattern.test(date||'')||Number.isNaN(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>new Date().toISOString().slice(0,10)||!/^[a-f0-9]{64}$/.test(sha256||''))throw Error('Укажите источник, корректную дату снимка и SHA-256.');
 if(data?.type!=='FeatureCollection'||!Array.isArray(data.features)||!data.features.length||data.features.length>10000)throw Error('Требуется FeatureCollection от 1 до 10000 объектов.');
 const out=extractFeatures(data,4326,'cadastre_import'),features=[],seen=new Set();let omitted=out.omitted;
 for(const f of out.features){
  const p=f.properties,id=cadastralId(f);
  // Only explicitly classified building records are accepted. A parcel with a number is not a building.
  if(!(p.object_type==='building'||Number(p._category)===36369)||(p._category!=null&&Number(p._category)!==36369)||(p.object_type!=null&&p.object_type!=='building')||!id?.startsWith('61:')||!validateMatchGeometry(f)){omitted++;continue}
  if(seen.has(id))throw Error('Повтор кадастрового номера в снимке: '+id+'. Подготовьте один полный полигон или MultiPolygon на номер.');
  seen.add(id);
  features.push({type:'Feature',id,geometry:f.geometry,properties:{_source:'cadastre_import',_category:36369,cad_num:id,_snapshot:{label:label.trim(),date,sha256},_operator_supplied:true}});
 }
 if(!features.length)throw Error('Нет пригодных зданий региона 61. Укажите object_type=building или категорию 36369; кадастровый номер обязателен.');
 return {features,omitted};
}
