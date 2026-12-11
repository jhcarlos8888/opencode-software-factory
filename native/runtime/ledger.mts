import {createInterface} from "node:readline";
import {randomUUID} from "node:crypto";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {realpath,stat} from "node:fs/promises";

// Fase 2 — fachada de persistencia (slice 1).
// Fail-closed: el ledger exige un directorio de estado EXPLÍCITO y aislado
// antes de importar el módulo de base de datos (que abre la BD al cargar).
// Nunca debe tocar el estado activo de la fábrica ni aceptar autorización
// desde argumentos del modelo: aquí solo se persisten tareas, informes y
// evidencias con redacción; autorizaciones, ejecución, cancelación y
// delegación quedan pendientes de fases certificadas.
const ACTIVE_STATE_ROOT=resolve(join(homedir(),".local","state","opencode-software-factory"));
const explicitStateDir=process.env.FACTORY_STATE_DIR?resolve(process.env.FACTORY_STATE_DIR):null;
if(!explicitStateDir)throw Error("FACTORY_STATE_DIR debe definirse explícitamente con un directorio aislado para el ledger nativo; se rechaza arrancar contra el estado por defecto de la fábrica.");
if(explicitStateDir===ACTIVE_STATE_ROOT||explicitStateDir.startsWith(ACTIVE_STATE_ROOT+resolve("/")))throw Error("FACTORY_STATE_DIR apunta al estado activo de la fábrica; el ledger nativo se niega (fail-closed).");
const {createWorkThread,getWorkThreadSnapshot,listWorkThreadHistory,addWorkMessage}=await import("../../control-center/src/api/database.js");
const {redactSecrets}=await import("../../control-center/src/api/redaction.js");

const SPECIALISTS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
const ENGINES=new Set(["opencode","claude"]);
const MAX_CONTENT=30000,MAX_OBJECTIVE=20000,MAX_SOURCE=200,MESSAGES_RETURNED=40,MESSAGE_CHARS_RETURNED=4000;

const defs=[
 {name:"ledger_status",description:"Estado del ledger de persistencia nativa (experimental, aislado).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"create_task",description:"Crea una tarea de trabajo persistente (work thread) con objetivo redactado.",inputSchema:{type:"object",properties:{objective:{type:"string",minLength:1,maxLength:20000},projectPath:{type:"string",minLength:1,maxLength:4096}},required:["objective"],additionalProperties:false}},
 {name:"get_task",description:"Consulta una tarea persistente con sus mensajes y evidencias recientes.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64}},required:["threadId"],additionalProperties:false}},
 {name:"list_threads",description:"Lista hasta 100 tareas persistidas, la más reciente primero.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"record_specialist_report",description:"Persiste el informe de un especialista real de la fábrica (lista cerrada). No es una autorización.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},engine:{type:"string",enum:["opencode","claude"]},modelId:{type:"string",minLength:1,maxLength:128},content:{type:"string",minLength:1,maxLength:30000}},required:["threadId","agentId","content"],additionalProperties:false}},
 {name:"record_evidence",description:"Persiste evidencia de ejecución con fuente declarada y redacción de secretos.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:64},source:{type:"string",minLength:1,maxLength:200},content:{type:"string",minLength:1,maxLength:30000}},required:["threadId","source","content"],additionalProperties:false}}
];

function text(v:unknown,max:number):string{
 if(typeof v!=="string"||!v.trim()||v.length>max)throw Error("Argumento de texto inválido o vacío");
 return v;
}
function threadIdOf(v:unknown):string{return text(v,64);}
async function canonicalProjectPath(v:unknown):Promise<string>{
 const raw=text(v,4096);
 const absolute=resolve(raw);
 const canonical=await realpath(absolute).catch(()=>null);
 if(!canonical||canonical!==absolute)throw Error("La ruta del proyecto debe ser canónica y existir; no se aceptan symlinks ni rutas resueltas distintas.");
 const info=await stat(canonical);
 if(!info.isDirectory())throw Error("La ruta del proyecto debe ser un directorio real.");
 return canonical;
}
function requireActiveThread(threadId:string){
 const snapshot=getWorkThreadSnapshot(threadId);
 if(!snapshot)throw Error("Tarea no encontrada: "+threadId);
 if(snapshot.thread.status!=="active")throw Error("La tarea no está activa: "+threadId);
 return snapshot;
}
function boundedMessage(m:{id:string;kind:string;content:string;createdAt:string;role:string}){
 const full=m.content.length>MESSAGE_CHARS_RETURNED;
 return {id:m.id,role:m.role,kind:m.kind,createdAt:m.createdAt,truncated:full,content:full?m.content.slice(0,MESSAGE_CHARS_RETURNED)+"…":m.content};
}

async function call(name:unknown,a:unknown){
 if(!a||typeof a!=="object"||Array.isArray(a))throw Error("Invalid arguments");
 const args=a as Record<string,unknown>;
 if(name==="ledger_status"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  return {mode:"experimental-persistence",stateDir:explicitStateDir,authorizesExecution:false,available:["work-threads","specialist-reports","evidence","redaction","recovery-query"],pending:["authorizations","run-ledger","budgets","cancel","continue","opencode-delegation","certification"]};
 }
 if(name==="create_task"){
  const objective=redactSecrets(text(args.objective,MAX_OBJECTIVE));
  const projectPath="projectPath"in args?await canonicalProjectPath(args.projectPath):process.cwd();
  const id=randomUUID();
  createWorkThread({id,projectPath,objective});
  const snapshot=getWorkThreadSnapshot(id);
  if(!snapshot)throw Error("La tarea no se pudo persistir.");
  return {threadId:id,thread:snapshot.thread,message:"Tarea persistida en la base aislada. Esto no autoriza ejecución alguna."};
 }
 if(name==="get_task"){
  const snapshot=getWorkThreadSnapshot(threadIdOf(args.threadId));
  if(!snapshot)throw Error("Tarea no encontrada.");
  const messages=snapshot.messages.slice(-MESSAGES_RETURNED).map(boundedMessage);
  return {thread:snapshot.thread,messageCount:snapshot.messages.length,messages};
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
  if(engine!==null&&!ENGINES.has(engine))throw Error("Motor no reconocido.");
  const modelId="modelId"in args?redactSecrets(text(args.modelId,128)):null;
  const content=redactSecrets(text(args.content,MAX_CONTENT));
  const header="[especialista "+agentId+(engine?" · "+engine+(modelId?"/"+modelId:""):"")+"]";
  const record=addWorkMessage(threadId,null,1,"assistant",header+"\n"+content,"specialist-report");
  return {messageId:record.id,createdAt:record.createdAt,note:"Informe persistido con redacción. No constituye autorización ni verificación ejecutada."};
 }
 if(name==="record_evidence"){
  const threadId=threadIdOf(args.threadId);
  requireActiveThread(threadId);
  const source=redactSecrets(text(args.source,MAX_SOURCE));
  const content=redactSecrets(text(args.content,MAX_CONTENT));
  const record=addWorkMessage(threadId,null,1,"system","[fuente "+source+"]\n"+content,"evidence");
  return {messageId:record.id,createdAt:record.createdAt,note:"Evidencia persistida con redacción. No constituye verificación ejecutada."};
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
