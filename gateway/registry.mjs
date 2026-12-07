import {DatabaseSync} from 'node:sqlite';
import {createHash,timingSafeEqual,randomUUID} from 'node:crypto';
import {emptyRegistry,reviewBuilding,reviewManualBuilding} from '../site/registry.mjs';
const maxState=16*1024*1024;
const invalid=(status,message)=>({status,message});
export function createRegistryService({path,operators={}}={}){
 const entries=Object.entries(operators);
 if(entries.some(([name,hash])=>!/^[A-Za-z0-9_.-]{1,64}$/.test(name)||typeof hash!=='string'||!/^[a-f0-9]{64}$/i.test(hash)))throw Error('REGISTRY_OPERATORS must map operator names to SHA-256 token hashes');
 if(new Set(entries.map(([,h])=>h.toLowerCase())).size!==entries.length)throw Error('Registry tokens must be distinct');
 const configured=entries.map(([name,hash])=>[name,Buffer.from(hash,'hex')]);
 function authenticate(header){
  if(!configured.length||!path)return null;
  if(typeof header!=='string'||!/^Bearer [A-Za-z0-9_-]{32,256}$/.test(header))return null;
  const digest=createHash('sha256').update(header.slice(7)).digest();
  let operator=null;for(const [name,hash] of configured)if(timingSafeEqual(hash,digest))operator=name;
  return operator;
 }
 function handle(method,operator,body){
  if(!configured.length||!path)return invalid(503,'Серверный реестр не настроен.');
  if(!operator)return invalid(401,'Требуется токен оператора.');
  if(!['GET','POST'].includes(method))return invalid(405,'Метод не поддерживается.');
  let db,transaction=false;
  try{
   db=new DatabaseSync(path);db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS registry (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, state TEXT NOT NULL)');
   db.prepare('INSERT OR IGNORE INTO registry VALUES(1,0,?)').run(JSON.stringify(emptyRegistry()));
   if(method==='POST'){db.exec('BEGIN IMMEDIATE');transaction=true}
   const row=db.prepare('SELECT revision,state FROM registry WHERE singleton=1').get();
   const state=JSON.parse(row.state);
   if(method==='GET')return {status:200,data:{revision:row.revision,state,operator}};
   if(!body||!Number.isSafeInteger(body.revision)||body.revision<0)return invalid(400,'Требуется номер ревизии.');
   if(body.revision!==row.revision)return invalid(409,'Реестр изменился. Обновите данные и повторите решение.');
   let next;
   try{
    if(['create_manual','edit_manual','archive_manual'].includes(body.action)){
     next=reviewManualBuilding(state,{action:body.action,id:randomUUID(),recordId:body.recordId,draft:body.draft,note:body.note});
    }else{
    const f=body.feature,p=f?.properties;
    if(!Array.isArray(p?.candidates)||p.candidates.length>10||p.candidates.some(c=>typeof c.id!=='string'||!/^\d{2}:\d{2}:\d{6,7}:\d+$/.test(c.id)||!Number.isFinite(c.iou)||c.iou<0||c.iou>1))throw Error('Некорректные кандидаты.');
    const g=f.geometry,polys=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:null;
    let count=0;if(!polys?.length)throw Error('Некорректная геометрия.');
    for(const poly of polys){if(!Array.isArray(poly)||!poly.length)throw Error('Некорректный полигон.');for(const ring of poly){if(!Array.isArray(ring)||ring.length<4)throw Error('Некорректное кольцо.');for(const pt of ring){if(++count>3000||!Array.isArray(pt)||pt.length!==2||!pt.every(Number.isFinite)||Math.abs(pt[0])>180||Math.abs(pt[1])>90)throw Error('Недопустимые координаты.')}if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw Error('Незамкнутое кольцо.')}}
    next=reviewBuilding(state,f,{action:body.action,candidate:body.candidate,note:body.note,draft:body.draft,id:randomUUID()});
    }
    const rec=next.records.at(-1);rec.history.at(-1).operator=operator;rec.history.at(-1).evidenceOrigin='operator_client_submission';
   }catch(e){return invalid(422,e.message)}
   const raw=JSON.stringify(next);
   if(Buffer.byteLength(raw)>maxState)return invalid(413,'Лимит стенда: 16 МиБ истории. Экспортируйте реестр.');
   db.prepare('UPDATE registry SET revision=?,state=? WHERE singleton=1').run(row.revision+1,raw);
   db.exec('COMMIT');transaction=false;
   return {status:200,data:{revision:row.revision+1,state:next,operator}};
  }catch{return invalid(503,'Серверное хранилище недоступно.')}finally{if(transaction)try{db.exec('ROLLBACK')}catch{};db?.close()}
 }
 return {enabled:!!(path&&configured.length),authenticate,handle};
}
