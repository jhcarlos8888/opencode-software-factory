import {statSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";

// C — Adaptador productivo Claude (extracción progresiva, fase 2).
// Interfaz explícita y reutilizable SIN acoplamiento a RuntimeState:
// runClaudeNative({prompt, modelId, cwd, permissionProfile, handoffs,
// signal, queryFn?}). Sin queryFn inyectada ni SDK disponible ⇒
// claude_engine_not_implemented_productively (fail-closed, jamás éxito
// simulado). Con SDK real instalado se usa su query() (ruta NO verificada
// contra proveedor en esta fase); con queryFn de contrato (tests) se
// verifica identidad/herramientas/handoffs/cancelación/consumo/errores
// SIN declararlo certificación real.
export class ClaudeAdapterNotImplemented extends Error{
 code="claude_engine_not_implemented_productively";
 constructor(){super("claude_engine_not_implemented_productively: SDK no disponible ni queryFn de contrato inyectada; fail-closed.");}
}
export interface ClaudeNativeRequest{
 prompt:string; modelId:string; cwd:string;
 permissionProfile?:string; handoffs?:string[];
 signal?:AbortSignal;
}
export interface ClaudeNativeResult{
 text:string; usage:{inputTokens:number;outputTokens:number}|null; usageKnown:boolean;
 sessionId:string|null; events:string[]; modelId:string; engine:"claude"; provenance:"runtime";
 toolsUsed:string[];
}
export type ClaudeQueryFn=(req:ClaudeNativeRequest&{tools:string[];disallowedTools:string[]})=>Promise<Partial<ClaudeNativeResult>&{text:string}>;
const READONLY_TOOLS=["Read","Grep","Glob","LS"];
const WRITE_TOOLS=["Write","Edit","MultiEdit","Bash","NotebookEdit"];
export async function runClaudeNative(req:ClaudeNativeRequest,queryFn?:ClaudeQueryFn):Promise<ClaudeNativeResult>{
 if(typeof req.prompt!=="string"||!req.prompt.trim()||req.prompt.length>100000)throw Error("Invalid prompt");
 if(typeof req.modelId!=="string"||!req.modelId.trim()||req.modelId.length>200)throw Error("Invalid modelId");
 let st;try{st=statSync(req.cwd);}catch{throw Error("Invalid cwd");}
 if(!st.isDirectory())throw Error("cwd must be a directory");
 if(req.signal?.aborted)throw Error("cancelled");
 const readOnly=(req.permissionProfile??"read-only")==="read-only";
 const tools=readOnly?[...READONLY_TOOLS]:[...READONLY_TOOLS,...WRITE_TOOLS];
 const disallowedTools=readOnly?[...WRITE_TOOLS]:[];
 let fn=queryFn;
 if(!fn){
  try{
   const sdk=await import(/* @vite-ignore */ "@anthropic-ai/claude-agent-sdk") as {query?:unknown};
   if(typeof sdk.query!=="function")throw new ClaudeAdapterNotImplemented();
   const sdkQuery=sdk.query as (args:unknown)=>AsyncIterable<Record<string,unknown>>;
   fn=async (r)=>{
    if(r.signal?.aborted)throw Error("cancelled");
    const prompt=(r.handoffs?.length?("HANDOFFS:\n"+r.handoffs.join("\n---\n")+"\n\n"):"")+r.prompt;
    let text="",sessionId:string|null=null,usage:{inputTokens:number;outputTokens:number}|null=null;const events:string[]=[];
    for await(const msg of sdkQuery({prompt,options:{model:r.modelId,cwd:r.cwd,tools:r.tools,disallowedTools:r.disallowedTools,permissionMode:readOnly?"plan":"default",abortController:undefined}})){
     events.push(String(msg.type??"message"));
     if(msg.session_id)sessionId=String(msg.session_id);
     const content=msg.message&&typeof msg.message==="object"?(msg.message as {content?:unknown}).content:null;
     if(Array.isArray(content))for(const b of content)if(b&&typeof b==="object"&&(b as {type?:string}).type==="text")text+=String((b as {text?:string}).text??"");
     const u=(msg as {usage?:{input_tokens?:number;output_tokens?:number}}).usage;
     if(u)usage={inputTokens:Number(u.input_tokens??0),outputTokens:Number(u.output_tokens??0)};
     if(r.signal?.aborted)throw Error("cancelled");
    }
    return {text,usage,sessionId,events};
   };
  }catch(e){
   if(e instanceof ClaudeAdapterNotImplemented)throw e;
   throw new ClaudeAdapterNotImplemented();
  }
 }
 const out=await fn({...req,tools,disallowedTools});
 if(req.signal?.aborted)throw Error("cancelled");
 if(!out||typeof out.text!=="string")throw Error("Invalid adapter result: text required");
 const usage=out.usage&&typeof out.usage.inputTokens==="number"&&typeof out.usage.outputTokens==="number"?out.usage:null;
 return {
  text:out.text, usage, usageKnown:usage!==null,
  sessionId:typeof out.sessionId==="string"?out.sessionId:null,
  events:Array.isArray(out.events)?out.events.map(String):[],
  modelId:req.modelId, engine:"claude", provenance:"runtime",
  toolsUsed:Array.isArray(out.toolsUsed)?out.toolsUsed.map(String):tools,
 };
}

// CLI de contrato: JSON por stdin → JSON por stdout (para pruebas sin
// importar el bundle). QueryFn desde FACTORY_NATIVE_CLAUDE_QUERY_MODULE.
async function main(): Promise<void>{
 const chunks:Buffer[]=[];for await(const c of process.stdin)chunks.push(c as Buffer);
 const req=JSON.parse(Buffer.concat(chunks).toString()) as ClaudeNativeRequest;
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
  process.exit(code==="claude_engine_not_implemented_productively"?3:2);
 });
}
