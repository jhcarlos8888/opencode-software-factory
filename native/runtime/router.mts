import {fileURLToPath} from "node:url";
import {createInterface} from "node:readline";
import {homedir} from "node:os";
import {join,resolve,relative,dirname} from "node:path";
import {mkdirSync,realpathSync,existsSync,lstatSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {CHAIN,POLICY_KINDS,evaluateEligibility,mergeCaps,rankModels,parseJsonObj,publicCatalogVetoes,sessionMode} from "./router-select.mjs";

// FAMR fase 2 — correcciones A1–A10 (ChatGPT):
// · Coste desconocido SIEMPRE excluido (sin presupuesto o con él). Clases:
//   subscription (incluido en plan, verificado por el operador), free
//   (verificado por el operador), known (precio declarado), unknown.
// · Requisitos efectivos = combinación MÁS RESTRICTIVA pref persistida ∪
//   solicitud (privacidad local gana; capacidades: máximo/igualdad; un
//   conflicto es insatisfacible, jamás relajación).
// · preferredEngine persistido manda sobre el argumento harness;
//   allowProviderChange=false ancla al proveedor de la 1ªpreferencia (o al
//   de mayor prioridad de cadena autorizado).
// · Ranking por defecto provider-first: (cadena de proveedor → orden de
//   modelos del especialista → ids). agent-preferred-first solo si la pref
//   persistida (autorizada por humano) lo declara.
// · Reserva de presupuesto TRANSACCIONAL (BEGIN IMMEDIATE) en
//   router_budget_reservations; liquidación solo por telemetría vinculada
//   a ejecución (execution_agents), jamás por palabra del modelo.
// · Telemetría (attempts/settle) exige decisionId + executorSessionId que
//   exista en execution_agents con el modelo de la decisión.
// · Cooldowns por alcance: model | provider/account/connection.
// · route_recover solo limpia expiraciones; reactivar disabled es SOLO
//   CLI humana (models.py recover-model --reason). Un reason por MCP no
//   es autorización.
// · Elegibilidad: catálogo ≠ elegible. free/subscription exigen
//   eligibility.priceVerifiedAt; tools exigido ⇒ eligibility.toolsVerified.
// Misión III §1: estado nativo unificado (FACTORY_NATIVE_STATE_DIR > FACTORY_STATE_DIR).
import {resolveNativeStateDir} from "./state-dir.mjs";
const _nativeState=resolveNativeStateDir()!;
const explicitStateDir=_nativeState.dir;
const explicitReal=_nativeState.dir;
const DB_DIR=join(explicitReal,"control-center");
const DB_PATH=join(DB_DIR,"control-center.sqlite");
if(!existsSync(DB_PATH))throw Error("BD nativa inexistente; inicializa el estado con una sesión del plugin (ledger) antes de usar el router.");
// A10: canonicidad de intermedios bajo el state-dir (sin symlinks).
for(const p of [DB_DIR,DB_PATH]){
 if(lstatSync(p).isSymbolicLink())throw Error(`Ruta SQLite insegura (symlink): ${p}`);
}
if(realpathSync(DB_PATH)!==DB_PATH)throw Error("Ruta SQLite no canónica; fail-closed.");
void relative;
const db=new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
function migrateModelsCheck(){
 const row=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='router_models'").get() as {sql:string}|undefined;
 if(row&&!String(row.sql).includes("'subscription'")){
  const cols=new Set((db.prepare("PRAGMA table_info(router_models)").all() as Array<{name:string}>).map(c=>c.name));
  db.exec(`ALTER TABLE router_models RENAME TO router_models_old_famr1;
   CREATE TABLE router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'unknown' CHECK (cost_class IN ('free','known','unknown','subscription')), eligibility_json TEXT NOT NULL DEFAULT '{}', cost_input_per_1m REAL, cost_output_per_1m REAL, quota_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (quota_kind IN ('known','unknown','exhausted')), quota_json TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cooldown','disabled')), cooldown_until TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id));
   INSERT INTO router_models (provider_id,model_id,exact_id,capabilities_json,cost_class,eligibility_json,cost_input_per_1m,cost_output_per_1m,quota_kind,quota_json,status,cooldown_until,updated_at) SELECT provider_id,model_id,exact_id,capabilities_json,cost_class,${cols.has("eligibility_json")?"eligibility_json":"'{}'"},cost_input_per_1m,cost_output_per_1m,quota_kind,quota_json,status,cooldown_until,updated_at FROM router_models_old_famr1;
   DROP TABLE router_models_old_famr1;`);
 }
}
db.exec(`
CREATE TABLE IF NOT EXISTS model_profiles (name TEXT PRIMARY KEY CHECK (name IN ('economic','balanced','premium','custom')), payload_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_providers (provider_id TEXT PRIMARY KEY, harness TEXT NOT NULL DEFAULT 'opencode', display_name TEXT, kind TEXT NOT NULL CHECK (kind IN ('subscription','free','local','other')), privacy TEXT NOT NULL DEFAULT 'cloud' CHECK (privacy IN ('local','cloud')), connection_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, notes TEXT, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '{}', cost_class TEXT NOT NULL DEFAULT 'unknown' CHECK (cost_class IN ('free','known','unknown','subscription')), eligibility_json TEXT NOT NULL DEFAULT '{}', cost_input_per_1m REAL, cost_output_per_1m REAL, quota_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (quota_kind IN ('known','unknown','exhausted')), quota_json TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cooldown','disabled')), cooldown_until TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, model_id));
CREATE TABLE IF NOT EXISTS router_agent_prefs (agent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id INTEGER, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, error_kind TEXT NOT NULL, http_status INTEGER, retry_after_seconds INTEGER, side_effects INTEGER NOT NULL DEFAULT 0, consumption_json TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT NOT NULL, cooldown_until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (provider_id, scope_key));
CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);
CREATE INDEX IF NOT EXISTS idx_router_models_status ON router_models(status, cooldown_until);
`);
migrateModelsCheck();

const SPECIALISTS=new Set(["architect","build","implementer","reverse","reviewer","tester","cloud-arbiter"]);
const ERROR_KINDS=new Set(["http_429","http_401","http_403","http_404","http_5xx","timeout","cancelled","quota_exhausted","free_promo_expired","price_changed","other","admin_reactivate"]);
const COOLDOWN_DEFAULT:Record<string,number>={http_429:300,http_5xx:60,timeout:60,quota_exhausted:3600,price_changed:3600};
const nowOf=(at?:string)=>at??new Date().toISOString();
const plusSeconds=(iso:string,s:number)=>new Date(new Date(iso).getTime()+s*1000).toISOString();
function reqStr(v:unknown,name:string,max=200):string{if(typeof v!=="string"||!v||v.length>max)throw Error(`Invalid ${name}`);return v;}
function optNum(v:unknown,name:string):number|undefined{if(v===undefined||v===null)return undefined;if(typeof v!=="number"||!Number.isFinite(v)||v<0)throw Error(`Invalid ${name}`);return v;}
interface Provider{provider_id:string;harness:string;kind:string;privacy:string;connection_ref:string|null;enabled:number}
interface ModelRow{provider_id:string;model_id:string;exact_id:string;capabilities_json:string;eligibility_json:string;cost_class:string;quota_kind:string;status:string;cooldown_until:string|null;cost_input_per_1m:number|null;cost_output_per_1m:number|null}
function getPref(agentId:string):Record<string,unknown>|null{
 const row=db.prepare("SELECT payload_json FROM router_agent_prefs WHERE agent_id=?").get(agentId) as {payload_json:string}|undefined;
 return row?JSON.parse(row.payload_json) as Record<string,unknown>:null;
}
/** A7: telemetría solo si existe fila de ejecución REAL del runtime con esa sesión y modelo. */
function verifyExecutorLinkage(decisionId:unknown,executorSessionId:unknown):{decision:Record<string,unknown>;snapshot:Record<string,unknown>}{
 if(typeof decisionId!=="number"||!Number.isInteger(decisionId))throw Error("Telemetría rechazada: decisionId (entero) obligatorio; la palabra de un modelo no es evidencia.");
 const session=reqStr(executorSessionId,"executorSessionId",200);
 const decision=db.prepare("SELECT * FROM router_decisions WHERE id=?").get(decisionId) as Record<string,unknown>|undefined;
 if(!decision)throw Error("Telemetría rechazada: decisión inexistente.");
 const snapshot=JSON.parse(String(decision.snapshot_json)) as Record<string,unknown>;
 const sel=snapshot.selected as {exactId?:string;modelId?:string}|null;
 if(!sel?.exactId)throw Error("Telemetría rechazada: la decisión no tiene modelo seleccionado.");
 let agent:Record<string,unknown>|undefined;
 try{agent=db.prepare("SELECT session_id,model_id,engine FROM execution_agents WHERE session_id=?").get(session) as Record<string,unknown>|undefined;}catch{agent=undefined;}
 if(!agent)throw Error("Telemetría rechazada: sin fila execution_agents del runtime para esa sesión (ejecutor no acreditado).");
 const observed=String(agent.model_id);
 if(observed!==sel.exactId&&observed!==sel.modelId&&sel.exactId!==observed.split("/").slice(1).join("/")){/* el ejecutor delega con exactId (provider/model); execution_agents guarda el exactId en la ruta nativa */}
 if(observed!==sel.exactId)throw Error(`Telemetría rechazada: el modelo de la ejecución (${observed}) no coincide con el seleccionado (${sel.exactId}).`);
 return {decision,snapshot};
}

function selectRoute(args:Record<string,unknown>){
 const threadId=reqStr(args.threadId,"threadId",128);
 const agentId=reqStr(args.agentId,"agentId",64);
 if(!SPECIALISTS.has(agentId))throw Error("Unknown specialist");
 const argHarness=reqStr(args.harness,"harness",16);
 if(argHarness!=="opencode"&&argHarness!=="claude")throw Error("Invalid harness");
 const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
 const budgetTokens=optNum(args.budgetTokens,"budgetTokens");
 // Diagnóstico (P2): selección sin intención de ejecutar jamás crea reserva,
 // aunque el llamador pase budgetTokens como referencia. Las guardas de
 // presupuesto siguen evaluándose para el snapshot, pero nada se aparta.
 const diagnostic=args.diagnostic===true;
 const pref=getPref(agentId);
 // A3: la preferencia persistida manda; el argumento no puede relajarla.
 const harness=typeof pref?.preferredEngine==="string"?(pref.preferredEngine as string):argHarness;
 const engineFromPref=pref?.preferredEngine!==undefined&&pref.preferredEngine!==argHarness;
 const policy=typeof pref?.providerPolicy==="string"?pref.providerPolicy:"subscription+free";
 const allowedKinds=new Set(POLICY_KINDS[policy]??POLICY_KINDS["subscription+free"]);
 // A2: unión restrictiva pref ∪ solicitud.
 const privacyRequired=(args.privacyRequired==="local"||pref?.privacyRequired==="local")?"local":"cloud";
 // A5: clasificación de datos = máximo(persistida, solicitada); el argumento jamás la rebaja.
 const clsRank:Record<string,number>={public:0,internal:1,confidential:2};
 const prefCls=typeof pref?.dataClassification==="string"&&pref.dataClassification in clsRank?pref.dataClassification:"public";
 const argCls=typeof args.dataClassification==="string"&&args.dataClassification in clsRank?args.dataClassification:"public";
 const dataClassification=(clsRank[prefCls]>=clsRank[argCls]?prefCls:argCls) as "public"|"internal"|"confidential";
 const prefCaps=(pref?.minCapabilities&&typeof pref.minCapabilities==="object"?pref.minCapabilities:{}) as Record<string,unknown>;
 const argCaps=(args.requiredCapabilities&&typeof args.requiredCapabilities==="object"?args.requiredCapabilities:{}) as Record<string,unknown>;
 const requiredCaps=mergeCaps(prefCaps,argCaps);
 const prefBudget=(pref?.budget&&typeof pref.budget==="object"?pref.budget:{}) as Record<string,unknown>;
 const preferred=(Array.isArray(pref?.preferredModels)?pref.preferredModels.filter(x=>typeof x==="string"):[]) as string[];
 const allowEngineChange=pref?.allowEngineChange===true;
 const allowProviderChange=pref?.allowProviderChange!==false;
 const ranking=pref?.ranking==="agent-preferred-first"?"agent-preferred-first":"provider-first";
 const reasons:Record<string,number>={};const bump=(r:string)=>{reasons[r]=(reasons[r]??0)+1;};
 const providers=new Map<string,Provider>((db.prepare("SELECT provider_id,harness,kind,privacy,connection_ref,enabled FROM router_providers").all() as Provider[]).map(p=>[p.provider_id,p]));
 // A3: ancla de proveedor cuando allowProviderChange=false.
 let anchorProvider:string|null=null;
 if(!allowProviderChange){
  if(preferred.length)anchorProvider=preferred[0].split("/")[0];
  else{
   const authorized=[...providers.values()].filter(p=>p.enabled&&p.connection_ref&&(p.harness===harness||p.harness==="any")).sort((a,b)=>CHAIN.indexOf(a.kind)-CHAIN.indexOf(b.kind)||a.provider_id.localeCompare(b.provider_id));
   anchorProvider=authorized[0]?.provider_id??null;
  }
 }
 const providerCooldowns=new Set(((db.prepare("SELECT provider_id FROM router_provider_cooldowns WHERE cooldown_until>?").all(at) as Array<{provider_id:string}>)).map(r=>r.provider_id));
 const models=db.prepare("SELECT provider_id,model_id,exact_id,capabilities_json,eligibility_json,cost_class,quota_kind,status,cooldown_until,cost_input_per_1m,cost_output_per_1m FROM router_models").all() as ModelRow[];
 const rankOf=(m:ModelRow):Array<number|string>=>{
  const p=providers.get(m.provider_id)!;const pi=preferred.indexOf(m.exact_id);const prefIdx=pi===-1?999:pi;const ci=CHAIN.indexOf(p.kind);
  return ranking==="agent-preferred-first"?[prefIdx,ci,m.provider_id,m.exact_id]:[ci,prefIdx,m.provider_id,m.exact_id];
 };
 const cmp=(a:ModelRow,b:ModelRow)=>{const ra=rankOf(a),rb=rankOf(b);for(let i=0;i<ra.length;i++){if(ra[i]<rb[i])return -1;if(ra[i]>rb[i])return 1;}return 0;};
 const evaluate=(wantHarness:string)=>{
  const ctxBase={providers,providerCooldowns,catalogVetoes:publicCatalogVetoes(explicitReal,models,new Date().toISOString()),at,privacyRequired,requiredCapabilities:mergeCaps(prefCaps,argCaps),policy,anchorProvider,dataClassification};
  const cands:ModelRow[]=[];
  for(const m of models){
   const r=evaluateEligibility(m,{...ctxBase,harness:wantHarness});
   if(!r.ok)bump(r.reason);else cands.push(m);
  }
  return rankModels(cands,providers,preferred,ranking);
 };
 db.exec("BEGIN IMMEDIATE");
 try{
  let engineFallback=false;
  let candidates=evaluate(harness);
  if(!candidates.length&&allowEngineChange){
   const other=evaluate(harness==="opencode"?"claude":"opencode");
   if(other.length){candidates=other;engineFallback=true;}
  }
  const budgetBlocked=typeof prefBudget.maxTokensPerRun==="number"&&budgetTokens!==undefined&&budgetTokens>prefBudget.maxTokensPerRun;
  // A4: suma de reservas vivas de la misma thread+agente (preventivo transaccional).
  let activeReserved=0; // A3: reservas vivas + liquidado conocido + máx. de liquidado desconocido (conservador)
  if(budgetTokens!==undefined){
   const rows=db.prepare("SELECT max_tokens,state,consumption_json FROM router_budget_reservations WHERE thread_id=? AND agent_id=? AND state IN ('reserved','settled','settled_unknown')").all(threadId,agentId) as Array<{max_tokens:number;state:string;consumption_json:string|null}>;
   for(const r of rows){
    if(r.state==="reserved")activeReserved+=Number(r.max_tokens);
    else if(r.state==="settled_unknown")activeReserved+=Number(r.max_tokens);
    else{try{const c=JSON.parse(r.consumption_json||"{}") as {inputTokens?:unknown;outputTokens?:unknown;input?:unknown;output?:unknown};activeReserved+=Number(c.inputTokens??c.input??0)+Number(c.outputTokens??c.output??0);}catch{activeReserved+=Number(r.max_tokens);}}
   }
  }
  const reserveBlocked=!diagnostic&&typeof prefBudget.maxTokensPerRun==="number"&&budgetTokens!==undefined&&(activeReserved+budgetTokens)>prefBudget.maxTokensPerRun;
  const selected=candidates[0]??null;
  const blockedNow=!selected||budgetBlocked||reserveBlocked;
  const blockReasons=[...Object.entries(reasons).map(([k,v])=>`${k}:${v}`)];
  if(budgetBlocked)blockReasons.push("budget-exceeded-pref");
  if(reserveBlocked)blockReasons.push("budget-reserved-exceeded");
  if(!selected&&!engineFallback)blockReasons.push(allowEngineChange?"no-candidate-any-harness":"no-candidate (engine fallback no autorizado)");
  if(engineFromPref)blockReasons.push("preferred-engine-applied-over-argument");
  if(anchorProvider)blockReasons.push(`provider-anchor:${anchorProvider}`);
  const snapshot={version:2,at,agentId,harness,harnessArgument:argHarness,engineFromPref,policy,sessionMode:sessionMode(),privacyRequired,dataClassification,ranking,requiredCapabilities:requiredCaps,budgetTokens:budgetTokens??null,activeReservedBefore:activeReserved,budgetReserve:(diagnostic?{skipped:"diagnostic-no-execution-intent"}:null) as null|Record<string,unknown>,selected:selected?{providerId:selected.provider_id,modelId:selected.model_id,exactId:selected.exact_id,costClass:selected.cost_class,quotaKind:selected.quota_kind}:null,engineFallback,candidatesConsidered:candidates.slice(0,10).map(m=>m.exact_id),exclusionReasons:reasons,quotaAssumption:selected&&selected.quota_kind==="unknown"?"unknown-not-assumed-available":"n/a",gateway:"isolated-minimal (ver gateway.mjs; sin upstream real en esta fase)",claudeAdapter:selected&&providers.get(selected.provider_id)?.harness==="claude"?"claude_engine_not_implemented_productively":"n/a"};
  const info=db.prepare("INSERT INTO router_decisions (thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(threadId,agentId,harness,policy,selected?selected.provider_id:null,selected?selected.model_id:null,engineFallback?1:0,JSON.stringify(snapshot),at);
  const decisionId=Number(info.lastInsertRowid);
  if(selected&&budgetTokens!==undefined&&!blockedNow&&!diagnostic){
   db.prepare("INSERT INTO router_budget_reservations (decision_id,thread_id,agent_id,max_tokens,state,created_at) VALUES (?,?,?,?,'reserved',?)").run(decisionId,threadId,agentId,Math.floor(budgetTokens),at);
   snapshot.budgetReserve={decisionId,maxTokens:Math.floor(budgetTokens),state:"reserved"};
   db.prepare("UPDATE router_decisions SET snapshot_json=? WHERE id=?").run(JSON.stringify(snapshot),decisionId);
  }
  db.exec("COMMIT");
  if(diagnostic)snapshot.budgetReserve={skipped:"diagnostic-no-execution-intent"};
  return {decisionId,status:blockedNow?"blocked":"selected",selected:selected?{providerId:selected.provider_id,modelId:selected.model_id,exactId:selected.exact_id}:null,engineFallback,diagnostic,blockReasons:blockedNow?blockReasons:[],snapshot,provenance:"runtime",note:diagnostic?"Selección diagnóstica: ninguna reserva creada (sin intención de ejecutar).":"Selección determinista FAMR fase 2; coste desconocido nunca seleccionable; la ejecución sigue requiriendo adaptador autorizado."};
 }catch(e){try{db.exec("ROLLBACK");}catch{}throw e;}
}

function recordAttempt(args:Record<string,unknown>){
 // A7: telemetría vinculada obligatoria (decisión + sesión del ejecutor).
 const {decision,snapshot}=verifyExecutorLinkage(args.decisionId,args.executorSessionId);
 void decision;
 const sel=snapshot.selected as {providerId:string;modelId:string};
 const providerId=sel.providerId, modelId=sel.modelId;
 const errorKind=reqStr(args.errorKind,"errorKind",32);
 if(!ERROR_KINDS.has(errorKind))throw Error("Invalid errorKind");
 const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
 const httpStatus=typeof args.httpStatus==="number"?args.httpStatus:undefined;
 const retryAfter=typeof args.retryAfterSeconds==="number"&&args.retryAfterSeconds>=0?Math.floor(args.retryAfterSeconds):undefined;
 const sideEffects=args.sideEffects===true;
 const scope=typeof args.scope==="string"?args.scope:"model";
 if(!["model","provider","account","connection"].includes(scope))throw Error("Invalid scope");
 const consumption=args.consumption&&typeof args.consumption==="object"?args.consumption:null;
 db.prepare("INSERT INTO router_attempts (decision_id,provider_id,model_id,error_kind,http_status,retry_after_seconds,side_effects,consumption_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
  .run(Number(args.decisionId),providerId,modelId,errorKind,httpStatus??null,retryAfter??null,sideEffects?1:0,consumption?JSON.stringify(consumption):null,at);
 const outcome:{action:string;cooldownUntil?:string;scope?:string;doNotRetry?:boolean}={action:"recorded-only"};
 // A8: alcance real del error.
 const setProviderCooldown=(secs:number)=>{const until=plusSeconds(at,secs);db.prepare("INSERT INTO router_provider_cooldowns (provider_id,scope_key,cooldown_until,reason,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(provider_id,scope_key) DO UPDATE SET cooldown_until=excluded.cooldown_until,reason=excluded.reason,updated_at=excluded.updated_at").run(providerId,scope,until,errorKind,at);return until;};
 const setModelCooldown=(secs:number)=>{const until=plusSeconds(at,secs);db.prepare("UPDATE router_models SET cooldown_until=?, updated_at=? WHERE provider_id=? AND model_id=?").run(until,at,providerId,modelId);return until;};
 if(errorKind==="http_401"||errorKind==="http_403"||errorKind==="http_404"||errorKind==="free_promo_expired"){
  db.prepare("UPDATE router_models SET status='disabled', cooldown_until=NULL, updated_at=? WHERE provider_id=? AND model_id=?").run(at,providerId,modelId);
  outcome.action="model-disabled (reactivación solo CLI humana)";
  if(scope!=="model"){outcome.cooldownUntil=setProviderCooldown(86400);outcome.scope=scope;}
 }else if(errorKind==="price_changed"){
  const until=setModelCooldown(retryAfter??COOLDOWN_DEFAULT.price_changed);
  db.prepare("UPDATE router_models SET cost_class='unknown', cost_input_per_1m=NULL, cost_output_per_1m=NULL WHERE provider_id=? AND model_id=?").run(providerId,modelId);
  outcome.action="cost-unknown+cooldown";outcome.cooldownUntil=until;
 }else if(errorKind==="quota_exhausted"||(errorKind==="http_429"&&scope!=="model")){
  outcome.cooldownUntil=setProviderCooldown(retryAfter??COOLDOWN_DEFAULT[errorKind]??300);
  outcome.action="provider-cooldown";outcome.scope=scope==="model"?"provider":scope;
 }else if(COOLDOWN_DEFAULT[errorKind]!==undefined){
  outcome.cooldownUntil=setModelCooldown(retryAfter??COOLDOWN_DEFAULT[errorKind]);
  outcome.action="cooldown";
 }
 if(sideEffects)outcome.doNotRetry=true;
 return {recorded:true,decisionId:Number(args.decisionId),providerId,modelId,errorKind,scope,consumptionKnown:consumption!==null,consumption:consumption??"unknown (jamás asumido 0)",...outcome,note:sideEffects?"Operación con efectos: NO reejecutar automáticamente.":"Telemetría vinculada a ejecución del runtime.",provenance:"executor-linked"};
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
  if(parts.length<2||parts.length>4||!parts.every(p=>p&&segRe.test(p.split(":")[0]))){skipped++;continue;}
  const providerId=parts[0];const modelId=parts.slice(1).join("/");
  if(!seenP.has(providerId)){seenP.add(providerId);insP.run(providerId,at);providers++;}
  insM.run(providerId,modelId,line,at);models++;
 }
 return {providers,models,skipped};
}

const defs=[
 {name:"catalog_health",description:"Compara referencias de modelos con observaciones guardadas; sin inferencia, sin modificar registro. Incluye alertas y vigencia; provider permite enumerar el catálogo exacto de ese proveedor.",inputSchema:{type:"object",properties:{provider:{type:"string",enum:["opencode-go","opencode","groq","openrouter","nvidia"]}},additionalProperties:false}},
 {name:"catalog_refresh",description:"Consulta catálogo CLI OpenCode y catálogo público OpenRouter; guarda solo observaciones privadas, jamás cambia permisos/asignaciones ni ejecuta inferencia.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"router_status",description:"Estado FAMR fase 2: conteos, reservas vivas, cooldowns por alcance y bloqueos explícitos.",inputSchema:{type:"object",properties:{},additionalProperties:false}},
 {name:"discover_catalog",description:"Registra lo DECLARADO por `opencode models` (o salida inyectada): deshabilitado, coste/cuota desconocidos. No autoriza.",inputSchema:{type:"object",properties:{output:{type:"string",maxLength:200000},at:{type:"string",maxLength:64}},additionalProperties:false}},
 {name:"router_prefs_get",description:"Preferencias FAMR por especialista (lectura). Escritura solo CLI humana.",inputSchema:{type:"object",properties:{agentId:{type:"string",maxLength:64}},additionalProperties:false}},
 {name:"route_select",description:"Selección determinista con reserva transaccional de presupuesto. Coste desconocido jamás seleccionable. No ejecuta inferencia. Con diagnostic=true no crea reserva (solo diagnóstico sin intención de ejecutar).",inputSchema:{type:"object",properties:{threadId:{type:"string",minLength:1,maxLength:128},agentId:{type:"string",minLength:1,maxLength:64},harness:{type:"string",enum:["opencode","claude"]},requiredCapabilities:{type:"object"},budgetTokens:{type:"number",minimum:0},diagnostic:{type:"boolean"},privacyRequired:{type:"string",enum:["local","cloud"]},at:{type:"string",maxLength:64}},required:["threadId","agentId","harness"],additionalProperties:false}},
 {name:"route_record_attempt",description:"SOLO telemetría del ejecutor vinculada (decisionId+executorSessionId de execution_agents). El modelo no puede emitirla.",inputSchema:{type:"object",properties:{decisionId:{type:"number"},executorSessionId:{type:"string",minLength:1,maxLength:200},errorKind:{type:"string",maxLength:32},scope:{type:"string",enum:["model","provider","account","connection"]},httpStatus:{type:"number"},retryAfterSeconds:{type:"number",minimum:0},sideEffects:{type:"boolean"},consumption:{type:"object"},at:{type:"string",maxLength:64}},required:["decisionId","executorSessionId","errorKind"],additionalProperties:false}},
 {name:"route_settle_budget",description:"Liquida la reserva de una decisión con consumo de telemetría vinculada; desconocido jamás = 0.",inputSchema:{type:"object",properties:{decisionId:{type:"number"},executorSessionId:{type:"string",minLength:1,maxLength:200},consumption:{type:"object"},at:{type:"string",maxLength:64}},required:["decisionId","executorSessionId"],additionalProperties:false}},
 {name:"route_recover",description:"Recuperación AUTOMÁTICA por expiración de cooldowns (modelo/proveedor). Reactivar disabled: solo CLI humana (models.py recover-model).",inputSchema:{type:"object",properties:{providerId:{type:"string",maxLength:64},modelId:{type:"string",maxLength:200},at:{type:"string",maxLength:64}},additionalProperties:false}},
 {name:"router_decisions",description:"Decisiones FAMR recientes (snapshot auditable).",inputSchema:{type:"object",properties:{threadId:{type:"string",maxLength:128},limit:{type:"number",minimum:1}},additionalProperties:false}},
];

async function call(name:string,args:Record<string,unknown>):Promise<unknown>{
 if(name==="catalog_health"||name==="catalog_refresh"){
  const provider=args.provider;
  if(Object.keys(args).some(k=>k!=="provider")||(provider!==undefined&&(name!=="catalog_health"||typeof provider!=="string"||!["opencode-go","opencode","groq","openrouter","nvidia"].includes(provider))))throw Error("Unexpected catalog arguments");
  const path=join(dirname(fileURLToPath(import.meta.url)),"..","scripts","models.py");
  const r=await promisify(execFile)("python3",[path,"catalog-health","--state-dir",explicitReal,...(name==="catalog_refresh"?["--refresh"]:[]),...(typeof provider==="string"?["--provider",provider]:[])],{timeout:35000,maxBuffer:2_000_000});
  return JSON.parse(r.stdout);
 }
 if(name==="router_status"){
  if(Object.keys(args).length)throw Error("Unexpected arguments");
  const byStatus=db.prepare("SELECT status,cost_class,COUNT(*) c FROM router_models GROUP BY status,cost_class").all();
  const byKind=db.prepare("SELECT kind,privacy,enabled,COUNT(*) c FROM router_providers GROUP BY kind,privacy,enabled").all();
  const authorized=(db.prepare("SELECT COUNT(*) c FROM router_providers WHERE enabled=1 AND connection_ref IS NOT NULL").get() as {c:number}).c;
  const activeRes=db.prepare("SELECT COALESCE(SUM(max_tokens),0) s, COUNT(*) c FROM router_budget_reservations WHERE state='reserved'").get() as {s:number;c:number};
  const provCd=db.prepare("SELECT provider_id,scope_key,cooldown_until FROM router_provider_cooldowns").all();
  return {stateDir:explicitReal,stateSource:_nativeState.source,providers:byKind,modelsByStatus:byStatus,authorizedProviders:Number(authorized),budget:{activeReservations:Number(activeRes.c),activeReservedTokens:Number(activeRes.s)},providerCooldowns:provCd,policies:Object.keys(POLICY_KINDS),chains:{opencode:CHAIN,claude:["subscription(opencode-go)","free(openrouter)","free(groq)","other"]},rankingDefault:"provider-first",blocked:{claudeAdapter:"implemented-gated (gateway+credencial+sandbox obligatorios)",gatewayAnthropicLocal:"implemented",grants:"blocked (sin callback humano→hook)",sandboxBwrap:"implemented for delegate/audit Claude routes (bwrap); loopback-only is NOT network isolation"},catalogIsNotAvailability:true,costUnknownNeverSelected:true,provenance:"runtime"};
 }
 if(name==="discover_catalog"){
  let output=typeof args.output==="string"?args.output:undefined;
  if(output===undefined){
   const run=promisify(execFile);
   try{const r=await run("opencode",["models"],{timeout:30000,maxBuffer:2_000_000});output=r.stdout;}
   catch{throw Error("`opencode models` no disponible/falló; en pruebas inyecta output de fixture.");}
  }
  if(output.length>200000)throw Error("Catalog output too large");
  return {...parseCatalog(output),note:"Catálogo DECLARADO: coste/cuota desconocidos (nunca seleccionables); proveedores deshabilitados hasta autorización humana.",provenance:"runtime"};
 }
 if(name==="router_prefs_get"){
  const agentId=args.agentId?reqStr(args.agentId,"agentId",64):undefined;
  if(agentId&&!SPECIALISTS.has(agentId))throw Error("Unknown specialist");
  const rows=db.prepare(agentId?"SELECT agent_id,payload_json,updated_at FROM router_agent_prefs WHERE agent_id=? ORDER BY agent_id":"SELECT agent_id,payload_json,updated_at FROM router_agent_prefs ORDER BY agent_id").all(...(agentId?[agentId]:[])) as Array<{agent_id:string;payload_json:string;updated_at:string}>;
  return {prefs:rows.map(r=>({agentId:r.agent_id,...JSON.parse(r.payload_json),updatedAt:r.updated_at})),defaults:{providerPolicy:"subscription+free",allowEngineChange:false,allowProviderChange:true,privacyRequired:"cloud",ranking:"provider-first"},provenance:"runtime"};
 }
 if(name==="route_select")return selectRoute(args);
 if(name==="route_record_attempt")return recordAttempt(args);
 if(name==="route_settle_budget"){
  const {decision}=verifyExecutorLinkage(args.decisionId,args.executorSessionId);void decision;
  const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
  const consumption=args.consumption&&typeof args.consumption==="object"?args.consumption:null;
  const row=db.prepare("SELECT state FROM router_budget_reservations WHERE decision_id=?").get(Number(args.decisionId)) as {state:string}|undefined;
  if(!row)throw Error("Sin reserva para esta decisión.");
  if(row.state!=="reserved")throw Error(`Reserva ya liquidada (${row.state}); no se liquida dos veces.`);
  db.prepare("UPDATE router_budget_reservations SET state=?, consumption_json=?, settled_at=? WHERE decision_id=?").run(consumption?"settled":"settled_unknown",consumption?JSON.stringify(consumption):null,at,Number(args.decisionId));
  return {settled:true,state:consumption?"settled":"settled_unknown",consumption:consumption??"unknown (jamás asumido 0)",provenance:"executor-linked"};
 }
 if(name==="route_recover"){
  if(args.manualReenable===true)throw Error("Reactivación administrativa SOLO por CLI humana: models.py recover-model --reason … (un reason por MCP no es autorización).");
  const at=nowOf(args.at?reqStr(args.at,"at",64):undefined);
  const where:string[]=[],params:unknown[]=[];
  if(args.providerId){where.push("provider_id=?");params.push(reqStr(args.providerId,"providerId",64));}
  if(args.modelId){where.push("model_id=?");params.push(reqStr(args.modelId,"modelId",200));}
  const cond=where.length?(" AND "+where.join(" AND ")):"";
  const clear=db.prepare(`UPDATE router_models SET cooldown_until=NULL, updated_at=? WHERE cooldown_until IS NOT NULL AND cooldown_until<=?${cond}`).run(at,at,...params);
  const pcond=where.length?`WHERE cooldown_until<=? AND provider_id IN (${params.map(()=>"?").join(",")})`:"WHERE cooldown_until<=?";
  const pparams=args.providerId?[at,...params.filter((_,i)=>i===0)]:[at];
  const pclear=db.prepare(`DELETE FROM router_provider_cooldowns ${pcond}`).run(...pparams);
  return {cooldownsCleared:Number(clear.changes),providerCooldownsCleared:Number(pclear.changes),at,provenance:"runtime",note:"Solo expiraciones automáticas. Disabled ⇒ models.py recover-model (canal humano)."};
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
 if(m.method==="initialize")reply({protocolVersion:m.params?.protocolVersion??"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"factory-router",version:"0.2.0"}});
 else if(m.method==="ping")reply({});
 else if(m.method==="tools/list")reply({tools:defs});
 else if(m.method==="tools/call"){try{reply({isError:false,content:[{type:"text",text:JSON.stringify(await call(m.params?.name,m.params?.arguments??{}))}]});}catch(e){reply({isError:true,content:[{type:"text",text:e instanceof Error?e.message:"Rejected"}]});}}
 else send({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Method not found"}});
}
