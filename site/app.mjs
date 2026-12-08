import {importCadastreSnapshot} from './cadastre-import.mjs';
import {validateDraft} from './geometry-edit.mjs';
import {loadRegistry,persistRegistry,inspectRegistry,reviewBuilding,reviewManualBuilding,REGISTRY_KEY} from './registry.mjs';
import {compareBuilding,isFactualBuilding,batchBuildings} from './matching.mjs';
import {catalog,project,validBounds,featureCollection,extractFeatures,key,nspdBody,params,wmsInfo,splitBounds,ROSTOV_DEMO,ROSTOV_PRESETS,OVERTURE_RELEASE,OVERTURE_ARCHIVE,viewTiles,factualProperties,tileBuilding} from './core.mjs';
const $=id=>document.getElementById(id), status=t=>$('status').textContent=t;
import {DEFAULT_GATEWAY,SAME_ORIGIN_GATEWAY} from './config.mjs';
const direct='https://nspd.gov.ru';
const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
const defaultRoot=local||SAME_ORIGIN_GATEWAY?location.origin:direct;
function gateway(value){if(!value.trim())return '';const u=new URL(value);if((u.protocol!=='https:'&&!((local||SAME_ORIGIN_GATEWAY)&&u.origin===location.origin))||u.username||u.password||u.search||u.hash)throw Error('Адрес шлюза должен быть HTTPS URL без логина, query и hash.');return u.href.replace(/\/$/,'')}
let saved=DEFAULT_GATEWAY;try{saved=localStorage.getItem('nspd-gateway')||DEFAULT_GATEWAY}catch{}
let root=defaultRoot;try{root=gateway(saved)||defaultRoot}catch{}
const wms=id=>root+'/api/aeggis/v3/'+id+'/wms';
$('gateway').value=root===direct?'':root;
$('gatewayForm').onsubmit=async e=>{e.preventDefault();try{const g=gateway($('gateway').value);if(g){const r=await fetch(g+'/health',{signal:AbortSignal.timeout(8000),credentials:'omit'});if(!r.ok||!(await r.json()).ok)throw Error('Шлюз недоступен');}try{localStorage.setItem('nspd-gateway',g)}catch{}root=g||defaultRoot;garController?.abort();housingController?.abort();$('garResult').replaceChildren();$('housingResult').replaceChildren();refreshDataStatus();cancelEdit();if(remoteRegistry){remoteRegistry=null;refreshRegistry();map.closePopup()}raster.forEach(({def,layer})=>layer.setUrl(wms(def.id)));status(g?'Шлюз подключён. Запросы НСПД идут через '+g:local?'Локальный шлюз подключён.':'Прямой режим: возможны ограничения CORS.');}catch(err){status('Шлюз не подключён: '+err.message)}};

let dataStatusAbort;
let sourceStates={};
function sourceMessage(key){
 const label=key==='gar'?'ГАР / ФИАС':'ГИС ЖКХ';
 if(root===direct)return label+': источник пока недоступен в этой версии стенда.';
 const state=sourceStates[key]?.status;
 if(state==='missing')return label+': региональные данные ещё не загружены.';
 if(state==='invalid')return label+': региональный справочник временно недоступен.';
 return '';
}
function showSourceAvailability(){for(const key of ['gar','housing']){const el=$(key+'Availability'),message=sourceMessage(key);el.textContent=message||((sourceStates[key]?.status==='available')?'Данные доступны · '+(sourceStates[key].referencePeriod?sourceStates[key].referencePeriod+' (период данных)':sourceStates[key].snapshotDate||''):'Проверка доступности источника…');$(key+'Form').querySelector('button').disabled=!!message;}}
async function refreshDataStatus(){
 dataStatusAbort?.abort();const c=new AbortController();dataStatusAbort=c;const box=$('dataStatus');
 sourceStates={};showSourceAvailability();
 if(root===direct){box.textContent='Статический режим: региональные индексы недоступны; настройка API — задача оператора.';return}
 box.textContent='Проверка индексов…';
 try{
  const response=await fetch(root+'/api/data-status',{signal:AbortSignal.any([c.signal,AbortSignal.timeout(8000)]),credentials:'omit'});
  if(!response.ok)throw Error('HTTP '+response.status);
  const data=await response.json();if(c.signal.aborted)return;
  sourceStates=data.sources||{};showSourceAvailability();
  const labels={gar:'ГАР / ФИАС',overture:'Overture (полные контуры)',housing:'ГИС ЖКХ',nspd:'НСПД',osm:'OSM',registry:'Общий реестр'};
  const states={available:'индекс доступен',missing:'индекс отсутствует',invalid:'индекс повреждён или несовместим',not_checked:'внешний источник не проверялся',configured:'настроен',disabled:'отключён'};
  box.replaceChildren();
  for(const [key,name] of Object.entries(labels)){const s=data.sources[key],p=document.createElement('p');p.textContent=name+': '+(states[s?.status]||'неизвестно')+(s?.count?' · '+s.count.toLocaleString('ru-RU')+' записей':'')+(s?.snapshotDate?' · '+(s.snapshotDateKind==='publication'?'опубликовано ':'')+s.snapshotDate:'')+(s?.referencePeriod?' · период '+s.referencePeriod:'')+(s?.release?' · '+s.release:'')+(s?.extent?' · bbox '+s.extent.join(', '):'');box.append(p)}
 }catch(e){if(!c.signal.aborted){box.textContent='Диагностика шлюза: '+e.message;for(const key of ['gar','housing'])$(key+'Availability').textContent='Не удалось проверить источник; поиск можно повторить.';}}
}
$('dataRefresh').onclick=()=>{garController?.abort();housingController?.abort();$('garResult').replaceChildren();$('housingResult').replaceChildren();refreshDataStatus()};refreshDataStatus();
const initial=new URLSearchParams(location.hash.slice(1));
const lat=Number(initial.get('lat')),lon=Number(initial.get('lon')),z=Number(initial.get('z'));
const map=L.map('map',{worldCopyJump:true,maxZoom:21,preferCanvas:true}).setView(initial.has('lat')&&Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=85&&Math.abs(lon)<=180?[lat,lon]:ROSTOV_DEMO.center,z>=3&&z<=21?z:ROSTOV_DEMO.zoom);
// Separate SVG interaction planes sit above the asynchronous source Canvas.
// SVG only captures pointer events on interactive paths, leaving other source features accessible.
map.createPane('comparison');map.getPane('comparison').style.zIndex='430';
map.createPane('manual');map.getPane('manual').style.zIndex='440';
const comparisonRenderer=L.svg({pane:'comparison'}),manualRenderer=L.svg({pane:'manual'});
L.control.scale({imperial:false}).addTo(map);
function fitDemo(){const [w,s,e,n]=ROSTOV_DEMO.bounds;map.fitBounds([[s,w],[n,e]],{maxZoom:8,padding:[12,12]})}
if(!initial.has('lat')&&!initial.has('lon')&&!initial.has('z'))fitDemo();
$('demo').onchange=()=>{const selected=$('demo').value,p=ROSTOV_PRESETS[selected];map.closePopup();if(selected==='region')fitDemo();else if(p)map.setView(p.slice(0,2),p[2],{animate:false});$('demo').value=''};
const bases={osm:L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxNativeZoom:19,maxZoom:21,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}),esri:L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{maxNativeZoom:19,maxZoom:21,attribution:'Imagery © Esri, Maxar, Earthstar Geographics and GIS User Community'})};
let currentBase=bases.osm.addTo(map);
$('base').onchange=()=>{if(currentBase)map.removeLayer(currentBase);currentBase=bases[$('base').value];if(currentBase)currentBase.addTo(map)};
const raster=new Map();
function makeWmsTileLayer(def){
 const layer=L.tileLayer.wms(wms(def.id),{layers:String(def.id),version:'1.3.0',format:'image/png',transparent:true,opacity:.8,minZoom:12,maxZoom:21,noWrap:true,updateWhenIdle:true,updateWhenZooming:false,keepBuffer:1,attribution:'<a href="https://nspd.gov.ru/map">НСПД / Росреестр</a>'});
 const nativeCreateTile=layer.createTile.bind(layer),requests=new WeakMap();
 layer.createTile=function(coords,done){
  if(root===direct)return nativeCreateTile(coords,done);
  const tile=document.createElement('img');tile.alt='';tile.setAttribute('role','presentation');
  const controller=new AbortController(),state={controller,objectUrl:null};requests.set(tile,state);
  const finish=(error)=>{if(!controller.signal.aborted||error?.name==='AbortError')done(error,tile)};
  fetch(this.getTileUrl(coords),{credentials:'omit',headers:{Accept:'image/png, application/json'},signal:controller.signal}).then(async response=>{
   if(!response.ok){let body=null;try{body=await response.json()}catch{}const error=Error(typeof body?.message==='string'?body.message:'HTTP '+response.status);error.code=response.status;error.retryAfter=response.headers.get('Retry-After');error.requestId=body?.requestId||response.headers.get('X-Request-Id');error.errorCode=body?.errorCode;throw error}
   const type=response.headers.get('Content-Type')||'';
   if(!/^image\/(png|jpeg|webp)(?:;|$)/i.test(type)){const error=Error('Шлюз вернул ответ, который не является изображением.');error.requestId=response.headers.get('X-Request-Id');throw error}
   const blob=await response.blob();if(controller.signal.aborted)return;
   state.objectUrl=URL.createObjectURL(blob);
   tile.onload=()=>finish(null);tile.onerror=()=>{const error=Error('Изображение тайла повреждено.');error.requestId=response.headers.get('X-Request-Id');finish(error)};
   tile.src=state.objectUrl;
  }).catch(error=>{if(error.name==='AbortError'){finish(error);return}finish(error)});
  return tile;
 };
 layer.on('tileunload',event=>{const state=requests.get(event.tile);if(!state)return;state.controller.abort();if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);requests.delete(event.tile)});
 return layer;
}
for(const def of catalog){
 const layer=makeWmsTileLayer(def);
 const label=document.createElement('label');label.className='layer';
 const input=document.createElement('input');input.type='checkbox';input.checked=!!def.on;label.append(input,document.createTextNode(def.name));const state=document.createElement('span');state.textContent='—';label.append(state);$('layers').append(label);
 const set=()=>{if(input.checked){layer.addTo(map);state.textContent=map.getZoom()<12?'z ≥ 12':'загрузка'}else{map.removeLayer(layer);state.textContent='выкл.'}};
 let errors=0;layer.on('loading',()=>{errors=0;state.textContent='загрузка'});layer.on('tileerror',event=>{if(event.error?.name==='AbortError')return;errors++;state.textContent='ошибка';if(errors===1)status('WMS: '+describeError(event.error||Error('Не удалось загрузить тайл НСПД.')))});layer.on('load',()=>{state.textContent=errors?'ошибка ('+errors+')':'ответ получен'});input.onchange=set;set();raster.set(def.id,{def,layer,input,state});
}
$('opacity').oninput=()=>raster.forEach(x=>x.layer.setOpacity(Number($('opacity').value)));
let garController=null;
async function lookupGar(query,container){
 garController?.abort();const c=new AbortController();garController=c;
 const unavailable=sourceMessage('gar');if(unavailable){container.textContent=unavailable;return}
 container.textContent='ГАР: поиск…';
 try{
  const result=await json(params(root+'/api/gar/lookup',query),AbortSignal.any([c.signal,AbortSignal.timeout(10000)]));
  if(c.signal.aborted)return;
  container.replaceChildren();
  const head=document.createElement('p');head.textContent='ГАР / ФНС, снимок '+result.snapshotDate+'; '+(result.matchType==='address_candidate'?'кандидаты по адресу, связь с геометрией не подтверждена.':'совпадение идентификатора в ГАР, не выписка ЕГРН.');container.append(head);
  if(!result.items.length)container.append(document.createTextNode('Совпадений в загруженном индексе нет.'));
  for(const item of result.items){
   const el=document.createElement('div'),title=document.createElement('strong');title.textContent=item.address;el.append(title);
   const id=document.createElement('p');id.textContent='ФИАС: '+item.guid;el.append(id);
   for(const cad of item.cadastralNumbers){const p=document.createElement('p');p.textContent='Кадастровый номер по ГАР: '+cad+' ';const b=document.createElement('button');b.type='button';b.textContent='Проверить НСПД';b.onclick=()=>{$('query').value=cad;$('search').requestSubmit()};p.append(b);el.append(p)}
   container.append(document.createElement('hr'),el);
  }
  if(result.truncated)container.append(document.createTextNode('Показаны первые 20 совпадений; уточните адрес.'));
 }catch(e){if(!c.signal.aborted)container.textContent='ГАР: '+(e.message||'ошибка загрузки')}
}
$('garForm').onsubmit=e=>{e.preventDefault();const id=$('garId').value.trim();const query=id?{id}:{city:$('garCity').value,street:$('garStreet').value,house:$('garHouse').value};lookupGar(query,$('garResult'))};
let housingController=null;
async function lookupHousing(id,container){
 housingController?.abort();const c=new AbortController();housingController=c;
 const unavailable=sourceMessage('housing');if(unavailable){container.textContent=unavailable;return}
 container.textContent='ЖКХ: поиск…';
 try{
 const data=await json(params(root+'/api/housing/lookup',{id}),AbortSignal.any([c.signal,AbortSignal.timeout(10000)]));
 if(c.signal.aborted)return;container.replaceChildren();
 const h=document.createElement('p');h.textContent=data.source+' · '+(data.snapshotDateKind==='publication'?'опубликовано ':'снимок ')+data.snapshotDate+(data.referencePeriod?' · период данных '+data.referencePeriod:'')+' · '+data.license+' · справочные атрибуты по идентификатору, не геометрия ЕГРН.';container.append(h);
 const names={address:'Адрес',year:'Год постройки',floors:'Этажность',area:'Площадь',wall:'Материал стен',condition:'Состояние',wear:'Износ',management:'Управление'};
 for(const item of data.items){const el=document.createElement('dl');for(const [k,v] of Object.entries(item.attributes)){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=names[k]||k;dd.textContent=v;el.append(dt,dd)}container.append(el)}
 if(!data.items.length)container.append(document.createTextNode('В загруженной выгрузке совпадений нет.'));
 if(data.truncated)container.append(document.createTextNode(' Показано 20 совпадений.'));
 }catch(e){if(!c.signal.aborted)container.textContent='ЖКХ: '+e.message}
}
$('housingForm').onsubmit=e=>{e.preventDefault();lookupHousing($('housingId').value.trim(),$('housingResult'))};
function showGeometryCandidates(f,box){
 box.replaceChildren();
 const r=compareBuilding(f,[...stored.values()],$('cadastreMode').value);
 const labels={unsupported:'Нужен полный контур здания OSM или Overture.',invalid_geometry:'Геометрия не подходит для сравнения.',limit:'Слишком много объектов. Очистите данные и загрузите меньшую область.',no_cadastre_loaded:'Нет загруженных полигонов зданий ЕГРН. Включите слой зданий и нажмите ЕГРН: объекты в видимой области.',no_overlap:'Пересечений среди загруженных зданий ЕГРН не найдено. Это не означает отсутствия записи.',strong_candidate:'Сильный геометрический кандидат, не подтверждённая привязка.',ambiguous:'Несколько возможных совпадений; необходима проверка.',weak_candidate:'Слабое совпадение; необходима проверка.'};
 const head=document.createElement('p');head.textContent=labels[r.status];box.append(head);
 for(const c of r.candidates){
  const line=document.createElement('p');line.textContent=c.id+' · IoU '+Math.round(c.iou*100)+'% · покрытие фактического контура '+Math.round(c.coverageFactual*100)+'% · покрытие ЕГРН '+Math.round(c.coverageCadastre*100)+'% '+(c.cadastre?.source==='cadastre_import'?'· снимок оператора '+c.cadastre.snapshot.date:'');
  const b=document.createElement('button');b.type='button';b.textContent='Показать контур ЕГРН';b.onclick=()=>{const bounds=L.geoJSON(c.feature).getBounds();map.fitBounds(bounds,{maxZoom:19,padding:[50,50]})};line.append(b);box.append(line);
 }
 if(r.skipped||r.truncated)box.append(document.createTextNode(' Пропущено сложных геометрий: '+r.skipped+(r.truncated?'; показаны первые 10 кандидатов.':'.')));
}
function popup(f,at){const box=document.createElement('dl'),p=f.properties||{};const values={...factualProperties(f),...(p.options||{})};if(p._source==='cadastre_import'){const note=document.createElement('p');note.textContent='Предоставленный оператором кадастровый снимок: '+p._snapshot.label+' · '+p._snapshot.date+' · SHA-256 '+p._snapshot.sha256+'. Подлинность не проверялась.';box.append(note)}if(['osm','overture'].includes(p._source)){const note=document.createElement('p');note.textContent='Фактический контур; кадастровая принадлежность не проверена. Проверка точки НСПД не доказывает совпадение зданий.';box.append(note);if(at){const button=document.createElement('button');button.type='button';button.textContent='Проверить НСПД по этой точке';button.onclick=()=>queryCadastreAt(at,true);box.append(button)}}if(isFactualBuilding(f)){const b=document.createElement('button'),result=document.createElement('div');b.type='button';b.textContent='Сопоставить с загруженными зданиями ЕГРН';b.onclick=()=>showGeometryCandidates(f,result);box.append(b,result)}const cadastral=values.cad_num||values.cadastral_number,street=values['addr:street'],house=values['addr:housenumber'],fias=values['ref:fias']||values['addr:fias'];const garQuery=p._source==='nspd'&&typeof cadastral==='string'&&cadastral.startsWith('61:')?{id:cadastral}:typeof fias==='string'?{id:fias}:street&&house?{street,house,city:values['addr:city']||''}:null;const housingId=p._source==='nspd'&&typeof cadastral==='string'&&cadastral.startsWith('61:')?cadastral:typeof fias==='string'?fias:null;if(housingId){const result=document.createElement('div'),b=document.createElement('button');b.type='button';b.textContent='Сведения ЖКХ';b.onclick=()=>lookupHousing(housingId,result);box.append(b,result)}if(garQuery){const result=document.createElement('div'),button=document.createElement('button');button.type='button';button.textContent='Сверить адрес с ГАР';button.onclick=()=>lookupGar(garQuery,result);box.append(button,result)}for(const [k,v] of Object.entries(values)){if(v==null||typeof v==='object')continue;const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=String(v);box.append(dt,dd)}return box;}
function bindFeature(f,l){l.bindPopup(()=>popup(f,l.getPopup()?.getLatLng()))}
const colors={nspd:'#eead38',cadastre_import:'#f97316',osm:'#4acaff',overture:'#bb78f7',wfs:'#a88fff',import:'#60d995'};
const vectors=L.geoJSON(null,{attribution:'<a href="https://docs.overturemaps.org/attribution/">Overture Maps Foundation (ODbL)</a> · <a href="https://www.openstreetmap.org/copyright">OSM contributors</a> · <a href="https://nspd.gov.ru/map">НСПД / Росреестр</a>',style:f=>({color:colors[f.properties?._source]||'#60d995',weight:2,fillOpacity:.2,bubblingMouseEvents:false}),pointToLayer:(f,p)=>L.circleMarker(p,{radius:5,color:colors[f.properties?._source]||'#60d995',bubblingMouseEvents:false}),onEachFeature:bindFeature}).addTo(map);

// Overture is a display layer, deliberately excluded from the full-geometry store/export.
// It is fetched independently of NSPD and Overpass; failed tiles never imply missing buildings.
const overtureLayer=L.geoJSON(null,{
 attribution:'© <a href="https://docs.overturemaps.org/attribution/">Overture Maps Foundation (ODbL)</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
 style:{color:'#bb78f7',weight:2,fillOpacity:.16,bubblingMouseEvents:false},
 onEachFeature:bindFeature
});
let overtureClient=null,overtureAbort=null,overtureTimer=null;
async function getOvertureClient(){
 if(!overtureClient){
  overtureClient=Promise.all([
   import('https://esm.sh/pmtiles@4.3.2'),
   import('https://esm.sh/@mapbox/vector-tile@2.0.4'),
   import('https://esm.sh/pbf@4.0.1')
  ]).then(([pm,vt,pbf])=>({archive:new pm.PMTiles(OVERTURE_ARCHIVE),VectorTile:vt.VectorTile,Pbf:pbf.default})).catch(e=>{overtureClient=null;throw e});
 }
 return overtureClient;
}
const overtureStatus=t=>$('overtureStatus').textContent=t;
function stopOverture(){clearTimeout(overtureTimer);overtureAbort?.abort();overtureAbort=null}
function scheduleOverture(){
 stopOverture();
 if(!$('overture').checked){map.removeLayer(overtureLayer);overtureLayer.clearLayers();overtureStatus('Выключено');return}
 if(!map.hasLayer(overtureLayer))overtureLayer.addTo(map);
 if(map.getZoom()<15){overtureLayer.clearLayers();overtureStatus('Приблизьте карту до z15.');return}
 overtureTimer=setTimeout(loadOverture,350);
}
async function loadOverture(){
 const c=new AbortController();overtureAbort=c;
 overtureStatus('Overture '+OVERTURE_RELEASE+': загрузка…');
 try{
  const {archive,VectorTile,Pbf}=await getOvertureClient();if(c.signal.aborted)return;
  const h=await archive.getHeader();if(c.signal.aborted)return;
  const z=Math.min(h.maxZoom,Math.floor(map.getZoom()));
  if(z<13)throw Error('Архив не содержит достаточного масштаба.');
  const tiles=viewTiles(bbox(),z), features=[];let cursor=0,failed=0,omitted=0;
  async function worker(){
   while(!c.signal.aborted&&cursor<tiles.length){
    const t=tiles[cursor++];
    try{
     const result=await archive.getZxy(t.z,t.x,t.y,c.signal);
     if(!result||c.signal.aborted)continue;
     const tile=new VectorTile(new Pbf(new Uint8Array(result.data)));
     // building_part describes parts, not separate physical buildings.
     const layer=tile.layers.building||tile.layers.buildings;
     if(!layer){if(Object.keys(tile.layers).some(k=>k!=='building_part'))failed++;continue}
     for(let i=0;i<layer.length;i++){
      try{const f=tileBuilding(layer.feature(i).toGeoJSON(t.x,t.y,t.z));if(f)features.push(f);else omitted++}catch{omitted++}
     }
    }catch{if(!c.signal.aborted)failed++}
   }
  }
  await Promise.all(Array.from({length:Math.min(4,tiles.length)},worker));
  if(c.signal.aborted)return;
  if(failed===tiles.length)throw Error('Не удалось прочитать тайлы. Проверьте сеть и CORS.');
  overtureLayer.clearLayers();overtureLayer.addData(featureCollection(features));vectors.bringToFront();
  overtureStatus('Overture '+OVERTURE_RELEASE+': '+features.length+' фрагментов; '+failed+' ошибок тайлов, '+omitted+' пропусков. Покрытие не гарантировано.');
 }catch(e){if(!c.signal.aborted)overtureStatus('Overture недоступен: '+(e.message||'ошибка загрузки')+'. Предыдущие данные сохранены.')}
 finally{if(overtureAbort===c)overtureAbort=null}
}
$('overture').onchange=scheduleOverture;
map.on('movestart',stopOverture);map.on('moveend',scheduleOverture);
const comparisonColors={strong_candidate:'#16a34a',weak_candidate:'#f59e0b',ambiguous:'#ef4444',no_overlap:'#38bdf8',no_cadastre_loaded:'#94a3b8',limit:'#94a3b8'};
let comparison=null;
let registry=null,remoteRegistry=null;
async function registryRequest(method='GET',payload){
 const session=remoteRegistry;if(!session||session.root!==root)throw Error('Подключите серверный реестр заново.');
 const response=await fetch(session.root+'/api/registry',{method,headers:{Authorization:'Bearer '+session.token,Accept:'application/json',...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{}),signal:AbortSignal.timeout(15000),credentials:'omit',redirect:'error'});
 const result=await response.json();if(!response.ok)throw Error(result.message||'Ошибка сервера');
 if(remoteRegistry!==session||root!==session.root)throw Error('Сеанс реестра изменился.');
 session.revision=result.revision;session.operator=result.operator;registry=result.state;renderDrafts();
 $('registryStatus').textContent='Сервер · '+session.operator+' · ревизия '+session.revision+' · групп: '+registry.records.length+'; принятых оператором: '+registry.records.filter(r=>r.accepted).length;
 $('registryExport').disabled=!registry.records.length;
}
$('registryConnect').onsubmit=async e=>{e.preventDefault();const token=$('registryToken').value.trim();$('registryToken').value='';
 if(root===direct){$('registryStatus').textContent='Сначала подключите собственный шлюз.';return}
 const target=new URL(root);if(!window.isSecureContext||target.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(target.hostname)){$('registryStatus').textContent='Для передачи токена требуется HTTPS или локальный loopback.';return}
 cancelEdit();remoteRegistry={root,token};registry=null;try{await registryRequest()}catch(e){remoteRegistry=null;refreshRegistry();$('registryStatus').textContent='Сервер не подключён: '+e.message+'; используется локальный режим.'}map.closePopup();
};
$('registryLocal').onclick=()=>{map.closePopup();cancelEdit();remoteRegistry=null;refreshRegistry()};
$('registryRefresh').onclick=async()=>{if(!remoteRegistry){refreshRegistry();return}try{await registryRequest();map.closePopup()}catch(e){$('registryStatus').textContent=e.message}};
function refreshRegistry(){
 if(remoteRegistry)return;
 try{registry=loadRegistry(localStorage);renderDrafts();$('registryStatus').textContent='Локальных групп: '+registry.records.length+'; принятых оператором: '+registry.records.filter(r=>r.accepted).length;$('registryExport').disabled=!registry.records.length}
 catch(e){registry=null;$('registryStatus').textContent='Реестр недоступен: '+e.message;$('registryExport').disabled=true}
}
window.addEventListener('storage',e=>{if(e.key===REGISTRY_KEY&&!remoteRegistry)refreshRegistry()});
$('registryExport').onclick=()=>{
 if(!registry)return;
 const url=URL.createObjectURL(new Blob([JSON.stringify(registry,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='building-operator-registry.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
let geometryEdit=null;
const draftLayer=L.geoJSON(null,{pane:'manual',renderer:manualRenderer,style:f=>({color:'#e879f9',weight:3,dashArray:'6 4',fillOpacity:.15,interactive:f.properties.kind==='manual',bubblingMouseEvents:false}),onEachFeature:(f,l)=>{if(f.properties.kind==='manual')l.bindPopup(()=>manualPopup(f.properties.id))}}).addTo(map);
const editMarkers=L.layerGroup().addTo(map);
refreshRegistry();
function renderDrafts(){
 draftLayer.clearLayers();
 for(const r of registry?.records||[])if(r.draftGeometry)draftLayer.addData({type:'Feature',geometry:r.draftGeometry,properties:{id:r.id,kind:r.kind||'correction'}});
 draftLayer.bringToFront();
}
function cancelEdit(){
 geometryEdit=null;editMarkers.clearLayers();$('editPanel').hidden=true;map.getContainer().style.cursor='';renderDrafts();
}
map.getContainer().addEventListener('click',e=>{if(!geometryEdit||e.target.closest('.leaflet-marker-icon,.leaflet-control,.leaflet-popup'))return;e.stopPropagation();const p=map.mouseEventToLatLng(e);if(geometryEdit.points.length<500){geometryEdit.points.push([p.lng,p.lat]);renderEdit()}},true);
function renderEdit(){
 const e=geometryEdit;if(!e)return;editMarkers.clearLayers();
 const points=e.points;
 if(points.length>=2)L.polyline(points.map(([x,y])=>[y,x]),{color:'#e879f9',dashArray:'5 4',interactive:false}).addTo(editMarkers);
 points.forEach(([x,y],i)=>{
  const marker=L.marker([y,x],{draggable:true,title:'Вершина '+(i+1),bubblingMouseEvents:false}).addTo(editMarkers);
  marker.on('dragend',()=>{const p=marker.getLatLng();points[i]=[p.lng,p.lat];renderEdit()});
  marker.on('contextmenu',ev=>{L.DomEvent.stop(ev);points.splice(i,1);renderEdit()});
 });
 $('editStatus').textContent='Вершин: '+points.length+'. Клик по карте добавляет вершину; перетаскивание изменяет, правый клик удаляет.';
}
function manualPopup(id){
 const box=document.createElement('div'),r=registry?.records.find(x=>x.id===id&&x.kind==='manual');
 if(!r){box.textContent='Объект не найден.';return box}
 const title=document.createElement('strong');title.textContent='Пользовательское здание · '+id;box.append(title);
 const note=document.createElement('p');note.textContent='Независимый пользовательский объект. Не зарегистрированный кадастровый объект и не ML-детекция.';box.append(note);
 const b=document.createElement('button');b.type='button';b.textContent='Изменить пользовательское здание';b.onclick=()=>startEdit(null,r);box.append(b);
 const reason=document.createElement('textarea');reason.placeholder='Основание архивирования';reason.maxLength=1000;box.append(reason);
 const archive=document.createElement('button'),message=document.createElement('p');archive.type='button';archive.textContent='Архивировать здание';archive.onclick=async()=>{try{if(remoteRegistry)await registryRequest('POST',{revision:remoteRegistry.revision,action:'archive_manual',recordId:id,note:reason.value});else{if(!navigator.locks)throw Error('Требуется Web Locks.');await navigator.locks.request(REGISTRY_KEY,()=>{const s=loadRegistry(localStorage);if(JSON.stringify(s)!==JSON.stringify(registry))throw Error('Реестр изменился.');persistRegistry(localStorage,reviewManualBuilding(s,{action:'archive_manual',recordId:id,note:reason.value}));refreshRegistry()})}map.closePopup()}catch(e){message.textContent=e.message}};box.append(archive,message);
 const history=document.createElement('details'),summary=document.createElement('summary');summary.textContent='История ('+r.history.length+')';history.append(summary);for(const h of r.history){const p=document.createElement('p');p.textContent=h.at+' · '+h.action+' · '+h.note;history.append(p)}box.append(history);return box;
}
$('manualNew').onclick=()=>{if(!registry){$('registryStatus').textContent='Реестр недоступен.';return}if(map.getZoom()<16){$('registryStatus').textContent='Приблизьте карту до z16.';return}startEdit(null,null)};
function startEdit(f,rec){
 cancelEdit();const g=rec?.draftGeometry||f?.geometry;
 geometryEdit={feature:f,manual:!f,recordId:rec?.id,points:g?.type==='Polygon'&&g.coordinates.length===1?g.coordinates[0].slice(0,-1).map(p=>[...p]):[],session:remoteRegistry,revision:remoteRegistry?.revision,localState:registry};
 map.closePopup();$('editPanel').hidden=false;$('editPanel').scrollIntoView({block:'nearest'});$('editNote').value='';map.getContainer().style.cursor='crosshair';renderEdit();
}
$('editUndo').onclick=()=>{geometryEdit?.points.pop();renderEdit()};
$('editReset').onclick=()=>{if(geometryEdit)geometryEdit.points=[];renderEdit()};
$('editCancel').onclick=cancelEdit;
$('editSave').onclick=async()=>{
 const e=geometryEdit;if(!e)return;
 try{
  if(e.session!==remoteRegistry||e.session&&e.revision!==remoteRegistry.revision||!e.session&&e.localState!==registry)throw Error('Реестр изменился. Откройте редактор заново.');
  const draft=validateDraft({type:'Polygon',coordinates:[[...e.points,e.points[0]]]}),note=$('editNote').value;
  const action=e.manual?(e.recordId?'edit_manual':'create_manual'):'edit_geometry';
  if(e.session)await registryRequest('POST',{revision:e.revision,feature:e.feature,action,recordId:e.recordId,draft,note});
  else{
   if(!navigator.locks)throw Error('Требуется Web Locks.');
   await navigator.locks.request(REGISTRY_KEY,()=>{const s=loadRegistry(localStorage);if(JSON.stringify(s)!==JSON.stringify(e.localState))throw Error('Реестр изменился.');const opts={action,draft,note,id:crypto.randomUUID(),recordId:e.recordId};persistRegistry(localStorage,e.manual?reviewManualBuilding(s,opts):reviewBuilding(s,e.feature,opts));refreshRegistry()});
  }
  cancelEdit();$('registryStatus').textContent+=' · Пользовательский контур сохранён.';
 }catch(err){$('editStatus').textContent=err.message}
};
function registryControls(f,box){
 box.replaceChildren();
 if(!registry){box.textContent='Реестр недоступен.';return}
 try{
 const found=inspectRegistry(registry,f);
 if(found.status==='identity_conflict'){box.textContent='Конфликт состава источников: '+found.records.join(', ')+'. Требуется отдельное решение о слиянии/разделении.';return}
 const rec=found.record;
 const status=document.createElement('p');status.textContent=rec?'UUID: '+rec.id+' · '+(found.status==='needs_review'?'данные изменились, требуется повторная проверка':'решение относится к текущим данным')+' · '+(rec.accepted?'принято оператором: '+rec.accepted:'нет принятого номера'):'Группа не зарегистрирована.';box.append(status);
 const note=document.createElement('textarea');note.placeholder='Основание решения (обязательно для принятия, отклонения и отзыва)';note.maxLength=1000;note.rows=3;
 const message=document.createElement('p');
 const buttons=[];
 function action(label,kind,candidate=null){
  const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=async()=>{
   try{
    if(remoteRegistry){await registryRequest('POST',{revision:remoteRegistry.revision,feature:f,action:kind,candidate,note:note.value});registryControls(f,box);return}
    if(!navigator.locks)throw Error('Для безопасной записи требуется HTTPS/localhost и поддержка Web Locks.');
    await navigator.locks.request(REGISTRY_KEY,()=>{
    // Serialize writes and re-read storage while holding an origin-scoped lock.
    const current=loadRegistry(localStorage);
    if(JSON.stringify(current)!==JSON.stringify(registry)){refreshRegistry();registryControls(f,box);return}
    const next=reviewBuilding(current,f,{action:kind,candidate,note:note.value,id:crypto.randomUUID()});
    persistRegistry(localStorage,next);refreshRegistry();registryControls(f,box);
    });
   }catch(e){message.textContent=e.message}
  };buttons.push(b);
 }
 if(!rec)action('Зарегистрировать группу','register');
 for(const c of f.properties.candidates){action('Принять '+c.id,'accept',c.id);action('Отклонить '+c.id,'reject',c.id)}
 if(rec?.accepted)action('Отозвать принятое решение','revoke');
 const edit=document.createElement('button');edit.type='button';edit.textContent='Редактировать пользовательский контур';edit.onclick=()=>startEdit(f,rec);buttons.push(edit);
 if(rec?.draftGeometry)action('Сбросить пользовательский контур','reset_geometry');
 if(rec){const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent='История решений ('+rec.history.length+')';details.append(summary);
 for(const h of rec.history){const p=document.createElement('p');p.textContent=h.at+' · '+h.action+' · '+(h.candidate||'')+' · '+h.note;details.append(p)}box.append(details)}
 box.append(note,...buttons,message);
 }catch(e){box.textContent=e.message}
}
const comparisonLayer=L.geoJSON(null,{pane:'comparison',renderer:comparisonRenderer,style:f=>({color:comparisonColors[f.properties.status]||'#94a3b8',weight:3,fillOpacity:.22,bubblingMouseEvents:false}),onEachFeature:(f,l)=>{
 l.bindPopup(()=>{const box=document.createElement('div'),p=f.properties;
 const h=document.createElement('strong');h.textContent='Группа контуров · '+p.status+' · '+(p.cadastreMode==='cadastre_import'?'снимок оператора':'НСПД');box.append(h);
 for(const s of p.sources){const line=document.createElement('p');line.textContent=s.source+' · '+(s.id||'без идентификатора');box.append(line)}
 for(const c of p.candidates){const line=document.createElement('p');line.textContent='Кандидат ЕГРН '+c.id+' · IoU '+Math.round(c.iou*100)+'%'+(p.cadastreMode==='cadastre_import'?' · снимок оператора '+(c.evidence[0]?.cadastre?.snapshot?.date||''):'');box.append(line)}
 const note=document.createElement('p');note.textContent='Это результат сравнения загруженных данных, не кадастровая привязка.';box.append(note);const controls=document.createElement('div');registryControls(f,controls);box.append(controls);return box});
}}).addTo(map);
function invalidateComparison(){cancelEdit();comparison=null;comparisonLayer.clearLayers();$('comparisonStatus').textContent='Нужно выполнить сравнение.';$('comparisonExport').disabled=true}
$('comparison').onclick=()=>{
 try{
  if(map.getZoom()<16)throw Error('Приблизьте карту до z16 или выше.');
  const result=batchBuildings([...stored.values()],bbox(),$('cadastreMode').value);comparison=result;
  comparisonLayer.clearLayers();comparisonLayer.addData(result);comparisonLayer.bringToFront();
  const counts={};for(const f of result.features)counts[f.properties.status]=(counts[f.properties.status]||0)+1;
  $('comparisonStatus').textContent='Групп: '+result.features.length+'; пар OSM/Overture: '+result.metadata.paired+'; сильных кандидатов: '+(counts.strong_candidate||0)+'; неоднозначных: '+(counts.ambiguous||0)+'; слабых: '+(counts.weak_candidate||0)+'; без пересечения: '+(counts.no_overlap||0)+'; без данных ЕГРН: '+(counts.no_cadastre_loaded||0)+'; лимит: '+(counts.limit||0)+'; пропусков: '+result.metadata.skipped+'. Только загруженные векторы.';
  $('comparisonExport').disabled=!result.features.length;
 }catch(e){invalidateComparison();$('comparisonStatus').textContent=e.message}
};
$('comparisonExport').onclick=()=>{
 if(!comparison)return;
 const url=URL.createObjectURL(new Blob([JSON.stringify(comparison)],{type:'application/geo+json'})),a=document.createElement('a');a.href=url;a.download='building-comparison.geojson';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
const stored=new Map();
function add(features){if(features.length)invalidateComparison();for(const f of features){const k=key(f);if(stored.has(k))continue;vectors.addData(f);stored.set(k,f)}$('count').textContent='Векторных объектов: '+stored.size}
function bbox(){const b=map.getBounds();const a=[b.getWest(),b.getSouth(),b.getEast(),b.getNorth()];if(!validBounds(a))throw Error('Область пересекает 180° или выходит за допустимый диапазон. Сместите карту.');return a}
let controller=null;
function abort(){controller?.abort();controller=null}
$('cancel').onclick=()=>{abort();stopOverture();overtureStatus('Загрузка остановлена.');status('Запрос отменён. Уже полученные объекты сохранены.')};
$('clear').onclick=()=>{abort();stopOverture();$('overture').checked=false;scheduleOverture();stored.clear();vectors.clearLayers();invalidateComparison();$('count').textContent='Векторных объектов: 0';status('Векторные данные очищены.')};
function describeError(e){
 const id=e.requestId?' Запрос: '+e.requestId+'.':'';
 const retry=e.retryAfter?' Повторите после: '+e.retryAfter+'.':'';
 const saved=' Уже загруженные данные сохранены.';
 if(e.code===401||e.code===403)return 'Доступ к НСПД запрещён ('+e.code+'). Проверьте права доступа у поставщика.'+id+saved;
 if(e.code===429)return 'НСПД ограничил частоту запросов. Шлюз не повторял запрос автоматически.'+retry+id+saved;
 if(e.code===503)return (e.message||'НСПД временно недоступен.')+retry+id+saved;
 if(e.code===504||e.errorCode==='ETIMEDOUT'||e.errorCode==='TIMEOUT')return 'Истекло время ожидания ответа НСПД. Попробуйте позже.'+id+saved;
 if(e.code>=500)return (e.message||'Шлюз не получил корректный ответ от НСПД.')+id+saved;
 if(e.code>=400)return (e.message||'НСПД отклонил запрос ('+e.code+').')+id+saved;
 if(e.name==='SyntaxError')return 'НСПД вернул данные в неизвестном формате.'+id+saved;
 if(e.name==='TypeError')return 'Не удалось соединиться со шлюзом НСПД. Проверьте адрес шлюза, HTTPS и доступность сети.'+id+saved;
 return (e.message||'Неизвестная ошибка запроса.')+id+saved;
}
async function run(fn,source='nspd'){abort();const c=new AbortController();controller=c;try{await fn(c.signal)}catch(e){if(!c.signal.aborted)status(source==='nspd'?describeError(e):source+': '+(e.message||'Ошибка запроса')+'. Уже загруженные данные сохранены.')}finally{if(controller===c)controller=null}}
async function json(url,signal,options={}){
 const r=await fetch(url,{...options,signal,credentials:'omit',headers:{Accept:'application/json',...options.headers}});
 const requestId=r.headers.get('X-Request-Id');let data=null;
 try{data=await r.json()}catch{}
 if(!r.ok){const e=Error(typeof data?.message==='string'?data.message:'HTTP '+r.status);e.code=r.status;e.retryAfter=r.headers.get('Retry-After');e.requestId=data?.requestId||requestId;e.errorCode=data?.errorCode;e.upstreamStatus=data?.upstreamStatus;throw e}
 if(data===null)throw Object.assign(Error('Источник вернул некорректный JSON.'),{requestId});
 return data;
}
function delay(ms,signal){return new Promise((resolve,reject)=>{if(signal.aborted)return reject(new DOMException('Aborted','AbortError'));const t=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve()},ms);function cancel(){clearTimeout(t);reject(new DOMException('Aborted','AbortError'))}signal.addEventListener('abort',cancel,{once:true})})}
$('search').onsubmit=e=>{e.preventDefault();const q=$('query').value.trim();const m=q.match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);if(m){const [a,b]=m.slice(1).map(Number);if(Math.abs(a)>85||Math.abs(b)>180)return status('Недопустимые координаты.');map.setView([a,b],17);return status('Переход к координатам.')}run(async signal=>{status('Поиск НСПД…');const body=await json(params(root+'/api/geoportal/v2/search/geoportal',{thematicSearchId:1,query:q}),signal);const result=extractFeatures(body);add(result.features);if(result.features.length){const group=L.geoJSON(featureCollection(result.features));map.fitBounds(group.getBounds(),{maxZoom:18,padding:[30,30]})}status('НСПД: '+result.features.length+' с геометрией, '+result.omitted+' пропущено. Полнота не подтверждена.')})};
$('area').onclick=()=>run(async signal=>{
 if(map.getZoom()<16)throw Error('Приблизьте карту до z16 или выше.');
 const bounds=bbox(), categories=catalog.filter(d=>d.category&&raster.get(d.id).input.checked);
 if(!categories.length)throw Error('Включите хотя бы один слой объектов ЕГРН.');
 let requests=0,total=0,omitted=0,uncertain=0;
 for(const d of categories){const queue=[{bounds,depth:0}];while(queue.length){
 if(++requests>20){status('Достигнут бюджет 20 запросов. Данные частичные; уменьшите область.');return}
 const item=queue.shift();status('НСПД · '+d.name+' · запрос '+requests+' · объектов '+total);if(requests>1)await delay(1100,signal);
 let data;try{data=await json(root+'/api/geoportal/v1/intersects?typeIntersect=fullObject',signal,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(nspdBody(item.bounds,d.category))})}catch(e){if([413,422].includes(e.code)&&item.depth<3){queue.unshift(...splitBounds(item.bounds).map(bounds=>({bounds,depth:item.depth+1})));continue}throw e}
 const r=extractFeatures(data);for(const f of r.features)f.properties._category=d.category;add(r.features);total+=r.features.length;omitted+=r.omitted;
 const limited=!!(data.exceededTransferLimit||data.data?.exceededTransferLimit||data.truncated||data.data?.truncated);
 if(limited&&item.depth<3)queue.unshift(...splitBounds(item.bounds).map(bounds=>({bounds,depth:item.depth+1})));else if(limited)uncertain++;
 }}
 status('НСПД: получено '+total+' записей до дедупликации; без геометрии/ошибочных '+omitted+'; ограниченных областей '+uncertain+'. Серверная полнота не подтверждена.');
});
$('overtureFull').onclick=()=>run(async signal=>{
 if(root===direct)throw Error('Подключите шлюз с полным индексом Overture.');
 if(map.getZoom()<16)throw Error('Приблизьте карту до z16 или выше.');
 status('Overture: загрузка полных контуров…');
 const data=await json(params(root+'/api/overture/buildings',{bbox:bbox().join(',')}),signal);
 if(data.type!=='FeatureCollection'||typeof data.release!=='string')throw Error('Неизвестный ответ индекса Overture.');
 const r=extractFeatures(data,4326,'overture');
 const features=r.features.filter(f=>f.properties._geometry==='full_geoparquet'&&f.properties._release===data.release&&isFactualBuilding(f));
 add(features);status('Overture '+data.release+': '+features.length+' полных контуров; '+(r.rawCount-features.length)+' пропущено.');
},'Overture GeoParquet');
$('osm').onclick=()=>run(async signal=>{
 if(map.getZoom()<15)throw Error('Приблизьте карту до z15 или выше.');const [w,s,e,n]=bbox();if((e-w)*(n-s)>.035)throw Error('Уменьшите область запроса.');
 status('OSM Overpass: загрузка зданий…');const b=[s,w,n,e].join(','),q='[out:json][timeout:25];(way["building"]('+b+');relation["building"]('+b+');way["building:part"]('+b+');relation["building:part"]('+b+'););out body;>;out skel qt;';
 const data=await json('https://overpass-api.de/api/interpreter',signal,{method:'POST',body:new URLSearchParams({data:q})});if(!Array.isArray(data.elements))throw Error('Неизвестный ответ Overpass');if(typeof window.osmtogeojson!=='function')throw Error('Библиотека OSM недоступна');const geo=window.osmtogeojson(data);const r=extractFeatures(geo,4326,'osm');add(r.features.filter(f=>f.geometry.type==='Polygon'||f.geometry.type==='MultiPolygon'));status('OSM: '+r.features.length+' объектов до фильтрации. '+(data.remark?'Частичный ответ: '+data.remark:'Только объекты, внесённые в OSM.'));
},'OSM Overpass');
$('wfs').onsubmit=e=>{e.preventDefault();run(async signal=>{
 if(map.getZoom()<14)throw Error('Приблизьте карту до z14 или выше.');const url=new URL($('wfsUrl').value);if(url.protocol!=='https:'||url.username||url.password)throw Error('Требуется HTTPS URL без пароля.');const type=$('wfsType').value.trim(),bounds=bbox(),seen=new Set();let page=0,offset=0;
 for(;page<20;page++){status('WFS: страница '+(page+1));const data=await json(params(url,{service:'WFS',version:'2.0.0',request:'GetFeature',typeNames:type,srsName:'urn:ogc:def:crs:OGC::CRS84',bbox:bounds.join(',')+',urn:ogc:def:crs:OGC::CRS84',outputFormat:'application/json',count:500,startIndex:offset}),signal);const r=extractFeatures(data,4326,'wfs');let fresh=0;for(const f of r.features){f.properties._dataset=url.origin+url.pathname+':'+type;const k=JSON.stringify([f.properties._dataset,key(f)]);if(!seen.has(k)){seen.add(k);fresh++}}add(r.features);offset+=r.rawCount;if(r.rawCount===0||(Number.isFinite(Number(data.numberMatched))&&offset>=Number(data.numberMatched))){status('WFS: '+offset+' записей; доступные геометрии добавлены.');return}if(!fresh)throw Error('WFS повторяет страницу. Пагинация не подтверждена.');if(r.rawCount<500&&data.numberMatched==null){status('WFS: '+offset+' записей; полнота не подтверждена.');return}await delay(600,signal)}
 status('WFS: лимит 20 страниц; данные частичные.');
})};
let infoController=null;
async function queryCadastreAt(latlng,explicit=false){
 if(map.getZoom()<15){if(explicit)status('Для проверки НСПД приблизьте карту до z15.');return}infoController?.abort();const c=new AbortController();infoController=c;
 const active=[...raster.values()].filter(x=>x.input.checked&&x.def.category);if(!active.length){if(explicit)status('Включите хотя бы один слой НСПД для проверки точки.');return}
 const s=map.getSize(),b=map.getBounds(),bounds=[...project([b.getWest(),b.getSouth()]),...project([b.getEast(),b.getNorth()])],p=map.latLngToContainerPoint(latlng);
 const box=document.createElement('div');box.textContent='НСПД: запрос сведений…';const pop=L.popup().setLatLng(latlng).setContent(box).openOn(map);
 try{for(const {def} of active){const result=extractFeatures(await json(wmsInfo(wms(def.id),def.id,bounds,s.x,s.y,Math.max(0,Math.min(s.x-1,Math.floor(p.x))),Math.max(0,Math.min(s.y-1,Math.floor(p.y)))),c.signal));if(c.signal.aborted)return;const title=document.createElement('strong');title.textContent=def.name+': '+result.features.length;box.append(document.createElement('hr'),title);result.features.forEach(f=>box.append(popup(f)));}box.firstChild.textContent='Сведения НСПД по точке, не подтверждение связи с выбранным зданием. Пустой ответ не доказывает отсутствие записи.';pop.update()}catch(err){if(!c.signal.aborted){box.textContent='Сведения недоступны: '+describeError(err);pop.update()}}
}
map.on('click',e=>{if(!geometryEdit)queryCadastreAt(e.latlng)});
$('cadastreMode').onchange=()=>{invalidateComparison();map.closePopup();status('Источник сравнения: '+($('cadastreMode').value==='nspd'?'живые данные НСПД':'предоставленный оператором снимок'))};
$('cadastreSnapshot').onsubmit=async e=>{e.preventDefault();const f=$('cadastreFile').files[0];if(!f)return;try{if(f.size>25*1024*1024)throw Error('Файл больше 25 МБ');if(!crypto.subtle)throw Error('Требуется HTTPS/localhost для SHA-256');const raw=await f.arrayBuffer();const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),x=>x.toString(16).padStart(2,'0')).join('');const r=importCadastreSnapshot(JSON.parse(new TextDecoder().decode(raw)),{label:$('cadastreLabel').value,date:$('cadastreDate').value,sha256});for(const [k,v] of stored)if(v.properties?._source==='cadastre_import')stored.delete(k);vectors.clearLayers();for(const v of stored.values())vectors.addData(v);$('cadastreMode').value='cadastre_import';add(r.features);map.fitBounds(L.geoJSON(featureCollection(r.features)).getBounds(),{maxZoom:18});status('Кадастровый снимок оператора: '+r.features.length+' зданий; пропущено '+r.omitted+'. Живой НСПД не проверен. SHA-256 '+sha256);}catch(err){status('Кадастровый снимок: '+err.message)}};
$('file').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{if(f.size>25*1024*1024)throw Error('Файл больше 25 МБ');let data=JSON.parse(await f.text());if(data.type==='Feature')data=featureCollection([data]);const r=extractFeatures(data,4326,'import');add(r.features);if(r.features.length)map.fitBounds(L.geoJSON(featureCollection(r.features)).getBounds(),{maxZoom:18});status('Импорт: '+r.features.length+' объектов; пропущено '+r.omitted)}catch(err){status('Импорт: '+err.message)}finally{e.target.value=''}};
$('export').onclick=()=>{if(!stored.size)return status('Нет векторных объектов для экспорта. WMS — изображения.');const blob=new Blob([JSON.stringify(featureCollection([...stored.values()]),null,2)],{type:'application/geo+json'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='cadastre-map.geojson';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
$('locate').onclick=()=>map.locate({setView:true,maxZoom:18});map.on('locationerror',e=>status(e.message));
$('toggle').onclick=()=>{$('panel').hidden=!$('panel').hidden;$('toggle').setAttribute('aria-expanded',String(!$('panel').hidden));map.invalidateSize()};
function update(){const c=map.getCenter();$('coords').textContent=c.lat.toFixed(6)+', '+c.lng.toFixed(6)+' · z'+map.getZoom();history.replaceState(null,'','#'+new URLSearchParams({lat:c.lat.toFixed(6),lon:c.lng.toFixed(6),z:map.getZoom()}));if(map.getZoom()<12)raster.forEach(v=>{if(v.input.checked)v.state.textContent='z ≥ 12'})}map.on('moveend',update);update();scheduleOverture();
$('share').onclick=async()=>{try{await navigator.clipboard.writeText(location.href);status('Ссылка скопирована.')}catch{status(location.href)}};
