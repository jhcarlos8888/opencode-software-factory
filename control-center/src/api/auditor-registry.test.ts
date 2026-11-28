import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { initializeAuditorRegistry,collectHistoricalInspectionProposals,persistentInspectionKey,observeInspection,activeInspection,changeInspectionGrant,listInspectionGrants,recordInspectionUse,historicalPermissionInventory } from "./auditor-registry.js";

const human={verdict:"human",category:"unknown",reason:""} as const;
test("native inspection grants persist, expire, revoke, and never authorize arbitrary operations",()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"auditor-registry-")));
  const path=join(root,"ledger.sqlite");
  const scope={projectPath:root,engine:"opencode",agentId:"tester",permissionMode:"automatic",permissionProfile:"approval-required"} as const;
  const make=(command:string,native={},request={},context={})=>persistentInspectionKey({...scope,...context},human,{command,workdir:root,...native},{action:"shell",resources:[command],...request});
  let db=new DatabaseSync(path);
  try {
    initializeAuditorRegistry(db);
    const k=make("node --version")!;
    assert.ok(k);
    assert.equal(activeInspection(observeInspection(db,k)),false);
    assert.equal(changeInspectionGrant(db,k.id,"approve",new Date("2026-11-28T00:00:00Z")),true);
    db.close();db=new DatabaseSync(path);initializeAuditorRegistry(db);
    let row=listInspectionGrants(db)[0]!;
    assert.equal(activeInspection(row,"2026-11-29T00:00:00.000Z"),true);
    assert.equal(activeInspection(row,"2026-12-29T00:00:00.000Z"),false);
    recordInspectionUse(db,k.id,"2026-11-29T00:00:00.000Z");
    assert.equal(listInspectionGrants(db)[0]!.uses,1);
    assert.equal(changeInspectionGrant(db,k.id,"revoke"),true);
    row=observeInspection(db,k);
    assert.equal(row.status,"revoked");
    assert.equal(activeInspection(row),false);
    for(const c of ["node *","node --test","node -e '1'","node --version; echo x","node --version --help","sudo node --version","git push","git diff -U2 -- .env"])
      assert.equal(make(c),null,c);
    assert.equal(make("node --version",{workdir:"/tmp"}),null);
    assert.equal(make("node --version",{env:{NODE_OPTIONS:"evil"}}),null);
    assert.equal(make("node --version",{}, {resources:["node *"]}),null);
    assert.equal(make("node --version",{}, {metadata:{input:{command:"node --test"}}}),null);
    assert.equal(make("node --version",{}, {}, {permissionMode:"manual"}),null);
    assert.equal(make("node --version",{}, {}, {permissionProfile:"read-only"}),null);
    assert.equal(make("node --version",{}, {}, {agentId:"implementer"}),null);
    assert.equal(persistentInspectionKey(scope,{verdict:"block",category:"high-risk",reason:""},{command:"node --version",workdir:root}),null);
    const claude=persistentInspectionKey({...scope,engine:"claude"},human,{command:"node --version",workdir:root})!;
    assert.notEqual(claude.id,k.id);
    const other=join(root,"another");execFileSync("mkdir",["-p",other]);
    assert.notEqual(persistentInspectionKey({...scope,projectPath:other},human,{command:"node --version",workdir:other},{action:"shell",resources:["node --version"]})?.id,k.id);
    const link=join(root,"symlink");symlinkSync(other,link);
    assert.equal(persistentInspectionKey({...scope,projectPath:link},human,{command:"node --version",workdir:link},{action:"shell",resources:["node --version"]}),null);
    execFileSync("git",["init","-q",root]);
    assert.ok(make("git status --porcelain"));
    execFileSync("git",["-C",root,"config","core.fsmonitor","unexpected"]);
    assert.equal(make("git status --porcelain"),null);
  }finally{db.close();rmSync(root,{recursive:true,force:true});}
});
test("historical inventory redacts unclassified commands and never activates grants",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    initializeAuditorRegistry(db);
    db.exec("CREATE TABLE execution_agents(id TEXT,agent_id TEXT);CREATE TABLE execution_decisions(engine TEXT,status TEXT,details_json TEXT,agent_run_id TEXT,kind TEXT,created_at TEXT);INSERT INTO execution_agents VALUES('a','tester')");
    const add=db.prepare("INSERT INTO execution_decisions VALUES('opencode','approved',?,'a','permission','2026')");
    add.run(JSON.stringify({resources:["node --version"]}));add.run(JSON.stringify({resources:["curl secret-token"]}));
    const inventory=historicalPermissionInventory(db);
    assert.equal(inventory.scanned,2);
    assert.ok(JSON.stringify(inventory).includes("node --version"));
    assert.ok(!JSON.stringify(inventory).includes("secret-token"));
    assert.deepEqual(listInspectionGrants(db),[]);
  }finally{db.close();}
});

test("historical approvals yield idempotent proposed grants only for matching automatic Tester scope",()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"auditor-history-")));const db=new DatabaseSync(":memory:");
 try{
  initializeAuditorRegistry(db);execFileSync("git",["init","-q",root]);
  db.exec("CREATE TABLE execution_runs(id TEXT,project_path TEXT,configuration_snapshot_json TEXT);CREATE TABLE execution_agents(id TEXT,run_id TEXT,agent_id TEXT,engine TEXT,permission_profile TEXT);CREATE TABLE execution_decisions(engine TEXT,status TEXT,details_json TEXT,agent_run_id TEXT,run_id TEXT,kind TEXT,created_at TEXT)");
  const snap=JSON.stringify({assignments:[{agentId:"tester",engine:"opencode",enabled:true,permissionMode:"automatic"}]});
  db.prepare("INSERT INTO execution_runs VALUES(?,?,?)").run("r",root,snap);
  db.exec("INSERT INTO execution_agents VALUES('a','r','tester','opencode','approval-required');INSERT INTO execution_agents VALUES('b','r','implementer','opencode','workspace-write')");
  const add=db.prepare("INSERT INTO execution_decisions VALUES('opencode',?,?,?,'r','permission','2026-11-27T00:00:00.000Z')");
  add.run("approved",JSON.stringify({resources:["git status --porcelain"]}),"a");
  add.run("approved",JSON.stringify({resources:["git status --porcelain"]}),"a");
  add.run("approved",JSON.stringify({resources:["node --test"]}),"a");
  add.run("approved",JSON.stringify({resources:["node --version","npm test"]}),"a");
  add.run("approved",JSON.stringify({resources:["npm --version"]}),"b");
  add.run("rejected",JSON.stringify({resources:["jq --version"]}),"a");
  assert.equal(collectHistoricalInspectionProposals(db),1);assert.equal(collectHistoricalInspectionProposals(db),1);
  const grant=listInspectionGrants(db)[0]!;assert.equal(grant.historicalCount,2);assert.equal(grant.observed,0);assert.equal(grant.status,"proposed");
  assert.ok(changeInspectionGrant(db,grant.id,"revoke"));collectHistoricalInspectionProposals(db);assert.equal(listInspectionGrants(db)[0]!.status,"revoked");
 }finally{db.close();rmSync(root,{recursive:true,force:true});}
});
