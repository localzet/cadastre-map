import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
export function normalizeAddress(value){return value.normalize('NFKC').toLowerCase().replaceAll('ё','е').trim().replace(/\s+/gu,' ')}
const guid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i,cad=/^61:\d{2}:\d{6,7}:\d+$/;
export function garLookup(path,params){
 const keys=[...params.keys()];
 if(keys.some(k=>!['id','city','street','house'].includes(k))||new Set(keys).size!==keys.length||
    [...params.values()].some(v=>v.length>150||/[\u0000-\u001f]/u.test(v)))return {status:400,message:'Некорректные параметры ГАР.'};
 const id=params.get('id')?.trim()||'',city=normalizeAddress(params.get('city')||''),street=normalizeAddress(params.get('street')||''),house=normalizeAddress(params.get('house')||'');
 if(id?(keys.length!==1||!guid.test(id)&&!cad.test(id)):(!street||!house))return {status:400,message:'Укажите UUID ФИАС или кадастровый номер региона 61, либо улицу и номер дома.'};
 if(!path||!existsSync(path))return {status:503,message:'Индекс ГАР региона 61 не загружен. Импортируйте официальную полную XML-выгрузку ФНС.'};
 let db;
 try{
  db=new DatabaseSync(path,{readOnly:true});
  const metadata=Object.fromEntries(db.prepare('SELECT key,value FROM metadata').all().map(row=>[row.key,row.value]));
  if(metadata.schema!=='1'||metadata.region!=='61')throw Error('Unsupported GAR index');
  let rows;
  if(guid.test(id))rows=db.prepare('SELECT * FROM houses WHERE guid=? LIMIT 21').all(id.toLowerCase());
  else if(cad.test(id))rows=db.prepare('SELECT h.* FROM cadastre c JOIN houses h ON h.object_id=c.object_id WHERE c.cad_num=? ORDER BY h.object_id LIMIT 21').all(id);
  else rows=db.prepare('SELECT * FROM houses WHERE (street_key=? OR street_label_key=?) AND house_key=? AND (?=\'\' OR city_key=?) ORDER BY object_id LIMIT 21').all(street,street,house,city,city);
  const items=rows.slice(0,20).map(row=>({guid:row.guid,objectId:row.object_id,address:row.address,city:row.city,street:row.street,house:row.house,
   cadastralNumbers:db.prepare('SELECT cad_num FROM cadastre WHERE object_id=? ORDER BY cad_num LIMIT 21').all(row.object_id).map(r=>r.cad_num)}));
  return {status:200,data:{source:'ГАР / ФНС России',region:metadata.region,snapshotDate:metadata.snapshot_date,matchType:id?(guid.test(id)?'fias_id':'cadastral_number'):'address_candidate',truncated:rows.length>20,items}};
 }catch{return {status:503,message:'Индекс ГАР недоступен или имеет несовместимую схему.'}}finally{db?.close()}
}
