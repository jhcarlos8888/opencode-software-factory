import {existsSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {buildSelectiveSkillContextReport} from "../../control-center/src/api/selective-context.js";

// Optimización adaptativa NATIVA (fase A, opt-in apagada por defecto).
//
// Composición del prompt de delegación con contexto selectivo de skills:
// - Sin el flag FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1 el resultado es
//   BYTE-IDÉNTICO al comportamiento previo (instructions + suffix), con
//   métricas null.
// - Con el flag encendido se calcula un contexto selectivo determinista
//   (mismo contrato que control-center/src/api/selective-context.ts) con
//   dedupe exacto contra el prompt base y un margen conservador; el bloque
//   se inserta ANTES del sufijo, que se conserva literalmente. Cualquier
//   duda (margen insuficiente, fallback, error) degrada a `base` íntegro.
// - Las métricas JAMÁS incluyen contenido crudo del prompt, la tarea o las
//   skills: solo ids, longitudes y motivos.
//
// Este módulo no ejecuta el agente ni toca red ni base de datos.

export const NATIVE_ADAPTIVE_OPTIMIZATION_ENV = "FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION";
export const NATIVE_ADAPTIVE_PROMPT_MAX_CHARS_ENV = "FACTORY_NATIVE_ADAPTIVE_PROMPT_MAX_CHARS";
export const DEFAULT_PROMPT_MAX_CHARS = 90000;

export interface NativeOptimizationMetrics {
  enabled: boolean;
  mode: "selected" | "full";
  fallback: boolean;
  reason: string;
  catalogSize: number;
  selectedIds: string[];
  selectedCount: number;
  deduplicatedIds: string[];
  omittedByBudget: string[];
  baselineChars: number;
  finalChars: number;
  deltaChars: number;
  blockChars: number;
  maxTotalChars: number;
}

export interface NativePromptComposition {
  prompt: string;
  optimization: NativeOptimizationMetrics | null;
}

/** Prefijo literal del bloque insertado (coincide con execution.ts). */
const SELECTIVE_CONTEXT_PREFIX =
  "\n\nCONTEXTO SELECTIVO DE SKILLS (EVIDENCIA ÍNTEGRA CON PROCEDENCIA):\n";

function envRecord(env?: Record<string, string | undefined>): Record<string, string | undefined> {
  return env ?? process.env;
}

/** true SOLO con el flag exacto "1". Cualquier otro valor mantiene el flag apagado. */
export function isNativeAdaptiveOptimizationEnabled(env?: Record<string, string | undefined>): boolean {
  return envRecord(env)[NATIVE_ADAPTIVE_OPTIMIZATION_ENV] === "1";
}

/** Entero > 0 desde la variable de entorno; inválido/ausente ⇒ 90000. */
function resolveMaxTotalChars(env: Record<string, string | undefined>): number {
  const raw = env[NATIVE_ADAPTIVE_PROMPT_MAX_CHARS_ENV];
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_PROMPT_MAX_CHARS;
}

/**
 * Raíz de la fábrica para indexar skills: primer candidato que contenga
 * alguna raíz de skills conocida; si ninguno, el primer candidato. El bundle
 * vive junto a los demás módulos runtime, de modo que su padre es la raíz del
 * plugin empaquetado; en el checkout de desarrollo `process.cwd()` cubre el
 * resto de casos.
 */
export function resolveNativeSkillsRoot(env?: Record<string, string | undefined>): string {
  void envRecord(env);
  const candidates: string[] = [
    resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    process.cwd()
  ];
  for (const candidate of candidates) {
    for (const segments of ["skills", ".opencode/skills", ".agents/skills", "native/plugin/skills"]) {
      try {
        if (existsSync(resolve(candidate, segments))) return candidate;
      } catch {
        // Ruta ilegible: se prueba el siguiente candidato.
      }
    }
  }
  return candidates[0]!;
}

function errorFallbackMetrics(
  reason: string,
  baselineChars: number,
  maxTotalChars: number
): NativeOptimizationMetrics {
  return {
    enabled: true,
    mode: "full",
    fallback: true,
    reason,
    catalogSize: 0,
    selectedIds: [],
    selectedCount: 0,
    deduplicatedIds: [],
    omittedByBudget: [],
    baselineChars,
    finalChars: baselineChars,
    deltaChars: 0,
    blockChars: 0,
    maxTotalChars
  };
}

/**
 * Compone el prompt de delegación. Garantías:
 * - Flag apagado ⇒ `{prompt: instructions + suffix, optimization: null}`
 *   (byte-idéntico al comportamiento previo).
 * - Flag encendido ⇒ el prompt final JAMÁS excede maxTotalChars: si el bloque
 *   no cabe, se conserva `base` íntegro y las métricas declaran fallback con
 *   motivo explícito. El sufijo se conserva literalmente tras el bloque.
 * - Nunca lanza: cualquier excepción se degrada a `base` con fallback.
 */
export async function composeNativeDelegationPrompt(input: {
  instructions: string;
  suffix: string;
  agentId: string;
  factoryRoot?: string;
  env?: Record<string, string | undefined>;
}): Promise<NativePromptComposition> {
  const base = input.instructions + input.suffix;
  const baselineChars = base.length;
  const env = envRecord(input.env);
  if (!isNativeAdaptiveOptimizationEnabled(env)) {
    return {prompt: base, optimization: null};
  }
  const maxTotalChars = resolveMaxTotalChars(env);
  try {
    const root = input.factoryRoot ?? resolveNativeSkillsRoot(env);
    const allowed = maxTotalChars - baselineChars - SELECTIVE_CONTEXT_PREFIX.length;
    // Margen conservador: si ni siquiera cabe un bloque mínimo se pide el
    // reporte con maxBlockChars 1 para obtener catálogo/fallback honestos;
    // cualquier bloque no vacío excederá el margen y declarará fallback.
    const report = await buildSelectiveSkillContextReport(root, input.agentId, input.instructions, {
      existingText: base,
      maxBlockChars: allowed >= 1 ? allowed : 1
    });
    let hasBlock = false;
    let prompt = base;
    if (report.context &&
        base.length + SELECTIVE_CONTEXT_PREFIX.length + report.context.length <= maxTotalChars) {
      hasBlock = true;
      prompt = input.instructions + SELECTIVE_CONTEXT_PREFIX + report.context + input.suffix;
    }
    const attachedIds = report.selection.selected.map((skill) => skill.id);
    return {
      prompt,
      optimization: {
        enabled: true,
        mode: report.selection.mode,
        fallback: !hasBlock || report.selection.fallback,
        reason: report.selection.reason,
        catalogSize: report.selection.references.length,
        selectedIds: hasBlock && !report.selection.fallback ? attachedIds : [],
        selectedCount: hasBlock && !report.selection.fallback ? attachedIds.length : 0,
        deduplicatedIds: report.deduplicatedSkillIds ?? [],
        omittedByBudget: report.omittedByBudget ?? [],
        baselineChars,
        finalChars: prompt.length,
        deltaChars: prompt.length - baselineChars,
        blockChars: hasBlock ? report.context.length : 0,
        maxTotalChars
      }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      prompt: base,
      optimization: errorFallbackMetrics("error_composicion: " + message, baselineChars, maxTotalChars)
    };
  }
}
