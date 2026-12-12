// Núcleo ÚNICO de elegibilidad FAMR (fase 3, A2): selector y ejecutores
// (delegate/audit/gateway) comparten exactamente estas reglas. Un
// candidato bloqueado aquí jamás puede ejecutarlo ningún adaptador.
export const POLICY_KINDS:Record<string,string[]>={"subscription-only":["subscription"],"subscription+free":["subscription","free","local"],"free-only":["free"],"local-only":["local"],"custom":["subscription","free","local","other"]};
export const CHAIN=["subscription","free","local","other"];
export interface ProviderRow{provider_id:string;harness:string;kind:string;privacy:string;connection_ref:string|null;enabled:number}
export interface ModelRow{provider_id:string;model_id:string;exact_id:string;capabilities_json:string;eligibility_json?:string;cost_class:string;quota_kind:string;status:string;cooldown_until:string|null}
export interface EligibilityContext{
 providers:Map<string,ProviderRow>;
 providerCooldowns:Set<string>;
 at:string;
 harness:string;               // harness efectivo exigido
 privacyRequired:"local"|"cloud";
 requiredCapabilities:Record<string,unknown>|null; // null = conflicto insatisfacible
 policy:string;
 anchorProvider:string|null;   // si allowProviderChange=false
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
/**
 * Evalúa UN modelo exacto contra todas las reglas de elegibilidad.
 * reason es un código estable (auditable en snapshots/decisiones).
 */
export function evaluateEligibility(m:ModelRow,ctx:EligibilityContext):EligibilityResult{
 const p=ctx.providers.get(m.provider_id);
 if(!p)return {ok:false,reason:"provider-missing"};
 if(p.harness!==ctx.harness&&p.harness!=="any")return {ok:false,reason:"harness-incompatible"};
 if(!p.enabled||!p.connection_ref)return {ok:false,reason:"provider-not-authorized"};
 if(ctx.anchorProvider&&m.provider_id!==ctx.anchorProvider)return {ok:false,reason:"provider-change-not-allowed"};
 if(ctx.providerCooldowns.has(m.provider_id))return {ok:false,reason:"provider-cooldown"};
 if(!(POLICY_KINDS[ctx.policy]??POLICY_KINDS["subscription+free"]).includes(p.kind))return {ok:false,reason:"policy-excluded-kind"};
 if(ctx.privacyRequired==="local"&&p.privacy!=="local")return {ok:false,reason:"privacy-incompatible"};
 if(m.status==="disabled")return {ok:false,reason:"model-disabled"};
 if(m.cooldown_until&&new Date(m.cooldown_until).getTime()>new Date(ctx.at).getTime())return {ok:false,reason:"cooldown"};
 if(m.quota_kind==="exhausted")return {ok:false,reason:"quota-exhausted"};
 if(m.cost_class==="unknown")return {ok:false,reason:"cost-unknown-always-excluded"};
 const elig=parseJsonObj(m.eligibility_json);
 if((m.cost_class==="free"||m.cost_class==="subscription")&&typeof elig.priceVerifiedAt!=="string")return {ok:false,reason:"eligibility-unverified-price"};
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
