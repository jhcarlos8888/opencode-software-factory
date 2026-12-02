/** Explicit round authority for a reproducible public-registry install.
 * Does not execute lifecycle scripts or authorize arbitrary npm commands. */
import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
export const dependencyCommand = "npm ci --include=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org";
export const dependencyDeclaration = "AUDITOR_DEPENDENCY_COMMAND: " + dependencyCommand;
function json(root:string,name:string){
  const p=resolve(root,name),s=lstatSync(p);
  if(!s.isFile()||s.nlink!==1||realpathSync(p)!==p||s.size>8*1024*1024)throw Error("Invalid manifest");
  return JSON.parse(readFileSync(p,"utf8"));
}
export function verifiedDependencyLock(root:string):boolean{
  try{
    if(realpathSync(root)!==root||!lstatSync(root).isDirectory())return false;
    try{lstatSync(resolve(root,".npmrc"));return false;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")return false;}
    try{const p=resolve(root,"node_modules"),s=lstatSync(p);if(!s.isDirectory()||realpathSync(p)!==p)return false;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")return false;}
    const pkg=json(root,"package.json"),lock=json(root,"package-lock.json");
    if(!pkg||pkg.workspaces||![2,3].includes(lock.lockfileVersion)||!lock.packages||!lock.packages[""])return false;
    for(const field of ["dependencies","devDependencies","optionalDependencies","peerDependencies"]){
      const a=pkg[field]??{}, b=lock.packages[""][field]??{};
      if(typeof a!=="object"||Array.isArray(a)||typeof b!=="object"||Array.isArray(b)||Object.keys(a).length!==Object.keys(b).length||!Object.entries(a).every(([k,v])=>typeof v==="string"&&v===b[k]&&/^[A-Za-z0-9^~*<>= .|+-]+$/.test(v)))return false;
    }
    const entries=Object.entries(lock.packages).filter(([k])=>k!=="");
    return entries.length>0&&entries.length<=10000&&entries.every(([k,value])=>{
      const v=value as Record<string,unknown>;
      if(!/^(?:node_modules\/(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+)(?:\/node_modules\/(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+)*$/.test(k)||k.split("/").some(p=>p==="."||p==="..")||!v||v.link||typeof v.resolved!=="string"||typeof v.integrity!=="string"||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(v.integrity))return false;
      const url=new URL(v.resolved);return url.origin==="https://registry.npmjs.org"&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname.endsWith(".tgz");
    });
  }catch{return false;}
}
export function dependencyAuthorized(command:string,root:string,input:Record<string,unknown>,scope:string):boolean{
  return command===dependencyCommand&&input.workdir===root&&(input.cwd===undefined||input.cwd===root)&&input.env===undefined&&input.environment===undefined&&
    (input.dangerouslyDisableSandbox===undefined||input.dangerouslyDisableSandbox===false)&&scope.split(/\r?\n/).some(line=>line.trim()===dependencyDeclaration)&&verifiedDependencyLock(root);
}
