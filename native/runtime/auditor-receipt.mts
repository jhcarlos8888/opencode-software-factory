import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {mkdirSync,appendFileSync} from "node:fs";
import {redactSecrets} from "../../control-center/src/api/redaction.js";

// Fase 3 — recibos auténticos PostToolUse. Tras cada ejecución de herramienta
// se deja un recibo inmutable por archivo JSONL con: herramienta, directorio
// de la sesión, resumen redactado de entrada/salida y marca de tiempo del
// runtime. El recibo certifica que la herramienta SE EJECUTÓ en el proceso
// (procedencia runtime), no la corrección de su contenido.
// Destino: directorio de estado PROPIO de la edición nativa
// ($XDG_STATE_HOME|~/.local/state /opencode-software-factory-native/receipts),
// nunca el estado activo de la fábrica ni la configuración del usuario.
// Los recibos se escriben best-effort: un fallo aquí nunca bloquea la
// herramienta ya ejecutada (PostToolUse no es una puerta).
const stateRoot=process.env.XDG_STATE_HOME?resolve(process.env.XDG_STATE_HOME):join(homedir(),".local","state");
const receiptsDir=join(stateRoot,"opencode-software-factory-native","receipts");
const MAX_FIELD=2000;

function bound(value:unknown):string{
 if(typeof value!=="string")return "";
 return redactSecrets(value.slice(0,MAX_FIELD));
}

let raw="";
process.stdin.setEncoding("utf8");
for await(const chunk of process.stdin)raw+=chunk as string;
try{
 const parsed=JSON.parse(raw) as Record<string,unknown>;
 const tool=typeof parsed.tool_name==="string"?parsed.tool_name:"desconocida";
 const cwd=typeof parsed.cwd==="string"?parsed.cwd:"";
 const receipt={receivedAt:new Date().toISOString(),tool,cwd,provenance:"runtime",
  inputSummary:bound(JSON.stringify(parsed.tool_input??"")),
  outputSummary:bound(typeof parsed.tool_response==="string"?parsed.tool_response:JSON.stringify(parsed.tool_response??""))};
 mkdirSync(receiptsDir,{recursive:true});
 appendFileSync(join(receiptsDir,"receipts.jsonl"),JSON.stringify(receipt)+"\n");
 process.exit(0);
}catch{
 // Recibo fallido: se informa en stderr pero no bloquea (PostToolUse).
 process.stderr.write("[Auditor Software Factory] No se pudo emitir el recibo PostToolUse.\n");
 process.exit(0);
}
