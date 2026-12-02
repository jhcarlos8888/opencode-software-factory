/** Closed vocabulary of installed-tool probes. Classification never executes
 * a program. New tools require a vetted recipe, not an arbitrary --help flag.
 * This is a local trusted-user policy, not OS isolation. */
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

type Location = "system" | "opencode" | "claude" | "node";
type Definition = { id:string; tool:string; entry:string; args:readonly string[]; location:Location };
function definitions():Definition[] {
  const home=homedir();
  const opencode=resolve(home,".opencode/bin/opencode");
  const claude=resolve(home,".local/bin/claude");
  return [
    {id:"opencode.help",tool:"OpenCode",entry:opencode,args:["--help"],location:"opencode"},
    {id:"opencode.run-help",tool:"OpenCode",entry:opencode,args:["run","--help"],location:"opencode"},
    {id:"opencode.models",tool:"OpenCode",entry:opencode,args:["models"],location:"opencode"},
    {id:"opencode.version",tool:"OpenCode",entry:opencode,args:["--version"],location:"opencode"},
    {id:"claude.help",tool:"Claude Code",entry:claude,args:["--help"],location:"claude"},
    {id:"claude.version",tool:"Claude Code",entry:claude,args:["--version"],location:"claude"},
    {id:"node.version",tool:"Node.js",entry:process.execPath,args:["--version"],location:"node"},
    {id:"python.version",tool:"Python",entry:"/usr/bin/python3",args:["-I","-S","--version"],location:"system"},
    {id:"python.help",tool:"Python",entry:"/usr/bin/python3",args:["-I","-S","--help"],location:"system"},
    {id:"jq.help",tool:"jq",entry:"/usr/bin/jq",args:["--help"],location:"system"},
    {id:"jq.version",tool:"jq",entry:"/usr/bin/jq",args:["--version"],location:"system"},
    {id:"git.version",tool:"Git",entry:"/usr/bin/git",args:["--version"],location:"system"},
    {id:"java.version",tool:"Java",entry:"/usr/bin/java",args:["-version"],location:"system"},
    {id:"javac.version",tool:"Javac",entry:"/usr/bin/javac",args:["-version"],location:"system"}
  ];
}
const safeExecutable=/^\/[A-Za-z0-9_./-]+$/;
function canonicalDirectory(path:string):boolean {
  try{return realpathSync(path)===path&&lstatSync(path).isDirectory();}catch{return false;}
}
function trustedFile(path:string,uid:number):boolean {
  try {
    const st=lstatSync(path);
    if(!safeExecutable.test(path)||realpathSync(path)!==path||!st.isFile()||st.uid!==uid||(st.mode&0o022)!==0)return false;
    accessSync(path,constants.X_OK);
    return true;
  }catch{return false;}
}
function trustedParents(path:string,root:string,uid:number,mask:number):boolean {
  for(let dir=dirname(path);;dir=dirname(dir)){
    if(dir!==root&&!dir.startsWith(root+"/"))return false;
    try{const st=lstatSync(dir);if(!canonicalDirectory(dir)||st.uid!==uid||(st.mode&mask)!==0)return false;}catch{return false;}
    if(dir===root)return true;
  }
}
function installed(d:Definition):string|null {
  try{
    if(typeof process.getuid!=="function"||!safeExecutable.test(d.entry))return null;
    const uid=process.getuid(),home=homedir(),target=realpathSync(d.entry);
    if(d.location==="system"||(d.location==="node"&&target.startsWith("/usr/"))){
      // Use the canonical executable, never a mutable alternatives alias.
      return target.startsWith("/usr/")&&trustedFile(target,0)&&trustedParents(target,"/usr",0,0o022)?target:null;
    }
    if(d.location==="opencode"){
      return target===d.entry&&trustedFile(target,uid)&&trustedParents(target,home,uid,0o002)?target:null;
    }
    if(d.location==="claude"){
      const versions=resolve(home,".local/share/claude/versions");
      if(lstatSync(d.entry).uid!==uid||!target.startsWith(versions+"/")||
        !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(target.slice(versions.length+1)))return null;
      return trustedFile(target,uid)&&trustedParents(target,home,uid,0o002)&&trustedParents(d.entry,home,uid,0o002)?d.entry:null;
    }
    const nvm=resolve(home,".nvm/versions/node");
    if(d.location==="node"&&target===d.entry&&target.startsWith(nvm+"/")&&
      /^v\d+\.\d+\.\d+\/bin\/node$/.test(target.slice(nvm.length+1)))
      return trustedFile(target,uid)&&trustedParents(target,home,uid,0o002)?target:null;
  }catch{/* absent or unsafe */}
  return null;
}
function commandFor(path:string,d:Definition):string{return [path,...d.args].join(" ");}
export function diagnosticCatalog(){
  return definitions().map(d=>{
    const path=installed(d);
    return {id:d.id,tool:d.tool,command:path?commandFor(path,d):null,available:path!==null};
  });
}
/** Resolve only plausible catalogue candidates, not arbitrary historical paths. */
function findDefinition(command:string):Definition|undefined {
  if(!command.startsWith("/")||command.length>512)return undefined;
  return definitions().find(d=>{
    if(!command.endsWith(" "+d.args.join(" ")))return false;
    if(command===commandFor(d.entry,d))return true;
    try{return command===commandFor(realpathSync(d.entry),d);}catch{return false;}
  });
}
/** Match the exact closed recipe, including unavailable candidates. */
export function diagnosticCandidate(command:string):boolean {
  return findDefinition(command)!==undefined;
}
export function assessCatalogDiagnostic(command:string,root:string,cwd:string|undefined):{category:"inspection";resources:string[]}|null {
  if(cwd!==root||!canonicalDirectory(root))return null;
  if(!definitions().some(d=>{const path=installed(d);return path!==null&&command===commandFor(path,d);}))return null;
  return {category:"inspection",resources:[command]};
}
export function diagnosticLabel(command:string):string|null {
  const d=findDefinition(command);
  return d?d.tool+" "+d.args.join(" "):null;
}
