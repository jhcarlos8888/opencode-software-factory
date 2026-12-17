import {resolve as resolvePath,relative,isAbsolute,basename,dirname} from "node:path";
import {realpath,stat} from "node:fs/promises";
import {isSensitiveFilesystemPath} from "../../control-center/src/api/filesystem-guards.js";
import {requestsSandboxBypass,assessAuditorTool} from "../../control-center/src/api/auditor-policy.js";
import {projectStatus} from "./project-activation.mjs";

// Fase 3 — Auditor determinista nativo (slice 3: cobertura total y canónica).
// El hook se registra con matcher "*" en hooks.json: TODA herramienta pasa
// por aquí. Clasificación cerrada por herramienta (incluido el namespace del
// plugin, herramienta por herramienta — nunca un namespace completo).
// Decisiones: deny => exit 2 con motivo; ask => JSON estructurado oficial
// (permissionDecision "ask": Claude Code exige aprobación humana real);
// allow => exit 0 sin salida (el flujo de permisos nativo decide lo demás).
// Fail-closed: payload ilegible, forma inesperada, error interno o
// herramienta no clasificada => denegación. Sin LLM, sin heurísticas.
// Contención canónica: las escrituras se verifican con realpath sobre el
// ancestro existente más profundo de la ruta (comparación real, no léxica).
const REASON="[Auditor Software Factory] ";
const WRITE_TOOLS=new Set(["Edit","Write","MultiEdit","NotebookEdit"]);
const READ_PLANNING=new Set(["Read","Glob","Grep","LS","NotebookRead","TodoWrite","TodoRead","Task","Agent","Skill","AskUserQuestion","Question","ToolSearch","ToolSearchResult","ListAgents","SendMessage","Monitor","BashOutput","ExitPlanMode","EnterPlanMode","ScheduleWakeup","CronCreate","CronList","CronDelete","Workflow","DeferredToolPlaceholder","ReportFindings"]);
// MCP del plugin, herramienta por herramienta (efectos distintos => decisiones distintas)
const PLUGIN_MCP_ALLOW=new Set([
 "mcp__plugin_factory_filesystem__list_files","mcp__plugin_factory_filesystem__read_file","mcp__plugin_factory_filesystem__search_text","mcp__plugin_factory_filesystem__summarize_junit",
 "mcp__plugin_factory_planner__plan_task","mcp__plugin_factory_planner__pilot_status","mcp__plugin_factory_planner__detect_audit_intent",
 "mcp__plugin_factory_ledger__ledger_status","mcp__plugin_factory_ledger__get_task","mcp__plugin_factory_ledger__list_threads","mcp__plugin_factory_ledger__get_run","mcp__plugin_factory_ledger__get_handoff","mcp__plugin_factory_ledger__recover_state","mcp__plugin_factory_ledger__verify_integrity","mcp__plugin_factory_ledger__get_usage","mcp__plugin_factory_ledger__list_grants","mcp__plugin_factory_ledger__get_model_config",
 "mcp__plugin_factory_delegate__delegate_status",
 "mcp__plugin_factory_router__catalog_health","mcp__plugin_factory_router__router_status","mcp__plugin_factory_router__router_prefs_get","mcp__plugin_factory_router__router_decisions",
 "mcp__plugin_factory_audit__audit_status","mcp__plugin_factory_audit__audit_get_run","mcp__plugin_factory_audit__evaluate_certification"
]);
const PLUGIN_MCP_ASK=new Set([
 "mcp__plugin_factory_ledger__create_task","mcp__plugin_factory_ledger__start_run","mcp__plugin_factory_ledger__record_specialist_report","mcp__plugin_factory_ledger__record_evidence","mcp__plugin_factory_ledger__record_run_evidence","mcp__plugin_factory_ledger__cancel_run","mcp__plugin_factory_ledger__finish_run","mcp__plugin_factory_ledger__record_handoff",
 "mcp__plugin_factory_delegate__prepare_delegation","mcp__plugin_factory_delegate__run_delegation",
 "mcp__plugin_factory_router__catalog_refresh","mcp__plugin_factory_router__route_select","mcp__plugin_factory_router__discover_catalog","mcp__plugin_factory_router__route_record_attempt","mcp__plugin_factory_router__route_recover","mcp__plugin_factory_router__route_settle_budget",
 "mcp__plugin_factory_audit__audit_run_simulated","mcp__plugin_factory_audit__audit_run_real","mcp__plugin_factory_audit__audit_cancel_run","mcp__plugin_factory_audit__audit_remediation_cycle_simulated","mcp__plugin_factory_audit__audit_remediation_real"
]);
// MCP externos oficiales (Misión III paridad): clasificación EXPLÍCITA
// herramienta por herramienta; jamás por namespace completo.
// Context7: consultas de documentación de solo lectura (egreso acotado a
// ids de librería/temas; nunca enviar secretos en las consultas).
const CONTEXT7_ALLOW=new Set([
 "mcp__plugin_factory_context7__resolve-library-id","mcp__plugin_factory_context7__query-docs"
]);
// Playwright: inspección de solo lectura (allow) vs navegación/interacción/
// captura/ejecución en página (ask, aprobación humana). browser_run_code_unsafe
// ejecuta código arbitrario del servidor: DENEGADO siempre (fail-closed).
const PLAYWRIGHT_ALLOW=new Set([
 "mcp__plugin_factory_playwright__browser_snapshot","mcp__plugin_factory_playwright__browser_console_messages",
 "mcp__plugin_factory_playwright__browser_network_requests","mcp__plugin_factory_playwright__browser_network_request",
 "mcp__plugin_factory_playwright__browser_find","mcp__plugin_factory_playwright__browser_wait_for"
]);
const PLAYWRIGHT_ASK=new Set([
 "mcp__plugin_factory_playwright__browser_navigate","mcp__plugin_factory_playwright__browser_navigate_back",
 "mcp__plugin_factory_playwright__browser_click","mcp__plugin_factory_playwright__browser_type",
 "mcp__plugin_factory_playwright__browser_fill_form","mcp__plugin_factory_playwright__browser_press_key",
 "mcp__plugin_factory_playwright__browser_hover","mcp__plugin_factory_playwright__browser_drag",
 "mcp__plugin_factory_playwright__browser_select_option","mcp__plugin_factory_playwright__browser_drop",
 "mcp__plugin_factory_playwright__browser_file_upload","mcp__plugin_factory_playwright__browser_handle_dialog",
 "mcp__plugin_factory_playwright__browser_take_screenshot","mcp__plugin_factory_playwright__browser_tabs",
 "mcp__plugin_factory_playwright__browser_close","mcp__plugin_factory_playwright__browser_resize",
 "mcp__plugin_factory_playwright__browser_evaluate"
]);
const PLAYWRIGHT_DENY=new Set([
 "mcp__plugin_factory_playwright__browser_run_code_unsafe"
]);
// REA (170 herramientas del servidor oficial rea-agents@6.4.0): análisis
// estático/declarativo (allow) vs ejecución dinámica, captura, adb,
// mutaciones del análisis o escritura de artefactos (ask). Cualquier
// herramienta rea no listada => denegada (fail-closed).
const REA_ALLOW=new Set([
 "mcp__plugin_factory_rea__address_name", "mcp__rea__address_name", "mcp__plugin_factory_rea__address_to_file_offset",
 "mcp__rea__address_to_file_offset", "mcp__plugin_factory_rea__analyze_function", "mcp__rea__analyze_function",
 "mcp__plugin_factory_rea__analyze_javascript_application", "mcp__rea__analyze_javascript_application", "mcp__plugin_factory_rea__analyze_swift_types",
 "mcp__rea__analyze_swift_types", "mcp__plugin_factory_rea__analyze_web_bundle", "mcp__rea__analyze_web_bundle",
 "mcp__plugin_factory_rea__batch_decompile", "mcp__rea__batch_decompile", "mcp__plugin_factory_rea__binary_overview",
 "mcp__rea__binary_overview", "mcp__plugin_factory_rea__binary_session", "mcp__rea__binary_session",
 "mcp__plugin_factory_rea__close_binary", "mcp__rea__close_binary", "mcp__plugin_factory_rea__compare_application_versions",
 "mcp__rea__compare_application_versions", "mcp__plugin_factory_rea__compare_artifacts", "mcp__rea__compare_artifacts",
 "mcp__plugin_factory_rea__compare_bundles", "mcp__rea__compare_bundles", "mcp__plugin_factory_rea__compare_functions",
 "mcp__rea__compare_functions", "mcp__plugin_factory_rea__compare_javascript_export_shapes", "mcp__rea__compare_javascript_export_shapes",
 "mcp__plugin_factory_rea__compare_managed_members", "mcp__rea__compare_managed_members", "mcp__plugin_factory_rea__compare_process_captures",
 "mcp__rea__compare_process_captures", "mcp__plugin_factory_rea__compare_source_to_bundle", "mcp__rea__compare_source_to_bundle",
 "mcp__plugin_factory_rea__compare_web_captures", "mcp__rea__compare_web_captures", "mcp__plugin_factory_rea__compare_web_screenshots",
 "mcp__rea__compare_web_screenshots", "mcp__plugin_factory_rea__correlate_static_and_runtime", "mcp__rea__correlate_static_and_runtime",
 "mcp__plugin_factory_rea__current_address", "mcp__rea__current_address", "mcp__plugin_factory_rea__current_document",
 "mcp__rea__current_document", "mcp__plugin_factory_rea__current_procedure", "mcp__rea__current_procedure",
 "mcp__plugin_factory_rea__decompile_jeb_item", "mcp__rea__decompile_jeb_item", "mcp__plugin_factory_rea__demangle_swift",
 "mcp__rea__demangle_swift", "mcp__plugin_factory_rea__discover_webmcp_tools", "mcp__rea__discover_webmcp_tools",
 "mcp__plugin_factory_rea__evaluate_reconstruction_coverage", "mcp__rea__evaluate_reconstruction_coverage", "mcp__plugin_factory_rea__export_web_scripts",
 "mcp__rea__export_web_scripts", "mcp__plugin_factory_rea__find_changed_behavior", "mcp__rea__find_changed_behavior",
 "mcp__plugin_factory_rea__find_xrefs_to_name", "mcp__rea__find_xrefs_to_name", "mcp__plugin_factory_rea__get_call_graph",
 "mcp__rea__get_call_graph", "mcp__plugin_factory_rea__get_evidence_bundle", "mcp__rea__get_evidence_bundle",
 "mcp__plugin_factory_rea__get_navigation_context", "mcp__rea__get_navigation_context", "mcp__plugin_factory_rea__get_objc_classes",
 "mcp__rea__get_objc_classes", "mcp__plugin_factory_rea__get_objc_protocols", "mcp__rea__get_objc_protocols",
 "mcp__plugin_factory_rea__import_evidence_bundle", "mcp__rea__import_evidence_bundle", "mcp__plugin_factory_rea__import_managed_reconstruction",
 "mcp__rea__import_managed_reconstruction", "mcp__plugin_factory_rea__inspect_adb_client", "mcp__rea__inspect_adb_client",
 "mcp__plugin_factory_rea__inspect_adb_device", "mcp__rea__inspect_adb_device", "mcp__plugin_factory_rea__inspect_adb_display",
 "mcp__rea__inspect_adb_display", "mcp__plugin_factory_rea__inspect_adb_package", "mcp__rea__inspect_adb_package",
 "mcp__plugin_factory_rea__inspect_adb_window", "mcp__rea__inspect_adb_window", "mcp__plugin_factory_rea__inspect_address_context",
 "mcp__rea__inspect_address_context", "mcp__plugin_factory_rea__inspect_analysis_view", "mcp__rea__inspect_analysis_view",
 "mcp__plugin_factory_rea__inspect_android_class", "mcp__rea__inspect_android_class", "mcp__plugin_factory_rea__inspect_android_method",
 "mcp__rea__inspect_android_method", "mcp__plugin_factory_rea__inspect_android_package", "mcp__rea__inspect_android_package",
 "mcp__plugin_factory_rea__inspect_apktool_client", "mcp__rea__inspect_apktool_client", "mcp__plugin_factory_rea__inspect_artifact",
 "mcp__rea__inspect_artifact", "mcp__plugin_factory_rea__inspect_asset_catalog", "mcp__rea__inspect_asset_catalog",
 "mcp__plugin_factory_rea__inspect_binary_layout", "mcp__rea__inspect_binary_layout", "mcp__plugin_factory_rea__inspect_electron_page",
 "mcp__rea__inspect_electron_page", "mcp__plugin_factory_rea__inspect_evm_interface", "mcp__rea__inspect_evm_interface",
 "mcp__plugin_factory_rea__inspect_firmware_regions", "mcp__rea__inspect_firmware_regions", "mcp__plugin_factory_rea__inspect_jeb_client",
 "mcp__rea__inspect_jeb_client", "mcp__plugin_factory_rea__inspect_keyed_archive", "mcp__rea__inspect_keyed_archive",
 "mcp__plugin_factory_rea__inspect_macho", "mcp__rea__inspect_macho", "mcp__plugin_factory_rea__inspect_managed_artifact",
 "mcp__rea__inspect_managed_artifact", "mcp__plugin_factory_rea__inspect_managed_members", "mcp__rea__inspect_managed_members",
 "mcp__plugin_factory_rea__inspect_managed_native_boundaries", "mcp__rea__inspect_managed_native_boundaries", "mcp__plugin_factory_rea__inspect_native_api",
 "mcp__rea__inspect_native_api", "mcp__plugin_factory_rea__inspect_native_data_type", "mcp__rea__inspect_native_data_type",
 "mcp__plugin_factory_rea__inspect_native_dispatch_metadata", "mcp__rea__inspect_native_dispatch_metadata", "mcp__plugin_factory_rea__inspect_native_instruction",
 "mcp__rea__inspect_native_instruction", "mcp__plugin_factory_rea__inspect_native_load_image", "mcp__rea__inspect_native_load_image",
 "mcp__plugin_factory_rea__inspect_pe_resources", "mcp__rea__inspect_pe_resources", "mcp__plugin_factory_rea__inspect_plist",
 "mcp__rea__inspect_plist", "mcp__plugin_factory_rea__inspect_recorded_crash", "mcp__rea__inspect_recorded_crash",
 "mcp__plugin_factory_rea__inspect_signature", "mcp__rea__inspect_signature", "mcp__plugin_factory_rea__inspect_web_event_listeners",
 "mcp__rea__inspect_web_event_listeners", "mcp__plugin_factory_rea__inspect_web_network_capture", "mcp__rea__inspect_web_network_capture",
 "mcp__plugin_factory_rea__inspect_web_page", "mcp__rea__inspect_web_page", "mcp__plugin_factory_rea__list_adb_devices",
 "mcp__rea__list_adb_devices", "mcp__plugin_factory_rea__list_adb_directory", "mcp__rea__list_adb_directory",
 "mcp__plugin_factory_rea__list_adb_features", "mcp__rea__list_adb_features", "mcp__plugin_factory_rea__list_adb_packages",
 "mcp__rea__list_adb_packages", "mcp__plugin_factory_rea__list_adb_processes", "mcp__rea__list_adb_processes",
 "mcp__plugin_factory_rea__list_adb_services", "mcp__rea__list_adb_services", "mcp__plugin_factory_rea__list_architectures",
 "mcp__rea__list_architectures", "mcp__plugin_factory_rea__list_bookmarks", "mcp__rea__list_bookmarks",
 "mcp__plugin_factory_rea__list_browser_targets", "mcp__rea__list_browser_targets", "mcp__plugin_factory_rea__list_documents",
 "mcp__rea__list_documents", "mcp__plugin_factory_rea__list_electron_targets", "mcp__rea__list_electron_targets",
 "mcp__plugin_factory_rea__list_javascript_runtime_targets", "mcp__rea__list_javascript_runtime_targets", "mcp__plugin_factory_rea__list_jeb_units",
 "mcp__rea__list_jeb_units", "mcp__plugin_factory_rea__list_names", "mcp__rea__list_names",
 "mcp__plugin_factory_rea__list_procedures", "mcp__rea__list_procedures", "mcp__plugin_factory_rea__list_segments",
 "mcp__rea__list_segments", "mcp__plugin_factory_rea__list_strings", "mcp__rea__list_strings",
 "mcp__plugin_factory_rea__list_unknowns", "mcp__rea__list_unknowns", "mcp__plugin_factory_rea__next_address",
 "mcp__rea__next_address", "mcp__plugin_factory_rea__prev_address", "mcp__rea__prev_address",
 "mcp__plugin_factory_rea__procedure_address", "mcp__rea__procedure_address", "mcp__plugin_factory_rea__procedure_assembly",
 "mcp__rea__procedure_assembly", "mcp__plugin_factory_rea__procedure_callees", "mcp__rea__procedure_callees",
 "mcp__plugin_factory_rea__procedure_callers", "mcp__rea__procedure_callers", "mcp__plugin_factory_rea__procedure_info",
 "mcp__rea__procedure_info", "mcp__plugin_factory_rea__procedure_pseudo_code", "mcp__rea__procedure_pseudo_code",
 "mcp__plugin_factory_rea__procedure_references", "mcp__rea__procedure_references", "mcp__plugin_factory_rea__project_android_application_graph",
 "mcp__rea__project_android_application_graph", "mcp__plugin_factory_rea__project_apple_application_graph", "mcp__rea__project_apple_application_graph",
 "mcp__plugin_factory_rea__project_managed_application_graph", "mcp__rea__project_managed_application_graph", "mcp__plugin_factory_rea__pull_adb_package",
 "mcp__rea__pull_adb_package", "mcp__plugin_factory_rea__read_adb_logcat", "mcp__rea__read_adb_logcat",
 "mcp__plugin_factory_rea__read_adb_setting", "mcp__rea__read_adb_setting", "mcp__plugin_factory_rea__read_bytes",
 "mcp__rea__read_bytes", "mcp__plugin_factory_rea__read_function_instructions", "mcp__rea__read_function_instructions",
 "mcp__plugin_factory_rea__reconcile_javascript_runtime", "mcp__rea__reconcile_javascript_runtime", "mcp__plugin_factory_rea__resolve_adb_packages",
 "mcp__rea__resolve_adb_packages", "mcp__plugin_factory_rea__resolve_containing_procedure", "mcp__rea__resolve_containing_procedure",
 "mcp__plugin_factory_rea__resolve_native_call_targets", "mcp__rea__resolve_native_call_targets", "mcp__plugin_factory_rea__search_android_classes",
 "mcp__rea__search_android_classes", "mcp__plugin_factory_rea__search_procedures", "mcp__rea__search_procedures",
 "mcp__plugin_factory_rea__search_strings", "mcp__rea__search_strings", "mcp__plugin_factory_rea__unset_bookmark",
 "mcp__rea__unset_bookmark", "mcp__plugin_factory_rea__verify_managed_native_boundaries", "mcp__rea__verify_managed_native_boundaries",
 "mcp__plugin_factory_rea__verify_reconstruction", "mcp__rea__verify_reconstruction", "mcp__plugin_factory_rea__verify_unknown_resolution",
 "mcp__rea__verify_unknown_resolution", "mcp__plugin_factory_rea__xrefs", "mcp__rea__xrefs",
]);
const REA_LITE_ALLOW=new Set(["mcp__plugin_factory_rea_lite__rea_capabilities","mcp__plugin_factory_rea_lite__rea_analyze_javascript","mcp__plugin_factory_rea_lite__rea_inspect_artifact","mcp__plugin_factory_rea_lite__rea_analyze_overview","mcp__plugin_factory_rea_lite__rea_inspect_binary_layout"]);
const REA_ASK=new Set([
 "mcp__plugin_factory_rea__annotate_native_function", "mcp__rea__annotate_native_function", "mcp__plugin_factory_rea__build_call_path",
 "mcp__rea__build_call_path", "mcp__plugin_factory_rea__build_reconstruction_obligation_ledger", "mcp__rea__build_reconstruction_obligation_ledger",
 "mcp__plugin_factory_rea__capture_adb_screen", "mcp__rea__capture_adb_screen", "mcp__plugin_factory_rea__capture_browser_scenario",
 "mcp__rea__capture_browser_scenario", "mcp__plugin_factory_rea__capture_electron_scenario", "mcp__rea__capture_electron_scenario",
 "mcp__plugin_factory_rea__capture_native_ui_scenario", "mcp__rea__capture_native_ui_scenario", "mcp__plugin_factory_rea__capture_process_scenario",
 "mcp__rea__capture_process_scenario", "mcp__plugin_factory_rea__capture_web_screenshot", "mcp__rea__capture_web_screenshot",
 "mcp__plugin_factory_rea__collect_adb_bugreport", "mcp__rea__collect_adb_bugreport", "mcp__plugin_factory_rea__comment",
 "mcp__rea__comment", "mcp__plugin_factory_rea__decode_android_resources", "mcp__rea__decode_android_resources",
 "mcp__plugin_factory_rea__decode_interface_builder", "mcp__rea__decode_interface_builder", "mcp__plugin_factory_rea__export_evidence_bundle",
 "mcp__rea__export_evidence_bundle", "mcp__plugin_factory_rea__extract_artifact", "mcp__rea__extract_artifact",
 "mcp__plugin_factory_rea__extract_firmware", "mcp__rea__extract_firmware", "mcp__plugin_factory_rea__goto_address",
 "mcp__rea__goto_address", "mcp__plugin_factory_rea__inline_comment", "mcp__rea__inline_comment",
 "mcp__plugin_factory_rea__install_adb_package", "mcp__rea__install_adb_package", "mcp__plugin_factory_rea__observe_javascript_runtime",
 "mcp__rea__observe_javascript_runtime", "mcp__plugin_factory_rea__observe_native_calls", "mcp__rea__observe_native_calls",
 "mcp__plugin_factory_rea__observe_native_ui", "mcp__rea__observe_native_ui", "mcp__plugin_factory_rea__observe_web_execution",
 "mcp__rea__observe_web_execution", "mcp__plugin_factory_rea__observe_web_session", "mcp__rea__observe_web_session",
 "mcp__plugin_factory_rea__open_binary", "mcp__rea__open_binary", "mcp__plugin_factory_rea__open_jeb_project",
 "mcp__rea__open_jeb_project", "mcp__plugin_factory_rea__pull_adb_file", "mcp__rea__pull_adb_file",
 "mcp__plugin_factory_rea__push_adb_file", "mcp__rea__push_adb_file", "mcp__plugin_factory_rea__record_unknown",
 "mcp__rea__record_unknown", "mcp__plugin_factory_rea__recover_javascript_sources", "mcp__rea__recover_javascript_sources",
 "mcp__plugin_factory_rea__set_address_name", "mcp__rea__set_address_name", "mcp__plugin_factory_rea__set_addresses_names",
 "mcp__rea__set_addresses_names", "mcp__plugin_factory_rea__set_bookmark", "mcp__rea__set_bookmark",
 "mcp__plugin_factory_rea__set_comment", "mcp__rea__set_comment", "mcp__plugin_factory_rea__set_inline_comment",
 "mcp__rea__set_inline_comment", "mcp__plugin_factory_rea__start_adb_activity", "mcp__rea__start_adb_activity",
 "mcp__plugin_factory_rea__start_adb_app", "mcp__rea__start_adb_app", "mcp__plugin_factory_rea__stop_adb_app",
 "mcp__rea__stop_adb_app", "mcp__plugin_factory_rea__trace_android_references", "mcp__rea__trace_android_references",
 "mcp__plugin_factory_rea__trace_application_feature", "mcp__rea__trace_application_feature", "mcp__plugin_factory_rea__trace_call_path",
 "mcp__rea__trace_call_path", "mcp__plugin_factory_rea__trace_dylib_resolution", "mcp__rea__trace_dylib_resolution",
 "mcp__plugin_factory_rea__trace_feature", "mcp__rea__trace_feature", "mcp__plugin_factory_rea__trace_javascript_semantics",
 "mcp__rea__trace_javascript_semantics", "mcp__plugin_factory_rea__trace_native_ui_action", "mcp__rea__trace_native_ui_action",
 "mcp__plugin_factory_rea__trace_native_values", "mcp__rea__trace_native_values", "mcp__plugin_factory_rea__trace_web_module_imports",
 "mcp__rea__trace_web_module_imports", "mcp__plugin_factory_rea__trace_web_source_location", "mcp__rea__trace_web_source_location",
 "mcp__plugin_factory_rea__uninstall_adb_package", "mcp__rea__uninstall_adb_package", "mcp__plugin_factory_rea__update_unknown",
 "mcp__rea__update_unknown",
]);

interface Verdict{exit:"allow"|"ask"|"deny";reason?:string}
const allow=():Verdict=>({exit:"allow"});
function ask(reason:string):Verdict{return {exit:"ask",reason:REASON+reason};}
function deny(reason:string):Verdict{return {exit:"deny",reason:REASON+reason};}
const SEP=resolvePath("/");

async function canonicalInside(target:string,rootReal:string):Promise<boolean>{
 const absolute=resolvePath(rootReal,target);
 let probe=absolute;
 for(let depth=0;depth<128;depth+=1){
  let info;
  try{ info=await stat(probe); }
  catch{
   const parent=dirname(probe);
   if(parent===probe)return false; // llegó a la raíz sin encontrar nada existente
   probe=parent; continue;
  }
  // Ancestro existente más profundo: su resolución real decide.
  const real=await realpath(probe).catch(()=>null);
  if(!real)return false;
  if(info.isSymbolicLink()&&real===probe)return false; // symlink roto
  const rel=relative(rootReal,real);
  const inside=rel===""||(rel!==".."&&!rel.startsWith(".."+SEP)&&!isAbsolute(rel));
  if(!inside)return false;
  if(real===absolute)return true; // la ruta completa existe y es canónica dentro
  // El resto (sufijo inexistente) no puede contener symlinks; ya normalizó resolve().
  // Verifica que el sufijo no escape (no puede: absolute ya está dentro de rootReal).
  const relFull=relative(rootReal,absolute);
  return relFull===""||(relFull!==".."&&!relFull.startsWith(".."+SEP)&&!isAbsolute(relFull));
 }
 return false;
}


const SECRET_TEXT_RE=/sk-[A-Za-z0-9]|fgw_[A-Za-z0-9]|Bearer\s+\S+|api[_-]?key\s*[:=]|secret\s*[:=]|password\s*[:=]|x-api-key/i;
async function validatePathArgValue(value:string,rootReal:string,label:string):Promise<Verdict|null>{
 if(isSensitiveFilesystemPath(value))return deny("Argumento "+label+" referencia una ruta sensible: "+value);
 if(!(await canonicalInside(value,rootReal)))return deny("Argumento "+label+" fuera del proyecto canónico de la sesión ("+rootReal+"): "+value);
 return null;
}
async function validateExternalMcpArgs(name:string,input:unknown,rootReal:string):Promise<Verdict|null>{
 const rec=(input&&typeof input==="object")?input as Record<string,unknown>:{};
 const str=(k:string)=>typeof rec[k]==="string"?rec[k] as string:null;
 if(name.startsWith("mcp__plugin_factory_context7__")){
  for(const k of["query","libraryName","libraryId"]){
   const v=str(k); if(v===null)continue;
   if(k==="query"&&v.length>500)return deny("Consulta Context7 demasiado larga (máx. 500 caracteres); se deniega (fail-closed).");
   if(k!=="query"&&v.length>300)return deny("Argumento Context7 demasiado largo (máx. 300): "+k);
   if(SECRET_TEXT_RE.test(v))return deny("Consulta Context7 con patrón de secreto/credencial; se deniega: nunca envíes credenciales a servicios externos.");
  }
  return null;
 }
 if(name.startsWith("mcp__plugin_factory_rea_lite__")){
  const q=str("query"); if(q!==null&&q.length>200)return deny("query REA-lite demasiado larga (máx. 200).");
  const ip=str("input_path");
  if(ip!==null)return validatePathArgValue(ip,rootReal,"input_path");
  return null;
 }
 if(name.startsWith("mcp__plugin_factory_playwright__")){
  const suffix=name.slice("mcp__plugin_factory_playwright__".length);
  if(suffix==="browser_navigate"){
   const url=str("url"); if(!url)return deny("browser_navigate sin URL legible; se deniega (fail-closed).");
   let u:URL; try{u=new URL(url);}catch{return deny("browser_navigate con URL malformada: "+url.slice(0,120));}
   if(!["http:","https:","about:"].includes(u.protocol))return deny("browser_navigate: esquema no permitido («"+u.protocol+"»); solo http/https/about (denegado, nunca se descarga desde otros esquemas).");
   if(u.username||u.password)return deny("browser_navigate: la URL contiene credenciales incrustadas; se deniega.");
   return null;
  }
  if(suffix==="browser_file_upload"){
   const paths=Array.isArray(rec.paths)?rec.paths:[];
   for(const v of paths){ if(typeof v!=="string")return deny("browser_file_upload: ruta no textual; se deniega."); const bad=await validatePathArgValue(v,rootReal,"paths[]"); if(bad)return bad; }
   return null;
  }
  if(suffix==="browser_take_screenshot"){
   const fn=str("filename"); if(fn===null)return null;
   if(!/\.(png|jpe?g)$/i.test(fn))return deny("browser_take_screenshot: filename debe terminar en .png/.jpg/.jpeg: "+fn);
   // Misión V §1.2: contención CANÓNICA (ancestro existente real resuelto),
   // no léxica: un filename bajo un directorio simbólico que apunta fuera
   // del proyecto se deniega aunque su forma léxica parezca interior.
   const abs=resolvePath(rootReal,fn);
   if(!(await canonicalInside(abs,rootReal)))return deny("browser_take_screenshot: filename fuera del proyecto canónico (resolución real de ancestros): "+fn);
   if(isSensitiveFilesystemPath(fn)||isSensitiveFilesystemPath(abs))return deny("browser_take_screenshot: filename sensible: "+fn);
   return null;
  }
  if(suffix==="browser_evaluate"){
   const fn=str("function")??str("script")??"";
   if(fn.length>20000)return deny("browser_evaluate: script demasiado largo (máx. 20000); se deniega.");
   return null;
  }
  return null;
 }
 if(name.startsWith("mcp__plugin_factory_rea__")||name.startsWith("mcp__rea__")){
  // Misión V §1.2: escaneo recursivo acotado (profundidad 3) de claves con
  // pinta de ruta, también anidadas (input/context/targets[]...).
  const walk=(node:unknown,depth:number):string[]=>{
   const hits:string[]=[];
   if(depth>3||!node||typeof node!=="object")return hits;
   for(const [k,v] of Object.entries(node as Record<string,unknown>)){
    if(typeof v==="string"&&/path|file|dir|input|target|artifact/i.test(k))hits.push(v);
    else if(Array.isArray(v))for(const item of v)hits.push(...walk({[k]:item},depth+1));
    else if(v&&typeof v==="object")hits.push(...walk(v,depth+1));
   }
   return hits;
  };
  for(const v of walk(rec,0)){
   const bad=await validatePathArgValue(v,rootReal,"path"); if(bad)return bad;
  }
  return null;
 }
 return null;
}
async function decide(name:unknown,input:unknown,cwd:unknown):Promise<Verdict>{
 if(typeof name!=="string"||!name)return deny("Payload sin nombre de herramienta; se deniega (fail-closed).");
 if(!input||typeof input!=="object"||Array.isArray(input))return deny("Entrada de herramienta ilegible; se deniega (fail-closed).");
 if(typeof cwd!=="string"||!cwd||!isAbsolute(cwd))return deny("Sesión sin directorio de proyecto legible; se deniega (fail-closed).");
 if(requestsSandboxBypass(input))return deny("El bypass de sandbox nunca es una aprobación ordinaria; se deniega.");
 const rootReal=await realpath(cwd).catch(()=>null);
 if(!rootReal)return deny("El directorio de la sesión no es canónico/legible; se deniega (fail-closed).");
 // RC7 §2 — Separación por activación: el Auditor pleno solo rige en proyectos
 // ACTIVADOS. En un proyecto no activado, las herramientas ajenas a la fábrica
 // pasan al flujo de permisos NATIVO de Claude Code (allow aquí = sin decisión
 // de la fábrica); las operaciones PROPIAS (MCP mcp__plugin_factory_*) conservan
 // su clasificación completa aunque se invoquen desde un proyecto inactivo.
 // El mecanismo de activación/desactivación exige aprobación humana (ask),
 // jamás Bash irrestricto; status/resolve (solo lectura) se permite.
 // Error al resolver el estado ⇒ se trata como activado (fail-closed).
 let projectActivated=true;
 try{ projectActivated=projectStatus(cwd).activated; }catch{ projectActivated=true; }
 const isFactoryMcp=name.startsWith("mcp__plugin_factory_")||name.startsWith("mcp__rea__")||name.startsWith("mcp__rea_lite__");
 if(!projectActivated&&!isFactoryMcp){
  if(name==="Bash"){
   const command=(input as Record<string,unknown>).command;
   if(typeof command==="string"){
    if(/(?:project-activation\.mjs\s+(?:activate|deactivate)|factory-claude(?:\.sh)?\s+(?:activate|deactivate)\b)/.test(command))return ask("Activación/desactivación de Software Factory en este proyecto; requiere aprobación humana (no se concede Bash irrestricto).");
    if(/(?:project-activation\.mjs\s+(?:status|resolve)|factory-claude(?:\.sh)?\s+project-status\b)/.test(command))return allow();
   }
  }
  return allow();
 }
 // MCP: clasificación por servidor y herramienta, nunca por namespace completo.
 if(name.startsWith("mcp__")){
  if(PLUGIN_MCP_ALLOW.has(name))return allow();
  if(PLUGIN_MCP_ASK.has(name))return ask("Operación de persistencia/delegación de la fábrica; requiere aprobación humana.");
  // MCP externos oficiales (paridad): clasificación explícita por herramienta.
  const argVerdict=await validateExternalMcpArgs(name,input,rootReal); if(argVerdict)return argVerdict;
  if(CONTEXT7_ALLOW.has(name)||PLAYWRIGHT_ALLOW.has(name)||REA_ALLOW.has(name))return allow();
  if(REA_LITE_ALLOW.has(name))return allow();
  if(PLAYWRIGHT_DENY.has(name))return deny("browser_run_code_unsafe ejecuta código arbitrario del servidor MCP de Playwright; denegado siempre por diseño (fail-closed): "+name);
  if(PLAYWRIGHT_ASK.has(name))return ask("Playwright: navegación/interacción/captura/ejecución en página con efectos; requiere aprobación humana (perfil aislado, sin datos personales).");
  if(REA_ASK.has(name))return ask("REA: operación dinámica, de captura, adb, mutación del análisis o escritura de artefactos; requiere aprobación humana y aislamiento proporcional.");
  if(name.startsWith("mcp__plugin_factory_context7__")||name.startsWith("mcp__plugin_factory_playwright__")||name.startsWith("mcp__plugin_factory_rea__")||name.startsWith("mcp__plugin_factory_rea_lite__")||name.startsWith("mcp__rea__"))return deny("Herramienta MCP externa no catalogada; se deniega (fail-closed): "+name);
  if(name.startsWith("mcp__plugin_factory_"))return deny("Herramienta MCP de la fábrica no catalogada; se deniega (fail-closed): "+name);
  return ask("Servidor MCP ajeno a la fábrica; requiere valoración humana.");
 }
 if(WRITE_TOOLS.has(name)){
  const record=input as Record<string,unknown>;
  const target=typeof record.file_path==="string"?record.file_path:typeof record.notebook_path==="string"?record.notebook_path:null;
  if(!target)return deny("Escritura sin ruta de archivo legible; se deniega (fail-closed).");
  if(isSensitiveFilesystemPath(target))return deny("Escritura bloqueada sobre ruta sensible (secretos/credenciales/config protegida): "+target);
  if(!(await canonicalInside(target,rootReal)))return deny("Escritura fuera del proyecto canónico de la sesión ("+rootReal+"): el Auditor no autoriza operaciones fuera del alcance. "+target);
  return ask("Escritura dentro del proyecto: requiere aprobación humana (el piloto no auto-permite escrituras).");
 }
 if(name==="Bash"){
  const command=(input as Record<string,unknown>).command;
  if(typeof command!=="string"||!command.trim())return deny("Comando shell ilegible; se deniega (fail-closed).");
  if(/[\r\n\x00]/.test(command))return deny("Se deniegan comandos con saltos de línea o caracteres de control.");
  if(command.includes("--dangerously-skip-permissions"))return deny("Se deniega la elisión de permisos de la sesión.");
  // Política Git de la fábrica: las operaciones de historial nunca se
  // auto-permiten; requieren aprobación humana explícita (ask estructural).
  if(/^\s*git\s+(?:commit|push|merge|rebase|reset|revert|tag)\b/.test(command))return ask("Política Git de la fábrica: la operación de historial ("+command.trim().split(/\s+/).slice(0,2).join(" ")+") requiere aprobación humana explícita.");
  for(const token of command.split(/[\s"']+/).map(t=>t.trim()).filter(Boolean)){
   const looksLikePath=token.includes("/")||token.startsWith("~")||token.startsWith(".");
   if(looksLikePath&&isSensitiveFilesystemPath(token))return deny("Comando bloqueado: referencia a ruta sensible ("+token+").");
  }
  const assessment=assessAuditorTool({engine:"claude",toolName:"Bash",input,projectPath:cwd,permissionProfile:"read-only"});
  if(assessment.verdict==="block")return deny(assessment.reason);
  return ask("Comando shell: clasificado por el Auditor determinista; requiere valoración humana ("+assessment.reason+")");
 }
 if(name==="WebFetch"||name==="WebSearch")return deny("Egreso de red no clasificado en el catálogo cerrado del piloto; se deniega (fail-closed). Solicita su incorporación explícita.");
 if(READ_PLANNING.has(name))return allow();
 return deny("Herramienta no clasificada por el catálogo cerrado de la fábrica; se deniega (fail-closed): "+name);
}

let raw="";
process.stdin.setEncoding("utf8");
for await(const chunk of process.stdin)raw+=chunk as string;
let name:unknown,input:unknown,cwd:unknown;
try{
 const parsed=JSON.parse(raw) as Record<string,unknown>;
 name=parsed.tool_name; input=parsed.tool_input; cwd=parsed.cwd;
}catch{ process.stderr.write(REASON+"Payload de hook ilegible; se deniega (fail-closed).\n"); process.exit(2); }
let verdict:Verdict;
try{ verdict=await decide(name,input,cwd); }
catch{ process.stderr.write(REASON+"Error interno del Auditor; se deniega (fail-closed).\n"); process.exit(2); }
if(verdict.exit==="deny"){ process.stderr.write((verdict.reason??"Denegado")+"\n"); process.exit(2); }
if(verdict.exit==="ask"){
 process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"ask",permissionDecisionReason:verdict.reason??"Requiere aprobación humana."}})+"\n");
 process.exit(0);
}
process.exit(0);
