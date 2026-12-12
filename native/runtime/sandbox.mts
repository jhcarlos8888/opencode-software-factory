import {existsSync,readFileSync,appendFileSync,mkdirSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {join,resolve,dirname} from "node:path";
import {createHash} from "node:crypto";

// Sandbox bwrap (§4) — integración PROGRESIVA y fail-closed:
// · Solo se activa con FACTORY_SANDBOX_BWRAP=1 en el entorno del ejecutor.
// · Exige grant humano vigente para el proyecto (archivo escrito SOLO por la
//   CLI humana models.py; ninguna herramienta MCP/LLM puede concederlo).
// · El proceso sandboxed ve: sistema (ro), proyecto (ro/rw según grant) y
//   SOLO su raíz ejecutora efímera (rw, creada por invocación bajo
//   <estado>/.sandbox-runs/<grant>/<uuid>/). El estado ADMINISTRATIVO
//   autoritativo (SQLite, grants, políticas, presupuestos, recibos) NO se
//   enlaza: el ejecutor no puede modificarlo ni siquiera verlo.
// · --die-with-parent: cancelar/morir el padre mata al hijo sandboxed.
// · Entorno: --clearenv + lista EXPLÍCITA (HOME/XDG del ejecutor, TMPDIR,
//   LANG/LC_ALL/TZ si existen, PATH del sandbox y las claves extra que el
//   llamador declara, p. ej. OPENCODE_CONFIG_CONTENT o las claves de
//   proveedor provisionadas por el operador). Jamás se hereda process.env.
// · Red: network=none fuerza --unshare-net y es INCOMPATIBLE con el modo
//   servidor (loopback del host inalcanzable desde un netns nuevo): el
//   llamador debe bloquear explícitamente. network=loopback-only NO es
//   aislamiento de red: el proceso conserva reachability de host; solo se
//   garantiza que el servidor escucha en 127.0.0.1 (contraseña efímera).
// · Recibos append-only con hash encadenado en <estado>/sandbox-receipts.jsonl.
export interface SandboxGrant{id:string;projectPath:string;access:"ro"|"rw";network:"loopback-only"|"none";createdAt:string;expiresAt:string;revoked:boolean;revokedAt?:string}
export function sandboxGrantsPath(stateDir:string):string{return join(stateDir,"sandbox-grants.json");}
export function readSandboxGrants(stateDir:string):{grants:SandboxGrant[];error:string|null}{
 try{
  const parsed=JSON.parse(readFileSync(sandboxGrantsPath(stateDir),"utf8")) as {version?:unknown;grants?:unknown};
  if(parsed.version!==1||!Array.isArray(parsed.grants))return {grants:[],error:"formato de grants inválido"};
  const grants:SandboxGrant[]=[];
  for(const g of parsed.grants as Array<Record<string,unknown>>){
   if(typeof g.id!=="string"||typeof g.projectPath!=="string"||(g.access!=="ro"&&g.access!=="rw")||typeof g.expiresAt!=="string"||typeof g.createdAt!=="string"||typeof g.revoked!=="boolean")return {grants:[],error:"grant malformado en archivo"};
   grants.push({id:g.id,projectPath:g.projectPath,access:g.access,network:g.network==="none"?"none":"loopback-only",createdAt:g.createdAt,expiresAt:g.expiresAt,revoked:g.revoked,...(typeof g.revokedAt==="string"?{revokedAt:g.revokedAt}:{})});
  }
  return {grants,error:null};
 }catch(e){
  if((e as {code?:string}).code==="ENOENT")return {grants:[],error:"sin archivo de grants"};
  return {grants:[],error:"grants ilegibles: "+String(e).slice(0,100)};
 }
}
export function activeSandboxGrant(stateDir:string,projectPath:string,at=new Date()):{grant:SandboxGrant|null;reason:string}{
 const {grants,error}=readSandboxGrants(stateDir);
 if(error)return {grant:null,reason:"sin grant de sandbox utilizable ("+error+")"};
 const target=resolve(projectPath);
 const g=grants.find(x=>x.projectPath===target&&!x.revoked&&new Date(x.expiresAt).getTime()>at.getTime());
 if(!g)return {grant:null,reason:"ningún grant de sandbox vigente para "+target+" (conceder vía CLI humana models.py sandbox-grant; el LLM no puede auto-concederse)"};
 return {grant:g,reason:"ok"};
}
export interface SandboxExecutorRoot{root:string;home:string;data:string;state:string;cache:string}
/** Raíz ejecutora efímera por invocación (scratch del ejecutor; NO es estado autoritativo). */
export function prepareSandboxExecutorRoot(stateDir:string,grantId:string):SandboxExecutorRoot{
 const root=join(stateDir,".sandbox-runs",grantId,randomUUID());
 const dirs={home:join(root,"home"),data:join(root,"data"),state:join(root,"state"),cache:join(root,"cache")};
 for(const d of Object.values(dirs))mkdirSync(d,{recursive:true,mode:0o700});
 return {root,...dirs};
}
/**
 * Entorno EXPLÍCITO para el proceso sandboxed: base mínima + claves extra
 * declaradas por el llamador (engineChildEnv ya resuelto por el operador,
 * p. ej. claves de proveedor por referencia env). HOME/XDG apuntan siempre
 * a la raíz ejecutora (pisan cualquier XDG autoritativo del extra).
 */
export function buildSandboxEnv(opts:{executor:SandboxExecutorRoot;extra?:Record<string,string>;sourceEnv?:Record<string,string|undefined>}):Record<string,string>{
 const src=opts.sourceEnv??process.env;
 const env:Record<string,string>={};
 for(const k of ["LANG","LC_ALL","TZ"]){const v=src[k];if(typeof v==="string"&&v)env[k]=v;}
 for(const [k,v] of Object.entries(opts.extra??{})){if(typeof v==="string")env[k]=v;}
 env.HOME=opts.executor.home;
 env.XDG_DATA_HOME=opts.executor.data;
 env.XDG_STATE_HOME=opts.executor.state;
 env.XDG_CACHE_HOME=opts.executor.cache;
 env.TMPDIR="/tmp";
 return env;
}
/** Razón de bloqueo cuando el grant es incompatible con el modo servidor. */
export function sandboxServerBlockReason(grant:SandboxGrant):string|null{
 if(grant.network==="none")return "grant de sandbox con network=none incompatible con el modo servidor OpenCode (requiere loopback del host; con --unshare-net sería inalcanzable): se bloquea explícitamente en lugar de fingir aislamiento";
 return null;
}
export function findBwrap():string|null{
 for(const c of ["/usr/bin/bwrap","/bin/bwrap"]){if(existsSync(c))return c;}
 return null;
}
export interface SandboxSpec{file:string;args:string[];grant:SandboxGrant;unshareNet:boolean;executorRoot:string;envKeys:string[]}
export function buildSandboxCommand(opts:{binary:string;args:string[];projectPath:string;executorRoot:string;grant:SandboxGrant;env:Record<string,string>;serverMode?:boolean;unshareNet?:boolean;extraRoBinds?:string[]}):SandboxSpec{
 const bwrap=findBwrap();
 if(!bwrap)throw Error("bwrap no disponible en el host (se esperaba /usr/bin/bwrap); sandbox fail-closed.");
 // network=none ⇒ SIEMPRE --unshare-net (un grant "none" jamás deja red);
 // en modo servidor es incompatible y debe bloquearse antes (defensa en profundidad).
 const effectiveUnshareNet=opts.grant.network==="none"?true:Boolean(opts.unshareNet);
 if(opts.serverMode&&opts.grant.network==="none")throw Error(sandboxServerBlockReason(opts.grant)??"network=none incompatible con modo servidor");
 const a:string[]=["--die-with-parent","--new-session","--unshare-user","--unshare-pid","--unshare-uts","--hostname","factory-sandbox","--clearenv"];
 if(effectiveUnshareNet)a.push("--unshare-net");
 for(const dir of ["/usr","/bin","/lib","/lib64"]){if(existsSync(dir))a.push("--ro-bind",dir,dir);}
 a.push("--proc","/proc","--dev","/dev","--tmpfs","/tmp");
 const bindMode=opts.grant.access==="rw"?"--bind":"--ro-bind";
 a.push(bindMode,opts.projectPath,opts.projectPath);
 // ÚNICO bind escribible: la raíz ejecutora efímera. El estado administrativo
 // autoritativo (SQLite/grants/políticas/recibos) no se enlaza jamás.
 a.push("--bind",opts.executorRoot,opts.executorRoot);
 // El intérprete actual (node del ejecutor) y su directorio: los shebangs
 // `#!/usr/bin/env node` deben resolver node DENTRO del sandbox.
 const nodeDir=dirname(process.execPath);
 const covered=(dir:string)=>dir.startsWith("/usr")||dir.startsWith("/bin")||dir===opts.projectPath||dir===opts.executorRoot||dir.startsWith(opts.executorRoot+"/")||dir.startsWith(opts.projectPath+"/");
 if(!covered(nodeDir))a.push("--ro-bind",nodeDir,nodeDir);
 const env={...opts.env};
 if(!env.PATH)env.PATH=nodeDir+":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
 for(const k of Object.keys(env).sort())a.push("--setenv",k,env[k]!);
 // El binario puede vivir fuera de los binds anteriores (p. ej. script de contrato).
 const binDir=resolve(opts.binary,"..");
 if(!opts.binary.startsWith("/usr")&&!opts.binary.startsWith("/bin")&&!covered(binDir))a.push("--ro-bind",binDir,binDir);
 // Binds RO adicionales explícitos (p. ej. directorio del adaptador Claude):
 // cada uno se valida contra el estado administrativo (jamás se enlaza).
 for(const extra of opts.extraRoBinds??[]){
  const dir=resolve(extra);
  if(dir==="/"||covered(dir))continue;
  a.push("--ro-bind",dir,dir);
 }
 a.push("--chdir",opts.projectPath,"--",opts.binary,...opts.args);
 return {file:bwrap,args:a,grant:opts.grant,unshareNet:effectiveUnshareNet,executorRoot:opts.executorRoot,envKeys:Object.keys(env).sort()};
}
export function sandboxEnabledFromEnv(env:Record<string,string|undefined>=process.env):boolean{return env.FACTORY_SANDBOX_BWRAP==="1";}
export function appendSandboxReceipt(stateDir:string,entry:Record<string,unknown>):string{
 const path=join(stateDir,"sandbox-receipts.jsonl");
 let prev="GENESIS";
 try{
  const lines=readFileSync(path,"utf8").trim().split("\n").filter(Boolean);
  if(lines.length){const last=JSON.parse(lines[lines.length-1]) as {hash?:unknown};if(typeof last.hash==="string")prev=last.hash;}
 }catch{}
 const body={at:new Date().toISOString(),...entry,prev};
 const hash=createHash("sha256").update(JSON.stringify(body)).digest("hex");
 appendFileSync(path,JSON.stringify({...body,hash})+"\n",{mode:0o600});
 return hash;
}
export function verifySandboxReceipts(stateDir:string):{ok:boolean;count:number;reason:string}{
 let lines:string[]=[];
 try{lines=readFileSync(join(stateDir,"sandbox-receipts.jsonl"),"utf8").trim().split("\n").filter(Boolean);}catch{return {ok:true,count:0,reason:"sin recibos"};}
 let prev="GENESIS";
 for(const line of lines){
  let rec:{hash?:unknown;prev?:unknown};
  try{rec=JSON.parse(line) as {hash?:unknown;prev?:unknown};}catch{return {ok:false,count:lines.length,reason:"recibo ilegible"};}
  if(rec.prev!==prev)return {ok:false,count:lines.length,reason:"cadena rota en prev"};
  const {hash,...rest}=rec as Record<string,unknown>;
  const recomputed=createHash("sha256").update(JSON.stringify(rest)).digest("hex");
  if(recomputed!==hash)return {ok:false,count:lines.length,reason:"hash no coincide (recibo manipulado)"};
  prev=String(hash);
 }
 return {ok:true,count:lines.length,reason:"cadena íntegra"};
}
