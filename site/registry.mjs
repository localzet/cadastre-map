import {validateDraft} from './geometry-edit.mjs';
// Local operator decisions, not an EGRN register. No shared or automatic writes.
export const REGISTRY_KEY='cadastre-map.operator-registry.v1';
export const emptyRegistry=()=>({schema:1,records:[]});
const cad=/^\d{2}:\d{2}:\d{6,7}:\d+$/;
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function sourceKey(s){
 if(!['osm','overture'].includes(s?.source)||typeof s.id!=='string'||!s.id||s.id.length>200)throw Error('Нет стабильного идентификатора источника.');
 return JSON.stringify([s.source,s.id]);
}
function identity(f){
 const p=f?.properties;
 if(p?._source!=='comparison'||!Array.isArray(p.sources)||p.sources.length<1||p.sources.length>2||!['Polygon','MultiPolygon'].includes(f.geometry?.type))throw Error('Требуется группа сравнения.');
 const keys=p.sources.map(sourceKey).sort();
 if(new Set(keys).size!==keys.length)throw Error('Повторяющийся источник.');
 return keys;
}
const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
export function inspectRegistry(state,f){
 const keys=identity(f),hits=state.records.filter(r=>r.keys.some(k=>keys.includes(k)));
 if(!hits.length)return {status:'new'};
 if(hits.length!==1||!same(hits[0].keys,keys))return {status:'identity_conflict',records:hits.map(r=>r.id)};
 const record=hits[0],last=record.history.at(-1),snapshot=evidence(f);
 // A later rejection of a different candidate must not renew an older accepted association.
 const reviewed=record.accepted?record.history.findLast(h=>h.action==='accept'&&h.candidate===record.accepted):last;
 return {status:reviewed&&JSON.stringify(reviewed.evidence)===JSON.stringify(snapshot)?'current':'needs_review',record};
}
function evidence(f){
 const p=f.properties;
 return {geometry:f.geometry,sources:p.sources,geometrySource:p.geometrySource,status:p.status,...(p.cadastreBasis?{cadastreBasis:p.cadastreBasis}:{}),
  candidates:p.candidates.map(c=>({id:c.id,iou:c.iou,evidence:c.evidence}))};
}
export function reviewBuilding(state,f,{action,candidate=null,note='',id,draft=null,now=new Date().toISOString()}){
 if(state?.schema!==1||!Array.isArray(state.records))throw Error('Неизвестный формат реестра.');
 if(!['register','accept','reject','revoke','edit_geometry','reset_geometry'].includes(action))throw Error('Неизвестное действие.');
 if(typeof note!=='string'||note.length>1000)throw Error('Комментарий не длиннее 1000 символов.');
 const found=inspectRegistry(state,f);
 if(found.status==='identity_conflict')throw Error('Состав источников изменился. Автоматическое объединение или разделение запрещено.');
 const old=found.record;
 if(!old&&['revoke','reset_geometry'].includes(action))throw Error('Нет решения для отзыва.');
 if(action==='register'&&old)throw Error('Группа уже зарегистрирована.');
 if(['accept','reject'].includes(action)&&(!cad.test(candidate||'')||!f.properties.candidates.some(c=>c.id===candidate)))throw Error('Номер должен быть среди текущих кандидатов.');
 if(['accept','reject','revoke','edit_geometry','reset_geometry'].includes(action)&&!note.trim())throw Error('Укажите основание решения.');
 if(action==='accept'&&state.records.some(r=>r.id!==old?.id&&r.accepted===candidate))throw Error('Этот номер уже принят для другой группы.');
 if(action==='revoke'&&!old?.accepted)throw Error('Нет принятого кандидата.');
 const accepted=action==='accept'?candidate:action==='revoke'||action==='reject'&&old?.accepted===candidate?null:old?.accepted??null;
 const recordId=old?.id||id;
 if(!uuid.test(recordId||'')||!old&&state.records.some(r=>r.id===recordId))throw Error('Требуется уникальный UUID.');
 const proposal=action==='edit_geometry'?validateDraft(draft):action==='reset_geometry'?null:old?.draftGeometry??null;
 if(action==='reset_geometry'&&!old?.draftGeometry)throw Error('Нет пользовательского контура.');
 const entry={at:now,action,candidate:action==='revoke'?old.accepted:candidate,note:note.trim(),evidence:evidence(f),...(['edit_geometry','reset_geometry'].includes(action)?{draftGeometry:proposal}:{})};
 const record={id:recordId,keys:identity(f),accepted,draftGeometry:proposal,history:[...(old?.history||[]),entry]};
 return {schema:1,records:[...state.records.filter(r=>r.id!==record.id),record]};
}
export function loadRegistry(storage){
 const raw=storage.getItem(REGISTRY_KEY);
 if(!raw)return emptyRegistry();
 const s=JSON.parse(raw);
 if(s.schema!==1||!Array.isArray(s.records)||s.records.some(r=>!uuid.test(r.id)||!Array.isArray(r.keys)||!Array.isArray(r.history)||!r.history.length))throw Error('Локальный реестр повреждён; данные не перезаписаны.');
 return s;
}
export function persistRegistry(storage,state){
 const raw=JSON.stringify(state);
 if(raw.length>4_000_000)throw Error('Лимит локального реестра. Экспортируйте решения; серверное хранилище пока не подключено.');
 storage.setItem(REGISTRY_KEY,raw);
}

export function reviewManualBuilding(state,{action,id,recordId,draft,note='',now=new Date().toISOString()}){
 if(state?.schema!==1||!Array.isArray(state.records))throw Error('Неизвестный формат реестра.');
 if(!['create_manual','edit_manual','archive_manual'].includes(action))throw Error('Неизвестное действие.');
 if(typeof note!=='string'||!note.trim()||note.length>1000)throw Error('Укажите основание (до 1000 символов).');
 const old=state.records.find(r=>r.id===recordId&&r.kind==='manual');
 if(action!=='create_manual'&&(!old||old.archived))throw Error('Пользовательский объект не найден или архивирован.');
 const key=action==='create_manual'?id:old.id;
 if(!uuid.test(key||'')||action==='create_manual'&&state.records.some(r=>r.id===key))throw Error('Требуется уникальный UUID.');
 const geometry=action==='archive_manual'?null:validateDraft(draft);
 const entry={at:now,action,note:note.trim(),draftGeometry:geometry,evidence:{source:'manual_observation',geometry}};
 const record={id:key,kind:'manual',keys:[JSON.stringify(['manual',key])],accepted:null,archived:action==='archive_manual',draftGeometry:geometry,history:[...(old?.history||[]),entry]};
 return {schema:1,records:[...state.records.filter(r=>r.id!==key),record]};
}
