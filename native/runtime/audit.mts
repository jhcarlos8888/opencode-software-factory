import {createInterface} from "node:readline";
import {randomUUID,createHash} from "node:crypto";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";

// Fase 9 — flujo especializado de auditoría de seguridad, NATIVO.
// Reutiliza el orquestador real (security-audit-orchestrator.ts) con su
// interfaz inyectable SecurityAuditAgentInvoker. Este servidor expone:
//  - audit_status: capacidades.
//  - audit_run_simulated: run COMPLETO del orquestador real (reconocimiento,
//    coverage ledger, hunters, críticos, verificación, consolidación,
//    presupuestos, reportes) contra un fixture temporal, con un invoker
//    DETERMINISTA etiquetado como simulación (sin motores, sin LLM, sin gasto).
//    El run persiste en las tablas security_audit_* de la BD aislada.
//  - audit_run_real: BLOQUEADA hasta autorización expresa de presupuesto y
//    paridad de seguridad certificada.
//  - audit_get_run: consulta del run persistido (procedencia runtime).
// La política source-only se mantiene; el orquestador rechaza sandbox
// (sandbox_not_implemented) por diseño — no se elude.
const ACTIVE_STATE_ROOT=resolve(join(homedir(),".local","state","opencode-software-factory"));
const explicitStateDir=process.env.FACTORY_STATE_DIR?resolve(process.env.FACTORY_STATE_DIR):null;
if(!explicitStateDir)throw Error("FACTORY_STATE_DIR debe definirse explícitamente con un directorio aislado; audit se niega a arrancar contra el estado por defecto.");
mkdirSync(explicitStateDir,{recursive:true,mode:0o700});
const explicitReal=realpathSync(explicitStateDir);
if(explicitReal!==explicitStateDir)throw Error("FACTORY_STATE_DIR contiene enlaces simbólicos; se exige ruta canónica (fail-closed).");
const activeReal=(()=>{try{return realpathSync(ACTIVE_STATE_ROOT);}catch{return ACTIVE_STATE_ROOT;}})();
const SEP=resolve("/");
if(explicitReal===activeReal||explicitReal.startsWith(activeReal+SEP)||activeReal.startsWith(explicitReal+SEP))throw Error("FACTORY_STATE_DIR se solapa con el estado activo de la fábrica; audit se niega (fail-closed).");
const {getFactoryDatabase,createExecutionRecords,updateExecutionRun,updateExecutionAgent,appendExecutionAgent,getExecutionSnapshot}=await import("../../control-center/src/api/database.js");
const {runSecurityAuditOrchestrator}=await import("../../control-center/src/api/security-audit-orchestrator.js");
const {getSecurityAuditRun,updateSecurityAuditRunStatus,listSecurityAuditFindings,createSecurityAuditRemediation,transitionSecurityAuditRemediation}=await import("../../control-center/src/api/security-audit-persistence.js");
const {prepareFocusedRevalidation}=await import("../../control-center/src/api/security-audit-focused-revalidation.js");
const {beginFocusedVerificationLedger,chargeFocusedVerificationAttempt,recordFocusedEngineResult,acceptFocusedVerificationReceipt,finishFocusedVerificationLedger}=await import("../../control-center/src/api/security-audit-focused-ledger.js");
const {runFocusedVerification}=await import("../../control-center/src/api/security-audit-focused-runner.js");
const {focusedLineSha256}=await import("../../control-center/src/api/security-audit-focused-native.js");
import type {SecurityAuditAgentInvoker,SecurityAuditInvocationRequest,SecurityAuditInvocationResult,SecurityAuditRosterEntry} from "../../control-center/src/api/security-audit-orchestrator.js";

const REAL_BLOCK="Ejecución real de auditoría bloqueada: requiere autorización expresa de presupuesto y paridad de seguridad certificada (Fases 3/5). La ruta simulada usa el mismo orquestador sin motores.";

function officialRecord(fingerprint:string){
 const source={kind:"entrypoint",file:"src/api/handler.ts",line:10,scope:"handle",description:"Entrada de atacante."};
 const evidence={file:"src/api/handler.ts",line:10,description:"Falta la comprobación requerida."};
 return {verdict:"confirmed" as const,fingerprint,title:"Comprobación de propiedad ausente",description:"Un atacante alcanza una operación sin la comprobación prevista.",root_cause:"handle omite la comprobación antes de cambiar el objeto.",intended_behavior:"Solo el propietario puede cambiar el objeto.",trace:[source],evidence:[evidence],conditions:[],execution:{attacker_perspective:"usuario remoto sin privilegios",payloads:["identificador ajeno"],instructions:["enviar el identificador"],observed_result:"el objeto ajeno cambia"},remediation:{strategy:"comprobar la propiedad antes del cambio"},severity:{likelihood:{score:"medium",reason:"operación directa"},impact:{score:"medium",reason:"cambio de un objeto protegido"},overall_severity:"medium"},confidence:{score:"high",reason:"ruta y resultado reproducidos"}};
}
function simulatedOutput(request:SecurityAuditInvocationRequest,hunterIndex:()=>number):string{
 if(request.phase===1)return JSON.stringify({surfaces:[
  {path:"src/api",boundary:"src/api#trust-boundary",subsystem:"src",attack_class:"ATTACK-CLASSES.md#Coverage"},
  {path:"src/lib",boundary:"src/lib#trust-boundary",subsystem:"src",attack_class:"ATTACK-CLASSES.md#Coverage"}],prior_evidence:[],build_paths:[]});
 if(request.phase===2&&request.role==="hunter"){
  const n=hunterIndex();
  const unitMatch=request.prompt.match(/Unidad de cobertura: (\S+)/);
  const surface=request.prompt.match(/Superficie: (\S+)/)?.[1]??"src/api";
  const unitFiles=surface==="src/lib"?["src/lib/index.ts"]:["src/api/handler.ts","src/api/util.ts"];
  return JSON.stringify({unit_id:unitMatch?unitMatch[1]:"",candidates:[{fingerprint:`fp-${n}`,title:`Candidato ${n}`,description:"Frontera cruzada demostrada en la fuente (simulación).",location:`${unitFiles[0]}:10`,boundary:"frontera de autorización",impact:"lectura no autorizada"}],covered_paths:unitFiles,uncovered:[]});
 }
 if(request.phase===2)return JSON.stringify({stop:true,missing_units:[],reassign_ids:[]});
 if(request.phase===3){
  const fingerprint=request.prompt.match(/Fingerprint: (\S+)/)?.[1]??"fp-desconocido";
  return JSON.stringify({decision:"verified",fingerprint,reason:"frontera confirmada en la fuente (simulación)",record:officialRecord(fingerprint),final_record_verification:{fingerprint,decision:"verified"}});
 }
 const fingerprint=request.prompt.match(/Fingerprint: (\S+)/)?.[1]??"fp-desconocido";
 return JSON.stringify({decision:"verified",fingerprint,reason:"registro independiente confirmado (simulación)"});
}
function simulatedInvoker():{invoker:SecurityAuditAgentInvoker;requests:SecurityAuditInvocationRequest[]}{
 const requests:SecurityAuditInvocationRequest[]=[];let hunter=0;
 const slowMs=Number(process.env.FACTORY_NATIVE_AUDIT_SLOW_INVOCATIONS_MS??0)>0?Number(process.env.FACTORY_NATIVE_AUDIT_SLOW_INVOCATIONS_MS):0;
 return {requests,invoker:{
  async invoke(request):Promise<SecurityAuditInvocationResult>{
   requests.push(request);
   if(slowMs>0)await new Promise(resolveDelay=>setTimeout(resolveDelay,slowMs));
   return {instanceId:request.instanceId,agentRunId:request.instanceId,agentId:request.agentId,engine:request.engine,modelId:request.modelId,sessionId:`sim-${request.instanceId}`,handoffId:request.handoffId,status:"succeeded",output:simulatedOutput(request,()=>{hunter+=1;return hunter;}),startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),fingerprint:request.fingerprint,crossEngineVerified:false,providerError:null};
  }
 }};
}
const PROFILE_BUDGETS:{[K in "quick"|"standard"|"deep"]:{maxInvocations:number;maxDurationMs:number}}={
 quick:{maxInvocations:12,maxDurationMs:600000},
 standard:{maxInvocations:30,maxDurationMs:900000},
 deep:{maxInvocations:60,maxDurationMs:1800000}
};
function rosterFor():SecurityAuditRosterEntry[]{
 const engineByAgent:Record<string,"opencode"|"claude">={architect:"opencode",reverse:"claude",implementer:"opencode",reviewer:"claude",build:"opencode",tester:"claude","cloud-arbiter":"opencode"};
 return (["architect","build","implementer","reviewer","tester","reverse","cloud-arbiter"] as const).map(agentId=>({agentId,engine:engineByAgent[agentId]!,modelId:engineByAgent[agentId]==="opencode"?"opencode-go/mimo-v2.6-flash":"anthropic/claude-sonnet-4-5"}));
}

const defs=[
 {name:"audit_status",description:"Estado del flujo de auditoría de seguridad nativo (simulación disponible; real bloqueada).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"audit_run_simulated",description:"Ejecuta el orquestador real completo (reconocimiento, cobertura, hunters, críticos, verificación, consolidación, presupuestos, reportes) contra un fixture temporal con invoker determinista; sin motores ni gasto. Perfil quick, standard o deep.",inputSchema:{type:"object",properties:{profile:{type:"string",enum:["quick","standard","deep"]}},additionalProperties:false}},
 {name:"audit_run_real",description:"Ejecución real contra motores: bloqueada hasta autorización de presupuesto y paridad certificada.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"audit_cancel_run",description:"Cancela un run de auditoría en curso (otra sesión): marca cancelled_by_user y el orquestador lo detecta y detiene la simulación.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"audit_get_run",description:"Consulta un run de auditoría persistido en la BD aislada (procedencia runtime).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"audit_remediation_cycle_simulated",description:"Ciclo completo de remediación/revalidación en simulación: auditoría simulada → cambio remediador → remediación vinculada → plan de revalidación → verificación focalizada con doble verificador determinista → transición verified_fixed con evidencia. Sin motores ni gasto.",inputSchema:{type:"object",properties:{},additionalProperties:false}}
];

async function call(name:unknown,a:unknown){
 if(!a||typeof a!=="object"||Array.isArray(a))throw Error("Invalid arguments");
 const args=a as Record<string,unknown>;
 if(name==="audit_status"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  return {mode:"security-audit-native",realExecution:false,authorizesExecution:false,simulation:{orchestrator:"real (security-audit-orchestrator.ts)",policy:"source-only",profile:"quick",budget:{maxInvocations:12,maxConcurrency:1}},blocked:REAL_BLOCK};
 }
 if(name==="audit_run_simulated"){
  if(Object.keys(args).some(k=>k!=="profile"))throw Error("Unexpected arguments");
  if("profile" in args&&!["quick","standard","deep"].includes(String(args.profile)))throw Error("Perfil inválido; usa quick, standard o deep (fail-closed).");
  const profile="profile" in args?String(args.profile) as "quick"|"standard"|"deep":"quick";
  const budget=PROFILE_BUDGETS[profile];
  const fixture=mkdtempSync(join(tmpdir(),"factory-native-audit-fixture-"));
  try{
   mkdirSync(join(fixture,"src","api"),{recursive:true});
   mkdirSync(join(fixture,"src","lib"),{recursive:true});
   writeFileSync(join(fixture,"src","api","handler.ts"),"export const handle = () => 1;\n");
   writeFileSync(join(fixture,"src","api","util.ts"),"export const util = () => 2;\n");
   writeFileSync(join(fixture,"src","lib","index.ts"),"export const lib = () => 3;\n");
   writeFileSync(join(fixture,"README.md"),"readme\n");
   const {invoker,requests}=simulatedInvoker();
   const logs:{area:string;kind:string;message:string}[]=[];
   const runId="sim-"+randomUUID();
   const db=getFactoryDatabase();
   // Cancelación inter-proceso: el orquestador consulta el registro real del
   // run; otra sesión puede marcar cancelled_by_user y la simulación se
   // detiene en el siguiente punto de control del orquestador.
   const cancelled=()=>{try{const row=getSecurityAuditRun(db,runId);return row?.runStatus==="incomplete"&&row.incompleteReason==="cancelled_by_user";}catch{return false;}};
   const outcome=await runSecurityAuditOrchestrator(
    {db,invoker,log:e=>{logs.push({area:e.area,kind:e.kind,message:e.message});},isCancelled:cancelled},
    {runId,projectPath:fixture,profile,intent:"full_audit",scope:{kind:"directory",scopePaths:["src/api","src/lib"]},budget:{maxInvocations:budget.maxInvocations,maxConcurrency:1,maxDurationMs:budget.maxDurationMs},sourceRef:null,sourceDirty:false,roster:rosterFor(),priorRuns:[]}
   );
   return {simulation:true,profile,runId:outcome.runId,status:outcome.status,incompleteReason:outcome.incompleteReason,incompleteReasons:outcome.incompleteReasons,phasesComplete:outcome.phasesComplete,pendingUnits:outcome.pendingUnits,unvalidatedFingerprints:outcome.unvalidatedFingerprints,ledgerValidator:outcome.ledgerValidator,findingsValidator:outcome.findingsValidator,invocations:requests.length,invocationsByPhase:requests.reduce<Record<string,number>>((acc,r)=>{acc[String(r.phase)]=(acc[String(r.phase)]??0)+1;return acc;},{}),engines:[...new Set(requests.map(r=>r.engine))],provenance:"simulated",note:"Orquestador real ejecutado con invoker determinista sobre fixture temporal; persistido en la BD aislada. NO es certificación: la ejecución real sigue bloqueada.",blocked:REAL_BLOCK,logsTail:logs.slice(-10)};
  }finally{
   rmSync(fixture,{recursive:true,force:true});
  }
 }
 if(name==="audit_run_real"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  return {blocked:true,reason:REAL_BLOCK,authorizesExecution:false};
 }
 if(name==="audit_cancel_run"){
  const runId=typeof args.runId==="string"&&args.runId.trim()&&args.runId.length<=64?args.runId:null;
  if(!runId)throw Error("runId inválido");
  const db=getFactoryDatabase();
  const row=getSecurityAuditRun(db,runId);
  if(!row)throw Error("Run de auditoría no encontrado: "+runId);
  if(row.runStatus!=="in_progress")throw Error("El run no está en curso ("+row.runStatus+"): "+runId);
  updateSecurityAuditRunStatus(db,runId,"incomplete","cancelled_by_user");
  return {runId,cancelled:true,provenance:"runtime",note:"Marcado cancelled_by_user; el orquestador en curso lo detecta y detiene la ejecución en su siguiente punto de control."};
 }
 if(name==="audit_remediation_cycle_simulated"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const fixture=mkdtempSync(join(tmpdir(),"factory-native-remediation-fixture-"));
  try{
   mkdirSync(join(fixture,"src","api"),{recursive:true});
   mkdirSync(join(fixture,"src","lib"),{recursive:true});
   writeFileSync(join(fixture,"src","api","handler.ts"),"export const handle = () => 1;\n");
   writeFileSync(join(fixture,"src","api","util.ts"),"export const util = () => 2;\n");
   writeFileSync(join(fixture,"src","lib","index.ts"),"export const lib = () => 3;\n");
   writeFileSync(join(fixture,"README.md"),"readme\n");
   const db=getFactoryDatabase();
   // 1) Auditoría simulada completa (la que produce el hallazgo confirmado)
   const {invoker,requests}=simulatedInvoker();
   const auditRunId="sim-"+randomUUID();
   const auditOutcome=await runSecurityAuditOrchestrator(
    {db,invoker,log:()=>{},isCancelled:()=>false},
    {runId:auditRunId,projectPath:fixture,profile:"quick",intent:"full_audit",scope:{kind:"directory",scopePaths:["src/api","src/lib"]},budget:{maxInvocations:12,maxConcurrency:1,maxDurationMs:600000},sourceRef:null,sourceDirty:false,roster:rosterFor(),priorRuns:[]}
   );
   if(auditOutcome.status!=="complete")throw Error("La auditoría simulada no completó ("+auditOutcome.status+"); no hay base para remediar.");
   const confirmed=listSecurityAuditFindings(db,auditRunId).find(f=>f.verdict==="confirmed");
   if(!confirmed||typeof confirmed.fingerprint!=="string")throw Error("La simulación no produjo hallazgos confirmados; nada que remediar.");
   const fingerprint=confirmed.fingerprint;
   // 2) Cambio remediador simulado sobre la ruta del hallazgo (archivo cambia de hash)
   writeFileSync(join(fixture,"src","api","handler.ts"),"export const handle = () => { verifyOwnershipOrReject(); return 1; };\n");
   // 3) Ejecución vinculada de remediación (ledger de ejecuciones) exitosa y POSTERIOR
   // Margen temporal explícito: el contrato exige finishedAt estrictamente posterior.
   await new Promise(resolveMargin=>setTimeout(resolveMargin,120));
   const executionRunId="sim-rem-"+randomUUID();
   createExecutionRecords(
    {id:executionRunId,threadId:null,roundNumber:1,configurationSnapshot:{securityRemediation:{auditRunId,fingerprints:[fingerprint]}} as never,continuityContext:"",projectPath:fixture,instructions:"Remediación simulada del hallazgo "+fingerprint,status:"queued",startedAt:new Date().toISOString()},
    []);
   updateExecutionRun(executionRunId,"succeeded",true);
   // 4) Registro de remediación y transición a in_progress
   createSecurityAuditRemediation(db,{runId:auditRunId,fingerprint,executionRunId});
   transitionSecurityAuditRemediation(db,auditRunId,fingerprint,"in_progress");
   // 5) Plan de revalidación con el mecanismo original (exige todo el contrato)
   const plan=await prepareFocusedRevalidation({db,getExecution:getExecutionSnapshot,roster:rosterFor(),auditRunId,fingerprint});
   // 6) Ejecución dedicada "queued" para la revalidación, sellada con el hash del plan
   const planSha256=createHash("sha256").update(JSON.stringify(plan)).digest("hex");
   const focusedExecutionRunId="sim-foc-"+randomUUID();
   createExecutionRecords(
    {id:focusedExecutionRunId,threadId:null,roundNumber:1,configurationSnapshot:{focusedRevalidation:{planSha256}} as never,continuityContext:"",projectPath:fixture,instructions:"Revalidación focalizada simulada del hallazgo "+fingerprint,status:"queued",startedAt:new Date().toISOString()},
    []);
   // 7) Verificación focalizada con verificador determinista "fixed" (doble, cross-engine)
   const rejectedRecord={fingerprint,verdict:"rejected",title:"Reclamo descartado tras remediación simulada",description:"La ruta remediada cierra la frontera antes del cambio.",claimed_root_cause:"causa original alegada",trace:[{kind:"entrypoint",file:"src/api/handler.ts",line:1,scope:"handle",description:"Entrada de atacante."}],evidence:[{file:"src/api/handler.ts",line:1,description:"Comprobación de propiedad presente tras la remediación."}],reason:"la comprobación ahora precede al cambio"};
   // Evidencia de lectura nativa: hash de la línea remediada (verificador determinista
   // "leyó" el archivo; el runner valida el hash contra la captura real del archivo).
   const remediatedLine="export const handle = () => { verifyOwnershipOrReject(); return 1; };";
   const nativeCheck={file:"src/api/handler.ts",line:1,lineSha256:focusedLineSha256(remediatedLine)};
   beginFocusedVerificationLedger(db,focusedExecutionRunId,plan);
   const focusedOutcome=await runFocusedVerification({
    plan,
    originalRecord:confirmed.payload,
    invoke:async request=>{
     // Identidad de ejecución por intento: fila de agente propia del ledger de ejecuciones
     appendExecutionAgent({id:request.instanceId,runId:focusedExecutionRunId,agentId:request.verifier.agentId,engine:request.verifier.engine,modelId:request.verifier.modelId,permissionProfile:"read-only",status:"queued"});
     chargeFocusedVerificationAttempt(db,focusedExecutionRunId,request);
     const sessionId="fs-"+randomUUID();
     updateExecutionAgent(request.instanceId,{status:"succeeded",sessionId});
     const result={instanceId:request.instanceId,agentRunId:request.instanceId,handoffId:"FH-"+randomUUID(),sessionId,verifier:request.verifier,status:"succeeded" as const,
      output:JSON.stringify({fingerprint,decision:"fixed",record:rejectedRecord,source_checks:[{file:"src/api/handler.ts",line:1,quote:"verifyOwnershipOrReject();"}]}),
      nativeSourceChecks:[nativeCheck]};
     recordFocusedEngineResult(db,focusedExecutionRunId,result);
     return result;
    },
    onReceipt:receipt=>acceptFocusedVerificationReceipt(db,focusedExecutionRunId,receipt)
   });
   finishFocusedVerificationLedger(db,focusedExecutionRunId,focusedOutcome);
   // 7) Transición final con evidencia real de revalidación
   if(focusedOutcome.status!=="evidence_ready")throw Error("La revalidación focalizada no produjo evidencia lista ("+focusedOutcome.status+" — "+(focusedOutcome.reason??"sin motivo")+"; intentos "+focusedOutcome.attempted+"; recibos "+focusedOutcome.receipts.length+"); no se marca verified_fixed.");
   transitionSecurityAuditRemediation(db,auditRunId,fingerprint,"verified_fixed",focusedOutcome.receipts);
   return {simulation:true,auditRunId,fingerprint,auditInvocations:requests.length,focusedStatus:focusedOutcome.status,attempted:focusedOutcome.attempted,receipts:focusedOutcome.receipts.length,remediationState:"verified_fixed",provenance:"simulated",note:"Ciclo completo de remediación/revalidación ejecutado con los mecanismos originales y verificador determinista sobre fixture temporal; NO es una remediación real: la ejecución real sigue bloqueada.",blocked:REAL_BLOCK};
  }finally{
   rmSync(fixture,{recursive:true,force:true});
  }
 }
 if(name==="audit_get_run"){
  const runId=typeof args.runId==="string"&&args.runId.trim()&&args.runId.length<=64?args.runId:null;
  if(!runId)throw Error("runId inválido");
  const row=getSecurityAuditRun(getFactoryDatabase(),runId);
  if(!row)throw Error("Run de auditoría no encontrado: "+runId);
  // Modalidad de ejecución persistida junto al registro: los runId "sim-*"
  // SOLO los genera audit_run_simulated. Una simulación permanece
  // identificada como tal en consulta, recuperación y exportación; no puede
  // reetiquetarse como auditoría real.
  const executionMode=runId.startsWith("sim-")?"simulation":(runId.startsWith("real-")?"real":"unknown");
  return {runId:row.runId,status:row.runStatus,profile:row.profile,projectPath:row.projectPath,sourceRef:row.sourceRef,sourceDirty:row.sourceDirty,executionMode,provenance:"runtime",note:"Registro persistido por el orquestador en la BD aislada. La procedencia runtime describe el REGISTRO; la modalidad de ejecución ("+executionMode+") describe cómo se produjo: una simulación no equivale a una auditoría real y así permanece en toda su trazabilidad."};
 }
 throw Error("Unknown or disabled tool");
}

const send=(m:unknown)=>process.stdout.write(JSON.stringify(m)+"\n");
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let m;try{if(line.length>200000)throw Error();m=JSON.parse(line);}catch{send({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid request"}});continue;}
 if(!m||m.jsonrpc!=="2.0"||typeof m.method!=="string"||!("id" in m))continue;
 const reply=(result:unknown)=>send({jsonrpc:"2.0",id:m.id,result});
 if(m.method==="initialize")reply({protocolVersion:m.params?.protocolVersion??"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"factory-audit",version:"0.1.0"}});
 else if(m.method==="ping")reply({});
 else if(m.method==="tools/list")reply({tools:defs});
 else if(m.method==="tools/call"){try{reply({isError:false,content:[{type:"text",text:JSON.stringify(await call(m.params?.name,m.params?.arguments??{}))}]});}catch(e){reply({isError:true,content:[{type:"text",text:e instanceof Error?e.message:"Rejected"}]});}}
 else send({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Method not found"}});
}
