import {execFile} from "node:child_process";
import {join} from "node:path";

// Ejecución del adaptador Claude como proceso HIJO (Fase B): único camino
// productivo. El padre (delegate/audit) fija un entorno explícito y acotado
// (HOME del ejecutor efímero, credencial efímera del gateway, URL loopback
// del gateway); jamás hereda el entorno del proceso MCP ni credenciales
// generales de proveedor. El token nunca va en argv, logs ni eventos: solo
// en el env del hijo y su hash en BD (router-guard.issueGatewayCredential).
export interface ClaudeSubprocessRequest{
 prompt:string; modelId:string; cwd:string; permissionProfile?:string; handoffs?:string[];
 timeoutMs:number;
}
export interface ClaudeSubprocessResult{
 text:string; requestedModelId:string; observedModelId:string|null; observedModelIds?:string[];
 usage:{inputTokens:number|null;outputTokens:number|null}|null; usageKnown:boolean;
 sessionId:string|null; events:string[]; modelId:string;
 authorizedTools:string[]; toolsUsed:string[];
}

/** Identidad de modelo (Fase B): el ejecutor FAMR exige el id exacto
 * `proveedor/modelo`, pero el gateway devuelve en `model` el modelo upstream
 * SIN prefijo de proveedor (passthrough Anthropic) o el id exacto solicitado
 * (traducción OpenAI del gateway. Se aceptan ambas formas y NINGUNA otra:
 * identidad desconocida o distinta bloquea (fail-closed). */
export function modelIdentityMatches(requested:string,observed:unknown):boolean{
 if(typeof observed!=="string"||!observed)return false;
 if(observed===requested)return true;
 const slash=requested.indexOf("/");
 return slash>0&&observed===requested.slice(slash+1);
}
/** ¿El gateway loopback está presente en el entorno de ESTE proceso? La ruta
 * SDK productiva exige gateway: sin él, jamás se heredan credenciales
 * generales ni se contacta directamente al proveedor. */
export function gatewayEnvPresent():boolean{
 const base=process.env.ANTHROPIC_BASE_URL??"";
 if(!base||!process.env.ANTHROPIC_API_KEY)return false;
 try{const u=new URL(base);return u.protocol==="http:"&&["127.0.0.1","localhost","::1"].includes(u.hostname)&&!u.username&&!u.password;}catch{return false;}
}
/** Entorno EXPLÍCITO para el proceso Claude Code del SDK (reemplaza, no
 * fusiona, el del padre): mínimo necesario + gateway efímero. Jamás claves
 * de proveedor ni estado administrativo: este proceso ya corre acotado por
 * el padre (delegate/audit) y el SDK solo recibe esta lista blanca. */
export function sdkChildEnv():Record<string,string>{
 const out:Record<string,string>={};
 const src=process.env;
 for(const k of ["PATH","HOME","XDG_DATA_HOME","XDG_STATE_HOME","XDG_CACHE_HOME","TMPDIR","LANG","LC_ALL","TZ","SHELL","ANTHROPIC_BASE_URL","ANTHROPIC_API_KEY","CLAUDE_CONFIG_DIR","FACTORY_CLAUDE_CODE_EXECUTABLE"]){
  const v=src[k];if(typeof v==="string"&&v)out[k]=v;
 }
 out.CLAUDE_AGENT_SDK_CLIENT_APP="software-factory-claude-adapter";
 // Deferred tool loading (tool_search) es incompatible con gateways no
 // Anthropic: OpenRouter rechaza 400 «At least one tool must have
 // defer_loading=false…» ante el shape diferido de Claude Code. Con
 // ENABLE_TOOL_SEARCH=false todas las herramientas autorizadas cargan
 // upfront (conjunto ya acotado por allowedTools/disallowedTools).
 out.ENABLE_TOOL_SEARCH="false";
 // P0 reviewer (evidencia sintética test_aux_request_fingerprint): el CLI
 // emite en paralelo una petición auxiliar de GENERACIÓN DE TÍTULO de sesión
 // ("You are naming a coding session…", tools=0) que aborta al terminar el
 // turno principal si aún no respondió; en el gateway eso es un
 // client-cancelled → settled_unknown → reconciliación fallida de TODA la
 // delegación pese a éxito del turno. En sesiones delegadas headless el
 // título es cosmético: se desactiva en el hijo del SDK (jamás en el
 // coordinador). Verificado sintéticamente: sin petición de título.
 out.CLAUDE_CODE_DISABLE_TERMINAL_TITLE="1";
 return out;
}
/** Valida que la URL del gateway sea loopback HTTP sin credenciales ni query.
 *  Una URL externa jamás es "gateway autorizado" por defecto: el gateway es
 *  local (127.0.0.1) y conserva las credenciales de proveedor. */
export function validateLoopbackGatewayUrl(raw:unknown):string|null{
 if(typeof raw!=="string"||!raw.trim()||raw.length>500)return null;
 let u:URL;try{u=new URL(raw);}catch{return null;}
 if(u.protocol!=="http:")return null;
 if(!["127.0.0.1","localhost","::1","[::1]"].includes(u.hostname))return null;
 if(u.username||u.password)return null;
 if(u.search||u.hash)return null;
 const path=u.pathname.replace(/\/+$/,"");
 return `http://127.0.0.1:${u.port||80}${path}`;
}

/**
 * Lanza el adaptador empaquetado (claude-adapter.mjs) como hijo.
 * `command` permite envolver con bwrap (lo construye el llamador vía
 * sandbox.buildSandboxCommand con binary=node y args=[adapterPath]).
 */
export function runClaudeViaAdapter(input:{
 adapterPath:string; request:ClaudeSubprocessRequest; env:Record<string,string>;
 signal?:AbortSignal; command?:{file:string;args:string[]};
}):Promise<ClaudeSubprocessResult>{
 const file=input.command?input.command.file:process.execPath;
 const args=input.command?input.command.args:[input.adapterPath];
 return new Promise((resolvePromise,rejectPromise)=>{
  let settled=false;
  const done=(fn:()=>void)=>{if(!settled){settled=true;fn();}};
  const child=execFile(file,args,{
   cwd:input.request.cwd, env:input.env,
   timeout:input.request.timeoutMs, signal:input.signal, maxBuffer:2_000_000,
  },(err,stdout,stderr)=>{
   if(err){
    const aborted=input.signal?.aborted===true;
    if(aborted){done(()=>rejectPromise(Error("cancelled")));return;}
    // Detalle diagnóstico (P1): exit code/señal/timeout distinguibles sin
    // secretos (stderr acotado y sin saltos; el llamador redacta al persistir).
    const e=err as {code?:unknown;signal?:unknown;killed?:boolean};
    const clean=(x:unknown):string=>String(x??"").replace(/\s+/g," ").trim().slice(-300);
    const tail=clean(stderr);
    // El adaptador reporta su error como JSON en STDOUT y sale con código 2:
    // sin leerlo, el diagnóstico perdía la causa real (doc 36: exit=2 opaco).
    let adapterCode="",adapterError="";
    try{const pj=JSON.parse(String(stdout??"")) as {error?:unknown;code?:unknown};if(typeof pj.code==="string")adapterCode=pj.code;if(typeof pj.error==="string")adapterError=clean(pj.error);}catch{}
    const msg="Claude: proceso adaptador fallido (exit="+String(e.code??"?")+", signal="+String(e.signal??"none")+", killed="+String(e.killed===true)+", timeoutMs="+input.request.timeoutMs+(adapterCode?(", adapterCode="+adapterCode):"")+(adapterError?(", adapterError="+adapterError):"")+(tail?(", stderr="+tail):"")+")";
    done(()=>rejectPromise(Error(msg)));
    return;
   }
   let parsed:ClaudeSubprocessResult&{error?:unknown;code?:unknown};
   try{parsed=JSON.parse(stdout) as typeof parsed;}catch{done(()=>rejectPromise(Error("Claude: salida del adaptador ilegible.")));return;}
   if(parsed.error!==undefined||typeof parsed.text!=="string"){
     const code=typeof parsed.code==="string"?parsed.code:"adapter_error";
     if(code==="cancelled")done(()=>rejectPromise(Error("cancelled")));
     else done(()=>rejectPromise(Error("Claude: adaptador rechazó la ejecución ("+code+"): "+String(parsed.error??"").replace(/\s+/g," ").trim().slice(-300))));
     return;
   }
   done(()=>resolvePromise(parsed));
  });
  child.stdin?.on("error",()=>{});
  child.stdin?.end(JSON.stringify(input.request));
 });
}

/** Ruta del adaptador junto a este módulo empaquetado (runtime/claude-adapter.mjs). */
export function adapterPathNear(moduleDir:string):string{
 return join(moduleDir,"claude-adapter.mjs");
}
