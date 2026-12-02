/** Explicit per-round execution authority. Unlike diagnostics, test/build
 * commands execute project code. Never convert these into persistent grants. */
import { lstatSync, realpathSync, readFileSync, accessSync, constants } from "node:fs";
import { resolve } from "node:path";
import { buildCapabilityScope } from "./auditor-capabilities.js";

import { recipes, roundTestAuthority } from "./auditor-test-recipes.js";
export { testCatalog, catalogTestCandidate, explicitlyRequestsCatalogTest } from "./auditor-test-recipes.js";
function regular(root:string,name:string):boolean {
  try{const p=resolve(root,name),st=lstatSync(p);return st.isFile()&&realpathSync(p)===p&&st.size<=1024*1024;}catch{return false;}
}
function executable(root:string,name:string):boolean {
  try{if(!regular(root,name))return false;accessSync(resolve(root,name),constants.X_OK);return true;}catch{return false;}
}
function directory(root:string,name:string):boolean {
  try{const p=resolve(root,name);return lstatSync(p).isDirectory()&&realpathSync(p)===p;}catch{return false;}
}
function absent(root:string,name:string):boolean {
  try{lstatSync(resolve(root,name));return false;}catch(e){return (e as NodeJS.ErrnoException).code==="ENOENT";}
}
export function assessCatalogTest(command:string,root:string,input:Record<string,unknown>,instructions:string,scope=""):{category:"test";resources:string[]}|null {
  const r=recipes.find(r=>r.command===command);
  if(!r||!roundTestAuthority(instructions,scope,command)||input.workdir!==root||
    (input.cwd!==undefined&&input.cwd!==root)||input.env!==undefined||input.environment!==undefined||
    (input.dangerouslyDisableSandbox!==undefined&&input.dangerouslyDisableSandbox!==false))return null;
  if(!buildCapabilityScope(root).testRoots.includes(root))return null;
  if("script" in r){
    if(!regular(root,"package.json")||!absent(root,".npmrc"))return null;
    try{
      const pkg=JSON.parse(readFileSync(resolve(root,"package.json"),"utf8"));
      if(pkg.workspaces||typeof pkg.scripts?.[r.script]!=="string"||!pkg.scripts[r.script].trim()||
         Object.hasOwn(pkg.scripts,"pre"+r.script)||Object.hasOwn(pkg.scripts,"post"+r.script))return null;
    }catch{return null;}
  }else if(r.family==="Python"){
    if(!regular(root,"pyproject.toml")&&!regular(root,"setup.cfg"))return null;
    if(!directory(root,"tests"))return null;
  }else if(r.family==="Maven"){
    if(!regular(root,"pom.xml")||!executable(root,"mvnw"))return null;
  }else if(r.family==="Gradle"){
    if((!regular(root,"build.gradle")&&!regular(root,"build.gradle.kts"))||!executable(root,"gradlew"))return null;
  }
  return {category:"test",resources:[command]};
}
