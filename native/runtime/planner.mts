import {createInterface} from "node:readline";
import {planTask} from "../../control-center/src/api/task-planner.js";
import {adaptiveRosterFromPlan,deriveWavePlan} from "../../control-center/src/api/adaptive-harness.js";
import {planAdaptiveBudget} from "../../control-center/src/api/adaptive-optimization.js";
// Fase B (opt-in): presupuestos adaptativos consultivos en plan_task.
// Sin FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1 la salida es byte-idéntica.
import {isNativeAdaptiveOptimizationEnabled} from "./optimization.mjs";
import {requiresFullTeamInstructions} from "../../control-center/src/api/orchestration.js";
import {detectSecurityAuditIntent} from "../../control-center/src/api/security-audit-intent.js";
const status={mode:"experimental-read-only",coordinator:"claude-code",available:["adaptive-planning","project-rooted-filesystem","advisory-agents","isolated-persistence-ledger","auditor-invariant-hooks","run-ledger","opencode-delegation-preparation","security-intent-detection","provider-profiles","security-audit-simulation","security-audit-profiles","remediation-revalidation-simulation","productive-engine-routes-gated","deterministic-certifier"],pending:["opencode-real-execution-authorization","audit-real-execution-authorization","claude-engine-productive-adapter"],authorizesExecution:false};
const defs=[
 {name:"pilot_status",description:"Report experimental native integration capabilities.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"plan_task",description:"Recommend specialists from existing deterministic factory planner; never execute. mode: quick|adaptive|deep (Misión IV §2; sin mode se deriva de kind/depth/complexity).",inputSchema:{type:"object",properties:{instructions:{type:"string",minLength:1,maxLength:20000},fullTeam:{type:"boolean"},mode:{type:"string",enum:["quick","adaptive","deep"]}},required:["instructions"],additionalProperties:false}},
 {name:"detect_audit_intent",description:"Clasificación determinista de intención de seguridad (guidance/remediation/full_audit) del backend real; ambigüedad exige clarificación.",inputSchema:{type:"object",properties:{text:{type:"string",minLength:1,maxLength:20000}},required:["text"],additionalProperties:false}}
];
function call(name:unknown,a:unknown){
 if(!a||typeof a!=="object"||Array.isArray(a))throw Error("Invalid arguments");
 const args=a as Record<string,unknown>;
 if(name==="pilot_status"){if(Object.keys(args).length)throw Error("Unexpected arguments");return status;}
 if(name==="detect_audit_intent"){
  if(Object.keys(args).some(k=>k!=="text")||typeof args.text!=="string"||!args.text.trim()||args.text.length>20000)throw Error("Invalid intent arguments");
  return {...detectSecurityAuditIntent(args.text),authorizesExecution:false,note:"Clasificación determinista del backend; full_audit NO ejecuta la auditoría integral: esa ruta sigue pendiente en el piloto (Fase 9)."};
 }
 if(name!=="plan_task")throw Error("Unknown or disabled tool");
 if(Object.keys(args).some(k=>k!=="instructions"&&k!=="fullTeam"&&k!=="mode")||typeof args.instructions!=="string"||!args.instructions.trim()||args.instructions.length>20000||("fullTeam" in args&&typeof args.fullTeam!=="boolean")||("mode" in args&&args.mode!=="quick"&&args.mode!=="adaptive"&&args.mode!=="deep"))throw Error("Invalid plan arguments");
 const p=planTask(args.instructions);
 const computed=adaptiveRosterFromPlan(p,args.instructions,args.fullTeam===true||requiresFullTeamInstructions(args.instructions));
 // Misión IV §2: modalidad explícita derivada. Quick = ejecución mínima
 // (un especialista); Deep = equipo completo; Adaptive = roster calculado.
 const derivedMode = computed.tier>=4||p.depth==="deep" ? "deep" : (p.depth==="quick"||computed.tier<=1 ? "quick" : "adaptive");
 const requestedMode = typeof args.mode==="string" ? args.mode : derivedMode;
 // Misión V §1.1: los requisitos críticos (equipo completo explícito, orden
 // de participación total o auditoría integral de seguridad) tienen
 // precedencia sobre una preferencia económica. Quick jamás los reduce.
 const criticalPrecedence = args.fullTeam===true || requiresFullTeamInstructions(args.instructions) || p.securityOperation?.kind==="full_audit";
 const mode = criticalPrecedence && requestedMode==="quick" ? (computed.tier>=4 ? "deep" : "adaptive") : requestedMode;
 const modeReasons: string[] = [];
 if(criticalPrecedence && requestedMode==="quick") modeReasons.push("Precedencia crítica (Misión V §1.1): fullTeam/auditoría integral anula Quick; se conserva el roster calculado completo.");
 let roster = computed;
 if(mode==="quick" && computed.agents.length>1){
   roster={tier:1,agents:[computed.agents[0]],reasons:[...computed.reasons,"Modo Quick (Misión IV §2): roster reducido al especialista mínimo; el resto queda disponible si el resultado lo exige."]};
   modeReasons.push("Modo Quick aplicado sobre el roster adaptativo.");
 } else if(mode==="deep" && computed.tier<4){
   roster={tier:4,agents:["architect","build","implementer","reviewer","tester","reverse","cloud-arbiter"],reasons:[...computed.reasons,"Modo Deep (Misión IV §2): equipo completo para máximo contraste."]};
   modeReasons.push("Modo Deep aplicado: equipo completo.");
 }
 const result={kind:p.kind,depth:p.depth,securityOperation:p.securityOperation,changesExpected:p.changesExpected,mode,requestedMode,derivedMode,criticalPrecedence,modeReasons,roster,waves:deriveWavePlan(roster.agents),authorizesExecution:false,executionAvailable:false};
 // Fase B (opt-in): presupuestos adaptativos ADITIVOS, solo con el flag.
 if(isNativeAdaptiveOptimizationEnabled()){
  const note="Presupuestos adaptativos consultivos; nunca amplían cápsulas base ni autorizan ejecución.";
  try{
   const adaptiveBudgets=roster.agents.map((agentId:string)=>{
    const input:{agentId:string;tier:1|2|3|4;changesExpected?:boolean}={agentId,tier:roster.tier as 1|2|3|4};
    if(p.changesExpected===true||p.changesExpected===false)input.changesExpected=p.changesExpected;
    return planAdaptiveBudget(input);
   });
   (result as Record<string,unknown>).optimization={advisory:true,note,adaptiveBudgets};
  }catch(e){(result as Record<string,unknown>).optimization={advisory:true,note,adaptiveBudgets:[],error:("Error: "+String(e)).slice(0,200)};}
 }
 return result;
}
const send=(m:unknown)=>process.stdout.write(JSON.stringify(m)+"\n");
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let m;try{if(line.length>100000)throw Error();m=JSON.parse(line);}catch{send({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid request"}});continue;}
 if(!m||m.jsonrpc!=="2.0"||typeof m.method!=="string"||!("id" in m))continue;
 const reply=(result:unknown)=>send({jsonrpc:"2.0",id:m.id,result});
 if(m.method==="initialize")reply({protocolVersion:m.params?.protocolVersion??"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"factory-planner",version:"0.1.0"}});
 else if(m.method==="ping")reply({});
 else if(m.method==="tools/list")reply({tools:defs});
 else if(m.method==="tools/call"){try{reply({isError:false,content:[{type:"text",text:JSON.stringify(call(m.params?.name,m.params?.arguments??{}))}]});}catch(e){reply({isError:true,content:[{type:"text",text:e instanceof Error?e.message:"Rejected"}]});}}
 else send({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Method not found"}});
}
