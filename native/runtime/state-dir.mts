import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {mkdirSync,realpathSync} from "node:fs";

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
export function resolveNativeStateDir(opts:{required?:boolean}={}):NativeStateDir|null{
  const required=opts.required??true;
  let source: string|null=null, raw: string|undefined;
  for(const n of ["FACTORY_NATIVE_STATE_DIR","FACTORY_GATEWAY_STATE_DIR","FACTORY_STATE_DIR"]){
    if(process.env[n]){source=n;raw=process.env[n];break;}
  }
  if(!source||!raw){
    if(required)throw Error("FACTORY_NATIVE_STATE_DIR debe definirse explícitamente con un directorio de estado nativo aislado; el servidor se niega a arrancar contra el estado por defecto (fail-closed).");
    return null;
  }
  const dir=resolve(raw);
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
