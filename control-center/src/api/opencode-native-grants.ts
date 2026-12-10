import { mkdir, lstat, writeFile, chmod, realpath } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
export const NATIVE_RESET_DECLARATION="AUDITOR_RESET_NATIVE_PERMISSIONS: yes";
type Request=(method:"GET"|"DELETE",path:string)=>Promise<unknown>;
type Saved={id:string;projectID:string;action:string;resource:string;time:unknown};
const record=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
export function parseNativeSavedPermissions(payload:unknown,projectID:string):Saved[]{
  const data=record(payload)?.data;
  if(!Array.isArray(data)||data.length>5000)throw new Error("Respuesta de permisos nativos inválida; no se iniciará la sesión.");
  const seen=new Set<string>();
  return data.map(value=>{
    const item=record(value);
    if(!item||typeof item.id!=="string"||!/^[a-zA-Z0-9_-]{1,150}$/.test(item.id)||seen.has(item.id)||
      item.projectID!==projectID||typeof item.action!=="string"||typeof item.resource!=="string")
      throw new Error("Permiso nativo no verificable o de otro proyecto.");
    seen.add(item.id);
    return {id:item.id,projectID,action:item.action,resource:item.resource,time:item.time};
  });
}
export async function listNativeSavedPermissions(request:Request,projectID:string):Promise<Saved[]>{
  if(!/^[a-zA-Z0-9_-]{1,150}$/.test(projectID))throw new Error("Identificador de proyecto nativo no verificable.");
  return parseNativeSavedPermissions(await request("GET","/api/permission/saved?projectID="+encodeURIComponent(projectID)),projectID);
}
export function nativeResetRequested(scope:string):boolean{return scope.split(/\r?\n/).some(line=>line.trim()===NATIVE_RESET_DECLARATION);}
export async function ensureNativeGrantBoundary(request:Request,projectID:string,root:string,options:{reset:boolean;backupDir:string}):Promise<{revoked:number;backup?:string}>{
  const grants=await listNativeSavedPermissions(request,projectID);
  if(!grants.length)return {revoked:0};
  if(!options.reset)throw new Error("OpenCode conserva "+grants.length+" permisos nativos de este proyecto en el perfil de la fábrica. Para evitar que eludan al Auditor, activa la revocación respaldada de permisos nativos en el alcance adicional e inicia otra ronda.");
  // No reset for a shared/global native project or a worktree other than the
  // exact, canonical project selected by the operator.
  if(!/^[0-9a-f]{40}$/.test(projectID)||await realpath(root)!==root)
    throw new Error("No se permite revocar permisos de un proyecto global o no canónico.");
  const projects=await request("GET","/api/project");
  if(!Array.isArray(projects)||projects.filter(p=>record(p)?.id===projectID&&record(p)?.canonical===root).length!==1)
    throw new Error("El proyecto nativo no corresponde exactamente a la raíz autorizada.");
  await mkdir(options.backupDir,{recursive:true,mode:0o700});
  const dir=await lstat(options.backupDir);
  if(!dir.isDirectory()||dir.isSymbolicLink()||await realpath(options.backupDir)!==options.backupDir)throw new Error("Directorio de respaldo no seguro.");
  await chmod(options.backupDir,0o700);
  const backup=join(options.backupDir,projectID+"-"+randomUUID()+".json");
  await writeFile(backup,JSON.stringify({projectID,root,createdAt:new Date().toISOString(),grants},null,2)+"\n",{mode:0o600,flag:"wx"});
  for(const grant of grants)await request("DELETE","/api/permission/saved/"+encodeURIComponent(grant.id));
  if((await listNativeSavedPermissions(request,projectID)).length)throw new Error("No se pudieron revocar todos los permisos nativos; la sesión permanece bloqueada.");
  return {revoked:grants.length,backup};
}
