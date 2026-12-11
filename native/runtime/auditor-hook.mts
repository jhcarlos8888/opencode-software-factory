import {resolve as resolvePath,relative,isAbsolute} from "node:path";
import {isSensitiveFilesystemPath} from "../../control-center/src/api/filesystem-guards.js";
import {requestsSandboxBypass,assessAuditorTool} from "../../control-center/src/api/auditor-policy.js";

// Fase 3 — Auditor determinista nativo (slice 2: clasificación cerrada e
// integración real del Auditor existente). Runner de hook PreToolUse.
// Código determinista: reutiliza assessAuditorTool, requestsSandboxBypass e
// isSensitiveFilesystemPath del backend real. Sin LLM ni heurísticas.
//
// Contrato fail-closed: payload ilegible, forma inesperada, error interno o
// herramienta NO CLASIFICADA => denegación (exit 2). Nada se autoriza por
// omisión. El veredicto "human" del Auditor se traduce en dejar pasar la
// solicitud hacia el flujo de permisos nativo de Claude Code, donde la
// valoración humana es real (prompt de permiso); "block" deniega aquí.
//
// Cobertura (catálogo cerrado):
// - MCP propio del plugin (filesystem/planner/ledger): auto (se autodefenden).
// - MCP ajeno: requiere valoración humana (prompt nativo).
// - Escrituras: deniega rutas sensibles y FUERA del proyecto de la sesión.
// - Bash: Auditor real (read-only): bloqueo destructivo/config global y
//   cola humana para todo lo demás; más barrido determinista de rutas
//   sensibles en tokens con forma de ruta.
// - Lectura/planificación/delegación nativas: conjunto cerrado permitido.
// - Cualquier otra herramienta: denegada (fail-closed).
const REASON="[Auditor Software Factory] ";
const PLUGIN_MCP=/^mcp__plugin_factory_(?:filesystem|planner|ledger)__[A-Za-z0-9_-]+$/;
const WRITE_TOOLS=new Set(["Edit","Write","MultiEdit","NotebookEdit"]);
const READ_PLANNING=new Set(["Read","Glob","Grep","LS","NotebookRead","TodoWrite","TodoRead","WebFetch","WebSearch","Task","Agent","Skill","AskUserQuestion","Question","ToolSearch","ToolSearchResult","ListAgents","SendMessage","Monitor","BashOutput","ExitPlanMode","EnterPlanMode","ScheduleWakeup","CronCreate","CronList","CronDelete","Workflow","DeferredToolPlaceholder","ReportFindings"]);

interface Verdict{exit:"allow"|"human"|"deny";reason?:string}
const allow=():Verdict=>({exit:"allow"});
const human=():Verdict=>({exit:"human"});
function deny(reason:string):Verdict{return {exit:"deny",reason:REASON+reason};}

function withinProject(target:string,root:string):boolean{
 const destination=resolvePath(root,target);
 const rel=relative(resolvePath(root),destination);
 return rel===""||(rel!==".."&&!rel.startsWith(".."+resolvePath("/"))&&!isAbsolute(rel));
}

function decide(name:unknown,input:unknown,cwd:unknown):Verdict{
 if(typeof name!=="string"||!name)return deny("Payload sin nombre de herramienta; se deniega (fail-closed).");
 if(!input||typeof input!=="object"||Array.isArray(input))return deny("Entrada de herramienta ilegible; se deniega (fail-closed).");
 if(typeof cwd!=="string"||!cwd||!isAbsolute(cwd))return deny("Sesión sin directorio de proyecto legible; se deniega (fail-closed).");
 if(requestsSandboxBypass(input))return deny("El bypass de sandbox nunca es una aprobación ordinaria; se deniega.");
 if(PLUGIN_MCP.test(name))return allow();
 if(name.startsWith("mcp__"))return human();
 if(WRITE_TOOLS.has(name)){
  const record=input as Record<string,unknown>;
  const target=typeof record.file_path==="string"?record.file_path:typeof record.notebook_path==="string"?record.notebook_path:null;
  if(!target)return deny("Escritura sin ruta de archivo legible; se deniega (fail-closed).");
  if(isSensitiveFilesystemPath(target))return deny("Escritura bloqueada sobre ruta sensible (secretos/credenciales/config protegida): "+target);
  if(!withinProject(target,cwd))return deny("Escritura fuera del proyecto de la sesión ("+cwd+"): el Auditor no autoriza operaciones fuera del alcance. "+target);
  return human();
 }
 if(name==="Bash"){
  const command=(input as Record<string,unknown>).command;
  if(typeof command!=="string"||!command.trim())return deny("Comando shell ilegible; se deniega (fail-closed).");
  if(/[\r\n\x00]/.test(command))return deny("Se deniegan comandos con saltos de línea o caracteres de control.");
  if(command.includes("--dangerously-skip-permissions"))return deny("Se deniega la elisión de permisos de la sesión.");
  for(const token of command.split(/[\s"']+/).map(t=>t.trim()).filter(Boolean)){
   const looksLikePath=token.includes("/")||token.startsWith("~")||token.startsWith(".");
   if(looksLikePath&&isSensitiveFilesystemPath(token))return deny("Comando bloqueado: referencia a ruta sensible ("+token+").");
  }
  // Auditor real del backend, perfil read-only del piloto: block => denegar
  // aquí; auto/human => continuar (human cae al prompt nativo de permisos).
  const assessment=assessAuditorTool({engine:"claude",toolName:"Bash",input,projectPath:cwd,permissionProfile:"read-only"});
  if(assessment.verdict==="block")return deny(assessment.reason);
  return assessment.verdict==="auto"?allow():human();
 }
 if(READ_PLANNING.has(name))return allow();
 return deny("Herramienta no clasificada por el catálogo cerrado de la fábrica; se deniega (fail-closed): "+name);
}

let raw="";
process.stdin.setEncoding("utf8");
for await(const chunk of process.stdin) raw+=chunk as string;
let name:unknown,input:unknown,cwd:unknown;
try{
 const parsed=JSON.parse(raw) as Record<string,unknown>;
 name=parsed.tool_name; input=parsed.tool_input; cwd=parsed.cwd;
}catch{ process.stderr.write(REASON+"Payload de hook ilegible; se deniega (fail-closed).\n"); process.exit(2); }
let verdict:Verdict;
try{ verdict=decide(name,input,cwd); }
catch{ process.stderr.write(REASON+"Error interno del Auditor; se deniega (fail-closed).\n"); process.exit(2); }
// "deny" => exit 2 con motivo (bloqueo efectivo). "allow"/"human" => exit 0:
// la valoración humana real la hace el flujo de permisos nativo de Claude Code.
if(verdict.exit==="deny"){ process.stderr.write((verdict.reason??"Denegado")+"\n"); process.exit(2); }
process.exit(0);
