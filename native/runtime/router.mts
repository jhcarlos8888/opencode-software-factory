import {createInterface} from "node:readline";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {mkdirSync,realpathSync,existsSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

// FAMR — Factory Adaptive Model Router (fundamentos locales, fase 1).
// Selección DETERMINISTA por código (sin LLM): política del especialista →
// filtros (compatibilidad de harness, privacidad, política de proveedor,
// capacidades, coste conocido si hay presupuesto, cuota agotada, cooldown)
// → ranking estable → decisión y snapshot persistidos en SQLite.
// Fail-closed: sin candidato autorizado ⇒ blocked (jamás cambia de motor en
// silencio; jamás selecciona coste desconocido con presupuesto; jamás
// asume cuota). El Router NO ejecuta inferencia ni aplica cambios de
// configuración: el registro (proveedores/modelos/prefs) solo se escribe
// vía la CLI humana native/models.py con hash de estado + de propuesta;
// discover_catalog solo registra lo DECLARADO por `opencode models`
// (deshabilitado y sin connectionRef hasta autorización humana).
// BLOQUEADOS explícitos: adaptador productivo Claude, grants, sandbox
// bwrap, gateway Anthropic local (solo diseño en docs/11). Sin credenciales.
const ACTIVE_STATE_ROOT=resolve(join(homedir(),".local","state","opencode-software-factory"));
const explicitStateDir=process.env.FACTORY_STATE_DIR?resolve(process.env.FACTORY_STATE_DIR):null;
if(!explicitStateDir)throw Error("FACTORY_STATE_DIR debe definirse explícitamente (aislado); fail-closed.");
mkdirSync(explicitStateDir,{recursive:true,mode:0o700});
const explicitReal=realpathSync(explicitStateDir);
if(explicitReal!==explicitStateDir)throw Error("FACTORY_STATE_DIR contiene enlaces simbólicos; fail-closed.");
const activeReal=(()=>{try{return realpathSync(ACTIVE_STATE_ROOT);}catch{return ACTIVE_STATE_ROOT;}})();
const SEP=resolve("/");
if(explicitReal===activeReal||explicitReal.startsWith(activeReal+SEP)||activeReal.startsWith(explicitReal+SEP))throw Error("FACTORY_STATE_DIR se solapa con el estado activo; fail-closed.");
const DB_PATH=join(explicitReal,"control-center","control-center.sqlite");
if(!existsSync(DB_PATH))throw Error("BD nativa inexistente; inicializa el estado con una sesión del plugin (ledger) antes de usar el router.");
const db=new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
db.exec(`
CREATE TABLE IF NOT EXISTS model_profiles (name TEXT PRIMARY KEY CHECK (name IN ('economic','balanced','premium','custom')), payload_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL CHECK (kind IN ('subscription','free','local','other')), privacy TEXT NOT NULL DEFAULT 'cloud' CHECK (privacy IN ('local','cloud')), connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'unknown' CHECK (cost_class IN ('free','known','unknown')), cost_input_per_1m REAL, cost_output_per_1m REAL, quota_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (quota_kind IN ('known','unknown','exhausted')), quota_json TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cooldown','disabled')), cooldown_until TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id));
CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id INTEGER, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, error_kind TEXT NOT NULL, http_status INTEGER, retry_after_seconds INTEGER, side_effects INTEGER NOT NULL DEFAULT 0, consumption_json TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_router_models_status ON router_models(status, cooldown_until);
`);

const SPECIALISTS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
const CHAIN:Record<string,string[]>={opencode:["subscription","free","local","other"],claude:["subscription","free","local","other"]};
const POLICY_KINDS:Record<string,string[]>={
 "subscription-only":["subscription"],
 "subscription+free":["subscription","free","local"],
 "free-only":["free"],
 "local-only":["local"],
 "custom":["subscription","free","local","other"]
};
const ERROR_KINDS=new Set(["http_429","http_401","http_403","http_404","http_5xx","timeout","cancelled","quota_exhausted","free_promo_expired","price_changed","other"]);
const COOLDOWN_DEFAULT:Record<string,number>={http_429:300,http_5xx:60,timeout:60,quota_exhausted:3600,price_changed:3600};
const nowOf=(at?:string)=>at??new Date().toISOString();
const plusSeconds=(iso:string,s:number)=>new Date(new Date(iso).getTime()+s*1000).toISOString();
function reqStr(v:unknown,name:string,max=200):string{if(typeof v!=="string"||!v||v.length>max)throw Error(`Invalid ${name}`);return v;}
function optNum(v:unknown,name:string):number|undefined{if(v===undefined||v===null)return undefined;if(typeof v!=="number"||!Number.isFinite(v)||v<0)throw Error(`Invalid ${name}`);return v;}

interface Provider{provider_id:string;harness:string;kind:string;privacy:string;connection_ref:string|null;enabled:number}
interface ModelRow{provider_id:string;model_id:string;exact_id:string;capabilities_json:string;cost_class:string;quota_kind:string;status:string;cooldown_until:string|null}
function getPref(agentId:string):Record<string,unknown>|null{
 const row=db.prepare("SELECT payload_json FROM router_agent_prefs WHERE agent_id=?").get(agentId) as {payload_json:string}|undefined;
 return row?JSON.parse(row.payload_json) as Record<string,unknown>:null;
}
function capsOk(modelCaps:Record<string,unknown>,required:Record<string,unknown>):boolean{
 for(const [k,v] of Object.entries(required)){
  const have=modelCaps[k];
  if(typeof v==="number"){if(typeof have!=="number"||have<v)return false;}
  else if(typeof v==="string"){if(have!==v)return false;}
  else if(v===true){if(!have)return false;}
 }
 return true;
}

function selectRoute(args:Record<string,unknown>){
 const threadId=reqStr(args.threadId,"threadId",128);
 const agentId=reqStr(args.agentId,"agentId",64);
 if(!SPECIALISTS.has(agentId))throw Error("Unknown specialist");
 const harness=reqStr(args.harness,"harness",16);
 if(harness!=="opencode"&&harness!=="claude")throw Error("Invalid harness");
 const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
 const budgetTokens=optNum(args.budgetTokens,"budgetTokens");
 const pref=getPref(agentId);
 const policy=typeof pref?.providerPolicy==="string"?pref.providerPolicy:"subscription+free";
 const allowedKinds=new Set(POLICY_KINDS[policy]??POLICY_KINDS["subscription+free"]);
 const privacyRequired=typeof args.privacyRequired==="string"?args.privacyRequired:(typeof pref?.privacyRequired==="string"?pref.privacyRequired:"cloud");
 if(privacyRequired!=="local"&&privacyRequired!=="cloud")throw Error("Invalid privacyRequired");
 const requiredCaps=(args.requiredCapabilities&&typeof args.requiredCapabilities==="object"?args.requiredCapabilities:(pref?.minCapabilities??{})) as Record<string,unknown>;
 const prefBudget=(pref?.budget&&typeof pref.budget==="object"?pref.budget:{}) as Record<string,unknown>;
 const preferred=(Array.isArray(pref?.preferredModels)?pref.preferredModels.filter(x=>typeof x==="string"):[]) as string[];
 const allowEngineChange=pref?.allowEngineChange===true;
 const reasons:Record<string,number>={};
 const bump=(r:string)=>{reasons[r]=(reasons[r]??0)+1;};
 const providers=new Map<string,Provider>((db.prepare("SELECT provider_id,harness,kind,privacy,connection_ref,enabled FROM router_providers").all() as Provider[]).map(p=>[p.provider_id,p]));
 const models=db.prepare("SELECT provider_id,model_id,exact_id,capabilities_json,cost_class,quota_kind,status,cooldown_until FROM router_models").all() as ModelRow[];
 const rank=(m:ModelRow)=>{const p=providers.get(m.provider_id)!;const pi=preferred.indexOf(m.exact_id);const ci=CHAIN[harness].indexOf(p.kind);return [pi===-1?999:pi,ci===-1?9:ci,m.provider_id,m.exact_id];};
 const cmp=(a:ModelRow,b:ModelRow)=>{const ra=rank(a),rb=rank(b);for(let i=0;i<ra.length;i++){if(ra[i]<rb[i])return -1;if(ra[i]>rb[i])return 1;}return 0;};
 const evaluate=(wantHarness:string)=>{
  const cands:ModelRow[]=[];
  for(const m of models){
   const p=providers.get(m.provider_id);
   if(!p){bump("provider-missing");continue;}
   if(p.harness!==wantHarness&&p.harness!=="any"){bump("harness-incompatible");continue;}
   if(!p.enabled||!p.connection_ref){bump("provider-not-authorized");continue;}
   if(!allowedKinds.has(p.kind)){bump("policy-excluded-kind");continue;}
   if(privacyRequired==="local"&&p.privacy!=="local"){bump("privacy-incompatible");continue;}
   if(m.status==="disabled"){bump("model-disabled");continue;}
   if(m.cooldown_until&&new Date(m.cooldown_until).getTime()>new Date(at).getTime()){bump("cooldown");continue;}
   if(m.quota_kind==="exhausted"){bump("quota-exhausted");continue;}
   if(budgetTokens!==undefined&&m.cost_class==="unknown"){bump("cost-unknown");continue;}
   let caps:Record<string,unknown>={};try{caps=JSON.parse(m.capabilities_json);}catch{bump("capabilities-unreadable");continue;}
   if(!capsOk(caps,requiredCaps)){bump("capabilities-mismatch");continue;}
   cands.push(m);
  }
  return cands.sort(cmp);
 };
 let engineFallback=false;
 let candidates=evaluate(harness);
 if(!candidates.length&&allowEngineChange){
  const before=JSON.stringify(reasons);
  const other=evaluate(harness==="opencode"?"claude":"opencode");
  if(other.length){candidates=other;engineFallback=true;}else{/* conserva razones de ambos */}
  void before;
 }
 const budgetBlocked=typeof prefBudget.maxTokensPerRun==="number"&&budgetTokens!==undefined&&budgetTokens>prefBudget.maxTokensPerRun;
 const selected=candidates[0]??null;
 const status=selected&&!budgetBlocked?"selected":"blocked";
 const blockReasons=[...Object.entries(reasons).map(([k,v])=>`${k}:${v}`)];
 if(budgetBlocked)blockReasons.push("budget-exceeded-pref");
 if(!selected&&!engineFallback&&candidates.length===0)blockReasons.push(allowEngineChange?"no-candidate-any-harness":"no-candidate (engine fallback no autorizado)");
 const snapshot={version:1,at,agentId,harness,policy,privacyRequired,budgetTokens:budgetTokens??null,budgetReserve:budgetTokens!==undefined?{maxTokens:budgetTokens,state:"reserved-by-decision"}:null,selected:selected?{providerId:selected.provider_id,modelId:selected.model_id,exactId:selected.exact_id,costClass:selected.cost_class,quotaKind:selected.quota_kind}:null,engineFallback,candidatesConsidered:candidates.slice(0,10).map(m=>m.exact_id),exclusionReasons:reasons,quotaAssumption:selected&&selected.quota_kind==="unknown"?"unknown-not-assumed-available":"n/a",gateway:"not-implemented (solo diseño)",claudeAdapter:selected&&providers.get(selected.provider_id)?.harness==="claude"?"claude_engine_not_implemented_productively":"n/a"};
 const info=db.prepare("INSERT INTO router_decisions (thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(threadId,agentId,harness,policy,selected?selected.provider_id:null,selected?selected.model_id:null,engineFallback?1:0,JSON.stringify(snapshot),at);
 return {decisionId:Number(info.lastInsertRowid),status,selected:selected?{providerId:selected.provider_id,modelId:selected.model_id,exactId:selected.exact_id}:null,engineFallback,blockReasons:status==="blocked"?blockReasons:[],snapshot,provenance:"runtime",note:"Selección determinista FAMR; la ejecución sigue requiriendo adaptador autorizado (delegate/audit). Sin candidato ⇒ blocked, nunca fallback silencioso."};
}

function recordAttempt(args:Record<string,unknown>){
 const providerId=reqStr(args.providerId,"providerId",64);
 const modelId=reqStr(args.modelId,"modelId",200);
 const errorKind=reqStr(args.errorKind,"errorKind",32);
 if(!ERROR_KINDS.has(errorKind))throw Error("Invalid errorKind");
 const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
 const httpStatus=typeof args.httpStatus==="number"?args.httpStatus:undefined;
 const retryAfter=typeof args.retryAfterSeconds==="number"&&args.retryAfterSeconds>=0?Math.floor(args.retryAfterSeconds):undefined;
 const sideEffects=args.sideEffects===true;
 const consumption=args.consumption&&typeof args.consumption==="object"?args.consumption:null;
 const consumptionKnown=consumption!==null;
 db.prepare("INSERT INTO router_attempts (decision_id,provider_id,model_id,error_kind,http_status,retry_after_seconds,side_effects,consumption_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
  .run(typeof args.decisionId==="number"?args.decisionId:null,providerId,modelId,errorKind,httpStatus??null,retryAfter??null,sideEffects?1:0,consumption?JSON.stringify(consumption):null,at);
 const outcome:{action:string;cooldownUntil?:string;doNotRetry?:boolean}={action:"recorded-only"};
 const mrow=db.prepare("SELECT status FROM router_models WHERE provider_id=? AND model_id=?").get(providerId,modelId) as {status:string}|undefined;
 if(mrow){
  if(errorKind==="http_401"||errorKind==="http_403"||errorKind==="http_404"||errorKind==="free_promo_expired"){
   db.prepare("UPDATE router_models SET status='disabled', cooldown_until=NULL, updated_at=? WHERE provider_id=? AND model_id=?").run(at,providerId,modelId);
   outcome.action="model-disabled (recuperación solo manual razonada)";
  }else if(errorKind==="price_changed"){
   const until=plusSeconds(at,COOLDOWN_DEFAULT.price_changed);
   db.prepare("UPDATE router_models SET cost_class='unknown', cost_input_per_1m=NULL, cost_output_per_1m=NULL, cooldown_until=?, updated_at=? WHERE provider_id=? AND model_id=?").run(until,at,providerId,modelId);
   outcome.action="cost-unknown+cooldown";outcome.cooldownUntil=until;
  }else if(COOLDOWN_DEFAULT[errorKind]!==undefined){
   const until=plusSeconds(at,retryAfter??COOLDOWN_DEFAULT[errorKind]);
   db.prepare("UPDATE router_models SET cooldown_until=?, updated_at=? WHERE provider_id=? AND model_id=?").run(until,at,providerId,modelId);
   outcome.action="cooldown";outcome.cooldownUntil=until;
  }
 }
 if(sideEffects)outcome.doNotRetry=true;
 return {recorded:true,providerId,modelId,errorKind,consumptionKnown,consumption:consumption??"unknown (jamás asumido 0)",...outcome,note:sideEffects?"Operación con efectos: NO reejecutar automáticamente.":"",provenance:"runtime"};
}

function parseCatalog(output:string):{providers:number;models:number;skipped:number}{
 const segRe=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;
 let providers=0,models=0,skipped=0;const seenP=new Set<string>();
 const at=new Date().toISOString();
 const insP=db.prepare("INSERT INTO router_providers (provider_id,harness,kind,privacy,connection_ref,enabled,updated_at) VALUES (?,'opencode','other','cloud',NULL,0,?) ON CONFLICT(provider_id) DO NOTHING");
 const insM=db.prepare("INSERT INTO router_models (provider_id,model_id,exact_id,updated_at) VALUES (?,?,?,?) ON CONFLICT(provider_id,model_id) DO NOTHING");
 for(const raw of output.split(/\r?\n/)){
  const line=raw.trim();if(!line)continue;
  const parts=line.split("/");
  if(parts.length<2||parts.length>4||!parts.every(p=>p&&segRe.test(p.split(":")[0]))) {skipped++;continue;}
  const providerId=parts[0];const modelId=parts.slice(1).join("/");
  if(!seenP.has(providerId)){seenP.add(providerId);insP.run(providerId,at);providers++;}
  insM.run(providerId,modelId,line,at);models++;
 }
 return {providers,models,skipped};
}

const defs=[
 {name:"router_status",description:"Estado FAMR: conteos de proveedores/modelos por estado, políticas y bloqueos explícitos (adaptador Claude, grants, bwrap, gateway).",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"discover_catalog",description:"Registra lo DECLARADO por `opencode models` (o salida inyectada en pruebas): proveedores deshabilitados sin connectionRef; coste/cuota desconocidos. No autoriza ejecución.",inputSchema:{type:"object",properties:{output:{type:"string",maxLength:200000},at:{type:"string",maxLength:64}},additionalProperties:false}},
 {name:"router_prefs_get",description:"Preferencias FAMR por especialista (lectura). La escritura es solo CLI humana (models.py import con hashes).",inputSchema:{type:"object",properties:{agentId:{type:"string",maxLength:64}},additionalProperties:false}},
 {name:"route_select",description:"Selección determinista de ruta (proveedor/modelo) para un especialista, con snapshot y bloqueo fail-closed. No ejecuta inferencia.",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:128},agentId:{type:"string",minLength:1,maxLength:64},harness:{type:"string",enum:["opencode","claude"]},requiredCapabilities:{type:"object"},budgetTokens:{type:"number",minimum:0},privacyRequired:{type:"string",enum:["local","cloud"]},at:{type:"string",maxLength:64}},required:["threadId","agentId","harness"],additionalProperties:false}},
 {name:"route_record_attempt",description:"Registra un intento fallido/controlado: cooldowns, circuit-breaker y consumo (desconocido jamás = 0). No reejecuta operaciones con efectos.",inputSchema:{type:"object",properties:{providerId:{type:"string",minLength:1,maxLength:64},modelId:{type:"string",minLength:1,maxLength:200},errorKind:{type:"string",maxLength:32},httpStatus:{type:"number"},retryAfterSeconds:{type:"number",minimum:0},sideEffects:{type:"boolean"},consumption:{type:"object"},decisionId:{type:"number"},at:{type:"string",maxLength:64}},required:["providerId","modelId","errorKind"],additionalProperties:false}},
 {name:"route_recover",description:"Recuperación: limpia cooldowns vencidos; reactivar modelos disabled exige manualReenable+reason (humano).",inputSchema:{type:"object",properties:{providerId:{type:"string",maxLength:64},modelId:{type:"string",maxLength:200},manualReenable:{type:"boolean"},reason:{type:"string",maxLength:1000},at:{type:"string",maxLength:64}},additionalProperties:false}},
 {name:"router_decisions",description:"Decisiones FAMR recientes (snapshot auditable).",inputSchema:{type:"object",properties:{threadId:{type:"string",maxLength:128},limit:{type:"number",minimum:1}},additionalProperties:false}},
];

async function call(name:string,args:Record<string,unknown>):Promise<unknown>{
 if(name==="router_status"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const byStatus=db.prepare("SELECT status,COUNT(*) c FROM router_models GROUP BY status").all();
  const byKind=db.prepare("SELECT kind,privacy,enabled,COUNT(*) c FROM router_providers GROUP BY kind,privacy,enabled").all();
  const authorized=(db.prepare("SELECT COUNT(*) c FROM router_providers WHERE enabled=1 AND connection_ref IS NOT NULL").get() as {c:number}).c;
  return {providers:byKind,modelsByStatus:byStatus,authorizedProviders:Number(authorized),policies:Object.keys(POLICY_KINDS),chains:CHAIN,blocked:{claudeAdapter:"claude_engine_not_implemented_productively",gatewayAnthropicLocal:"design-only (docs/11)",grants:"blocked (sin callback humano→hook)",sandboxBwrap:"blocked (sandbox_not_implemented)"},catalogIsNotAvailability:true,provenance:"runtime"};
 }
 if(name==="discover_catalog"){
  let output=typeof args.output==="string"?args.output:undefined;
  if(output===undefined){
   const run=promisify(execFile);
   try{const r=await run("opencode",["models"],{timeout:30000,maxBuffer:2_000_000});output=r.stdout;}
   catch(e){throw Error("`opencode models` no disponible/falló; en pruebas inyecta output de fixture.");}
  }
  if(output.length>200000)throw Error("Catalog output too large");
  const res=parseCatalog(output);
  return {...res,note:"Catálogo DECLARADO: coste/cuota desconocidos; proveedores deshabilitados hasta autorización humana vía models.py. Una entrada no demuestra disponibilidad.",provenance:"runtime"};
 }
 if(name==="router_prefs_get"){
  const agentId=args.agentId?reqStr(args.agentId,"agentId",64):undefined;
  if(agentId&&!SPECIALISTS.has(agentId))throw Error("Unknown specialist");
  const rows=db.prepare(agentId?"SELECT agent_id,payload_json,updated_at FROM router_agent_prefs WHERE agent_id=? ORDER BY agent_id":"SELECT agent_id,payload_json,updated_at FROM router_agent_prefs ORDER BY agent_id").all(...(agentId?[agentId]:[])) as Array<{agent_id:string;payload_json:string;updated_at:string}>;
  return {prefs:rows.map(r=>({agentId:r.agent_id,...JSON.parse(r.payload_json),updatedAt:r.updated_at})),defaults:{providerPolicy:"subscription+free",allowEngineChange:false,privacyRequired:"cloud"},provenance:"runtime"};
 }
 if(name==="route_select")return selectRoute(args);
 if(name==="route_record_attempt")return recordAttempt(args);
 if(name==="route_recover"){
  const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
  const where:string[]=[],params:unknown[]=[];
  if(args.providerId){where.push("provider_id=?");params.push(reqStr(args.providerId,"providerId",64));}
  if(args.modelId){where.push("model_id=?");params.push(reqStr(args.modelId,"modelId",200));}
  const cond=where.length?(" AND "+where.join(" AND ")):"";
  const clear=db.prepare(`UPDATE router_models SET cooldown_until=NULL, updated_at=? WHERE cooldown_until IS NOT NULL AND cooldown_until<=?${cond}`).run(at,at,...params);
  let reenabled=0;
  if(args.manualReenable===true){
   if(typeof args.reason!=="string"||!args.reason)throw Error("manualReenable exige reason (decisión humana registrada)");
   const r=db.prepare(`UPDATE router_models SET status='active', cooldown_until=NULL, updated_at=? WHERE status='disabled'${cond}`).run(at,...params);
   reenabled=Number(r.changes);
  }
  return {cooldownsCleared:Number(clear.changes),modelsReenabled:reenabled,at,provenance:"runtime",note:"Reactivación manual registrada como decisión humana; los cooldowns solo se limpian tras vencer."};
 }
 if(name==="router_decisions"){
  const limit=Math.min(50,Math.max(1,Math.floor(typeof args.limit==="number"?args.limit:20)));
  const rows=(args.threadId?db.prepare("SELECT id,thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,created_at FROM router_decisions WHERE thread_id=? ORDER BY id DESC LIMIT ?").all(reqStr(args.threadId,"threadId",128),limit):db.prepare("SELECT id,thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,created_at FROM router_decisions ORDER BY id DESC LIMIT ?").all(limit)) as unknown[];
  return {decisions:rows,provenance:"runtime"};
 }
 throw Error("Unknown or disabled tool");
}

const send=(m:unknown)=>process.stdout.write(JSON.stringify(m)+"\n");
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let m;try{if(line.length>300000)throw Error();m=JSON.parse(line);}catch{send({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid request"}});continue;}
 if(!m||m.jsonrpc!=="2.0"||typeof m.method!=="string"||!("id" in m))continue;
 const reply=(result:unknown)=>send({jsonrpc:"2.0",id:m.id,result});
 if(m.method==="initialize")reply({protocolVersion:m.params?.protocolVersion??"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"factory-router",version:"0.1.0"}});
 else if(m.method==="ping")reply({});
 else if(m.method==="tools/list")reply({tools:defs});
 else if(m.method==="tools/call"){try{reply({isError:false,content:[{type:"text",text:JSON.stringify(await call(m.params?.name,m.params?.arguments??{}))}]});}catch(e){reply({isError:true,content:[{type:"text",text:e instanceof Error?e.message:"Rejected"}]});}}
 else send({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Method not found"}});
}
