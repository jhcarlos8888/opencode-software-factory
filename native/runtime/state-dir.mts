import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {existsSync,mkdirSync,realpathSync} from "node:fs";

// Misión III §1 — Estado nativo UNIFICADO y autoritativo.
// Una sola base de datos nativa (control-center/control-center.sqlite dentro
// del state-dir) es compartida por ledger, delegate, audit, router y gateway.
// Precedencia de variables (la primera definida manda):
//   1. FACTORY_NATIVE_STATE_DIR  (autoritativa; la fija el launcher factory-claude)
//   2. FACTORY_GATEWAY_STATE_DIR (compatibilidad histórica del gateway)
//   3. FACTORY_STATE_DIR         (compatibilidad: .mcp.json del plugin)
// Sin ninguna: fail-closed (los servidores MCP) o null (gateway env-only).
// Validaciones idénticas a las previas: ruta canónica (realpath == resolve,
// sin symlinks), creada 0700 si falta, y SIN solapamiento en ninguna
// dirección con el estado activo de la fábrica original (Control Center),
// comparando rutas reales. Jamás se enlaza simbólicamente a la BD activa.
export const ACTIVE_STATE_ROOT=resolve(join(homedir(),".local","state","opencode-software-factory"));
export const SEP=resolve("/");
export interface NativeStateDir{dir:string;source:string}
export function stateDirSource():string|null{
  for(const n of ["FACTORY_NATIVE_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_STATE_DIR"]){
    if(process.env[n])return n;
  }
  return null;
}
export const CANONICAL_STATE_DIR=resolve(join(homedir(),".local","state","factory-gateway"));
function canonicalDbExists():boolean{
  try{return existsSync(join(CANONICAL_STATE_DIR,"control-center","control-center.sqlite"));}catch{return false;}
}
// Misión final §2.4/§8.6: UNA sola fuente de estado. El .mcp.json del plugin
// fija FACTORY_STATE_DIR=${CLAUDE_PLUGIN_DATA}/ledger-state; cuando el estado
// canónico del launcher ya existe (factory-claude init), ese valor por defecto
// del plugin se remapea al canónico para que `claude` a secas y el launcher
// compartan la MISMA base. Sin canónico previo se respeta el directorio del
// plugin (instalación solo-plugin). Los estados explícitos de prueba
// (FACTORY_STATE_DIR arbitrario) jamás se remapean.
function stateCandidate():NativeStateDir|null{
  for(const n of ["FACTORY_NATIVE_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_STATE_DIR"]){
    const raw=process.env[n];if(!raw)continue;
    const dir=resolve(raw);
    if(n==="FACTORY_STATE_DIR"&&process.env.CLAUDE_PLUGIN_DATA&&dir===resolve(join(process.env.CLAUDE_PLUGIN_DATA,"ledger-state"))&&canonicalDbExists()){
      return {dir:CANONICAL_STATE_DIR,source:"FACTORY_STATE_DIR(plugin-default)->canonical"};
    }
    return {dir,source:n};
  }
  return null;
}
/** Resolución laxa para hooks/CLI de proyecto: nunca lanza. Sin variables,
 * prefiere el canónico inicializado y después el estado del plugin. */
export function factoryStateDirLoose():NativeStateDir|null{
  const core=stateCandidate();if(core)return core;
  if(canonicalDbExists())return {dir:CANONICAL_STATE_DIR,source:"canonical-default"};
  const cpd=process.env.CLAUDE_PLUGIN_DATA;
  if(cpd){const dir=resolve(join(cpd,"ledger-state"));if(existsSync(dir))return {dir,source:"CLAUDE_PLUGIN_DATA"};}
  return null;
}
export function resolveNativeStateDir(opts:{required?:boolean}={}):NativeStateDir|null{
  const required=opts.required??true;
  const candidate=stateCandidate();
  if(!candidate){
    if(required)throw Error("FACTORY_NATIVE_STATE_DIR debe definirse explícitamente con un directorio de estado nativo aislado; el servidor se niega a arrancar contra el estado por defecto (fail-closed).");
    return null;
  }
  const {dir,source}=candidate;
  mkdirSync(dir,{recursive:true,mode:0o700});
  const real=realpathSync(dir);
  if(real!==dir)throw Error(`${source} contiene enlaces simbólicos; se exige ruta canónica (fail-closed).`);
  const activeReal=(()=>{try{return realpathSync(ACTIVE_STATE_ROOT);}catch{return ACTIVE_STATE_ROOT;}})();
  if(real===activeReal||real.startsWith(activeReal+SEP)||activeReal.startsWith(real+SEP))throw Error(`${source} se solapa con el estado activo de la fábrica (Control Center); se niega (fail-closed).`);
  // Normaliza para los módulos importados del Control Center (database.js lee
  // FACTORY_STATE_DIR al cargar): la autoridad sigue siendo la precedencia de
  // arriba; esto solo garantiza que todos abran la MISMA base nativa.
  process.env.FACTORY_STATE_DIR=dir;
  return {dir,source};
}
