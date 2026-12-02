import {dependencyCommand,dependencyDeclaration,verifiedDependencyLock} from "./auditor-dependencies.js";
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

 test("routine npm and installed executable diagnostics remain exact and scoped",()=>fixture(root=>{
 put(root,scripts);
 const authority={agentId:"tester",instructions:"Revisa",requireNativeShellEvidence:true,automaticTesterInspection:true};
 const assess=(command:string,native:Record<string,unknown>|null={command,workdir:root},resources=[command])=>assessOpenCodePermission({action:"shell",resources,save:["*"]},root,"approval-required",authority,native).verdict;
 for(const command of ["npm ls --depth=0","npm config get omit","readlink -f /usr/bin/sh"]){
  assert.equal(assess(command),"auto",command);
  assert.notEqual(assess(command,null),"auto");
  assert.notEqual(assess(command,{command,workdir:"/tmp"}),"auto");
  assert.notEqual(assess(command,{command,workdir:root,env:{PATH:"/tmp"}}),"auto");
  assert.notEqual(assess(command,{command,workdir:root},["*"]),"auto");
 }
 for(const command of ["npm config get //registry.npmjs.org/:_authToken","npm config get userconfig","npm ls --depth=0 --global","npm install --no-audit --no-fund","npm ls --depth=0; rm -rf tmp","readlink -f /home/user/.ssh/id_rsa","readlink -f /usr/bin/../../etc/passwd"]){
  assert.notEqual(assess(command),"auto",command);
 }
 writeFileSync(join(root,".npmrc"),"script-shell=/tmp/shell");
 assert.notEqual(assess("npm ls --depth=0"),"auto");
 assert.notEqual(assess("npm config get omit"),"auto");
}));

test("dependency install requires explicit round authority and verified registry lock, never wildcard",()=>fixture(root=>{
 const manifest={dependencies:{demo:"1.0.0"}};put(root,scripts);writeFileSync(join(root,"package.json"),JSON.stringify(manifest));
 const lock={lockfileVersion:3,packages:{"":manifest,"node_modules/demo":{version:"1.0.0",resolved:"https://registry.npmjs.org/demo/-/demo-1.0.0.tgz",integrity:"sha512-"+"A".repeat(86)+"=="}}};
 const setLock=()=>writeFileSync(join(root,"package-lock.json"),JSON.stringify(lock));setLock();
 assert.ok(verifiedDependencyLock(root));assert.equal(validateCapabilityScopeInput(root,dependencyDeclaration).declarations,dependencyDeclaration);
 const cmd=dependencyCommand, req={action:"shell",resources:[cmd],save:["npm *"]}, native={command:cmd,workdir:root};
 const auth={agentId:"implementer",instructions:"Instala",requireNativeShellEvidence:true,capabilityScope:dependencyDeclaration};
 assert.equal(assessOpenCodePermission(req,root,"workspace-write",auth,native).verdict,"auto");
 assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:native,projectPath:root,permissionProfile:"workspace-write",capabilityScope:dependencyDeclaration}).verdict,"auto");
 assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",{...auth,capabilityScope:""},native).verdict,"auto");
 assert.notEqual(assessOpenCodePermission(req,root,"approval-required",{...auth,agentId:"tester"},native).verdict,"auto");
 assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",auth,{...native,workdir:"/tmp"}).verdict,"auto");
 assert.notEqual(assessOpenCodePermission({...req,resources:["npm *"]},root,"workspace-write",auth,native).verdict,"auto");
 assert.notEqual(assessOpenCodePermission({action:"shell",resources:["npm install --no-audit --no-fund"]},root,"workspace-write",auth,{command:"npm install --no-audit --no-fund",workdir:root}).verdict,"auto");
 lock.packages["node_modules/demo"].resolved="https://example.com/demo.tgz";setLock();assert.ok(!verifiedDependencyLock(root));
 assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",auth,native).verdict,"auto");
 assert.throws(()=>validateCapabilityScopeInput(root,dependencyDeclaration));
}));

// Round 5: concrete historical permission requests, without provider globs.
test("mandatory verification list authorizes historical npm and Git requests for both roles",()=>fixture(root=>{
 execFileSync("git",["init","-q",root]);
 writeFileSync(join(root,"scripts/cli-regression.mjs"),"fixture");writeFileSync(join(root,"scripts/mcp.mjs"),"fixture");
 put(root,{...scripts,"test:mcp":"node scripts/mcp.mjs","test:cli":"node scripts/cli-regression.mjs",check:scripts.check+" && npm run test:mcp && npm run test:cli"});
 const instructions="Realiza una certificación funcional focalizada del proyecto examResolve, actualmente en master, commit 95a60ab.\n\nOBJETIVO:\n\nValidar los ajustes de la ronda anterior y comprobar que la aplicación funciona integralmente sobre simuladores locales y evaluaciones de práctica autorizadas.\n\nNo reconstruyas el proyecto, no desconfigures los modelos, no elimines los avances existentes y no modifiques OpenCode Software Factory.\n\nACTIVIDADES:\n\n1. Verifica el estado Git y el commit actual.\n2. Comprueba las correcciones del contrato visual en scripts/resolve.sh y scripts/cli-regression.mjs.\n3. Ejecuta una prueba integral sobre los simuladores locales, incluyendo contenido textual, imágenes, gráficos, canvas, SVG, iframes accesibles y contenido inaccesible.\n4. Verifica que la aplicación no invente resultados cuando la detección devuelva unknown o ambiguous.\n5. Investiga la intermitencia de captura de imágenes de Playwright MCP. Registra la causa si puede reproducirse.\n6. Verifica el aislamiento de las sesiones de Brave sin afectar otros navegadores ni procesos.\n7. Revisa la limpieza y redacción de los registros visuales sin exponer credenciales.\n8. Documenta explícitamente las limitaciones de Wayland y las verificaciones que no puedan realizarse.\n\nVERIFICACIONES OBLIGATORIAS:\n\n- npm run check\n- npm run doctor\n- npm run vision:model\n\nUtiliza el auditor automático y las capacidades existentes de la fábrica. Evita comandos node -e improvisados, instalaciones repetidas y solicitudes innecesarias de permisos. Utiliza factory_filesystem para las inspecciones de archivos.\n\nEl Revisor y el Árbitro técnico deberán contrastar los resultados con evidencia real y declarar cualquier defecto pendiente.\n\nNo declares certificación exitosa si existen fallos funcionales bloqueantes.\n\nNo realices pruebas sobre evaluaciones académicas reales ni eludas mecanismos de integridad. Utiliza exclusivamente entornos de práctica autorizados.";
 const commands=["git log -1 --oneline --decorate","git show --stat --oneline 95a60ab", "npm run test:mcp", "npm run test:vision", "npm run test:cli", "git show -s --format=%H%n%ci%n%s HEAD", "npm run check", "git rev-parse --verify refs/heads/__no_existe__", "npm run doctor", "npm run vision:model", "npm run test:mcp", "git diff scripts/cli-regression.mjs", "git show -s --format=%H%n%ad%n%s HEAD", "git rev-parse --abbrev-ref HEAD"];
 for(const command of commands){
  const native={command,workdir:root},request={action:"shell",resources:[command],save:["*"]};
  for(const [agentId,profile] of [["implementer","workspace-write"],["tester","approval-required"]] as const){
   const authority={agentId,instructions,requireNativeShellEvidence:true,automaticTesterCatalog:true,automaticTesterInspection:true};
   assert.equal(assessOpenCodePermission(request,root,profile,authority,native).verdict,"auto",command);
   assert.notEqual(assessOpenCodePermission(request,root,"read-only",authority,native).verdict,"auto",command);
   assert.notEqual(assessOpenCodePermission(request,root,profile,authority,{...native,workdir:"/tmp"}).verdict,"auto",command);
  }
 }
 for(const bad of ["No ejecutes pruebas.\n"+instructions,"Ejecuta npm run check. No ejecutes pruebas.","```\nVERIFICACIONES OBLIGATORIAS:\n- npm run check\n```"]){
  assert.equal(assessProjectTest("npm run test:cli",root,{workdir:root},bad),false);
 }
 assert.equal(assessProjectTest("npm run deploy",root,{workdir:root},instructions),false);
}));
