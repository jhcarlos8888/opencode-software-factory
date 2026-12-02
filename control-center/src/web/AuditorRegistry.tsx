import { useState } from "react";

interface Grant {
  id:string; projectPath:string; engine:string; agentId:string; command:string;
  status:"proposed"|"active"|"revoked"; observed:number; uses:number; historicalCount:number;
  expiresAt:string|null; approvedAt:string|null; revokedAt:string|null; lastUsedAt:string|null;
}
interface Group { engine:string; agentId:string; command:string; status:string; count:number }
interface Registry {
  grants:Grant[]; inventory:{scanned:number;groups:Group[];families?:{family:string;status:string;count:number}[]};
  humanWaitTimeoutMs:number;
  diagnostics?:{id:string;tool:string;command:string|null;available:boolean}[];
  testCapabilities?:{command:string;family:string}[];
}
interface Integrity { quickCheck:string; foreignKeyViolations:number; executions:number; assignments:number; audits:number; verifiedRemediations:number }
async function readJson<T>(path:string, init?:RequestInit):Promise<T> {
  const response=await fetch(path,init);
  const result=await response.json();
  if(!response.ok) throw Error(result.error??"Error HTTP "+response.status);
  return result as T;
}

export function AuditorRegistry({projectPath=""}:{projectPath?:string}) {
  const [registry,setRegistry]=useState<Registry|null>(null);
  const [integrity,setIntegrity]=useState<Integrity|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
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
  async function prepare() {
    if(!projectPath.trim()||!window.confirm("Preparar propuestas de diagnóstico para el Tester automático en "+projectPath+"? No se activará ninguna autorización."))return;
    setBusy(true);setError("");setNotice("");
    try{
      const result=await readJson<{prepared:number;grants:Grant[]}>("/api/auditor/registry/prepare",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({projectPath:projectPath.trim(),confirmed:true})});
      setRegistry(previous=>previous?{...previous,grants:result.grants}:previous);
      setNotice(result.prepared+" nuevas propuestas. Revisa y autoriza individualmente las que necesites.");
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
    {" "}<button type="button" disabled={busy||!registry||!projectPath.trim()} onClick={()=>void prepare()}>Preparar propuestas para este proyecto</button>
    {notice&&<p role="status">{notice}</p>}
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
          <p>Estado: {active?"Activa":grant.status==="active"?"Expirada":grant.status==="proposed"?"Propuesta":"Revocada"} · {grant.observed===0&&grant.historicalCount===0?"Propuesta preventiva · ":""}Observaciones nativas: {grant.observed} · Aprobaciones históricas: {grant.historicalCount} · Usos persistentes: {grant.uses}{grant.expiresAt?" · Vence: "+grant.expiresAt:""}</p>
          <button type="button" disabled={busy} onClick={()=>void change(grant,active?"revoke":"approve")}>{active?"Revocar":"Autorizar 30 días"}</button>
        </article>;
      })}
      <details><summary>Catálogo reutilizable de capacidades</summary>
        <p>Diagnósticos exactos: se comprueba el ejecutable instalado y la raíz en cada uso. El Implementador puede usarlos con su perfil de escritura; el Tester automático puede usar diagnósticos exactos; otros permisos persistentes requieren una concesión compatible. Los roles de solo lectura no adquieren shell.</p>
        <table><thead><tr><th>Herramienta</th><th>Comando exacto</th><th>Disponibilidad</th></tr></thead>
          <tbody>{registry.diagnostics?.map(d=><tr key={d.id}><td>{d.tool}</td><td><code>{d.command??"No disponible"}</code></td><td>{d.available?"Verificada":"No instalada o no verificada"}</td></tr>)}</tbody></table>
        <p>Pruebas y construcción: ejecutan código. Las capacidades nuevas requieren una instrucción explícita, por ejemplo «Ejecuta npm run build.», además de las comprobaciones del proyecto. No se convierten en permisos persistentes.</p>
        <table><thead><tr><th>Tipo</th><th>Operación</th></tr></thead><tbody>{registry.testCapabilities?.map(t=><tr key={t.command}><td>{t.family}</td><td><code>{t.command}</code></td></tr>)}</tbody></table>
      </details>
      <details><summary>Familias de operaciones históricas</summary>
        <p>Conteo de segmentos por estado. No implica que un comando se haya ejecutado ni que esté autorizado.</p>
        <table><thead><tr><th>Familia</th><th>Estado</th><th>Segmentos</th></tr></thead><tbody>{registry.inventory.families?.map((f,i)=><tr key={i}><td>{f.family}</td><td>{f.status}</td><td>{f.count}</td></tr>)}</tbody></table>
      </details>
      <details><summary>Inventario histórico ({registry.inventory.scanned} decisiones analizadas; datos sensibles omitidos)</summary>
        <div style={{overflowX:"auto"}}><table><thead><tr><th>Motor</th><th>Rol</th><th>Operación</th><th>Estado histórico</th><th>Repeticiones</th></tr></thead>
          <tbody>{registry.inventory.groups.map((g,i)=><tr key={i}><td>{g.engine}</td><td>{g.agentId}</td><td>{g.command}</td><td>{g.status}</td><td>{g.count}</td></tr>)}</tbody></table></div>
      </details>
    </>}
  </details>;
}
