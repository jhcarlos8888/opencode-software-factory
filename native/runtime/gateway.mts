import {createServer} from "node:http";
import type {IncomingMessage,ServerResponse} from "node:http";

// D — Gateway Anthropic Messages AISLADO y mínimo (fase 2, contrato).
// Escucha SOLO en loopback; exige Bearer (valor en env del proceso
// FACTORY_GATEWAY_TOKEN, fijado por el operador); upstream ÚNICO
// autorizado por env (base OpenAI-compatible + clave por NOMBRE de env,
// jamás extraída de configuraciones de otros motores); lista de modelos
// permitidos por env; denegación por prefijo (por defecto `opencode/`:
// los endpoints de OpenCode Free NO son upstream de Claude Code).
// Traduce Anthropic ⇄ OpenAI-chat SOLO desde estructuras (tool_calls
// tipados); jamás inventa llamadas desde texto libre ni cambia de modelo
// a mitad de respuesta (una sola petición upstream por request).
// Verificado por contrato contra upstream local falso; SIN upstream real
// en esta fase ⇒ no declara compatibilidad real de ningún proveedor.
const PORT=Number(process.env.FACTORY_GATEWAY_PORT??"0");
const HOST="127.0.0.1";
const TOKEN=process.env.FACTORY_GATEWAY_TOKEN??"";
const UPSTREAM_BASE=(process.env.FACTORY_GATEWAY_UPSTREAM_BASE??"").replace(/\/+$/,"");
const UPSTREAM_KEY_ENV=process.env.FACTORY_GATEWAY_UPSTREAM_KEY_ENV??"";
const ALLOWED=new Set((process.env.FACTORY_GATEWAY_MODELS??"").split(",").map(s=>s.trim()).filter(Boolean));
const DENY_PREFIXES=(process.env.FACTORY_GATEWAY_DENY_PREFIXES??"opencode/").split(",").map(s=>s.trim()).filter(Boolean);
const MAX_BODY=1_000_000;
if(!TOKEN)throw Error("FACTORY_GATEWAY_TOKEN requerido (secreto del proceso, fijado por el operador); fail-closed.");
if(!Number.isInteger(PORT)||PORT<0||PORT>65535)throw Error("FACTORY_GATEWAY_PORT inválido.");
if(!UPSTREAM_BASE)throw Error("FACTORY_GATEWAY_UPSTREAM_BASE requerido (upstream único autorizado por env).");
if(!ALLOWED.size)throw Error("FACTORY_GATEWAY_MODELS requerido (lista cerrada de modelos).");

function anthropicError(res:ServerResponse,status:number,type:string,message:string,headers:Record<string,string>={}){
 if(res.headersSent)return;
 res.writeHead(status,{"content-type":"application/json",...headers});
 res.end(JSON.stringify({type:"error",error:{type,message}}));
}
function readBody(req:IncomingMessage):Promise<string>{
 return new Promise((resolveBody,reject)=>{
  const chunks:Buffer[]=[];let size=0;
  req.on("data",c=>{size+=(c as Buffer).length;if(size>MAX_BODY){reject(Error("body-too-large"));req.destroy();}else chunks.push(c as Buffer);});
  req.on("end",()=>resolveBody(Buffer.concat(chunks).toString()));
  req.on("error",reject);
 });
}
interface AnthropicBlock{type?:string;text?:string;tool_use_id?:string;content?:unknown;id?:string;name?:string;input?:unknown}
function translateMessages(body:Record<string,unknown>):Array<Record<string,unknown>>{
 const out:Array<Record<string,unknown>>=[];
 if(typeof body.system==="string"&&body.system)out.push({role:"system",content:body.system});
 const msgs=Array.isArray(body.messages)?body.messages:[];
 // tool_call_ids conocidos (de turnos assistant previos con tool_use) para no inventar resultados huérfanos.
 const knownToolIds=new Set<string>();
 for(const m of msgs){
  if(!m||typeof m!=="object")continue;
  const role=(m as {role?:string}).role;
  const content=(m as {content?:unknown}).content;
  if(typeof content==="string"){out.push({role:role==="assistant"?"assistant":"user",content});continue;}
  if(!Array.isArray(content))throw Error("invalid-content");
  if(role==="assistant"){
   let text="";const toolCalls:Array<Record<string,unknown>>=[];
   for(const b of content as AnthropicBlock[]){
    if(b.type==="text")text+=b.text??"";
    else if(b.type==="tool_use"){knownToolIds.add(String(b.id));toolCalls.push({id:String(b.id),type:"function",function:{name:String(b.name),arguments:JSON.stringify(b.input??{})}});}
    else throw Error("unsupported-assistant-block");
   }
   out.push({role:"assistant",content:text, ...(toolCalls.length?{tool_calls:toolCalls}:{})});
  }else{
   for(const b of content as AnthropicBlock[]){
    if(b.type==="text")out.push({role:"user",content:b.text??""});
    else if(b.type==="tool_result"){
     const id=String(b.tool_use_id??"");
     if(!knownToolIds.has(id))throw Error("orphan-tool-result"); // jamás inventar el tool_call al que respondería
     const c=b.content;
     out.push({role:"tool",tool_call_id:id,content:typeof c==="string"?c:JSON.stringify(c??"")});
    }else throw Error("unsupported-user-block");
   }
  }
 }
 return out;
}
function translateTools(body:Record<string,unknown>):Array<Record<string,unknown>>|undefined{
 if(!Array.isArray(body.tools)||!body.tools.length)return undefined;
 return body.tools.map(t=>{
  const tool=t as {name?:string;description?:string;input_schema?:unknown};
  if(typeof tool.name!=="string"||!tool.name)throw Error("invalid-tool");
  return {type:"function",function:{name:tool.name,description:tool.description??"",parameters:tool.input_schema??{type:"object",properties:{}}}};
 });
}
function toAnthropicContent(choice:Record<string,unknown>):{content:Array<Record<string,unknown>>;stopReason:string}{
 const msg=(choice.message??{}) as {content?:unknown;tool_calls?:Array<Record<string,unknown>>};
 const blocks:Array<Record<string,unknown>>=[];
 if(typeof msg.content==="string"&&msg.content)blocks.push({type:"text",text:msg.content});
 let hasTool=false;
 for(const tc of msg.tool_calls??[]){
  hasTool=true;
  const fn=(tc.function??{}) as {name?:string;arguments?:string};
  let input:unknown;
  try{input=JSON.parse(fn.arguments??"{}");}catch{throw Error("invalid-upstream-tool-arguments");}
  blocks.push({type:"tool_use",id:String(tc.id??""),name:String(fn.name??""),input});
 }
 const reason=choice.finish_reason==="tool_calls"||hasTool?"tool_use":choice.finish_reason==="length"?"max_tokens":"end_turn";
 return {content:blocks.length?blocks:[{type:"text",text:""}],stopReason:reason};
}
async function handle(req:IncomingMessage,res:ServerResponse):Promise<void>{
 const url=new URL(req.url??"/","http://127.0.0.1");
 if(req.method==="GET"&&url.pathname==="/healthz"){res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({ok:true,loopbackOnly:true,upstreamConfigured:true}));return;}
 if(url.pathname!=="/v1/messages"||req.method!=="POST"){anthropicError(res,404,"not_found_error","Gateway expone solo POST /v1/messages y GET /healthz.");return;}
 const auth=req.headers.authorization??"";
 if(auth!==`Bearer ${TOKEN}`){anthropicError(res,401,"authentication_error","Token de gateway ausente o inválido.",{"www-authenticate":"Bearer"});return;}
 let body:Record<string,unknown>;
 try{body=JSON.parse(await readBody(req)) as Record<string,unknown>;}catch(e){anthropicError(res,e instanceof Error&&e.message==="body-too-large"?413:400,"invalid_request_error","Cuerpo inválido o demasiado grande.");return;}
 const model=typeof body.model==="string"?body.model:"";
 if(!model||!ALLOWED.has(model)){anthropicError(res,404,"not_found_error",`Modelo no permitido por este gateway: ${model||"(vacío)"}`);return;}
 if(DENY_PREFIXES.some(p=>model.startsWith(p))){anthropicError(res,403,"permission_error","Prefijo denegado: endpoints excluidos por política (p. ej. OpenCode Free) no son upstream de Claude Code.");return;}
 let oaiMessages:Array<Record<string,unknown>>;let oaiTools:Array<Record<string,unknown>>|undefined;
 try{oaiMessages=translateMessages(body);oaiTools=translateTools(body);}catch(e){
  anthropicError(res,400,"invalid_request_error",e instanceof Error&&e.message==="orphan-tool-result"?"tool_result sin tool_use previo conocido; el gateway no inventa llamadas.":"Solicitud Anthropic no traducible: "+String((e as Error).message??e));return;
 }
 const stream=body.stream===true;
 const ac=new AbortController();
 res.on("close",()=>{if(!res.writableEnded)ac.abort();});
 const upstreamKey=UPSTREAM_KEY_ENV?process.env[UPSTREAM_KEY_ENV]??"":"";
 const upstreamBody:Record<string,unknown>={model,messages:oaiMessages,stream,...(oaiTools?{tools:oaiTools}:{})};
 if(typeof body.max_tokens==="number")upstreamBody.max_tokens=body.max_tokens;
 let up:Response;
 try{
  up=await fetch(`${UPSTREAM_BASE}/chat/completions`,{method:"POST",signal:ac.signal,headers:{"content-type":"application/json",...(upstreamKey?{authorization:`Bearer ${upstreamKey}`}:{})},body:JSON.stringify(upstreamBody)});
 }catch(e){
  if(ac.signal.aborted)return;
  anthropicError(res,502,"api_error","Upstream no alcanzable.");return;
 }
 if(!up.ok){
  const retry=up.headers.get("retry-after");
  const kind=up.status===429?"rate_limit_error":up.status===401||up.status===403?"permission_error":up.status===404?"not_found_error":"api_error";
  anthropicError(res,up.status===429?429:502,kind,`Upstream respondió HTTP ${up.status}.`,retry?{"retry-after":retry}:{});
  return;
 }
 const msgId="msg_"+Math.random().toString(36).slice(2,14);
 if(!stream){
  let data:Record<string,unknown>;
  try{data=JSON.parse(await up.text()) as Record<string,unknown>;}catch{anthropicError(res,502,"api_error","Respuesta upstream no JSON.");return;}
  const choice=((data.choices??[]) as Array<Record<string,unknown>>)[0];
  if(!choice){anthropicError(res,502,"api_error","Respuesta upstream sin choices.");return;}
  try{
   const {content,stopReason}=toAnthropicContent(choice);
   const usage=(data.usage??{}) as {prompt_tokens?:number;completion_tokens?:number};
   res.writeHead(200,{"content-type":"application/json"});
   res.end(JSON.stringify({id:msgId,type:"message",role:"assistant",model,content,stop_reason:stopReason,usage:{input_tokens:Number(usage.prompt_tokens??0),output_tokens:Number(usage.completion_tokens??0)}}));
  }catch{anthropicError(res,502,"api_error","Tool-call upstream inválido; no se inventa contenido ejecutable.");}
  return;
 }
 // Streaming: una sola petición upstream; sin cambio de modelo a mitad.
 res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
 const sendEv=(ev:string,obj:unknown)=>{res.write(`event: ${ev}\ndata: ${JSON.stringify(obj)}\n\n`);};
 sendEv("message_start",{type:"message_start",message:{id:msgId,type:"message",role:"assistant",model,content:[],stop_reason:null,usage:{input_tokens:0,output_tokens:0}}});
 sendEv("content_block_start",{type:"content_block_start",index:0,content_block:{type:"text",text:""}});
 let stopReason="end_turn";let outputTokens=0;let inputTokens=0;
 const toolAcc=new Map<number,{id:string;name:string;args:string}>();
 try{
  const reader=up.body?.getReader();if(!reader)throw Error("no-body");
  const dec=new TextDecoder();let buf="";
  const handleChunk=(chunk:Record<string,unknown>)=>{
   const choice=((chunk.choices??[]) as Array<Record<string,unknown>>)[0];
   if(chunk.usage&&typeof chunk.usage==="object"){const u=chunk.usage as {prompt_tokens?:number;completion_tokens?:number};inputTokens=Number(u.prompt_tokens??inputTokens);outputTokens=Number(u.completion_tokens??outputTokens);}
   if(!choice)return;
   const delta=(choice.delta??{}) as {content?:unknown;tool_calls?:Array<Record<string,unknown>>};
   if(typeof delta.content==="string"&&delta.content)sendEv("content_block_delta",{type:"content_block_delta",index:0,delta:{type:"text_delta",text:delta.content}});
   for(const tc of delta.tool_calls??[]){
    const idx=Number(tc.index??0);const fn=(tc.function??{}) as {name?:string;arguments?:string};
    const cur=toolAcc.get(idx)??{id:String(tc.id??""),name:"",args:""};
    if(tc.id)cur.id=String(tc.id);if(fn.name)cur.name+=fn.name;if(fn.arguments)cur.args+=fn.arguments;
    toolAcc.set(idx,cur);
   }
   if(choice.finish_reason==="tool_calls")stopReason="tool_use";
   else if(choice.finish_reason==="length")stopReason="max_tokens";
   else if(choice.finish_reason)stopReason="end_turn";
  };
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   buf+=dec.decode(value,{stream:true});
   let nl:boolean;
   do{
    const i=buf.indexOf("\n");nl=i>=0;
    if(nl){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(line.startsWith("data:")){const payload=line.slice(5).trim();if(payload&&payload!=="[DONE]")handleChunk(JSON.parse(payload) as Record<string,unknown>);}}
   }while(nl);
  }
  if(buf.trim().startsWith("data:")){const payload=buf.trim().slice(5).trim();if(payload&&payload!=="[DONE]")handleChunk(JSON.parse(payload) as Record<string,unknown>);}
 }catch(e){
  if(ac.signal.aborted){res.destroy();return;}
  stopReason="end_turn";
 }
 let blockIndex=1;
 for(const [,tc] of [...toolAcc.entries()].sort((a,b)=>a[0]-b[0])){
  let input:unknown;try{input=JSON.parse(tc.args||"{}");}catch{input={};}
  sendEv("content_block_start",{type:"content_block_start",index:blockIndex,content_block:{type:"tool_use",id:tc.id,name:tc.name,input}});
  sendEv("content_block_delta",{type:"content_block_delta",index:blockIndex,delta:{type:"input_json_delta",partial_json:tc.args}});
  sendEv("content_block_stop",{type:"content_block_stop",index:blockIndex});
  blockIndex++;
 }
 if(toolAcc.size)stopReason="tool_use";
 sendEv("content_block_stop",{type:"content_block_stop",index:0});
 sendEv("message_delta",{type:"message_delta",delta:{stop_reason:stopReason},usage:{output_tokens:outputTokens,input_tokens:inputTokens}});
 sendEv("message_stop",{type:"message_stop"});
 res.end();
}
const server=createServer((req,res)=>{handle(req,res).catch(()=>{try{anthropicError(res,500,"api_error","Error interno del gateway.");}catch{}});});
server.listen(PORT,HOST,()=>{
 const addr=server.address();
 console.log(JSON.stringify({gateway:"factory-anthropic-messages",host:HOST,port:typeof addr==="object"&&addr?addr.port:PORT,upstreamConfigured:true,models:[...ALLOWED]}));
});
