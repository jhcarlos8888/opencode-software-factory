import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {chmodSync,existsSync,mkdirSync,openSync,readFileSync,readdirSync,closeSync,writeSync,statSync} from "node:fs";
import {createHash} from "node:crypto";
import {redactSecrets} from "../../control-center/src/api/redaction.js";
import {projectStatus} from "./project-activation.mjs";

// Fase 3 — recibos PostToolUse con detección de alteraciones y AISLAMIENTO
// POR SESIÓN: cada sesión escribe su propio archivo JSONL (append atómico O_APPEND,
// una escritura por recibo). Propiedad honesta: append-only best-effort con
// DETECCIÓN DE ALTERACIONES (cadena hash por archivo; el modo verificación
// recomputa todas las cadenas y reporta la primera entrada alterada de cada
// archivo). NO se declara inmutabilidad a nivel de sistema operativo.
// Destino: estado PROPIO de la edición nativa
// ($XDG_STATE_HOME|~/.local/state /opencode-software-factory-native/receipts),
// nunca el estado activo de la fábrica ni la configuración del usuario.
// Un fallo del recuso nunca bloquea la herramienta ya ejecutada.
const stateRoot=process.env.XDG_STATE_HOME?resolve(process.env.XDG_STATE_HOME):join(homedir(),".local","state");
const receiptsDir=join(stateRoot,"opencode-software-factory-native","receipts");
const GENESIS="genesis";
const MAX_FIELD=2000;

function bound(value:unknown):string{
 if(typeof value!=="string")return "";
 return redactSecrets(value.slice(0,MAX_FIELD));
}
function entryHash(prevHash:string,body:string):string{
 return createHash("sha256").update(prevHash+"|"+body,"utf8").digest("hex");
}
function lastHashOf(path:string):string{
 if(!existsSync(path))return GENESIS;
 const lines=readFileSync(path,"utf8").split("\n").filter(Boolean);
 if(!lines.length)return GENESIS;
 try{const last=JSON.parse(lines[lines.length-1]!) as {entryHash?:unknown};return typeof last.entryHash==="string"?last.entryHash:GENESIS;}catch{return GENESIS;}
}
function verifyFile(path:string):{file:string;entries:number;chainValid:boolean;firstAlteredIndex:number|null}{
 const lines=readFileSync(path,"utf8").split("\n").filter(Boolean);
 let prev=GENESIS,badIndex=-1;
 for(let i=0;i<lines.length;i+=1){
  let entry:{prevHash?:unknown;entryHash?:unknown;receipt?:unknown};
  try{entry=JSON.parse(lines[i]!) as typeof entry;}catch{badIndex=i;break;}
  const body=JSON.stringify(entry.receipt);
  if(typeof entry.prevHash!=="string"||typeof entry.entryHash!=="string"||entry.prevHash!==prev||entryHash(prev,body)!==entry.entryHash){badIndex=i;break;}
  prev=entry.entryHash;
 }
 return {file:path.split("/").pop()??"",entries:lines.length,chainValid:badIndex<0,firstAlteredIndex:badIndex<0?null:badIndex};
}

async function main(){
 let raw="";
 process.stdin.setEncoding("utf8");
 for await(const chunk of process.stdin)raw+=chunk as string;
 if(process.env.FACTORY_RECEIPTS_VERIFY==="1"){
  if(!existsSync(receiptsDir)){process.stdout.write(JSON.stringify({files:0,chains:[] as unknown[],allValid:true,note:"sin recibos"}));process.exit(0);}
  const files=readdirSync(receiptsDir).filter(f=>f.endsWith(".jsonl")).sort();
  const chains=files.map(f=>verifyFile(join(receiptsDir,f)));
  process.stdout.write(JSON.stringify({files:files.length,chains,allValid:chains.every(c=>c.chainValid),note:chains.every(c=>c.chainValid)?"todas las cadenas íntegras (por sesión)":"alteración detectada: ver chains"}));
  process.exit(0);
 }
 try{
  const parsed=JSON.parse(raw) as Record<string,unknown>;
  // RC7 §2: en proyectos NO activados solo se emiten recibos de operaciones
  // propias de la fábrica; el resto es actividad ajena a Software Factory.
  // (Verificación FACTORY_RECEIPTS_VERIFY arriba queda intacta.) Error al
  // resolver ⇒ se emite el recibo (sesgo seguro).
  const toolName0=typeof parsed.tool_name==="string"?parsed.tool_name:"";
  const cwd0=typeof parsed.cwd==="string"&&parsed.cwd?parsed.cwd:process.cwd();
  if(!(toolName0.startsWith("mcp__plugin_factory_")||toolName0.startsWith("mcp__rea__")||toolName0.startsWith("mcp__rea_lite__"))){
   let act=true; try{act=projectStatus(cwd0).activated;}catch{act=true;}
   if(!act)process.exit(0);
  }
  const sessionId=typeof parsed.session_id==="string"&&parsed.session_id.trim()?parsed.session_id.replace(/[^A-Za-z0-9_-]/g,"_").slice(0,120):"sin-sesion";
  const receiptsPath=join(receiptsDir,"sess-"+sessionId+".jsonl");
  const receipt={receivedAt:new Date().toISOString(),tool:typeof parsed.tool_name==="string"?parsed.tool_name:"desconocida",cwd:typeof parsed.cwd==="string"?parsed.cwd:"",sessionId:typeof parsed.session_id==="string"?parsed.session_id:null,provenance:"runtime",
   inputSummary:bound(JSON.stringify(parsed.tool_input??"")),
   outputSummary:bound(typeof parsed.tool_response==="string"?parsed.tool_response:JSON.stringify(parsed.tool_response??""))};
  mkdirSync(receiptsDir,{recursive:true,mode:0o700});
  chmodSync(receiptsDir,0o700);
  const prev=lastHashOf(receiptsPath);
  const body=JSON.stringify(receipt);
  const record={prevHash:prev,entryHash:entryHash(prev,body),receipt};
  const fd=openSync(receiptsPath,"a",0o600); // O_APPEND: escritura atómica por recibo
  try{writeSync(fd,JSON.stringify(record)+"\n");}finally{closeSync(fd);}
  try{if((statSync(receiptsPath).mode&0o777)!==0o600)chmodSync(receiptsPath,0o600);}catch{}
  process.exit(0);
 }catch{
  process.stderr.write("[Auditor Software Factory] No se pudo emitir el recibo PostToolUse (best-effort; no bloquea la herramienta ejecutada).\n");
  process.exit(0);
 }
}
void main();
