import {createInterface} from "node:readline";
import {createHash,randomUUID} from "node:crypto";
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
// Fase B (opt-in): vistas consultivas ADITIVAS en get_run/get_usage. Sin
// FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1 las respuestas son byte-idénticas.
import {isNativeAdaptiveOptimizationEnabled} from "./optimization.mjs";
import {planAdaptiveBudget,planWaveConcurrency,detectUnproductiveToolCycles} from "../../control-center/src/api/adaptive-optimization.js";
import {deriveWavePlan} from "../../control-center/src/api/adaptive-harness.js";
import {renderSelectiveHandoffBlock} from "../../control-center/src/api/orchestration.js";
import type {AgentResult,OpenCodeToolTelemetry} from "../../control-center/src/api/orchestration.js";
const _nativeState=resolveNativeStateDir()!;
const explicitStateDir=_nativeState.dir;
const explicitReal=_nativeState.dir;
const {createWorkThread,getWorkThreadSnapshot,listWorkThreadHistory,addWorkMessage,createExecutionRecords,getExecutionSnapshot,getFactoryDatabase,updateExecutionRun,updateExecutionAgent,addExecutionEvent,markUnfinishedExecutionsInterrupted,recoverMetricsOnlySummaries,listAssignments,listFavoriteModels,getExecutionAgentHandoffOutput}=await import("../../control-center/src/api/database.js");
const {redactSecrets}=await import("../../control-center/src/api/redaction.js");
const {createHandoffId,prepareHandoffOutput,createHandoffDescriptor,recoverHandoffOriginal}=await import("../../control-center/src/api/orchestration.js");
const {historicalPermissionInventory}=await import("../../control-center/src/api/auditor-registry.js");
const {readSandboxGrants}=await import("./sandbox.mjs");
const {roleCappedPermissionProfile}=await import("../../control-center/src/api/opencode-permissions.js");

const SPECIALISTS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
const RUN_FINISH=new Set(["succeeded","failed"]);
const MAX_CONTENT=30000,MAX_OBJECTIVE=20000,MAX_SOURCE=200,MAX_INSTRUCTIONS=20000,MAX_AREA=100,MAX_KIND=64,MAX_EVENT=12000,MESSAGES_RETURNED=40,MESSAGE_CHARS_RETURNED=4000,EVENTS_RETURNED=50,EVENT_CHARS_RETURNED=4000,GET_HANDOFF_MAX_CHARS=12000;
const DECLARED_NOTE="[declarado por el modelo — no verificado por el runtime]";

const defs=[
 {name:"ledger_status",description:"Estado del ledger de persistencia nativa (experimental, aislado).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"create_task",description:"Crea una tarea persistente para el proyecto de esta sesión (autoridad del runtime, no del argumento).",inputSchema:{type:"object",properties:{objective:{type:"string",minLength:1,maxLength:20000},projectPath:{type:"string",minLength:1,maxLength:4096}},required:["objective"],additionalProperties:false}},
 {name:"get_task",description:"Consulta una tarea persistente con mensajes recientes y su procedencia.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64}},required:["threadId"],additionalProperties:false}},
 {name:"list_threads",description:"Lista hasta 100 tareas persistidas, la más reciente primero.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"record_specialist_report",description:"Persiste el informe DECLARADO de un especialista real (lista cerrada). No es hecho certificado.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},engine:{type:"string",enum:["opencode","claude"]},modelId:{type:"string",minLength:1,maxLength:128},content:{type:"string",minLength:1,maxLength:30000}},required:["threadId","agentId","content"],additionalProperties:false}},
 {name:"record_evidence",description:"Persiste evidencia DECLARADA con fuente y redacción. No equivale a recibo auténtico del runtime.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},source:{type:"string",minLength:1,maxLength:200},content:{type:"string",minLength:1,maxLength:30000}},required:["threadId","source","content"],additionalProperties:false}},
 {name:"start_run",description:"Registra una ronda de consulta (run ledger) con roster de especialistas reales. El runId lo genera el runtime.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},roster:{type:"array",items:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},minItems:1,maxItems:7},instructions:{type:"string",minLength:1,maxLength:20000}},required:["threadId","roster"],additionalProperties:false}},
 {name:"get_run",description:"Consulta el snapshot de una ronda: agentes, estados y eventos con procedencia. Los eventos son vistas acotadas (≤4000 caracteres con marcador explícito y metadatos de recorte); el original completo de cada handoff se recupera PAGINADO y verificable (sha256/longitud) con get_handoff. Nunca presentes una vista acotada como informe íntegro.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"record_run_evidence",description:"Adjunta evidencia DECLARADA a una ronda activa (evento de ejecución con redacción).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},area:{type:"string",minLength:1,maxLength:100},kind:{type:"string",minLength:1,maxLength:64},message:{type:"string",minLength:1,maxLength:12000},agentRunId:{type:"string",minLength:1,maxLength:64}},required:["runId","area","kind","message"],additionalProperties:false}},
 {name:"cancel_run",description:"Marca una ronda activa como cancelada (registro del runtime).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"finish_run",description:"Cierra una ronda activa con estado de turnos succeeded o failed (registro del runtime). objectiveStatus/testsStatus (opcionales) declaran el resultado funcional: achieved/not-achieved/unknown y passed/failed/unknown; declarar objetivo no conseguido o pruebas fallidas impide cerrar succeeded. Un cierre succeeded exige además, por cada especialista, un descriptor de handoff propio con integridad verificada y un registro original recuperable/verificado (get_handoff); sin esa evidencia la ronda no se cierra como succeeded. Nunca otorga certificación.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},status:{type:"string",enum:["succeeded","failed"]},note:{type:"string",minLength:1,maxLength:12000},objectiveStatus:{type:"string",enum:["achieved","not-achieved","unknown"]},testsStatus:{type:"string",enum:["passed","failed","unknown"]}},required:["runId","status"],additionalProperties:false}},
 {name:"recover_state",description:"Recuperación de arranque: marca ejecuciones interrumpidas y recupera resúmenes de métricas.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"record_handoff",description:"Registra un handoff con descriptor original e integridad SHA-256 (contenido declarado por el modelo, integridad verificada por el runtime). El original completo queda persistido y recuperable paginado con get_handoff (verificación sha256/longitud).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},toAgent:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},content:{type:"string",minLength:1,maxLength:30000}},required:["runId","agentId","toAgent","content"],additionalProperties:false}},
 {name:"get_handoff",description:"Recupera el ORIGINAL COMPLETO y verificado del handoff de un especialista, PAGINADO (offset/maxChars ≤12000) y fail-closed: exige pertenencia al proyecto de esta sesión y reconstrucción verificada (sha256/longitud del original; recoverHandoffOriginal). Devuelve metadatos del original y de la página; una página NO es el informe completo salvo completePage=true.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},handoffId:{type:"string",minLength:1,maxLength:128},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},offset:{type:"integer",minimum:0},maxChars:{type:"integer",minimum:1,maximum:12000}},required:["runId"],additionalProperties:false}},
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
async function assertRunProject(projectPath:string):Promise<void>{
 const root=await sessionProjectRoot();
 const canonical=await realpath(projectPath).catch(()=>null);
 if(!canonical||canonical!==root)throw Error("La ronda pertenece a otro proyecto o su ruta no es verificable (fail-closed).");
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

// ---------------------------------------------------------------------------
// Fase B (opt-in, FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1): campos ADITIVOS de
// consulta. Jamás modifican la BD, los conteos ni el contenido original; las
// vistas son deterministas y el informe íntegro permanece en el ledger.
// ---------------------------------------------------------------------------

type SnapshotAgentRow=Record<string,unknown>;

/** Campos `optimization` de get_run: olas consultivas + vistas selectivas de handoffs. */
function optimizationSnapshot(snapshot:{run:{id:string;changesExpected?:unknown};agents:Array<SnapshotAgentRow>}):Record<string,unknown>{
 try{
  const runId=String(snapshot.run.id);
  const agents=snapshot.agents;
  const waveConcurrency=deriveWavePlan(agents.map(a=>String(a.agentId))).map(w=>{
   try{
    const tasks=w.agentIds.map(id=>{
     const snapAgent=agents.find(x=>x.agentId===id);
     return {agentId:id,engine:snapAgent?String(snapAgent.engine):"opencode"};
    });
    const plan=planWaveConcurrency(w.id,tasks);
    return {waveId:w.id,agentIds:[...w.agentIds],parallel:plan.parallel,stages:plan.stages,independentPairs:plan.independentPairs,serializedSameEnginePairs:plan.serializedSameEnginePairs,advisory:true};
   }catch(e){return {waveId:w.id,error:("Error: "+String(e)).slice(0,200),advisory:true};}
  });
  const handoffViews:unknown[]=[];
  for(const agent of agents){
   try{
    const record=getExecutionAgentHandoffOutput(runId,String(agent.id));
    if(!record||typeof record.content!=="string"||!record.content)continue;
    // createHandoffDescriptor devuelve el identificador en el campo `id` (no
    // `handoffId`): los descriptores persistidos en handoff_out_json usan `id`.
    const descriptors=Array.isArray(agent.handoffOut)?agent.handoffOut as Array<{id?:unknown}>:[];
    const withId=descriptors.find(d=>d&&typeof d.id==="string"&&d.id);
    const handoffId=withId&&typeof withId.id==="string"?withId.id:createHandoffId(String(agent.agentId),runId);
    const result={agentRunId:agent.id,agentId:agent.agentId,engine:agent.engine,modelId:agent.modelId,sessionId:agent.sessionId,status:agent.status,startedAt:agent.startedAt,finishedAt:agent.finishedAt,handoffId,output:record.content,handoffOutput:record} as never as AgentResult;
    const changesExpected=snapshot.run.changesExpected===true?true:snapshot.run.changesExpected===false?false:undefined;
    const budget=planAdaptiveBudget({agentId:String(agent.agentId),tier:4,...(changesExpected!==undefined?{changesExpected}:{})});
    const view=renderSelectiveHandoffBlock(result,budget.selectiveHandoff);
    handoffViews.push({agentId:String(agent.agentId),agentRunId:String(agent.id),handoffId,blockChars:view.length,view});
   }catch(e){handoffViews.push({agentId:String(agent.agentId),agentRunId:String(agent.id),error:("Error: "+String(e)).slice(0,200)});}
  }
  return {advisory:true,waveConcurrency,handoffViews,note:"Vistas y planes CONSULTIVOS (opt-in): el plan de olas nunca ejecuta ni reordena la ronda real; la vista selectiva es determinista (sin LLM), el original permanece íntegro en el ledger y ninguna señal autoriza ejecución."};
 }catch(e){return {error:("Error: "+String(e)).slice(0,200)};}
}

/** Campo `cycleSignals` de get_usage: agregación honesta por evento. */
function cycleSignalsSnapshot(rounds:Array<{run:{id:unknown};events:Array<{kind:string;message:string}>}>):Record<string,unknown>{
 try{
  const signals:unknown[]=[];const repeatedWithProgress:unknown[]=[];const unknownReasons:string[]=[];
  const counters={usageTokensEvents:0,withTelemetry:0,withoutTelemetry:0,observed:0,noEvidence:0,unknown:0};
  for(const round of rounds){
   const roundEvents=round.events??[];
   for(let eventIndex=0;eventIndex<roundEvents.length;eventIndex++){
    const event=roundEvents[eventIndex]!;
    if(event.kind!=="usage-tokens"||event.message.startsWith(DECLARED_NOTE))continue;
    let record:Record<string,unknown>;
    try{record=JSON.parse(event.message) as Record<string,unknown>;}catch{continue;}
    counters.usageTokensEvents+=1;
    const tt=record.toolTelemetry&&typeof record.toolTelemetry==="object"&&!Array.isArray(record.toolTelemetry)?record.toolTelemetry:null;
    if(!tt){counters.withoutTelemetry+=1;continue;}
    counters.withTelemetry+=1;
    const detection=detectUnproductiveToolCycles(tt as unknown as OpenCodeToolTelemetry);
    const origin={runId:typeof round.run.id==="string"?round.run.id:null,eventIndex,agent:typeof record.agent==="string"?record.agent:null,model:typeof record.model==="string"?record.model:null};
    if(detection.status==="observed"){
     counters.observed+=1;
     for(const s of detection.signals)signals.push({...origin,...s});
    }else if(detection.status==="no-evidence")counters.noEvidence+=1;
    else counters.unknown+=1;
    for(const r of detection.repeatedWithProgress)repeatedWithProgress.push({...origin,...r});
    for(const r of detection.unknownReasons)unknownReasons.push("(runId "+origin.runId+", evento "+eventIndex+") "+r);
   }
  }
  const status=signals.length>0?"observed":(counters.withTelemetry===counters.usageTokensEvents&&counters.withTelemetry>0&&counters.unknown===0?"no-evidence":"unknown");
  return {advisory:true,status,eventsEvaluated:counters,signals,repeatedWithProgress,unknownReasons,note:"Regla determinista de agregación: «observed» si algún evento observó señales con huella completa; «no-evidence» SOLO si TODOS los eventos usage-tokens de la tarea traen toolTelemetry y ninguna detección dejó claves desconocidas; «unknown» en cualquier otro caso (cobertura incompleta, eventos sin telemetría o huecos de huella). Señal consultiva: no altera conteos de uso, consumos, reservas ni autorizaciones; sin argumentos crudos (solo huellas SHA-256)."};
 }catch(e){return {error:("Error: "+String(e)).slice(0,200)};}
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
  const configurationSnapshot={version:1,source:overlay.applied.length?"agent_assignments+project_profile":"agent_assignments",projectProfile:overlay.profile,projectProfileApplied:overlay.applied,projectProfileModels:Object.fromEntries(resolved.filter(r=>overlay.templateAssignments[r.agentId]===r.modelId).map(r=>[r.agentId,r.modelId])),resolvedAt:new Date().toISOString(),assignments:resolved.map(r=>({agentId:r.agentId,engine:r.engine,modelId:r.modelId,permissionProfile:r.permissionProfile,assignmentPermissionProfile:r.assignmentPermissionProfile}))};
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
  await assertRunProject(snapshot.run.projectPath);
  const sha256Of=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex");
  const agents=snapshot.agents.map(a=>{
   // Metadatos ADITIVOS de handoff por agente: integridad declarada por el
   // runtime y ruta de recuperación verificable. handoffOut se mantiene intacto.
   const meta=a.handoffOutput;
   const handoffMeta=meta?{sha256:meta.sha256,sourceSha256:meta.sourceSha256,contentLength:meta.contentLength,sourceLength:meta.sourceLength,truncated:meta.truncated,sourceStoredFully:meta.sourceStoredFully,idAuthor:meta.idAuthor,sourceIdentityVerified:meta.sourceIdentityVerified,recovery:{tool:"get_handoff",runId:String(snapshot.run.id),agentId:String(a.agentId)}}:undefined;
   return {id:a.id,agentId:a.agentId,engine:a.engine,modelId:a.modelId,permissionProfile:a.permissionProfile,status:a.status,sessionId:a.sessionId,handoffOut:a.handoffOut,provenance:"runtime",...(handoffMeta?{handoffOutput:handoffMeta}:{})};
  });
  const RUNTIME_KINDS=new Set(["run-started","run-finished","run-cancelled","delegation-prepared","delegation-executed","delegation-blocked","delegation-failed","usage-tokens","delegation-optimized","provider-availability","tool-cycle-signal"]);
  const events=snapshot.events.slice(-EVENTS_RETURNED).map(e=>{
   const base={id:e.id,agentRunId:e.agentRunId,createdAt:e.createdAt,area:e.area,kind:e.kind,provenance:e.message.startsWith(DECLARED_NOTE)||e.kind==="declared-evidence"?"declared":e.kind==="handoff-observed"?"observed":RUNTIME_KINDS.has(e.kind)?"runtime":"declared"};
   // Sin recorte silencioso: los eventos largos salen como vista explícita
   // ≤4000 con marcador y metadatos de recuperación (solo cuando aplica).
   if(e.message.length>EVENT_CHARS_RETURNED){
    const observed=e.kind==="handoff-observed"&&typeof e.agentRunId==="string";
    const agent=observed?snapshot.agents.find(a=>a.id===e.agentRunId):undefined;
    const marker="\n\n[EVENTO RECORTADO: longitud almacenada "+e.message.length+" caracteres; vista acotada a "+EVENT_CHARS_RETURNED+". NO es el texto íntegro."+(agent?" Recupera el informe del agente con get_handoff.":e.kind==="usage-tokens"?" Consulta get_usage para los totales contabilizados.":"")+"]";
    const bounded=e.message.slice(0,EVENT_CHARS_RETURNED-marker.length)+marker;
    return {...base,message:bounded,messageTruncated:true,messageLength:e.message.length,messageSha256:sha256Of(e.message),...(agent?{recovery:{tool:"get_handoff",runId:String(snapshot.run.id),agentId:agent.agentId}}:e.kind==="usage-tokens"?{recovery:{tool:"get_usage",threadId:snapshot.run.threadId}}:{})};
   }
   return {...base,message:e.message};
  });
  return {run:snapshot.run,agents,events,...(isNativeAdaptiveOptimizationEnabled()?{optimization:optimizationSnapshot(snapshot as never)}:{})};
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
   // RC8: un cierre succeeded exige evidencia de handoff RECUPERABLE y
   // verificada por cada especialista: descriptor propio (fromAgentRunId del
   // agente) con integridad verificada y registro original reconstruido con
   // recoverHandoffOriginal, contrastando hashes y longitudes del registro.
   // Sin esa evidencia no se declara éxito (status:"failed" sigue permitido).
   if(status==="succeeded"){
    for(const agent of snapshot.agents){
     const agentLabel=String(agent.agentId);
     const descriptors=Array.isArray(agent.handoffOut)?agent.handoffOut as Array<Record<string,unknown>>:[];
     const self=descriptors.find(d=>d&&typeof d.fromAgentRunId==="string"&&d.fromAgentRunId===agent.id);
     if(!self)
      throw Error("La ronda no puede finalizar succeeded: el agente "+agentLabel+" carece de descriptor de handoff propio (fromAgentRunId del agente); sin evidencia recuperable no se declara éxito.");
     if(self.sourceProvenance!=="runtime-observed")
      throw Error("La ronda no puede finalizar succeeded: el handoff de "+agentLabel+" carece de procedencia observada por el runtime.");
     if(self.contentIntegrityVerified!==true)
      throw Error("La ronda no puede finalizar succeeded: el descriptor de handoff del agente "+agentLabel+" no tiene integridad de contenido verificada.");
     if(self.originalIntegrityVerified===false)
      throw Error("La ronda no puede finalizar succeeded: el original completo del handoff del agente "+agentLabel+" no es recuperable/verificable (descriptor originalIntegrityVerified=false).");
     const record=getExecutionAgentHandoffOutput(runId,String(agent.id));
     if(!record)
      throw Error("La ronda no puede finalizar succeeded: el agente "+agentLabel+" no tiene registro completo de handoff en la ejecución; sin evidencia no se declara éxito.");
     let original;
     try{original=recoverHandoffOriginal(record);}
     catch(e){throw Error("La ronda no puede finalizar succeeded: el original del handoff del agente "+agentLabel+" no es recuperable/verificable ("+String(e).replace(/^Error:\s*/,"")+").");}
     if(typeof self.contentSha256==="string"&&self.contentSha256!==record.sha256)
      throw Error("La ronda no puede finalizar succeeded: el contentSha256 del descriptor del agente "+agentLabel+" no coincide con el registro del handoff.");
     if(typeof self.sourceSha256==="string"&&typeof record.sourceSha256==="string"&&self.sourceSha256!==record.sourceSha256)
      throw Error("La ronda no puede finalizar succeeded: el sourceSha256 del descriptor del agente "+agentLabel+" no coincide con el registro del handoff.");
     if(typeof self.contentLength==="number"&&self.contentLength!==record.contentLength)
      throw Error("La ronda no puede finalizar succeeded: la contentLength del descriptor del agente "+agentLabel+" no coincide con el registro del handoff.");
     if(typeof self.sourceLength==="number"&&self.sourceLength!==record.sourceLength)
      throw Error("La ronda no puede finalizar succeeded: la sourceLength del descriptor del agente "+agentLabel+" no coincide con el registro del handoff.");
     if(original.storedFully!==true||original.length!==record.sourceLength)
      throw Error("La ronda no puede finalizar succeeded: el original del handoff del agente "+agentLabel+" no quedó almacenado íntegro y verificable.");
    }
   }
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
  await assertRunProject(snapshot.run.projectPath);
  const from=snapshot.agents.find(a=>a.agentId===agentId);
  if(!from)throw Error("El especialista de origen no pertenece al roster de la ronda.");
  // A declared report must never replace an observed report or a previous handoff.
  if(from.status!=="queued"||from.handoffOut?.length||getExecutionAgentHandoffOutput(runId,from.id))
   throw Error("Handoff existente o especialista iniciado: no se puede sustituir evidencia del runtime por contenido declarado. Usa record_specialist_report para notas declaradas.");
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
  descriptor.sourceProvenance="declared";
  const db=getFactoryDatabase();
  db.exec("BEGIN IMMEDIATE");
  try{
   const current=requireRunnableRun(runId).agents.find(a=>a.id===from.id);
   if(!current||current.status!=="queued"||current.handoffOut?.length||getExecutionAgentHandoffOutput(runId,from.id))
    throw Error("Handoff existente o especialista iniciado; no se sustituye evidencia.");
   updateExecutionAgent(from.id,{handoffOut:[descriptor],handoffOutput});
   addExecutionEvent(runId,"ledger","handoff-recorded","Handoff "+handoffId+" registrado con integridad SHA-256 (contenido declarado y redactado) hacia "+toAgent+" (agentRunId real de la ronda).");
   db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  return {handoffId,sha256:handoffOutput.sha256,contentLength:handoffOutput.contentLength,truncated:handoffOutput.truncated,sourceIdentityVerified:handoffOutput.sourceIdentityVerified,contentIdVerified:descriptor.contentIdVerified,toAgentRunId:to.id,toEngine:to.engine,toModelId:to.modelId,provenance:"declared",sourceSha256:handoffOutput.sourceSha256,sourceLength:handoffOutput.sourceLength,sourceStoredFully:handoffOutput.sourceStoredFully,sourceChunkCount:handoffOutput.sourceChunkCount,originalIntegrityVerified:descriptor.originalIntegrityVerified,recovery:{tool:"get_handoff",runId,agentId},note:"Contenido declarado por el modelo; la integridad del registro (hash, longitudes, identidad del ID) la verifica el runtime con los mecanismos originales de orchestration.ts. El hash verifica integridad del contenido, no autenticidad de las afirmaciones. El original completo queda persistido y se recupera PAGINADO y verificado con get_handoff."};
 }
 if(name==="get_handoff"){
  const runId=threadIdOf(args.runId);
  const hasHandoffId="handoffId" in args&&args.handoffId!==undefined;
  const hasAgentId="agentId" in args&&args.agentId!==undefined;
  if(!hasHandoffId&&!hasAgentId)throw Error("get_handoff exige al menos handoffId o agentId para localizar el handoff.");
  const handoffId=hasHandoffId?text(args.handoffId,128):null;
  const agentId=hasAgentId?text(args.agentId,64):null;
  if(agentId&&!SPECIALISTS.has(agentId))throw Error("Especialista no reconocido; la lista de agentes reales es cerrada.");
  const offset=("offset" in args&&args.offset!==undefined)?args.offset:0;
  if(typeof offset!=="number"||!Number.isSafeInteger(offset)||offset<0)throw Error("offset inválido: entero >= 0.");
  const maxChars=("maxChars" in args&&args.maxChars!==undefined)?args.maxChars:GET_HANDOFF_MAX_CHARS;
  if(typeof maxChars!=="number"||!Number.isSafeInteger(maxChars)||maxChars<1||maxChars>GET_HANDOFF_MAX_CHARS)throw Error("maxChars inválido: entero 1.."+GET_HANDOFF_MAX_CHARS+".");
  const snapshot=getExecutionSnapshot(runId);
  if(!snapshot)throw Error("Ronda no encontrada: "+runId);
  // Aislamiento de proyecto (fail-closed): el projectPath REAL de la ronda
  // debe coincidir con el directorio canónico de esta sesión; un handoff de
  // otro proyecto jamás se sirve.
  let sessionRoot:string|null=null;
  try{sessionRoot=await sessionProjectRoot();}catch(e){throw Error("No se pudo resolver el proyecto de la sesión (fail-closed): "+String(e).replace(/^Error:\s*/,""));}
  let runProjectReal:string|null=null;
  try{runProjectReal=realpathSync(snapshot.run.projectPath);}catch{runProjectReal=null;}
  if(!runProjectReal)throw Error("No se pudo resolver el projectPath real de la ronda (fail-closed); handoff no servido.");
  if(runProjectReal!==sessionRoot)throw Error("El handoff pertenece a OTRO proyecto ("+runProjectReal+"); la sesión actual ("+sessionRoot+") no puede leerlo.");
  // Localizar el agente/descriptor por handoffId y/o agentId en snapshot.agents.
  const matches=snapshot.agents.filter(a=>{
   if(agentId&&String(a.agentId)!==agentId)return false;
   if(handoffId){
    const descriptors=Array.isArray(a.handoffOut)?a.handoffOut as Array<{id?:unknown}>:[];
    return descriptors.some(d=>d&&typeof d.id==="string"&&d.id===handoffId);
   }
   return true;
  });
  if(!matches.length)throw Error("Handoff no encontrado en la ronda "+runId+" para "+(handoffId?"handoffId="+handoffId:"")+(handoffId&&agentId?" y ":"")+(agentId?"agentId="+agentId:"")+".");
  if(matches.length>1)throw Error("Criterio ambiguo: varios agentes coinciden; especifica handoffId (y agentId) para localizar un único handoff.");
  const agent=matches[0]!;
  const record=getExecutionAgentHandoffOutput(runId,String(agent.id));
  if(!record)throw Error("El agente "+String(agent.agentId)+" ("+String(agent.id)+") no tiene registro completo de handoff en la ronda "+runId+".");
  // Fallo audible: si el original no es reconstruible/verificable se PROPAGA
  // el error; jamás se devuelve una página parcial presentada como completa.
  const original=recoverHandoffOriginal(record);
  const descriptors=Array.isArray(agent.handoffOut)?agent.handoffOut as Array<Record<string,unknown>>:[];
  const matched=descriptors.find(d=>d.fromAgentRunId===agent.id&&(!handoffId||d.id===handoffId));
  if(!matched||matched.contentIntegrityVerified!==true||matched.contentSha256!==record.sha256||
     matched.contentLength!==record.contentLength||matched.sourceLength!==original.length)
    throw Error("Descriptor de handoff ausente o incoherente con su registro.");
  if(record.sourceStoredFully!==true||record.sourceSha256!==original.sha256||
     matched.sourceSha256!==original.sha256||matched.originalIntegrityVerified!==true)
    throw Error("Handoff histórico o incompleto: no es posible certificar el original observado íntegro; consulta su vista histórica sin presentarla como completa.");
  if(offset>original.length)throw Error("offset supera la longitud original.");
  const split=(i:number)=>i>0&&i<original.length&&original.content.charCodeAt(i-1)>=0xD800&&original.content.charCodeAt(i-1)<=0xDBFF&&original.content.charCodeAt(i)>=0xDC00&&original.content.charCodeAt(i)<=0xDFFF;
  if(split(offset))throw Error("offset divide un carácter Unicode; usa nextOffset de la página anterior.");
  let end=Math.min(original.length,offset+maxChars);
  if(split(end))end--;
  if(end===offset&&offset<original.length)throw Error("maxChars insuficiente para un carácter Unicode; usa al menos 2.");
  const content=original.content.slice(offset,end);
  const hasMore=end<original.length;
  const nextOffset=hasMore?end:null;
  const pageSha256=createHash("sha256").update(content,"utf8").digest("hex");
  const resolvedHandoffId=String(matched.id);
  return {
   runId,handoffId:resolvedHandoffId,agentId:String(agent.agentId),agentRunId:String(agent.id),engine:agent.engine,modelId:agent.modelId,
   original:{complete:true,storedFully:true,length:original.length,sha256:original.sha256,byteLength:original.byteLength,inlineViewTruncated:record.truncated===true,inlineContentLength:record.contentLength,inlineContentSha256:record.sha256,chunkCount:original.chunkCount},
   page:{offset,returnedLength:content.length,totalLength:original.length,hasMore,nextOffset,completePage:!hasMore&&offset===0,sha256:pageSha256,offsetUnit:"utf16-code-units"},
   contentProvenance:matched.sourceProvenance??"unknown",
   content,
   inlineView:{note:"La vista inline del registro (content del handoff) es una vista acotada cuando inlineViewTruncated=true; este endpoint sirve el ORIGINAL completo íntegro, paginado y verificado.",sha256:record.sha256,length:record.contentLength},
   provenance:"runtime",
   note:"Página del original completo del handoff. Una página NO es el informe completo salvo completePage=true; pagina con offset/maxChars y verifica el sha256 y la longitud del original antes de citar el informe como íntegro."
  };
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
   // Agregado ADITIVO de la telemetría complementaria (campo toolTelemetry de
   // cada evento usage-tokens). No altera los conteos de uso existentes ni
   // reconcilia con reservas; suma por evento sin deduplicar entre eventos.
   // ttCalls con prototipo nulo: una herramienta llamada "__proto__" (o
   // "constructor"/"toString") queda como dato propio, sin setter ni herencia.
   const ttCalls:Record<string,number>=Object.create(null) as Record<string,number>;
   const ttEvents={events:0,withTelemetry:0,withoutTelemetry:0,invalidStatus:0,totalCalls:0,duplicates:0,uniqueFingerprintObservations:0,repeats:0};
   const ttStatuses=new Set<string>();
   const sumRecordNums=(v:unknown)=>{if(!v||typeof v!=="object")return 0;let s=0;for(const x of Object.values(v as Record<string,unknown>))s+=num(x);return s;};
  for(const round of snapshot.rounds){
   for(const event of round.events){
    // También protege registros históricos declarados antes del namespace.
    if(event.message.startsWith(DECLARED_NOTE)||event.kind==="declared-evidence")continue;
    if(event.kind==="delegation-executed"){delegations+=1;continue;}
    // Telemetría estructurada: el mensaje ES JSON puro (sin regex sobre texto).
    if(event.kind!=="usage-tokens")continue;
    let record:Record<string,unknown>;
    try{record=JSON.parse(event.message) as Record<string,unknown>;}catch{continue;}
      // Telemetría complementaria ADITIVA por evento (campo toolTelemetry).
    const tt=record.toolTelemetry&&typeof record.toolTelemetry==="object"?record.toolTelemetry as Record<string,unknown>:null;
    ttEvents.events+=1;
    if(tt){
     ttEvents.withTelemetry+=1;
     const st=typeof tt.telemetryStatus==="string"?tt.telemetryStatus:"";
     if(st==="complete"||st==="partial"||st==="empty")ttStatuses.add(st);
     else ttEvents.invalidStatus+=1;
     ttEvents.totalCalls+=num(tt.totalCalls);
     ttEvents.duplicates+=num(tt.duplicates);
     ttEvents.uniqueFingerprintObservations+=sumRecordNums(tt.unique_count);
     ttEvents.repeats+=sumRecordNums(tt.repeat_count);
     const tcalls=tt.calls&&typeof tt.calls==="object"?tt.calls as Record<string,unknown>:null;
     if(tcalls)for(const k of Object.keys(tcalls)){const v=num(tcalls[k]);if(v>0)ttCalls[k]=(ttCalls[k]??0)+v;}
    }else{ttEvents.withoutTelemetry+=1;}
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
   toolTelemetry:{events:ttEvents.events,eventsWithTelemetry:ttEvents.withTelemetry,eventsWithoutTelemetry:ttEvents.withoutTelemetry,totalCalls:ttEvents.totalCalls,duplicates:ttEvents.duplicates,uniqueFingerprintObservations:ttEvents.uniqueFingerprintObservations,repeats:ttEvents.repeats,calls:ttCalls,
    status:ttEvents.withTelemetry===0?"unknown":((ttEvents.withoutTelemetry>0||ttEvents.invalidStatus>0||ttStatuses.has("partial")||ttStatuses.has("empty"))?"partial":"complete"),
    note:"Agregado ADITIVO de la telemetría complementaria presente en cada evento usage-tokens (identidades, huellas SHA-256 del argumento completo, únicas/repeticiones). unique_count/repeat_count son POR EVENTO (por delegación) y NO se deduplican entre eventos distintos; sin eventos con toolTelemetry ⇒ status unknown (estado vacío explícito); mezcla de eventos con y sin toolTelemetry (o algún telemetryStatus partial/empty/inválido/ausente) ⇒ partial; status complete SOLO si todos los eventos usage-tokens válidos traen toolTelemetry con telemetryStatus complete."},
   reconciledNote:"Los eventos usage-tokens y las reservas FAMR settled describen el mismo consumo: no sumarlos. unknown/settled_unknown/open = presupuesto reservado sin telemetría verificada, jamás consumo cero.",
   modes:{real:"ejecuciones reales con telemetría (gateway Claude / mensajes OpenCode)",controlled:"procesos controlados observados",simulated:"contrato/simulación sin consumo productivo",unknown:"turnos sin telemetría suficiente (presupuesto en riesgo)"},
   provenance:"runtime",note:"Consolidación por modalidad desde eventos usage-tokens (JSON puro) reconciliada con router_budget_reservations sin doble conteo; la evidencia histórica no se modifica.",
   ...(isNativeAdaptiveOptimizationEnabled()?{cycleSignals:cycleSignalsSnapshot(snapshot.rounds as never)}:{})};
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
