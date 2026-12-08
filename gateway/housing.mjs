import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
export function housingLookup(path,params){
 const id=params.get('id')?.trim()||'',fias=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id),cad=/^61:\d{2}:\d{6,7}:\d+$/.test(id);
 if(params.size!==1||!fias&&!cad)return {status:400,message:'Требуется UUID ФИАС или кадастровый номер региона 61.'};
 if(!path||!existsSync(path))return {status:503,message:'Индекс ЖКХ не загружен. Импортируйте разрешённую выгрузку.'};
 let db;try{
  db=new DatabaseSync(path,{readOnly:true});
  const m=Object.fromEntries(db.prepare('SELECT key,value FROM metadata').all().map(r=>[r.key,r.value]));
  if(m.schema!=='1'||m.region!=='61')throw Error('Unsupported index');
  const rows=db.prepare('SELECT fias,cadastre,attrs FROM houses WHERE '+(fias?'fias':'cadastre')+'=? LIMIT 21').all(id.toLowerCase());
  return {status:200,data:{source:m.source,snapshotDate:m.snapshot_date,snapshotDateKind:m.snapshot_date_kind||'snapshot',referencePeriod:m.reference_period||null,license:m.license,sourceUrl:m.source_url,matchType:fias?'fias_id':'cadastral_number',items:rows.slice(0,20).map(r=>({fias:r.fias,cadastre:r.cadastre,attributes:JSON.parse(r.attrs)})),truncated:rows.length>20}};
 }catch{return {status:503,message:'Индекс ЖКХ недоступен или имеет несовместимую схему.'}}finally{db?.close()}
}
