import {createServer} from "node:http";
import type {IncomingMessage,ServerResponse} from "node:http";
import {DatabaseSync} from "node:sqlite";
import {existsSync,lstatSync,realpathSync} from "node:fs";
import {join,resolve} from "node:path";
import {evaluateEligibility,mergeCaps,parseJsonObj,POLICY_KINDS,type ModelRow,type ProviderRow} from "./router-select.mjs";
import {routerReserve,routerSettle} from "./router-guard.mjs";
import {createHash} from "node:crypto";

// C/D fase 3 — Gateway Anthropic Messages multiproveedor AISLADO.
// Endpoint local estable (loopback) para Claude Code; proveedores
// cerrados por env + registro FAMR en SQLite; adaptadores por protocolo:
//  - anthropic: reenvío Anthropic Messages (OpenCode Go / OpenRouter…)
  //  - openai: traducción Anthropic⇄OpenAI-chat (Groq/NVIDIA/locales…)
// Failover ANTES de emitir respuesta (≤2 saltos configurados), nunca a
// mitad de stream ni tras efectos; cada intento queda en
// router_attempts/decisions vinculado al run declarado por header
// (x-factory-run-id). Cuota 429 ⇒ cooldown de PROVEEDOR en BD (las rutas
// hermanas no se martillan). Presupuesto: reserva transaccional por
// petición (max_tokens) liquidada con usage real o settled_unknown.
// Denegación por defecto del prefijo opencode/ (OpenCode Free jamás es
// upstream de Claude Code). redirect:error (sin filtrar credenciales a
// terceros). Secretos solo por NOMBRE de env en el proceso del gateway.
const PORT=Number(process.env.FACTORY_GATEWAY_PORT??"0");
const HOST="127.0.0.1";
const TOKEN=process.env.FACTORY_GATEWAY_TOKEN??"";
if(!TOKEN)throw Error("FACTORY_GATEWAY_TOKEN requerido; fail-closed.");
if(!Number.isInteger(PORT)||PORT<0||PORT>65535)throw Error("FACTORY_GATEWAY_PORT inválido.");
const PROVIDERS=(process.env.FACTORY_GATEWAY_PROVIDERS??"openrouter,groq,nvidia,opencode-go,lmstudio").split(",").map(s=>s.trim()).filter(Boolean);
const ALLOWED=new Set((process.env.FACTORY_GATEWAY_MODELS??"").split(",").map(s=>s.trim()).filter(Boolean));
const DENY_PREFIXES=(process.env.FACTORY_GATEWAY_DENY_PREFIXES??"opencode/").split(",").map(s=>s.trim()).filter(Boolean);
const FALLBACKS=new Map<string,string>();
for(const pair of (process.env.FACTORY_GATEWAY_FALLBACKS??"").split(",").map(s=>s.trim()).filter(Boolean)){
 const [a,b]=pair.split("=");if(a&&b)FALLBACKS.set(a.trim(),b.trim());
}
const MAX_CONCURRENT=Math.max(1,Number(process.env.FACTORY_GATEWAY_MAX_CONCURRENT??"4")||4);
const TIMEOUT_MS=Math.max(1000,Number(process.env.FACTORY_GATEWAY_TIMEOUT_MS??"120000")||120000);
const MAX_TOKENS_REQ=Math.max(1,Number(process.env.FACTORY_GATEWAY_MAX_TOKENS_PER_REQUEST??"200000")||200000);
const MAX_BODY=1_000_000;
const suffix=(p:string)=>p.toUpperCase().replace(/[^A-Z0-9]/g,"_");
interface Upstream{base:string;keyEnv:string;protocol:"anthropic"|"openai"}
const UPSTREAMS=new Map<string,Upstream>();
for(const p of PROVIDERS){
 const base=(process.env[`FACTORY_GATEWAY_UPSTREAM_${suffix(p)}`]??"").replace(/\/+$/,"");
 if(!base)continue;
 const protocol=(process.env[`FACTORY_GATEWAY_PROTOCOL_${suffix(p)}`]??((p==="opencode-go"||p==="openrouter")?"anthropic":"openai")) as "anthropic"|"openai";
 UPSTREAMS.set(p,{base,keyEnv:process.env[`FACTORY_GATEWAY_KEYENV_${suffix(p)}`]??"",protocol:protocol==="anthropic"?"anthropic":"openai"});
}
// --- Registro FAMR opcional pero fail-closed si se exige ---
const STATE_DIR=process.env.FACTORY_GATEWAY_STATE_DIR?resolve(process.env.FACTORY_GATEWAY_STATE_DIR):null;
const REQUIRE_REGISTRY=process.env.FACTORY_GATEWAY_REQUIRE_REGISTRY==="1";
let db:DatabaseSync|null=null;
let dbPathGlobal:string|null=null;
if(STATE_DIR){
 try{
  if(realpathSync(STATE_DIR)!==STATE_DIR)throw Error("state-dir no canónico");
  const dbDir=join(STATE_DIR,"control-center"),dbPath=join(dbDir,"control-center.sqlite");
  if(!existsSync(dbPath)||lstatSync(dbDir).isSymbolicLink()||lstatSync(dbPath).isSymbolicLink()||realpathSync(dbPath)!==dbPath)throw Error("ruta SQLite no canónica");
  dbPathGlobal=dbPath;
  db=new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  db.exec(`CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS router_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id INTEGER, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, error_kind TEXT NOT NULL, http_status INTEGER, retry_after_seconds INTEGER, side_effects INTEGER NOT NULL DEFAULT 0, consumption_json TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key));
  CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);
  CREATE TABLE IF NOT EXISTS gateway_credentials (token_hash TEXT PRIMARY KEY, token_prefix TEXT NOT NULL, agent_id TEXT NOT NULL, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);`);
 }catch(e){
  if(REQUIRE_REGISTRY)throw Error(`Registro FAMR ilegible y REQUIRE_REGISTRY=1: ${String(e).slice(0,120)}`);
  db=null;
 }
}
interface GatewayPref{policy:string;dataClassification:"public"|"internal"|"confidential";privacyRequired:"local"|"cloud";allowProviderChange:boolean;preferredModels:string[];preferredEngine:string|null;minCapabilities:Record<string,unknown>;budgetMax:number|null}
function loadGatewayPref(agent:string):GatewayPref|null{
 if(!db)return null;
 try{
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='router_agent_prefs'").get();
  if(!exists)return null;
  const row=db.prepare("SELECT payload_json FROM router_agent_prefs WHERE agent_id=?").get(agent) as {payload_json:string}|undefined;
  if(!row)return null;
  const raw:unknown=JSON.parse(row.payload_json);
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const pref=raw as Record<string,unknown>;
  if(pref.providerPolicy!==undefined&&(typeof pref.providerPolicy!=="string"||!Object.hasOwn(POLICY_KINDS,pref.providerPolicy)))return null;
  if(pref.dataClassification!==undefined&&!["public","internal","confidential"].includes(String(pref.dataClassification)))return null;
  if(pref.privacyRequired!==undefined&&!["local","cloud"].includes(String(pref.privacyRequired)))return null;
  if(pref.budget!==undefined&&(!pref.budget||typeof pref.budget!=="object"||Array.isArray(pref.budget)))return null;
  const cls=pref.dataClassification==="internal"||pref.dataClassification==="confidential"?pref.dataClassification:"public";
  const budget=(pref.budget&&typeof pref.budget==="object"?pref.budget:{}) as Record<string,unknown>;
  if(budget.maxTokensPerRun!==undefined&&(typeof budget.maxTokensPerRun!=="number"||!Number.isSafeInteger(budget.maxTokensPerRun)||budget.maxTokensPerRun<0))return null;
  return {
   policy:typeof pref.providerPolicy==="string"?pref.providerPolicy:"subscription+free",
   dataClassification:cls,
   privacyRequired:pref.privacyRequired==="local"?"local":"cloud",
   allowProviderChange:pref.allowProviderChange!==false,
   preferredModels:Array.isArray(pref.preferredModels)?pref.preferredModels.filter(x=>typeof x==="string") as string[]:[],
   preferredEngine:typeof pref.preferredEngine==="string"?pref.preferredEngine:null,
   minCapabilities:(pref.minCapabilities&&typeof pref.minCapabilities==="object"?pref.minCapabilities:{}) as Record<string,unknown>,
   budgetMax:typeof budget.maxTokensPerRun==="number"?budget.maxTokensPerRun:null,
  };
 }catch{return null;}
}
interface GatewayCredential{token_hash:string;token_prefix:string;agent_id:string;run_id:string;thread_id:string;created_at:string;expires_at:string;revoked:number}
/** §2: credencial de ejecución (solo hash en BD). Devuelve la fila o null. */
function lookupGatewayCredential(token:string):GatewayCredential|null{
 if(!db||!token)return null;
 try{
  const hash=createHash("sha256").update(token).digest("hex");
  const row=db.prepare("SELECT token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked FROM gateway_credentials WHERE token_hash=?").get(hash) as GatewayCredential|undefined;
  return row??null;
 }catch{return null;}
}
function registryEligibility(exactId:string,pref:GatewayPref|null,privacyEff:"local"|"cloud",cls:"public"|"internal"|"confidential",hasTools:boolean):{ok:boolean;reason:string}{
 if(!db)return REQUIRE_REGISTRY?{ok:false,reason:"registry-unavailable"}:{ok:true,reason:"env-only"};
 const providerId=exactId.split("/")[0];
 const providers=new Map<string,ProviderRow>((db.prepare("SELECT provider_id,harness,kind,privacy,connection_ref,enabled FROM router_providers").all() as ProviderRow[]).map(p=>[p.provider_id,p]));
 const modelId=exactId.slice(providerId.length+1);
 const model=db.prepare("SELECT provider_id,model_id,exact_id,capabilities_json,eligibility_json,cost_class,quota_kind,status,cooldown_until,cost_input_per_1m,cost_output_per_1m FROM router_models WHERE provider_id=? AND model_id=?").get(providerId,modelId) as ModelRow|undefined;
 if(!model)return {ok:false,reason:"model-not-registered"};
 if(pref?.preferredEngine&&pref.preferredEngine!=="claude")return {ok:false,reason:"preferred-engine-mismatch"};
 const cooldowns=new Set(((db.prepare("SELECT provider_id FROM router_provider_cooldowns WHERE cooldown_until>?").all(new Date().toISOString()) as Array<{provider_id:string}>)).map(r=>r.provider_id));
 let anchorProvider:string|null=null;
 if(pref&&!pref.allowProviderChange)anchorProvider=pref.preferredModels.length?pref.preferredModels[0].split("/")[0]:providerId;
 const requiredCapabilities=mergeCaps(pref?.minCapabilities??{},hasTools?{tools:true}:{});
 const r=evaluateEligibility(model,{providers,providerCooldowns:cooldowns,at:new Date().toISOString(),harness:"claude",privacyRequired:privacyEff,requiredCapabilities,policy:pref?.policy??"subscription+free",anchorProvider,dataClassification:cls});
 return r.ok?{ok:true,reason:"registered"}:{ok:false,reason:r.reason};
}
function recordAttempt(decisionId:number|null,providerId:string,modelId:string,kind:string,status?:number,retryAfter?:number,consumption?:unknown){
 if(!db)return;
 try{db.prepare("INSERT INTO router_attempts (decision_id,provider_id,model_id,error_kind,http_status,retry_after_seconds,consumption_json,created_at) VALUES (?,?,?,?,?,?,?,?)").run(decisionId,providerId,modelId,kind,status??null,retryAfter??null,consumption===undefined?null:JSON.stringify(consumption),new Date().toISOString());}catch{}
}
function setProviderCooldown(providerId:string,secs:number){
 if(!db)return;
 const until=new Date(Date.now()+secs*1000).toISOString();
 try{db.prepare("INSERT INTO router_provider_cooldowns (provider_id,scope_key,cooldown_until,reason,updated_at) VALUES (?,'provider',?,?,?) ON CONFLICT(provider_id,scope_key) DO UPDATE SET cooldown_until=excluded.cooldown_until,reason=excluded.reason,updated_at=excluded.updated_at").run(providerId,until,"gateway-429",new Date().toISOString());}catch{}
}
function anthropicError(res:ServerResponse,status:number,type:string,message:string,headers:Record<string,string>={}){
 if(res.headersSent)return;
 res.writeHead(status,{"content-type":"application/json",...headers});
 res.end(JSON.stringify({type:"error",error:{type,message}}));
}
function readBody(req:IncomingMessage):Promise<string>{
 return new Promise((resolveBody,reject)=>{
  const chunks:Buffer[]=[];let size=0;
  req.on("data",c=>{size+=(c as Buffer).length;if(size>MAX_BODY){reject(Error("body-too-large"));req.destroy();}else chunks.push(c as Buffer);});
  req.on("end",()=>resolveBody(Buffer.concat(chunks).toString()));
  req.on("error",reject);
 });
}
interface AnthropicBlock{type?:string;text?:string;tool_use_id?:string;content?:unknown;id?:string;name?:string;input?:unknown}
function translateMessages(body:Record<string,unknown>):Array<Record<string,unknown>>{
 const out:Array<Record<string,unknown>>=[];
 if(typeof body.system==="string"&&body.system)out.push({role:"system",content:body.system});
 const msgs=Array.isArray(body.messages)?body.messages:[];
 const knownToolIds=new Set<string>();
 for(const m of msgs){
  if(!m||typeof m!=="object")continue;
  const role=(m as {role?:string}).role;const content=(m as {content?:unknown}).content;
  if(typeof content==="string"){out.push({role:role==="assistant"?"assistant":"user",content});continue;}
  if(!Array.isArray(content))throw Error("invalid-content");
  if(role==="assistant"){
   let text="";const toolCalls:Array<Record<string,unknown>>=[];
   for(const b of content as AnthropicBlock[]){
    if(b.type==="text")text+=b.text??"";
    else if(b.type==="tool_use"){knownToolIds.add(String(b.id));toolCalls.push({id:String(b.id),type:"function",function:{name:String(b.name),arguments:JSON.stringify(b.input??{})}});}
    else throw Error("unsupported-assistant-block");
   }
   out.push({role:"assistant",content:text,...(toolCalls.length?{tool_calls:toolCalls}:{})});
  }else{
   for(const b of content as AnthropicBlock[]){
    if(b.type==="text")out.push({role:"user",content:b.text??""});
    else if(b.type==="tool_result"){
     const id=String(b.tool_use_id??"");
     if(!knownToolIds.has(id))throw Error("orphan-tool-result");
     const c=b.content;out.push({role:"tool",tool_call_id:id,content:typeof c==="string"?c:JSON.stringify(c??"")});
    }else throw Error("unsupported-user-block");
   }
  }
 }
 return out;
}
function translateTools(body:Record<string,unknown>):Array<Record<string,unknown>>|undefined{
 if(!Array.isArray(body.tools)||!body.tools.length)return undefined;
 return body.tools.map(t=>{
  const tool=t as {name?:string;description?:string;input_schema?:unknown};
  if(typeof tool.name!=="string"||!tool.name)throw Error("invalid-tool");
  return {type:"function",function:{name:tool.name,description:tool.description??"",parameters:tool.input_schema??{type:"object",properties:{}}}};
 });
}
function toAnthropicContent(choice:Record<string,unknown>):{content:Array<Record<string,unknown>>;stopReason:string}{
 const msg=(choice.message??{}) as {content?:unknown;tool_calls?:Array<Record<string,unknown>>};
 const blocks:Array<Record<string,unknown>>=[];
 if(typeof msg.content==="string"&&msg.content)blocks.push({type:"text",text:msg.content});
 let hasTool=false;
 for(const tc of msg.tool_calls??[]){
  hasTool=true;const fn=(tc.function??{}) as {name?:string;arguments?:string};
  let input:unknown;try{input=JSON.parse(fn.arguments??"{}");}catch{throw Error("invalid-upstream-tool-arguments");}
  blocks.push({type:"tool_use",id:String(tc.id??""),name:String(fn.name??""),input});
 }
 return {content:blocks.length?blocks:[{type:"text",text:""}],stopReason:choice.finish_reason==="tool_calls"||hasTool?"tool_use":choice.finish_reason==="length"?"max_tokens":"end_turn"};
}
let inFlight=0;
async function handle(req:IncomingMessage,res:ServerResponse):Promise<void>{
 const url=new URL(req.url??"/","http://127.0.0.1");
 if(req.method==="GET"&&url.pathname==="/healthz"){res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({ok:true,loopbackOnly:true,providers:[...UPSTREAMS.keys()],registry:db?"sqlite":"env-only"}));return;}
 if(url.pathname!=="/v1/messages"||req.method!=="POST"){anthropicError(res,404,"not_found_error","Gateway expone solo POST /v1/messages y GET /healthz.");return;}
 // §2 AUTENTICACIÓN POR CREDENCIAL DE EJECUCIÓN: el token global ya no es
 // suficiente cuando hay registro. Claude Code presenta UN secreto en
 // Authorization Bearer (o x-api-key): debe ser una credencial emitida por
 // el operador (models.py gateway-issue-token) vinculada a agente+run+thread
 // (solo su SHA-256 vive en BD). El token global solo vale en modo env-only
 // sin BD (desarrollo aislado), jamás como identidad con registro.
 const authHeader=String(req.headers.authorization??"");
 const presentedToken=(authHeader.startsWith("Bearer ")?authHeader.slice(7).trim():"")||String(req.headers["x-api-key"]??"");
 let credential:GatewayCredential|null=null;
 if(db){
  credential=lookupGatewayCredential(presentedToken);
  if(!credential||credential.revoked===1||!(Date.parse(credential.expires_at)>Date.now())){anthropicError(res,401,"authentication_error","Credencial de ejecución ausente, revocada o caducada: el token global no acredita identidad con registro presente.",{"www-authenticate":"Bearer"});return;}
 }else if(presentedToken!==TOKEN){anthropicError(res,401,"authentication_error","Token de gateway ausente o inválido.",{"www-authenticate":"Bearer"});return;}
 if(inFlight>=MAX_CONCURRENT){anthropicError(res,429,"rate_limit_error","Concurrencia máxima del gateway alcanzada.",{"retry-after":"1"});return;}
 let body:Record<string,unknown>;
 try{const parsed:unknown=JSON.parse(await readBody(req));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("invalid-body");body=parsed as Record<string,unknown>;}catch(e){anthropicError(res,e instanceof Error&&e.message==="body-too-large"?413:400,"invalid_request_error","Cuerpo inválido o demasiado grande.");return;}
 const requested=typeof body.model==="string"?body.model:"";
 if(!requested||!ALLOWED.has(requested)){anthropicError(res,404,"not_found_error",`Modelo no permitido por este gateway: ${requested||"(vacío)"}`);return;}
 if(DENY_PREFIXES.some(p=>requested.startsWith(p))){anthropicError(res,403,"permission_error","Prefijo denegado por política (OpenCode Free no es upstream de Claude Code).");return;}
 if(body.max_tokens!==undefined&&(typeof body.max_tokens!=="number"||!Number.isFinite(body.max_tokens)||!Number.isSafeInteger(body.max_tokens)||body.max_tokens<=0)){anthropicError(res,400,"invalid_request_error","max_tokens inválido: debe ser un entero positivo finito.");return;}
 const maxTokens=typeof body.max_tokens==="number"?body.max_tokens:1024;
 if(maxTokens>MAX_TOKENS_REQ){anthropicError(res,400,"invalid_request_error",`max_tokens excede el tope por petición (${MAX_TOKENS_REQ}).`);return;}
 // §2: la credencial de ejecución FIJA agente/run/thread. Las cabeceras
 // x-factory-agent/run solo pueden COINCIDIR (un especialista jamás puede
 // seleccionar a otro con su credencial); ausentes, manda la credencial.
 let agent=String(req.headers["x-factory-agent"]??"");
 let runId=String(req.headers["x-factory-run-id"]??"");
 if(credential){
  if(agent&&agent!==credential.agent_id){anthropicError(res,403,"permission_error","La credencial está vinculada a "+credential.agent_id+"; no puede seleccionar a "+agent+".");return;}
  if(runId&&runId!==credential.run_id){anthropicError(res,403,"permission_error","La credencial está vinculada al run "+credential.run_id+"; no puede operar sobre "+runId+".");return;}
  agent=credential.agent_id;runId=credential.run_id;
 }
 if(!agent)agent="gateway";
 if(!runId)runId="gateway";
 // D: la política sale de la pref persistida del agente acreditado; las
 // cabeceras solo pueden ENDURECER privacidad/clasificación, jamás relajarlas.
 const pref=loadGatewayPref(agent);
 // §1 IDENTIDAD VINCULADA A BD: con registro presente se exige además
 // agente con pref persistida + run existente y ACTIVO en execution_runs +
 // agente en el roster (execution_agents) de ese run, y el thread de la
 // credencial debe coincidir con el thread del run. El presupuesto se
 // acumula por el thread RESUELTO (credencial ∩ run), jamás por cabecera.
 let resolvedThreadId=runId;
 if(db){
  const agentHeader=agent;
  const runHeader=runId;
  if(!credential){anthropicError(res,403,"permission_error","Identidad de gateway incompleta: se exige credencial de ejecución vinculada.");return;}
  if(!pref){anthropicError(res,403,"permission_error","Agente no autorizado en el gateway (sin política persistida): "+agent);return;}
  try{
   const runRow=db.prepare("SELECT thread_id,status FROM execution_runs WHERE id=?").get(runHeader) as {thread_id:string|null;status:string}|undefined;
   if(!runRow){anthropicError(res,403,"permission_error","Run de gateway no autorizado (no existe en execution_runs): "+runHeader);return;}
   if(!["active","queued","running","waiting"].includes(runRow.status)){anthropicError(res,403,"permission_error","Run de gateway no activo (status="+runRow.status+"): "+runHeader);return;}
   const roster=db.prepare("SELECT agent_id FROM execution_agents WHERE run_id=?").all(runHeader) as Array<{agent_id:string}>;
   if(!roster.some(r=>r.agent_id===agent)){anthropicError(res,403,"permission_error","El agente "+agent+" no está en el roster del run "+runHeader+" (roster vacío o ajeno); identidad no verificable.");return;}
   if(typeof runRow.thread_id==="string"&&runRow.thread_id&&runRow.thread_id!==credential.thread_id){anthropicError(res,403,"permission_error","El thread de la credencial ("+credential.thread_id+") no coincide con el thread del run ("+runRow.thread_id+").");return;}
   resolvedThreadId=credential.thread_id;
  }catch(e){
   if(e instanceof Error&&(e as {sentinel?:boolean}).sentinel)throw e;
   anthropicError(res,403,"permission_error","Identidad de gateway no verificable contra el registro (tablas de ejecución ausentes o ilegibles); fail-closed.");return;
  }
 }
 const headerPrivacy=String(req.headers["x-factory-privacy"]??"cloud");
 if(headerPrivacy!=="local"&&headerPrivacy!=="cloud"){anthropicError(res,400,"invalid_request_error","x-factory-privacy inválido.");return;}
 const privacyEff:"local"|"cloud"=(pref?.privacyRequired==="local"||headerPrivacy==="local")?"local":"cloud";
 const clsRank:Record<string,number>={public:0,internal:1,confidential:2};
 const headerCls=String(req.headers["x-factory-data-classification"]??"public");
 if(!Object.hasOwn(clsRank,headerCls)){anthropicError(res,400,"invalid_request_error","x-factory-data-classification inválido.");return;}
 const dataCls=((clsRank[pref?.dataClassification??"public"]>=clsRank[headerCls])?(pref?.dataClassification??"public"):headerCls) as "public"|"internal"|"confidential";
 const hasTools=Array.isArray(body.tools)&&body.tools.length>0;
 // Estimación conservadora local de entrada: bytes UTF-8 de la solicitud
 // completa + margen fijo. Incluye system/tools/historial, no es un conteo
 // exacto del tokenizer ni garantiza el coste real del proveedor.
 const inputEstimate=Buffer.byteLength(JSON.stringify(body),"utf8")+128;
 const reservedTokens=maxTokens+inputEstimate;
 if(!Number.isSafeInteger(reservedTokens)){anthropicError(res,400,"invalid_request_error","Reserva de tokens inválida.");return;}
 // Cadena de contingencia (profundidad ≤2), ANTES de responder.
 const chain=[requested];let cur=requested;
 for(let i=0;i<2;i++){const nxt=FALLBACKS.get(cur);if(!nxt||chain.includes(nxt))break;chain.push(nxt);cur=nxt;}
 let decisionId:number|null=null;
 if(db){
  try{
   const info=db.prepare("INSERT INTO router_decisions (thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(resolvedThreadId,agent,"claude",pref?.policy??"subscription+free",null,null,0,JSON.stringify({requested,chain,identity:{agent,runId,threadId:resolvedThreadId,boundToRegistry:db!==null,credentialPrefix:credential?credential.token_prefix:null},provenance:"gateway",budgetEstimate:{inputEstimate,outputLimit:maxTokens,reservedTokens,method:"utf8-json-bytes-plus-128-v1"},policy:pref?.policy??"subscription+free",dataClassification:dataCls,privacyRequired:privacyEff,hasPref:pref!==null,at:new Date().toISOString()}),new Date().toISOString());
   decisionId=Number(info.lastInsertRowid);
   // C: reserva ÚNICA transaccional (router-guard), ANTES de invocar; el
   // límite es el del pref persistido (0 = cero) o el tope por petición.
   const reserveLimit=pref?.budgetMax??MAX_TOKENS_REQ;
   if(!dbPathGlobal||!routerReserve(dbPathGlobal,decisionId,resolvedThreadId,agent,reservedTokens,reserveLimit)){
    recordAttempt(decisionId,requested.split("/")[0],requested.slice(requested.indexOf("/")+1),"budget-reserve-rejected",429);
    anthropicError(res,429,"rate_limit_error","Presupuesto del especialista excedido o inválido: reserva rechazada antes de invocar al proveedor.",{"retry-after":"60"});return;
   }
  }catch{/* la decisión es evidencia; si la BD falla a mitad el gateway sigue con env-only solo si no REQUIRE */ if(REQUIRE_REGISTRY){anthropicError(res,503,"api_error","Registro FAMR no disponible.");return;}}
 }
 inFlight++;
 // E: cancelación del cliente ≠ timeout. Un AbortController POR INTENTO
 // (uno abortado no puede reutilizarse para el fallback).
 let clientClosed=false;
 let currentAc:AbortController|null=null;
 let activeTimer:ReturnType<typeof setTimeout>|null=null;
 let activeAttempt:{providerId:string;modelId:string}|null=null;
 res.on("close",()=>{if(!res.writableEnded){clientClosed=true;currentAc?.abort();}});
 res.on("error",()=>{clientClosed=true;currentAc?.abort();});
 const settle=(usage:{inputTokens:number;outputTokens:number}|null)=>{
  if(dbPathGlobal&&decisionId!==null)routerSettle(dbPathGlobal,decisionId,usage); // null ⇒ settled_unknown (conservador, jamás 0)
 };
 try{
  let lastStatus=502,lastKind="api_error",lastReason="";
  for(let idx=0;idx<chain.length;idx++){
   const exact=chain[idx];
   // D: cada alternativa (incl. fallbacks) respeta allowlist y rutas denegadas.
   if(!ALLOWED.has(exact)||DENY_PREFIXES.some(px=>exact.startsWith(px))){recordAttempt(decisionId,exact.split("/")[0],exact.slice(exact.indexOf("/")+1),"other",403);lastStatus=403;lastKind="permission_error";lastReason="fallback-outside-allowlist";continue;}
   const providerId=exact.split("/")[0];
   const upstream=UPSTREAMS.get(providerId);
   if(!PROVIDERS.includes(providerId)||!upstream){recordAttempt(decisionId,providerId,exact.slice(providerId.length+1),"other",404);lastStatus=404;lastKind="not_found_error";continue;}
   const elig=registryEligibility(exact,pref,privacyEff,dataCls,hasTools);
   if(!elig.ok){recordAttempt(decisionId,providerId,exact.slice(providerId.length+1),"other",403);lastStatus=403;lastKind="permission_error";lastReason=elig.reason;continue;}
   const upstreamModel=exact.slice(providerId.length+1);
   const key=upstream.keyEnv?process.env[upstream.keyEnv]??"":"";
   const stream=body.stream===true;
   const ac=new AbortController();currentAc=ac;
   const attemptTimer=setTimeout(()=>ac.abort(),TIMEOUT_MS);
   activeTimer=attemptTimer;activeAttempt={providerId,modelId:upstreamModel};
   let up:Response;
   try{
    if(upstream.protocol==="anthropic"){
     up=await fetch(`${upstream.base}/messages`,{method:"POST",signal:ac.signal,redirect:"error",headers:{"content-type":"application/json","anthropic-version":"2023-06-01",...(key?{authorization:`Bearer ${key}`,"x-api-key":key}:{})},body:JSON.stringify({...body,model:upstreamModel,stream,max_tokens:maxTokens})});
    }else{
     let oaiMessages:Array<Record<string,unknown>>;let oaiTools:Array<Record<string,unknown>>|undefined;
     try{oaiMessages=translateMessages(body);oaiTools=translateTools(body);}catch(e){anthropicError(res,400,"invalid_request_error",e instanceof Error&&e.message==="orphan-tool-result"?"tool_result sin tool_use previo; el gateway no inventa llamadas.":"Solicitud no traducible.");return;}
     const ub:Record<string,unknown>={model:upstreamModel,messages:oaiMessages,stream,...(oaiTools?{tools:oaiTools}:{})};
     ub.max_tokens=maxTokens;
     up=await fetch(`${upstream.base}/chat/completions`,{method:"POST",signal:ac.signal,redirect:"error",headers:{"content-type":"application/json",...(key?{authorization:`Bearer ${key}`}:{})},body:JSON.stringify(ub)});
    }
   }catch(e){
    clearTimeout(attemptTimer);
    if(clientClosed){recordAttempt(decisionId,providerId,upstreamModel,"client-cancelled",undefined,undefined);settle(null);return;}
    // §3: distinguir rechazo inequívoco ANTES de enviar (sin conexión: el
    // fallback tiene evidencia de cero efectos) de timeout/corte tras enviar
    // (resultado DESCONOCIDO: jamás repetir la inferencia en otro modelo).
    const causeCode=String((e as {cause?:{code?:unknown}})?.cause?.code??"");
    if(/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN)$/.test(causeCode)){
     recordAttempt(decisionId,providerId,upstreamModel,"pre-send-rejected",undefined,undefined);
     lastStatus=502;lastKind="api_error";continue;
    }
    recordAttempt(decisionId,providerId,upstreamModel,"timeout-unknown",undefined,undefined);
    settle(null); // presupuesto de resultado desconocido: jamás liberar
    anthropicError(res,504,"api_error","Timeout o corte de red con resultado desconocido tras enviar la solicitud: no se repite la inferencia en un fallback (evitar duplicar efectos).");
    return;
   }
   if(!up.ok){
    clearTimeout(attemptTimer);activeTimer=null;
    const retryAfter=up.headers.get("retry-after");const retrySecs=retryAfter&&/^\d+$/.test(retryAfter)?Number(retryAfter):undefined;
    const kind=up.status===429?"http_429":up.status===401?"http_401":up.status===403?"http_403":up.status===404?"http_404":"http_5xx";
    // Extracto del error upstream (diagnóstico Fase D): acotado y con la clave
    // redactada si apareciera; jamás se devuelve al cliente ni se reintenta.
    let upstreamError:string|undefined;
    try{
     const txt=await up.text();
     if(txt){const clean=key?txt.split(key).join("[redacted]"):txt;upstreamError=clean.slice(0,300);}
    }catch{}
    recordAttempt(decisionId,providerId,upstreamModel,kind,up.status,retrySecs,upstreamError?{upstreamError}:undefined);
    if(up.status===429)setProviderCooldown(providerId,retrySecs??300); // cuota compartida: bloquear el proveedor entero
    lastStatus=up.status===429?429:502;
    lastKind=up.status===429?"rate_limit_error":up.status===401||up.status===403?"permission_error":up.status===404?"not_found_error":"api_error";
    await up.body?.cancel().catch(()=>{});
    // 5xx/otros estados ambiguos no prueban ausencia de inferencia.
    if(![401,403,404,429].includes(up.status)){settle(null);anthropicError(res,502,"api_error","Respuesta upstream ambigua; no se repite la inferencia.");return;}
    continue; // rechazo explícito de autenticación, modelo o cuota
   }
   // ÉXITO: a partir de aquí ya no hay failover (stream iniciado o respuesta en curso).
   // E: NO se sobrescribe la decisión histórica; el intento exitoso queda como
   // fila independiente en router_attempts (con identidad observada si llegó).
   if(upstream.protocol==="anthropic"){
    if(!stream){
     const text=await up.text();
     let parsed:Record<string,unknown>|null=null;try{parsed=JSON.parse(text) as Record<string,unknown>;}catch{}
     if(!parsed||parsed.type==="error"||!Array.isArray(parsed.content)){recordAttempt(decisionId,providerId,upstreamModel,"invalid-upstream-response",502);settle(null);anthropicError(res,502,"api_error","Respuesta Anthropic inválida o incompleta.");return;}
     const u=(parsed?.usage??{}) as {input_tokens?:unknown;output_tokens?:unknown};
     const knownU=typeof u.input_tokens==="number"&&typeof u.output_tokens==="number";
     settle(knownU?{inputTokens:u.input_tokens as number,outputTokens:u.output_tokens as number}:null);
     const observedModel=typeof parsed?.model==="string"?parsed.model:null;
     recordAttempt(decisionId,providerId,upstreamModel,"success",200,undefined,{observedModel,identityKnown:observedModel!==null,usageKnown:knownU,fallbackIndex:idx});
     res.writeHead(200,{"content-type":"application/json","x-factory-usage-known":String(knownU),...(observedModel?{"x-factory-observed-model":observedModel}:{})});res.end(text);return;
    }
    res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
    const reader=up.body?.getReader();if(!reader)throw Error("no-body");
    const decoder=new TextDecoder();let pending="";let inputTokens:number|null=null,outputTokens:number|null=null,observedModel:string|null=null,stopped=false;
    const readUsage=(v:unknown)=>{
     if(!v||typeof v!=="object")return;
     const u=v as {input_tokens?:unknown;output_tokens?:unknown};
     if(typeof u.input_tokens==="number"&&Number.isSafeInteger(u.input_tokens)&&u.input_tokens>=0)inputTokens=u.input_tokens;
     if(typeof u.output_tokens==="number"&&Number.isSafeInteger(u.output_tokens)&&u.output_tokens>=0)outputTokens=u.output_tokens;
    };
    const parseLine=(line:string)=>{
     if(!line.startsWith("data:"))return;
     const data=line.slice(5).trim();if(!data||data==="[DONE]")return;
     const ev=JSON.parse(data) as Record<string,unknown>;
     if(ev.type==="error")throw Error("upstream-stream-error");
     if(ev.type==="message_start"&&ev.message&&typeof ev.message==="object"){
      const msg=ev.message as Record<string,unknown>;if(typeof msg.model==="string")observedModel=msg.model;readUsage(msg.usage);
     }
     if(ev.type==="message_delta")readUsage(ev.usage);
     if(ev.type==="message_stop")stopped=true;
    };
    for(;;){
     const {done,value}=await reader.read();if(done)break;
     pending+=decoder.decode(value,{stream:true});let i:number;
     while((i=pending.indexOf("\n"))>=0){parseLine(pending.slice(0,i).trimEnd());pending=pending.slice(i+1);}
     if(pending.length>MAX_BODY)throw Error("upstream-stream-event-too-large");
     res.write(value);
    }
    pending+=decoder.decode();if(pending.trim())parseLine(pending.trimEnd());
    if(!stopped)throw Error("upstream-stream-incomplete");
    const usage=inputTokens!==null&&outputTokens!==null?{inputTokens,outputTokens}:null;
    settle(usage);
    recordAttempt(decisionId,providerId,upstreamModel,"success",200,undefined,{observedModel,identityKnown:observedModel!==null,usageKnown:usage!==null,fallbackIndex:idx});
    res.end();return;
   }
   if(!stream){
    let data:Record<string,unknown>;
    try{data=JSON.parse(await up.text()) as Record<string,unknown>;}catch{anthropicError(res,502,"api_error","Respuesta upstream no JSON.");settle(null);return;}
    const choice=((data.choices??[]) as Array<Record<string,unknown>>)[0];
    if(!choice){anthropicError(res,502,"api_error","Respuesta upstream sin choices.");settle(null);return;}
    try{
     const {content,stopReason}=toAnthropicContent(choice);
     const usage=(data.usage??{}) as {prompt_tokens?:unknown;completion_tokens?:unknown};
     const known=typeof usage.prompt_tokens==="number"&&typeof usage.completion_tokens==="number";
     settle(known?{inputTokens:usage.prompt_tokens as number,outputTokens:usage.completion_tokens as number}:null);
     const observedModel=typeof data.model==="string"?data.model:null;
     recordAttempt(decisionId,providerId,upstreamModel,"success",200,undefined,{observedModel,identityKnown:observedModel!==null,usageKnown:known,fallbackIndex:idx});
     res.writeHead(200,{"content-type":"application/json","x-factory-usage-known":String(known),...(observedModel?{"x-factory-observed-model":observedModel}:{})});
     res.end(JSON.stringify({id:"msg_"+Math.random().toString(36).slice(2,14),type:"message",role:"assistant",model:requested,content,stop_reason:stopReason,usage:{input_tokens:known?(usage.prompt_tokens as number):0,output_tokens:known?(usage.completion_tokens as number):0}}));
    }catch{anthropicError(res,502,"api_error","Tool-call upstream inválido; no se inventa contenido ejecutable.");settle(null);}
    return;
   }
   // Stream OpenAI→Anthropic (una sola petición, sin cambio de modelo a mitad).
   res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
   const msgId="msg_"+Math.random().toString(36).slice(2,14);
   const sendEv=(ev:string,obj:unknown)=>{if(!res.writableEnded)res.write(`event: ${ev}\ndata: ${JSON.stringify(obj)}\n\n`);};
   sendEv("message_start",{type:"message_start",message:{id:msgId,type:"message",role:"assistant",model:requested,content:[],stop_reason:null,usage:{input_tokens:0,output_tokens:0}}});
   sendEv("content_block_start",{type:"content_block_start",index:0,content_block:{type:"text",text:""}});
   let stopReason="end_turn";let finished=false;let inTok:number|null=null,outTok:number|null=null;let observedModel:string|null=null;
   const toolAcc=new Map<number,{id:string;name:string;args:string}>();
   try{
    const reader=up.body?.getReader();if(!reader)throw Error("no-body");
    const dec=new TextDecoder();let buf="";
    const handleChunk=(chunk:Record<string,unknown>)=>{
     if(typeof chunk.model==="string")observedModel=chunk.model;
     if(chunk.usage&&typeof chunk.usage==="object"){const u=chunk.usage as {prompt_tokens?:unknown;completion_tokens?:unknown};if(typeof u.prompt_tokens==="number")inTok=u.prompt_tokens;if(typeof u.completion_tokens==="number")outTok=u.completion_tokens;}
     const choice=((chunk.choices??[]) as Array<Record<string,unknown>>)[0];if(!choice)return;
     const delta=(choice.delta??{}) as {content?:unknown;tool_calls?:Array<Record<string,unknown>>};
     if(typeof delta.content==="string"&&delta.content)sendEv("content_block_delta",{type:"content_block_delta",index:0,delta:{type:"text_delta",text:delta.content}});
     for(const tc of delta.tool_calls??[]){const i=Number(tc.index??0);const fn=(tc.function??{}) as {name?:string;arguments?:string};const c0=toolAcc.get(i)??{id:"",name:"",args:""};if(tc.id)c0.id=String(tc.id);if(fn.name)c0.name+=fn.name;if(fn.arguments)c0.args+=fn.arguments;toolAcc.set(i,c0);}
     if(choice.finish_reason)finished=true;
     if(choice.finish_reason==="tool_calls")stopReason="tool_use";else if(choice.finish_reason==="length")stopReason="max_tokens";else if(choice.finish_reason)stopReason="end_turn";
    };
    for(;;){const {done,value}=await reader.read();if(done)break;buf+=dec.decode(value,{stream:true});let i:number;while((i=buf.indexOf("\n"))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(line.startsWith("data:")){const pl=line.slice(5).trim();if(pl&&pl!=="[DONE]")handleChunk(JSON.parse(pl) as Record<string,unknown>);}}}
    if(buf.trim().startsWith("data:")){const pl=buf.trim().slice(5).trim();if(pl&&pl!=="[DONE]")handleChunk(JSON.parse(pl) as Record<string,unknown>);}
   }catch(e){throw e;}
   if(!finished)throw Error("upstream-stream-incomplete");
   sendEv("content_block_stop",{type:"content_block_stop",index:0});
   let bi=1;
   for(const [,tc] of [...toolAcc.entries()].sort((a,b)=>a[0]-b[0])){
    let input:unknown;try{input=JSON.parse(tc.args||"{}");}catch{throw Error("invalid-upstream-tool-arguments");}
    sendEv("content_block_start",{type:"content_block_start",index:bi,content_block:{type:"tool_use",id:tc.id,name:tc.name,input}});
    sendEv("content_block_delta",{type:"content_block_delta",index:bi,delta:{type:"input_json_delta",partial_json:tc.args}});
    sendEv("content_block_stop",{type:"content_block_stop",index:bi});bi++;
   }
   if(toolAcc.size)stopReason="tool_use";
   sendEv("message_delta",{type:"message_delta",delta:{stop_reason:stopReason},usage:{output_tokens:outTok??0,input_tokens:inTok??0,factory_usage_known:inTok!==null&&outTok!==null}});
   sendEv("message_stop",{type:"message_stop"});
   settle(inTok!==null&&outTok!==null?{inputTokens:inTok,outputTokens:outTok}:null);
   recordAttempt(decisionId,providerId,upstreamModel,"success",200,undefined,{observedModel,identityKnown:observedModel!==null,usageKnown:inTok!==null&&outTok!==null,fallbackIndex:idx});
   res.end();return;
  }
  settle(null);
  anthropicError(res,lastStatus,lastKind,"Gateway: ningún upstream autorizado respondió (contingencia agotada)."+(lastReason?` Detalle: ${lastReason}.`:""));
 }catch{
  if(activeAttempt)recordAttempt(decisionId,activeAttempt.providerId,activeAttempt.modelId,clientClosed?"client-cancelled":"response-incomplete",undefined);
  settle(null);
  if(res.headersSent)res.destroy();
  else anthropicError(res,currentAc?.signal.aborted?504:502,"api_error","Respuesta upstream incompleta o desconocida; sin fallback.");
 }finally{
  if(activeTimer)clearTimeout(activeTimer);
  inFlight=Math.max(0,inFlight-1);
 }
}
const server=createServer((req,res)=>{handle(req,res).catch(()=>{try{anthropicError(res,500,"api_error","Error interno del gateway.");}catch{}});});
server.listen(PORT,HOST,()=>{
 const addr=server.address();
 console.log(JSON.stringify({gateway:"factory-anthropic-messages",host:HOST,port:typeof addr==="object"&&addr?addr.port:PORT,providers:[...UPSTREAMS.keys()],registry:db?"sqlite":REQUIRE_REGISTRY?"required-unavailable":"env-only"}));
});
