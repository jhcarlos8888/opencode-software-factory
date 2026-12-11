import {isSensitiveFilesystemPath} from "../../control-center/src/api/filesystem-guards.js";
import {requestsSandboxBypass} from "../../control-center/src/api/auditor-policy.js";

// Fase 3 — Auditor determinista nativo (slice 1: invariantes universales).
// Runner de hook PreToolUse. Código determinista: sin LLM, sin heurísticas
// de modelo, sin inferir autorización del prompt. Contrato fail-closed:
// payload ilegible, forma inesperada o error interno => denegación (exit 2).
// En este slice solo se hacen valer invariantes UNIVERSALES de la fábrica
// (secretos, rutas sensibles, bypass de sandbox); no se impone lectura
// total al hilo principal: las consultas de solo lectura usan el modo plan
// nativo y los agentes del plugin ya tienen tools cerradas.
const GOVERNED_WRITE=new Set(["Edit","Write","MultiEdit","NotebookEdit"]);
const REASON_PREFIX="[Auditor Software Factory] ";

interface Deny{deny:true;reason:string}
function deny(reason:string):Deny{return {deny:true,reason:REASON_PREFIX+reason};}
function allow():{deny:false}{return {deny:false};}

function decide(name:unknown,input:unknown):{deny:boolean;reason?:string}{
 if(typeof name!=="string"||!name) return deny("Payload sin nombre de herramienta; se deniega (fail-closed).");
 if(!GOVERNED_WRITE.has(name)&&name!=="Bash") return allow();
 if(!input||typeof input!=="object"||Array.isArray(input)) return deny("Entrada de herramienta ilegible; se deniega (fail-closed).");
 if(requestsSandboxBypass(input)) return deny("El bypass de sandbox nunca es una aprobación ordinaria; se deniega.");
 if(GOVERNED_WRITE.has(name)){
  const record=input as Record<string,unknown>;
  const target=typeof record.file_path==="string"?record.file_path:typeof record.notebook_path==="string"?record.notebook_path:null;
  if(!target) return deny("Escritura sin ruta de archivo legible; se deniega (fail-closed).");
  if(isSensitiveFilesystemPath(target)) return deny("Escritura bloqueada sobre ruta sensible (secretos/credenciales/config protegida): "+target);
  return allow();
 }
 // Bash
 const command=(input as Record<string,unknown>).command;
 if(typeof command!=="string"||!command.trim()) return deny("Comando shell ilegible; se deniega (fail-closed).");
 if(command.includes("--dangerously-skip-permissions")) return deny("Se deniega la elisión de permisos de la sesión.");
 if(/[\r\n\x00]/.test(command)) return deny("Se deniegan comandos con saltos de línea o caracteres de control.");
 for(const token of command.split(/[\s"']+/).map(t=>t.trim()).filter(Boolean)){
  if(!token) continue;
  const looksLikePath=token.includes("/")||token.startsWith("~")||token.startsWith(".");
  if(looksLikePath&&isSensitiveFilesystemPath(token)) return deny("Comando bloqueado: referencia a ruta sensible ("+token+").");
 }
 return allow();
}

let raw="";
process.stdin.setEncoding("utf8");
for await(const chunk of process.stdin) raw+=chunk as string;
let name:unknown,input:unknown;
try{
 const parsed=JSON.parse(raw) as Record<string,unknown>;
 name=parsed.tool_name; input=parsed.tool_input;
}catch{ process.stderr.write(REASON_PREFIX+"Payload de hook ilegible; se deniega (fail-closed).\n"); process.exit(2); }
let verdict:{deny:boolean;reason?:string};
try{ verdict=decide(name,input); }
catch{ process.stderr.write(REASON_PREFIX+"Error interno del Auditor; se deniega (fail-closed).\n"); process.exit(2); }
if(verdict.deny){ process.stderr.write((verdict.reason??"Denegado")+"\n"); process.exit(2); }
process.exit(0);
