import {existsSync,readFileSync,appendFileSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {createHash} from "node:crypto";

// Sandbox bwrap (§4) — integración PROGRESIVA y fail-closed:
// · Solo se activa con FACTORY_SANDBOX_BWRAP=1 en el entorno del ejecutor.
// · Exige grant humano vigente para el proyecto (archivo escrito SOLO por la
//   CLI humana models.py; ninguna herramienta MCP/LLM puede concederlo).
// · El proceso sandboxed ve: sistema (ro), proyecto (ro por defecto), estado
//   aislado (rw: es su HOME/XDG ya preparado) y /tmp efímero. Nada de $HOME
//   real ni de otros árboles: los secretos fuera de los binds no existen.
// · --die-with-parent: cancelar/morir el padre mata al hijo sandboxed.
// · Red: el servidor OpenCode escucha en loopback y el ejecutor se conecta a
//   él desde fuera; por eso el modo servidor NO deshabilita la red (el bind
//   es solo 127.0.0.1 con contraseña efímera). unshareNet queda para procesos
//   one-shot sin servidor (helper disponible, no usado en modo servidor).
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
export function findBwrap():string|null{
 for(const c of ["/usr/bin/bwrap","/bin/bwrap"]){if(existsSync(c))return c;}
 return null;
}
export interface SandboxSpec{file:string;args:string[];grant:SandboxGrant;unshareNet:boolean}
export function buildSandboxCommand(opts:{binary:string;args:string[];projectPath:string;stateDir:string;grant:SandboxGrant;unshareNet?:boolean}):SandboxSpec{
 const bwrap=findBwrap();
 if(!bwrap)throw Error("bwrap no disponible en el host (se esperaba /usr/bin/bwrap); sandbox fail-closed.");
 const a:string[]=["--die-with-parent","--new-session","--unshare-user","--unshare-pid","--unshare-uts","--hostname","factory-sandbox"];
 if(opts.unshareNet)a.push("--unshare-net");
 for(const dir of ["/usr","/bin","/lib","/lib64"]){if(existsSync(dir))a.push("--ro-bind",dir,dir);}
 a.push("--proc","/proc","--dev","/dev","--tmpfs","/tmp");
 const bindMode=opts.grant.access==="rw"?"--bind":"--ro-bind";
 a.push(bindMode,opts.projectPath,opts.projectPath);
 a.push("--bind",opts.stateDir,opts.stateDir);
 // El intérprete actual (node del ejecutor) y su directorio: los shebangs
 // `#!/usr/bin/env node` deben resolver node DENTRO del sandbox.
 const nodeDir=dirname(process.execPath);
 const nodeCovered=nodeDir.startsWith("/usr")||nodeDir.startsWith("/bin")||nodeDir===opts.projectPath||nodeDir===opts.stateDir;
 if(!nodeCovered)a.push("--ro-bind",nodeDir,nodeDir);
 a.push("--setenv","PATH",nodeDir+":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
 // El binario puede vivir fuera de los binds anteriores (p. ej. script de contrato).
 const binDir=resolve(opts.binary,"..");
 if(!opts.binary.startsWith("/usr")&&!opts.binary.startsWith("/bin")&&binDir!==opts.projectPath&&binDir!==opts.stateDir)a.push("--ro-bind",binDir,binDir);
 a.push("--chdir",opts.projectPath,"--",opts.binary,...opts.args);
 return {file:bwrap,args:a,grant:opts.grant,unshareNet:Boolean(opts.unshareNet)};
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
