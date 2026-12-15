import {createInterface} from "node:readline";
import {randomUUID} from "node:crypto";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {mkdirSync,realpathSync} from "node:fs";
import {realpath,stat} from "node:fs/promises";

// Fase 2 — fachada de persistencia nativa (slice 2: run ledger, procedencia,
// autoridad de runtime y aislamiento canónico).
// Fail-closed de BD: exige FACTORY_STATE_DIR EXPLÍCITO, canónico (sin
// symlinks) y SIN solapamiento con el estado activo de la fábrica, en
// cualquier dirección, comparando rutas reales (realpath), no textuales.
// Autoridad: el proyecto de una tarea es el directorio real del proceso
// (runtime), nunca un argumento del modelo. Procedencia: todo contenido
// proporcionado por el modelo se persiste como "declarado"; solo los
// registros generados por el runtime (IDs, tiempos, estados de ronda)
// llevan provenance "runtime". Ninguna operación de este ledger autoriza
// escritura, shell, cancelación de procesos ni certificación.
// Misión III §1: estado nativo unificado (FACTORY_NATIVE_STATE_DIR > FACTORY_STATE_DIR).
import {resolveNativeStateDir} from "./state-dir.mjs";
import {applyProjectProfileAssignments,effectiveProjectProfile} from "./project-activation.mjs";
const _nativeState=resolveNativeStateDir()!;
const explicitStateDir=_nativeState.dir;
const explicitReal=_nativeState.dir;
const {createWorkThread,getWorkThreadSnapshot,listWorkThreadHistory,addWorkMessage,createExecutionRecords,getExecutionSnapshot,getFactoryDatabase,updateExecutionRun,updateExecutionAgent,addExecutionEvent,markUnfinishedExecutionsInterrupted,recoverMetricsOnlySummaries,listAssignments,listFavoriteModels}=await import("../../control-center/src/api/database.js");
const {redactSecrets}=await import("../../control-center/src/api/redaction.js");
const {createHandoffId,prepareHandoffOutput,createHandoffDescriptor}=await import("../../control-center/src/api/orchestration.js");
const {historicalPermissionInventory}=await import("../../control-center/src/api/auditor-registry.js");
const {readSandboxGrants}=await import("./sandbox.mjs");
const {roleCappedPermissionProfile}=await import("../../control-center/src/api/opencode-permissions.js");

const SPECIALISTS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
const RUN_FINISH=new Set(["succeeded","failed"]);
const MAX_CONTENT=30000,MAX_OBJECTIVE=20000,MAX_SOURCE=200,MAX_INSTRUCTIONS=20000,MAX_AREA=100,MAX_KIND=64,MAX_EVENT=12000,MESSAGES_RETURNED=40,MESSAGE_CHARS_RETURNED=4000,EVENTS_RETURNED=50,EVENT_CHARS_RETURNED=4000;
const DECLARED_NOTE="[declarado por el modelo — no verificado por el runtime]";

const defs=[
 {name:"ledger_status",description:"Estado del ledger de persistencia nativa (experimental, aislado).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"create_task",description:"Crea una tarea persistente para el proyecto de esta sesión (autoridad del runtime, no del argumento).",inputSchema:{type:"object",properties:{objective:{type:"string",minLength:1,maxLength:20000},projectPath:{type:"string",minLength:1,maxLength:4096}},required:["objective"],additionalProperties:false}},
 {name:"get_task",description:"Consulta una tarea persistente con mensajes recientes y su procedencia.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64}},required:["threadId"],additionalProperties:false}},
 {name:"list_threads",description:"Lista hasta 100 tareas persistidas, la más reciente primero.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"record_specialist_report",description:"Persiste el informe DECLARADO de un especialista real (lista cerrada). No es hecho certificado.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},engine:{type:"string",enum:["opencode","claude"]},modelId:{type:"string",minLength:1,maxLength:128},content:{type:"string",minLength:1,maxLength:30000}},required:["threadId","agentId","content"],additionalProperties:false}},
 {name:"record_evidence",description:"Persiste evidencia DECLARADA con fuente y redacción. No equivale a recibo auténtico del runtime.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},source:{type:"string",minLength:1,maxLength:200},content:{type:"string",minLength:1,maxLength:30000}},required:["threadId","source","content"],additionalProperties:false}},
 {name:"start_run",description:"Registra una ronda de consulta (run ledger) con roster de especialistas reales. El runId lo genera el runtime.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},roster:{type:"array",items:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},minItems:1,maxItems:7},instructions:{type:"string",minLength:1,maxLength:20000}},required:["threadId","roster"],additionalProperties:false}},
 {name:"get_run",description:"Consulta el snapshot de una ronda: agentes, estados y eventos con procedencia.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"record_run_evidence",description:"Adjunta evidencia DECLARADA a una ronda activa (evento de ejecución con redacción).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},area:{type:"string",minLength:1,maxLength:100},kind:{type:"string",minLength:1,maxLength:64},message:{type:"string",minLength:1,maxLength:12000},agentRunId:{type:"string",minLength:1,maxLength:64}},required:["runId","area","kind","message"],additionalProperties:false}},
 {name:"cancel_run",description:"Marca una ronda activa como cancelada (registro del runtime).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"finish_run",description:"Cierra una ronda activa con estado de turnos succeeded o failed (registro del runtime). objectiveStatus/testsStatus (opcionales) declaran el resultado funcional: achieved/not-achieved/unknown y passed/failed/unknown; declarar objetivo no conseguido o pruebas fallidas impide cerrar succeeded. Nunca otorga certificación.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},status:{type:"string",enum:["succeeded","failed"]},note:{type:"string",minLength:1,maxLength:12000},objectiveStatus:{type:"string",enum:["achieved","not-achieved","unknown"]},testsStatus:{type:"string",enum:["passed","failed","unknown"]}},required:["runId","status"],additionalProperties:false}},
 {name:"recover_state",description:"Recuperación de arranque: marca ejecuciones interrumpidas y recupera resúmenes de métricas.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"record_handoff",description:"Registra un handoff con descriptor original e integridad SHA-256 (contenido declarado por el modelo, integridad verificada por el runtime).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},toAgent:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},content:{type:"string",minLength:1,maxLength:30000}},required:["runId","agentId","toAgent","content"],additionalProperties:false}},
 {name:"verify_integrity",description:"Integridad de la BD aislada: PRAGMA quick_check y foreign_key_check (procedencia runtime).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"get_usage",description:"Uso consolidado de una tarea por modalidad (real/controlada/simulada/desconocida) desde eventos usage-tokens, reconciliado con las reservas FAMR sin doble conteo (procedencia runtime).",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64}},required:["threadId"],additionalProperties:false}},
 {name:"list_grants",description:"Inventario histórico de decisiones de permiso del registro del Auditor (solo lectura; los cambios de grants son humanos).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"get_model_config",description:"Configuración de modelos de solo lectura: favoritos, asignaciones y modelo efectivo por especialista. Los cambios SOLO por CLI humana (native/models.py).",inputSchema:{type:"object",properties:{},additionalProperties:false}}
];

function text(v:unknown,max:number):string{
 if(typeof v!=="string"||!v.trim()||v.length>max)throw Error("Argumento de texto inválido o vacío");
 return v;
}
function threadIdOf(v:unknown):string{return text(v,64);}
async function sessionProjectRoot():Promise<string>{
 const absolute=resolve(process.cwd());
 const canonical=await realpath(absolute).catch(()=>null);
 if(!canonical)throw Error("El directorio de la sesión no es legible (fail-closed).");
 const info=await stat(canonical);
 if(!info.isDirectory())throw Error("El directorio de la sesión no es un directorio real.");
 return canonical;
}
async function authorizedProjectPath(v:unknown):Promise<string>{
 const canonical=await sessionProjectRoot();
 if(v===undefined||v===null)return canonical;
 const raw=text(v,4096);
 const candidate=await realpath(resolve(raw)).catch(()=>null);
 if(!candidate||candidate!==canonical)throw Error("La sesión solo puede registrar el proyecto donde corre el runtime ("+canonical+"); un argumento del modelo no es autoridad de proyecto.");
 return canonical;
}
function requireActiveThread(threadId:string){
 const snapshot=getWorkThreadSnapshot(threadId);
 if(!snapshot)throw Error("Tarea no encontrada: "+threadId);
 if(snapshot.thread.status!=="active")throw Error("La tarea no está activa: "+threadId);
 return snapshot;
}
function requireRunnableRun(runId:string){
 const snapshot=getExecutionSnapshot(runId);
 if(!snapshot)throw Error("Ronda no encontrada: "+runId);
 if(!["queued","running","waiting"].includes(snapshot.run.status))throw Error("La ronda ya está cerrada ("+snapshot.run.status+"): "+runId);
 return snapshot;
}
function boundedMessage(m:{id:string;kind:string;content:string;createdAt:string;role:string}){
 const full=m.content.length>MESSAGE_CHARS_RETURNED;
 return {id:m.id,role:m.role,kind:m.kind,createdAt:m.createdAt,truncated:full,content:full?m.content.slice(0,MESSAGE_CHARS_RETURNED)+"…":m.content};
}
function provenanceOf(kind:string):string{
 return kind==="specialist-report"||kind==="evidence"?"declared":"runtime";
}

async function call(name:unknown,a:unknown){
 if(!a||typeof a!=="object"||Array.isArray(a))throw Error("Invalid arguments");
 const args=a as Record<string,unknown>;
 if(name==="ledger_status"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  return {mode:"experimental-persistence",stateDir:explicitReal,stateSource:_nativeState.source,authorizesExecution:false,available:["work-threads","specialist-reports","evidence","redaction","run-ledger","recovery","provenance-separation"],pending:["authorizations","budgets","opencode-delegation","certification"]};
 }
 if(name==="create_task"){
  const objective=redactSecrets(text(args.objective,MAX_OBJECTIVE));
  const projectPath=await authorizedProjectPath("projectPath"in args?args.projectPath:undefined);
  const id=randomUUID();
  createWorkThread({id,projectPath,objective});
  const snapshot=getWorkThreadSnapshot(id);
  if(!snapshot)throw Error("La tarea no se pudo persistir.");
  return {threadId:id,thread:snapshot.thread,provenance:"runtime",message:"Tarea persistida en la base aislada. Esto no autoriza ejecución alguna."};
 }
 if(name==="get_task"){
  const snapshot=getWorkThreadSnapshot(threadIdOf(args.threadId));
  if(!snapshot)throw Error("Tarea no encontrada.");
  const messages=snapshot.messages.slice(-MESSAGES_RETURNED).map(m=>({...boundedMessage(m),provenance:provenanceOf(m.kind)}));
  return {thread:snapshot.thread,messageCount:snapshot.messages.length,messages,rounds:snapshot.rounds.map(r=>({runId:r.run.id,status:r.run.status,roundNumber:r.run.roundNumber,provenance:"runtime"}))};
 }
 if(name==="list_threads"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  return {threads:listWorkThreadHistory()};
 }
 if(name==="record_specialist_report"){
  const threadId=threadIdOf(args.threadId);
  const agentId=text(args.agentId,64);
  if(!SPECIALISTS.has(agentId))throw Error("Especialista no reconocido; la lista de agentes reales es cerrada.");
  requireActiveThread(threadId);
  const engine="engine"in args?text(args.engine,16):null;
  if(engine!==null&&!["opencode","claude"].includes(engine))throw Error("Motor no reconocido.");
  const modelId="modelId"in args?redactSecrets(text(args.modelId,128)):null;
  const content=redactSecrets(text(args.content,MAX_CONTENT));
  const header="[especialista "+agentId+(engine?" · "+engine+(modelId?"/"+modelId:""):"")+"] "+DECLARED_NOTE;
  const record=addWorkMessage(threadId,null,1,"assistant",header+"\n"+content,"specialist-report");
  return {messageId:record.id,createdAt:record.createdAt,provenance:"declared",note:"Informe declarado persistido con redacción. No es un hecho certificado ni una autorización."};
 }
 if(name==="record_evidence"){
  const threadId=threadIdOf(args.threadId);
  requireActiveThread(threadId);
  const source=redactSecrets(text(args.source,MAX_SOURCE));
  const content=redactSecrets(text(args.content,MAX_CONTENT));
  const record=addWorkMessage(threadId,null,1,"system","[fuente "+source+"] "+DECLARED_NOTE+"\n"+content,"evidence");
  return {messageId:record.id,createdAt:record.createdAt,provenance:"declared",note:"Evidencia declarada persistida con redacción. No es un recibo auténtico del runtime."};
 }
 if(name==="start_run"){
  const threadId=threadIdOf(args.threadId);
  const snapshot=requireActiveThread(threadId);
  if(!Array.isArray(args.roster)||!args.roster.length||args.roster.length>7)throw Error("Roster inválido.");
  const roster=args.roster.map(x=>text(x,64));
  if(new Set(roster).size!==roster.length||roster.some(x=>!SPECIALISTS.has(x)))throw Error("El roster debe contener especialistas reales sin duplicados.");
  // B10: el gestor resuelve las ASIGNACIONES AUTORIZADAS al crear la ronda.
  // El snapshot queda inmutable: cambios posteriores de preferencias no
  // alteran la identidad histórica de la ejecución. Sin asignación habilitada
  // para un especialista, la ronda NO se crea (fail-closed: sin identidad de
  // motor/modelo no existe configuración ficticia posible).
  const projectPath=await sessionProjectRoot();
  // RC7 §3: perfil efectivo del PROYECTO (plantilla model_profiles leída, jamás
  // escrita aquí) sobre las asignaciones globales. Sin activación o con
  // plantilla vacía, rigen las globales (perfil meramente declarativo).
  const overlay=applyProjectProfileAssignments(listAssignments().filter(a=>(a.engine==="opencode"||a.engine==="claude")&&a.enabled&&SPECIALISTS.has(a.agentId)) as Array<{agentId:string;engine:string;modelId:string;[k:string]:unknown}>,projectPath);
  const byAgent=new Map(overlay.assignments.map(a=>[a.agentId,a]));
  const missing=roster.filter(agentId=>!byAgent.has(agentId));
  if(missing.length)throw Error("Sin asignación autoritativa habilitada para: "+missing.join(", ")+". La ronda no se crea sin identidad de motor y modelo (fail-closed; gestiona asignaciones con la CLI o importación aprobada).");
  const resolved=roster.map(agentId=>{
   const a=byAgent.get(agentId)!;
   // P0 permisos: el snapshot persiste el perfil EFECTIVO por rol (asignación
   // autoritativa ∩ rol); consultivos/tester quedan read-only aunque la
   // asignación global sea workspace-write. Jamás se eleva sobre la asignación.
   const assignmentProfile=typeof a.permissionProfile==="string"?a.permissionProfile:"read-only";
   return {agentId,engine:a.engine,modelId:a.modelId,permissionMode:a.permissionMode,assignmentPermissionProfile:assignmentProfile,permissionProfile:roleCappedPermissionProfile(agentId,assignmentProfile)};
  });
  const instructions="instructions"in args?redactSecrets(text(args.instructions,MAX_INSTRUCTIONS)):redactSecrets(snapshot.thread.objective);
  const runId=randomUUID();
  const roundNumber=snapshot.rounds.length+1;
  const configurationSnapshot={version:1,source:overlay.applied.length?"agent_assignments+project_profile":"agent_assignments",projectProfile:overlay.profile,projectProfileApplied:overlay.applied,resolvedAt:new Date().toISOString(),assignments:resolved.map(r=>({agentId:r.agentId,engine:r.engine,modelId:r.modelId,permissionProfile:r.permissionProfile,assignmentPermissionProfile:r.assignmentPermissionProfile}))};
  createExecutionRecords(
   {id:runId,threadId,roundNumber,configurationSnapshot,continuityContext:"",projectPath,instructions,status:"running",startedAt:new Date().toISOString()},
   resolved.map(r=>({id:randomUUID(),agentId:r.agentId,engine:r.engine,modelId:r.modelId,permissionProfile:r.permissionProfile,status:"queued" as const}))
  );
  addExecutionEvent(runId,"ledger","run-started","Ronda registrada por el runtime con snapshot inmutable de asignaciones; roster: "+roster.join(", ")+" ("+resolved.map(r=>r.agentId+":"+r.engine+"/"+r.modelId).join(", ")+").");
  return {runId,roundNumber,roster,configurationSnapshot,provenance:"runtime",note:"Ronda registrada con identidad de motor/modelo resuelta de las asignaciones autoritativas (snapshot inmutable); no autoriza ejecución por sí misma."};
 }
 if(name==="get_run"){
  const snapshot=getExecutionSnapshot(threadIdOf(args.runId));
  if(!snapshot)throw Error("Ronda no encontrada.");
  const agents=snapshot.agents.map(a=>({id:a.id,agentId:a.agentId,engine:a.engine,modelId:a.modelId,permissionProfile:a.permissionProfile,status:a.status,sessionId:a.sessionId,handoffOut:a.handoffOut,provenance:"runtime"}));
  const RUNTIME_KINDS=new Set(["run-started","run-finished","run-cancelled","delegation-prepared","delegation-executed","delegation-blocked","delegation-failed","usage-tokens"]);
  const events=snapshot.events.slice(-EVENTS_RETURNED).map(e=>({id:e.id,agentRunId:e.agentRunId,createdAt:e.createdAt,area:e.area,kind:e.kind,message:e.message.length>EVENT_CHARS_RETURNED?e.message.slice(0,EVENT_CHARS_RETURNED)+"…":e.message,provenance:e.message.startsWith(DECLARED_NOTE)||e.kind==="declared-evidence"?"declared":e.kind==="handoff-observed"?"observed":RUNTIME_KINDS.has(e.kind)?"runtime":"declared"}));
  return {run:snapshot.run,agents,events};
 }
 if(name==="record_run_evidence"){
  const runId=threadIdOf(args.runId);
  const snapshot=requireRunnableRun(runId);
  const area=redactSecrets(text(args.area,MAX_AREA));
  const kind=redactSecrets(text(args.kind,MAX_KIND));
  const message=redactSecrets(text(args.message,MAX_EVENT));
  const agentRunId="agentRunId"in args?text(args.agentRunId,64):null;
  if(agentRunId&&!snapshot.agents.some(a=>a.id===agentRunId))throw Error("La evidencia no puede referenciar un agente de otra ronda.");
  // El llamador nunca elige la clase de un evento autoritativo.
  addExecutionEvent(runId,area,"declared-evidence",DECLARED_NOTE+"\n[kind solicitado: "+kind+"]\n"+message,agentRunId);
  return {runId,provenance:"declared",note:"Evidencia declarada adjuntada a la ronda con redacción."};
 }
 if(name==="cancel_run"){
  const runId=threadIdOf(args.runId);
  requireRunnableRun(runId);
  updateExecutionRun(runId,"cancelled",true);
  // P0: sin turno posterior posible, las reservas abiertas de esta ronda se
  // cierran como settled_unknown (jamás liberadas ni borradas).
  let reservationsClosedUnknown=0;
  try{reservationsClosedUnknown=Number((getFactoryDatabase().prepare("UPDATE router_budget_reservations SET state='settled_unknown',settled_at=?,consumption_json=COALESCE(consumption_json,'{\"expiredWithoutLinkedTurn\":true,\"reason\":\"reserva sin turno vinculado al cancelar la ronda; jamás liberada ni borrada\"}') WHERE thread_id=? AND state='reserved'").run(new Date().toISOString(),runId) as {changes:number}).changes);}catch{}
  addExecutionEvent(runId,"ledger","run-cancelled","Ronda cancelada por registro del runtime."+(reservationsClosedUnknown?" Reservas sin turno vinculado cerradas como settled_unknown: "+reservationsClosedUnknown+".":""));
  return {runId,status:"cancelled",reservationsClosedUnknown,provenance:"runtime"};
 }
 if(name==="finish_run"){
  const runId=threadIdOf(args.runId);
  const status=text(args.status,16);
  if(!RUN_FINISH.has(status))throw Error("Estado final inválido; usa succeeded o failed.");
  const note="note"in args?redactSecrets(text(args.note,MAX_EVENT)):null;
  // P1: turno completado ≠ objetivo conseguido ≠ pruebas superadas ≠
  // certificación. El cierre puede DECLARAR el resultado funcional; si declara
  // objetivo no conseguido o pruebas fallidas, no puede cerrar succeeded.
  const objectiveStatus=("objectiveStatus"in args&&args.objectiveStatus!==undefined)?text(args.objectiveStatus,16):"unknown";
  if(!["achieved","not-achieved","unknown"].includes(objectiveStatus))throw Error("objectiveStatus inválido; usa achieved, not-achieved o unknown.");
  const testsStatus=("testsStatus"in args&&args.testsStatus!==undefined)?text(args.testsStatus,16):"unknown";
  if(!["passed","failed","unknown"].includes(testsStatus))throw Error("testsStatus inválido; usa passed, failed o unknown.");
  if(status==="succeeded"&&(objectiveStatus==="not-achieved"||testsStatus==="failed"))
   throw Error("La ronda no puede finalizar succeeded: se declaró objetivo no conseguido (objectiveStatus="+objectiveStatus+") o pruebas fallidas (testsStatus="+testsStatus+"); cierra como failed con el resultado funcional declarado, o corrige la declaración con evidencia.");
  // Comprobar y cerrar bajo la misma transacción SQLite; el modelo no
  // puede declarar éxito de una ronda cuyos especialistas no terminaron.
  const db=getFactoryDatabase();
  let reservationsClosedUnknown=0;
  db.exec("BEGIN IMMEDIATE");
  try{
   const snapshot=requireRunnableRun(runId);
   if(status==="succeeded"&&(!snapshot.agents.length||snapshot.agents.some(a=>a.status!=="succeeded")))
    throw Error("La ronda no puede finalizar succeeded: todos los especialistas deben tener éxito registrado por el runtime.");
   updateExecutionRun(runId,status,true);
   // Resultado funcional persistido en summary_json (sin tocar el estado de
   // turno): la certificación integral jamás se otorga desde finish_run.
   try{db.prepare("UPDATE execution_runs SET summary_json=? WHERE id=?").run(JSON.stringify({objectiveStatus,testsStatus,certification:"not-granted",turnsStatus:status}),runId);}catch{}
   // P0 cierre de reservas huérfanas (p. ej. route_select standalone sin
   // turno): al terminar la ronda ya no puede ejecutarse turno alguno bajo
   // ellas; se cierran settled_unknown conservando el consumo ambiguo —
   // nunca se borran ni se liberan como si fueran cero.
   try{if(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='router_budget_reservations'").get())reservationsClosedUnknown=Number((db.prepare("UPDATE router_budget_reservations SET state='settled_unknown',settled_at=?,consumption_json=COALESCE(consumption_json,'{\"expiredWithoutLinkedTurn\":true,\"reason\":\"reserva sin turno vinculado al cerrar la ronda; jamás liberada ni borrada\"}') WHERE thread_id=? AND state='reserved'").run(new Date().toISOString(),runId) as {changes:number}).changes);}catch{}
   addExecutionEvent(runId,"ledger","run-finished","Ronda cerrada por el runtime con estado "+status+" (turnos); objetivo="+objectiveStatus+", pruebas="+testsStatus+", certificación=not-granted"+(note?" — "+note:"")+(reservationsClosedUnknown?" Reservas sin turno vinculado cerradas como settled_unknown: "+reservationsClosedUnknown+" (jamás liberadas ni borradas).":""));
   db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  return {runId,status,objectiveStatus,testsStatus,certification:"not-granted",reservationsClosedUnknown,provenance:"runtime"};
 }
 if(name==="recover_state"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  markUnfinishedExecutionsInterrupted();
  const recovered=recoverMetricsOnlySummaries();
  return {interrupted:true,metricsSummariesRecovered:recovered,provenance:"runtime"};
 }
 if(name==="record_handoff"){
  const runId=threadIdOf(args.runId);
  const agentId=text(args.agentId,64);
  const toAgent=text(args.toAgent,64);
  if(!SPECIALISTS.has(agentId)||!SPECIALISTS.has(toAgent))throw Error("Especialista no reconocido; la lista de agentes reales es cerrada.");
  const snapshot=requireRunnableRun(runId);
  const from=snapshot.agents.find(a=>a.agentId===agentId);
  if(!from)throw Error("El especialista de origen no pertenece al roster de la ronda.");
  // Identidad REAL del destinatario: debe pertenecer a la ronda autorizada y
  // el descriptor lleva su agentRunId, motor y modelo reales — nunca un
  // identificador aleatorio como sustituto de identidad auténtica.
  const to=snapshot.agents.find(a=>a.agentId===toAgent);
  if(!to)throw Error("El destinatario no pertenece al roster autorizado de la ronda; no se fabrica una identidad de destino.");
  const content=redactSecrets(text(args.content,MAX_CONTENT));
  const handoffId=createHandoffId(agentId,runId);
  const handoffOutput=prepareHandoffOutput(content,handoffId);
  const descriptor=createHandoffDescriptor(
   {agentRunId:from.id,agentId,engine:from.engine as "opencode"|"claude",modelId:from.modelId,sessionId:from.sessionId,status:from.status as "queued"|"running"|"waiting"|"succeeded"|"failed"|"cancelled"|"interrupted"|"skipped",startedAt:from.startedAt,finishedAt:from.finishedAt,handoffId,output:content,handoffOutput},
   toAgent,to.id,to.engine as "opencode"|"claude");
  updateExecutionAgent(from.id,{handoffOut:[descriptor],handoffOutput});
  addExecutionEvent(runId,"ledger","handoff-recorded","Handoff "+handoffId+" registrado con integridad SHA-256 (contenido declarado y redactado) hacia "+toAgent+" (agentRunId real de la ronda).");
  return {handoffId,sha256:handoffOutput.sha256,contentLength:handoffOutput.contentLength,truncated:handoffOutput.truncated,sourceIdentityVerified:handoffOutput.sourceIdentityVerified,contentIdVerified:descriptor.contentIdVerified,toAgentRunId:to.id,toEngine:to.engine,toModelId:to.modelId,provenance:"declared",note:"Contenido declarado por el modelo; la integridad del registro (hash, longitudes, identidad del ID) la verifica el runtime con los mecanismos originales de orchestration.ts. El hash verifica integridad del contenido, no autenticidad de las afirmaciones."};
 }
 if(name==="verify_integrity"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const db=getFactoryDatabase();
  const quick=db.prepare("PRAGMA quick_check").get() as Record<string,unknown> | undefined;
  const foreignViolations=db.prepare("PRAGMA foreign_key_check").all() as unknown[];
  return {quickCheck:quick?String(Object.values(quick)[0]??"desconocido"):"desconocido",foreignKeyViolations:foreignViolations.length,provenance:"runtime"};
 }
 if(name==="get_usage"){
  const threadId=threadIdOf(args.threadId);
  const snapshot=getWorkThreadSnapshot(threadId);
  if(!snapshot)throw Error("Tarea no encontrada.");
  const newBucket=()=>({events:0,input:0,output:0,cacheRead:0,cacheWrite:0});
  const byMode={real:newBucket(),controlled:newBucket(),simulated:newBucket()};
  const unknown={events:0,budgetTokens:0};
  let delegations=0;
  const num=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:0;
  for(const round of snapshot.rounds){
   for(const event of round.events){
    // También protege registros históricos declarados antes del namespace.
    if(event.message.startsWith(DECLARED_NOTE)||event.kind==="declared-evidence")continue;
    if(event.kind==="delegation-executed"){delegations+=1;continue;}
    // Telemetría estructurada: el mensaje ES JSON puro (sin regex sobre texto).
    if(event.kind!=="usage-tokens")continue;
    let record:Record<string,unknown>;
    try{record=JSON.parse(event.message) as Record<string,unknown>;}catch{continue;}
    const usage=record.usage&&typeof record.usage==="object"?record.usage as Record<string,unknown>:null;
    const known=record.usageKnown===true&&usage!==null&&typeof usage.input==="number"&&typeof usage.output==="number"&&Number.isSafeInteger(usage.input)&&Number.isSafeInteger(usage.output)&&(usage.input as number)>=0&&(usage.output as number)>=0;
    if(!known){unknown.events+=1;unknown.budgetTokens+=num(record.budgetTokens);continue;}
    const mode=String(record.mode??"");
    const b=mode==="real"?byMode.real:(mode==="observed-controlled"?byMode.controlled:(mode==="contract-test"||mode==="simulation"||mode==="simulated"?byMode.simulated:byMode.controlled));
    b.events+=1;b.input+=usage!.input as number;b.output+=usage!.output as number;
    b.cacheRead+=num(record.cacheReadTokens);b.cacheWrite+=num(record.cacheWriteTokens);
   }
  }
  // Reconciliación FAMR (misma BD): las reservas settled son la PROYECCIÓN
  // del mismo consumo real que los eventos usage-tokens — jamás se suman a
  // ellos (doble conteo). settled_unknown/open = presupuesto en riesgo,
  // NUNCA consumo cero.
  let reservations:unknown=null;
  try{
   const runIds=snapshot.rounds.map(r=>r.run.id).filter((x):x is string=>typeof x==="string");
   // Ámbito completo: reservas por runId (delegaciones OpenCode) Y por
   // threadId de tarea (reservas del gateway Claude, ligadas a la credencial).
   const keys=[...new Set([...runIds,threadId])];
   if(keys.length){
    const db=getFactoryDatabase();
    const rows=db.prepare("SELECT state,max_tokens,consumption_json FROM router_budget_reservations WHERE thread_id IN ("+keys.map(()=>"?").join(",")+")").all(...keys) as Array<{state:string;max_tokens:number;consumption_json:string|null}>;
    const agg={settled:{count:0,input:0,output:0,cacheReadTokens:0},settledUnknown:{count:0,budgetTokens:0},released:{count:0},open:{count:0,budgetTokens:0}};
    for(const row of rows){
     if(row.state==="settled"){agg.settled.count+=1;try{const c=row.consumption_json?JSON.parse(row.consumption_json) as Record<string,unknown>:{};agg.settled.input+=num(c.inputTokens);agg.settled.output+=num(c.outputTokens);agg.settled.cacheReadTokens+=num(c.cacheReadTokens);}catch{}}
     else if(row.state==="settled_unknown"){agg.settledUnknown.count+=1;agg.settledUnknown.budgetTokens+=num(row.max_tokens);}
     else if(row.state==="released"){agg.released.count+=1;}
     else{agg.open.count+=1;agg.open.budgetTokens+=num(row.max_tokens);}
    }
    reservations=agg;
   }
  }catch{reservations=null;}
  return {threadId,rounds:snapshot.rounds.length,delegationsExecuted:delegations,
   structuredUsageEvents:byMode.real.events+byMode.controlled.events+byMode.simulated.events,
   usageByMode:{real:byMode.real,controlled:byMode.controlled,simulated:byMode.simulated,unknown},
   observedUsage:{input:byMode.controlled.input,output:byMode.controlled.output},
   knownRealControlled:{input:byMode.real.input+byMode.controlled.input,output:byMode.real.output+byMode.controlled.output},
   reservations,
   reconciledNote:"Los eventos usage-tokens y las reservas FAMR settled describen el mismo consumo: no sumarlos. unknown/settled_unknown/open = presupuesto reservado sin telemetría verificada, jamás consumo cero.",
   modes:{real:"ejecuciones reales con telemetría (gateway Claude / mensajes OpenCode)",controlled:"procesos controlados observados",simulated:"contrato/simulación sin consumo productivo",unknown:"turnos sin telemetría suficiente (presupuesto en riesgo)"},
   provenance:"runtime",note:"Consolidación por modalidad desde eventos usage-tokens (JSON puro) reconciliada con router_budget_reservations sin doble conteo; la evidencia histórica no se modifica."};
 }
 if(name==="get_model_config"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const favorites=listFavoriteModels();
  const assignments=listAssignments();
  return {favorites,assignments:assignments.map(a=>({agentId:a.agentId,engine:a.engine,modelId:a.modelId,permissionMode:a.permissionMode,permissionProfile:a.permissionProfile,enabled:a.enabled})),
   effectiveProjectProfile:(()=>{try{return effectiveProjectProfile(process.cwd());}catch{return null;}})(),
   effectiveModels:(()=>{let eff=assignments;try{eff=applyProjectProfileAssignments(assignments as Array<{agentId:string;engine:string;modelId:string;[k:string]:unknown}>,process.cwd()).assignments as typeof assignments;}catch{eff=assignments;}return eff.map(a=>({agentId:a.agentId,engine:a.engine,modelId:a.modelId,effective:a.engine==="opencode"?"delegación OpenCode ejecutará este modelo":a.engine==="claude"?"adaptador productivo claude pendiente; los subagentes nativos heredan el modelo de la sesión":"desconocido"}));})(),
   profiles:(()=>{try{const r=getFactoryDatabase().prepare("SELECT name,payload_json,updated_at FROM model_profiles ORDER BY name").all() as Array<{name:string;payload_json:string;updated_at:string}>;return r.length?Object.fromEntries(r.map(x=>[x.name,{...JSON.parse(x.payload_json),updatedAt:x.updated_at}])):null;}catch{return null;}})(),
   router:(()=>{try{const db=getFactoryDatabase();const cnt=(q:string)=>{try{return Number((db.prepare(q).get() as {c:number}).c);}catch{return 0;}};return {providers:cnt("SELECT COUNT(*) c FROM router_providers"),models:cnt("SELECT COUNT(*) c FROM router_models"),agentPrefs:cnt("SELECT COUNT(*) c FROM router_agent_prefs"),note:"Registro FAMR (ver /factory:router y el servidor factory_router); la autorización sigue siendo solo CLI humana."};}catch{return null;}})(),
   administrationChannel:"Cambios de modelos/favoritos/perfiles/registro SOLO mediante la CLI humana empaquetada: ${CLAUDE_PLUGIN_ROOT}/scripts/models.py (export | import --apply --expect-hash --expect-proposal-hash | revert | migrate-from-original | catalog). Ninguna herramienta MCP modifica esta configuración.",
   provenance:"runtime"};
 }
 if(name==="list_grants"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const inventory=historicalPermissionInventory(getFactoryDatabase());
  const sandbox=readSandboxGrants(explicitReal);
  return {grants:inventory,sandboxGrants:sandbox.grants,sandboxGrantsError:sandbox.error,provenance:"runtime",note:"Inventario histórico de decisiones de permiso + grants de sandbox bwrap §4 (solo lectura). Los cambios de grants permanecen como operación humana (CLI models.py): ninguna herramienta nativa acepta autorización desde argumentos del modelo."};
 }
 throw Error("Unknown or disabled tool");
}

const send=(m:unknown)=>process.stdout.write(JSON.stringify(m)+"\n");
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let m;try{if(line.length>200000)throw Error();m=JSON.parse(line);}catch{send({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid request"}});continue;}
 if(!m||m.jsonrpc!=="2.0"||typeof m.method!=="string"||!("id" in m))continue;
 const reply=(result:unknown)=>send({jsonrpc:"2.0",id:m.id,result});
 if(m.method==="initialize")reply({protocolVersion:m.params?.protocolVersion??"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"factory-ledger",version:"0.2.0"}});
 else if(m.method==="ping")reply({});
 else if(m.method==="tools/list")reply({tools:defs});
 else if(m.method==="tools/call"){try{reply({isError:false,content:[{type:"text",text:JSON.stringify(await call(m.params?.name,m.params?.arguments??{}))}]});}catch(e){reply({isError:true,content:[{type:"text",text:e instanceof Error?e.message:"Rejected"}]});}}
 else send({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Method not found"}});
}
