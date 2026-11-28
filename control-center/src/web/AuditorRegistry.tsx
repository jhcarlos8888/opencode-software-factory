import { useState } from "react";

interface Grant {
  id:string; projectPath:string; engine:string; agentId:string; command:string;
  status:"proposed"|"active"|"revoked"; observed:number; uses:number; historicalCount:number;
  expiresAt:string|null; approvedAt:string|null; revokedAt:string|null; lastUsedAt:string|null;
}
interface Group { engine:string; agentId:string; command:string; status:string; count:number }
interface Registry { grants:Grant[]; inventory:{scanned:number;groups:Group[]}; humanWaitTimeoutMs:number }
interface Integrity { quickCheck:string; foreignKeyViolations:number; executions:number; assignments:number; audits:number; verifiedRemediations:number }
async function readJson<T>(path:string, init?:RequestInit):Promise<T> {
  const response=await fetch(path,init);
  const result=await response.json();
  if(!response.ok) throw Error(result.error??"Error HTTP "+response.status);
  return result as T;
}

export function AuditorRegistry() {
  const [registry,setRegistry]=useState<Registry|null>(null);
  const [integrity,setIntegrity]=useState<Integrity|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function refresh() {
    setBusy(true);setError("");
    try {setRegistry(await readJson<Registry>("/api/auditor/registry"));}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  async function change(grant:Grant,action:"approve"|"revoke") {
    if(!window.confirm(action==="approve"
      ? "Autorizar durante 30 días únicamente "+grant.command+" para "+grant.agentId+" ("+grant.engine+") en "+grant.projectPath+"? La política y la llamada nativa se verificarán en cada uso."
      : "Revocar esta autorización para futuras operaciones?")) return;
    setBusy(true);setError("");
    try{
      const result=await readJson<{grants:Grant[]}>("/api/auditor/registry/"+grant.id,{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,confirmed:true})});
      setRegistry(previous=>previous?{...previous,grants:result.grants}:previous);
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  async function checkIntegrity() {
    setBusy(true);setError("");
    try{setIntegrity(await readJson<Integrity>("/api/auditor/integrity"));}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  return <details className="auditor-status-panel" onToggle={event=>{if(event.currentTarget.open&&!registry&&!busy)void refresh();}}>
    <summary><strong>Autorizaciones persistentes e inventario del Auditor</strong></summary>
    <p>Las propuestas proceden de llamadas nativas verificadas o de aprobaciones históricas concretas (estas últimas no son evidencia nativa). Solo se recuerdan inspecciones concretas del Tester automático, por proyecto y motor, durante 30 días. Las pruebas y operaciones sensibles conservan sus controles actuales. Una decisión histórica no concede permisos.</p>
    <button type="button" disabled={busy} onClick={()=>void refresh()}>Actualizar registro</button>{" "}
    <button type="button" disabled={busy} onClick={()=>void checkIntegrity()}>Comprobar SQLite (solo lectura)</button>
    {error&&<p role="alert">{error}</p>}
    {integrity&&<p>Integridad: {integrity.quickCheck} · Claves foráneas: {integrity.foreignKeyViolations} violaciones · Ejecuciones: {integrity.executions} · Asignaciones: {integrity.assignments} · Auditorías: {integrity.audits} · Remediaciones verificadas: {integrity.verifiedRemediations}</p>}
    {registry&&<>
      <p>Espera máxima de intervención humana: {registry.humanWaitTimeoutMs/1000} segundos. Si vence, la ronda se cancela sin aprobar la operación; no se reinicia automáticamente.</p>
      <p>{registry.grants.filter(g=>g.status==="active"&&g.expiresAt&&g.expiresAt>new Date().toISOString()).length} activas · {registry.grants.filter(g=>g.status==="proposed").length} propuestas · {registry.grants.filter(g=>g.status==="revoked").length} revocadas</p>
      {registry.grants.length===0&&<p>No se han observado todavía nuevas inspecciones elegibles. El historial se muestra por separado.</p>}
      {registry.grants.map(grant=>{
        const active=grant.status==="active"&&grant.expiresAt!==null&&grant.expiresAt>new Date().toISOString();
        return <article className="decision-card" key={grant.id}>
          <strong>{grant.command}</strong>
          <p>{grant.agentId} · {grant.engine} · {grant.projectPath}</p>
          <p>Estado: {active?"Activa":grant.status==="active"?"Expirada":grant.status==="proposed"?"Propuesta":"Revocada"} · Observaciones nativas: {grant.observed} · Aprobaciones históricas: {grant.historicalCount} · Usos persistentes: {grant.uses}{grant.expiresAt?" · Vence: "+grant.expiresAt:""}</p>
          <button type="button" disabled={busy} onClick={()=>void change(grant,active?"revoke":"approve")}>{active?"Revocar":"Autorizar 30 días"}</button>
        </article>;
      })}
      <details><summary>Inventario histórico ({registry.inventory.scanned} decisiones analizadas; datos sensibles omitidos)</summary>
        <div style={{overflowX:"auto"}}><table><thead><tr><th>Motor</th><th>Rol</th><th>Operación</th><th>Estado histórico</th><th>Repeticiones</th></tr></thead>
          <tbody>{registry.inventory.groups.map((g,i)=><tr key={i}><td>{g.engine}</td><td>{g.agentId}</td><td>{g.command}</td><td>{g.status}</td><td>{g.count}</td></tr>)}</tbody></table></div>
      </details>
    </>}
  </details>;
}
