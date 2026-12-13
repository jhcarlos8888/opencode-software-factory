import {readFileSync} from "node:fs";
import {projectStatus} from "./project-activation.mjs";

// Misión final §2.4 — Hook SessionStart (recuperación automática por proyecto).
// Contrato fail-open deliberado: proyecto NO activado (o cualquier error)
// ⇒ sin salida y exit 0: Claude Code conserva su comportamiento normal y las
// tareas sencillas jamás se detienen por la fábrica. Proyecto activado ⇒
// contexto adicional compacto con el estado EFECTIVO resoluble en este
// momento (perfil persistido, registro FAMR legible, gateway registrado —
// jamás disponibilidad probada sin sonda). No se cacha ninguna variable para
// servidores MCP ya arrancados: cada servidor resuelve el estado único por
// su cuenta (state-dir) en su propio arranque.
// UserPromptSubmit NO se usa: reinyectar contexto en cada prompt costaría
// tokens sin aportar estado nuevo; SessionStart cubre el arranque y
// /factory:status cubre la consulta bajo demanda.
function readStdin():Record<string,unknown>{
  try{
    const raw=readFileSync(0,"utf8").trim();
    if(!raw)return {};
    const parsed=JSON.parse(raw) as Record<string,unknown>;
    return typeof parsed==="object"&&parsed!==null?parsed:{};
  }catch{return {};}
}
try{
  const payload=readStdin();
  const projectDir=String(process.env.CLAUDE_PROJECT_DIR||payload.cwd||process.cwd());
  const st=projectStatus(projectDir);
  if(st.activated&&st.activation){
    const famr=st.enabledProviders===null?"registro FAMR no legible todavía":`${st.enabledProviders} proveedor(es) habilitado(s) en el registro`;
    const gateway=st.gatewayPort?"gateway registrado en el puerto "+st.gatewayPort+" (verifícalo con /factory:doctor; lo registrado no prueba disponibilidad)":"gateway sin registrar (factory-claude start lo levanta; sin gateway solo se bloquean las delegaciones, no las tareas directas)";
    const eff=st.effectiveProfile;
    const profileNote=eff?(eff.applied?`perfil efectivo ${eff.name} APLICADO (${Object.keys(eff.templateAssignments).length} override(s) de plantilla sobre las asignaciones globales)`:`perfil ${eff.name} solo DECLARATIVO (plantilla sin overrides; rigen las asignaciones globales)`):`perfil ${st.activation.profile} (plantilla no legible)`;
    const ctx=[
      `Software Factory ESTÁ ACTIVA para este proyecto (raíz canónica ${st.canonicalRoot}, ${profileNote}).`,
      `Usa /factory:status para el estado efectivo; reserva los especialistas para cuando la tarea los requiera (Quick directo si es sencilla).`,
      `FAMR: ${famr}; ${gateway}.`,
      `Asignaciones, modelos y presupuestos se leen de la BD autoritativa única del estado nativo; los permisos no se heredan de otros proyectos.`
    ].join("\n");
    process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"SessionStart",additionalContext:ctx}})+"\n");
  }
}catch{
  // Jamás bloquear el inicio de sesión por un fallo del hook de contexto.
}
