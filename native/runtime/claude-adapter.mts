import {accessSync,constants,mkdirSync,renameSync,statSync,writeFileSync} from "node:fs";
import {homedir} from "node:os";
import {join,isAbsolute,dirname} from "node:path";
/** Ejecutable Claude Code para el SDK: el binario nativo empaquetado viaja
 * en el paquete opcional del SDK y NO en el bundle de esbuild (buscarlo
 * relativo al bundle falla fuera del checkout). Se resuelve, en orden:
 * FACTORY_CLAUDE_CODE_EXECUTABLE (absoluto, ejecutable, fijado por el
 * operador del proceso padre), `claude` en PATH, ~/.local/bin/claude.
 * Sin resolución se deja el defecto del SDK (fallará cerrado si no hay
 * binario nativo junto al bundle). Jamás se descarga nada. */
export function resolveClaudeExecutable():string|undefined{
 const isExec=(p:string):boolean=>{try{accessSync(p,constants.X_OK);return statSync(p).isFile();}catch{return false;}};
 const override=process.env.FACTORY_CLAUDE_CODE_EXECUTABLE;
 if(override&&isAbsolute(override)&&isExec(override))return override;
 for(const dir of (process.env.PATH??"").split(":").filter(Boolean)){const c=join(dir,"claude");if(isExec(c))return c;}
 const homeBin=join(homedir(),".local","bin","claude");
 return isExec(homeBin)?homeBin:undefined;
}
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
// FAMR fase 3 A4/B: el SDK real se importa estáticamente y build.py lo
// EMPAQUETA en el artefacto (alias a la dependencia fijada del lockfile),
// de modo que el plugin instalado lo resuelve sin rutas del checkout.
// Si ni así carga, el error de resolución es visible (probe), jamás un
// éxito fingido.
import {query as sdkQuery} from "@anthropic-ai/claude-agent-sdk";

export class ClaudeAdapterNotImplemented extends Error{
 code="claude_engine_not_implemented_productively";
 constructor(){super("claude_engine_not_implemented_productively: sin queryFn de contrato; la ruta SDK real exige gates del ejecutor (fail-closed en esta capa).");}
}
export interface ClaudeNativeRequest{
 prompt:string; modelId:string; cwd:string;
 permissionProfile?:string; handoffs?:string[];
 signal?:AbortSignal; timeoutMs?:number;
 // MCP externos proporcionales (paridad Misión III): el padre (delegate)
 // adjunta servidores por agente; el adaptador jamás los inventa.
 mcpServers?:Record<string,unknown>; mcpTools?:string[];
}
import {modelIdentityMatches,gatewayEnvPresent,sdkChildEnv} from "./claude-subprocess.mjs";
export {modelIdentityMatches,gatewayEnvPresent,sdkChildEnv} from "./claude-subprocess.mjs";
export interface ClaudeNativeResult{
 text:string;                            // SOLO respuesta final del SDK (campo result del evento terminal)
 transcriptText?:string;                // evidencia: todas las narraciones de asistente concatenadas
 structuredOutput?:unknown;             // SDK 0.3.322: tal cual del terminal; no sustituye a text
 stopReason?:string|null;
 truncated?:boolean;
 requestedModelId:string;
 observedModelId:string|null;              // jamás fabricado desde requested
 observedModelIds:string[];                // TODAS las identidades observadas por turno (Fase I §I.1)
 usage:{inputTokens:number|null;outputTokens:number|null;cacheReadTokens?:number|null;cacheCreationTokens?:number|null}|null;
 usageKnown:boolean;
 sessionId:string|null; events:string[];
 modelId:string;                            // = requested (compat. con invocadores)
 engine:"claude"; provenance:"runtime";
 authorizedTools:string[];                  // permitidas por política
 toolsUsed:string[];                        // realmente observadas ({} si ninguna)
}
export type ClaudeQueryFn=(req:ClaudeNativeRequest&{tools:string[];disallowedTools:string[];abortSignal:AbortSignal})=>Promise<Partial<ClaudeNativeResult>&{text:string}>;
const READONLY_TOOLS=["Read","Grep","Glob","LS"];
const WRITE_TOOLS=["Write","Edit","MultiEdit","Bash","NotebookEdit"];
export function cancelledError():Error{return Error("cancelled");}

// ── Colector de eventos del SDK (Misión VI §1) ─────────────────────────────────
// Separa transcript (todo el texto de asistente, incluidos turnos narrativos
// previos a herramientas), respuesta final (campo result del evento terminal
// exitoso) y evidencia (identidades por turno, herramientas, uso/caché).
// El parser/exportador jamás fabrica JSON: si el stream termina sin un
// evento terminal exitoso, finish() falla cerrado.
export interface SdkCollected{
 text:string; transcriptText:string; resultText:string|null; structuredOutput:unknown;
 stopReason:string|null; truncated:boolean; terminalOk:boolean;
 sessionId:string|null; events:string[]; toolsUsed:string[];
 observedModelId:string|null; observedModelIds:string[];
 usage:{inputTokens:number|null;outputTokens:number|null;cacheReadTokens?:number|null;cacheCreationTokens?:number|null}|null;
}
export function createSdkCollector(){
 let transcriptText="",resultText:string|null=null,structuredOutput:unknown=null,sessionId:string|null=null,observedModelId:string|null=null;
 let stopReason:string|null=null,terminalOk=false;
 const events:string[]=[];const toolsUsed:string[]=[];const observedModelIds:string[]=[];
 const noteModel=(m:unknown)=>{if(typeof m==="string"&&m){observedModelId=m;if(!observedModelIds.includes(m))observedModelIds.push(m);}};
 let resultUsage:{inputTokens:number|null;outputTokens:number|null;cacheReadTokens?:number|null;cacheCreationTokens?:number|null}|null=null;
 let sumIn=0,sumOut=0,curIn:number|null=null,curOut=0,sawUsage=false;
 const num=(v:unknown):number|null=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
 const push=(msg:Record<string,unknown>)=>{
  events.push(String(msg.type??"message"));
  if(typeof msg.session_id==="string")sessionId=msg.session_id;
  if(typeof msg.sessionId==="string")sessionId=msg.sessionId;
  const inner=(msg.message&&typeof msg.message==="object"?msg.message:{} ) as {model?:unknown;content?:unknown;usage?:{input_tokens?:unknown;output_tokens?:unknown;cache_read_input_tokens?:unknown;cache_creation_input_tokens?:unknown}};
  noteModel(inner.model);
  if(Array.isArray(inner.content))for(const b of inner.content){
   if(b&&typeof b==="object"){
    const bb=b as {type?:string;text?:string;name?:string};
    if(bb.type==="text")transcriptText+=String(bb.text??"");
    if(bb.type==="tool_use"&&typeof bb.name==="string"&&!toolsUsed.includes(bb.name))toolsUsed.push(bb.name);
   }
  }
  if(msg.type==="message_start"&&inner.usage){curIn=num(inner.usage.input_tokens);curOut=num(inner.usage.output_tokens)??0;}
  if(msg.type==="message_delta"){const d=(msg as {usage?:{output_tokens?:unknown}}).usage;const o=d?num(d.output_tokens):null;if(o!==null)curOut=o;
   const delta=(msg as {delta?:{stop_reason?:unknown}}).delta;if(typeof delta?.stop_reason==="string")stopReason=delta.stop_reason;}
  if(msg.type==="message_stop"){if(curIn!==null||curOut>0){sumIn+=curIn??0;sumOut+=curOut;sawUsage=true;}curIn=null;curOut=0;}
  const topUsage=(msg as {usage?:{input_tokens?:unknown;output_tokens?:unknown;cache_read_input_tokens?:unknown;cache_creation_input_tokens?:unknown}}).usage;
  if(msg.type==="result"){
   const subtype=(msg as {subtype?:unknown}).subtype;
   const isErr=(msg as {is_error?:unknown}).is_error;
   if(subtype!=="success"||isErr===true){
    const errs=Array.isArray((msg as {errors?:unknown}).errors)?((msg as {errors:unknown[]}).errors).map(String).join(" | ").slice(0,300):"";
    const resText=typeof (msg as {result?:unknown}).result==="string"?String((msg as {result:string}).result).slice(0,300):"";
    throw Error("sdk_result_not_success: subtype="+String(subtype)+" is_error="+String(isErr)+(errs?" errors="+errs:"")+(resText?" result="+resText:""));
   }
   terminalOk=true;
   const rt=(msg as {result?:unknown}).result;
   resultText=typeof rt==="string"?rt:null;
   // Misión VII §6: SDK 0.3.322 declara structured_output?:unknown en el
   // resultado terminal. Se expone tal cual (jamás como text ni sustituto):
   // su uso contractual exige outputFormat pactado, no activo en esta ruta.
   if("structured_output" in msg)structuredOutput=(msg as {structured_output?:unknown}).structured_output;
   const sr=(msg as {stop_reason?:unknown}).stop_reason;
   if(typeof sr==="string")stopReason=sr;
   if(topUsage){resultUsage={inputTokens:num(topUsage.input_tokens),outputTokens:num(topUsage.output_tokens),cacheReadTokens:num(topUsage.cache_read_input_tokens),cacheCreationTokens:num(topUsage.cache_creation_input_tokens)};}
   else if(sawUsage){resultUsage={inputTokens:sumIn,outputTokens:sumOut};}
  }
  noteModel((msg as {model?:unknown}).model);
 };
 const finish=():SdkCollected=>{
  // Misión VI §1: sin evento terminal exitoso NO hay éxito (un stream que
  // termina sin result success es parcial/error, jamás se entrega como tal).
  if(!terminalOk)throw Error("sdk_terminal_missing: el stream terminó sin evento result/subtype=success; salida no entregable");
  if(typeof resultText!=="string")throw Error("sdk_result_missing: el evento terminal exitoso no trae result:string");
  const truncated=stopReason==="max_tokens";
  if(truncated)throw Error("sdk_truncated: stop_reason=max_tokens; la respuesta final puede estar incompleta y no se entrega como éxito");
  const usage=resultUsage??(sawUsage?{inputTokens:sumIn,outputTokens:sumOut}:null);
  // text = SOLO la respuesta final auténtica del SDK (campo result). El
  // transcript completo (narraciones intermedias) queda en transcriptText
  // como evidencia, jamás mezclado con la salida contractual.
  return {text:resultText,transcriptText,resultText,structuredOutput,stopReason,truncated,terminalOk,sessionId,events,toolsUsed,observedModelId,observedModelIds,usage};
 };
 return {push,finish};
}
/** Escribe el checkpoint terminal si el padre fijó FACTORY_ADAPTER_CHECKPOINT_PATH. */
function writeCheckpointPayload(payload:unknown):void{
 const path=process.env.FACTORY_ADAPTER_CHECKPOINT_PATH;
 if(!path)return;
 try{
  mkdirSync(dirname(path),{recursive:true});
  const tmp=path+".tmp-"+process.pid;
  writeFileSync(tmp,JSON.stringify(payload),{mode:0o600});
  renameSync(tmp,path);
 }catch{/* best-effort: jamás romper la ejecución por el checkpoint */}
}
function writeTerminalCheckpoint(collector:ReturnType<typeof createSdkCollector>):void{
 try{
  const c=collector.finish();
  writeCheckpointPayload({terminal:true,finishedAt:new Date().toISOString(),result:{text:c.text,transcriptText:c.transcriptText,resultText:c.resultText,structuredOutput:c.structuredOutput,stopReason:c.stopReason,truncated:c.truncated,usage:c.usage,sessionId:c.sessionId,events:c.events,observedModelId:c.observedModelId,observedModelIds:c.observedModelIds,toolsUsed:c.toolsUsed}});
 }catch{/* finish() puede fallar si el result no era exitoso: sin checkpoint */}
}

export async function collectSdkMessages(msgs:AsyncIterable<Record<string,unknown>>):Promise<SdkCollected>{
 const c=createSdkCollector();
 for await(const m of msgs)c.push(m);
 return c.finish();
}

export async function runClaudeNative(req:ClaudeNativeRequest,queryFn?:ClaudeQueryFn):Promise<ClaudeNativeResult>{
 if(typeof req.prompt!=="string"||!req.prompt.trim()||req.prompt.length>100000)throw Error("Invalid prompt");
 if(typeof req.modelId!=="string"||!req.modelId.trim()||req.modelId.length>200)throw Error("Invalid modelId");
 let st;try{st=statSync(req.cwd);}catch{throw Error("Invalid cwd");}
 if(!st.isDirectory())throw Error("cwd must be a directory");
 if(req.signal?.aborted)throw cancelledError();
 const readOnly=(req.permissionProfile??"read-only")==="read-only";
 const mcpTools=Array.isArray(req.mcpTools)?req.mcpTools.map(String):[];
 if(mcpTools.some(t=>!/^mcp__[a-z0-9_-]+__[a-z0-9_-]+$/i.test(t)||mcpTools.length>64))throw Error("MCP tools inválidas en la petición (fail-closed)");
 if(mcpTools.length&&!req.mcpServers)throw Error("MCP tools sin servidores adjuntos (fail-closed)");
 const tools=[...(readOnly?READONLY_TOOLS:[...READONLY_TOOLS,...WRITE_TOOLS]),...mcpTools];
 const disallowedTools=readOnly?[...WRITE_TOOLS]:[];
 // B: AbortController interno conectado a la señal del llamador Y al SDK,
 // con timeout propio (el padre también mata el proceso; doble barrera).
 const ac=new AbortController();
 const onAbort=()=>ac.abort();
 if(req.signal)req.signal.addEventListener("abort",onAbort,{once:true});
 let timedOut=false;let timer:ReturnType<typeof setTimeout>|undefined;
 if(typeof req.timeoutMs==="number"&&Number.isSafeInteger(req.timeoutMs)&&req.timeoutMs>0){
  timer=setTimeout(()=>{timedOut=true;ac.abort();},req.timeoutMs);
 }
 let fn=queryFn;
 if(!fn){
  fn=async (r)=>{
   // Ruta productiva SOLO vía gateway loopback con credencial efímera del
   // proceso (lo fija el padre). Sin gateway: fail-closed — jamás SDK directo
   // con las credenciales generales del entorno (Fase B).
   if(!gatewayEnvPresent())throw Error("claude_gateway_required: la ruta SDK productiva exige ANTHROPIC_BASE_URL loopback del gateway FAMR y credencial efímera de ejecución; ruta directa bloqueada.");
   const prompt=(r.handoffs?.length?("HANDOFFS:\n"+r.handoffs.join("\n---\n")+"\n\n"):"")+r.prompt;
   const collector=createSdkCollector();
   const claudeExe=resolveClaudeExecutable();
   const stream=sdkQuery({prompt,options:{
    model:r.modelId,cwd:r.cwd,tools:r.tools,disallowedTools:r.disallowedTools,
    // Read-only: tools cerradas (sin Write/Edit/Bash; solo MCP adjuntos
    // explícitos) + sandbox RO del padre. permissionMode "default" (no
    // "plan"): el modo plan impide EJECUTAR incluso lecturas MCP adjuntas
    // (Context7 verificado 2026-12-12: el hijo solo narraba el plan); la
    // clausura real la dan allowedTools + sandbox + validación post-hoc.
    allowedTools:r.tools,permissionMode:readOnly?"default":"dontAsk",abortController:ac,
    env:sdkChildEnv(),settingSources:[],skills:[],maxTurns:25,
    ...(req.mcpServers?{mcpServers:req.mcpServers}:{}),
    ...(claudeExe?{pathToClaudeCodeExecutable:claudeExe}:{}),
   }});
   for await(const msg of stream as AsyncIterable<Record<string,unknown>>){
    if(ac.signal.aborted)throw cancelledError();
    collector.push(msg);
    // Checkpoint durable (P1): al recibirse el evento terminal result del
    // SDK se persiste atómicamente el resultado auténtico completo ANTES de
    // seguir esperando el cierre del stream. Si el transporte padre↔hijo
    // muere después (timeout/kill), el runtime recupera este resultado
    // terminal sin reejecutar inferencia. Jamás fragmentos parciales: solo
    // un result terminal exitoso (finish() lo exige) genera checkpoint.
    if(msg.type==="result")writeTerminalCheckpoint(collector);
   }
   if(ac.signal.aborted)throw cancelledError();
   const c=collector.finish();
   return {text:c.text,transcriptText:c.transcriptText,resultText:c.resultText,structuredOutput:c.structuredOutput,stopReason:c.stopReason,truncated:c.truncated,usage:c.usage,sessionId:c.sessionId,events:c.events,observedModelId:c.observedModelId,observedModelIds:c.observedModelIds,toolsUsed:c.toolsUsed};
  };
 }
 try{
  const out=await fn({...req,tools,disallowedTools,abortSignal:ac.signal});
  if(timedOut)throw Error("timeout");
  if(ac.signal.aborted)throw cancelledError();
  if(!out||typeof out.text!=="string")throw Error("Invalid adapter result: text required");
  // Herramientas observadas fuera del conjunto autorizado: rechazo
  // (fail-closed) — un resultado con herramientas no permitidas jamás se
  // entrega como éxito, aunque el texto parezca válido.
  const usedNow=Array.isArray(out.toolsUsed)?out.toolsUsed.map(String):[];
  const rogue=usedNow.filter(t=>!tools.includes(t));
  if(rogue.length)throw Error("tool_not_authorized: "+rogue.join(","));
  const usageRaw=out.usage??null;
  const okNum=(v:unknown):number|null=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
  const usage=usageRaw?{inputTokens:okNum(usageRaw.inputTokens),outputTokens:okNum(usageRaw.outputTokens),cacheReadTokens:okNum(usageRaw.cacheReadTokens),cacheCreationTokens:okNum(usageRaw.cacheCreationTokens)}:null;
  const usageKnown=usage!==null&&usage.inputTokens!==null&&usage.outputTokens!==null;
  const observedIds=Array.isArray(out.observedModelIds)?out.observedModelIds.map(String).filter(Boolean):(typeof out.observedModelId==="string"&&out.observedModelId?[out.observedModelId]:[]);
  const validated={
   text:out.text, transcriptText:typeof out.transcriptText==="string"?out.transcriptText:out.text,
   stopReason:typeof out.stopReason==="string"?out.stopReason:null, truncated:out.truncated===true, structuredOutput:out.structuredOutput??null,
   usage, usageKnown,
   requestedModelId:req.modelId,
   observedModelId:typeof out.observedModelId==="string"?out.observedModelId:(observedIds.length?observedIds[observedIds.length-1]:null),
   observedModelIds:observedIds,
   sessionId:typeof out.sessionId==="string"?out.sessionId:null,
   events:Array.isArray(out.events)?out.events.map(String):[],
   modelId:req.modelId, engine:"claude", provenance:"runtime",
   authorizedTools:tools,
   toolsUsed:Array.isArray(out.toolsUsed)?out.toolsUsed.map(String):[],
  };
  // Segundo punto de escritura: tras validar, antes de entregar al padre.
  writeCheckpointPayload({terminal:true,finishedAt:new Date().toISOString(),result:{text:validated.text,transcriptText:validated.transcriptText,resultText:validated.resultText,structuredOutput:validated.structuredOutput,stopReason:validated.stopReason,truncated:validated.truncated,usage:validated.usage,sessionId:validated.sessionId,events:validated.events,observedModelId:validated.observedModelId,observedModelIds:validated.observedModelIds,toolsUsed:validated.toolsUsed}});
  return validated;
 }catch(e){
  if(timedOut&&!(e instanceof Error&&e.message==="cancelled"))throw Error("timeout");
  throw e;
 }finally{
  if(timer)clearTimeout(timer);
  if(req.signal)req.signal.removeEventListener("abort",onAbort);
 }
}
export function sdkResolutionProbe():{sdkResolved:boolean;queryType:string}{
 return {sdkResolved:typeof sdkQuery==="function",queryType:typeof sdkQuery};
}
async function main(): Promise<void>{
 const chunks:Buffer[]=[];for await(const c of process.stdin)chunks.push(c as Buffer);
 const req=JSON.parse(Buffer.concat(chunks).toString()) as ClaudeNativeRequest&{probe?:boolean};
 if(req.probe){process.stdout.write(JSON.stringify({probe:true,...sdkResolutionProbe()})+"\n");return;}
 let fn:ClaudeQueryFn|undefined;
 const modPath=process.env.FACTORY_NATIVE_CLAUDE_QUERY_MODULE;
 if(modPath){
  const mod=await import(pathToFileURL(resolve(modPath)).href) as {queryClaudeNative?:unknown;default?:unknown};
  const candidate=mod.queryClaudeNative??mod.default;
  if(typeof candidate!=="function")throw Error("query module must export queryClaudeNative");
  fn=candidate as ClaudeQueryFn;
 }
 const result=await runClaudeNative(req,fn);
 process.stdout.write(JSON.stringify(result)+"\n");
}
const isMain=process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href;
if(isMain){
 main().catch(e=>{
  const code=e instanceof ClaudeAdapterNotImplemented?e.code:(e instanceof Error&&e.message==="cancelled"?"cancelled":"adapter_error");
  process.stdout.write(JSON.stringify({error:String(e instanceof Error?e.message:e),code})+"\n");
  try{process.stderr.write("adapter_error code="+code+" "+String(e instanceof Error?e.message:e)+"\n");}catch{}
  process.exit(code==="claude_engine_not_implemented_productively"?3:2);
 });
}
