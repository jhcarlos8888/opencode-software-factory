import {DatabaseSync} from "node:sqlite";
import {createHash,randomBytes} from "node:crypto";
import {evaluateEligibility,mergeCaps,parseJsonObj,type ModelRow,type ProviderRow} from "./router-select.mjs";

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
export interface GuardInput{dbPath:string;threadId:string;agentId:string;engine:string;exactModelId:string;record?:boolean;provenance?:string}
export interface GuardResult{allowed:boolean;reason?:string;decisionId?:number|null;hasPref:boolean;legacy?:boolean;prefMaxTokensPerRun?:number|null}
const GUARD_DDL=`CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);`;
function openDb(path:string):DatabaseSync{
 const db=new DatabaseSync(path);
 db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
 return db;
}
function hasTable(db:DatabaseSync,name:string):boolean{return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);}
function legacyAllowed():boolean{return process.env.FACTORY_ROUTER_ALLOW_LEGACY==="1";}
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
   const requiredCaps=hasPref?mergeCaps((pref.minCapabilities&&typeof pref.minCapabilities==="object"?pref.minCapabilities:{}) as Record<string,unknown>,{}):{};
   const privacyRequired=hasPref&&pref.privacyRequired==="local"?"local":"cloud";
   const rawCls=pref.dataClassification;
   const dataClassification=rawCls==="internal"||rawCls==="confidential"||rawCls==="public"?rawCls:"public";
   if(rawCls!==undefined&&rawCls!=="internal"&&rawCls!=="confidential"&&rawCls!=="public")reason=`FAMR: dataClassification persistida inválida (${String(rawCls).slice(0,40)})`;
   const r=reason?{ok:false as const,reason:"invalid-data-classification"}:evaluateEligibility(model,{providers,providerCooldowns,at:new Date().toISOString(),harness:eligibleHarness,privacyRequired:privacyRequired as "local"|"cloud",requiredCapabilities:requiredCaps,policy,anchorProvider,dataClassification});
   if(!r.ok)reason=`FAMR: ${r.reason} (${input.exactModelId})`;
   if(!reason&&eligibleHarness!==input.engine)reason=`FAMR: preferredEngine persistido (${eligibleHarness}) ≠ motor solicitado (${input.engine})`;
  }
  let decisionId:number|null=null;
  if(input.record!==false){
   const snapshot={version:2,at:new Date().toISOString(),agentId:input.agentId,harness:input.engine,exactModelId:input.exactModelId,policy,provenance:input.provenance??"executor-runtime",selected:reason?null:{providerId,modelId,exactId:input.exactModelId},blockedReason:reason??null};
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
     const c=JSON.parse(r.consumption_json||"{}") as {inputTokens?:unknown;outputTokens?:unknown;input?:unknown;output?:unknown};
     const i=c.inputTokens??c.input,o=c.outputTokens??c.output;
     used+=typeof i==="number"&&typeof o==="number"&&Number.isSafeInteger(i)&&Number.isSafeInteger(o)&&i>=0&&o>=0&&Number.isSafeInteger(i+o)?i+o:Number(r.max_tokens);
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
 if(providerId==="opencode-go")return 0;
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
const GW_CRED_DDL=`CREATE TABLE IF NOT EXISTS gateway_credentials (token_hash TEXT PRIMARY KEY, token_prefix TEXT NOT NULL, agent_id TEXT NOT NULL, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);`;
export function issueGatewayCredential(dbPath:string,input:{agentId:string;runId:string;threadId:string;ttlMs:number}):GatewayCredentialIssued|null{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return null;}
 try{
  db.exec(GW_CRED_DDL);
  if(!input.agentId||!input.runId||!input.threadId||!Number.isSafeInteger(input.ttlMs)||input.ttlMs<=0)return null;
  const token="fgw_"+randomBytes(32).toString("base64url");
  const hash=createHash("sha256").update(token).digest("hex");
  const now=new Date();const expiresAt=new Date(now.getTime()+input.ttlMs).toISOString();
  db.prepare("INSERT INTO gateway_credentials (token_hash,token_prefix,agent_id,run_id,thread_id,created_at,expires_at,revoked) VALUES (?,?,?,?,?,?,?,0)")
   .run(hash,hash.slice(0,12),input.agentId,input.runId,input.threadId,now.toISOString(),expiresAt);
  return {token,prefix:hash.slice(0,12),expiresAt};
 }catch{return null;}finally{db.close();}
}
export function revokeGatewayCredential(dbPath:string,prefix:string):void{
 if(!prefix)return;
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{db.exec(GW_CRED_DDL);db.prepare("UPDATE gateway_credentials SET revoked=1 WHERE token_prefix=? AND revoked=0").run(prefix);}catch{}finally{db.close();}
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
export function routerSettle(dbPath:string,decisionId:number,consumption:{inputTokens?:number;outputTokens?:number}|null):void{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{
  db.exec(GUARD_DDL);
  const i=consumption?.inputTokens,o=consumption?.outputTokens;
  const known=typeof i==="number"&&typeof o==="number"&&Number.isSafeInteger(i)&&Number.isSafeInteger(o)&&i>=0&&o>=0&&Number.isSafeInteger(i+o);
  db.prepare("UPDATE router_budget_reservations SET state=?, consumption_json=?, settled_at=? WHERE decision_id=? AND state='reserved'")
   .run(known?"settled":"settled_unknown",known?JSON.stringify(consumption):null,new Date().toISOString(),decisionId);
 }finally{db.close();}
}
