import {DatabaseSync} from "node:sqlite";

// B — Guardia FAMR compartida: delegate/audit consultan las preferencias
// persistidas del router antes de ejecutar. Sin registro FAMR (tablas o
// pref del agente) la guardia es no-op (compatibilidad histórica); con
// pref, la asignación del snapshot debe respetarla SIEMPRE (fail-closed):
// motor preferido, política de proveedor, privacidad, ancla si
// allowProviderChange=false. Registra decisión (snapshot) cuando hay pref.
// La reserva/liquidación transaccional la hace el proceso ejecutor vía
// routerReserve/routerSettle (telemetría propia, no del modelo).
const POLICY_KINDS:Record<string,string[]>={"subscription-only":["subscription"],"subscription+free":["subscription","free","local"],"free-only":["free"],"local-only":["local"],"custom":["subscription","free","local","other"]};
export interface GuardInput{dbPath:string;threadId:string;agentId:string;engine:string;exactModelId:string;record?:boolean;provenance?:string}
export interface GuardResult{allowed:boolean;reason?:string;decisionId?:number|null;hasPref:boolean}
function openDb(path:string):DatabaseSync{
 const db=new DatabaseSync(path);
 db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
 db.exec(`CREATE TABLE IF NOT EXISTS router_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL, policy TEXT NOT NULL, selected_provider TEXT, selected_model TEXT, engine_fallback INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS router_budget_reservations (decision_id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','settled_unknown','released')), consumption_json TEXT, created_at TEXT NOT NULL, settled_at TEXT);`);
 return db;
}
function hasTable(db:DatabaseSync,name:string):boolean{return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);}
export function routerGuard(input:GuardInput):GuardResult{
 let db:DatabaseSync;
 try{db=openDb(input.dbPath);}catch{return {allowed:true,hasPref:false};}
 try{
  if(!hasTable(db,"router_agent_prefs")||!hasTable(db,"router_providers"))return {allowed:true,hasPref:false};
  const prefRow=db.prepare("SELECT payload_json FROM router_agent_prefs WHERE agent_id=?").get(input.agentId) as {payload_json:string}|undefined;
  if(!prefRow)return {allowed:true,hasPref:false};
  const pref=JSON.parse(prefRow.payload_json) as Record<string,unknown>;
  const providerId=input.exactModelId.split("/")[0];
  const modelId=input.exactModelId.includes("/")?input.exactModelId.slice(providerId.length+1):input.exactModelId;
  let reason:string|undefined;
  if(typeof pref.preferredEngine==="string"&&pref.preferredEngine!==input.engine)reason=`router: preferredEngine persistido (${pref.preferredEngine}) ≠ motor del snapshot (${input.engine})`;
  const prov=db.prepare("SELECT kind,privacy,enabled,connection_ref,harness FROM router_providers WHERE provider_id=?").get(providerId) as {kind:string;privacy:string;enabled:number;connection_ref:string|null;harness:string}|undefined;
  const policy=typeof pref.providerPolicy==="string"?pref.providerPolicy:"subscription+free";
  if(!prov)reason=reason??`router: proveedor ${providerId} no registrado/autorizado en FAMR`;
  else{
   if(!prov.enabled||!prov.connection_ref)reason=reason??`router: proveedor ${providerId} no autorizado (enabled/connection_ref)`;
   if(!(POLICY_KINDS[policy]??[]).includes(prov.kind))reason=reason??`router: proveedor ${providerId} (kind=${prov.kind}) fuera de la política persistida ${policy}`;
   if(pref.privacyRequired==="local"&&prov.privacy!=="local")reason=reason??`router: privacidad local exigida, proveedor ${providerId} es ${prov.privacy}`;
   if(pref.allowProviderChange===false){
    const preferred=Array.isArray(pref.preferredModels)?pref.preferredModels.filter(x=>typeof x==="string") as string[]:[];
    if(preferred.length&&preferred[0].split("/")[0]!==providerId)reason=reason??`router: allowProviderChange=false y el proveedor ancla es ${preferred[0].split("/")[0]}`;
   }
  }
  let decisionId:number|null=null;
  if(input.record!==false){
   const snapshot={version:2,at:new Date().toISOString(),agentId:input.agentId,harness:input.engine,exactModelId:input.exactModelId,policy,provenance:input.provenance??"executor-runtime",selected:reason?null:{providerId,modelId,exactId:input.exactModelId},blockedReason:reason??null};
   const info=db.prepare("INSERT INTO router_decisions (thread_id,agent_id,harness,policy,selected_provider,selected_model,engine_fallback,snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(input.threadId,input.agentId,input.engine,policy,reason?null:providerId,reason?null:modelId,0,JSON.stringify(snapshot),snapshot.at);
   decisionId=Number(info.lastInsertRowid);
  }
  return reason?{allowed:false,reason,decisionId,hasPref:true}:{allowed:true,decisionId,hasPref:true};
 }finally{db.close();}
}
export function routerReserve(dbPath:string,decisionId:number,threadId:string,agentId:string,maxTokens:number):boolean{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return false;}
 try{
  db.exec("BEGIN IMMEDIATE");
  const existing=db.prepare("SELECT decision_id FROM router_budget_reservations WHERE decision_id=?").get(decisionId);
  if(existing){db.exec("ROLLBACK");return false;}
  db.prepare("INSERT INTO router_budget_reservations (decision_id,thread_id,agent_id,max_tokens,state,created_at) VALUES (?,?,?,?,'reserved',?)").run(decisionId,threadId,agentId,Math.floor(maxTokens),new Date().toISOString());
  db.exec("COMMIT");return true;
 }catch{try{db.exec("ROLLBACK");}catch{}return false;}finally{db.close();}
}
export function routerSettle(dbPath:string,decisionId:number,consumption:{inputTokens?:number;outputTokens?:number}|null):void{
 let db:DatabaseSync;try{db=openDb(dbPath);}catch{return;}
 try{
  db.prepare("UPDATE router_budget_reservations SET state=?, consumption_json=?, settled_at=? WHERE decision_id=? AND state='reserved'")
   .run(consumption?"settled":"settled_unknown",consumption?JSON.stringify(consumption):null,new Date().toISOString(),decisionId);
 }finally{db.close();}
}
