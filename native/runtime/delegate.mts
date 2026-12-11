import {createInterface} from "node:readline";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {accessSync,constants,mkdirSync,realpathSync} from "node:fs";

// Fase 5 — OpenCode como motor auxiliar (slice 1: preparación validada).
// Contrato: la delegación se PREPARA con validación determinista completa
// (ronda activa en el ledger, agente real, modelo según las asignaciones
// autoritativas de la BD, entorno aislado, reglas read-only del backend
// real) y se registra como evento del run. La EJECUCIÓN REAL queda
// bloqueada en este slice: requiere el cliente de sesión (slice 2) y
// autorización expresa de presupuesto. Sin shell libre, sin --auto, sin
// gasto, sin cambio de proveedor.
const ACTIVE_STATE_ROOT=resolve(join(homedir(),".local","state","opencode-software-factory"));
const explicitStateDir=process.env.FACTORY_STATE_DIR?resolve(process.env.FACTORY_STATE_DIR):null;
if(!explicitStateDir)throw Error("FACTORY_STATE_DIR debe definirse explícitamente con un directorio aislado; delegate se niega a arrancar contra el estado por defecto.");
mkdirSync(explicitStateDir,{recursive:true,mode:0o700});
const explicitReal=realpathSync(explicitStateDir);
if(explicitReal!==explicitStateDir)throw Error("FACTORY_STATE_DIR contiene enlaces simbólicos; se exige ruta canónica (fail-closed).");
const activeReal=(()=>{try{return realpathSync(ACTIVE_STATE_ROOT);}catch{return ACTIVE_STATE_ROOT;}})();
const SEP=resolve("/");
if(explicitReal===activeReal||explicitReal.startsWith(activeReal+SEP)||activeReal.startsWith(explicitReal+SEP))throw Error("FACTORY_STATE_DIR se solapa con el estado activo de la fábrica; delegate se niega (fail-closed).");
const {getExecutionSnapshot,listAssignments,addExecutionEvent}=await import("../../control-center/src/api/database.js");
const {redactSecrets}=await import("../../control-center/src/api/redaction.js");
const {buildOpenCodePermissionRules}=await import("../../control-center/src/api/opencode-permissions.js");
const {prepareFactoryOpenCodeEnvironment,factoryOpenCodeDatabasePath}=await import("../../control-center/src/api/opencode-environment.js");

const SPECIALISTS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
const MAX_INSTRUCTIONS=20000;
const EXECUTION_BLOCK="Ejecución real bloqueada en este slice: requiere el cliente de sesión (Fase 5 slice 2) y autorización expresa de presupuesto. No se ejecutó nada ni se consumió cuota.";

function text(v:unknown,max:number):string{
 if(typeof v!=="string"||!v.trim()||v.length>max)throw Error("Argumento de texto inválido o vacío");
 return v;
}
function opencodeBinaryPath():string|null{
 const candidates=[join(homedir(),".opencode","bin","opencode"),...(process.env.PATH??"").split(":").map(d=>join(d,"opencode"))];
 for(const c of candidates){try{accessSync(c,constants.X_OK);return c;}catch{}}
 return null;
}
function requireActiveRun(runId:string){
 const snapshot=getExecutionSnapshot(runId);
 if(!snapshot)throw Error("Ronda no encontrada: "+runId);
 if(!["queued","running","waiting"].includes(snapshot.run.status))throw Error("La ronda no está activa ("+snapshot.run.status+"): "+runId);
 return snapshot;
}
function authoritativeModel(agentId:string,provided:unknown):string{
 const assignments=listAssignments().filter(a=>a.engine==="opencode"&&a.agentId===agentId&&a.enabled);
 if(!assignments.length)throw Error("No hay asignación OpenCode habilitada para el especialista "+agentId+"; no se delega sin modelo autoritativo.");
 const modelId=assignments[0]!.modelId;
 if(provided!==undefined&&text(provided,128)!==modelId)throw Error("El modelo solicitado no coincide con la asignación autoritativa ("+modelId+"); el modelo no lo elige un argumento.");
 return modelId;
}

const defs=[
 {name:"delegate_status",description:"Estado del adaptador OpenCode auxiliar (preparación validada; ejecución bloqueada).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"prepare_delegation",description:"Valida y registra una delegación OpenCode read-only para una ronda activa; devuelve el contrato exacto sin ejecutar nada.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]},instructions:{type:"string",minLength:1,maxLength:20000},modelId:{type:"string",minLength:1,maxLength:128}},required:["runId","agentId","instructions"],additionalProperties:false}},
 {name:"run_delegation",description:"Ejecución real: bloqueada en este slice y sujeta a presupuesto autorizado.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64},agentId:{type:"string",enum:["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]}},required:["runId","agentId"],additionalProperties:false}}
];

async function call(name:unknown,a:unknown){
 if(!a||typeof a!=="object"||Array.isArray(a))throw Error("Invalid arguments");
 const args=a as Record<string,unknown>;
 if(name==="delegate_status"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const binary=opencodeBinaryPath();
  const env=await prepareFactoryOpenCodeEnvironment(explicitReal);
  return {mode:"aux-engine-preparation",binary:binary??"no-encontrado",isolatedDatabase:factoryOpenCodeDatabasePath(explicitReal),readOnlyRules:buildOpenCodePermissionRules("read-only").length,executionEnabled:false,authorizesExecution:false,blocked:EXECUTION_BLOCK};
 }
 if(name==="prepare_delegation"){
  const runId=text(args.runId,64);
  const agentId=text(args.agentId,64);
  if(!SPECIALISTS.has(agentId))throw Error("Especialista no reconocido; la lista es cerrada.");
  requireActiveRun(runId);
  const instructions=redactSecrets(text(args.instructions,MAX_INSTRUCTIONS));
  const modelId=authoritativeModel(agentId,"modelId"in args?args.modelId:undefined);
  const binary=opencodeBinaryPath();
  if(!binary)throw Error("Ejecutable OpenCode no disponible; no se prepara una delegación no ejecutable.");
  const env=await prepareFactoryOpenCodeEnvironment(explicitReal);
  addExecutionEvent(runId,"delegate","delegation-prepared","Delegación OpenCode read-only preparada y registrada (provenance runtime; instrucciones declaradas y redactadas). engine=opencode agent="+agentId+" model="+modelId);
  return {runId,agentId,modelId,engine:"opencode",provenance:"runtime",contract:{binary,cwd:"directorio privado de configuración de la fábrica",bind:"127.0.0.1",database:factoryOpenCodeDatabasePath(explicitReal),permissions:"read-only (deny edit/write/shell/subagent; allow skill + factory_filesystem_*)",instructionsProvenance:"declared",envKeys:Object.keys(env).length,timeoutSeconds:300,cancellation:"cancel_run en el ledger"},blocked:EXECUTION_BLOCK};
 }
 if(name==="run_delegation"){
  const runId=text(args.runId,64);
  const agentId=text(args.agentId,64);
  if(!SPECIALISTS.has(agentId))throw Error("Especialista no reconocido; la lista es cerrada.");
  requireActiveRun(runId);
  addExecutionEvent(runId,"delegate","delegation-blocked",EXECUTION_BLOCK);
  return {runId,agentId,blocked:true,reason:EXECUTION_BLOCK,authorizesExecution:false};
 }
 throw Error("Unknown or disabled tool");
}

const send=(m:unknown)=>process.stdout.write(JSON.stringify(m)+"\n");
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let m;try{if(line.length>200000)throw Error();m=JSON.parse(line);}catch{send({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid request"}});continue;}
 if(!m||m.jsonrpc!=="2.0"||typeof m.method!=="string"||!("id" in m))continue;
 const reply=(result:unknown)=>send({jsonrpc:"2.0",id:m.id,result});
 if(m.method==="initialize")reply({protocolVersion:m.params?.protocolVersion??"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"factory-delegate",version:"0.2.0"}});
 else if(m.method==="ping")reply({});
 else if(m.method==="tools/list")reply({tools:defs});
 else if(m.method==="tools/call"){try{reply({isError:false,content:[{type:"text",text:JSON.stringify(await call(m.params?.name,m.params?.arguments??{}))}]});}catch(e){reply({isError:true,content:[{type:"text",text:e instanceof Error?e.message:"Rejected"}]});}}
 else send({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Method not found"}});
}
