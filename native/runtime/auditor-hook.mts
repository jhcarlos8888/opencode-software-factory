import {resolve as resolvePath,relative,isAbsolute,basename,dirname} from "node:path";
import {realpath,stat} from "node:fs/promises";
import {isSensitiveFilesystemPath} from "../../control-center/src/api/filesystem-guards.js";
import {requestsSandboxBypass,assessAuditorTool} from "../../control-center/src/api/auditor-policy.js";

// Fase 3 — Auditor determinista nativo (slice 3: cobertura total y canónica).
// El hook se registra con matcher "*" en hooks.json: TODA herramienta pasa
// por aquí. Clasificación cerrada por herramienta (incluido el namespace del
// plugin, herramienta por herramienta — nunca un namespace completo).
// Decisiones: deny => exit 2 con motivo; ask => JSON estructurado oficial
// (permissionDecision "ask": Claude Code exige aprobación humana real);
// allow => exit 0 sin salida (el flujo de permisos nativo decide lo demás).
// Fail-closed: payload ilegible, forma inesperada, error interno o
// herramienta no clasificada => denegación. Sin LLM, sin heurísticas.
// Contención canónica: las escrituras se verifican con realpath sobre el
// ancestro existente más profundo de la ruta (comparación real, no léxica).
const REASON="[Auditor Software Factory] ";
const WRITE_TOOLS=new Set(["Edit","Write","MultiEdit","NotebookEdit"]);
const READ_PLANNING=new Set(["Read","Glob","Grep","LS","NotebookRead","TodoWrite","TodoRead","Task","Agent","Skill","AskUserQuestion","Question","ToolSearch","ToolSearchResult","ListAgents","SendMessage","Monitor","BashOutput","ExitPlanMode","EnterPlanMode","ScheduleWakeup","CronCreate","CronList","CronDelete","Workflow","DeferredToolPlaceholder","ReportFindings"]);
// MCP del plugin, herramienta por herramienta (efectos distintos => decisiones distintas)
const PLUGIN_MCP_ALLOW=new Set([
 "mcp__plugin_factory_filesystem__list_files","mcp__plugin_factory_filesystem__read_file","mcp__plugin_factory_filesystem__search_text","mcp__plugin_factory_filesystem__summarize_junit",
 "mcp__plugin_factory_planner__plan_task","mcp__plugin_factory_planner__pilot_status","mcp__plugin_factory_planner__detect_audit_intent",
 "mcp__plugin_factory_ledger__ledger_status","mcp__plugin_factory_ledger__get_task","mcp__plugin_factory_ledger__list_threads","mcp__plugin_factory_ledger__get_run","mcp__plugin_factory_ledger__recover_state","mcp__plugin_factory_ledger__verify_integrity","mcp__plugin_factory_ledger__get_usage","mcp__plugin_factory_ledger__list_grants","mcp__plugin_factory_ledger__get_model_config",
 "mcp__plugin_factory_delegate__delegate_status",
 "mcp__plugin_factory_router__router_status","mcp__plugin_factory_router__router_prefs_get","mcp__plugin_factory_router__router_decisions",
 "mcp__plugin_factory_audit__audit_status","mcp__plugin_factory_audit__audit_get_run","mcp__plugin_factory_audit__evaluate_certification"
]);
const PLUGIN_MCP_ASK=new Set([
 "mcp__plugin_factory_ledger__create_task","mcp__plugin_factory_ledger__start_run","mcp__plugin_factory_ledger__record_specialist_report","mcp__plugin_factory_ledger__record_evidence","mcp__plugin_factory_ledger__record_run_evidence","mcp__plugin_factory_ledger__cancel_run","mcp__plugin_factory_ledger__finish_run","mcp__plugin_factory_ledger__record_handoff",
 "mcp__plugin_factory_delegate__prepare_delegation","mcp__plugin_factory_delegate__run_delegation",
 "mcp__plugin_factory_router__route_select","mcp__plugin_factory_router__discover_catalog","mcp__plugin_factory_router__route_record_attempt","mcp__plugin_factory_router__route_recover","mcp__plugin_factory_router__route_settle_budget",
 "mcp__plugin_factory_audit__audit_run_simulated","mcp__plugin_factory_audit__audit_run_real","mcp__plugin_factory_audit__audit_cancel_run","mcp__plugin_factory_audit__audit_remediation_cycle_simulated","mcp__plugin_factory_audit__audit_remediation_real"
]);

interface Verdict{exit:"allow"|"ask"|"deny";reason?:string}
const allow=():Verdict=>({exit:"allow"});
function ask(reason:string):Verdict{return {exit:"ask",reason:REASON+reason};}
function deny(reason:string):Verdict{return {exit:"deny",reason:REASON+reason};}
const SEP=resolvePath("/");

async function canonicalInside(target:string,rootReal:string):Promise<boolean>{
 const absolute=resolvePath(rootReal,target);
 let probe=absolute;
 for(let depth=0;depth<128;depth+=1){
  let info;
  try{ info=await stat(probe); }
  catch{
   const parent=dirname(probe);
   if(parent===probe)return false; // llegó a la raíz sin encontrar nada existente
   probe=parent; continue;
  }
  // Ancestro existente más profundo: su resolución real decide.
  const real=await realpath(probe).catch(()=>null);
  if(!real)return false;
  if(info.isSymbolicLink()&&real===probe)return false; // symlink roto
  const rel=relative(rootReal,real);
  const inside=rel===""||(rel!==".."&&!rel.startsWith(".."+SEP)&&!isAbsolute(rel));
  if(!inside)return false;
  if(real===absolute)return true; // la ruta completa existe y es canónica dentro
  // El resto (sufijo inexistente) no puede contener symlinks; ya normalizó resolve().
  // Verifica que el sufijo no escape (no puede: absolute ya está dentro de rootReal).
  const relFull=relative(rootReal,absolute);
  return relFull===""||(relFull!==".."&&!relFull.startsWith(".."+SEP)&&!isAbsolute(relFull));
 }
 return false;
}

async function decide(name:unknown,input:unknown,cwd:unknown):Promise<Verdict>{
 if(typeof name!=="string"||!name)return deny("Payload sin nombre de herramienta; se deniega (fail-closed).");
 if(!input||typeof input!=="object"||Array.isArray(input))return deny("Entrada de herramienta ilegible; se deniega (fail-closed).");
 if(typeof cwd!=="string"||!cwd||!isAbsolute(cwd))return deny("Sesión sin directorio de proyecto legible; se deniega (fail-closed).");
 if(requestsSandboxBypass(input))return deny("El bypass de sandbox nunca es una aprobación ordinaria; se deniega.");
 const rootReal=await realpath(cwd).catch(()=>null);
 if(!rootReal)return deny("El directorio de la sesión no es canónico/legible; se deniega (fail-closed).");
 // MCP: clasificación por servidor y herramienta, nunca por namespace completo.
 if(name.startsWith("mcp__")){
  if(PLUGIN_MCP_ALLOW.has(name))return allow();
  if(PLUGIN_MCP_ASK.has(name))return ask("Operación de persistencia/delegación de la fábrica; requiere aprobación humana.");
  if(name.startsWith("mcp__plugin_factory_"))return deny("Herramienta MCP de la fábrica no catalogada; se deniega (fail-closed): "+name);
  return ask("Servidor MCP ajeno a la fábrica; requiere valoración humana.");
 }
 if(WRITE_TOOLS.has(name)){
  const record=input as Record<string,unknown>;
  const target=typeof record.file_path==="string"?record.file_path:typeof record.notebook_path==="string"?record.notebook_path:null;
  if(!target)return deny("Escritura sin ruta de archivo legible; se deniega (fail-closed).");
  if(isSensitiveFilesystemPath(target))return deny("Escritura bloqueada sobre ruta sensible (secretos/credenciales/config protegida): "+target);
  if(!(await canonicalInside(target,rootReal)))return deny("Escritura fuera del proyecto canónico de la sesión ("+rootReal+"): el Auditor no autoriza operaciones fuera del alcance. "+target);
  return ask("Escritura dentro del proyecto: requiere aprobación humana (el piloto no auto-permite escrituras).");
 }
 if(name==="Bash"){
  const command=(input as Record<string,unknown>).command;
  if(typeof command!=="string"||!command.trim())return deny("Comando shell ilegible; se deniega (fail-closed).");
  if(/[\r\n\x00]/.test(command))return deny("Se deniegan comandos con saltos de línea o caracteres de control.");
  if(command.includes("--dangerously-skip-permissions"))return deny("Se deniega la elisión de permisos de la sesión.");
  // Política Git de la fábrica: las operaciones de historial nunca se
  // auto-permiten; requieren aprobación humana explícita (ask estructural).
  if(/^\s*git\s+(?:commit|push|merge|rebase|reset|revert|tag)\b/.test(command))return ask("Política Git de la fábrica: la operación de historial ("+command.trim().split(/\s+/).slice(0,2).join(" ")+") requiere aprobación humana explícita.");
  for(const token of command.split(/[\s"']+/).map(t=>t.trim()).filter(Boolean)){
   const looksLikePath=token.includes("/")||token.startsWith("~")||token.startsWith(".");
   if(looksLikePath&&isSensitiveFilesystemPath(token))return deny("Comando bloqueado: referencia a ruta sensible ("+token+").");
  }
  const assessment=assessAuditorTool({engine:"claude",toolName:"Bash",input,projectPath:cwd,permissionProfile:"read-only"});
  if(assessment.verdict==="block")return deny(assessment.reason);
  return ask("Comando shell: clasificado por el Auditor determinista; requiere valoración humana ("+assessment.reason+")");
 }
 if(name==="WebFetch"||name==="WebSearch")return deny("Egreso de red no clasificado en el catálogo cerrado del piloto; se deniega (fail-closed). Solicita su incorporación explícita.");
 if(READ_PLANNING.has(name))return allow();
 return deny("Herramienta no clasificada por el catálogo cerrado de la fábrica; se deniega (fail-closed): "+name);
}

let raw="";
process.stdin.setEncoding("utf8");
for await(const chunk of process.stdin)raw+=chunk as string;
let name:unknown,input:unknown,cwd:unknown;
try{
 const parsed=JSON.parse(raw) as Record<string,unknown>;
 name=parsed.tool_name; input=parsed.tool_input; cwd=parsed.cwd;
}catch{ process.stderr.write(REASON+"Payload de hook ilegible; se deniega (fail-closed).\n"); process.exit(2); }
let verdict:Verdict;
try{ verdict=await decide(name,input,cwd); }
catch{ process.stderr.write(REASON+"Error interno del Auditor; se deniega (fail-closed).\n"); process.exit(2); }
if(verdict.exit==="deny"){ process.stderr.write((verdict.reason??"Denegado")+"\n"); process.exit(2); }
if(verdict.exit==="ask"){
 process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"ask",permissionDecisionReason:verdict.reason??"Requiere aprobación humana."}})+"\n");
 process.exit(0);
}
process.exit(0);
