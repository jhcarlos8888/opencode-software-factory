import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, symlinkSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { diagnosticCatalog, assessCatalogDiagnostic } from "./auditor-diagnostic-catalog.js";
import { assessCatalogTest, explicitlyRequestsCatalogTest, testCatalog } from "./auditor-test-catalog.js";
import { assessOpenCodePermission, assessAuditorTool } from "./auditor-policy.js";
import { persistentInspectionKey, initializeAuditorRegistry, observeInspection, changeInspectionGrant, listInspectionGrants, activeInspection, historicalPermissionInventory, prepareDiagnosticProposals } from "./auditor-registry.js";
function fixture(f:(root:string)=>void) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"factory-catalog-test-")));
  try{f(root);}finally{rmSync(root,{recursive:true,force:true});}
}
test("installed catalogue advertises exact verified paths only, without executing a probe",()=>fixture(root=>{
  const entries=diagnosticCatalog();assert.equal(entries.length,14);
  assert.equal(new Set(entries.map(d=>d.id)).size,entries.length);
  assert.ok(entries.some(d=>d.available));
  for(const d of entries){
    if(!d.available){assert.equal(d.command,null);continue;}
    assert.ok(d.command?.startsWith("/"));
    const command=d.command!;
    assert.deepEqual(assessCatalogDiagnostic(command,root,root)?.resources,[command]);
    assert.equal(assessCatalogDiagnostic(command,root,undefined),null);
    assert.equal(assessCatalogDiagnostic(command+" --extra",root,root),null);
    const request={action:"shell",resources:[command],save:["*"]};
    const native={command,workdir:root};
    assert.equal(assessOpenCodePermission(request,root,"workspace-write",undefined,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"workspace-write").verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"read-only",undefined,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"approval-required",undefined,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission({...request,metadata:{cwd:"/tmp"}},root,"workspace-write",undefined,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission({...request,resources:[command,"pwd"]},root,"workspace-write",undefined,{...native,command:command+"; pwd"}).verdict,"auto");
    assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:native,projectPath:root,permissionProfile:"workspace-write"}).verdict,"auto");
  }
}));
test("catalogue tests require an exact positive round instruction and real project marker",()=>fixture(root=>{
  writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{typecheck:"tsc --noEmit",verify:"node --test",check:"node --test",build:"tsc"}}));
  writeFileSync(join(root,"pyproject.toml"),"[project]\nname='fixture'");
  mkdirSync(join(root,"tests"));
  writeFileSync(join(root,"pom.xml"),"<project/>");
  writeFileSync(join(root,"build.gradle"),"");
  for(const wrapper of ["mvnw","gradlew"])writeFileSync(join(root,wrapper),"#!/bin/sh\nexit 0\n",{mode:0o700});
  for(const {command} of testCatalog()){
    const instructions="Ejecuta "+command+".";
    const native={command,workdir:root},request={action:"shell",resources:[command]};
    const authority={instructions,agentId:"tester",requireNativeShellEvidence:true,automaticTesterCatalog:true};
    assert.ok(explicitlyRequestsCatalogTest(instructions,command),command);
    // Exact catalogue grants must not imply generic npm test authority.
    assert.ok(assessCatalogTest(command,root,native,instructions),command);
    assert.equal(assessOpenCodePermission(request,root,"approval-required",authority,native).verdict,"auto",command);
    assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:native,projectPath:root,permissionProfile:"approval-required",automaticTesterCatalog:true,roundInstructions:instructions}).verdict,"auto",command);
    for(const bad of ["No ejecutes "+command+".","Ejemplo: ejecuta "+command+".","Si quieres, ejecuta "+command+".", "Ejecuta "+command+" --extra.","Ejecuta "+command+".extra","¿Ejecuta "+command+"?","Ejecuta "+command+". No ejecutes pruebas."]){
      assert.equal(explicitlyRequestsCatalogTest(bad,command),false,bad);
      assert.equal(assessCatalogTest(command,root,native,bad),null);
    }
    assert.notEqual(assessOpenCodePermission(request,root,"approval-required",{...authority,instructions:"Revisa el código."},native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"approval-required",{...authority,automaticTesterCatalog:false},native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"read-only",authority,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"approval-required",authority,null).verdict,"auto");
    assert.notEqual(assessOpenCodePermission({...request,metadata:{input:{command:"pwd"}}},root,"approval-required",authority,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"approval-required",authority,{...native,env:{PYTHONPATH:"/tmp"}}).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(request,root,"approval-required",authority,{...native,workdir:"/tmp"}).verdict,"auto");
  }
  writeFileSync(join(root,".npmrc"),"fixture");
  assert.equal(assessCatalogTest("npm run build",root,{workdir:root},"Ejecuta npm run build."),null);
  rmSync(join(root,".npmrc"));
  writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{build:"tsc",prebuild:"arbitrary"}}));
  assert.equal(assessCatalogTest("npm run build",root,{workdir:root},"Ejecuta npm run build."),null);
  rmSync(join(root,"mvnw"));symlinkSync("/bin/sh",join(root,"mvnw"));
  assert.equal(assessCatalogTest("./mvnw -o test",root,{workdir:root},"Ejecuta ./mvnw -o test."),null);
  rmSync(join(root,"tests"),{recursive:true});symlinkSync("/tmp",join(root,"tests"));
  assert.equal(assessCatalogTest("python3 -m unittest discover",root,{workdir:root},"Ejecuta python3 -m unittest discover."),null);
}));
test("catalogue diagnostic grants retain exact scope, revoke even after removal and never remember test execution",()=>fixture(root=>{
  const prev=process.env.HOME;const db=new DatabaseSync(":memory:");
  try{
    process.env.HOME=root;mkdirSync(join(root,".opencode/bin"),{recursive:true});
    const cli=join(root,".opencode/bin/opencode");writeFileSync(cli,"fixture",{mode:0o700});
    const command=cli+" --help";const scope={projectPath:root,engine:"opencode" as const,agentId:"tester",permissionMode:"automatic",permissionProfile:"approval-required"};
    const human={verdict:"human",category:"unknown",reason:""} as const;
    const make=(command:string)=>persistentInspectionKey(scope,human,{command,workdir:root},{action:"shell",resources:[command]});
    initializeAuditorRegistry(db);
    const k=make(command);assert.ok(k);
    assert.equal(observeInspection(db,k).status,"proposed");
    assert.ok(changeInspectionGrant(db,k.id,"approve"));
    assert.ok(activeInspection(listInspectionGrants(db)[0]!));
    for(const r of testCatalog())assert.equal(make(r.command),null);
    chmodSync(cli,0o722);assert.equal(make(command),null);
    rmSync(cli);assert.ok(changeInspectionGrant(db,k.id,"revoke"));
    assert.equal(listInspectionGrants(db)[0]!.status,"revoked");
  }finally{if(prev===undefined)delete process.env.HOME;else process.env.HOME=prev;db.close();}
}));
test("history classifies fixed family names without exposing arguments",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    db.exec("CREATE TABLE execution_agents(id TEXT,agent_id TEXT);CREATE TABLE execution_decisions(engine TEXT,status TEXT,details_json TEXT,agent_run_id TEXT,kind TEXT,created_at TEXT);INSERT INTO execution_agents VALUES('a','tester')");
    db.prepare("INSERT INTO execution_decisions VALUES('opencode','orphaned',?,'a','permission','2026')").run(JSON.stringify({resources:["curl private-secret","npm run private-script","/tmp/secret-executable --help"]}));
    const result=historicalPermissionInventory(db);
    assert.equal(result.scanned,1);assert.equal(result.families.reduce((sum,f)=>sum+f.count,0),3);
    assert.deepEqual(new Set(result.families.map(f=>f.family)),new Set(["curl","npm","otra"]));
    assert.ok(!JSON.stringify(result).includes("private-secret"));assert.ok(!JSON.stringify(result).includes("secret-executable"));
  }finally{db.close();}
});

test("independent round test declarations do not persist, bypass profiles or override a prohibition",()=>fixture(root=>{
  writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{build:"tsc"}}));
  const command="npm run build",scope="AUDITOR_TEST_COMMAND: "+command;
  const native={command,workdir:root},request={action:"shell",resources:[command]};
  const auth={agentId:"tester",instructions:"Valida el proyecto.",requireNativeShellEvidence:true,automaticTesterCatalog:true,capabilityScope:scope};
  assert.equal(assessOpenCodePermission(request,root,"approval-required",auth,native).verdict,"auto");
  assert.notEqual(assessOpenCodePermission(request,root,"approval-required",{...auth,capabilityScope:""},native).verdict,"auto");
  assert.notEqual(assessOpenCodePermission(request,root,"approval-required",{...auth,instructions:"No ejecutes pruebas."},native).verdict,"auto");
  assert.notEqual(assessOpenCodePermission(request,root,"approval-required",{...auth,instructions:scope,capabilityScope:""},native).verdict,"auto");
  assert.notEqual(assessOpenCodePermission(request,root,"read-only",auth,native).verdict,"auto");
  assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:native,projectPath:root,permissionProfile:"approval-required",automaticTesterCatalog:true,roundInstructions:auth.instructions,capabilityScope:scope}).verdict,"auto");
}));

test("explicit build scope never grants unrelated generic node tests",()=>fixture(root=>{
  writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{build:"tsc",test:"node --test"}}));
  const authority={agentId:"tester",instructions:"Ejecuta npm run build.",requireNativeShellEvidence:true,automaticTesterCatalog:true};
  for(const command of ["npm test","node --test"]){
    const native={command,workdir:root};
    assert.notEqual(assessOpenCodePermission({action:"shell",resources:[command]},root,"approval-required",authority,native).verdict,"auto");
    assert.notEqual(assessAuditorTool({engine:"claude",toolName:"Bash",input:native,projectPath:root,permissionProfile:"approval-required",automaticTesterCatalog:true,roundInstructions:authority.instructions}).verdict,"auto");
  }
}));

test("preventive proposals are exact, idempotent and preserve revoked state",()=>fixture(root=>{
  // These proposals never activate authority.
  writeFileSync(join(root,"package.json"),"{}");
  const db=new DatabaseSync(":memory:");
  try {
    initializeAuditorRegistry(db);
    const n=prepareDiagnosticProposals(db,root,"opencode");
    assert.equal(n,diagnosticCatalog().filter(d=>d.available).length);
    assert.ok(n>0);
    assert.equal(prepareDiagnosticProposals(db,root,"opencode"),0);
    const rows=listInspectionGrants(db);
    assert.ok(rows.every(r=>r.status==="proposed"&&r.observed===0&&r.historicalCount===0&&r.uses===0));
    assert.ok(changeInspectionGrant(db,rows[0]!.id,"revoke"));
    assert.equal(prepareDiagnosticProposals(db,root,"opencode"),0);
    assert.equal(listInspectionGrants(db).find(r=>r.id===rows[0]!.id)?.status,"revoked");
    assert.throws(()=>prepareDiagnosticProposals(db,"/","opencode"));
    const noMarker=join(root,"empty");mkdirSync(noMarker);
    assert.throws(()=>prepareDiagnosticProposals(db,noMarker,"opencode"));
  }finally{db.close();}
}));
