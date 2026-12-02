import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync,symlinkSync,chmodSync,linkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {discoverProjectTests,assessProjectTest} from "./auditor-project-tests.js";
import {assessOpenCodePermission,assessAuditorTool} from "./auditor-policy.js";
import {validateCapabilityScopeInput} from "./auditor-capabilities.js";
import {nativeShellApprovalKey} from "./permission-approvals.js";
import {buildOpenCodePermissionRules} from "./opencode-permissions.js";
import {buildApprovalAuditSummary} from "./orchestration.js";
const fixture=(fn:(root:string)=>void)=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"factory-project-contract-")));
 try{mkdirSync(join(root,"scripts"));for(const file of ["smoke.mjs","browser.mjs","vision.mjs","session.mjs","doctor.sh","model.mjs"])writeFileSync(join(root,"scripts",file),"fixture",{mode:0o700});
  fn(root);
 }finally{rmSync(root,{recursive:true,force:true});}
};
const scripts={test:"node scripts/smoke.mjs","test:browser":"node scripts/browser.mjs","test:vision":"node scripts/vision.mjs","test:session":"node scripts/session.mjs",typecheck:"tsc --noEmit",check:"npm run typecheck && npm test && npm run test:browser && npm run test:vision && npm run test:session",doctor:"./scripts/doctor.sh","vision:model":"node scripts/model.mjs",deploy:"node scripts/model.mjs"};
const put=(root:string,s:Record<string,string>)=>writeFileSync(join(root,"package.json"),JSON.stringify({scripts:s}));
test("manifest suite authorization covers exact children in both engines and both execution roles",()=>fixture(root=>{
 put(root,scripts);
 const commands=["npm run check","npm run typecheck","npm test","npm run test:browser","npm run test:vision","npm run test:session"];
 const list=discoverProjectTests(root);
 assert.deepEqual(new Set(list.find(t=>t.command==="npm run check")?.includes),new Set(commands));
 assert.ok(!list.some(x=>x.command.includes("deploy")));
 const instructions="Conserva los cambios. No repitas análisis.\nEjecuta npm run check.\nNo uses exámenes reales.";
 for(const command of commands){
  const native={command,workdir:root},request={action:"shell",resources:[command],save:["npm *"]};
  for(const [agentId,profile] of [["implementer","workspace-write"],["tester","approval-required"]] as const){
   const auth={agentId,instructions,requireNativeShellEvidence:true,automaticTesterCatalog:true};
   assert.equal(assessOpenCodePermission(request,root,profile,auth,native).verdict,"auto",command);
   assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:native,projectPath:root,permissionProfile:profile,automaticTesterCatalog:true,roundInstructions:instructions}).verdict,"auto",command);
   assert.notEqual(assessOpenCodePermission(request,root,"read-only",auth,native).verdict,"auto");
   assert.notEqual(assessOpenCodePermission(request,root,profile,auth,{...native,workdir:"/tmp"}).verdict,"auto");
   assert.notEqual(assessOpenCodePermission(request,root,profile,auth,{...native,env:{PATH:"/tmp"}}).verdict,"auto");
  }
 }
 const scope="AUDITOR_TEST_COMMAND: npm run test:browser";
 assert.equal(validateCapabilityScopeInput(root,scope).declarations,scope);
 assert.ok(assessProjectTest("npm run test:browser",root,{workdir:root},"Comprueba",scope));
 assert.ok(!assessProjectTest("npm run test:vision",root,{workdir:root},"Comprueba",scope));
 for(const command of ["npm run doctor","npm run vision:model","npm run deploy","npm run watch"])
  assert.ok(!assessProjectTest(command,root,{workdir:root},instructions));
 assert.ok(assessProjectTest("npm run vision:model",root,{workdir:root},"Ejecuta npm run vision:model."));
 assert.ok(!assessProjectTest("npm run test:browser",root,{workdir:root},"No ejecutes pruebas.",scope));
}));
test("reject suites that invoke deployment, arbitrary shell, lifecycle hooks, cycles and symlinked scripts",()=>fixture(root=>{
 for(const patch of [{check:"npm run deploy"},{check:"npm test && rm -rf tmp"},{check:"npm run check"},{check:"npm run vision:model"},{pretest:"echo hook"},{"test:browser":"node -e 'process.exit(0)'"}]){
  put(root,{...scripts,...patch} as Record<string,string>);
  assert.ok(!discoverProjectTests(root).some(t=>t.command==="npm run check"),JSON.stringify(patch));
  assert.equal(assessProjectTest("npm run test:browser",root,{workdir:root},"Ejecuta npm run check."),false);
 }
 put(root,scripts);rmSync(join(root,"scripts/browser.mjs"));symlinkSync(join(root,"scripts/vision.mjs"),join(root,"scripts/browser.mjs"));
 assert.ok(!discoverProjectTests(root).some(t=>t.command==="npm run test:browser"));
 assert.throws(()=>validateCapabilityScopeInput(root,"AUDITOR_TEST_COMMAND: npm run test:browser"));
 writeFileSync(join(root,".npmrc"),"script-shell=/bin/sh");
 assert.deepEqual(discoverProjectTests(root),[]);
}));
test("routine inspections require native evidence, canonical root, compatible role and no arbitrary options",()=>fixture(root=>{
 execFileSync("git",["init","-q",root]);put(root,scripts);
 const authority={agentId:"tester",instructions:"Revisa",requireNativeShellEvidence:true,automaticTesterInspection:true};
 for(const command of ["git rev-parse --short HEAD","printenv DISPLAY",'node -e "process.exit(7)"']){
  const native={command,workdir:root},request={action:"shell",resources:[command],save:["*"]};
  assert.equal(assessOpenCodePermission(request,root,"approval-required",authority,native).verdict,"auto",command);
  assert.notEqual(assessOpenCodePermission(request,root,"approval-required",{...authority,automaticTesterInspection:false},native).verdict,"auto");
  assert.notEqual(assessOpenCodePermission(request,root,"read-only",authority,native).verdict,"auto");
  assert.notEqual(assessOpenCodePermission(request,root,"approval-required",authority,null).verdict,"auto");
  assert.notEqual(assessOpenCodePermission({...request,metadata:{input:{cwd:"/tmp"}}},root,"approval-required",authority,native).verdict,"auto");
 }
 for(const command of ["printenv","printenv API_KEY",'node -e "require(\'fs\').writeFileSync(\'x\',\'x\')"',"git rev-parse --short HEAD; rm -rf tmp"]){
  assert.notEqual(assessOpenCodePermission({action:"shell",resources:[command]},root,"approval-required",authority,{command,workdir:root}).verdict,"auto");
 }
}));
test("chmod is restricted to physical owned workspace scripts, not arbitrary paths or tester",()=>fixture(root=>{
 const cmd="chmod +x scripts/doctor.sh";
 const req={action:"shell",resources:[cmd]},native={command:cmd,workdir:root};
 assert.equal(assessOpenCodePermission(req,root,"workspace-write",undefined,native).verdict,"auto");
 assert.notEqual(assessOpenCodePermission(req,root,"approval-required",undefined,native).verdict,"auto");
 for(const command of ["chmod -R +x scripts","chmod 777 scripts/doctor.sh","chmod +x scripts/../package.json","chmod +x /tmp/file.sh"]){
  assert.notEqual(assessOpenCodePermission({action:"shell",resources:[command]},root,"workspace-write",undefined,{command,workdir:root}).verdict,"auto");
 }
 chmodSync(join(root,"scripts/doctor.sh"),0o722);
 assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",undefined,native).verdict,"auto");
 chmodSync(join(root,"scripts/doctor.sh"),0o700);
 linkSync(join(root,"scripts/doctor.sh"),join(root,"scripts/hardlink.sh"));
 assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",undefined,native).verdict,"auto");
}));
test("temporary shell authority binds the whole native command and directory, never save patterns",()=>fixture(root=>{
 const command="git status --short && git diff --stat",request={action:"shell",resources:["git status --short","git diff --stat"],save:["git *"]};
 const native={command,workdir:root},key=nativeShellApprovalKey(request,native,root);
 assert.ok(key);
 assert.equal(nativeShellApprovalKey({...request,save:["*"]},native,root),key);
 assert.equal(nativeShellApprovalKey(request,null,root),null);
 assert.equal(nativeShellApprovalKey(request,{...native,workdir:"/tmp"},root),null);
 assert.equal(nativeShellApprovalKey(request,{...native,env:{PATH:"/tmp"}},root),null);
 assert.equal(nativeShellApprovalKey(request,{...native,command:"git status --short && rm -rf tmp"},root),null);
 assert.notEqual(nativeShellApprovalKey({action:"shell",resources:["git status --short"]},{command:"git status --short",workdir:root},root),key);
}));
test("native shell policy denies direct destructive commands in ordinary profiles",()=>{
 for(const profile of ["workspace-write","approval-required"] as const){
  const rules=buildOpenCodePermissionRules(profile);
  for(const resource of ["rm *","*/rm *","kill *","sudo *"]){
   assert.equal(rules.filter(r=>r.action==="shell"&&r.resource===resource).at(-1)?.effect,"deny");
  }
 }
});
test("separate real Auditor decisions from reused manual grants and ignore prose quotes",()=>{
 const events=[{area:"AUDITOR",message:"Permiso aprobado automáticamente por Auditor (solo esta operación): tester · shell."},{area:"TESTER",message:"Autorización temporal reutilizada durante esta ejecución por el mismo agente: shell."},{area:"REVIEWER",message:"El informe dice Permiso aprobado automáticamente por Auditor."}].map(x=>({...x,createdAt:"2026",agentRunId:"a"}));
 const summary=buildApprovalAuditSummary([],events);
 assert.equal(summary.auditorApprovals,1);assert.equal(summary.reusedApprovals,1);assert.equal(summary.automaticApprovals,2);
});
