import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {chmodSync,existsSync,mkdirSync,openSync,readFileSync,closeSync,writeSync,statSync} from "node:fs";
import {createHash} from "node:crypto";
import {redactSecrets} from "../../control-center/src/api/redaction.js";

// Fase 3 — recibos PostToolUse con detección de alteraciones.
// Propiedad honesta: los recibos son APPEND-ONLY BEST-EFFORT con DETECCIÓN DE
// ALTERACIONES (cadena hash: cada entrada sella la anterior), permisos
// restrictivos (dir 0700, archivo 0600) e identificación de sesión. NO se
// declara inmutabilidad a nivel de sistema operativo: cualquier alteración
// del archivo rompe la cadena y el modo verificación lo reporta.
// Destino: estado PROPIO de la edición nativa
// ($XDG_STATE_HOME|~/.local/state /opencode-software-factory-native/receipts),
// nunca el estado activo de la fábrica ni la configuración del usuario.
// Un fallo del recibo nunca bloquea la herramienta ya ejecutada.
const stateRoot=process.env.XDG_STATE_HOME?resolve(process.env.XDG_STATE_HOME):join(homedir(),".local","state");
const receiptsDir=join(stateRoot,"opencode-software-factory-native","receipts");
const receiptsPath=join(receiptsDir,"receipts.jsonl");
const GENESIS="genesis";
const MAX_FIELD=2000;

function bound(value:unknown):string{
 if(typeof value!=="string")return "";
 return redactSecrets(value.slice(0,MAX_FIELD));
}
function entryHash(prevHash:string,body:string):string{
 return createHash("sha256").update(prevHash+"|"+body,"utf8").digest("hex");
}

async function main(){
 let raw="";
 process.stdin.setEncoding("utf8");
 for await(const chunk of process.stdin)raw+=chunk as string;
 // Modo verificación: comprueba la cadena completa y reporta alteraciones.
 if(process.env.FACTORY_RECEIPTS_VERIFY==="1"){
  if(!existsSync(receiptsPath)){process.stdout.write(JSON.stringify({entries:0,chainValid:true,note:"sin recibos"}));process.exit(0);}
  const lines=readFileSync(receiptsPath,"utf8").split("\n").filter(Boolean);
  let prev=GENESIS,badIndex=-1;
  for(let i=0;i<lines.length;i+=1){
   let entry:{prevHash?:unknown;entryHash?:unknown;receipt?:unknown};
   try{entry=JSON.parse(lines[i]!) as typeof entry;}catch{badIndex=i;break;}
   const body=JSON.stringify(entry.receipt);
   if(typeof entry.prevHash!=="string"||typeof entry.entryHash!=="string"||entry.prevHash!==prev||entryHash(prev,body)!==entry.entryHash){badIndex=i;break;}
   prev=entry.entryHash;
  }
  process.stdout.write(JSON.stringify({entries:lines.length,chainValid:badIndex<0,firstAlteredIndex:badIndex<0?null:badIndex,note:badIndex<0?"cadena íntegra: sin alteraciones detectadas":"alteración detectada: la cadena se rompe en la entrada "+badIndex}));
  process.exit(0);
 }
 try{
  const parsed=JSON.parse(raw) as Record<string,unknown>;
  const receipt={receivedAt:new Date().toISOString(),tool:typeof parsed.tool_name==="string"?parsed.tool_name:"desconocida",cwd:typeof parsed.cwd==="string"?parsed.cwd:"",sessionId:typeof parsed.session_id==="string"?parsed.session_id:null,provenance:"runtime",
   inputSummary:bound(JSON.stringify(parsed.tool_input??"")),
   outputSummary:bound(typeof parsed.tool_response==="string"?parsed.tool_response:JSON.stringify(parsed.tool_response??""))};
  mkdirSync(receiptsDir,{recursive:true,mode:0o700});
  chmodSync(receiptsDir,0o700);
  // Hash de encadenamiento: cada entrada sella la anterior.
  let prev=GENESIS;
  if(existsSync(receiptsPath)){
   const lines=readFileSync(receiptsPath,"utf8").split("\n").filter(Boolean);
   if(lines.length){try{const last=JSON.parse(lines[lines.length-1]!) as {entryHash?:unknown};if(typeof last.entryHash==="string")prev=last.entryHash;}catch{/* archivo corrupto: se continúa desde génesis y la verificación lo señalará */}}
  }
  const body=JSON.stringify(receipt);
  const record={prevHash:prev,entryHash:entryHash(prev,body),receipt};
  const fd=openSync(receiptsPath,"a",0o600);
  try{writeSync(fd,JSON.stringify(record)+"\n");}finally{closeSync(fd);}
  try{if((statSync(receiptsPath).mode&0o777)!==0o600)chmodSync(receiptsPath,0o600);}catch{}
  process.exit(0);
 }catch{
  process.stderr.write("[Auditor Software Factory] No se pudo emitir el recibo PostToolUse (best-effort; no bloquea la herramienta ejecutada).\n");
  process.exit(0);
 }
}
void main();
