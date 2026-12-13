import {createInterface} from "node:readline";
import {randomUUID,createHash} from "node:crypto";
import {homedir} from "node:os";
import {join,resolve,dirname} from "node:path";
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync,readFileSync,existsSync,appendFileSync,chmodSync,statSync,lstatSync,renameSync} from "node:fs";
import {tmpdir} from "node:os";
import {spawn,type ChildProcess} from "node:child_process";
import {createServer as netServer,connect as netConnect} from "node:net";
import {request as httpRequest} from "node:http";
import {fileURLToPath} from "node:url";
import {routerGuard,routerReserve,routerSettle,listFamrCandidates,issueGatewayCredential,revokeGatewayCredential,revokeGatewayCredentialsForRun,gatewayCredentialUsage,gatewayCredentialDecisionLink,type GuardResult} from "./router-guard.mjs";
import {sandboxEnabledFromEnv,activeSandboxGrant,buildSandboxCommand,appendSandboxReceipt,findBwrap,prepareSandboxExecutorRoot,buildSandboxEnv,sandboxServerBlockReason,sandboxGrantsPath,type SandboxGrant} from "./sandbox.mjs";
import {runClaudeNative} from "./claude-adapter.mjs";
import {runClaudeViaAdapter,validateLoopbackGatewayUrl,modelIdentityMatches} from "./claude-subprocess.mjs";
// Misión IV §5: el banner del bundle reescribe import.meta.url (shim de
// validadores), así que new URL("./claude-adapter.mjs", import.meta.url)
// apuntaba a un archivo inexistente y el hijo moría al instante. Se resuelve
// desde argv[1] (ruta real de este servidor empaquetado).
// Misión VI §2: log diagnóstico opt-in con permisos privados (0600),
// retención acotada (rota conservando la mitad final al superar 256KiB) y
// redacción de patrones con pinta de secreto. Jamás persiste contenido sin
// estos límites; sin la variable, no escribe nada.
function auditDebugLog(line:string):void{
 const path=process.env.FACTORY_AUDIT_DEBUG_LOG; if(!path)return;
 try{
  const clean=line.replace(/sk-[A-Za-z0-9_-]{8,}/g,"sk-[REDACTED]").replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi,"$1=[REDACTED]");
  try{const lst=lstatSync(path);if(lst.isSymbolicLink())return;}catch{}
  if(existsSync(path)){
   try{chmodSync(path,0o600);}catch{}
   try{const sz=statSync(path).size;if(sz>262144){const tail=readFileSync(path).subarray(Math.floor(sz/2)).toString();writeFileSync(path,tail,{mode:0o600});}}catch{}
  }
  appendFileSync(path,clean+"\n",{mode:0o600});
 }catch{}
}

function adapterPathFromArgv():string{
 try{const self=process.argv[1]; if(self) return join(dirname(realpathSync(self)),"claude-adapter.mjs");}catch{}
 return fileURLToPath(new URL("./claude-adapter.mjs",import.meta.url));
}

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
// Misión III §1: estado nativo unificado (FACTORY_NATIVE_STATE_DIR > FACTORY_STATE_DIR).
import {resolveNativeStateDir} from "./state-dir.mjs";
import {applyProjectProfileAssignments} from "./project-activation.mjs";
const _nativeState=resolveNativeStateDir()!;
const explicitStateDir=_nativeState.dir;
const explicitReal=_nativeState.dir;
const famrDbPath=join(explicitReal,"control-center","control-center.sqlite");
const {getFactoryDatabase,createExecutionRecords,createWorkThread,updateExecutionRun,updateExecutionAgent,appendExecutionAgent,getExecutionSnapshot,listAssignments}=await import("../../control-center/src/api/database.js");
const {runSecurityAuditOrchestrator}=await import("../../control-center/src/api/security-audit-orchestrator.js");
const {getSecurityAuditRun,updateSecurityAuditRunStatus,listSecurityAuditFindings,createSecurityAuditRemediation,transitionSecurityAuditRemediation,recordSecurityAuditInvocation,finishSecurityAuditInvocation,setSecurityAuditInvocationSession,setSecurityAuditInvocationFamrEvidence,loadSecurityAuditWorkState}=await import("../../control-center/src/api/security-audit-persistence.js");
const {prepareFocusedRevalidation}=await import("../../control-center/src/api/security-audit-focused-revalidation.js");
const {beginFocusedVerificationLedger,chargeFocusedVerificationAttempt,recordFocusedEngineResult,acceptFocusedVerificationReceipt,finishFocusedVerificationLedger}=await import("../../control-center/src/api/security-audit-focused-ledger.js");
const {runFocusedVerification}=await import("../../control-center/src/api/security-audit-focused-runner.js");
const {focusedLineSha256}=await import("../../control-center/src/api/security-audit-focused-native.js");
const {buildOpenCodePermissionRules,buildNativeReadOnlyPermissionRules}=await import("../../control-center/src/api/opencode-permissions.js");
const {resolveSecurityAuditRunDirectory}=await import("../../control-center/src/api/security-audit-artifacts.js");
const {prepareFactoryOpenCodeEnvironment}=await import("../../control-center/src/api/opencode-environment.js");
const {extractCanonicalOpenCodeAssistantText,extractOpenCodeTokenUsage}=await import("../../control-center/src/api/orchestration.js");
const {validateOpenCodeTurnResult}=await import("../../control-center/src/api/opencode-turn-result.js");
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
const SPECIALIST_IDS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
// A1 — MODALIDAD DE EJECUCIÓN establecida por el RUNTIME (nunca por argumentos
// del modelo ni por reetiquetado) y persistida como artefacto estructural del
// run junto a los oficiales. simulation: invoker determinista (nunca motores).
// contract-test: ruta productiva contra binario de contrato (override explícito
// del operador de pruebas; demuestra cableado, NO evidencia productiva).
// real: ruta productiva sin override, contra el motor real autorizado.
// El certificador productivo exige artefacto mode=real sin binario de contrato;
// su ausencia o inconsistencia bloquea (fail-closed).
interface ExecutionModeArtifact{kind:"simulation"|"contract-test"|"real";recordedAt:string;contractBinary:boolean;budgetTokens:number|null;tokensUsed:number|null;tokensByEngine?:{claude:number;opencode:number};unknownUsageTurns?:number;runId:string;maxDurationMs?:number|null;maxInvocations?:number|null}
function persistExecutionMode(runId:string,projectPath:string,artifact:ExecutionModeArtifact):void{
 const layout=resolveSecurityAuditRunDirectory(runId,projectPath);
 writeFileSync(join(layout.runDir,"native-execution-mode.json"),JSON.stringify(artifact)+"\n",{mode:0o600});
}
function readExecutionMode(runId:string):ExecutionModeArtifact|null{
 try{
  const layout=resolveSecurityAuditRunDirectory(runId);
  const parsed=JSON.parse(readFileSync(join(layout.runDir,"native-execution-mode.json"),"utf8")) as Partial<ExecutionModeArtifact>;
  // Identidad ESTRICTA: el artefacto debe declarar exactamente este runId;
  // un artefacto movido, copiado o rehecho sobre otro run no tiene autoridad.
  if(typeof parsed.runId!=="string"||parsed.runId!==runId)return null;
  if(parsed.kind!=="simulation"&&parsed.kind!=="contract-test"&&parsed.kind!=="real")return null;
  // Misión X §1: el desglose por motor se valida ESTRICTO y COMPLETO (ambos
  // subtotales enteros >= 0) o se descarta entero; un desglose parcial o
  // malformado jamás se interpreta como cero en un motor.
  const tbe=(parsed as {tokensByEngine?:{claude?:unknown;opencode?:unknown}}).tokensByEngine;
  const tokensByEngine=tbe&&Number.isSafeInteger(tbe.claude)&&Number.isSafeInteger(tbe.opencode)&&(tbe.claude as number)>=0&&(tbe.opencode as number)>=0?{claude:tbe.claude as number,opencode:tbe.opencode as number}:undefined;
  return {kind:parsed.kind,recordedAt:String(parsed.recordedAt??""),contractBinary:Boolean(parsed.contractBinary),tokensByEngine,budgetTokens:typeof parsed.budgetTokens==="number"&&Number.isFinite(parsed.budgetTokens)?parsed.budgetTokens:null,tokensUsed:typeof parsed.tokensUsed==="number"&&Number.isFinite(parsed.tokensUsed)?parsed.tokensUsed:null,unknownUsageTurns:typeof parsed.unknownUsageTurns==="number"&&Number.isSafeInteger(parsed.unknownUsageTurns)&&parsed.unknownUsageTurns>=0?parsed.unknownUsageTurns:null,maxDurationMs:typeof parsed.maxDurationMs==="number"&&Number.isSafeInteger(parsed.maxDurationMs)&&parsed.maxDurationMs>0?parsed.maxDurationMs:null,maxInvocations:typeof parsed.maxInvocations==="number"&&Number.isSafeInteger(parsed.maxInvocations)&&parsed.maxInvocations>0?parsed.maxInvocations:null,runId};
 }catch{return null;}
}

// ── Misión VIII §1/§2: ledger de segmentos y reconciliación explícita ──
// Cada segmento de ejecución (fresco o reanudado) APPENDS un registro de
// procedencia al ledger del run ANTES de invocar: jamás se sobrescribe la
// evidencia de segmentos anteriores con un único artefacto. La relación
// auditoría→segmento→identidad gateway queda además persistida en BD vía
// execution_runs.configuration_snapshot_json.securityAuditGateway.auditRunId
// (creada por el runtime), y la reconciliación la lee como autoridad —
// nunca una coincidencia de prefijos de thread como única fuente.
interface AuditSegmentRecord{segment:number;runId:string;kind:"simulation"|"contract-test"|"real";contractBinary:boolean;execId:string|null;startedAt:string;profile:string;maxDurationMs:number;maxInvocations:number;budgetTokens:number|null;resumedFrom:string|null}
function segmentLedgerPath(runId:string,projectPath?:string):string{return join(resolveSecurityAuditRunDirectory(runId,projectPath).runDir,"native-segments.json");}
function readSegmentLedger(runId:string,projectPath?:string):{records:AuditSegmentRecord[];error:string|null}{
 try{
  const text=readFileSync(segmentLedgerPath(runId,projectPath),"utf8");
  const parsed=JSON.parse(text) as {records?:unknown};
  if(!Array.isArray(parsed.records))return {records:[],error:"ledger sin lista records"};
  const records:AuditSegmentRecord[]=[];
  for(const r of parsed.records as Array<Record<string,unknown>>){
   if(typeof r.segment!=="number"||r.runId!==runId||(r.kind!=="simulation"&&r.kind!=="contract-test"&&r.kind!=="real")||typeof r.startedAt!=="string")return {records:[],error:"registro de segmento ilegible"};
   records.push({segment:r.segment,runId,kind:r.kind,contractBinary:r.contractBinary===true,execId:typeof r.execId==="string"&&r.execId?r.execId:null,startedAt:r.startedAt,profile:String(r.profile??""),maxDurationMs:typeof r.maxDurationMs==="number"?r.maxDurationMs:0,maxInvocations:typeof r.maxInvocations==="number"?r.maxInvocations:0,budgetTokens:typeof r.budgetTokens==="number"?r.budgetTokens:null,resumedFrom:typeof r.resumedFrom==="string"?r.resumedFrom:null});
  }
  return {records,error:null};
 }catch(e){
  if((e as NodeJS.ErrnoException).code==="ENOENT")return {records:[],error:null};
  return {records:[],error:"ledger ilegible: "+String(e)};
 }
}
function appendSegmentRecord(rec:AuditSegmentRecord,projectPath?:string):void{
 const {records,error}=readSegmentLedger(rec.runId,projectPath);
 if(error)throw Error("segment_ledger_unreadable: "+error+" (fail-closed: sin procedencia escribible no se invoca).");
 records.push(rec);
 const path=segmentLedgerPath(rec.runId,projectPath);
 const tmp=path+".tmp-"+randomUUID().slice(0,8);
 writeFileSync(tmp,JSON.stringify({records},null,1)+"\n",{mode:0o600});
 renameSync(tmp,path);
}
interface SegmentReconciliation{execIds:string[];knownTokens:number;unknownRequests:number;settledUnknown:number;settledUnknownReservedTokens:number;pending:number;settled:number;directSettledUnknown:number;directSettledUnknownReservedTokens:number;directPending:number;inconsistent:boolean;problems:string[]}
function reconcileAuditSegments(db:ReturnType<typeof getFactoryDatabase>,runId:string,ledgerRecords:AuditSegmentRecord[],strictRouterTables=false):SegmentReconciliation{
 // Sin tablas router: el gateway jamás escribió en esta BD. Para modalidad
 // real con segmentos gateway eso es INCONSISTENTE (bloquea); en contrato/
 // simulación (donde la modalidad ya bloquea por sí misma) cuenta como cero
 // actividad gateway, jamás como PASS de consumo real.
 const problems:string[]=[];let inconsistent=false;
 const execIds=new Set<string>();
 try{
  const rows=db.prepare("SELECT id,configuration_snapshot_json FROM execution_runs WHERE json_extract(configuration_snapshot_json,'$.securityAuditGateway.auditRunId') = ?").all(runId) as Array<{id:string;configuration_snapshot_json:unknown}>;
  for(const r of rows){if(typeof r.id==="string"&&r.id)execIds.add(r.id);}
 }catch(e){inconsistent=true;problems.push("execution_runs ilegible: "+String(e));}
 for(const rec of ledgerRecords){if(rec.execId)execIds.add(rec.execId);}
 let knownTokens=0,unknownRequests=0;
 let routerTablesPresent=true;
 try{const t=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('router_decisions','router_budget_reservations')").all() as Array<{name:string}>;routerTablesPresent=t.length>=2;}catch{routerTablesPresent=false;}
 if(!routerTablesPresent&&strictRouterTables&&execIds.size){inconsistent=true;problems.push("tablas router ausentes con segmentos gateway registrados");}
 if(execIds.size&&routerTablesPresent){
  const marks=[...execIds].map(()=>"?" ).join(",");
  try{
   const drows=db.prepare(`SELECT snapshot_json FROM router_decisions WHERE thread_id IN (${marks})`).all(...execIds) as Array<{snapshot_json:unknown}>;
   const prefixes=new Set<string>();
   for(const r of drows){
    try{const snap=JSON.parse(String(r.snapshot_json??"{}")) as {identity?:{credentialPrefix?:unknown}};
     const pfx=snap?.identity?.credentialPrefix;
     if(typeof pfx!=="string"||!pfx){inconsistent=true;problems.push("decisión de segmento sin credentialPrefix legible");}
     else prefixes.add(pfx);
    }catch{inconsistent=true;problems.push("snapshot de decisión ilegible");}
   }
   for(const pfx of prefixes){
    const u=gatewayCredentialUsage(famrDbPath,pfx);
    if(!u){inconsistent=true;problems.push("uso de credencial ilegible para "+pfx);continue;}
    knownTokens+=u.inputTokens+u.outputTokens+u.cacheReadTokens+u.cacheCreationTokens;
    unknownRequests+=u.unknownRequests;
   }
  }catch(e){inconsistent=true;problems.push("router_decisions ilegible: "+String(e));}
 }
 let settledUnknown=0,settledUnknownReservedTokens=0,pending=0,settled=0;
 if(execIds.size&&routerTablesPresent){
  try{
   const marks=[...execIds].map(()=>"?" ).join(",");
   const rrows=db.prepare(`SELECT state,COUNT(*) AS n,SUM(max_tokens) AS res FROM router_budget_reservations WHERE thread_id IN (${marks}) GROUP BY state`).all(...execIds) as Array<{state:string;n:number;res:number|null}>;
   for(const r of rrows){
    if(r.state==="settled_unknown"){settledUnknown+=r.n;settledUnknownReservedTokens+=typeof r.res==="number"?r.res:0;}
    else if(r.state==="reserved")pending+=r.n;
    else if(r.state==="settled")settled+=r.n;
   }
  }catch(e){inconsistent=true;problems.push("router_budget_reservations ilegible: "+String(e));}
 }
 // Misión X §1: reservas DIRECTAS del run principal (decisiones del guard
 // del invocador con thread_id=runId, p. ej. fallos del adaptador Claude u
 // OpenCode fuera del gateway). Son un conjunto disjunto de las de segmento
 // (thread=auditgw-<execId>) y deben reconciliarse igual: un
 // settled_unknown directo jamás puede quedar invisible para semilla ni
 // certificador.
 let directSettledUnknown=0,directSettledUnknownReservedTokens=0,directPending=0;
 if(routerTablesPresent){
  try{
   const drows=db.prepare("SELECT state,COUNT(*) AS n,SUM(max_tokens) AS res FROM router_budget_reservations WHERE thread_id = ? GROUP BY state").all(runId) as Array<{state:string;n:number;res:number|null}>;
   for(const r of drows){
    if(r.state==="settled_unknown"){directSettledUnknown+=r.n;directSettledUnknownReservedTokens+=typeof r.res==="number"?r.res:0;}
    else if(r.state==="reserved")directPending+=r.n;
   }
  }catch(e){inconsistent=true;problems.push("reservas directas del run ilegibles: "+String(e));}
 }
 return {execIds:[...execIds],knownTokens,unknownRequests,settledUnknown,settledUnknownReservedTokens,pending,settled,directSettledUnknown,directSettledUnknownReservedTokens,directPending,inconsistent,problems};
}
// ── Misión VIII §3: lock de reanudación con propiedad verificable ──
function pidIsAlive(pid:number):boolean{
 try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code==="EPERM";}
}
function acquireResumeLock(lockPath:string):string{
 const token=randomUUID();
 const payload=JSON.stringify({token,pid:process.pid,at:new Date().toISOString()})+"\n";
 const tryCreate=()=>{writeFileSync(lockPath,payload,{flag:"wx",mode:0o600});};
 try{tryCreate();return token;}catch(e){
  if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;
 }
 // Existe un lock: jamás se elimina por antigüedad. Solo se roba si su
 // propietario (pid registrado) está DEMOSTRABLEMENTE muerto.
 let ownerPid=0;
 try{const cur=JSON.parse(readFileSync(lockPath,"utf8")) as {pid?:unknown};if(typeof cur.pid==="number"&&Number.isSafeInteger(cur.pid)&&cur.pid>0)ownerPid=cur.pid;}catch{}
 if(!ownerPid)throw Error("resume_locked_unreadable: lock sin propietario verificable; no se elimina a ciegas (fail-closed, recuperación manual del operador).");
 if(pidIsAlive(ownerPid))throw Error("resume_locked: segmento de reanudación activo (pid "+ownerPid+"); espera a que termine.");
 try{renameSync(lockPath,lockPath+".stale-"+randomUUID().slice(0,8));}catch{throw Error("resume_locked: no se pudo apartar el lock de un propietario muerto (fail-closed).");}
 try{tryCreate();}catch{throw Error("resume_locked: otro proceso adquirió el lock durante la recuperación (fail-closed).");}
 return token;
}
function releaseResumeLock(lockPath:string|null,token:string):void{
 if(!lockPath||!token)return;
 try{const cur=JSON.parse(readFileSync(lockPath,"utf8")) as {token?:unknown};if(cur.token===token)rmSync(lockPath,{force:true});}catch{}
}
// ── Misión VIII §4: ventana configurable SOLO desde el primer segmento ──
function resolveFreshProfileBudget(profile:"quick"|"standard"|"deep"):{maxInvocations:number;maxDurationMs:number}{
 const base=PROFILE_BUDGETS[profile];
 let maxDurationMs=base.maxDurationMs,maxInvocations=base.maxInvocations;
 const envDur=process.env.FACTORY_NATIVE_AUDIT_MAX_DURATION_MS;
 if(envDur!==undefined){const v=Number(envDur);if(!Number.isSafeInteger(v)||v<60000||v>7200000)throw Error("FACTORY_NATIVE_AUDIT_MAX_DURATION_MS inválido: entero 60000..7200000 ms (fail-closed).");maxDurationMs=v;}
 const envInv=process.env.FACTORY_NATIVE_AUDIT_MAX_INVOCATIONS;
 if(envInv!==undefined){const v=Number(envInv);if(!Number.isSafeInteger(v)||v<1||v>500)throw Error("FACTORY_NATIVE_AUDIT_MAX_INVOCATIONS inválido: entero 1..500 (fail-closed).");maxInvocations=v;}
 return {maxInvocations,maxDurationMs};
}
/** Roster productivo: motores y modelos AUTORITATIVOS de las asignaciones de la BD (nunca argumentos). */
function rosterFromAssignments():SecurityAuditRosterEntry[]{
 // RC7 §3: roster EFECTIVO del proyecto (perfil aplicado si el proyecto está
 // activado; si no, asignaciones globales intactas).
 const rows=applyProjectProfileAssignments(listAssignments().filter(a=>(a.engine==="opencode"||a.engine==="claude")&&a.enabled&&SPECIALIST_IDS.has(a.agentId)) as Array<{agentId:string;engine:string;modelId:string;[k:string]:unknown}>,process.cwd()).assignments;
 const byAgent=new Map(rows.map(a=>[a.agentId,{engine:a.engine as "opencode"|"claude",modelId:a.modelId}]));
 const missing=(["architect","build","implementer","reviewer","tester","reverse","cloud-arbiter"] as const).filter(id=>!byAgent.has(id));
 if(missing.length)throw Error("Asignaciones insuficientes para el roster de auditoría; faltan: "+missing.join(", ")+". Sin modelo autoritativo no se ejecuta.");
 return (["architect","build","implementer","reviewer","tester","reverse","cloud-arbiter"] as const).map(agentId=>{
  const entry=byAgent.get(agentId)!;
  return {agentId,engine:entry.engine,modelId:entry.modelId};
 });
}
/** Motor claude en la ruta productiva: sin adaptador SDK nativo aún, falla
 * cerrado salvo en modo contrato (override de binario explícito del operador
 * de pruebas), donde ambos motores se enrutan al binario de contrato. */
const CONTRACT_BINARY=process.env.FACTORY_NATIVE_AUDIT_REAL_BINARY;
/** Perfil autorizado: el motor auxiliar debe estar habilitado en profiles.json (humano). */
function auxEngineEnabled():boolean{
 try{
  const parsed=JSON.parse(readFileSync(join(dirname(explicitStateDir),"profiles.json"),"utf8")) as {active?:unknown;profiles?:Record<string,Record<string,unknown>>};
  const entry=parsed.profiles&&typeof parsed.active==="string"?parsed.profiles[parsed.active]:undefined;
  return !entry||entry.auxEngine===undefined||entry.auxEngine==="opencode-go";
 }catch{return true;} // sin archivo: valores por defecto (opencode-go habilitado)
}
function freePort():Promise<number>{return new Promise((resolvePort,rejectPort)=>{const s=netServer();s.on("error",rejectPort);s.listen(0,"127.0.0.1",()=>{const p=(s.address()as{port:number}).port;s.close(()=>resolvePort(p));});});}
interface ServerHandle{port:number;auth:string;child:ChildProcess;req:(method:string,path:string,body?:unknown,ms?:number)=>Promise<unknown>;kill:()=>void}
async function startOpenCodeServer(binary:string,childEnv:Record<string,string>,timeoutMs:number):Promise<ServerHandle>{
 const port=await freePort();
 let spawnFile=binary;let spawnArgs=["serve","--hostname","127.0.0.1","--port",String(port),"--print-logs"];
 let spawnEnv:Record<string,string>={...process.env,...childEnv};
 if(sandboxEnabledFromEnv()){
  // §4: servidor OpenCode bajo bwrap con grant humano vigente (fail-closed).
  // network=none es incompatible con el modo servidor: bloqueo explícito.
  const gc=activeSandboxGrant(explicitReal,process.cwd());
  if(!gc.grant)throw Error("Sandbox §4 fail-closed: "+gc.reason);
  const netBlock=sandboxServerBlockReason(gc.grant);
  if(netBlock)throw Error("Sandbox §4 fail-closed: "+netBlock);
  const executor=prepareSandboxExecutorRoot(explicitReal,gc.grant.id);
  const sandboxEnv=buildSandboxEnv({executor,extra:childEnv});
  const spec=buildSandboxCommand({binary,args:spawnArgs,projectPath:process.cwd(),executorRoot:executor.root,grant:gc.grant,env:sandboxEnv,serverMode:true});
  spawnFile=spec.file;spawnArgs=spec.args;spawnEnv={}; // bwrap: --clearenv + lista explícita
  appendSandboxReceipt(explicitReal,{kind:"audit-opencode-server",projectPath:process.cwd(),access:gc.grant.access,network:gc.grant.network,unshareNet:spec.unshareNet,envKeys:spec.envKeys,binary,grantId:gc.grant.id,executorRoot:spec.executorRoot});
 }
 const child=spawn(spawnFile,spawnArgs,{cwd:process.cwd(),env:spawnEnv,stdio:["ignore","pipe","pipe"]});
 const password=await new Promise<string>((resolvePassword,rejectPassword)=>{
  let buffer="";
  const timer=setTimeout(()=>rejectPassword(Error("Tiempo de espera agotado para la contraseña del servidor OpenCode.")),10000);
  const consume=(chunk:Buffer)=>{buffer=(buffer+chunk.toString("utf8")).slice(-4000);const m=buffer.match(/server password\s+([^\s]+)/i);if(m){clearTimeout(timer);resolvePassword(m[1]!);}};
  child.stdout?.on("data",consume);child.stderr?.on("data",consume);
  child.on("exit",()=>{clearTimeout(timer);rejectPassword(Error("El servidor OpenCode terminó antes de publicar su contraseña."));});
 });
 const auth="Basic "+Buffer.from("opencode:"+password).toString("base64");
 const req=async(method:string,path:string,body?:unknown,ms:number=timeoutMs)=>{
  const response=await fetch("http://127.0.0.1:"+port+path,{method,headers:{Authorization:auth,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(ms)});
  if(!response.ok)throw Error("OpenCode API HTTP "+response.status+" en "+path);
  return response.json().catch(()=>null);
 };
 for(let attempt=0;attempt<6;attempt+=1){try{await req("GET","/api/info",undefined,3000);break;}catch(error){if(attempt===5)throw Error("El servidor OpenCode no respondió /api/info: "+String(error));await new Promise(r=>setTimeout(r,500));}}
 return {port,auth,child,req,kill:()=>child.kill("SIGTERM")};
}
async function waitForServerIdle(handle:ServerHandle,sessionId:string,timeoutMs:number):Promise<void>{
 return new Promise((resolveWait,rejectWait)=>{
  let timer:NodeJS.Timeout|undefined=setTimeout(()=>{timer=undefined;request.destroy();rejectWait(Error("Tiempo de espera agotado de la invocación."));},timeoutMs);
  const settle=(fn:()=>void)=>{if(timer)clearTimeout(timer);fn();};
  const request=httpRequest(new URL("http://127.0.0.1:"+handle.port+"/api/experimental/session/"+encodeURIComponent(sessionId)+"/wait"),{method:"POST",headers:{Authorization:handle.auth,Accept:"application/json"}},res=>{
   const chunks:Buffer[]=[];
   res.on("data",c=>chunks.push(Buffer.isBuffer(c)?c:Buffer.from(c)));
   res.on("error",e=>settle(()=>rejectWait(e)));
   res.on("aborted",()=>settle(()=>rejectWait(Error("OpenCode cerró inesperadamente la espera de finalización."))));
   res.on("end",()=>{const st=res.statusCode??0;settle(()=>{st<200||st>=300?rejectWait(Error("OpenCode API HTTP "+st+" en wait")):resolveWait();});});
  });
  request.on("error",e=>settle(()=>rejectWait(e)));
  request.end();
 });
}

const defs=[
 {name:"audit_status",description:"Estado del flujo de auditoría de seguridad nativo (simulación disponible; real bloqueada).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"audit_run_simulated",description:"Ejecuta el orquestador real completo (reconocimiento, cobertura, hunters, críticos, verificación, consolidación, presupuestos, reportes) contra un fixture temporal con invoker determinista; sin motores ni gasto. Perfil quick, standard o deep.",inputSchema:{type:"object",properties:{profile:{type:"string",enum:["quick","standard","deep"]}},additionalProperties:false}},
 {name:"audit_run_real",description:"Ruta productiva de auditoría contra el motor OpenCode real (gates: FACTORY_NATIVE_AUDIT_REAL + presupuesto + perfil + binario; deshabilitada por defecto). Perfiles quick/standard/deep. Con resumeRunId: REANUDA un run incompleto (mismo proyecto/origen verificado por el orquestador, presupuesto/consumo semilla acumulados, lock anti-duplicado); sin scopePaths en ese caso.",inputSchema:{type:"object",properties:{profile:{type:"string",enum:["quick","standard","deep"]},scopePaths:{type:"array",items:{type:"string",minLength:1,maxLength:200},minItems:1,maxItems:50},resumeRunId:{type:"string",minLength:1,maxLength:64}},required:[],additionalProperties:false}},
 {name:"audit_preflight",description:"Diagnóstico previo SIN invocar: por especialista asignado/habilitado/registrado/elegible/disponible/listo (guard FAMR sin registrar + rutas de contingencia autorizadas), ventana del perfil, gates y sondeo TCP del gateway si está configurado. Con resumeRunId: ventana persistida, deadline restante/expirado y presupuesto de la reanudación. No autoriza ejecución.",inputSchema:{type:"object",properties:{profile:{type:"string",enum:["quick","standard","deep"]},resumeRunId:{type:"string",minLength:1,maxLength:64}},additionalProperties:false}},
 {name:"evaluate_certification",description:"Certificador determinista: evalúa por código modalidad real, estado, validadores oficiales, finalización e integridad; rechaza simulaciones y evidencia insuficiente.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"audit_cancel_run",description:"Cancela un run de auditoría en curso (otra sesión): marca cancelled_by_user y el orquestador lo detecta y detiene la simulación.",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"audit_get_run",description:"Consulta un run de auditoría persistido en la BD aislada (procedencia runtime).",inputSchema:{type:"object",properties:{runId:{type:"string",minLength:1,maxLength:64}},required:["runId"],additionalProperties:false}},
 {name:"audit_remediation_cycle_simulated",description:"Ciclo completo de remediación/revalidación en simulación: auditoría simulada → cambio remediador → remediación vinculada → plan de revalidación → verificación focalizada con doble verificador determinista → transición verified_fixed con evidencia. Con auditRunId+fingerprint: vincula el ciclo a ESE run completado y hallazgo confirmado (mismo linaje, sin crear otra auditoría). Sin motores ni gasto.",inputSchema:{type:"object",properties:{auditRunId:{type:"string",minLength:1,maxLength:64},fingerprint:{type:"string",minLength:1,maxLength:128}},additionalProperties:false}},
 {name:"audit_remediation_real",description:"Ruta productiva de remediación/revalidación: exige auditoría REAL completa con hallazgo confirmado y archivo remediado (verificado por hash); registra la remediación, prepara el plan y ejecuta la revalidación focalizada con verificador real doble cross-engine. Gates como audit_run_real.",inputSchema:{type:"object",properties:{auditRunId:{type:"string",minLength:1,maxLength:64},fingerprint:{type:"string",minLength:1,maxLength:128}},required:["auditRunId","fingerprint"],additionalProperties:false}}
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
   // Modalidad persistida por el runtime: simulation, jamás reetiquetable.
   persistExecutionMode(outcome.runId,fixture,{kind:"simulation",recordedAt:new Date().toISOString(),contractBinary:false,budgetTokens:null,tokensUsed:0,maxDurationMs:budget.maxDurationMs,maxInvocations:budget.maxInvocations,runId:outcome.runId});
   appendSegmentRecord({segment:1,runId:outcome.runId,kind:"simulation",contractBinary:false,execId:null,startedAt:new Date().toISOString(),profile,maxDurationMs:budget.maxDurationMs,maxInvocations:budget.maxInvocations,budgetTokens:null,resumedFrom:null},fixture);
   return {simulation:true,profile,runId:outcome.runId,status:outcome.status,incompleteReason:outcome.incompleteReason,incompleteReasons:outcome.incompleteReasons,phasesComplete:outcome.phasesComplete,pendingUnits:outcome.pendingUnits,unvalidatedFingerprints:outcome.unvalidatedFingerprints,ledgerValidator:outcome.ledgerValidator,findingsValidator:outcome.findingsValidator,invocations:requests.length,invocationsByPhase:requests.reduce<Record<string,number>>((acc,r)=>{acc[String(r.phase)]=(acc[String(r.phase)]??0)+1;return acc;},{}),engines:[...new Set(requests.map(r=>r.engine))],provenance:"simulated",note:"Orquestador real ejecutado con invoker determinista sobre fixture temporal; persistido en la BD aislada. NO es certificación: la ejecución real sigue bloqueada.",blocked:REAL_BLOCK,logsTail:logs.slice(-10)};
  }finally{
   rmSync(fixture,{recursive:true,force:true});
  }
 }
 if(name==="audit_run_real"){
  if(Object.keys(args).some(k=>k!=="profile"&&k!=="scopePaths"&&k!=="resumeRunId"))throw Error("Unexpected arguments");
  if("profile" in args&&!["quick","standard","deep"].includes(String(args.profile)))throw Error("Perfil inválido; usa quick, standard o deep (fail-closed).");
  const profile="profile" in args?String(args.profile) as "quick"|"standard"|"deep":"quick";
  // Misión VII §1: reanudación controlada. resumeRunId válido de formato; scopePaths es obligatorio SOLO para runs nuevos (en reanudación manda el alcance persistido, verificado por el orquestador).
  const resumeRunId=typeof args.resumeRunId==="string"&&args.resumeRunId.trim()&&args.resumeRunId.length<=64?args.resumeRunId.trim():null;
  if("resumeRunId" in args&&!resumeRunId)throw Error("resumeRunId inválido (fail-closed).");
  if(!resumeRunId&&(!Array.isArray(args.scopePaths)||!args.scopePaths.length||args.scopePaths.length>50||!args.scopePaths.every((p:unknown)=>typeof p==="string"&&p.trim()&&p.length<=200&&!p.startsWith("/")&&!p.startsWith("~")&&!p.includes(".."))))throw Error("scopePaths inválido: rutas relativas del proyecto, sin traversal.");
  if(resumeRunId&&"scopePaths" in args&&(!Array.isArray(args.scopePaths)||args.scopePaths.length>50||!args.scopePaths.every((p:unknown)=>typeof p==="string"&&p.trim()&&p.length<=200&&!p.startsWith("/")&&!p.startsWith("~")&&!p.includes(".."))))throw Error("scopePaths inválido en reanudación.");
  const scopePathsArg=Array.isArray(args.scopePaths)?args.scopePaths.map((p:unknown)=>String(p)):[];
  // GATES de la ruta productiva (deshabilitada por defecto): autorización
  // humana confiable (env del operador), perfil autorizado, presupuesto
  // efectivo declarado y binario real disponible. Nunca usa el flag de simulación.
  const realEnabled=process.env.FACTORY_NATIVE_AUDIT_REAL==="1";
  if(!realEnabled)return {blocked:true,reason:"Ruta real deshabilitada: requiere autorización humana explícita (FACTORY_NATIVE_AUDIT_REAL fijado por el operador) y presupuesto (FACTORY_NATIVE_AUDIT_BUDGET_TOKENS).",authorizesExecution:false};
  if(!auxEngineEnabled())return {blocked:true,reason:"Ruta real bloqueada: el perfil activo deshabilita el motor auxiliar (profiles.json).",authorizesExecution:false};
  const budgetTokens=Number(process.env.FACTORY_NATIVE_AUDIT_BUDGET_TOKENS??"0");
  if(!Number.isSafeInteger(budgetTokens)||budgetTokens<=0||budgetTokens>10000000)return {blocked:true,reason:"Ruta real bloqueada: presupuesto efectivo exigido (entero positivo finito ≤10M; FACTORY_NATIVE_AUDIT_BUDGET_TOKENS).",authorizesExecution:false};
  const binary=process.env.FACTORY_NATIVE_AUDIT_REAL_BINARY??[join(homedir(),".opencode","bin","opencode"),...(process.env.PATH??"").split(":").map(d=>join(d,"opencode"))].find(c=>{try{readFileSync(c);return true;}catch{return false;}})??null;
  if(!binary)return {blocked:true,reason:"Ruta real bloqueada: binario OpenCode no disponible.",authorizesExecution:false};
  // A1: binario de contrato (override explícito del operador de pruebas) =>
  // contract-test. Sus resultados NO constituyen evidencia productiva y el
  // certificador los rechaza siempre.
  const contractBinary=Boolean(process.env.FACTORY_NATIVE_AUDIT_REAL_BINARY);
  const roster=rosterFromAssignments();
  const invocationTimeoutMs=Number(process.env.FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS??0)>5000?Number(process.env.FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS):120000;
  let budget=resolveFreshProfileBudget(profile);
  const projectPath=realpathSync(process.cwd());
  let scopePaths=scopePathsArg;
  let seedTokensUsed=0,seedUnknownTurns=0,seedUnknownReserved=0,seedClaudeTokens=0,seedOpencodeTokens=0,resumeLockPath:string|null=null,resumeLockToken="";
  if(resumeRunId){
   // MVIII §3: exclusión ANTES de cualquier comprobación autoritativa; el
   // estado/consumo se leen y revalidan DENTRO de la sección protegida (una
   // fotografía previa al lock quedaría obsoleta si otro segmento termina).
   const peekPre=getSecurityAuditRun(getFactoryDatabase(),resumeRunId);
   if(!peekPre)throw Error("resume_run_missing: no existe el run a reanudar "+resumeRunId+" (fail-closed).");
   const layoutPre=resolveSecurityAuditRunDirectory(resumeRunId,projectPath);
   mkdirSync(layoutPre.runDir,{recursive:true,mode:0o700});
   resumeLockPath=join(layoutPre.runDir,"native-resume.lock");
   resumeLockToken=acquireResumeLock(resumeLockPath);
   try{
    const dbPre=getFactoryDatabase();
    const rowPre=getSecurityAuditRun(dbPre,resumeRunId);
    if(!rowPre)throw Error("resume_run_missing: no existe el run a reanudar "+resumeRunId+" (fail-closed).");
    if(rowPre.runStatus!=="incomplete")throw Error("resume_not_incomplete: estado="+rowPre.runStatus+" (solo se reanudan incompletos).");
    if(realpathSync(rowPre.projectPath)!==projectPath)throw Error("resume_project_changed: el proyecto actual no coincide con el run original.");
    if(rowPre.profile!==profile)throw Error("resume_profile_changed: el run original es "+rowPre.profile+"; reanuda con el mismo perfil (fail-closed).");
    const storedScope=(rowPre.scope??{}) as {scopePaths?:unknown};
    if(!scopePaths.length&&Array.isArray(storedScope.scopePaths))scopePaths=storedScope.scopePaths.map(String);
    if(!scopePaths.length)throw Error("resume_scope_missing: sin alcance persistido ni scopePaths.");
    // MVIII §2: procedencia — un run nacido contrato/simulación jamás
    // asciende a real por reanudación; práctica por artefacto Y ledger.
    const currentKind=(contractBinary||Boolean(process.env.FACTORY_NATIVE_CLAUDE_QUERY_MODULE))?"contract-test":"real";
    const artifactPre=readExecutionMode(resumeRunId);
    if(!artifactPre)throw Error("resume_provenance_missing: sin artefacto de modalidad del segmento original (fail-closed: no se puede probar su procedencia).");
    if(artifactPre.kind!==currentKind)throw Error("resume_modality_mismatch: el run original es "+artifactPre.kind+" y este segmento sería "+currentKind+"; una modalidad jamás se asciende por reanudación.");
    const ledgerPre=readSegmentLedger(resumeRunId,projectPath);
    if(ledgerPre.error)throw Error("resume_provenance_unreadable: "+ledgerPre.error);
    if(ledgerPre.records.some(r=>r.kind!==currentKind))throw Error("resume_modality_mismatch: el ledger histórico contiene segmentos de otra modalidad (fail-closed).");
    // MVIII §4: la ventana (duración/invocaciones) es la persistida en el
    // primer segmento; un override por entorno que difiera se rechaza.
    const persistedDur=artifactPre.maxDurationMs??ledgerPre.records[0]?.maxDurationMs??null;
    const persistedInv=artifactPre.maxInvocations??ledgerPre.records[0]?.maxInvocations??null;
    if(persistedDur!==null||persistedInv!==null){
     if(process.env.FACTORY_NATIVE_AUDIT_MAX_DURATION_MS!==undefined||process.env.FACTORY_NATIVE_AUDIT_MAX_INVOCATIONS!==undefined){
      const want=resolveFreshProfileBudget(profile);
      if((persistedDur!==null&&want.maxDurationMs!==persistedDur)||(persistedInv!==null&&want.maxInvocations!==persistedInv))throw Error("resume_window_override_refused: la ventana duración/invocaciones es la persistida del primer segmento; no se extiende en silencio (lanza un run nuevo para otra ventana).");
     }
     budget={maxDurationMs:persistedDur??budget.maxDurationMs,maxInvocations:persistedInv??budget.maxInvocations};
    }
    // MVIII §1: reconciliación explícita de TODOS los segmentos gateway
    // (autoridad: snapshot persistido + ledger); reservas desconocidas
    // históricas a su importe EXACTO, jamás recalculadas con el presupuesto nuevo.
    const recon=reconcileAuditSegments(dbPre,resumeRunId,ledgerPre.records,currentKind==="real");
    if(recon.inconsistent)throw Error("resume_reconciliation_inconsistent: "+recon.problems.join("; ")+" (fail-closed).");
    seedUnknownTurns=Math.max(artifactPre.unknownUsageTurns??0,recon.unknownRequests,recon.settledUnknown+recon.directSettledUnknown);
    const artifactTokens=typeof artifactPre.tokensUsed==="number"?artifactPre.tokensUsed:0;
    // Misión IX §4: acumulado por motor. El gateway solo sirve al motor
    // Claude, así que gatewayKnown debe compararse SOLO contra el artefacto
    // Claude (jamás contra el total, que incluye OpenCode): acumulado =
    // artefacto + max(0, gatewayConocido − artefactoClaude). Sin desglose
    // histórico se deriva (claude=gateway conocido acotado al total;
    // opencode=resto), nunca se inventa un 0.
    const prevClaudeArtifact=typeof artifactPre.tokensByEngine?.claude==="number"?artifactPre.tokensByEngine.claude:null;
    seedTokensUsed=prevClaudeArtifact!==null?artifactTokens+Math.max(0,recon.knownTokens-prevClaudeArtifact):Math.max(artifactTokens,recon.knownTokens);
    // Misión X §1: el subtotal Claude de la semilla es el RECONCILIADO
    // max(artefactoClaude, gatewayConocido). Sembrar solo el artefacto (50)
    // cuando el gateway conoce 80 dejaba el contador en 50 y la fórmula del
    // certificador volvía a sumar la diferencia en cada reanudación.
    seedClaudeTokens=prevClaudeArtifact!==null?Math.max(prevClaudeArtifact,recon.knownTokens):Math.min(recon.knownTokens,artifactTokens);
    seedOpencodeTokens=typeof artifactPre.tokensByEngine?.opencode==="number"?artifactPre.tokensByEngine.opencode:Math.max(0,artifactTokens-recon.knownTokens);
    if(recon.knownTokens>artifactTokens)seedUnknownReserved=(recon.settledUnknownReservedTokens+recon.directSettledUnknownReservedTokens)>0?recon.settledUnknownReservedTokens+recon.directSettledUnknownReservedTokens:seedUnknownTurns*Math.max(1,Math.floor(budgetTokens/Math.max(1,budget.maxInvocations)));
    // Si manda el artefacto, su tokensUsed YA incluye la reserva histórica
    // tal como se contabilizó en su segmento: no se recalcula ni se duplica.
    if(seedTokensUsed+seedUnknownReserved>=budgetTokens)throw Error("resume_budget_exhausted_pre: la semilla histórica ("+(seedTokensUsed+seedUnknownReserved)+") ya agota el presupuesto total declarado ("+budgetTokens+"); no se invoca nada.");
   }catch(e){releaseResumeLock(resumeLockPath,resumeLockToken);resumeLockPath=null;resumeLockToken="";throw e;}
  }
  let childEnv:Record<string,string>;
  try{childEnv=await prepareFactoryOpenCodeEnvironment(explicitReal);}catch(e){releaseResumeLock(resumeLockPath,resumeLockToken);resumeLockPath=null;resumeLockToken="";throw e;}
  let server:ServerHandle|null=null;
  let tokensUsed=seedTokensUsed;
  // Misión IX §4: tokens CONOCIDOS por motor en este run (semilla incluida).
  let claudeTokensUsed=seedClaudeTokens,opencodeTokensUsed=seedOpencodeTokens;
  let unknownReservedTokens=seedUnknownReserved; // C: consumo desconocido jamás es 0: se conserva el máximo reservado
  let unknownUsageTurns=seedUnknownTurns;
  const usageLog:{agent:string;model:string;turnTokens:number|null;total:number}[]=[];
  let auditFinalStatus="failed";let auditGwId="";
  try{
   const runId=resumeRunId??((contractBinary?"contract-":"real-")+randomUUID());
   // Fase B (auditor Claude): la ruta SDK en proceso HEREDABA las credenciales
   // generales y eludía el gateway — cerrada. Ahora el motor Claude solo
   // ejecuta (a) con módulo de contrato explícito del operador (en proceso,
   // etiquetado contrato), o (b) como proceso hijo acotado contra el
   // gateway FAMR loopback con credencial efímera por invocación vinculada
   // a una execution_run de identidad para esta auditoría (el gateway exige
   // run+roster+thread reales). Sin ninguna de las dos: fail-closed
   // claude_gateway_required, jamás SDK directo. Con bwrap=1 el subproceso
   // Claude no se envuelve en esta ruta (no hay servidor): fail-closed.
   const auditGatewayUrl=validateLoopbackGatewayUrl(process.env.FACTORY_NATIVE_CLAUDE_GATEWAY_URL);
   const auditClaudeQueryModule=process.env.FACTORY_NATIVE_CLAUDE_QUERY_MODULE;
   const auditGatewayExecId="auditgw-"+runId+(resumeRunId?"-"+randomUUID().slice(0,8):"");auditGwId=auditGatewayExecId;
   let auditGatewayReady=false;
   // Fase I §I.4/I.7: paridad de sandbox con el delegador — la ruta Claude de
   // auditoría exige grant bwrap ro vigente o el reconocimiento explícito
   // del operador (FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL=1) cuando
   // bwrap no está activado. Sin sandbox jamás es productiva.
   let auditSandboxGrant:SandboxGrant|null=null;
   if(sandboxEnabledFromEnv()&&findBwrap()){
    const gc=activeSandboxGrant(explicitReal,projectPath);
    if(gc.grant&&gc.grant.access==="ro"&&!sandboxServerBlockReason(gc.grant))auditSandboxGrant=gc.grant;
   }
   const auditSandboxSatisfied=auditSandboxGrant!==null||(!sandboxEnabledFromEnv()&&process.env.FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL==="1");
   if(!contractBinary&&!auditClaudeQueryModule&&auditGatewayUrl&&auditSandboxSatisfied&&roster.some(r=>r.engine==="claude")){
    try{
     // Misión IV §5: execution_runs.thread_id tiene FK a work_threads;
     // sin hilo previo la identidad gateway nacía muerta (ready=false en
     // silencio) y toda invocación Claude de auditoría caía a settled_unknown.
     try{createWorkThread({id:auditGatewayExecId,projectPath,objective:"Identidad gateway FAMR para auditoría "+runId});}catch{}
     createExecutionRecords({id:auditGatewayExecId,threadId:auditGatewayExecId,roundNumber:1,configurationSnapshot:{securityAuditGateway:{auditRunId:runId}} as never,continuityContext:"",projectPath,instructions:"Identidad gateway FAMR para invocaciones Claude de auditoría "+runId,status:"queued",startedAt:new Date().toISOString()},
      roster.filter(r=>r.engine==="claude").map(r=>({id:auditGatewayExecId+"-"+r.agentId,agentId:r.agentId,engine:r.engine,modelId:r.modelId,permissionProfile:"read-only" as const,status:"queued" as const})));
     updateExecutionRun(auditGatewayExecId,"running");
     auditGatewayReady=true;
    }catch{auditGatewayReady=false;}
   }
   let segmentLedgerAppended=false;
   const invoker:SecurityAuditAgentInvoker={
    async invoke(request){
     // MVIII §2: procedencia del segmento persistida ANTES de la primera
     // invocación de esta corrida (para entonces el orquestador ya creó el
     // directorio del run). Si el ledger no es escribible, fail-closed.
     if(!segmentLedgerAppended){segmentLedgerAppended=true;appendSegmentRecord({segment:readSegmentLedger(runId,projectPath).records.length+1,runId,kind:segmentKind,contractBinary:Boolean(contractBinary),execId:auditGatewayExecId,startedAt:new Date().toISOString(),profile,maxDurationMs:budget.maxDurationMs,maxInvocations:budget.maxInvocations,budgetTokens,resumedFrom:resumeRunId},projectPath);}
     // Misión IX §1: identidad persistida de TODA invocación nativa (mismo
     // ciclo que execution.ts: registrar al inicio, sesión real al conocerla,
     // cerrar en TODO retorno terminal). Sin fila, el certificador bloquea
     // por ausencia (jamás PASS declarativo). Si el registro falla, la
     // invocación nace fallida (fail-closed), nunca invisible.
     let invocationRecorded=false;
     try{recordSecurityAuditInvocation(getFactoryDatabase(),{instanceId:request.instanceId,runId,phase:request.phase,role:request.role,agentId:request.agentId,engine:request.engine,model:request.modelId,agentRunId:request.instanceId,handoffId:request.handoffId,verificationKind:request.verificationKind,fingerprint:request.fingerprint,discovererInstanceId:request.discovererInstanceId,crossEnginePlanned:request.crossEnginePlanned});invocationRecorded=true;}catch(e){auditDebugLog(new Date().toISOString()+" invocation_record_failed instance="+String(request.instanceId)+" error="+String(e).slice(0,300));throw e;}
     // Misión X §4: la evidencia (modelo EFECTIVO observado + decisión FAMR)
     // se adjunta en el cierre cuando existe; effectiveModelId/decidedGuard
     // ya están resueltos en este punto para todo retorno posterior al guard.
     let invocationEvidence:{model:string|null;decisionId:number|null}|null=null;
     const finishInvocationRecord=(outcome:"succeeded"|"failed"|"cancelled",sessionId:string|null,providerErrorKind:string|null,observedModel?:string|null)=>{
      if(!invocationRecorded)return;
      try{
       setSecurityAuditInvocationSession(getFactoryDatabase(),request.instanceId,sessionId);
       if(invocationEvidence&&(invocationEvidence.model||invocationEvidence.decisionId!==null))setSecurityAuditInvocationFamrEvidence(getFactoryDatabase(),request.instanceId,{effectiveModel:observedModel??invocationEvidence.model,decisionId:invocationEvidence.decisionId});
       finishSecurityAuditInvocation(getFactoryDatabase(),request.instanceId,outcome,{kind:providerErrorKind});
      }catch(e){auditDebugLog(new Date().toISOString()+" invocation_finish_failed instance="+String(request.instanceId)+" error="+String(e).slice(0,300));}
     };
     // B: resolver política → elegibilidad (núcleo único) → reserva, ANTES de
     // invocar a cualquier proveedor (OpenCode o Claude SDK). Sin guard ⇒ no
     // hay invocación: el turno nace fallido con kind famr_blocked.
     // §2 CONTINGENCIA EFECTIVA: candidatos semilla→grupo (§2); por cada uno
     // guardia del núcleo único + reserva ANTES de invocar. El modelo
     // efectivo ejecuta esta invocación; el snapshot histórico no se toca.
     const famrCandidates=listFamrCandidates(famrDbPath,request.agentId,request.engine,request.modelId,"seed-first");
     const reserveAmount=Math.max(1,Math.floor(budgetTokens/Math.max(1,budget.maxInvocations)));
     // Modo gateway (Fase B): el gateway es la ÚNICA reserva (sin doble reserva
     // auditor+gateway); la guardia aquí solo valida (record:false).
     const claudeGatewayMode=request.engine==="claude"&&!contractBinary&&!auditClaudeQueryModule&&auditGatewayUrl!==null&&auditGatewayReady;
     let effectiveModelId=request.modelId;
     let decidedGuard:GuardResult|null=null;
     for(const cand of famrCandidates){
      const g=routerGuard({dbPath:famrDbPath,threadId:runId,agentId:request.agentId,engine:request.engine,exactModelId:cand,provenance:contractBinary?"audit-contract-test":claudeGatewayMode?"audit-claude-gateway":"audit-runtime",record:!claudeGatewayMode});
      if(!g.allowed)continue;
      if(!claudeGatewayMode&&g.decisionId!=null&&!routerReserve(famrDbPath,g.decisionId,runId,request.agentId,reserveAmount,g.prefMaxTokensPerRun??budgetTokens))continue;
      effectiveModelId=cand;decidedGuard=g;break;
     }
     invocationEvidence=decidedGuard?{model:effectiveModelId,decisionId:decidedGuard.decisionId??null}:null;
     if(!decidedGuard){
      auditDebugLog(new Date().toISOString()+" agent="+request.agentId+" kind=famr_blocked model="+request.modelId+" engine="+request.engine+" candidates="+famrCandidates.length);
      finishInvocationRecord("failed",null,"famr_blocked");return {instanceId:request.instanceId,agentRunId:request.instanceId,agentId:request.agentId,engine:request.engine,modelId:request.modelId,sessionId:null,handoffId:request.handoffId,status:"failed",output:"",startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),fingerprint:request.fingerprint,crossEngineVerified:false,providerError:{kind:"famr_blocked",status:null}};
     }
     let famrSettled=false;
     const famrSettle=(u:{inputTokens:number;outputTokens:number;cacheReadTokens?:number;cacheWriteTokens?:number}|null)=>{if(decidedGuard.decisionId!=null&&!famrSettled){famrSettled=true;routerSettle(famrDbPath,decidedGuard.decisionId,u);}};
     // Con binario de contrato y sin módulo Claude, el motor claude se ejerce
     // contra el doble de contrato (servidor controlado) más abajo: semántica
     // contract-test histórica, jamás evidencia productiva.
     if(request.engine==="claude"&&(!CONTRACT_BINARY||auditClaudeQueryModule)){
      const startedAt=new Date().toISOString();
      let gatewayCredentialPrefix="";let invocationCredentialPrefix="";
      try{
       let r:Awaited<ReturnType<typeof runClaudeNative>>;
       if(auditClaudeQueryModule){
        // Contrato explícito del operador (pruebas): módulo confiado en proceso.
        const mod=await import(auditClaudeQueryModule) as {queryClaudeNative?:unknown};
        if(typeof mod.queryClaudeNative!=="function")throw Error("claude_gateway_required: módulo de contrato sin queryClaudeNative.");
        r=await runClaudeNative({prompt:request.prompt+"\n[MODELO EFECTIVO AUTORIZADO FAMR: "+effectiveModelId+(effectiveModelId!==request.modelId?" — contingencia §2; snapshot histórico intacto":"")+"]",modelId:effectiveModelId,cwd:projectPath,permissionProfile:"read-only"},mod.queryClaudeNative as Parameters<typeof runClaudeNative>[1]);
       }else if(claudeGatewayMode){
        // Productiva vía gateway: hijo acotado, credencial efímera por
        // invocación (agente+run de identidad+thread), revocada al salir.
        // Fase I §I.3: presupuesto restante + contingencias FAMR evaluadas.
        const remainingBudget=budgetTokens-(tokensUsed+unknownReservedTokens);
        if(!Number.isSafeInteger(remainingBudget)||remainingBudget<=0)throw Error("presupuesto_excedido: sin presupuesto restante para la invocación.");
        const cred=issueGatewayCredential(famrDbPath,{agentId:request.agentId,runId:auditGatewayExecId,threadId:auditGatewayExecId,ttlMs:invocationTimeoutMs+60000,policy:{maxTokens:remainingBudget,allowedModels:famrCandidates,modality:"audit-gateway"}});
        if(!cred)throw Error("claude_gateway_required: no se pudo emitir la credencial efímera del gateway para la auditoría.");
        gatewayCredentialPrefix=cred.prefix;invocationCredentialPrefix=cred.prefix;
        // Misión IV §5: raíz ejecutora ÚNICA por invocación — el motor puede
        // invocar instancias en paralelo y compartir raíz/env-file/CLAUDE_CONFIG_DIR
        // hacía que la primera limpieza destruyera a las demás en vuelo.
        const scratch=prepareSandboxExecutorRoot(explicitReal,(auditSandboxGrant?auditSandboxGrant.id:"audit-claude-gateway")+"-"+randomUUID().slice(0,8));
        const childEnvGw=buildSandboxEnv({executor:scratch,sourceEnv:{LANG:process.env.LANG},extra:{PATH:process.env.PATH??"/usr/bin:/bin",ANTHROPIC_BASE_URL:auditGatewayUrl!,ANTHROPIC_API_KEY:cred.token,CLAUDE_CONFIG_DIR:join(scratch.home,".claude")}});
        // Fase I §I.7: la cancelación de la auditoría se transmite a la
        // invocación Claude en curso (poll del run + AbortSignal al adaptador).
        const invAc=new AbortController();
        const invPoll=setInterval(()=>{try{const row=getSecurityAuditRun(getFactoryDatabase(),runId);if(row?.runStatus==="incomplete"&&row.incompleteReason==="cancelled_by_user")invAc.abort();}catch{/* Misión IV §5: un error transitorio de lectura (p. ej. BD ocupada) jamás aborta la invocación; solo la cancelación explícita del usuario lo hace. */}},200);
        try{
         let gwCommand:{file:string;args:string[]}|undefined;let gwEnv:Record<string,string>=childEnvGw;
         if(auditSandboxGrant){
          const adapterPathGw=adapterPathFromArgv();
          // Misión IV §5: enlazar el directorio REAL del ejecutable Claude
          // (paridad con el delegador): ~/.local/bin/claude es un symlink
          // cuyo destino no quedaba enlazado y el SDK abortaba dentro del
          // sandbox («Native CLI binary not found») antes de inferir.
          const claudeCands=[process.env.FACTORY_CLAUDE_CODE_EXECUTABLE,...(process.env.PATH??"").split(":").filter(Boolean).map(d=>join(d,"claude")),join(homedir(),".local","bin","claude")];
          const claudeExeResolved=claudeCands.find(c=>typeof c==="string"&&c.startsWith("/")&&existsSync(c))??null;
          const extraBinds=[dirname(adapterPathGw),...(claudeExeResolved?[dirname(realpathSync(claudeExeResolved))]:[])];
          const specEnv={...childEnvGw,...(claudeExeResolved?{FACTORY_CLAUDE_CODE_EXECUTABLE:realpathSync(claudeExeResolved)}:{})};
          const spec=buildSandboxCommand({binary:process.execPath,args:[adapterPathGw],projectPath,executorRoot:scratch.root,grant:auditSandboxGrant,env:specEnv,extraRoBinds:extraBinds,forbiddenBindPrefixes:[join(explicitReal,"control-center"),sandboxGrantsPath(explicitReal),join(explicitReal,"sandbox-receipts.jsonl")],envFileKeys:["ANTHROPIC_API_KEY"]});
          gwCommand={file:spec.file,args:spec.args};gwEnv={};
          appendSandboxReceipt(explicitReal,{kind:"audit-claude-gateway",agentId:request.agentId,model:effectiveModelId,projectPath,access:auditSandboxGrant.access,network:auditSandboxGrant.network,unshareNet:spec.unshareNet,envKeys:spec.envKeys,binary:process.execPath,grantId:auditSandboxGrant.id,executorRoot:spec.executorRoot});
         }
         r=await runClaudeViaAdapter({adapterPath:adapterPathFromArgv(),env:gwEnv,signal:invAc.signal,command:gwCommand,request:{prompt:request.prompt+"\n[MODELO EFECTIVO AUTORIZADO FAMR: "+effectiveModelId+(effectiveModelId!==request.modelId?" — contingencia §2; snapshot histórico intacto":"")+"]",modelId:effectiveModelId,cwd:projectPath,permissionProfile:"read-only",timeoutMs:invocationTimeoutMs}});
        }finally{clearInterval(invPoll);revokeGatewayCredential(famrDbPath,gatewayCredentialPrefix,"audit-invocation-finished");gatewayCredentialPrefix="";try{rmSync(join(scratch.root,".factory-env"),{force:true});rmSync(scratch.root,{recursive:true,force:true});}catch{}}
        if(!Array.isArray(r.toolsUsed)||r.toolsUsed.some(t=>!["Read","Grep","Glob","LS"].includes(String(t))))throw Error("tool_not_authorized: herramienta fuera del contrato read-only de auditoría.");
       }else{
        throw Error("claude_gateway_required: sin módulo de contrato ni gateway FAMR loopback con identidad de ejecución para esta auditoría; ruta SDK directa con credenciales generales bloqueada (Fase B).");
       }
       // Fase I §I.1: cada identidad observada debe pertenecer a la ruta autorizada.
       const observedIds=Array.isArray(r.observedModelIds)&&r.observedModelIds.length?r.observedModelIds:(typeof r.observedModelId==="string"?[r.observedModelId]:[]);
       if(!observedIds.length)throw Error("identity_unknown: el adaptador no observó la identidad del modelo; identidad ausente no es verificación");
       const effFor=(obs:string)=>famrCandidates.find(c=>modelIdentityMatches(c,obs))??null;
       if(observedIds.some(o=>!effFor(String(o))))throw Error("identity_mismatch: observado="+JSON.stringify(observedIds)+" autorizados="+JSON.stringify(famrCandidates));
       const observedEffective=effFor(String(observedIds[observedIds.length-1])) as string;
       // Fase I §I.2: consumo autoritativo = reservas del gateway de esta credencial.
       let gwKnown=false;let gwTokens=0;
       if(claudeGatewayMode){
        const gwU=gatewayCredentialUsage(famrDbPath,invocationCredentialPrefix);
        if(gwU&&gwU.known&&gwU.requests>0){gwKnown=true;gwTokens=gwU.inputTokens+gwU.outputTokens+gwU.cacheReadTokens+gwU.cacheCreationTokens;}  // Misión V §4: caché cuenta en el presupuesto
       }
       if(claudeGatewayMode&&gwKnown){
        tokensUsed+=gwTokens;claudeTokensUsed+=gwTokens;
        usageLog.push({agent:request.agentId,model:observedEffective,turnTokens:gwTokens,total:tokensUsed+unknownReservedTokens});
       }else if(!claudeGatewayMode&&r.usageKnown&&r.usage){
        const cacheIn=Number(r.usage.cacheReadTokens??0)||0, cacheOut=Number(r.usage.cacheCreationTokens??0)||0;
        famrSettle({inputTokens:Number(r.usage.inputTokens),outputTokens:Number(r.usage.outputTokens),cacheReadTokens:cacheIn,cacheCreationTokens:cacheOut});
        const tt=Number(r.usage.inputTokens)+Number(r.usage.outputTokens)+cacheIn+cacheOut;tokensUsed+=tt;claudeTokensUsed+=tt;
        usageLog.push({agent:request.agentId,model:observedEffective,turnTokens:tt,total:tokensUsed+unknownReservedTokens});
       }else{
        famrSettle(null);unknownUsageTurns++;unknownReservedTokens+=reserveAmount;
        usageLog.push({agent:request.agentId,model:observedEffective,turnTokens:null,total:tokensUsed+unknownReservedTokens});
       }
       if(tokensUsed+unknownReservedTokens>budgetTokens)throw Error("presupuesto_excedido: uso acumulado conservador "+(tokensUsed+unknownReservedTokens)+" tokens > tope autorizado "+budgetTokens);
       {const out=String(r.text??"");auditDebugLog(JSON.stringify({ts:new Date().toISOString(),agent:request.agentId,chars:out.length,sha256:createHash("sha256").update(out).digest("hex").slice(0,16),firstChar:out.charAt(0)||null,lastChar:out.charAt(out.length-1)||null}));}
       // RC6 cierre §1: la identidad efectiva persistida es la OBSERVADA
       // normalizada (observedEffective vía effFor), jamás r.model — campo
       // inexistente en ClaudeNativeResult/ClaudeSubprocessResult — ni el
       // candidato autorizado sin observar. En modo gateway el guard corrió
       // record:false: el enlace FAMR auténtico es la decisión+reserva que
       // el gateway creó para la credencial efímera de ESTA invocación.
       if(claudeGatewayMode&&invocationCredentialPrefix){
        const linkedDecision=gatewayCredentialDecisionLink(famrDbPath,invocationCredentialPrefix,observedEffective);
        if(linkedDecision!==null)invocationEvidence={model:observedEffective,decisionId:linkedDecision};
       }
       finishInvocationRecord("succeeded",typeof r.sessionId==="string"?r.sessionId:null,null,observedEffective);return {instanceId:request.instanceId,agentRunId:request.instanceId,agentId:request.agentId,engine:request.engine,modelId:request.modelId,sessionId:r.sessionId,handoffId:request.handoffId,status:"succeeded",output:r.text,startedAt,finishedAt:new Date().toISOString(),fingerprint:request.fingerprint,crossEngineVerified:false,providerError:null};
      }catch(e){
       if(gatewayCredentialPrefix)revokeGatewayCredential(famrDbPath,gatewayCredentialPrefix);
       famrSettle(null);
       const kind=e instanceof Error&&e.message==="cancelled"?"cancelled":(e instanceof Error&&e.message.startsWith("identity_mismatch")?"claude_identity_mismatch":e instanceof Error&&e.message.startsWith("identity_unknown")?"claude_identity_unknown":e instanceof Error&&e.message.startsWith("presupuesto_excedido")?"budget_exceeded":e instanceof Error&&e.message.startsWith("sdk_terminal_missing")?"sdk_terminal_missing":e instanceof Error&&e.message.startsWith("sdk_truncated")?"sdk_truncated":e instanceof Error&&e.message.startsWith("claude_gateway_required")?"claude_gateway_required":e instanceof Error&&e.message.startsWith("tool_not_authorized")?"claude_tool_not_authorized":"adapter_error");
       // Misión IV §5: diagnóstico persistido opcional del fallo de invocación
       // (sin secretos: solo clase/tipo de error, jamás credenciales ni prompt).
       auditDebugLog(new Date().toISOString()+" agent="+request.agentId+" kind="+kind+" error="+String(e).slice(0,600));
       if(claudeGatewayMode&&invocationCredentialPrefix){
        const linkedDecision=gatewayCredentialDecisionLink(famrDbPath,invocationCredentialPrefix,effectiveModelId);
        if(linkedDecision!==null)invocationEvidence={model:effectiveModelId,decisionId:linkedDecision};
       }
       finishInvocationRecord(kind==="cancelled"?"cancelled":"failed",null,kind);return {instanceId:request.instanceId,agentRunId:request.instanceId,agentId:request.agentId,engine:request.engine,modelId:request.modelId,sessionId:null,handoffId:request.handoffId,status:"failed",output:"",startedAt,finishedAt:new Date().toISOString(),fingerprint:request.fingerprint,crossEngineVerified:false,providerError:{kind,status:null}};
      }
     }
     try{
     if(!server)server=await startOpenCodeServer(binary!,childEnv,invocationTimeoutMs);
     const slash=effectiveModelId.indexOf("/");
     if(slash<=0||slash===effectiveModelId.length-1)throw Error("Modelo sin formato proveedor/modelo: "+effectiveModelId);
     // Sin agent de especialista: el ejecutor v2 solo conoce builtin (build/plan).
     const session=await server.req("POST","/api/session",{title:"Factory audit real · "+request.agentId,...(request.agentId==="build"?{agent:request.agentId}:{}),model:{providerID:effectiveModelId.slice(0,slash),id:effectiveModelId.slice(slash+1)},location:{directory:projectPath},permissions:buildNativeReadOnlyPermissionRules()});
     const sessionData=session&&typeof session==="object"&&(session as {data?:unknown}).data&&typeof (session as {data?:unknown}).data==="object"?(session as {data:Record<string,unknown>}).data:(session??{}) as Record<string,unknown>;
     const sessionId=String(sessionData.id??"");
     if(!sessionId)throw Error("OpenCode creó una sesión sin identificador.");
     // §3: estado de envío ANTES de transmitir; respuesta perdida ⇒ unknown (jamás repetir inferencia). La liquidación conservadora (settled_unknown) ya ocurre en el catch.
     let promptSendState="not-sent";
     promptSendState="sending";
     try{await server.req("POST","/api/session/"+encodeURIComponent(sessionId)+"/prompt",{text:request.prompt+"\n[MODELO EFECTIVO AUTORIZADO FAMR: "+effectiveModelId+(effectiveModelId!==request.modelId?" — contingencia §2; snapshot histórico intacto":"")+"]"+(request.handoffId?"\nEntrega obligatoria: comienza tu respuesta EXACTAMENTE con este HANDOFF-ID (emitido por el runtime): "+request.handoffId:"")});promptSendState="sent";}
     catch(perr){promptSendState=/HTTP 4\d\d/.test(String(perr))?"rejected":"unknown";throw Error(String(perr)+" [promptSendState="+promptSendState+"]");}
     await waitForServerIdle(server,sessionId,invocationTimeoutMs);
     const messages=await server.req("GET","/api/session/"+encodeURIComponent(sessionId)+"/message");
     const text=extractCanonicalOpenCodeAssistantText(messages)??"";
     validateOpenCodeTurnResult(text,messages,{rejectedPermission:false});
     const after=await server.req("GET","/api/session/"+encodeURIComponent(sessionId),undefined,5000).catch(()=>null);
     // Telemetría auténtica P0 (mismo extractor que delegate): tokens por
     // mensaje assistant; session.data.usage era siempre null.
     const telemetry=extractOpenCodeTokenUsage(messages,after);
     const usageKnown=telemetry!==null;
     let turnTokens:number|null=null;
     if(usageKnown&&telemetry){famrSettle({inputTokens:telemetry.inputTokens,outputTokens:telemetry.outputTokens,cacheReadTokens:telemetry.cacheReadTokens,cacheWriteTokens:telemetry.cacheWriteTokens});turnTokens=telemetry.inputTokens+telemetry.outputTokens;tokensUsed+=turnTokens;opencodeTokensUsed+=turnTokens;}
     else{famrSettle(null);unknownUsageTurns++;unknownReservedTokens+=reserveAmount;}
     usageLog.push({agent:request.agentId,model:effectiveModelId,turnTokens,total:tokensUsed+unknownReservedTokens});
     if(tokensUsed+unknownReservedTokens>budgetTokens)throw Error("presupuesto_excedido: uso acumulado conservador "+(tokensUsed+unknownReservedTokens)+" tokens > tope autorizado "+budgetTokens);
     auditDebugLog(JSON.stringify({ts:new Date().toISOString(),agent:request.agentId,chars:text.length,sha256:createHash("sha256").update(text).digest("hex").slice(0,16),firstChar:text.charAt(0)||null,lastChar:text.charAt(text.length-1)||null}));
     finishInvocationRecord("succeeded",sessionId,null);return {instanceId:request.instanceId,agentRunId:request.instanceId,agentId:request.agentId,engine:request.engine,modelId:request.modelId,sessionId,handoffId:request.handoffId,status:"succeeded",output:text,startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),fingerprint:request.fingerprint,crossEngineVerified:false,providerError:null};
     }catch(e){famrSettle(null);finishInvocationRecord(String(e).includes("cancelled")?"cancelled":"failed",null,/presupuesto_excedido/.test(String(e))?"budget_exceeded":"adapter_error");throw e;}
    }
   };
   const db=getFactoryDatabase();
   const cancelled=()=>{try{const row=getSecurityAuditRun(db,runId);return row?.runStatus==="incomplete"&&row.incompleteReason==="cancelled_by_user";}catch{return false;}};
   const logs:{area:string;kind:string;message:string}[]=[];
   const segmentKind=(contractBinary||auditClaudeQueryModule)?"contract-test":"real";
   const outcome=await runSecurityAuditOrchestrator(
    {db,invoker,log:e=>{logs.push({area:e.area,kind:e.kind,message:e.message});},isCancelled:cancelled},
    {runId,projectPath,profile,intent:"full_audit",scope:{kind:"directory",scopePaths},budget:{maxInvocations:budget.maxInvocations,maxConcurrency:1,maxDurationMs:budget.maxDurationMs},sourceRef:null,sourceDirty:false,roster,priorRuns:[],...(resumeRunId?{resumeRunId}:{})}
   );
   auditFinalStatus=outcome.status==="complete"?"succeeded":"failed";
   // A1/Fase I §I.7: modalidad persistida por el runtime; CUALQUIER componente
   // de contrato (binario OpenCode O módulo Claude) contamina la ejecución:
   // jamás se reetiqueta como real y el certificador la rechaza siempre.
   const mode:ExecutionModeArtifact={kind:segmentKind,recordedAt:new Date().toISOString(),contractBinary,budgetTokens,tokensUsed:tokensUsed+unknownReservedTokens,tokensByEngine:{claude:claudeTokensUsed,opencode:opencodeTokensUsed},unknownUsageTurns,maxDurationMs:budget.maxDurationMs,maxInvocations:budget.maxInvocations,runId:outcome.runId};
   try{persistExecutionMode(outcome.runId,projectPath,mode);}catch{/* sin artefacto => el certificador bloquea (fail-closed) */}
   return {executionMode:mode.kind,resumedFrom:resumeRunId,seedTokensUsed,seedUnknownUsageTurns:seedUnknownTurns,runId:outcome.runId,status:outcome.status,incompleteReason:outcome.incompleteReason,phasesComplete:outcome.phasesComplete,pendingUnits:outcome.pendingUnits,unvalidatedFingerprints:outcome.unvalidatedFingerprints,ledgerValidator:outcome.ledgerValidator,findingsValidator:outcome.findingsValidator,invocations:usageLog.length,budgetTokens,tokensUsed:tokensUsed+unknownReservedTokens,unknownUsageTurns,usageTail:usageLog.slice(-10),provenance:mode.kind,note:mode.kind==="real"?"Auditoría ejecutada por la ruta productiva contra el motor OpenCode real bajo gates (autorización humana, perfil, presupuesto). Los hallazgos provienen del motor; usa evaluate_certification.":"PRUEBA DE CONTRATO: ruta productiva ejercida contra binario de contrato del operador de pruebas; demuestra el cableado, NO evidencia productiva. El certificador la rechazará siempre.",logsTail:logs.slice(-10)};
  }finally{
   releaseResumeLock(resumeLockPath,resumeLockToken);
   server?.kill();
   // Fase I §I.7: cierre de la ejecución de identidad del gateway (éxito,
   // fallo o cancelación) + revocación de TODAS sus credenciales vivas.
   try{if(auditGwId){updateExecutionRun(auditGwId,auditFinalStatus as never,true);revokeGatewayCredentialsForRun(famrDbPath,auditGwId,"audit-finished");}}catch{}
  }
 }
 if(name==="audit_preflight"){
  if(Object.keys(args).some(k=>k!=="profile"&&k!=="resumeRunId"))throw Error("Unexpected arguments");
  const profile="profile" in args?String(args.profile) as "quick"|"standard"|"deep":"quick";
  if("profile" in args&&!["quick","standard","deep"].includes(profile))throw Error("Perfil inválido; usa quick, standard o deep (fail-closed).");
  const resumeRunId=typeof args.resumeRunId==="string"&&args.resumeRunId.trim()&&args.resumeRunId.length<=64?args.resumeRunId.trim():null;
  if("resumeRunId" in args&&!resumeRunId)throw Error("resumeRunId inválido (fail-closed).");
  // Misión X §3: un presupuesto de entorno inválido se REPORTA, no se oculta
  // ni se convierte en ventana inventada; la ejecución real sí lo rechaza.
  let windowBudget:{maxDurationMs:number;maxInvocations:number}|null=null;let windowError:string|null=null;
  try{windowBudget=resolveFreshProfileBudget(profile);}catch(e){windowError=String(e).slice(0,300);}
  let rows:ReturnType<typeof listAssignments>=[];
  let assignmentsError:string|null=null;
  try{rows=applyProjectProfileAssignments(listAssignments().filter(a=>SPECIALIST_IDS.has(a.agentId)) as Array<{agentId:string;engine:string;modelId:string;[k:string]:unknown}>,process.cwd()).assignments as typeof rows;}catch(e){assignmentsError="asignaciones/perfil efectivo ilegibles: "+String(e).slice(0,200);}
  const byAgent=new Map(rows.map(a=>[a.agentId,a]));
  const binaryPresent=Boolean(process.env.FACTORY_NATIVE_AUDIT_REAL_BINARY)||[join(homedir(),".opencode","bin","opencode"),...(process.env.PATH??"").split(":").map(d=>join(d,"opencode"))].some(c=>{try{readFileSync(c);return true;}catch{return false;}});
  const auxOk=auxEngineEnabled();
  // Misión X §3: sondeo TCP (sin inferencia, sin credencial) al gateway LOOPBACK
  // configurado. Inaccesible ⇒ la ruta gateway NO está lista (la configuración
  // declarada jamás se presenta como disponibilidad comprobada).
  let gatewayReachable:boolean|null=null;
  const gwUrlRaw=process.env.FACTORY_NATIVE_CLAUDE_GATEWAY_URL??"";
  if(gwUrlRaw){
   try{
    const u=new URL(gwUrlRaw);
    gatewayReachable=await new Promise<boolean>((resolveProbe)=>{
     const sock=netConnect({host:u.hostname,port:Number(u.port||(u.protocol==="https:"?443:80))});
     const done=(v:boolean)=>{try{sock.destroy();}catch{}resolveProbe(v);};
     sock.setTimeout(1200,()=>done(false));
     sock.once("connect",()=>done(true));
     sock.once("error",()=>done(false));
    });
   }catch{gatewayReachable=false;}
  }
  const tokenBudgetEnvRaw=process.env.FACTORY_NATIVE_AUDIT_BUDGET_TOKENS??null;
  const tokenBudgetEnvValid=tokenBudgetEnvRaw===null?null:(/^\d+$/.test(tokenBudgetEnvRaw)&&Number(tokenBudgetEnvRaw)>=1&&Number(tokenBudgetEnvRaw)<=10000000);
  const sandboxRequired=sandboxEnabledFromEnv();
  const sandboxGrantOk=!sandboxRequired||(()=>{try{const gc=activeSandboxGrant(explicitReal,process.cwd());return Boolean(gc.grant&&gc.grant.access==="ro"&&!sandboxServerBlockReason(gc.grant));}catch{return false;}})();
  const specialists=(["architect","build","implementer","reviewer","tester","reverse","cloud-arbiter"] as const).map(agentId=>{
   const a=byAgent.get(agentId);
   const assigned=Boolean(a);
   // Misión X §3 (P1): paréntesis seguros — sin asignación jamás se lee
   // `.enabled` de undefined (crash reproducido en estado vacío).
   const enabled=Boolean(a&&((a as {enabled?:unknown}).enabled===1||(a as {enabled?:unknown}).enabled===true));
   let routeEligible=false;let blockReason:string|null=assigned?null:"sin asignación en BD";
   let registered=false;let contingencyRoutes:string[]=[];
   if(assigned&&a){
    try{
     const g=routerGuard({dbPath:famrDbPath,threadId:"audit-preflight",agentId,engine:a.engine,exactModelId:a.modelId,provenance:"audit-preflight",record:false});
     routeEligible=g.allowed;
     blockReason=g.allowed?null:(g.reason??"guard denegó la ruta (fail-closed)");
     registered=!blockReason.includes("no registrado");
     // Misión X §3: contingencia AUTORIZADA — si el modelo exacto asignado
     // no pasa pero el núcleo FAMR ofrece rutas elegibles (seed-first),
     // el especialista tiene ruta real; se listan las exactas autorizadas.
     if(!routeEligible){
      // listFamrCandidates incluye la semilla sin filtrar: la contingencia
      // solo cuenta si el guard AUTORIZA algún candidato distinto de ella.
      try{
       const cands=listFamrCandidates(famrDbPath,agentId,a.engine,a.modelId,"seed-first").filter(c=>c!==a.modelId);
       for(const cand of cands){
        const cg=routerGuard({dbPath:famrDbPath,threadId:"audit-preflight",agentId,engine:a.engine,exactModelId:cand,provenance:"audit-preflight",record:false});
        if(cg.allowed){contingencyRoutes.push(cand);if(contingencyRoutes.length>=3)break;}
       }
       if(contingencyRoutes.length){routeEligible=true;registered=true;blockReason=null;}
      }catch{}
     }
    }catch(e){blockReason="guard ilegible: "+String(e).slice(0,160);}
   }
   const eligible=assigned&&enabled&&routeEligible;
   const available=eligible;
   const engineGate=a?.engine==="claude"?(Boolean(process.env.FACTORY_NATIVE_CLAUDE_QUERY_MODULE)||(Boolean(process.env.FACTORY_NATIVE_CLAUDE_GATEWAY_URL)&&process.env.FACTORY_NATIVE_AUDIT_REAL==="1"&&gatewayReachable===true)):a?.engine==="opencode"?(binaryPresent&&auxOk):false;
   const ready=available&&engineGate&&sandboxGrantOk;
   return {agentId,engine:a?.engine??null,modelId:a?.modelId??null,assigned,enabled,registered,eligible,available,ready,contingencyRoutes,blockReason:eligible?null:blockReason};
  });
  let resumeInfo:unknown=null;
  if(resumeRunId){
   try{
    const artifact=readExecutionMode(resumeRunId);
    const ledger=readSegmentLedger(resumeRunId);
    const ws=(()=>{try{return loadSecurityAuditWorkState(getFactoryDatabase(),resumeRunId);}catch{return null;}})();
    const deadlineAt=ws?.deadlineAt??null;
    const remainingMs=deadlineAt?Date.parse(deadlineAt)-Date.now():null;
    const budgetExhausted=artifact&&typeof artifact.budgetTokens==="number"&&typeof artifact.tokensUsed==="number"?artifact.tokensUsed>=artifact.budgetTokens:null;
    resumeInfo={runId:resumeRunId,modality:artifact?.kind??null,windowPersisted:{maxDurationMs:artifact?.maxDurationMs??ledger.records[0]?.maxDurationMs??null,maxInvocations:artifact?.maxInvocations??ledger.records[0]?.maxInvocations??null},deadlineAt,remainingMs,expired:remainingMs!==null&&remainingMs<=0,segments:ledger.records.length,budget:{budgetTokens:artifact?.budgetTokens??null,tokensUsed:artifact?.tokensUsed??null,tokensByEngine:artifact?.tokensByEngine??null,exhausted:budgetExhausted}};
   }catch(e){resumeInfo={runId:resumeRunId,error:"estado de reanudación ilegible (fail-closed): "+String(e).slice(0,200)};}
  }
  return {profile,window:windowBudget?{maxDurationMs:windowBudget.maxDurationMs,maxInvocations:windowBudget.maxInvocations,defaults:PROFILE_BUDGETS[profile],tokenBudget:"FACTORY_NATIVE_AUDIT_BUDGET_TOKENS por corrida (≤10000000); duración total ≠ timeout por invocación ≠ validaciones ≠ cuota externa"}:{error:windowError,defaults:PROFILE_BUDGETS[profile]},assignmentsError,specialists,allSpecialistsEligible:specialists.every(x=>x.eligible),allSpecialistsReady:specialists.every(x=>x.ready),resume:resumeInfo,gates:{realRouteEnabled:process.env.FACTORY_NATIVE_AUDIT_REAL==="1",auxEngineEnabled:auxOk,contractBinaryPresent:Boolean(process.env.FACTORY_NATIVE_AUDIT_REAL_BINARY),claudeQueryModulePresent:Boolean(process.env.FACTORY_NATIVE_CLAUDE_QUERY_MODULE),gatewayUrlConfigured:Boolean(process.env.FACTORY_NATIVE_CLAUDE_GATEWAY_URL),gatewayReachable,binaryPresent,sandboxRequired,sandboxGrantRo:sandboxGrantOk,tokenBudgetEnvPresent:tokenBudgetEnvRaw!==null,tokenBudgetEnvValid},authorizesExecution:false,note:"Diagnóstico de solo lectura: ningún motor fue invocado, el guard corrió con record:false (sin decisión ni reserva) y el sondeo TCP no infiere nada. Elegible = asignación HABILITADA + ruta FAMR autorizada (exacta o contingencia listada); disponible = elegible sin bloqueo del guard; listo = disponible + gates comprobados (binario, gateway ALCANZABLE si aplica, grant bwrap ro). Esto no autoriza ejecución: cada invocación revalida guard, reserva y gates."};
 }
 if(name==="evaluate_certification"){
  // CERTIFICADOR DETERMINISTA (seguridad): evaluación ejecutada por código; el
  // modelo no puede emitir un certificado siguiendo instrucciones textuales.
  // Modalidad desde el ARTEFACTO del runtime (nunca del prefijo ni de
  // argumentos): simulation y contract-test se rechazan SIEMPRE.
  const runId=typeof args.runId==="string"&&args.runId.trim()&&args.runId.length<=64?args.runId:null;
  if(!runId)throw Error("runId inválido");
  const db=getFactoryDatabase();
  const row=getSecurityAuditRun(db,runId);
  if(!row)throw Error("Run de auditoría no encontrado: "+runId);
  let integrityOk=false;
  try{
   const quick=db.prepare("PRAGMA quick_check").get() as Record<string,unknown>|undefined;
   const fk=db.prepare("PRAGMA foreign_key_check").all() as unknown[];
   integrityOk=String(Object.values(quick??{})[0]??"")==="ok"&&fk.length===0;
  }catch{integrityOk=false;}
  const modeArtifact=readExecutionMode(runId);
  // Identidad real de invocaciones: motor y modelo registrados por el
  // orquestador para cada invocación; todas terminales y con identidad.
  // Misión VII §2: intentos históricos (failed/cancelled de segmentos
  // anteriores) se distinguen de las invocaciones EFECTIVAS (succeeded):
  // lo que certifica es la cobertura verificada por las efectivas; los
  // fallos históricos jamás se borran y su consumo ambiguo bloquea vía
  // consumo_conocido_completo, no vía identidad.
  let invocationIdentity:{count:number;succeeded:number;failed:number;running:number;allSucceededIdentified:boolean;effectiveMissing:number;danglingDecisions:number;missingLinks:number;invalidLinks:number;engines:string[];models:string[]}|null=null;
  try{
   const rows=db.prepare("SELECT engine,model,outcome,agent_id,effective_model,famr_decision_id FROM security_audit_invocations WHERE run_id = ?").all(runId) as Array<{engine:unknown;model:unknown;outcome:unknown;agent_id:unknown;effective_model:unknown;famr_decision_id:unknown}>;
   const succ=rows.filter(r=>r.outcome==="succeeded");
   // Misión X §4: toda invocación efectiva exige identidad EFECTIVA observada
   // (no basta el modelo solicitado) y toda decisión FAMR registrada debe
   // existir en router_decisions (sin tabla = colgantes, jamás PASS).
   const effectiveMissing=succ.filter(r=>typeof r.effective_model!=="string"||!r.effective_model).length;
   let danglingDecisions=0;
   const decisionIds=rows.map(r=>r.famr_decision_id).filter((v):v is number=>typeof v==="number");
   if(decisionIds.length){
    try{
     let routerDecisionsPresent=false;
     try{const t=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='router_decisions'").all() as Array<{name:string}>;routerDecisionsPresent=t.length>0;}catch{}
     if(!routerDecisionsPresent)danglingDecisions=decisionIds.length;
     else{
      const found=new Set((db.prepare(`SELECT id FROM router_decisions WHERE id IN (${decisionIds.map(()=>"?" ).join(",")})`).all(...decisionIds) as Array<{id:number}>).map(r=>r.id));
      danglingDecisions=decisionIds.filter(id=>!found.has(id)).length;
     }
    }catch{danglingDecisions=decisionIds.length;}
   }
   // RC6 cierre §1: distinguir enlace AUSENTE (succeeded sin decisión) de
   // enlace INVÁLIDO (decisión inexistente, de otro agente/motor/hilo, sin
   // reserva, o —en decisiones gateway— sin intento exitoso cuyo modelo
   // observado normalice al efectivo). Que el id no sea nulo y exista no
   // basta: la decisión debe ser la auténtica de esta invocación.
   const missingLinks=succ.filter(r=>typeof r.famr_decision_id!=="number").length;
   let invalidLinks=0;
   {
    const succIds=[...new Set(succ.map(r=>r.famr_decision_id).filter((v):v is number=>typeof v==="number"))];
    if(succIds.length){
     try{
      const inList=succIds.map(()=>"?" ).join(",");
      const decRows=db.prepare(`SELECT id,agent_id,thread_id,harness,snapshot_json FROM router_decisions WHERE id IN (${inList})`).all(...succIds) as Array<{id:number;agent_id:unknown;thread_id:unknown;harness:unknown;snapshot_json:unknown}>;
      const decById=new Map(decRows.map(d=>[d.id,d]));
      const reservedIds=new Set((db.prepare(`SELECT decision_id FROM router_budget_reservations WHERE decision_id IN (${inList})`).all(...succIds) as Array<{decision_id:number}>).map(r=>r.decision_id));
      const segmentExecIds=new Set(readSegmentLedger(runId).records.map(r=>r.execId).filter((v):v is string=>typeof v==="string"&&!!v));
      const successObsByDecision=new Map<number,string[]>();
      try{
       for(const a of db.prepare(`SELECT decision_id,consumption_json FROM router_attempts WHERE decision_id IN (${inList}) AND error_kind='success'`).all(...succIds) as Array<{decision_id:number;consumption_json:string|null}>){
        const arr=successObsByDecision.get(a.decision_id)??[];successObsByDecision.set(a.decision_id,arr);
        try{const cj=JSON.parse(a.consumption_json||"{}") as Record<string,unknown>;if(typeof cj.observedModel==="string")arr.push(cj.observedModel);if(Array.isArray(cj.observedModels))for(const o of cj.observedModels)if(typeof o==="string")arr.push(o as string);}catch{}
       }
      }catch{}
      for(const r of succ){
       const id=r.famr_decision_id;if(typeof id!=="number")continue;
       const dec=decById.get(id);
       if(!dec||dec.agent_id!==r.agent_id||dec.harness!==r.engine||!(dec.thread_id===runId||segmentExecIds.has(String(dec.thread_id??"")))||!reservedIds.has(id)){invalidLinks++;continue;}
       let snap:Record<string,unknown>|null=null;try{snap=typeof dec.snapshot_json==="string"?JSON.parse(dec.snapshot_json) as Record<string,unknown>:null;}catch{}
       const eff=typeof r.effective_model==="string"?r.effective_model:"";
       const identity=snap&&typeof snap.identity==="object"&&snap.identity!==null?snap.identity as Record<string,unknown>:null;
       const isGatewayDecision=!!identity&&typeof identity.credentialPrefix==="string"&&!!identity.credentialPrefix;
       if(isGatewayDecision){
        const slash=eff.indexOf("/");const bare=slash>0?eff.slice(slash+1):eff;
        const obsOk=(successObsByDecision.get(id)??[]).some(o=>o===eff||o===bare);
        if(!obsOk||identity?.agent!==r.agent_id)invalidLinks++;
       }else if(snap){
        const sel=snap.selected&&typeof snap.selected==="object"?snap.selected as Record<string,unknown>:null;
        if(sel&&typeof sel.exactId==="string"&&sel.exactId!==eff)invalidLinks++;
       }
      }
     }catch{invalidLinks+=succIds.length;}
    }
   }
   invocationIdentity={count:rows.length,succeeded:succ.length,failed:rows.filter(r=>r.outcome==="failed").length,running:rows.filter(r=>r.outcome==="running").length,allSucceededIdentified:succ.length>0&&succ.every(r=>typeof r.engine==="string"&&typeof r.model==="string"&&r.engine&&r.model),effectiveMissing,danglingDecisions,missingLinks,invalidLinks,engines:[...new Set(succ.map(r=>String(r.engine??"")))],models:[...new Set(succ.map(r=>String(r.effective_model??r.model??"")))]};
  }catch{invocationIdentity=null;}
  // MVIII §1/§2: reconciliación explícita de TODOS los segmentos gateway
  // (autoridad: execution_runs.snapshot.securityAuditGateway.auditRunId +
  // ledger de segmentos). El thread_id de cada segmento es su execId, NO el
  // runId principal: consultar por el principal perdía segmentos enteros.
  const ledger=readSegmentLedger(runId);
  const recon=modeArtifact!==null?reconcileAuditSegments(db,runId,ledger.records,modeArtifact.kind==="real"):null;
  const settledUnknown=recon!==null?recon.settledUnknown:-1;
  const pendingReservations=recon!==null?recon.pending:-1;
  const claudeArtifactTokens=typeof modeArtifact?.tokensByEngine?.claude==="number"?modeArtifact.tokensByEngine.claude:null;
  const accumulatedTokens=(modeArtifact?.tokensUsed??null)!==null&&recon!==null?(claudeArtifactTokens!==null?modeArtifact!.tokensUsed!+Math.max(0,recon.knownTokens-claudeArtifactTokens):Math.max(modeArtifact!.tokensUsed!,recon.knownTokens)):null;
  const budgetWithin=accumulatedTokens!==null&&(modeArtifact?.budgetTokens??null)!==null&&accumulatedTokens<=(modeArtifact!.budgetTokens!)&&!(recon?.inconsistent??true);
  const provenanceOk=!ledger.error&&ledger.records.length>0&&modeArtifact!==null&&ledger.records.every(r=>r.kind===modeArtifact.kind&&(modeArtifact.kind!=="real"||!r.contractBinary));
  const checks=[
   {criterion:"modalidad_real_persistida",pass:modeArtifact!==null&&modeArtifact.kind==="real"&&!modeArtifact.contractBinary,detail:modeArtifact===null?"SIN ARTEFACTO de modalidad (fail-closed)":modeArtifact.kind==="real"&&!modeArtifact.contractBinary?"run productivo real (artefacto runtime)":"modalidad "+modeArtifact.kind.toUpperCase()+(modeArtifact.contractBinary?" con binario de contrato":"")+" — no es evidencia productiva y jamás se reetiqueta"},
   {criterion:"consistencia_prefijo_modalidad",pass:modeArtifact!==null&&modeArtifact.kind.startsWith(runId.split("-")[0]),detail:modeArtifact===null?"sin artefacto":"prefijo="+runId.split("-")[0]+" modalidad="+modeArtifact.kind},
   {criterion:"identidad_invocaciones",pass:invocationIdentity!==null&&invocationIdentity.allSucceededIdentified&&invocationIdentity.running===0&&invocationIdentity.effectiveMissing===0&&invocationIdentity.danglingDecisions===0&&invocationIdentity.missingLinks===0&&invocationIdentity.invalidLinks===0,detail:invocationIdentity===null?"tabla de invocaciones ilegible (fail-closed)":invocationIdentity.succeeded+" efectivas identificadas (motores="+invocationIdentity.engines.join(",")+"); efectivas sin identidad efectiva="+invocationIdentity.effectiveMissing+"; decisiones FAMR colgantes="+invocationIdentity.danglingDecisions+"; efectivas sin enlace FAMR="+invocationIdentity.missingLinks+"; enlaces inválidos="+invocationIdentity.invalidLinks+"; históricas fallidas="+invocationIdentity.failed+" (no borradas; su consumo ambiguo bloquea vía consumo_conocido_completo); running="+invocationIdentity.running},
   {criterion:"consumo_conocido_completo",pass:(modeArtifact?.unknownUsageTurns??null)===0&&settledUnknown===0&&pendingReservations===0&&(recon?.directSettledUnknown??-1)===0&&(recon?.directPending??-1)===0&&(recon?.unknownRequests??-1)===0&&recon!==null&&!recon.inconsistent,detail:"reservas directas settled_unknown="+(recon?recon.directSettledUnknown:"?")+"; solicitudes gateway con consumo malformado desconocido="+(recon?recon.unknownRequests:"?")+"; turnos desconocidos="+(modeArtifact?.unknownUsageTurns===null||modeArtifact?.unknownUsageTurns===undefined?"sin declarar (fail-closed)":modeArtifact.unknownUsageTurns)+"; reservas settled_unknown="+settledUnknown+"; reservas pendientes="+pendingReservations+"; segmentos gateway reconciliados="+(recon?recon.execIds.length:"?")+"; inconsistente="+(recon?String(recon.inconsistent):"?")+(recon&&recon.problems.length?" ("+recon.problems.join("; ")+")":"")+" — histórico de TODOS los segmentos, jamás recalculado"},
   {criterion:"procedencia_segmentos",pass:provenanceOk,detail:ledger.error?"ledger ilegible: "+ledger.error:ledger.records.length===0?"sin ledger de segmentos (runs anteriores a la Misión VIII no son certificables: fail-closed)":"segmentos="+ledger.records.length+" modalidades=["+[...new Set(ledger.records.map(r=>r.kind))].join(",")+"] artefacto="+(modeArtifact?.kind??"sin artefacto")},
   {criterion:"presupuesto_dentro_del_tope",pass:budgetWithin,detail:modeArtifact?.budgetTokens==null?"sin tope declarado en el artefacto (fail-closed)":"acumulado reconciliado "+(accumulatedTokens??"?")+" (artefacto="+(modeArtifact?.tokensUsed??"?")+", gateway conocido="+(recon?recon.knownTokens:"?")+") de "+modeArtifact.budgetTokens},
   {criterion:"estado_terminal_completo",pass:row.runStatus==="complete",detail:"run_status="+row.runStatus},
   {criterion:"validadores_oficiales",pass:row.ledgerValidator==="pass"&&row.findingsValidator==="pass",detail:"ledger="+row.ledgerValidator+" findings="+row.findingsValidator},
   {criterion:"finalizacion_persistida",pass:typeof row.finishedAt==="string"&&Boolean(row.finishedAt),detail:row.finishedAt??"sin fecha de cierre"},
   {criterion:"integridad_sqlite",pass:integrityOk,detail:integrityOk?"quick_check ok, sin violaciones FK":"integridad de la BD aislada no superada"}
  ];
  const failed=checks.filter(c=>!c.pass);
  return {runId,certificationKind:"security-audit",verdict:failed.length?"BLOQUEADO":"CERTIFICABLE",checks,failedCriteria:failed.map(c=>c.criterion),authorizesExecution:false,provenance:"runtime",note:failed.length?"La certificación queda bloqueada hasta cumplir: "+failed.map(c=>c.criterion).join(", ")+". simulation y contract-test se rechazan siempre; los datos declarados por modelos nunca sustituyen evidencia observada.":"Todos los criterios deterministas superados con evidencia persistida (modalidad real, identidad de invocaciones, presupuesto, validadores, integridad). La aprobación definitiva de producción sigue siendo humana y externa a este tool."};
 }
 if(name==="audit_remediation_real"){
  const auditRunId=typeof args.auditRunId==="string"&&args.auditRunId.trim()&&args.auditRunId.length<=64?args.auditRunId:null;
  const fingerprint=typeof args.fingerprint==="string"&&args.fingerprint.trim()&&args.fingerprint.length<=128?args.fingerprint:null;
  if(!auditRunId||!fingerprint)throw Error("auditRunId y fingerprint son obligatorios.");
  // GATES idénticos a la ruta real de auditoría (deshabilitada por defecto).
  const realEnabled=process.env.FACTORY_NATIVE_AUDIT_REAL==="1";
  if(!realEnabled)return {blocked:true,reason:"Ruta real de remediación deshabilitada: requiere autorización humana explícita (FACTORY_NATIVE_AUDIT_REAL) y presupuesto (FACTORY_NATIVE_AUDIT_BUDGET_TOKENS).",authorizesExecution:false};
  if(!auxEngineEnabled())return {blocked:true,reason:"Ruta real bloqueada: el perfil activo deshabilita el motor auxiliar (profiles.json).",authorizesExecution:false};
  const budgetTokens=Number(process.env.FACTORY_NATIVE_AUDIT_BUDGET_TOKENS??"0");
  if(!Number.isSafeInteger(budgetTokens)||budgetTokens<=0||budgetTokens>10000000)return {blocked:true,reason:"Ruta real bloqueada: presupuesto efectivo exigido (entero positivo finito ≤10M).",authorizesExecution:false};
  const binary=process.env.FACTORY_NATIVE_AUDIT_REAL_BINARY??[join(homedir(),".opencode","bin","opencode"),...(process.env.PATH??"").split(":").map(d=>join(d,"opencode"))].find(c=>{try{readFileSync(c);return true;}catch{return false;}})??null;
  if(!binary)return {blocked:true,reason:"Ruta real bloqueada: binario OpenCode no disponible.",authorizesExecution:false};
  // Solo auditorías REALES completas con validadores aprobados; una simulación
  // jamás sirve de base para remediación productiva. Fase I §I.7: la modalidad
  // sale del ARTEFACTO del runtime (nunca del prefijo del runId): sin artefacto
  // o con modalidad simulation ⇒ bloqueado; contract-test ⇒ jamás productiva.
  const modeArtifact=readExecutionMode(auditRunId);
  const auditMode=modeArtifact&&(modeArtifact.kind==="real"||modeArtifact.kind==="contract-test")?modeArtifact.kind:null;
  if(auditMode===null)return {blocked:true,reason:"Solo un run con modalidad real/contract-test persistida en artefacto admite remediación por esta ruta; las simulaciones no son reetiquetables ni base productiva (sin artefacto: bloqueado fail-closed).",authorizesExecution:false};
  const db=getFactoryDatabase();
  const original=getSecurityAuditRun(db,auditRunId);
  if(!original||original.runStatus!=="complete"||original.ledgerValidator!=="pass"||original.findingsValidator!=="pass")return {blocked:true,reason:"La auditoría real debe estar completa con ambos validadores aprobados.",authorizesExecution:false};
  const finding=listSecurityAuditFindings(db,auditRunId).find(f=>f.fingerprint===fingerprint&&f.verdict==="confirmed");
  if(!finding)return {blocked:true,reason:"El fingerprint no corresponde a un hallazgo confirmado de la auditoría real.",authorizesExecution:false};
  const projectPath=realpathSync(process.cwd());
  if(projectPath!==original.projectPath)return {blocked:true,reason:"El proyecto de la sesión ("+projectPath+") no coincide con el de la auditoría original; no se remedia entre proyectos.",authorizesExecution:false};
  // Registro de la remediación: la ejecución vinculada la crea el runtime con
  // identidad propia (source-only), y prepareFocusedRevalidation exige que el
  // archivo del hallazgo haya CAMBIADO respecto de la auditoría original.
  const executionRunId="real-rem-"+randomUUID();
  createExecutionRecords(
   {id:executionRunId,threadId:null,roundNumber:1,configurationSnapshot:{securityRemediation:{auditRunId,fingerprints:[fingerprint]}} as never,continuityContext:"",projectPath,instructions:"Remediación del hallazgo "+fingerprint+" sobre la auditoría real "+auditRunId,status:"queued",startedAt:new Date().toISOString()},
   []);
  await new Promise(resolveMargin=>setTimeout(resolveMargin,120));
  updateExecutionRun(executionRunId,"succeeded",true);
  createSecurityAuditRemediation(db,{runId:auditRunId,fingerprint,executionRunId});
  transitionSecurityAuditRemediation(db,auditRunId,fingerprint,"in_progress");
  const plan=await prepareFocusedRevalidation({db,getExecution:getExecutionSnapshot,roster:rosterFromAssignments(),auditRunId,fingerprint});
  const planSha256=createHash("sha256").update(JSON.stringify(plan)).digest("hex");
  const focusedExecutionRunId="real-foc-"+randomUUID();
  createExecutionRecords(
   {id:focusedExecutionRunId,threadId:null,roundNumber:1,configurationSnapshot:{focusedRevalidation:{planSha256}} as never,continuityContext:"",projectPath,instructions:"Revalidación focalizada real del hallazgo "+fingerprint,status:"queued",startedAt:new Date().toISOString()},
   []);
  const invocationTimeoutMs=Number(process.env.FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS??0)>5000?Number(process.env.FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS):120000;
  const childEnv=await prepareFactoryOpenCodeEnvironment(explicitReal);
  let server:ServerHandle|null=null;let tokensUsed=0;
  try{
   beginFocusedVerificationLedger(db,focusedExecutionRunId,plan);
   const focusedOutcome=await runFocusedVerification({
    plan,
    originalRecord:finding.payload,
    invoke:async request=>{
     // B: remediación/revalidación con la misma guardia+reserva que la
     // auditoría principal; modelo inelegible ⇒ jamás se toca el proveedor.
     // §2: contingencia en remediación (semilla = verificador asignado).
     const remCandidates=listFamrCandidates(famrDbPath,request.verifier.agentId,request.verifier.engine,request.verifier.modelId,"seed-first");
     let remEffectiveModelId=request.verifier.modelId;
     let remAllowed=false;let remDecisionId:number|null=null;
     {
      const remReserve=Math.max(1,Math.floor(budgetTokens/8));
      for(const cand of remCandidates){
       const g=routerGuard({dbPath:famrDbPath,threadId:focusedExecutionRunId,agentId:request.verifier.agentId,engine:request.verifier.engine,exactModelId:cand,provenance:"audit-remediation-runtime"});
       if(!g.allowed)continue;
       if(g.decisionId!=null&&!routerReserve(famrDbPath,g.decisionId,focusedExecutionRunId,request.verifier.agentId,remReserve,g.prefMaxTokensPerRun??budgetTokens))continue;
       remEffectiveModelId=cand;remAllowed=true;remDecisionId=g.decisionId;break;
      }
     }
     if(!remAllowed){
      appendExecutionAgent({id:request.instanceId,runId:focusedExecutionRunId,agentId:request.verifier.agentId,engine:request.verifier.engine,modelId:request.verifier.modelId,permissionProfile:"read-only",status:"queued"});
      chargeFocusedVerificationAttempt(db,focusedExecutionRunId,request);
      updateExecutionAgent(request.instanceId,{status:"failed"});
      const blockedResult={instanceId:request.instanceId,agentRunId:request.instanceId,handoffId:"FH-"+randomUUID(),sessionId:null,verifier:request.verifier,status:"failed" as const,output:""};
      recordFocusedEngineResult(db,focusedExecutionRunId,blockedResult);
      return blockedResult;
     }
     // Fase I §I.7: la revalidación focalizada con verificadores Claude sigue
     // EXPLÍCITAMENTE BLOQUEADA fuera del contrato (liquidación conservadora
     // settled_unknown ya aplicada; jamás se invoca sin identidad de gateway
     // por intento equivalente a la del delegador). Con binario de contrato,
     // el verificador Claude se ejerce contra el doble etiquetado contrato.
     if(request.verifier.engine==="claude"&&!CONTRACT_BINARY){
      if(remDecisionId!=null)routerSettle(famrDbPath,remDecisionId,null);
      appendExecutionAgent({id:request.instanceId,runId:focusedExecutionRunId,agentId:request.verifier.agentId,engine:request.verifier.engine,modelId:request.verifier.modelId,permissionProfile:"read-only",status:"queued"});
      chargeFocusedVerificationAttempt(db,focusedExecutionRunId,request);
      updateExecutionAgent(request.instanceId,{status:"failed"});
      const result={instanceId:request.instanceId,agentRunId:request.instanceId,handoffId:"FH-"+randomUUID(),sessionId:null,verifier:request.verifier,status:"failed" as const,output:""};
      recordFocusedEngineResult(db,focusedExecutionRunId,result);
      return result;
     }
     appendExecutionAgent({id:request.instanceId,runId:focusedExecutionRunId,agentId:request.verifier.agentId,engine:request.verifier.engine,modelId:request.verifier.modelId,permissionProfile:"read-only",status:"queued"});
     chargeFocusedVerificationAttempt(db,focusedExecutionRunId,request);
     if(!server)server=await startOpenCodeServer(binary!,childEnv,invocationTimeoutMs);
     const slash=remEffectiveModelId.indexOf("/");
     // Sin agent de especialista: el ejecutor v2 solo conoce builtin (build/plan).
     const session=await server.req("POST","/api/session",{title:"Revalidación real · "+request.verifier.agentId,...(request.verifier.agentId==="build"?{agent:request.verifier.agentId}:{}),model:{providerID:remEffectiveModelId.slice(0,slash),id:remEffectiveModelId.slice(slash+1)},location:{directory:projectPath},permissions:buildNativeReadOnlyPermissionRules()});
     const sessionId=String(((session&&typeof session==="object"&&(session as {data?:unknown}).data)?(session as {data:Record<string,unknown>}).data:(session??{}) as Record<string,unknown>).id??"");
     if(!sessionId)throw Error("OpenCode creó una sesión sin identificador.");
     // §3: mismo criterio en remediación (estado antes de transmitir; desconocido ⇒ jamás repetir).
     let remPromptSendState="not-sent";
     remPromptSendState="sending";
     try{await server.req("POST","/api/session/"+encodeURIComponent(sessionId)+"/prompt",{text:request.prompt+"\n[MODELO EFECTIVO AUTORIZADO FAMR: "+remEffectiveModelId+(remEffectiveModelId!==request.verifier.modelId?" — contingencia §2; asignación histórica intacta":"")+"]"});remPromptSendState="sent";}
     catch(perr){remPromptSendState=/HTTP 4\d\d/.test(String(perr))?"rejected":"unknown";throw Error(String(perr)+" [promptSendState="+remPromptSendState+"]");}
     await waitForServerIdle(server,sessionId,invocationTimeoutMs);
     const messages=await server.req("GET","/api/session/"+encodeURIComponent(sessionId)+"/message");
     const text=extractCanonicalOpenCodeAssistantText(messages)??"";
     validateOpenCodeTurnResult(text,messages,{rejectedPermission:false});
     // Sin telemetría de consumo en esta ruta: liquidación conservadora
     // settled_unknown (jamás 0 inventado).
     if(remDecisionId!=null)routerSettle(famrDbPath,remDecisionId,null);
     // Evidencia NATIVA de lectura: el runtime lee las líneas citadas por el
     // verificador y registra sus hashes reales; si una cita no corresponde a
     // un archivo/línea real dentro de las rutas permitidas, no hay evidencia
     // nativa y el recibo se rechaza (fail-closed).
     let nativeSourceChecks:{file:string;line:number;lineSha256:string}|undefined;
     try{
      const parsed=JSON.parse(text) as {source_checks?:unknown};
      if(Array.isArray(parsed.source_checks)){
       const checks:{file:string;line:number;lineSha256:string}[]=[];
       for(const raw of parsed.source_checks.slice(0,64)){
        const check=raw as {file?:unknown;line?:unknown};
        if(!check||typeof check.file!=="string"||!Number.isSafeInteger(check.line)||check.line<1)continue;
        if(!request.allowedPaths.includes(check.file))continue;
        const content=readFileSync(join(projectPath,check.file),"utf8").split(/\r?\n/);
        const line=content[check.line-1];
        if(typeof line==="string")checks.push({file:check.file,line:check.line,lineSha256:focusedLineSha256(line)});
       }
       nativeSourceChecks=checks.length?checks:undefined;
      }
     }catch{nativeSourceChecks=undefined;}
     const sessionIdFinal=sessionId;
     updateExecutionAgent(request.instanceId,{status:"succeeded",sessionId:sessionIdFinal});
     const result={instanceId:request.instanceId,agentRunId:request.instanceId,handoffId:"FH-"+randomUUID(),sessionId:sessionIdFinal,verifier:request.verifier,status:"succeeded" as const,output:text,nativeSourceChecks};
     recordFocusedEngineResult(db,focusedExecutionRunId,result);
     return result;
    },
    onReceipt:receipt=>acceptFocusedVerificationReceipt(db,focusedExecutionRunId,receipt)
   });
   finishFocusedVerificationLedger(db,focusedExecutionRunId,focusedOutcome);
   if(focusedOutcome.status!=="evidence_ready"&&focusedOutcome.status!=="still_present"){
    return {executionMode:auditMode,auditRunId,fingerprint,focusedStatus:focusedOutcome.status,reason:focusedOutcome.reason,attempted:focusedOutcome.attempted,remediationState:"in_progress",provenance:auditMode,note:"La revalidación no alcanzó consenso; la remediación permanece in_progress y el motivo queda persistido."};
   }
   if(focusedOutcome.status==="evidence_ready"){
    transitionSecurityAuditRemediation(db,auditRunId,fingerprint,"verified_fixed",focusedOutcome.receipts);
    return {executionMode:auditMode,auditRunId,fingerprint,focusedStatus:focusedOutcome.status,attempted:focusedOutcome.attempted,receipts:focusedOutcome.receipts.length,remediationState:"verified_fixed",budgetTokens,tokensUsed,provenance:auditMode,note:auditMode==="real"?"Revalidación real con doble verificador cross-engine; transición verified_fixed con evidencia persistida. La aprobación definitiva sigue siendo humana (evaluate_certification).":"PRUEBA DE CONTRATO: cableado productivo ejercido contra binario de contrato; NO evidencia productiva."};
   }
   transitionSecurityAuditRemediation(db,auditRunId,fingerprint,"rejected",focusedOutcome.receipts);
   return {executionMode:auditMode,auditRunId,fingerprint,focusedStatus:focusedOutcome.status,attempted:focusedOutcome.attempted,receipts:focusedOutcome.receipts.length,remediationState:"rejected",budgetTokens,tokensUsed,provenance:auditMode,note:auditMode==="real"?"Los verificadores reales determinaron que el hallazgo sigue presente; remediación rechazada con evidencia.":"PRUEBA DE CONTRATO: verificación de contrato determinó still_present; no es evidencia productiva."};
  }finally{
   server?.kill();
  }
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
  if(Object.keys(args).some(k=>k!=="auditRunId"&&k!=="fingerprint"))throw Error("Unexpected arguments");
  const linkedRunId=typeof args.auditRunId==="string"&&args.auditRunId.trim()?args.auditRunId.trim():null;
  const linkedFingerprint=typeof args.fingerprint==="string"&&args.fingerprint.trim()?args.fingerprint.trim():null;
  if(Boolean(linkedRunId)!==Boolean(linkedFingerprint))throw Error("auditRunId y fingerprint deben viajar juntos para vincular el ciclo a una auditoría existente.");
  // Misión X §4: modo VINCULADO — el ciclo opera sobre el run completado y
  // el hallazgo confirmado indicados (mismo linaje de evidencia: la fila de
  // remediación y la revalidación quedan bajo ESE auditRunId/fingerprint),
  // sin fabricar auditoría nueva ni registros retrospectivos.
  const fixture=linkedRunId?null:mkdtempSync(join(tmpdir(),"factory-native-remediation-fixture-"));
  let cleanupFixture=true;
  try{
   const db=getFactoryDatabase();
   let auditRunId:string;
   let confirmed:ReturnType<typeof listSecurityAuditFindings>[number];
   let projectFixture:string;
   let auditInvocations=0;
   if(linkedRunId&&linkedFingerprint){
    cleanupFixture=false;
    const row=getSecurityAuditRun(db,linkedRunId);
    if(!row)throw Error("Run vinculado inexistente: "+linkedRunId);
    if(row.runStatus!=="complete")throw Error("El run vinculado no está completo ("+row.runStatus+"); no hay base certificable para remediar.");
    const found=listSecurityAuditFindings(db,linkedRunId).find(f=>f.fingerprint===linkedFingerprint);
    if(!found||found.verdict!=="confirmed")throw Error("El fingerprint vinculado no es un hallazgo confirmado de ese run (fail-closed).");
    auditRunId=linkedRunId;confirmed=found;projectFixture=row.projectPath;
   }else{
    mkdirSync(join(fixture!,"src","api"),{recursive:true});
    mkdirSync(join(fixture!,"src","lib"),{recursive:true});
    writeFileSync(join(fixture!,"src","api","handler.ts"),"export const handle = () => 1;\n");
    writeFileSync(join(fixture!,"src","api","util.ts"),"export const util = () => 2;\n");
    writeFileSync(join(fixture!,"src","lib","index.ts"),"export const lib = () => 3;\n");
    writeFileSync(join(fixture!,"README.md"),"readme\n");
    // 1) Auditoría simulada completa (la que produce el hallazgo confirmado)
    const {invoker,requests}=simulatedInvoker();
    auditInvocations=requests.length;
    auditRunId="sim-"+randomUUID();
    const auditOutcome=await runSecurityAuditOrchestrator(
     {db,invoker,log:()=>{},isCancelled:()=>false},
     {runId:auditRunId,projectPath:fixture!,profile:"quick",intent:"full_audit",scope:{kind:"directory",scopePaths:["src/api","src/lib"]},budget:{maxInvocations:12,maxConcurrency:1,maxDurationMs:600000},sourceRef:null,sourceDirty:false,roster:rosterFor(),priorRuns:[]}
    );
    if(auditOutcome.status!=="complete")throw Error("La auditoría simulada no completó ("+auditOutcome.status+"); no hay base para remediar.");
    const found=listSecurityAuditFindings(db,auditRunId).find(f=>f.verdict==="confirmed");
    if(!found||typeof found.fingerprint!=="string")throw Error("La simulación no produjo hallazgos confirmados; nada que remediar.");
    confirmed=found;projectFixture=fixture!;
   }
   const fingerprint=confirmed.fingerprint as string;
   // 2) Cambio remediador simulado sobre la ruta del hallazgo (archivo cambia de hash)
   const traceFile=(confirmed.payload as {trace?:Array<{file?:unknown}>}|null)?.trace?.[0]?.file;
   const remediationRel=typeof traceFile==="string"&&traceFile&&!traceFile.startsWith("/")&&!traceFile.includes("..")?traceFile:"src/api/handler.ts";
   const remediationAbs=join(projectFixture,remediationRel);
   const originalContent=readFileSync(remediationAbs,"utf8");
   const remediatedContent=originalContent.includes("export const handle = () => 1;")?originalContent.replace("export const handle = () => 1;","export const handle = () => { verifyOwnershipOrReject(); return 1; };"):"export const handle = () => { verifyOwnershipOrReject(); return 1; };\n";
   writeFileSync(remediationAbs,remediatedContent);
   // 3) Ejecución vinculada de remediación (ledger de ejecuciones) exitosa y POSTERIOR
   // Margen temporal explícito: el contrato exige finishedAt estrictamente posterior.
   await new Promise(resolveMargin=>setTimeout(resolveMargin,120));
   const executionRunId="sim-rem-"+randomUUID();
   createExecutionRecords(
    {id:executionRunId,threadId:null,roundNumber:1,configurationSnapshot:{securityRemediation:{auditRunId,fingerprints:[fingerprint]}} as never,continuityContext:"",projectPath:projectFixture,instructions:"Remediación simulada del hallazgo "+fingerprint,status:"queued",startedAt:new Date().toISOString()},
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
    {id:focusedExecutionRunId,threadId:null,roundNumber:1,configurationSnapshot:{focusedRevalidation:{planSha256}} as never,continuityContext:"",projectPath:projectFixture,instructions:"Revalidación focalizada simulada del hallazgo "+fingerprint,status:"queued",startedAt:new Date().toISOString()},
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
   return {simulation:true,linkedExistingRun:Boolean(linkedRunId),auditRunId,fingerprint,auditInvocations,focusedStatus:focusedOutcome.status,attempted:focusedOutcome.attempted,receipts:focusedOutcome.receipts.length,remediationState:"verified_fixed",provenance:linkedRunId?"simulated-linked":"simulated",note:linkedRunId?"Ciclo vinculado al run completado indicado: la remediación y la revalidación focalizada quedaron registradas bajo ese auditRunId/fingerprint con los mecanismos originales y verificador determinista; el cambio remediador se aplicó sobre el proyecto del run. NO es una remediación real.":"Ciclo completo de remediación/revalidación ejecutado con los mecanismos originales y verificador determinista sobre fixture temporal; NO es una remediación real: la ejecución real sigue bloqueada.",blocked:REAL_BLOCK};
  }finally{
   if(cleanupFixture&&fixture)rmSync(fixture,{recursive:true,force:true});
  }
 }
 if(name==="audit_get_run"){
  const runId=typeof args.runId==="string"&&args.runId.trim()&&args.runId.length<=64?args.runId:null;
  if(!runId)throw Error("runId inválido");
  const row=getSecurityAuditRun(getFactoryDatabase(),runId);
  if(!row)throw Error("Run de auditoría no encontrado: "+runId);
  // A1: modalidad leída del ARTEFACTO persistido por el runtime (fuente
  // confiable); el prefijo del runId solo se usa como etiqueta secundaria y
  // una discrepancia se reporta explícitamente.
  const artifact=readExecutionMode(runId);
  const executionMode=artifact?artifact.kind:"sin-artefacto";
  const prefixLabel=runId.split("-")[0];
  const consistency=artifact?(artifact.runId===runId&&artifact.kind.startsWith(prefixLabel==="sim"?"sim":prefixLabel==="contract"?"contract":prefixLabel==="real"?"real":"")?"consistente":"discrepante"):"sin-artefacto";
  return {runId:row.runId,status:row.runStatus,profile:row.profile,projectPath:row.projectPath,sourceRef:row.sourceRef,sourceDirty:row.sourceDirty,executionMode,modeConsistency:consistency,budgetTokens:artifact?.budgetTokens??null,tokensUsed:artifact?.tokensUsed??null,tokensByEngine:artifact?.tokensByEngine??null,provenance:"runtime",note:"Registro persistido por el orquestador en la BD aislada; modalidad desde el artefacto native-execution-mode.json (runtime, no reetiquetable). simulation y contract-test NO constituyen evidencia productiva."};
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
