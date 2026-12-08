import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
const definitions={
 gar:{tables:['houses','cadastre'],check:m=>m.region==='61'&&!!m.snapshot_date,count:'houses'},
 overture:{tables:['buildings','spatial'],check:m=>!!m.release&&Array.isArray(JSON.parse(m.bounds)),count:'count'},
 housing:{tables:['houses'],check:m=>m.region==='61'&&!!m.snapshot_date,count:'count'}
};
function inspect(path,def){
 if(!path||!existsSync(path))return {status:'missing'};
 let db;try{
  db=new DatabaseSync(path,{readOnly:true});
  const m=Object.fromEntries(db.prepare('SELECT key,value FROM metadata').all().map(row=>[row.key,row.value]));
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
  if(m.schema!=='1'||!def.check(m)||!def.tables.every(t=>tables.has(t)))return {status:'invalid'};
  const count=Number(m[def.count]);
  if(!Number.isSafeInteger(count)||count<=0)return {status:'invalid'};
  return {status:'available',source:m.source||null,count,snapshotDate:m.snapshot_date||null,snapshotDateKind:m.snapshot_date_kind||'snapshot',referencePeriod:m.reference_period||null,release:m.release||null,...(m.bounds?{extent:JSON.parse(m.bounds)}:{})};
 }catch{return {status:'invalid'}}finally{db?.close()}
}
export function dataStatus(paths,registryEnabled){
 return {sources:{gar:inspect(paths.gar,definitions.gar),overture:inspect(paths.overture,definitions.overture),housing:inspect(paths.housing,definitions.housing),nspd:{status:'not_checked'},osm:{status:'not_checked'},registry:{status:registryEnabled?'configured':'disabled'}},note:'Local metadata only. External availability, coverage and accuracy not verified.'};
}
