import {lstatSync,readFileSync} from "node:fs";
import {join} from "node:path";
// Núcleo ÚNICO de elegibilidad FAMR (fase 3, A2): selector y ejecutores
// (delegate/audit/gateway) comparten exactamente estas reglas. Un
// candidato bloqueado aquí jamás puede ejecutarlo ningún adaptador.
export const POLICY_KINDS:Record<string,string[]>={"subscription-only":["subscription"],"subscription+free":["subscription","free","local"],"free-only":["free"],"local-only":["local"],"paid-only":["paid"],"custom":["subscription","free","local","other","paid"]};
/** Vigencia máxima de una verificación de precio/cuota (90 días). */
export const VERIFICATION_MAX_AGE_MS=90*24*3600*1000;
/** La cuota verificada hace 89 días NO prueba disponibilidad actual: ventana propia de 30 días (§3). */
export const QUOTA_MAX_AGE_MS=30*24*3600*1000;
export function quotaFreshness(value:unknown,atMs:number):"fresh"|"invalid"|"future"|"stale"{
 const ms=parseValidDate(value);
 if(ms===null)return "invalid";
 if(ms>atMs)return "future";
 if(atMs-ms>QUOTA_MAX_AGE_MS)return "stale";
 return "fresh";
}
const ISO_DATE_RE=/^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
/** Fecha estrictamente válida (ISO y de CALENDARIO) o null. Una fecha
 *  presente pero imposible (p. ej. 2026-11-31) NO es evidencia (§3). */
export function parseValidDate(value:unknown):number|null{
 if(typeof value!=="string")return null;
 const m=ISO_DATE_RE.exec(value.trim());
 if(!m)return null;
 const ms=Date.parse(value.trim());
 if(!Number.isFinite(ms))return null;
 const d=new Date(ms);
 // Verificar componentes UTC cuando no hay offset; con offset, verificar
 // que la fecha de calendario exista vía Date.UTC de los componentes locales.
 const y=Number(m[1]),mo=Number(m[2]),da=Number(m[3]);
 const hh=m[4]===undefined?0:Number(m[4]),mi=m[5]===undefined?0:Number(m[5]),ss=m[6]===undefined?0:Number(m[6]);
 if(mo<1||mo>12||da<1||da>31||hh>23||mi>59||ss>60)return null;
 const probe=new Date(Date.UTC(y,mo-1,da,hh,mi,ss));
 if(probe.getUTCFullYear()!==y||probe.getUTCMonth()!==mo-1||probe.getUTCDate()!==da||probe.getUTCHours()!==hh||probe.getUTCMinutes()!==mi)return null;
 return ms;
}
export type Freshness="fresh"|"invalid"|"future"|"stale";
export function timestampFreshness(value:unknown,atMs:number):Freshness{
 const ms=parseValidDate(value);
 if(ms===null)return "invalid";
 if(ms>atMs)return "future";
 if(atMs-ms>VERIFICATION_MAX_AGE_MS)return "stale";
 return "fresh";
}
export const CHAIN=["subscription","free","local","other"];
/** Proveedores NATIVOS del ejecutor OpenCode (cierre contingencias §2): el
 *  binario habla su propio protocolo con su propia autenticación (perfil
 *  aislado aprovisionado), sin upstream del gateway ni secreto del registro.
 *  La exención es EXPLÍCITA y acotada: solo motor opencode, solo estos
 *  proveedores verificados en el catálogo del ejecutor; jamás harness:any
 *  genérico ni reutilización entre motores. El flag enabled del registro
 *  sigue siendo el interruptor del propietario TAMBIÉN para esta ruta (la
 *  propuesta lo fija a true solo para estos proveedores); lo que se exime
 *  es únicamente el connection_ref/credencial de gateway. La ruta exige
 *  además modelo activo y el resto de reglas de elegibilidad. */
export const EXECUTOR_NATIVE_PROVIDERS=new Set(["opencode-go","opencode"]);
export interface ProviderRow{provider_id:string;harness:string;kind:string;privacy:string;connection_ref:string|null;enabled:number}
export interface ModelRow{provider_id:string;model_id:string;exact_id:string;capabilities_json:string;eligibility_json?:string;cost_class:string;quota_kind:string;status:string;cooldown_until:string|null;cost_input_per_1m?:number|null;cost_output_per_1m?:number|null}
/** Fresh negative public catalog observations are additional DENIALS only.
 * CLI catalog omissions are advisory (executor/account coverage can vary).
 * A cache never authorizes a model, modifies preferences or grants capability. */
export function publicCatalogVetoes(stateDir:string,models:ModelRow[],at:string):Map<string,string>{
 const out=new Map<string,string>();
 try{
  const path=join(stateDir,"model-catalog-health.json");const st=lstatSync(path);
  if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077)!==0||st.size>2_000_000)return out;
  const cache=JSON.parse(readFileSync(path,"utf8"));
  if(cache.version!==1)return out;
  const source=cache.sources?.["public:openrouter"];
  const delta=Date.parse(at)/1000-source?.checkedAt;
  if(typeof source?.checkedAt!=="number"||!Number.isFinite(delta)||delta<0||delta>21600)return out;
  const entries=source.models;
  if(!entries||typeof entries!=="object"||Array.isArray(entries)||!Object.keys(entries).length)return out;
  for(const m of models){
   if(m.provider_id!=="openrouter")continue;
   if(!Object.hasOwn(entries,m.exact_id))out.set(m.exact_id,"public-catalog-not-listed");
   else if(m.cost_class==="free"&&entries[m.exact_id]?.price==="nonzero-text")out.set(m.exact_id,"public-catalog-price-conflict");
  }
 }catch{/* no fresh valid observation: preserve the existing FAMR rules */}
 return out;
}
// Operator-selected session ceiling; intersection, never a replacement for
// persisted policy. Invalid settings fail closed, including legacy paths.
export type SessionMode="inherit"|"subscription"|"free"|"local";
export function sessionMode(raw:unknown=process.env.FACTORY_SESSION_MODE):SessionMode|null{
 if(raw===undefined||raw==="inherit")return "inherit";
 return raw==="subscription"||raw==="free"||raw==="local"?raw:null;
}
export function sessionModeRejection(m:ModelRow,p:ProviderRow,raw:unknown):string|null{
 const mode=sessionMode(raw);
 if(mode===null)return "session-mode-invalid";
 if(mode==="inherit")return null;
 const kind=effectiveModelClass(m,p);
 const allowed=mode==="subscription"?["subscription","free","local"]:mode==="free"?["free","local"]:["local"];
 if(!allowed.includes(p.kind)||!allowed.includes(kind))return "session-mode-excluded";
 if(kind==="local"&&(p.privacy!=="local"||p.provider_id!=="lmstudio"))return "session-mode-local-provider-required";
 // A cloud model in a zero-cost session needs an explicitly free variant.
 // Do not infer that a metered API is on its free account tier.
 if(p.kind==="free"){
  if(p.provider_id==="opencode"&&!m.model_id.endsWith("-free"))return "session-mode-free-id-required";
  if(p.provider_id==="openrouter"&&!m.model_id.endsWith(":free"))return "session-mode-free-id-required";
  if(!["opencode","openrouter"].includes(p.provider_id))return "session-mode-free-provider-unverified";
 }
 return null;
}
export interface EligibilityContext{
 providers:Map<string,ProviderRow>;
 providerCooldowns:Set<string>;
 catalogVetoes?:Map<string,string>;
 credentialSessionMode?:unknown;
 at:string;
 harness:string;               // harness efectivo exigido
 privacyRequired:"local"|"cloud";
 requiredCapabilities:Record<string,unknown>|null; // null = conflicto insatisfacible
 policy:string;
 anchorProvider:string|null;   // si allowProviderChange=false
 /** Clasificación de los datos que viajará el turno (defecto public). Nunca la
  *  rebaja una cabecera: el llamador debe tomar el máximo entre pref persistida
  *  y la solicitada. */
 dataClassification?:"public"|"internal"|"confidential";
}
export type EligibilityResult={ok:true}|{ok:false;reason:string};
export function capsOk(modelCaps:Record<string,unknown>,required:Record<string,unknown>):boolean{
 for(const [k,v] of Object.entries(required)){
  const have=modelCaps[k];
  if(typeof v==="number"){if(typeof have!=="number"||have<v)return false;}
  else if(typeof v==="string"){if(have!==v)return false;}
  else if(v===true){if(!have)return false;}
 }
 return true;
}
/** Unión más restrictiva de capacidades (persistida ∪ solicitud). */
export function mergeCaps(pref:Record<string,unknown>,arg:Record<string,unknown>):Record<string,unknown>|null{
 const out:Record<string,unknown>={...pref};
 for(const [k,v] of Object.entries(arg)){
  const cur=out[k];
  if(cur===undefined){out[k]=v;continue;}
  if(typeof cur==="number"&&typeof v==="number")out[k]=Math.max(cur,v);
  else if(typeof cur==="boolean"&&typeof v==="boolean")out[k]=cur||v;
  else if(cur!==v)return null;
 }
 return out;
}
export function parseJsonObj(text:string|undefined|null):Record<string,unknown>{
 try{const v=JSON.parse(text||"{}");return v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};}catch{return {};}
}
/** Clase económica EFECTIVA del modelo (A1/A2): mandan los metadatos del
 *  MODELO, no solo la clase del proveedor. Un modelo de pago bajo un
 *  proveedor "free" sigue siendo "paid". */
export function effectiveModelClass(m:ModelRow,p:ProviderRow):string{
 if(m.cost_class==="known")return "paid";
 if(m.cost_class==="free")return p.kind==="local"?"local":"free";
 if(m.cost_class==="subscription")return "subscription";
 return m.cost_class;
}
function costOkValue(v:number|null|undefined):boolean{
 return v===null||v===undefined||(typeof v==="number"&&Number.isFinite(v)&&v>=0);
}
/**
 * Evalúa UN modelo exacto contra todas las reglas de elegibilidad.
 * reason es un código estable (auditable en snapshots/decisiones).
 * A: precio verificado fresco y coherente (fechas válidas, no futuras, no
 * caducadas; el free-only exige modelo gratuito), suscripción solo con cuota
 * verificada y sin facturación adicional, y condiciones de uso explícitas
 * según la clasificación de los datos del turno.
 */
export function evaluateEligibility(m:ModelRow,ctx:EligibilityContext):EligibilityResult{
 const p=ctx.providers.get(m.provider_id);
 if(!p)return {ok:false,reason:"provider-missing"};
 if(p.harness!==ctx.harness&&p.harness!=="any")return {ok:false,reason:"harness-incompatible"};
 const executorNative=ctx.harness==="opencode"&&EXECUTOR_NATIVE_PROVIDERS.has(p.provider_id);
 if(!p.enabled||(!executorNative&&!p.connection_ref))return {ok:false,reason:"provider-not-authorized"};
 if(ctx.anchorProvider&&m.provider_id!==ctx.anchorProvider)return {ok:false,reason:"provider-change-not-allowed"};
 if(ctx.providerCooldowns.has(m.provider_id))return {ok:false,reason:"provider-cooldown"};
 const sessionVeto=sessionModeRejection(m,p,process.env.FACTORY_SESSION_MODE);
 if(sessionVeto)return {ok:false,reason:sessionVeto};
 if(ctx.credentialSessionMode!==undefined){
  const credentialVeto=sessionModeRejection(m,p,ctx.credentialSessionMode);
  if(credentialVeto)return {ok:false,reason:credentialVeto};
 }
 const policyKinds=POLICY_KINDS[ctx.policy]??POLICY_KINDS["subscription+free"];
 if(!policyKinds.includes(p.kind))return {ok:false,reason:"policy-excluded-kind"};
 if(m.cost_class==="unknown")return {ok:false,reason:"cost-unknown-always-excluded"};
 // A1: la política se aplica también (y manda) sobre la clase del MODELO.
 const modelClass=effectiveModelClass(m,p);
 if(!policyKinds.includes(modelClass))return {ok:false,reason:"policy-excluded-model-class"};
 if(ctx.privacyRequired==="local"&&p.privacy!=="local")return {ok:false,reason:"privacy-incompatible"};
 if(m.status==="disabled")return {ok:false,reason:"model-disabled"};
 const catalogVeto=ctx.catalogVetoes?.get(m.exact_id);if(catalogVeto)return {ok:false,reason:catalogVeto};
 const atMs=new Date(ctx.at).getTime();
 if(m.cooldown_until&&new Date(m.cooldown_until).getTime()>atMs)return {ok:false,reason:"cooldown"};
 if(m.quota_kind==="exhausted")return {ok:false,reason:"quota-exhausted"};
 const elig=parseJsonObj(m.eligibility_json);
 // A3: coherencia de precios declarados con la clase de coste.
 const ci=m.cost_input_per_1m??null,co=m.cost_output_per_1m??null;
 if(!costOkValue(ci)||!costOkValue(co))return {ok:false,reason:"price-incoherent"};
 if(m.cost_class==="free"&&(ci!==null&&ci!==0||co!==null&&co!==0))return {ok:false,reason:"price-incoherent"};
 if(m.cost_class==="known"&&((ci===null||co===null)||(ci===0&&co===0)))return {ok:false,reason:"price-incoherent"};
 // A3/A4: verificación de precio fresca y válida; expiración explícita.
 const priceFresh=timestampFreshness(elig.priceVerifiedAt,atMs);
 if(priceFresh==="invalid")return {ok:false,reason:"eligibility-invalid-price-timestamp"};
 if(priceFresh==="future")return {ok:false,reason:"eligibility-price-verified-in-future"};
 if(priceFresh==="stale")return {ok:false,reason:"eligibility-expired-price"};
 if(elig.priceExpiresAt!==undefined){
  const expFresh=timestampFreshness(elig.priceExpiresAt,atMs);
  if(expFresh==="invalid")return {ok:false,reason:"eligibility-invalid-price-timestamp"};
  const expMs=parseValidDate(elig.priceExpiresAt);
  if(expMs!==null&&expMs<=atMs)return {ok:false,reason:"eligibility-expired-price"};
 }
 // A7: suscripción potencialmente facturable ⇒ cuota verificada fresca y
 // bloqueo explícito de saldo para cargos adicionales. (Free/paid con cuota
 // desconocida tienen política explícita distinta: el free está topado por
 // su cuota de plataforma y el paid se paga por uso verificado.)
 if(m.cost_class==="subscription"){
  if(m.quota_kind!=="known")return {ok:false,reason:"subscription-quota-unverified"};
  const qf=quotaFreshness(elig.quotaVerifiedAt,atMs);
  if(qf!=="fresh")return {ok:false,reason:qf==="stale"?"subscription-quota-stale":"subscription-quota-unverified"};
  if(elig.quotaExpiresAt!==undefined){
   const qe=parseValidDate(elig.quotaExpiresAt);
   if(qe===null)return {ok:false,reason:"subscription-quota-unverified"};
   if(qe<=atMs)return {ok:false,reason:"subscription-quota-stale"};
  }
  if(elig.additionalBillingBlocked!==true)return {ok:false,reason:"subscription-overage-not-blocked"};
 }
 // A5/A6: uso/privacidad explícitos según clasificación de los datos.
 const cls=ctx.dataClassification??"public";
 if(cls!=="public"){
  if(elig.evaluationOnly===true)return {ok:false,reason:"evaluation-only-not-authorized"};
  if(elig.productionDataAllowed!==true)return {ok:false,reason:"production-data-not-authorized"};
 }
 if(cls==="confidential"){
  // §3: para datos confidenciales trainsOnData debe ser false EXPLÍCITO;
  // ausente/no-booleano no es evidencia de privacidad.
  if(elig.trainsOnData===undefined||typeof elig.trainsOnData!=="boolean")return {ok:false,reason:"trains-on-data-unknown"};
  if(elig.trainsOnData===true)return {ok:false,reason:"trains-on-data"};
  if(elig.privacyReviewed!==true||elig.termsReviewed!==true)return {ok:false,reason:"terms-not-reviewed"};
 }
 if(ctx.requiredCapabilities===null)return {ok:false,reason:"capability-conflict"};
 const caps=parseJsonObj(m.capabilities_json);
 if(ctx.requiredCapabilities.tools===true&&elig.toolsVerified!==true)return {ok:false,reason:"tools-not-verified"};
 if(!capsOk(caps,ctx.requiredCapabilities))return {ok:false,reason:"capabilities-mismatch"};
 return {ok:true};
}
/** Ranking determinista: provider-first (defecto) o agent-preferred-first (solo persistido). */
export function rankModels(models:ModelRow[],providers:Map<string,ProviderRow>,preferred:string[],ranking:string):ModelRow[]{
 const rankOf=(m:ModelRow):Array<number|string>=>{
  const p=providers.get(m.provider_id);const pi=preferred.indexOf(m.exact_id);const prefIdx=pi===-1?999:pi;const ci=CHAIN.indexOf(p?.kind??"other");
  return ranking==="agent-preferred-first"?[prefIdx,ci,m.provider_id,m.exact_id]:[ci,prefIdx,m.provider_id,m.exact_id];
 };
 return [...models].sort((a,b)=>{const ra=rankOf(a),rb=rankOf(b);for(let i=0;i<ra.length;i++){if(ra[i]<rb[i])return -1;if(ra[i]>rb[i])return 1;}return 0;});
}
