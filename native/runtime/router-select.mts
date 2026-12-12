// Núcleo ÚNICO de elegibilidad FAMR (fase 3, A2): selector y ejecutores
// (delegate/audit/gateway) comparten exactamente estas reglas. Un
// candidato bloqueado aquí jamás puede ejecutarlo ningún adaptador.
export const POLICY_KINDS:Record<string,string[]>={"subscription-only":["subscription"],"subscription+free":["subscription","free","local"],"free-only":["free"],"local-only":["local"],"paid-only":["paid"],"custom":["subscription","free","local","other","paid"]};
/** Vigencia máxima de una verificación de precio/cuota (90 días). */
export const VERIFICATION_MAX_AGE_MS=90*24*3600*1000;
const ISO_DATE_RE=/^\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
/** Fecha estrictamente válida (ISO) o null. Una fecha presente pero inválida NO es evidencia. */
export function parseValidDate(value:unknown):number|null{
 if(typeof value!=="string"||!ISO_DATE_RE.test(value.trim()))return null;
 const ms=Date.parse(value.trim());
 return Number.isFinite(ms)?ms:null;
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
export interface ProviderRow{provider_id:string;harness:string;kind:string;privacy:string;connection_ref:string|null;enabled:number}
export interface ModelRow{provider_id:string;model_id:string;exact_id:string;capabilities_json:string;eligibility_json?:string;cost_class:string;quota_kind:string;status:string;cooldown_until:string|null;cost_input_per_1m?:number|null;cost_output_per_1m?:number|null}
export interface EligibilityContext{
 providers:Map<string,ProviderRow>;
 providerCooldowns:Set<string>;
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
 if(!p.enabled||!p.connection_ref)return {ok:false,reason:"provider-not-authorized"};
 if(ctx.anchorProvider&&m.provider_id!==ctx.anchorProvider)return {ok:false,reason:"provider-change-not-allowed"};
 if(ctx.providerCooldowns.has(m.provider_id))return {ok:false,reason:"provider-cooldown"};
 const policyKinds=POLICY_KINDS[ctx.policy]??POLICY_KINDS["subscription+free"];
 if(!policyKinds.includes(p.kind))return {ok:false,reason:"policy-excluded-kind"};
 if(m.cost_class==="unknown")return {ok:false,reason:"cost-unknown-always-excluded"};
 // A1: la política se aplica también (y manda) sobre la clase del MODELO.
 const modelClass=effectiveModelClass(m,p);
 if(!policyKinds.includes(modelClass))return {ok:false,reason:"policy-excluded-model-class"};
 if(ctx.privacyRequired==="local"&&p.privacy!=="local")return {ok:false,reason:"privacy-incompatible"};
 if(m.status==="disabled")return {ok:false,reason:"model-disabled"};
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
  const qf=timestampFreshness(elig.quotaVerifiedAt,atMs);
  if(qf!=="fresh")return {ok:false,reason:"subscription-quota-unverified"};
  if(elig.additionalBillingBlocked!==true)return {ok:false,reason:"subscription-overage-not-blocked"};
 }
 // A5/A6: uso/privacidad explícitos según clasificación de los datos.
 const cls=ctx.dataClassification??"public";
 if(cls!=="public"){
  if(elig.evaluationOnly===true)return {ok:false,reason:"evaluation-only-not-authorized"};
  if(elig.productionDataAllowed!==true)return {ok:false,reason:"production-data-not-authorized"};
 }
 if(cls==="confidential"){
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
