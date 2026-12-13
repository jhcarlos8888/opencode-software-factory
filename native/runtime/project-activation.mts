import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,readFileSync,realpathSync} from "node:fs";
import {basename,dirname,isAbsolute,join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {factoryStateDirLoose} from "./state-dir.mjs";

// Misión final §2.3 — Activación persistente por proyecto (mínima, segura).
// La tabla vive en la MISMA SQLite autoritativa del estado nativo único; solo
// guarda activación y perfil operativo del proyecto (datos declarativos no
// sensibles). Asignaciones, modelos, presupuestos y proveedores siguen en sus
// tablas existentes: esto NO crea una segunda fuente de verdad para ellos.
// Precedencia aplicada al usar la fábrica (documentada, de mayor a menor):
//   1. políticas de seguridad/autorización del operador (código y registro FAMR)
//   2. preferencias explícitas de la sesión (p. ej. --profile en la invocación)
//   3. perfil autorizado del proyecto (esta tabla)
//   4. configuración global de Software Factory (registro/asignaciones)
//   5. valores seguros por defecto
// Un repositorio jamás puede autorizar proveedores, costes o permisos: aquí
// solo se registra que el OPERADOR activó la fábrica para una raíz canónica.
// RC7 §3: nombres unificados con las plantillas de models.py/model_profiles
// (economic|balanced|premium|custom). `quality` queda como ALIAS histórico de
// `premium` (aceptado en entrada y normalizado en lectura; jamás se guarda).
export const PROJECT_PROFILES=["economic","balanced","premium","custom"] as const;
export type ProjectProfile=typeof PROJECT_PROFILES[number];
export function normalizeProjectProfile(name:string):ProjectProfile{
  const n=name==="quality"?"premium":name;
  if(!(PROJECT_PROFILES as readonly string[]).includes(n))throw Error(`perfil inválido: ${name} (usa ${PROJECT_PROFILES.join("|")} o el alias quality)`);
  return n as ProjectProfile;
}
export interface ProjectActivation{canonicalRoot:string;displayPath:string;profile:string;active:boolean;createdAt:string;updatedAt:string}
const DDL=`CREATE TABLE IF NOT EXISTS factory_project_activations(
 canonical_root TEXT PRIMARY KEY,
 display_path TEXT NOT NULL,
 profile TEXT NOT NULL DEFAULT 'balanced',
 active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
)`;
function nowIso():string{return new Date().toISOString();}
function dbFileFor(stateDir:string):string{return join(stateDir,"control-center","control-center.sqlite");}
function gitOut(dir:string,args:string[]):string{
  return execFileSync("git",["-C",dir,...args],{encoding:"utf8",timeout:3000,stdio:["ignore","pipe","ignore"]}).trim();
}
/** Raíz canónica: raíz del worktree principal si está en Git (los worktrees
 * enlazados comparten activación vía --git-common-dir; los subdirectorios de
 * un monorepo resuelven a la raíz), o el propio directorio si no hay Git. */
export function canonicalProjectRoot(projectDir:string):string{
  const real=realpathSync(resolve(projectDir));
  try{
    const top=realpathSync(gitOut(real,["rev-parse","--show-toplevel"]));
    try{
      const common=gitOut(real,["rev-parse","--git-common-dir"]);
      if(common){
        const commonAbs=isAbsolute(common)?common:resolve(real,common);
        if(basename(commonAbs)===".git")return realpathSync(dirname(commonAbs));
      }
    }catch{}
    return top;
  }catch{return real;}
}
function openDb(stateDir:string,create:boolean):DatabaseSync|null{
  const file=dbFileFor(stateDir);
  if(!create&&!existsSync(file))return null;
  if(create)mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);
  if(create)db.exec(DDL);
  return db;
}
function readRow(db:DatabaseSync,root:string):ProjectActivation|null{
  try{
    const has=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='factory_project_activations'").get();
    if(!has)return null;
    const r=db.prepare("SELECT canonical_root,display_path,profile,active,created_at,updated_at FROM factory_project_activations WHERE canonical_root=?").get(root) as Record<string,unknown>|undefined;
    if(!r)return null;
    return {canonicalRoot:String(r.canonical_root),displayPath:String(r.display_path),profile:String(r.profile),active:Number(r.active)===1,createdAt:String(r.created_at),updatedAt:String(r.updated_at)};
  }catch{return null;}
}
export interface EffectiveProjectProfile{name:string;templateAssignments:Record<string,string>;applied:boolean}
export interface ProjectStatus{stateDir:string|null;stateSource:string|null;canonicalRoot:string;activated:boolean;activation:ProjectActivation|null;enabledProviders:number|null;gatewayPort:number|null;effectiveProfile:EffectiveProjectProfile|null}
export function projectStatus(projectDir:string):ProjectStatus{
  const root=canonicalProjectRoot(projectDir);
  const sd=factoryStateDirLoose();
  const base:ProjectStatus={stateDir:sd?.dir??null,stateSource:sd?.source??null,canonicalRoot:root,activated:false,activation:null,enabledProviders:null,gatewayPort:null,effectiveProfile:null};
  if(sd){
    try{
      const raw=readFileSync(join(sd.dir,"gateway.port"),"utf8").trim();
      const port=Number(raw);if(Number.isInteger(port)&&port>0)base.gatewayPort=port;
    }catch{}
  }
  const db=sd?openDb(sd.dir,false):null;
  if(!db)return base;
  try{
    const row=readRow(db,root);
    if(row){base.activation=row;base.activated=row.active;
      if(row.active){
        try{base.effectiveProfile=readEffectiveProfile(db,normalizeProjectProfile(row.profile));}catch{base.effectiveProfile=null;}
      }
    }
    try{
      const has=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='router_providers'").get();
      if(has)base.enabledProviders=Number((db.prepare("SELECT COUNT(*) AS n FROM router_providers WHERE enabled=1").get() as {n:unknown}).n)||0;
    }catch{}
  }finally{db.close();}
  return base;
}
function readEffectiveProfile(db:DatabaseSync,profile:string):EffectiveProjectProfile|null{
  try{
    const has=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='model_profiles'").get();
    if(!has)return {name:profile,templateAssignments:{},applied:false};
    const r=db.prepare("SELECT payload_json FROM model_profiles WHERE name=?").get(profile) as {payload_json:string}|undefined;
    if(!r)return {name:profile,templateAssignments:{},applied:false};
    const parsed=JSON.parse(r.payload_json) as {assignments?:unknown};
    const raw=parsed.assignments&&typeof parsed.assignments==="object"&&!Array.isArray(parsed.assignments)?parsed.assignments as Record<string,unknown>:{}
    const templateAssignments:Record<string,string>={};
    for(const [agent,model] of Object.entries(raw))if(typeof model==="string"&&model.trim())templateAssignments[agent]=model;
    return {name:profile,templateAssignments,applied:Object.keys(templateAssignments).length>0};
  }catch{return null;}
}
/** Perfil EFECTIVO del proyecto: solo si la activación está activa. La plantilla
 * vive en model_profiles (canal humano models.py); aquí solo se LEE. Sin
 * activación ⇒ null (rigen las asignaciones globales, sin override). */
export function effectiveProjectProfile(projectDir:string):EffectiveProjectProfile|null{
  const sd=factoryStateDirLoose(); if(!sd)return null;
  const db=openDb(sd.dir,false); if(!db)return null;
  try{const row=readRow(db,canonicalProjectRoot(projectDir)); if(!row||!row.active)return null; return readEffectiveProfile(db,normalizeProjectProfile(row.profile));}
  catch{return null;}finally{db.close();}
}
export interface AssignmentLike{agentId:string;engine:string;modelId:string;[key:string]:unknown}
export interface ProfileOverlayResult<T>{assignments:T[];profile:string|null;templateAssignments:Record<string,string>;applied:Array<{agentId:string;fromEngine:string;toEngine:string;fromModelId:string;toModelId:string}>}
/** Aplica la plantilla del perfil efectivo del proyecto sobre asignaciones
 * globales SIN modificarlas (objetos nuevos). Motor efectivo: harness del
 * proveedor registrado del modelo destino (claude/opencode; `any` o sin
 * harness conserva el motor base). Modelo destino no registrado ⇒ fail-closed.
 * Sin activación o con plantilla vacía ⇒ identidad (perfil solo declarativo). */
export function applyProjectProfileAssignments<T extends AssignmentLike>(assignments:T[],projectDir:string):ProfileOverlayResult<T>{
  const unchanged:ProfileOverlayResult<T>={assignments,profile:null,templateAssignments:{},applied:[]};
  const sd=factoryStateDirLoose(); if(!sd)return unchanged;
  const db=openDb(sd.dir,false); if(!db)return unchanged;
  try{
    const row=readRow(db,canonicalProjectRoot(projectDir));
    if(!row||!row.active)return unchanged;
    const profileName=normalizeProjectProfile(row.profile);
    const eff=readEffectiveProfile(db,profileName);
    const template=eff?.templateAssignments??{};
    if(!Object.keys(template).length)return {...unchanged,profile:profileName,templateAssignments:template};
    const applied:ProfileOverlayResult<T>["applied"]=[];
    const out=assignments.map(a=>{
      const target=template[a.agentId];
      if(!target||target===a.modelId)return a;
      let engine=a.engine;
      try{
        const m=db.prepare("SELECT provider_id FROM router_models WHERE exact_id=?").get(target) as {provider_id:string}|undefined;
        if(!m)throw Error(`perfil efectivo "${profileName}" referencia un modelo no registrado para ${a.agentId}: ${target} (fail-closed: regístralo por models.py o corrige la plantilla del perfil)`);
        const pv=db.prepare("SELECT harness FROM router_providers WHERE provider_id=?").get(m.provider_id) as {harness:string}|undefined;
        if(pv?.harness==="claude")engine="claude"; else if(pv?.harness==="opencode")engine="opencode";
      }catch(e){ if(e instanceof Error&&e.message.includes("no registrado"))throw e; throw Error(`perfil efectivo "${profileName}": no se pudo resolver el motor de ${target} para ${a.agentId} (fail-closed)`); }
      applied.push({agentId:a.agentId,fromEngine:a.engine,toEngine:engine,fromModelId:a.modelId,toModelId:target});
      return {...a,engine,modelId:target};
    });
    return {assignments:out,profile:profileName,templateAssignments:template,applied};
  }finally{db.close();}
}
export function activateProject(projectDir:string,rawProfile:string):ProjectActivation{
  const profile=normalizeProjectProfile(rawProfile);
  const sd=factoryStateDirLoose();
  if(!sd)throw Error("sin estado nativo resoluble (define FACTORY_NATIVE_STATE_DIR o inicializa con factory-claude init)");
  const root=canonicalProjectRoot(projectDir);
  const db=openDb(sd.dir,true)!;
  try{
    const prev=readRow(db,root);
    const ts=nowIso();
    db.prepare(`INSERT INTO factory_project_activations (canonical_root,display_path,profile,active,created_at,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(canonical_root) DO UPDATE SET display_path=excluded.display_path,profile=excluded.profile,active=1,updated_at=excluded.updated_at`)
      .run(root,root,profile,1,prev?.createdAt??ts,ts);
    return readRow(db,root)!;
  }finally{db.close();}
}
export function deactivateProject(projectDir:string):ProjectActivation{
  const sd=factoryStateDirLoose();
  if(!sd)throw Error("sin estado nativo resoluble (define FACTORY_NATIVE_STATE_DIR o inicializa con factory-claude init)");
  const root=canonicalProjectRoot(projectDir);
  const db=openDb(sd.dir,true)!;
  try{
    const prev=readRow(db,root);
    const ts=nowIso();
    db.prepare(`INSERT INTO factory_project_activations (canonical_root,display_path,profile,active,created_at,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(canonical_root) DO UPDATE SET active=0,updated_at=excluded.updated_at`)
      .run(root,root,prev?.profile??"balanced",0,prev?.createdAt??ts,ts);
    return readRow(db,root)!;
  }finally{db.close();}
}
// CLI humana/hook: activate|deactivate|status|resolve [--project DIR] [--profile ID]
const argv=process.argv.slice(2);
const cmd=argv[0];
function argVal(name:string):string|undefined{const i=argv.indexOf(name);return i>=0&&argv[i+1]?argv[i+1]:undefined;}
import {pathToFileURL} from "node:url";
const isMain=process.argv[1]?import.meta.url===pathToFileURL(process.argv[1]).href:false;
if(cmd&&isMain){
  const project=argVal("--project")??process.env.CLAUDE_PROJECT_DIR??process.cwd();
  try{
    if(cmd==="activate"){
      const profile=argVal("--profile")??"balanced";
      const a=activateProject(project,profile);
      console.log(JSON.stringify({ok:true,activated:true,canonicalRoot:a.canonicalRoot,profile:a.profile,note:"activación persistida (idempotente); preferencias conservadas al desactivar"}));
    }else if(cmd==="deactivate"){
      const a=deactivateProject(project);
      console.log(JSON.stringify({ok:true,activated:false,canonicalRoot:a.canonicalRoot,profile:a.profile,note:"desactivada; datos y preferencias conservados"}));
    }else if(cmd==="status"){
      console.log(JSON.stringify({ok:true,...projectStatus(project)}));
    }else if(cmd==="resolve"){
      console.log(JSON.stringify({ok:true,canonicalRoot:canonicalProjectRoot(project)}));
    }else{
      console.error(`uso: project-activation.mjs activate|deactivate|status|resolve [--project DIR] [--profile economic|balanced|premium|custom] (quality=alias de premium)`);
      process.exit(2);
    }
  }catch(e){
    console.log(JSON.stringify({ok:false,error:String((e as Error)?.message??e)}));
    process.exit(1);
  }
}
