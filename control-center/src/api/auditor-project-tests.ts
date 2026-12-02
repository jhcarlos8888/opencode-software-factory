/** Project-specific test contracts. These execute trusted project code, not
 * a sandbox. A script name alone is NEVER execution authority. */
import {lstatSync,realpathSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {isSensitiveFilesystemPath} from "./filesystem-guards.js";
import {buildCapabilityScope} from "./auditor-capabilities.js";

export function projectTestName(command:string):string|null{
  if(command==="npm test")return "test";
  return /^npm run (test(?::[a-z0-9][a-z0-9_-]{0,39})?|check|typecheck|verify|build|doctor|vision:model)$/.exec(command)?.[1]??null;
}
const commandFor=(name:string)=>name==="test"?"npm test":"npm run "+name;
function regular(root:string,path:string):boolean{
  try{
    if(!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(path)||path.split("/").some(p=>p===".."||p==="."||p.startsWith("."))||isSensitiveFilesystemPath(path))return false;
    const p=resolve(root,path),s=lstatSync(p);
    return s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&realpathSync(p)===p&&s.size<=1024*1024;
  }catch{return false;}
}
function manifest(root:string):Record<string,string>|null{
  try{
    if(!buildCapabilityScope(root).testRoots.includes(root)||!regular(root,"package.json"))return null;
    try{lstatSync(resolve(root,".npmrc"));return null;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")return null;}
    const pkg=JSON.parse(readFileSync(resolve(root,"package.json"),"utf8"));
    if(pkg.workspaces||!pkg.scripts||typeof pkg.scripts!=="object"||Array.isArray(pkg.scripts))return null;
    return pkg.scripts;
  }catch{return null;}
}
function closure(root:string,scripts:Record<string,string>,name:string,stack=new Set<string>()):Set<string>|null{
  if(!projectTestName(commandFor(name))||stack.has(name)||stack.size>=12||
    Object.hasOwn(scripts,"pre"+name)||Object.hasOwn(scripts,"post"+name))return null;
  const value=scripts[name];
  if(typeof value!=="string"||value.length>1800)return null;
  const result=new Set([name]);
  // Suites may compose only named verification scripts, never arbitrary
  // shell fragments. Paid/network model probes are separate opt-ins.
  const segments=value.split(" && ");
  if(segments.every(v=>projectTestName(v)!==null)){
    for(const segment of segments){
      const child=projectTestName(segment)!;
      if(child==="vision:model"||child==="doctor"||child==="build")return null;
      const nested=closure(root,scripts,child,new Set([...stack,name]));
      if(!nested)return null;
      for(const n of nested)result.add(n);
      if(result.size>32)return null;
    }
    return result;
  }
  if(/^(?:tsc(?: --noEmit)?|node --test(?: --experimental-test-coverage)?)$/.test(value))return result;
  const node=/^node ((?:scripts|tests?|tools)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js))(?: --headed)?$/.exec(value);
  if(node&&regular(root,node[1]!))return result;
  const shell=/^\.\/((?:scripts|tests?|tools)\/[A-Za-z0-9_./-]+\.sh)$/.exec(value);
  if(shell&&regular(root,shell[1]!))return result;
  return null;
}
export function discoverProjectTests(root:string):{command:string;family:string;includes:string[];definition:string}[]{
  const scripts=manifest(root);if(!scripts)return [];
  return Object.keys(scripts).slice(0,150).flatMap(name=>{
    const verified=closure(root,scripts,name);
    return verified?[{command:commandFor(name),family:"Node.js · manifiesto",includes:[...verified].map(commandFor),definition:scripts[name]!}]:[];
  }).slice(0,40);
}
function requested(instructions:string,command:string):boolean{
  const text=instructions.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  const esc=command.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  // Direct imperatives only; unrelated negative instructions should not
  // invalidate a positive test order. Contradictory test prohibitions do.
  return new RegExp("(?:^|[.!;\\n])\\s*(?:[-*] |\\d+\\. )?(?:ejecuta|ejecute|corre|corra)\\s+(?:`"+esc+"`|"+esc+")(?=\\s*(?:[.!;](?=\\s|$)|\\n|$))").test(text);
}
export function assessProjectTest(command:string,root:string,input:Record<string,unknown>,instructions:string,scope=""):boolean{
  const name=projectTestName(command);
  if(!name||input.workdir!==root||(input.cwd!==undefined&&input.cwd!==root)||input.env!==undefined||input.environment!==undefined||
    (input.dangerouslyDisableSandbox!==undefined&&input.dangerouslyDisableSandbox!==false))return false;
  const text=instructions.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  if(/\b(?:no|nunca|sin|evita|prohibid\w*)\b[^.!;\n]{0,120}\b(?:ejecut\w*|corr\w*|lanz\w*)\b[^.!;\n]{0,60}\b(?:pruebas?|tests?|npm|build)\b|\bsolo lectura\b/.test(text))return false;
  const scripts=discoverProjectTests(root);
  if(!scripts.some(x=>x.command===command))return false;
  const declared=new Set(scope.split(/\r?\n/).map(x=>/^AUDITOR_TEST_COMMAND: (.+)$/.exec(x.trim())?.[1]));
  return scripts.some(x=>(declared.has(x.command)||requested(instructions,x.command))&&x.includes.includes(command));
}
