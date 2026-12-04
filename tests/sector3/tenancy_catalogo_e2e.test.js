// Matrix E2E current datos_tenant only. Real tools/services, LLM stub emits calls;
// no executor overrides or RBAC changes. Synthetic A/B/owner, private roots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const DIR=fs.mkdtempSync(path.join(os.tmpdir(),'tenant-catalog-'));
process.env.DAVIS_DATA_DIR=DIR;
const { consultarFerralithEnAmbito }=await import('../../src/core/ferralithAgent.js');
const { CLASIFICACION_HERRAMIENTAS }=await import('../../src/services/rbacService.js');
const allow=[...CLASIFICACION_HERRAMIENTAS.datos_tenant];
const controlUso={autorizar:()=>({permitido:true})};
async function tool(tid,name,args={},inspect=null) {
 const cap=[];let n=0;
 const chatCompletion=async(p)=>{cap.push(JSON.stringify(p));n++;return {model:'stub',message:n===1?{role:'assistant',content:'',tool_calls:[{id:'x'+name,function:{name,arguments:args}}]}:{role:'assistant',content:'1,2,3'}};};
 await consultarFerralithEnAmbito('usa la herramienta solicitada',[],{tenantId:tid,controlUso,rolDeTenant:()=> 'usuario',permitidasUsuario:allow,chatCompletion,chatId:'same-chat'});
 if(inspect) inspect(cap.map(c=>JSON.parse(c)));
 const calls=cap.map(c=>JSON.parse(c).messages||[]).flat().filter(m=>m.role==='tool');
 assert.ok(calls.length>=1,'tool real produjo resultado '+name);
 return calls.map(m=>m.content||'').join('\n');
}
const families=[
 {file:'brain_memory.json',create:'guardar_memoria',args:m=>({sujeto:m,dato:m}),read:'listar_memorias',deletes:[['olvidar_memoria',m=>({criterio:m})]], extras:[['buscar_memoria',m=>({consulta:m})],['buscar_recuerdo_semantico',m=>({consulta:m})]]},
 {file:'contactos.json',create:'registrar_contacto',args:m=>({nombre:m,telefono:'+34600000001'}),read:'listar_contactos',extras:[['buscar_contacto',m=>({criterio:m})]]},
 {file:'habitos.json',create:'registrar_habito',args:m=>({nombre:m}),read:'listar_habitos',extras:[['marcar_habito',m=>({criterio:m})]]},
 {file:'compra.json',create:'anadir_compra',args:m=>({items:[m]}),read:'listar_compra',extras:[['tachar_compra',m=>({criterio:m})]],deletes:[['vaciar_compra',()=>({})]]},
 {file:'ideas.json',create:'anotar_idea',args:m=>({titulo:m,detalle:m}),read:'listar_ideas'},
 {file:'menus.json',create:'poner_menu',args:m=>({dia:'lunes',comida:m,cena:m}),read:'ver_menu'},
 {file:'quedadas.json',create:'crear_quedada',args:m=>({titulo:m,fecha:'2027-01-01',hora:'20:00',lugar:m,participantes:[m]}),read:'listar_quedadas'},
 {file:'entregas.json',create:'registrar_entrega',args:m=>({titulo:m,fecha:'2027-01-01',tipo:'entrega'}),read:'listar_entregas',deletes:[['eliminar_entrega',m=>({criterio:m})]]},
 {file:'fechas_senaladas.json',create:'registrar_fecha_senalada',args:m=>({nombre:m,dia:1,mes:1}),read:'listar_fechas_senaladas',deletes:[['eliminar_fecha_senalada',m=>({criterio:m})]]},
 {file:'procedural_memory.json',create:'guardar_regla_procedural',args:m=>({regla:'Preferencia operativa '+m}),read:'listar_reglas_procedurales',deletes:[['eliminar_regla_procedural',m=>({criterio:m})]]}
];
const readonlyTenant=[
 'consultar_rutinas_aprendidas',
 'conectar_google',
 'listar_calendarios',
 'consultar_eventos',
 'buscar_huecos_libres',
 'crear_evento',
 'modificar_evento',
 'cancelar_evento',
 'configurar_ficha_comercio',
 'consultar_ficha_comercio'
];
for(const f of families) test('E2E A/B/owner '+f.file+': alta/lectura/operaciones y borrado disponibles no mezclan',async()=>{
 const markerA='marca-a-'+f.file.split('.')[0],markerB='marca-b-'+f.file.split('.')[0],markerO='marca-owner-'+f.file.split('.')[0];
 for(const [tid,m]of [['propietario',markerO],['sint-b',markerB],['sint-a',markerA]]){
  fs.mkdirSync(tid==='propietario'?DIR:path.join(DIR,'tenants',tid),{recursive:true});
  await tool(tid,f.create,f.args(m));
 }
 const aFile=path.join(DIR,'tenants','sint-a',f.file),bFile=path.join(DIR,'tenants','sint-b',f.file),oFile=path.join(DIR,f.file);
 assert.ok(fs.existsSync(aFile),'escribe archivo A real'); assert.ok(fs.readFileSync(aFile,'utf8').includes(markerA));
 const bBefore=fs.readFileSync(bFile,'utf8'),oBefore=fs.readFileSync(oFile,'utf8');
 const own=await tool('sint-a',f.read);assert.ok(own.includes(markerA),'lectura no vacua');assert.ok(!own.includes(markerB)&&!own.includes(markerO),'no lee ajenos');
 for(const [name,args] of f.extras||[]) {const r=await tool('sint-a',name,args(markerA));assert.ok(!r.includes(markerB)&&!r.includes(markerO),name);}
 for(const [name,args] of f.deletes||[]) await tool('sint-a',name,args(markerA));
 assert.equal(fs.readFileSync(bFile,'utf8'),bBefore,'B intacto');assert.equal(fs.readFileSync(oFile,'utf8'),oBefore,'owner intacto');
 if(f.deletes?.length) assert.ok(!fs.readFileSync(aFile,'utf8').includes(markerA),'borra A realmente');
});
test('matriz cubre cada herramienta datos_tenant exactamente en familia o extra',()=>{
 const covered=[...families.flatMap(f=>[f.create,f.read,...(f.extras||[]).map(x=>x[0]),...(f.deletes||[]).map(x=>x[0])]),...readonlyTenant];
 assert.deepEqual([...new Set(covered)].sort(),[...allow].sort());
});
test('rutinas datos_tenant: consultar_rutinas_aprendidas del tenant A no lee rutinas del propietario',async()=>{
 fs.mkdirSync(path.join(DIR,'tenants','sint-a'),{recursive:true});
 fs.writeFileSync(path.join(DIR,'routines_activity.json'),JSON.stringify({rutinas:[{tenantId:'propietario',diaSemana:1,franjaHoraria:'08-10',intencion:'secreto_owner_rutina',herramienta:'secreto_owner_tool',conteo:5,ultimaVez:'2026-01-01T08:00:00Z'}]}),'utf8');
 const r=await tool('sint-a','consultar_rutinas_aprendidas',{});
 assert.ok(!r.includes('secreto_owner_rutina')&&!r.includes('secreto_owner_tool'),'tenant A no lee rutinas del owner');
});

test('memoria E2E read/write/delete con SQLite OWNER real registrado por defecto: A no lee ni modifica owner',async()=>{
 const { registrarStoreMemoriasPorDefecto }=await import('../../src/services/memoryService.js');
 const { registrarFuenteMemoriasPorDefecto }=await import('../../src/services/semanticMemoryService.js');
 const { default: Database }=await import('better-sqlite3');
 const { ejecutarMigraciones }=await import('../../src/adapters/outbound/persistence/sqlite/migraciones.js');
 const { crearSqliteMemoryStore }=await import('../../src/adapters/outbound/persistence/sqlite/sqliteMemoryStore.js');
 const db=new Database(':memory:');ejecutarMigraciones(db);
 const owner=crearSqliteMemoryStore(db);
 owner.guardar([{id:'owner-rw',sujeto:'tesoro-rw',dato:'SECRETO-SQLITE-OWNER-RW',categoria:'general',tags:[],fechaRegistro:'2026-01-01'}]);
 const antes=JSON.stringify(owner.leer());registrarStoreMemoriasPorDefecto(owner);
 registrarFuenteMemoriasPorDefecto({leerMemorias:()=>owner.leer(),firma:()=> 'owner-real-rw'});
 try {
  await tool('sint-a','guardar_memoria',{sujeto:'solo-a-sqlite',dato:'DATO-SOLO-A-SQLITE'});
  assert.equal(JSON.stringify(owner.leer()),antes,'crear no escribe owner SQLite');
  for(const [h,args]of [['listar_memorias',{}],['buscar_memoria',{consulta:'solo-a-sqlite'}],['buscar_recuerdo_semantico',{consulta:'solo-a-sqlite'}]]) {
   const r=await tool('sint-a',h,args);assert.ok(!r.includes('SECRETO-SQLITE-OWNER-RW'),h);
  }
  await tool('sint-a','olvidar_memoria',{criterio:'solo-a-sqlite'});
  assert.ok(!fs.readFileSync(path.join(DIR,'tenants','sint-a','brain_memory.json'),'utf8').includes('DATO-SOLO-A-SQLITE'),'borra A realmente');
  assert.equal(JSON.stringify(owner.leer()),antes,'borrar A no modifica owner SQLite');
 }finally{registrarStoreMemoriasPorDefecto(null);registrarFuenteMemoriasPorDefecto(null);db.close();}
});

test('sin_estado: 4 herramientas reales por agente, fuentes publicas simuladas SOLO en transporte, sin red ni callbacks privados',async()=>{
 const {default:Parser}=await import('rss-parser');const {default:https}=await import('node:https');const {EventEmitter}=await import('node:events');
 const parse=Parser.prototype.parseURL,fetchAnterior=globalThis.fetch,request=https.request;
 let rss=0,http=0;
 Parser.prototype.parseURL=async()=>{rss++;return {items:[{title:'PUBLICO titular deportivo regional',contentSnippet:'PUBLICO marcador de datos de prueba',link:'https://example.com/publico',pubDate:new Date().toISOString()}]};};
 globalThis.fetch=async()=>({status:200});
 https.request=(url)=>{
  assert.equal(new URL(url).hostname,'priceradars.com');http++;
  const req=new EventEmitter();req.destroy=(e)=>{if(e)req.emit('error',e);};req.end=()=>process.nextTick(()=>{
   const res=new EventEmitter();res.statusCode=200;res.headers={};res.resume=()=>{};req.emit('response',res);
   res.emit('data',Buffer.from(JSON.stringify({products:[{name:'public-product-test',lowestPrice:1200,currency:'EUR',inStock:true,deeplink:'https://example.com/public-product-test'}],totalCount:1})));res.emit('end');
  });return req;
 };
 try {
  // No se cambian clases ni ejecutores. Lista del agente se limita a clases aptas actuales.
  const oldAllow=[...allow];allow.push(...CLASIFICACION_HERRAMIENTAS.sin_estado);
  try {
   const noticias=await tool('sint-a','obtener_noticias_actuales',{categoria:'deportes'});assert.match(noticias,/PUBLICO/);
   const deportes=await tool('sint-a','resumen_deportivo',{limite:1},cap=>assert.ok(cap.some(p=>(p.messages||[]).some(m=>m.role==='user'&&m.content.includes('PUBLICO titular deportivo regional'))),'LLM secundario recibe fuente publica real'));assert.ok(!deportes.includes('no han devuelto titulares'),'fuente real devuelve titulares y activa resumen secundario');assert.match(deportes,/1,2,3/);assert.ok(rss>=2,'RSS real consumido por las dos herramientas');
   const compra=await tool('sint-a','buscar_producto',{consulta:'public-product-test'});assert.match(compra,/public-product-test/);assert.equal(http,1);
   const depurar=await tool('sint-a','guiar_depuracion',{fallo:'PUBLICO error de sintaxis',contexto:'PUBLICO codigo de prueba'},cap=>assert.ok(cap.some(p=>(p.messages||[]).some(m=>m.role==='user'&&m.content.includes('Fallo: PUBLICO error de sintaxis'))),'LLM secundario recibe solo argumentos de usuario'));assert.match(depurar,/1,2,3/);
  }finally{allow.splice(0,allow.length,...oldAllow);}
 }finally{Parser.prototype.parseURL=parse;globalThis.fetch=fetchAnterior;https.request=request;}
});
