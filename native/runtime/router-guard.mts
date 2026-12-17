import {dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {createHash,randomBytes} from "node:crypto";
import {evaluateEligibility,mergeCaps,parseJsonObj,publicCatalogVetoes,sessionMode,type ModelRow,type ProviderRow} from "./router-select.mjs";

// Guardia FAMR compartida (fase 3, A1/A2/A3) — FAIL-CLOSED:
// · Error de apertura/lectura/corrupción/esquema ⇒ BLOQUEADO (jamás
//   allowed:true por accidente).
// · Sin registro FAMR (tablas router_* ausentes) ⇒ solo pasa si el
//   operador autorizó expresamente FACTORY_ROUTER_ALLOW_LEGACY=1 en el
//   entorno del proceso ejecutor; si no, bloqueado.
// · Con registro: evalúa el modelo EXACTO con el MISMO núcleo que el
//   selector (router-select.mts): proveedor autorizado, modelo registrado,
//   coste no desconocido y verificado, cuota/estado/cooldowns,
//   compatibilidad de harness, capacidades, privacidad, política y ancla.
//   Un candidato que el selector bloquearía jamás se ejecuta aquí.
export interface GuardInput{dbPath:string;threadId:string;agentId:string;engine:string;exactModelId:string;record?:boolean;provenance?:string;requireTools?:boolean}
export interface GuardResult{allowed:boolean;reason?:string;decisionId?:number|null;hasPref:boolean;legacy?:boolean;prefMaxTokensPerRun?:number|null}
const GUARD_DDL=`CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);`;
function openDb(path:string):DatabaseSync{
 const db=new DatabaseSync(path);
 db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
 return db;
}
function hasTable(db:DatabaseSync,name:string):boolean{return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);}
function legacyAllowed():boolean{return sessionMode()==="inherit"&&process.env.FACTORY_ROUTER_ALLOW_LEGACY==="1";}
export function routerGuard(input:GuardInput):GuardResult{
 let db:DatabaseSync;
 try{db=openDb(input.dbPath);}catch(e){return {allowed:false,reason:`FAMR: BD del router inaccesible (${String(e).slice(0,120)}); fail-closed`,hasPref:false};}
 try{
  const integrity=db.prepare("PRAGMA quick_check").get() as Record<string,unknown>|undefined;
  if(String(Object.values(integrity??{})[0]??"")!=="ok")return {allowed:false,reason:"FAMR: quick_check de la BD del router no es ok; fail-closed",hasPref:false};
  const registryPresent=hasTable(db,"router_providers")&&hasTable(db,"router_models")&&hasTable(db,"router_agent_prefs");
  if(!registryPresent){
   if(legacyAllowed())return {allowed:true,hasPref:false,legacy:true};
   return {allowed:false,reason:"FAMR: registro FAMR ausente y modo legacy no autorizado expresamente (FACTORY_ROUTER_ALLOW_LEGACY=1 lo concede el operador); fail-closed",hasPref:false};
  }
  // Esquema mínimo legible (columnas esperadas): si falta, fail-closed.
  const modelCols=new Set((db.prepare("PRAGMA table_info(router_models)").all() as Array<{name:string}>).map(c=>c.name));
  for(const col of ["provider_id","model_id","exact_id","cost_class","quota_kind","status","cooldown_until"])if(!modelCols.has(col))return {allowed:false,reason:`FAMR: esquema router_models inesperado (falta ${col}); fail-closed`,hasPref:false};
  db.exec(GUARD_DDL);
  const prefRow=db.prepare("SELECT payload_json FROM router_agent_prefs WHERE agent_id=?").get(input.agentId) as {payload_json:string}|undefined;
  const pref=prefRow?parseJsonObj(prefRow.payload_json):{};
  const hasPref=!!prefRow;
  const providers=new Map<string,ProviderRow>((db.prepare("SELECT provider_id,harness,kind,privacy,connection_ref,enabled FROM router_providers").all() as ProviderRow[]).map(p=>[p.provider_id,p]));
  const providerId=input.exactModelId.split("/")[0];
  const modelId=input.exactModelId.includes("/")?input.exactModelId.slice(providerId.length+1):input.exactModelId;
  const model=db.prepare("SELECT provider_id,model_id,exact_id,capabilities_json,eligibility_json,cost_class,quota_kind,status,cooldown_until,cost_input_per_1m,cost_output_per_1m FROM router_models WHERE provider_id=? AND model_id=?").get(providerId,modelId) as ModelRow|undefined;
  const policy=typeof pref.providerPolicy==="string"?pref.providerPolicy:"subscription+free";
  const prefBudget=(pref.budget&&typeof pref.budget==="object"?pref.budget:{}) as Record<string,unknown>;
  const providerCooldowns=new Set(((db.prepare("SELECT provider_id FROM router_provider_cooldowns WHERE cooldown_until>?").all(new Date().toISOString()) as Array<{provider_id:string}>)).map(r=>r.provider_id));
  // Ancla si allowProviderChange=false (misma regla que el selector).
  let anchorProvider:string|null=null;
  const preferred=Array.isArray(pref.preferredModels)?pref.preferredModels.filter(x=>typeof x==="string") as string[]:[];
  if(hasPref&&pref.allowProviderChange===false){
   anchorProvider=preferred.length?preferred[0].split("/")[0]:[...providers.values()].filter(p=>p.enabled&&p.connection_ref&&(p.harness===input.engine||p.harness==="any")).sort((a,b)=>a.provider_id.localeCompare(b.provider_id))[0]?.provider_id??null;
  }
  const eligibleHarness=typeof pref.preferredEngine==="string"?pref.preferredEngine:input.engine;
  let reason:string|undefined;
  if(!model)reason=`FAMR: modelo exacto ${input.exactModelId} no registrado en el registro FAMR`;
  else{
   const requiredCaps=hasPref?mergeCaps((pref.minCapabilities&&typeof pref.minCapabilities==="object"?pref.minCapabilities:{}) as Record<string,unknown>,input.requireTools?{tools:true}:{}):(input.requireTools?{tools:true}:{});
   const privacyRequired=hasPref&&pref.privacyRequired==="local"?"local":"cloud";
   const rawCls=pref.dataClassification;
   const dataClassification=rawCls==="internal"||rawCls==="confidential"||rawCls==="public"?rawCls:"public";
   if(rawCls!==undefined&&rawCls!=="internal"&&rawCls!=="confidential"&&rawCls!=="public")reason=`FAMR: dataClassification persistida inválida (${String(rawCls).slice(0,40)})`;
   const r=reason?{ok:false as const,reason:"invalid-data-classification"}:evaluateEligibility(model,{providers,providerCooldowns,catalogVetoes:publicCatalogVetoes(dirname(dirname(input.dbPath)),[model],new Date().toISOString()),at:new Date().toISOString(),harness:eligibleHarness,privacyRequired:privacyRequired as "local"|"cloud",requiredCapabilities:requiredCaps,policy,anchorProvider,dataClassification});
   if(!r.ok)reason=`FAMR: ${r.reason} (${input.exactModelId})`;
   if(!reason&&eligibleHarness!==input.engine)reason=`FAMR: preferredEngine persistido (${eligibleHarness}) ≠ motor solicitado (${input.engine})`;
  }
  let decisionId:number|null=null;
  if(input.record!==false){
   const snapshot={version:2,at:new Date().toISOString(),agentId:input.agentId,harness:input.engine,exactModelId:input.exactModelId,policy,sessionMode:sessionMode(),provenance:input.provenance??"executor-runtime",selected:reason?null:{providerId,modelId,exactId:input.exactModelId},blockedReason:reason??null};
   const info=db.prepare("INSERT INTO router_decisions (thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(input.threadId,input.agentId,input.engine,policy,reason?null:providerId,reason?null:modelId,0,JSON.stringify(snapshot),snapshot.at);
   decisionId=Number(info.lastInsertRowid);
  }
  return reason?{allowed:false,reason,decisionId,hasPref,prefMaxTokensPerRun:typeof prefBudget.maxTokensPerRun==="number"?prefBudget.maxTokensPerRun:null}:{allowed:true,decisionId,hasPref,prefMaxTokensPerRun:typeof prefBudget.maxTokensPerRun==="number"?prefBudget.maxTokensPerRun:null};
 }catch(e){
  return {allowed:false,reason:`FAMR: estado del router ilegible (${String(e).slice(0,120)}); fail-closed`,hasPref:false};
 }finally{db.close();}
}
/** A3: reserva acumulativa atómica. Devuelve false si excede el límite o la decisión ya tenía reserva. */
export function routerReserve(dbPath:string,decisionId:number,threadId:string,agentId:string,maxTokens:number,limitTokens?:number|null):boolean{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return false;}
 try{
  db.exec(GUARD_DDL);
  db.exec("BEGIN IMMEDIATE");
  const existing=db.prepare("SELECT decision_id FROM router_budget_reservations WHERE decision_id=?").get(decisionId);
  if(existing){db.exec("ROLLBACK");return false;}
  // C: un presupuesto cero significa CERO (jamás "sin límite"); importes
  // inválidos (negativos/no finitos) se rechazan siempre.
  if(typeof maxTokens!=="number"||!Number.isFinite(maxTokens)||maxTokens<=0){db.exec("ROLLBACK");return false;}
  if(limitTokens!==undefined&&limitTokens!==null&&(typeof limitTokens!=="number"||!Number.isFinite(limitTokens)||limitTokens<0)){db.exec("ROLLBACK");return false;}
  const limit=typeof limitTokens==="number"?limitTokens:null;
  if(limit===0){db.exec("ROLLBACK");return false;} // cero = cero: ninguna reserva positiva cabe
  if(limit!==null){
   const rows=db.prepare("SELECT max_tokens,state,consumption_json FROM router_budget_reservations WHERE thread_id=? AND agent_id=? AND state IN ('reserved','settled','settled_unknown')").all(threadId,agentId) as Array<{max_tokens:number;state:string;consumption_json:string|null}>;
   let used=0;
   for(const r of rows){
    if(r.state==="settled"){try{
     const c=JSON.parse(r.consumption_json||"{}") as {inputTokens?:unknown;outputTokens?:unknown;input?:unknown;output?:unknown;cacheReadTokens?:unknown;cacheCreationTokens?:unknown};
     const i=c.inputTokens??c.input,o=c.outputTokens??c.output;
     // Misión III §3: la caché de tipo Anthropic (cache_read/creation_*) es
     // ADICIONAL a input_tokens (no subconjunto como en OpenAI, cuyos campos
     // de caché no se extraen aquí): cuenta en el presupuesto acumulado.
     const cr=c.cacheReadTokens,cc=c.cacheCreationTokens;
     const cacheOk=(cr===undefined||(typeof cr==="number"&&Number.isSafeInteger(cr)&&cr>=0))&&(cc===undefined||(typeof cc==="number"&&Number.isSafeInteger(cc)&&cc>=0));
     used+=cacheOk&&typeof i==="number"&&typeof o==="number"&&Number.isSafeInteger(i)&&Number.isSafeInteger(o)&&i>=0&&o>=0&&Number.isSafeInteger(i+o)?i+o+(typeof cr==="number"?cr:0)+(typeof cc==="number"?cc:0):Number(r.max_tokens);
    }catch{used+=Number(r.max_tokens);}}
    else used+=Number(r.max_tokens); // reserved y settled_unknown conservan su máximo (conservador)
   }
   if(used+maxTokens>limit){db.exec("ROLLBACK");return false;}
  }
  db.prepare("INSERT INTO router_budget_reservations (decision_id,thread_id,agent_id,max_tokens,state,created_at) VALUES (?,?,?,?,'reserved',?)").run(decisionId,threadId,agentId,Math.floor(maxTokens),new Date().toISOString());
  db.exec("COMMIT");return true;
 }catch{try{db.exec("ROLLBACK");}catch{}return false;}finally{db.close();}
}
/** Orden de contingencia por defecto (§2): OpenCode Go → OpenCode Free →
 *  otros proveedores gratuitos autorizados → local → suscripción resto → otros. */
export function providerGroupOrder(providerId:string,kind:string):number{
 if(providerId==="opencode-go"||providerId==="opencode-go-claude")return 0; // Go vía OpenCode (0) y Go vía Anthropic de Claude Code (0): misma suscripción, dos protocolos oficiales.
 if(providerId==="opencode")return 1;
 if(kind==="free")return 2;
 if(kind==="local")return 3;
 if(kind==="subscription")return 4;
 return 5;
}
/**
 * Candidatos autorizables para un especialista: semilla (snapshot/asignación)
 * + preferredModels persistidos + modelos registrados del harness, ordenados
 * según providerGroupOrder (o semilla primero en modo "seed-first" [audit]).
 * La elegibilidad fina la decide routerGuard por candidato: esta lista solo
 * ordena; jamás autoriza por sí misma. Sin registro ⇒ solo la semilla.
 */
export function listFamrCandidates(dbPath:string,agentId:string,engine:string,seedExactId:string,mode:"group"|"seed-first"="group"):string[]{
 let pool=[seedExactId];
 try{
  const db=openDb(dbPath);
  try{
   const prefRow=db.prepare("SELECT payload_json FROM router_agent_prefs WHERE agent_id=?").get(agentId) as {payload_json:string}|undefined;
   let preferred:string[]=[];
   if(prefRow){const pref=JSON.parse(prefRow.payload_json) as {preferredModels?:unknown};if(Array.isArray(pref.preferredModels))preferred=pref.preferredModels.filter(x=>typeof x==="string") as string[];}
   const providers=new Map<string,ProviderRow>((db.prepare("SELECT provider_id,harness,kind,privacy,connection_ref,enabled FROM router_providers").all() as ProviderRow[]).map(p=>[p.provider_id,p]));
   const kinds=new Map<string,string>([...providers.values()].map(p=>[p.provider_id,p.kind]));
   const rows=db.prepare("SELECT exact_id,provider_id FROM router_models").all() as Array<{exact_id:string;provider_id:string}>;
   const registered=rows.filter(r=>{const pv=providers.get(r.provider_id);return pv&&(pv.harness===engine||pv.harness==="any");}).map(r=>r.exact_id);
   const all=[seedExactId,...preferred,...registered];
   pool=[...new Set(all)];
   const groupOf=(exact:string)=>providerGroupOrder(exact.split("/")[0],kinds.get(exact.split("/")[0])??"other");
   pool.sort((a,b)=>{
    if(mode==="seed-first"){const sa=a===seedExactId?0:1,sb=b===seedExactId?0:1;if(sa!==sb)return sa-sb;}
    const ga=groupOf(a),gb=groupOf(b);if(ga!==gb)return ga-gb;
    const pa=preferred.indexOf(a),pb=preferred.indexOf(b);
    const ia=pa===-1?999:pa,ib=pb===-1?999:pb;if(ia!==ib)return ia-ib;
    return a.localeCompare(b);
   });
  }finally{db.close();}
 }catch{/* sin registro legible: solo semilla; routerGuard decidirá fail-closed/legacy */}
 return pool;
}
/** Credenciales efímeras de ejecución del gateway (Fase B): el ejecutor
 * emite UNA por invocación, vinculada a agente+run+thread; solo el SHA-256
 * vive en BD. El token viaja únicamente al proceso hijo (env), jamás a
 * logs, SQLite (en claro), argumentos ni eventos. Revocación inmediata al
 * terminar; TTL corto como segunda barrera. */
export interface GatewayCredentialIssued{token:string;prefix:string;expiresAt:string}
const GW_CRED_DDL=`CREATE TABLE IF NOT EXISTS gateway_credentials (token_hash TEXT PRIMARY KEY, token_prefix TEXT NOT NULL, agent_id TEXT NOT NULL, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, policy_json TEXT);`;
function ensureGwCredPolicyColumn(db:DatabaseSync):void{
 db.exec(GW_CRED_DDL);
 const cols=(db.prepare("PRAGMA table_info(gateway_credentials)").all() as Array<{name:string}>).map(c=>c.name);
 if(!cols.includes("policy_json"))db.exec("ALTER TABLE gateway_credentials ADD COLUMN policy_json TEXT");
}
/** Fase I §I.3: política vinculante de la credencial efímera. El ~/gateway
 * aplica el mínimo entre esta política y el pref persistido por petición. */
export interface GatewayCredentialPolicyInput{maxTokens?:number;allowedModels?:string[];dataClassification?:"public"|"internal"|"confidential";privacyPolicy?:"local"|"cloud";modality?:string}
function sanitizeCredentialPolicy(p:GatewayCredentialPolicyInput|undefined):Record<string,unknown>|null{
 if(!p)return null;
 // Misión III §3: política incompleta = inválida. En la ruta productiva una
 // política presente DEBE fijar techo (maxTokens) y conjunto (allowedModels);
 // {} o parciales no se emiten jamás como "sin restricción".
 if(p.maxTokens===undefined||!Number.isSafeInteger(p.maxTokens)||p.maxTokens<0)return null;
 if(!Array.isArray(p.allowedModels)||!p.allowedModels.length||p.allowedModels.some(m=>typeof m!=="string"||!m||m.length>200))return null;
 const out:Record<string,unknown>={};
 out.maxTokens=p.maxTokens;
 out.allowedModels=[...new Set(p.allowedModels)];
 if(p.dataClassification!==undefined){if(!["public","internal","confidential"].includes(p.dataClassification))return null;out.dataClassification=p.dataClassification;}
 if(p.privacyPolicy!==undefined){if(p.privacyPolicy!=="local"&&p.privacyPolicy!=="cloud")return null;out.privacyPolicy=p.privacyPolicy;}
 if(p.modality!==undefined){if(typeof p.modality!=="string"||!/^[a-z0-9-]{1,32}$/.test(p.modality))return null;out.modality=p.modality;}
 return out;
}
export function issueGatewayCredential(dbPath:string,input:{agentId:string;runId:string;threadId:string;ttlMs:number;policy?:GatewayCredentialPolicyInput}):GatewayCredentialIssued|null{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return null;}
 try{
  ensureGwCredPolicyColumn(db);
  if(!input.agentId||!input.runId||!input.threadId||!Number.isSafeInteger(input.ttlMs)||input.ttlMs<=0)return null;
  const mode=sessionMode();
  if(mode===null||(mode!=="inherit"&&!input.policy))return null;
  const policy=sanitizeCredentialPolicy(input.policy);
  if(input.policy&&!policy)return null;
  if(policy&&mode!=="inherit")policy.sessionMode=mode; // política inválida ⇒ no emitir (fail-closed)
  const token="fgw_"+randomBytes(32).toString("base64url");
  const hash=createHash("sha256").update(token).digest("hex");
  const now=new Date();const expiresAt=new Date(now.getTime()+input.ttlMs).toISOString();
  db.prepare("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked,policy_json) VALUES (?,?,?,?,?,?,?,0,?)")
   .run(hash,hash.slice(0,12),input.agentId,input.runId,input.threadId,now.toISOString(),expiresAt,policy?JSON.stringify(policy):null);
  return {token,prefix:hash.slice(0,12),expiresAt};
 }catch{return null;}finally{db.close();}
}
export function revokeGatewayCredential(dbPath:string,prefix:string,reason="revoked-by-executor"):void{
 if(!prefix)return;
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{
  ensureGwCredPolicyColumn(db);
  // La revocación se REGISTRA (motivo en policy_json_.revocation si la hay);
  // jamás se oculta: el gateway rechaza toda credencial revoked=1.
  const row=db.prepare("SELECT revoked,policy_json FROM gateway_credentials WHERE token_prefix=?").get(prefix) as {revoked:number;policy_json:string|null}|undefined;
  if(row&&row.revoked!==undefined){
   let pol:Record<string,unknown>={};
   try{pol=row.policy_json?JSON.parse(row.policy_json) as Record<string,unknown>:{};}catch{pol={policyCorrupt:true};}
   pol.revocation={reason:String(reason).slice(0,80),at:new Date().toISOString()};
   db.prepare("UPDATE gateway_credentials SET revoked=1,policy_json=? WHERE token_prefix=? AND revoked=0").run(JSON.stringify(pol),prefix);
  }
 }catch{}finally{db.close();}
}
/** Revoca TODAS las credenciales vivas de un run (p. ej. cierre de la
 * ejecución de identidad de auditoría): ninguna invocación queda huérfana. */
export function revokeGatewayCredentialsForRun(dbPath:string,runId:string,reason="run-closed"):number{
 if(!runId)return 0;
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return 0;}
 try{
  ensureGwCredPolicyColumn(db);
  const rows=db.prepare("SELECT token_prefix,policy_json FROM gateway_credentials WHERE run_id=? AND revoked=0").all(runId) as Array<{token_prefix:string;policy_json:string|null}>;
  for(const r of rows){
   let pol:Record<string,unknown>={};
   try{pol=r.policy_json?JSON.parse(r.policy_json) as Record<string,unknown>:{};}catch{pol={policyCorrupt:true};}
   pol.revocation={reason:String(reason).slice(0,80),at:new Date().toISOString()};
   db.prepare("UPDATE gateway_credentials SET revoked=1,policy_json=? WHERE token_prefix=?").run(JSON.stringify(pol),r.token_prefix);
  }
  return rows.length;
 }catch{return 0;}finally{db.close();}
}
/** Fase I §I.2: reconciliación AUTORITATIVA del consumo de una invocación
 * contra las reservas del gateway unidas a su credencial (incluye peticiones
 * auxiliares del CLI). known=false si hay ≥1 settled_unknown/reserved o si
 * no hubo requests. Jamás interpreta ceros técnicos del cliente como consumo. */
export interface GatewayCredentialUsage{requests:number;known:boolean;inputTokens:number;outputTokens:number;cacheReadTokens:number;cacheCreationTokens:number;unknownRequests:number}
export function gatewayCredentialUsage(dbPath:string,prefix:string):GatewayCredentialUsage|null{
 if(!prefix)return null;
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return null;}
 try{
  db.exec(GUARD_DDL);
  const rows=db.prepare("SELECT r.state,r.consumption_json FROM router_budget_reservations r JOIN router_decisions d ON d.id=r.decision_id WHERE json_extract(d.snapshot_json,'$.identity.credentialPrefix')=?").all(prefix) as Array<{state:string;consumption_json:string|null}>;
  if(!rows.length)return {requests:0,known:false,inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheCreationTokens:0,unknownRequests:0};
  let known=true,inputTokens=0,outputTokens=0,cacheReadTokens=0,cacheCreationTokens=0,unknownRequests=0;
  for(const r of rows){
   if(r.state!=="settled"){known=false;unknownRequests++;continue;}
   try{
    const c=JSON.parse(r.consumption_json||"{}") as Record<string,unknown>;
    const i=c.inputTokens,o=c.outputTokens;
    if(typeof i!=="number"||typeof o!=="number"||!Number.isSafeInteger(i)||!Number.isSafeInteger(o)||i<0||o<0){known=false;unknownRequests++;continue;}
    inputTokens+=i;outputTokens+=o;
    if(typeof c.cacheReadTokens==="number"&&Number.isSafeInteger(c.cacheReadTokens))cacheReadTokens+=c.cacheReadTokens as number;
    if(typeof c.cacheCreationTokens==="number"&&Number.isSafeInteger(c.cacheCreationTokens))cacheCreationTokens+=c.cacheCreationTokens as number;
   }catch{known=false;unknownRequests++;}
  }
  return {requests:rows.length,known,inputTokens,outputTokens,cacheReadTokens,cacheCreationTokens,unknownRequests};
 }catch{return null;}finally{db.close();}
}
/** Cierre técnico RC6 §1: enlace AUTÉNTICO invocación↔decisión para el modo
 * gateway Claude. El guard de auditoría corre con record:false (no genera
 * decisión propia): la decisión válida es la que el GATEWAY creó para la
 * credencial efímera de esta invocación, con su reserva y su intento
 * exitoso. Preferencia: reserva settled + intento success cuyo modelo
 * observado normaliza al exacto autorizado; si no, la última decisión con
 * reserva de la credencial; sin reservas, null (jamás inventar el enlace). */
export function gatewayCredentialDecisionLink(dbPath:string,prefix:string,exactModelId:string):number|null{
 if(!prefix||!exactModelId)return null;
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return null;}
 try{
  db.exec(GUARD_DDL);
  const rows=db.prepare("SELECT d.id AS decision_id,r.state AS state FROM router_decisions d JOIN router_budget_reservations r ON r.decision_id=d.id WHERE json_extract(d.snapshot_json,'$.identity.credentialPrefix')=? ORDER BY d.id DESC").all(prefix) as Array<{decision_id:number;state:string}>;
  if(!rows.length)return null;
  const slash=exactModelId.indexOf("/");
  const exactModel=slash>0?exactModelId.slice(slash+1):exactModelId;
  const matches=(obs:unknown):boolean=>typeof obs==="string"&&!!obs&&(obs===exactModelId||obs===exactModel);
  const successObserved=(decisionId:number):string[]=>{
   try{
    const ars=db.prepare("SELECT consumption_json FROM router_attempts WHERE decision_id=? AND error_kind='success'").all(decisionId) as Array<{consumption_json:string|null}>;
    const out:string[]=[];
    for(const a of ars){try{const c=JSON.parse(a.consumption_json||"{}") as Record<string,unknown>;if(typeof c.observedModel==="string")out.push(c.observedModel);if(Array.isArray(c.observedModels))for(const o of c.observedModels)if(typeof o==="string")out.push(o);}catch{}}
    return out;
   }catch{return [];}
  };
  for(const r of rows){if(r.state==="settled"&&successObserved(r.decision_id).some(matches))return r.decision_id;}
  for(const r of rows){if(r.state==="settled")return r.decision_id;}
  return rows[0].decision_id;
 }catch{return null;}finally{db.close();}
}
/** Cooldown de proveedor persistido (p. ej. 429 del ejecutor): la cuota es compartida. */
export function setProviderCooldown(dbPath:string,providerId:string,seconds:number,reason:string):void{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{
  db.exec(GUARD_DDL);
  const until=new Date(Date.now()+Math.max(1,Math.floor(seconds))*1000).toISOString();
  db.prepare("INSERT INTO router_provider_cooldowns (provider_id,scope_key,cooldown_until,reason,updated_at) VALUES (?,'provider',?,?,?) ON CONFLICT(provider_id,scope_key) DO UPDATE SET cooldown_until=excluded.cooldown_until,reason=excluded.reason,updated_at=excluded.updated_at").run(providerId,until,String(reason).slice(0,120),new Date().toISOString());
 }catch{}finally{db.close();}
}
/**
 * Libera una reserva SIN liquidar (DELETE solo si sigue 'reserved'). Uso
 * exclusivamente para fallos probados localmente ANTES del prompt (sin
 * efectos de inferencia posibles): la reserva jamás llegó a representar
 * consumo potencial. Jamás usar tras enviar un prompt (ahí settled_unknown).
 */
export function routerRelease(dbPath:string,decisionId:number):void{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{db.exec(GUARD_DDL);db.prepare("DELETE FROM router_budget_reservations WHERE decision_id=? AND state='reserved'").run(decisionId);}catch{}finally{db.close();}
}
export function routerSettle(dbPath:string,decisionId:number,consumption:{inputTokens?:number;outputTokens?:number;cacheReadTokens?:number;cacheWriteTokens?:number}|null):void{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{
  db.exec(GUARD_DDL);
  const i=consumption?.inputTokens,o=consumption?.outputTokens;
  const known=typeof i==="number"&&typeof o==="number"&&Number.isSafeInteger(i)&&Number.isSafeInteger(o)&&i>=0&&o>=0&&Number.isSafeInteger(i+o);
  db.prepare("UPDATE router_budget_reservations SET state=?, consumption_json=?, settled_at=? WHERE decision_id=? AND state='reserved'")
   .run(known?"settled":"settled_unknown",known?JSON.stringify(consumption):null,new Date().toISOString(),decisionId);
 }finally{db.close();}
}
