import { diagnosticCatalog, diagnosticCandidate, diagnosticLabel, assessCatalogDiagnostic } from "./auditor-diagnostic-catalog.js";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { buildCapabilityScope } from "./auditor-capabilities.js";
import { lstatSync, realpathSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { assessAutomaticTesterGitInspection, requestsSandboxBypass, type AuditorAssessment } from "./auditor-policy.js";

const POLICY = "inspection-v1";
type Engine = "opencode" | "claude";
type Scope = { projectPath: string; engine: Engine; agentId: string; permissionProfile: string; permissionMode: string };
export type InspectionKey = { id: string; projectPath: string; engine: Engine; agentId: "tester"; command: string };
export type InspectionGrant = InspectionKey & {
  status: "proposed" | "active" | "revoked"; observed: number; uses: number; historicalCount: number;
  createdAt: string; lastSeenAt: string; lastUsedAt: string | null;
  approvedAt: string | null; revokedAt: string | null; expiresAt: string | null;
  policy: string;
};
const versions = new Set(["node --version","npm --version","python3 --version","jq --version"]);
const metadata = new Set(["git status --porcelain","git status --porcelain=v1","git status --short",
  "git diff --stat","git diff --check","git diff --name-only","git diff --numstat","git diff --name-status"]);
function eligibleInspection(command:string):boolean {
  return versions.has(command)||metadata.has(command)||diagnosticCandidate(command);
}
function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
}
export function initializeAuditorRegistry(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS auditor_inspection_grants (
    id TEXT PRIMARY KEY, project_path TEXT NOT NULL, engine TEXT NOT NULL CHECK(engine IN ('claude','opencode')),
    agent_id TEXT NOT NULL CHECK(agent_id='tester'), command TEXT NOT NULL, policy TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('proposed','active','revoked')), observed INTEGER NOT NULL DEFAULT 0,
    historical_count INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
    last_used_at TEXT, approved_at TEXT, revoked_at TEXT, expires_at TEXT,
    UNIQUE(project_path,engine,agent_id,command,policy)
  );`);
  if(!db.prepare("PRAGMA table_info(auditor_inspection_grants)").all().some(c=>c.name==="historical_count")) db.exec("ALTER TABLE auditor_inspection_grants ADD COLUMN historical_count INTEGER NOT NULL DEFAULT 0");
}
function key(scope: Scope, command: string): InspectionKey {
  return {id:createHash("sha256").update(JSON.stringify([POLICY,scope.projectPath,scope.engine,scope.agentId,command])).digest("hex"),
    projectPath:scope.projectPath,engine:scope.engine,agentId:"tester",command};
}
/** A remembered grant may never authorize code execution, edits, broad patterns,
 * manual or read-only roles. Recheck native evidence, root and Git configuration
 * on every use; the historical log alone is not native evidence. */
export function persistentInspectionKey(scope: Scope, assessment: AuditorAssessment,
    nativeInput: unknown, request?: unknown): InspectionKey | null {
  if (scope.agentId !== "tester" || scope.permissionProfile !== "approval-required" ||
      scope.permissionMode !== "automatic" || !["claude","opencode"].includes(scope.engine) ||
      assessment.verdict === "block" || assessment.category === "high-risk") return null;
  const n=obj(nativeInput), command=n.command;
  if (typeof command !== "string" || !eligibleInspection(command) ||
      n.workdir !== scope.projectPath || (n.cwd !== undefined && n.cwd !== scope.projectPath) ||
      n.env !== undefined || n.environment !== undefined || requestsSandboxBypass(n)) return null;
  try {
    if (!lstatSync(scope.projectPath).isDirectory() || realpathSync(scope.projectPath) !== scope.projectPath) return null;
  } catch { return null; }
  if (scope.engine === "opencode") {
    const r=obj(request), m=obj(r.metadata), i=obj(m.input);
    if ((r.action ?? r.permission) !== "shell" || !Array.isArray(r.resources) ||
        r.resources.length !== 1 || r.resources[0] !== command ||
        [r,m,i].some(x=>requestsSandboxBypass(x) || x.env!==undefined || x.environment!==undefined ||
          (x.workdir!==undefined && x.workdir!==scope.projectPath) ||
          (x.cwd!==undefined && x.cwd!==scope.projectPath) ||
          (x.command!==undefined && x.command!==command))) return null;
  }
  if(diagnosticCandidate(command)&&!assessCatalogDiagnostic(command,scope.projectPath,scope.projectPath))return null;
  if (metadata.has(command) && !assessAutomaticTesterGitInspection(command,n,scope.projectPath)) return null;
  return key(scope,command);
}
const columns = `id,project_path AS projectPath,engine,agent_id AS agentId,command,status,observed,uses,historical_count AS historicalCount,
  created_at AS createdAt,last_seen_at AS lastSeenAt,last_used_at AS lastUsedAt,approved_at AS approvedAt,
  revoked_at AS revokedAt,expires_at AS expiresAt,policy`;
export function observeInspection(db: DatabaseSync, k: InspectionKey, now = new Date().toISOString()): InspectionGrant {
  db.prepare(`INSERT INTO auditor_inspection_grants(id,project_path,engine,agent_id,command,policy,status,observed,created_at,last_seen_at)
    VALUES(?,?,?,?,?,?,'proposed',1,?,?) ON CONFLICT(id) DO UPDATE SET observed=observed+1,last_seen_at=excluded.last_seen_at`)
    .run(k.id,k.projectPath,k.engine,k.agentId,k.command,POLICY,now,now);
  return db.prepare(`SELECT ${columns} FROM auditor_inspection_grants WHERE id=?`).get(k.id) as unknown as InspectionGrant;
}
export function activeInspection(grant: InspectionGrant, now = new Date().toISOString()): boolean {
  return grant.status==="active" && grant.policy===POLICY && grant.expiresAt!==null && grant.expiresAt>now;
}
export function recordInspectionUse(db: DatabaseSync, id: string, now = new Date().toISOString()): void {
  db.prepare("UPDATE auditor_inspection_grants SET uses=uses+1,last_used_at=? WHERE id=? AND status='active' AND policy=? AND expires_at>?")
    .run(now,id,POLICY,now);
}
/** Explicit human approval only, not a tool callable by an agent. Grant the
 * already-observed capability, never commands or scopes supplied by the client. */
export function changeInspectionGrant(db: DatabaseSync, id: string, action: "approve" | "revoke", now = new Date()): boolean {
  const row=db.prepare(`SELECT ${columns} FROM auditor_inspection_grants WHERE id=?`).get(id) as unknown as InspectionGrant | undefined;
  if (!row || row.policy!==POLICY) return false;
  const iso=now.toISOString();
  if (action==="revoke") return Number(db.prepare("UPDATE auditor_inspection_grants SET status='revoked',revoked_at=? WHERE id=? AND status!='revoked'").run(iso,id).changes)===1;
  if (!eligibleInspection(row.command))return false;
  if (!persistentInspectionKey({...row,permissionProfile:"approval-required",permissionMode:"automatic"},
    {verdict:"human",category:"unknown",reason:""}, {command:row.command,workdir:row.projectPath},
    row.engine==="opencode"?{action:"shell",resources:[row.command]}:undefined)) return false;
  const expiry=new Date(now.getTime()+30*24*60*60*1000).toISOString();
  return Number(db.prepare("UPDATE auditor_inspection_grants SET status='active',approved_at=?,expires_at=?,revoked_at=NULL WHERE id=?").run(iso,expiry,id).changes)===1;
}
export function listInspectionGrants(db: DatabaseSync): InspectionGrant[] {
  return db.prepare(`SELECT ${columns} FROM auditor_inspection_grants ORDER BY last_seen_at DESC LIMIT 200`).all() as unknown as InspectionGrant[];
}
/** Historical inventory: only closed vocabulary; unknown shell programs,
 * arguments, credentials and file contents are not copied into the registry. */
export function historicalPermissionInventory(db: DatabaseSync) {
  const rows=db.prepare(`SELECT d.engine,d.status,d.details_json AS details,a.agent_id AS agentId
    FROM execution_decisions d JOIN execution_agents a ON a.id=d.agent_run_id
    WHERE d.kind='permission' ORDER BY d.created_at DESC LIMIT 5000`).all();
  const groups=new Map<string,{engine:string;agentId:string;command:string;status:string;count:number}>();
  const families=new Map<string,{family:string;status:string;count:number}>();
  const known=new Set(["git","npm","node","python3","java","javac","mvn","mvnw","gradle","gradlew","opencode","claude","jq","grep","ls","head","tail","find","cat","echo","curl","systemctl","bash","sh","command","sed","stat","sqlite3"]);
  for(const row of rows){
    let detail: Record<string,unknown>={};
    try { detail=obj(JSON.parse(String(row.details))); } catch { /* redact malformed */ }
    const input=obj(detail.input), resources=detail.resources;
    const command=row.engine==="opencode"&&Array.isArray(resources)&&resources.length===1?resources[0]:input.command;
    const label=typeof command==="string"&&(versions.has(command)||metadata.has(command)||["npm test","node --test","npm run typecheck","npm run verify","npm run build","npm run check","python3 -m unittest discover","./mvnw -o test","./gradlew test --offline"].includes(command))?command:
      typeof command==="string"?diagnosticLabel(command)??"Otra operación (redactada)":"Operación compuesta (redactada)";
    // Count family labels, not raw paths, arguments, file contents or patterns.
    const operations=Array.isArray(resources)?resources:[input.command];
    for(const op of operations.slice(0,64)){
      const first=typeof op==="string"?op.trim().split(/\s+/,1)[0]?.split("/").at(-1):undefined;
      const family=first&&known.has(first)?first:"otra";
      const fk=JSON.stringify([family,row.status]);
      const f=families.get(fk)??{family,status:String(row.status),count:0};f.count++;families.set(fk,f);
    }
    const k=JSON.stringify([row.engine,row.agentId,label,row.status]);
    const item=groups.get(k)??{engine:String(row.engine),agentId:String(row.agentId),command:label,status:String(row.status),count:0};
    item.count++;groups.set(k,item);
  }
  return {scanned:rows.length,groups:[...groups.values()].sort((a,b)=>b.count-a.count),families:[...families.values()].sort((a,b)=>b.count-a.count)};
}

/** Historic approvals are leads, NOT native evidence or active grants. Recount
 * idempotently from recorded role/scope; never change active/revoked status. */
export function collectHistoricalInspectionProposals(db: DatabaseSync): number {
  const rows=db.prepare(`SELECT d.engine,d.details_json AS details,d.created_at AS at,
    a.agent_id AS agentId,a.permission_profile AS profile,r.project_path AS projectPath,
    r.configuration_snapshot_json AS snapshot FROM execution_decisions d
    JOIN execution_agents a ON a.id=d.agent_run_id AND a.run_id=d.run_id AND a.engine=d.engine
    JOIN execution_runs r ON r.id=d.run_id WHERE d.kind='permission' AND d.status='approved'
    AND a.agent_id='tester' AND a.permission_profile='approval-required' ORDER BY d.created_at DESC LIMIT 5000`).all();
  const grouped=new Map<string,{k:InspectionKey;count:number;at:string}>();
  for(const row of rows){
    try {
      const snap=obj(JSON.parse(String(row.snapshot)));
      if(snap.securityAudit||snap.focusedRevalidation||!Array.isArray(snap.assignments)) continue;
      if(!snap.assignments.some(v=>{const a=obj(v);return a.agentId==="tester"&&a.engine===row.engine&&a.enabled===true&&a.permissionMode==="automatic";})) continue;
      const detail=obj(JSON.parse(String(row.details)));
      if(obj(detail.auditor).verdict==="block"||obj(detail.auditor).category==="high-risk") continue;
      const command=row.engine==="opencode"&&Array.isArray(detail.resources)&&detail.resources.length===1?detail.resources[0]:row.engine==="claude"?obj(detail.input).command:null;
      if(typeof command!=="string"||!eligibleInspection(command)) continue;
      const projectPath=String(row.projectPath),engine=row.engine as Engine;
      // This validates proposal eligibility, not the historical execution.
      const k=persistentInspectionKey({projectPath,engine,agentId:"tester",permissionProfile:"approval-required",permissionMode:"automatic"},
        {verdict:"human",category:"unknown",reason:"Historical proposal only"},{command,workdir:projectPath},engine==="opencode"?{action:"shell",resources:[command]}:undefined);
      if(!k) continue;
      const g=grouped.get(k.id)??{k,count:0,at:String(row.at)};g.count++;grouped.set(k.id,g);
    }catch{/* Ignore malformed or noncanonical historical entries. */}
  }
  const insert=db.prepare(`INSERT INTO auditor_inspection_grants(id,project_path,engine,agent_id,command,policy,status,observed,historical_count,created_at,last_seen_at)
    VALUES(?,?,?,?,?,?,'proposed',0,?,?,?) ON CONFLICT(id) DO UPDATE SET historical_count=excluded.historical_count`);
  for(const {k,count,at} of grouped.values()) insert.run(k.id,k.projectPath,k.engine,k.agentId,k.command,POLICY,count,at,at);
  return grouped.size;
}


/** Operator-requested proposals, not active grants. No model may supply
 * executable paths or arbitrary commands. Existing revoked grants remain revoked. */
export function prepareDiagnosticProposals(db:DatabaseSync,projectPath:string,engine:Engine,now=new Date().toISOString()):number{
  if(!["opencode","claude"].includes(engine)||!buildCapabilityScope(projectPath).testRoots.includes(projectPath))
    throw new Error("Selecciona una raíz canónica de un proyecto concreto.");
  if(![".git","package.json","pom.xml","build.gradle","build.gradle.kts","pyproject.toml","setup.cfg","go.mod","Cargo.toml"].some(name=>{
    try{const p=resolve(projectPath,name),s=lstatSync(p);return realpathSync(p)===p&&(s.isFile()||s.isDirectory());}catch{return false;}
  }))throw new Error("No se encontró un marcador de proyecto verificable.");
  const scope={projectPath,engine,agentId:"tester",permissionProfile:"approval-required",permissionMode:"automatic"};
  const insert=db.prepare(`INSERT INTO auditor_inspection_grants(id,project_path,engine,agent_id,command,policy,status,observed,historical_count,created_at,last_seen_at)
    VALUES(?,?,?,?,?,?,'proposed',0,0,?,?) ON CONFLICT(id) DO NOTHING`);
  let count=0;
  for(const d of diagnosticCatalog()){
    if(!d.available||!d.command)continue;
    const k=persistentInspectionKey(scope,{verdict:"human",category:"unknown",reason:"Operator proposal only"},
      {command:d.command,workdir:projectPath},engine==="opencode"?{action:"shell",resources:[d.command]}:undefined);
    if(k)count+=Number(insert.run(k.id,k.projectPath,k.engine,k.agentId,k.command,POLICY,now,now).changes);
  }
  return count;
}
