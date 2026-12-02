import {createHash} from "node:crypto";
import {lstatSync,realpathSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {assessProjectTest} from "./auditor-project-tests.js";
const fingerprints:Record<string,string>={
 "scripts/brave-session.sh":"139202d7ae8b0068bde7d849acbdf58dcb7b0ac060f3abffe7f90dc8e1448701",
 "scripts/brave-proc.mjs":"3577ea90182e612881cac0a03b4793d8c2577e0ed0e515372a34649ce2569ead",
 "scripts/brave-path.mjs":"f20e2a0c45113660e4232f1287b19b0e602c0fec94a84e9999f87e75feffb081",
 "scripts/resolve.sh":"7a0af6eb82cd79fdc979a9f09d99b574c8bd5a5474e6fa1f5be644ac6591402a"
};
function verified(root:string,name:string):boolean{
 try{const p=resolve(root,name),s=lstatSync(p);return s.isFile()&&s.nlink===1&&s.uid===process.getuid?.()&&(s.mode&0o7022)===0&&s.size<=128*1024&&realpathSync(p)===p&&createHash("sha256").update(readFileSync(p)).digest("hex")===fingerprints[name];}catch{return false;}
}
export function assessSessionDiagnostic(command:string,root:string,input:Record<string,unknown>,instructions:string,scope:string):boolean{
 if(!assessProjectTest("npm run check",root,input,instructions,scope))return false;
 if(Object.keys(process.env).some(k=>/^(?:BASH_ENV|ENV|NODE_OPTIONS|NODE_PATH|BRAVE_AGENT_PROFILE|BRAVE_EXECUTABLE|PW_SESSION_DIR|PLAYWRIGHT_OUTPUT_DIR|PW_BROWSER_MODE)$/.test(k)))return false;
 try{const dir=lstatSync(resolve(root,"scripts"));if(realpathSync(resolve(root,"scripts"))!==resolve(root,"scripts")||!dir.isDirectory()||(dir.mode&0o022)!==0||dir.uid!==process.getuid?.())return false;}catch{return false;}
 if(command==="./scripts/resolve.sh --current --semi --print-prompt")return verified(root,"scripts/resolve.sh");
 if(command!=="./scripts/brave-session.sh status"||!["scripts/brave-session.sh","scripts/brave-proc.mjs","scripts/brave-path.mjs"].every(n=>verified(root,n)))return false;
 // status creates/chmods these directories; never follow an alias outside the project.
 for(const n of ["runtime","runtime/brave-profile","runtime/sessions","runtime/playwright-output"]){
  const p=resolve(root,n);try{const st=lstatSync(p);if(!st.isDirectory()||realpathSync(p)!==p||st.uid!==process.getuid?.()||(st.mode&0o022)!==0)return false;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")return false;}
 }
 for(const n of ["runtime/sessions/current.json","runtime/brave-profile/DevToolsActivePort"]){
  const p=resolve(root,n);try{const st=lstatSync(p);if(!st.isFile()||st.nlink!==1||realpathSync(p)!==p||st.uid!==process.getuid?.()||(st.mode&0o022)!==0||st.size>65536)return false;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")return false;}
 }
 return true;
}
