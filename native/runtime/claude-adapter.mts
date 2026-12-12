import {statSync} from "node:fs";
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
 signal?:AbortSignal;
}
export interface ClaudeNativeResult{
 text:string;
 requestedModelId:string;
 observedModelId:string|null;              // jamás fabricado desde requested
 usage:{inputTokens:number|null;outputTokens:number|null}|null;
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
export async function runClaudeNative(req:ClaudeNativeRequest,queryFn?:ClaudeQueryFn):Promise<ClaudeNativeResult>{
 if(typeof req.prompt!=="string"||!req.prompt.trim()||req.prompt.length>100000)throw Error("Invalid prompt");
 if(typeof req.modelId!=="string"||!req.modelId.trim()||req.modelId.length>200)throw Error("Invalid modelId");
 let st;try{st=statSync(req.cwd);}catch{throw Error("Invalid cwd");}
 if(!st.isDirectory())throw Error("cwd must be a directory");
 if(req.signal?.aborted)throw cancelledError();
 const readOnly=(req.permissionProfile??"read-only")==="read-only";
 const tools=readOnly?[...READONLY_TOOLS]:[...READONLY_TOOLS,...WRITE_TOOLS];
 const disallowedTools=readOnly?[...WRITE_TOOLS]:[];
 // B: AbortController interno conectado a la señal del llamador Y al SDK.
 const ac=new AbortController();
 const onAbort=()=>ac.abort();
 if(req.signal)req.signal.addEventListener("abort",onAbort,{once:true});
 let fn=queryFn;
 if(!fn){
  fn=async (r)=>{
   const prompt=(r.handoffs?.length?("HANDOFFS:\n"+r.handoffs.join("\n---\n")+"\n\n"):"")+r.prompt;
   let text="",sessionId:string|null=null,observedModelId:string|null=null;
   let usage:{inputTokens:number|null;outputTokens:number|null}|null=null;
   const events:string[]=[];const toolsUsed:string[]=[];
   const stream=sdkQuery({prompt,options:{model:r.modelId,cwd:r.cwd,tools:r.tools,disallowedTools:r.disallowedTools,permissionMode:readOnly?"plan":"default",abortController:ac}});
   for await(const msg of stream as AsyncIterable<Record<string,unknown>>){
    if(ac.signal.aborted)throw cancelledError();
    events.push(String(msg.type??"message"));
    if(typeof msg.session_id==="string")sessionId=msg.session_id;
    const inner=(msg.message&&typeof msg.message==="object"?msg.message:{} ) as {model?:unknown;content?:unknown;usage?:{input_tokens?:unknown;output_tokens?:unknown}};
    if(typeof inner.model==="string")observedModelId=inner.model;
    if(Array.isArray(inner.content))for(const b of inner.content){
     if(b&&typeof b==="object"){
      const bb=b as {type?:string;text?:string;name?:string};
      if(bb.type==="text")text+=String(bb.text??"");
      if(bb.type==="tool_use"&&typeof bb.name==="string"&&!toolsUsed.includes(bb.name))toolsUsed.push(bb.name);
     }
    }
    if(inner.usage)usage={inputTokens:typeof inner.usage.input_tokens==="number"?inner.usage.input_tokens:null,outputTokens:typeof inner.usage.output_tokens==="number"?inner.usage.output_tokens:null};
    const topUsage=(msg as {usage?:{input_tokens?:unknown;output_tokens?:unknown}}).usage;
    if(topUsage)usage={inputTokens:typeof topUsage.input_tokens==="number"?topUsage.input_tokens:null,outputTokens:typeof topUsage.output_tokens==="number"?topUsage.output_tokens:null};
   }
   if(ac.signal.aborted)throw cancelledError();
   return {text,usage,sessionId,events,observedModelId,toolsUsed};
  };
 }
 try{
  const out=await fn({...req,tools,disallowedTools,abortSignal:ac.signal});
  if(ac.signal.aborted)throw cancelledError();
  if(!out||typeof out.text!=="string")throw Error("Invalid adapter result: text required");
  const usageRaw=out.usage??null;
  const usage=usageRaw?{inputTokens:typeof usageRaw.inputTokens==="number"?usageRaw.inputTokens:null,outputTokens:typeof usageRaw.outputTokens==="number"?usageRaw.outputTokens:null}:null;
  const usageKnown=usage!==null&&usage.inputTokens!==null&&usage.outputTokens!==null;
  return {
   text:out.text, usage, usageKnown,
   requestedModelId:req.modelId,
   observedModelId:typeof out.observedModelId==="string"?out.observedModelId:null,
   sessionId:typeof out.sessionId==="string"?out.sessionId:null,
   events:Array.isArray(out.events)?out.events.map(String):[],
   modelId:req.modelId, engine:"claude", provenance:"runtime",
   authorizedTools:tools,
   toolsUsed:Array.isArray(out.toolsUsed)?out.toolsUsed.map(String):[],
  };
 }finally{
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
  process.exit(code==="claude_engine_not_implemented_productively"?3:2);
 });
}
