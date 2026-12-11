import {createInterface} from "node:readline";
import {planTask} from "../../control-center/src/api/task-planner.js";
import {adaptiveRosterFromPlan,deriveWavePlan} from "../../control-center/src/api/adaptive-harness.js";
import {requiresFullTeamInstructions} from "../../control-center/src/api/orchestration.js";
import {detectSecurityAuditIntent} from "../../control-center/src/api/security-audit-intent.js";
const status={mode:"experimental-read-only",coordinator:"claude-code",available:["adaptive-planning","project-rooted-filesystem","advisory-agents","isolated-persistence-ledger","auditor-invariant-hooks","run-ledger","opencode-delegation-preparation","security-intent-detection","provider-profiles","security-audit-simulation","security-audit-profiles","remediation-revalidation-simulation","productive-engine-routes-gated","deterministic-certifier"],pending:["opencode-real-execution-authorization","audit-real-execution-authorization","claude-engine-productive-adapter"],authorizesExecution:false};
const defs=[
 {name:"pilot_status",description:"Report experimental native integration capabilities.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"plan_task",description:"Recommend specialists from existing deterministic factory planner; never execute.",inputSchema:{type:"object",properties:{instructions:{type:"string",minLength:1,maxLength:20000},fullTeam:{type:"boolean"}},required:["instructions"],additionalProperties:false}},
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
 if(Object.keys(args).some(k=>k!=="instructions"&&k!=="fullTeam")||typeof args.instructions!=="string"||!args.instructions.trim()||args.instructions.length>20000||("fullTeam" in args&&typeof args.fullTeam!=="boolean"))throw Error("Invalid plan arguments");
 const p=planTask(args.instructions);
 const roster=adaptiveRosterFromPlan(p,args.instructions,args.fullTeam===true||requiresFullTeamInstructions(args.instructions));
 return {kind:p.kind,depth:p.depth,securityOperation:p.securityOperation,changesExpected:p.changesExpected,roster,waves:deriveWavePlan(roster.agents),authorizesExecution:false,executionAvailable:false};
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
