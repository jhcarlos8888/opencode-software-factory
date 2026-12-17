/**
 * Adaptive Optimization — Fase 10 (opt-in, desactivada por defecto).
 *
 * Módulo DETERMINISTA y PURO: sin llamadas de red, sin acceso a base de datos,
 * sin variables de entorno y sin dependencias del tiempo real. Todas las
 * funciones son derivaciones verificables de la evidencia que se les entrega.
 *
 * Tres planificadores independientes y fail-closed:
 *
 * 1. Detección de ciclos improductivos de herramientas a partir de la
 *    telemetría de huellas de `trackCodeToolUsage` (orchestration.js). Un
 *    ciclo SOLO se declara como observado cuando la evidencia de huella es
 *    completa para esa clave; la telemetría ausente, parcial o sin huella se
 *    reporta como DESCONOCIDA y jamás como "sin evidencia".
 *
 * 2. Presupuestos adaptativos de handoff selectivo por rol/nivel, SIEMPRE
 *    dentro de las cápsulas base existentes (nunca sube ningún límite) y con
 *    los roles críticos de evidencia protegidos en sus máximos seguros.
 *
 * 3. Planificador de concurrencia por olas (solapamiento solo entre tareas
 *    independientes de motores distintos; serialización dentro del mismo
 *    motor; las tareas con dependencias jamás comparten etapa) y planificador
 *    de disponibilidad de proveedor con cuota/cooldown estricto (fail-closed:
 *    solo un estado `available` verificado permite ejecutar).
 */

import { MAX_HANDOFF_OUTPUT_CHARS } from "./orchestration.js";
import type { OpenCodeToolTelemetry } from "./orchestration.js";
import type { AdaptiveTier } from "./adaptive-harness.js";

export type { AdaptiveTier };

// ---------------------------------------------------------------------------
// 1 · Detección de ciclos improductivos a partir de telemetría de huellas
// ---------------------------------------------------------------------------

export interface CycleDetectionOptions {
  /** Llamadas totales mínimas de una misma huella para considerar el ciclo. Entero >= 2; por defecto 3. */
  minRepeatedCalls?: number;
}

/** Señal de ciclo improductivo OBSERVADA con evidencia completa de huellas. Nunca incluye argumentos crudos. */
export interface UnproductiveCycleSignal {
  key: string;
  agentId: string;
  tool: string;
  /** Huellas de argumento distintas observadas para esta clave (siempre 1 en una señal observada). */
  uniqueFingerprints: number;
  /** Repeticiones exactas declaradas por repeat_count (llamadas - 1 por huella). */
  repeatedCalls: number;
  /** Ocurrencias totales respaldadas por huella: unique + repeat. */
  totalOccurrences: number;
  /** Copia de las huellas observadas para la clave (la huella nunca es el argumento). */
  fingerprints: string[];
  /** Etiqueta de evidencia que acredita por qué la señal es afirmable. */
  evidence: string;
  message: string;
}

/** Información separada: argumentos repetidos CON progreso (más de una huella). No se afirma como ciclo. */
export interface RepeatedWithProgressInfo {
  key: string;
  agentId: string;
  tool: string;
  uniqueFingerprints: number;
  repeatedCalls: number;
  totalOccurrences: number;
  evidence: string;
  message: string;
}

export interface CycleDetectionCoverage {
  telemetryStatus: OpenCodeToolTelemetry["telemetryStatus"];
  /** Número de claves `agent:tool` evaluadas (unión de unique/repeat/missing). */
  assessedKeys: number;
  /** Claves sin evidencia completa de huella (missing_telemetry o sin huellas). */
  unknownKeys: string[];
}

export interface CycleDetectionResult {
  status: "observed" | "no-evidence" | "unknown";
  signals: UnproductiveCycleSignal[];
  repeatedWithProgress: RepeatedWithProgressInfo[];
  unknownReasons: string[];
  coverage: CycleDetectionCoverage;
}

function firstOccurrenceUnion(...maps: Array<Record<string, unknown>>): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const map of maps) {
    for (const key of Object.keys(map)) {
      if (!seen.has(key)) { seen.add(key); keys.push(key); }
    }
  }
  return keys;
}

function countOrZero(map: Record<string, number> | undefined, key: string): number {
  const value = map?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function splitTelemetryKey(key: string): { agentId: string; tool: string } {
  const separator = key.indexOf(":");
  if (separator < 0) return { agentId: key, tool: key };
  return { agentId: key.slice(0, separator), tool: key.slice(separator + 1) };
}

/**
 * Detecta ciclos improductivos `agent:tool` SOLO con evidencia completa de
 * huellas. Una clave declara señal observada únicamente cuando:
 * - `missing_telemetry[key]` es falso (identidad, argumento, resultado y
 *   huella presentes en todas sus llamadas), y
 * - `unique_count[key] === 1` (un solo argumento distinto), y
 * - las ocurrencias totales respaldadas por huella (`unique + repeat`) alcanzan
 *   el umbral (`minRepeatedCalls`).
 * Argumentos repetidos con MÁS de una huella se registran como progreso, no
 * como ciclo. La telemetría vacía/parcial/ausente produce estado `unknown`
 * con motivos explícitos; jamás se reporta como `no-evidence`.
 */
export function detectUnproductiveToolCycles(
  telemetry: OpenCodeToolTelemetry | null | undefined,
  options: CycleDetectionOptions = {}
): CycleDetectionResult {
  const minRepeatedCalls = options.minRepeatedCalls ?? 3;
  if (!Number.isInteger(minRepeatedCalls) || minRepeatedCalls < 2) {
    throw new RangeError("minRepeatedCalls debe ser un entero >= 2.");
  }
  if (!telemetry || typeof telemetry !== "object") {
    return {
      status: "unknown",
      signals: [],
      repeatedWithProgress: [],
      unknownReasons: ["Telemetría ausente o inválida: sin datos no se declara ningún ciclo ni se descarta."],
      coverage: { telemetryStatus: "empty", assessedKeys: 0, unknownKeys: [] }
    };
  }
  const t = telemetry;
  const keys = firstOccurrenceUnion(t.unique_count, t.repeat_count, t.missing_telemetry);
  const signals: UnproductiveCycleSignal[] = [];
  const repeatedWithProgress: RepeatedWithProgressInfo[] = [];
  const unknownKeys: string[] = [];
  for (const key of keys) {
    const unique = countOrZero(t.unique_count, key);
    const repeat = countOrZero(t.repeat_count, key);
    const total = unique + repeat;
    const missing = t.missing_telemetry[key] === true;
    const fingerprints = Array.isArray(t.fingerprints[key])
      ? t.fingerprints[key].filter((fp): fp is string => typeof fp === "string")
      : [];
    // Evidencia completa de huella: sin missing_telemetry Y con huellas
    // respaldadas. Cualquier hueco impide afirmar o descartar el ciclo.
    if (missing || fingerprints.length === 0) {
      unknownKeys.push(key);
      continue;
    }
    const { agentId, tool } = splitTelemetryKey(key);
    if (unique === 1 && total >= minRepeatedCalls) {
      signals.push({
        key, agentId, tool,
        uniqueFingerprints: unique,
        repeatedCalls: repeat,
        totalOccurrences: total,
        fingerprints: [...fingerprints],
        evidence:
          "evidencia completa de huella (missing_telemetry=false) · unique_count=1 · " +
          "ocurrencias totales con huella " + total + " >= umbral " + minRepeatedCalls,
        message:
          "El agente " + agentId + " repitió " + total + " llamadas a " + tool +
          " con el mismo argumento (huella " + fingerprints[0] + "): ciclo improductivo observado. " +
          "Las huellas no revelan los argumentos crudos."
      });
    } else if (unique > 1 && repeat > 0) {
      repeatedWithProgress.push({
        key, agentId, tool,
        uniqueFingerprints: unique,
        repeatedCalls: repeat,
        totalOccurrences: total,
        evidence: "evidencia completa de huella · unique_count=" + unique + " (progreso: argumentos distintos)",
        message:
          "El agente " + agentId + " repitió llamadas a " + tool + " (" + total +
          " ocurrencias) con " + unique + " argumentos distintos: hay progreso, NO se afirma ciclo improductivo."
      });
    }
  }
  const unknownReasons: string[] = [];
  if (t.telemetryStatus === "empty") {
    unknownReasons.push("Telemetría vacía (0 registros de herramientas): estado desconocido.");
  }
  if (t.telemetryStatus === "partial") {
    unknownReasons.push(
      "Telemetría parcial (" + (t.unknown?.withoutIdentity ?? 0) + " sin identidad, " +
      (t.unknown?.withoutArgument ?? 0) + " sin argumento, " + (t.unknown?.withoutResult ?? 0) +
      " sin resultado, " + (t.unknown?.withoutFingerprint ?? 0) +
      " sin huella): el ciclo no puede afirmarse ni descartarse."
    );
  }
  if (unknownKeys.length > 0) {
    unknownReasons.push(
      "Falta evidencia completa de huella para las claves: " + unknownKeys.join(", ") + "."
    );
  }
  const status = signals.length > 0
    ? "observed"
    : (t.telemetryStatus === "complete" && unknownKeys.length === 0)
      ? "no-evidence"
      : "unknown";
  return {
    status,
    signals,
    repeatedWithProgress,
    unknownReasons,
    coverage: { telemetryStatus: t.telemetryStatus, assessedKeys: keys.length, unknownKeys }
  };
}

// ---------------------------------------------------------------------------
// 2 · Presupuestos adaptativos de handoff selectivo (dentro de cápsulas base)
// ---------------------------------------------------------------------------

/**
 * Cápsulas base: coinciden con los valores por defecto de
 * `renderSelectiveHandoffBlock` (6000/2400/1200/2600). Ningún presupuesto
 * planificado puede superarlos.
 */
export const ADAPTIVE_BUDGET_CAPS = {
  totalBudget: 6000,
  verificationBudget: 2400,
  sectionBudget: 1200,
  fallbackBudget: 2600
} as const;

/** Suelos seguros: por debajo de ellos la vista selectiva pierde evidencia útil. */
export const ADAPTIVE_BUDGET_FLOORS = {
  totalBudget: 3600,
  verificationBudget: 1600,
  sectionBudget: 800,
  fallbackBudget: 1600
} as const;

/**
 * Invariante de integridad: los informes ORIGINALES completos permanecen
 * persistidos en el ledger de la ejecución; este límite solo acota la vista.
 * Debe coincidir con MAX_HANDOFF_OUTPUT_CHARS de orchestration.js.
 */
export const ADAPTIVE_MAX_REPORT_CHARS = MAX_HANDOFF_OUTPUT_CHARS;

const EVIDENCE_CRITICAL_ROLES = new Set(["tester", "reviewer", "cloud-arbiter"]);

/** Valores por nivel para roles NO críticos de evidencia (ya dentro de suelos y cápsulas). */
const TIER_BUDGETS: Record<AdaptiveTier, {
  totalBudget: number; verificationBudget: number; sectionBudget: number; fallbackBudget: number;
}> = {
  1: { totalBudget: 3600, verificationBudget: 1600, sectionBudget: 800, fallbackBudget: 1600 },
  2: { totalBudget: 4200, verificationBudget: 1800, sectionBudget: 900, fallbackBudget: 1800 },
  3: { totalBudget: 5400, verificationBudget: 2000, sectionBudget: 1100, fallbackBudget: 2400 },
  4: { totalBudget: 6000, verificationBudget: 2400, sectionBudget: 1200, fallbackBudget: 2600 }
};

export interface AdaptiveBudgetInput {
  agentId: string;
  tier: AdaptiveTier;
  changesExpected?: boolean;
}

export interface AdaptiveBudgetPlan {
  agentId: string;
  tier: AdaptiveTier;
  selectiveHandoff: {
    totalBudget: number;
    verificationBudget: number;
    sectionBudget: number;
    fallbackBudget: number;
  };
  /** Límite del informe ORIGINAL preparado por el orquestador (invariante 48000). */
  maxReportChars: number;
  withinBaselineCaps: true;
  rationale: string;
}

function clampBudget(value: number, floor: number, cap: number): number {
  return Math.min(cap, Math.max(floor, Math.round(value)));
}

/**
 * Planifica los presupuestos de la vista selectiva para un rol y nivel
 * deterministas. Garantías:
 * - Todos los valores son enteros dentro de [suelo, cápsula] por campo.
 * - Los roles críticos de evidencia (tester, reviewer, cloud-arbiter)
 *   conservan verificación 2400, sección 1200, respaldo 2600 y total 6000
 *   (nivel 1 incluido: no se reduce evidencia crítica).
 * - Nivel 4 = cápsulas exactas para cualquier rol; nunca se supera una cápsula.
 * - maxReportChars = 48000 (MAX_HANDOFF_OUTPUT_CHARS): los informes originales
 *   permanecen íntegros en el ledger.
 */
export function planAdaptiveBudget(input: AdaptiveBudgetInput): AdaptiveBudgetPlan {
  if (!input || typeof input.agentId !== "string" || !input.agentId.trim()) {
    throw new RangeError("planAdaptiveBudget requiere un agentId no vacío.");
  }
  const tier = input.tier;
  if (tier !== 1 && tier !== 2 && tier !== 3 && tier !== 4) {
    throw new RangeError("planAdaptiveBudget requiere un nivel (tier) 1-4.");
  }
  const agentId = input.agentId.trim();
  const caps = ADAPTIVE_BUDGET_CAPS;
  const floors = ADAPTIVE_BUDGET_FLOORS;
  const isEvidenceCritical = EVIDENCE_CRITICAL_ROLES.has(agentId);
  const tierBudgets = TIER_BUDGETS[tier];
  // Cápsula exacta para el nivel, recortada entre suelo y cápsula (defensa en
  // profundidad: aunque la tabla cambiara, jamás se supera la cápsula base).
  const planned = {
    totalBudget: clampBudget(tierBudgets.totalBudget, floors.totalBudget, caps.totalBudget),
    verificationBudget: clampBudget(tierBudgets.verificationBudget, floors.verificationBudget, caps.verificationBudget),
    sectionBudget: clampBudget(tierBudgets.sectionBudget, floors.sectionBudget, caps.sectionBudget),
    fallbackBudget: clampBudget(tierBudgets.fallbackBudget, floors.fallbackBudget, caps.fallbackBudget)
  };
  const selectiveHandoff = isEvidenceCritical
    ? // Roles críticos de evidencia: máximos seguros en TODOS los niveles
      // (incluido el nivel 1) para no degradar la evidencia verificable.
      {
        totalBudget: caps.totalBudget,
        verificationBudget: caps.verificationBudget,
        sectionBudget: caps.sectionBudget,
        fallbackBudget: caps.fallbackBudget
      }
    : planned;
  const changesNote = input.changesExpected === false
    ? " (tarea sin cambios esperados)"
    : input.changesExpected === true
      ? " (tarea con cambios esperados)"
      : "";
  const rationale = isEvidenceCritical
    ? "Rol " + agentId + " (evidencia crítica) en nivel " + tier + changesNote +
      ": verificación " + selectiveHandoff.verificationBudget + ", sección " +
      selectiveHandoff.sectionBudget + ", respaldo " + selectiveHandoff.fallbackBudget +
      " y total " + selectiveHandoff.totalBudget +
      " en máximos seguros dentro de las cápsulas base; nunca se reduce la evidencia de verificación." +
      " El informe original permanece íntegro en el ledger (límite de informe " + ADAPTIVE_MAX_REPORT_CHARS + " caracteres)."
    : "Rol " + agentId + " (no crítico de evidencia) en nivel " + tier + changesNote +
      ": total " + selectiveHandoff.totalBudget + ", verificación " +
      selectiveHandoff.verificationBudget + ", sección " + selectiveHandoff.sectionBudget +
      ", respaldo " + selectiveHandoff.fallbackBudget +
      " — entre los suelos y las cápsulas base del harness existente." +
      " El informe original permanece íntegro en el ledger (límite de informe " + ADAPTIVE_MAX_REPORT_CHARS + " caracteres).";
  return {
    agentId,
    tier,
    selectiveHandoff,
    maxReportChars: ADAPTIVE_MAX_REPORT_CHARS,
    withinBaselineCaps: true,
    rationale
  };
}

// ---------------------------------------------------------------------------
// 3 · Planificador de concurrencia por olas (independiente vs. serializado)
// ---------------------------------------------------------------------------

export interface ConcurrencyTask {
  agentId: string;
  engine: string;
  dependsOn?: readonly string[];
}

export interface ConcurrencyGroup {
  engine: string;
  agentIds: string[];
}

export interface ConcurrencyStage {
  /** true SOLO si la etapa contiene más de un grupo de motor distinto. */
  parallel: boolean;
  groups: ConcurrencyGroup[];
}

export interface ConcurrencyPlan {
  stages: ConcurrencyStage[];
  /** Pares de agentes de MOTOR DISTINTO en la misma etapa (solapamiento permitido). */
  independentPairs: Array<[string, string]>;
  /** Pares ORDENADOS del mismo motor en la misma etapa (serializados). */
  serializedSameEnginePairs: Array<[string, string]>;
}

const DEFAULT_ENGINE_ORDER: readonly string[] = ["claude", "opencode"];

/**
 * Planifica etapas topológicas deterministas a partir de dependencias
 * explícitas. Garantías fail-closed:
 * - Rechaza agentId duplicados, `dependsOn` desconocidos y ciclos de
 *   dependencia con RangeError (validación ANTES de estratificar).
 * - Una etapa contiene solo tareas cuyas dependencias ya completaron etapas
 *   previas: tareas relacionadas por dependencia JAMÁS comparten etapa.
 * - Dentro de una etapa, las tareas se agrupan por motor con orden
 *   preferente (`engineOrder`, por defecto claude antes que opencode) y los
 *   motores desconocidos se añaden por primera aparición (determinista). Los
 *   motores repetidos en `engineOrder` se deduplican (un motor ⇒ un grupo).
 *   El orden de agentes dentro del grupo conserva el orden de entrada.
 * - `parallel` es true únicamente con más de un grupo de motor.
 */
export function planIndependentConcurrency(
  tasks: readonly ConcurrencyTask[],
  options: { engineOrder?: readonly string[] } = {}
): ConcurrencyPlan {
  if (!Array.isArray(tasks)) {
    throw new RangeError("planIndependentConcurrency requiere una lista de tareas.");
  }
  const indexByAgent = new Map<string, number>();
  tasks.forEach((task, index) => {
    if (!task || typeof task.agentId !== "string" || !task.agentId.trim()) {
      throw new RangeError("Tarea sin agentId válido en la posición " + index + ".");
    }
    if (typeof task.engine !== "string" || !task.engine.trim()) {
      throw new RangeError("Tarea " + task.agentId + " sin motor válido.");
    }
    if (indexByAgent.has(task.agentId)) {
      throw new RangeError("agentId duplicado en el plan de concurrencia: " + task.agentId + ".");
    }
    indexByAgent.set(task.agentId, index);
  });
  const taskList = [...tasks];
  for (const task of taskList) {
    for (const dependency of task.dependsOn ?? []) {
      if (typeof dependency !== "string" || !dependency.trim() || !indexByAgent.has(dependency)) {
        throw new RangeError(
          "dependsOn desconocido en " + task.agentId + ": " + String(dependency) + "."
        );
      }
      if (dependency === task.agentId) {
        throw new RangeError("Ciclo de dependencias: " + task.agentId + " depende de sí mismo.");
      }
    }
  }
  // Estratificación tipo Kahn por niveles: en cada nivel solo entran tareas
  // cuyas dependencias ya completaron un nivel anterior.
  const remaining = new Set(taskList.map((task) => task.agentId));
  const completed = new Set<string>();
  const stages: ConcurrencyStage[] = [];
  while (remaining.size > 0) {
    const ready = taskList.filter((task) => {
      const dependencies: readonly string[] = task.dependsOn ?? [];
      return remaining.has(task.agentId) && dependencies.every((dependency) => completed.has(dependency));
    });
    if (ready.length === 0) {
      throw new RangeError(
        "Ciclo de dependencias en el plan de concurrencia: tareas sin orden topológico: " +
        [...remaining].join(", ") + "."
      );
    }
    const preferred = options.engineOrder ?? DEFAULT_ENGINE_ORDER;
    const engineOrder: string[] = [];
    for (const engine of preferred) {
      // Deduplicación: un motor repetido en engineOrder (p. ej.
      // ["claude","claude"]) jamás genera grupos ni pares duplicados.
      if (ready.some((task) => task.engine === engine) && !engineOrder.includes(engine)) {
        engineOrder.push(engine);
      }
    }
    // Motores desconocidos: orden de primera aparición en la etapa (determinista).
    for (const task of ready) {
      if (!engineOrder.includes(task.engine)) engineOrder.push(task.engine);
    }
    const groups = engineOrder.map((engine) => ({
      engine,
      agentIds: ready.filter((task) => task.engine === engine).map((task) => task.agentId)
    }));
    stages.push({ parallel: groups.length > 1, groups });
    for (const task of ready) {
      remaining.delete(task.agentId);
      completed.add(task.agentId);
    }
  }
  const independentPairs: Array<[string, string]> = [];
  const serializedSameEnginePairs: Array<[string, string]> = [];
  for (const stage of stages) {
    for (let left = 0; left < stage.groups.length; left++) {
      for (let right = left + 1; right < stage.groups.length; right++) {
        for (const agentA of stage.groups[left]!.agentIds) {
          for (const agentB of stage.groups[right]!.agentIds) {
            independentPairs.push([agentA, agentB]);
          }
        }
      }
    }
    for (const group of stage.groups) {
      for (let i = 0; i < group.agentIds.length; i++) {
        for (let j = i + 1; j < group.agentIds.length; j++) {
          serializedSameEnginePairs.push([group.agentIds[i]!, group.agentIds[j]!]);
        }
      }
    }
  }
  return { stages, independentPairs, serializedSameEnginePairs };
}

/**
 * Envoltorio por ola: delega en el planificador SIN dependencias implícitas
 * (los miembros canónicos de una ola son independientes; la secuenciación por
 * olas permanece externa a este módulo). No valida waveId contra la lista
 * canónica: fail-closed solo exige un identificador no vacío.
 */
export function planWaveConcurrency(
  waveId: string,
  tasks: readonly ConcurrencyTask[]
): { waveId: string } & ConcurrencyPlan {
  if (typeof waveId !== "string" || !waveId.trim()) {
    throw new RangeError("planWaveConcurrency requiere un waveId no vacío.");
  }
  return { waveId, ...planIndependentConcurrency(tasks) };
}

// ---------------------------------------------------------------------------
// 4 · Planificador de disponibilidad de proveedor (cuota/cooldown fail-closed)
// ---------------------------------------------------------------------------

export interface ProviderQuotaObservation {
  providerId: string;
  available?: boolean | null;
  cooldownUntil?: string | null;
  quota?: {
    known?: boolean;
    remaining?: number | null;
    limit?: number | null;
    resetAt?: string | null;
  } | null;
  errorKind?: string | null;
}

export type ProviderAvailabilityStatus = "available" | "cooldown" | "exhausted" | "unknown";

export interface ProviderEvaluation {
  providerId: string;
  status: ProviderAvailabilityStatus;
  reason: string;
  waitUntil: string | null;
  waitMs: number | null;
}

export type ProviderAvailabilityDecision = "allow" | "wait" | "switch" | "blocked";

export interface ProviderAvailabilityPlan {
  decision: ProviderAvailabilityDecision;
  providerId: string;
  waitUntil: string | null;
  waitMs: number | null;
  reason: string;
  evaluatedProviders: ProviderEvaluation[];
}

const QUOTA_ERROR_PATTERN = /429|quota|rate.?limit/i;

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Evalúa UNA observación de proveedor con reglas estrictas:
 * - Cooldown activo con timestamp futuro válido ⇒ `cooldown` (waitUntil exacto).
 * - cooldownUntil inválido ⇒ `unknown` (jamás permite).
 * - errorKind de cuota/rate-limit sin cooldown futuro válido ⇒ `exhausted`.
 * - Disponibilidad exige available === true Y quota.known === true Y
 *   remaining finito > 0. Cuota ausente/inválida/<= 0 ⇒ `unknown` o
 *   `exhausted`; nunca se trata la cuota ausente como disponible.
 * Solo el estado `available` autoriza.
 */
function evaluateProviderObservation(
  observation: ProviderQuotaObservation | undefined,
  nowMs: number
): ProviderEvaluation {
  if (!observation || typeof observation.providerId !== "string" || !observation.providerId.trim()) {
    return {
      providerId: observation && typeof observation.providerId === "string" ? observation.providerId : "",
      status: "unknown",
      reason: "Observación de proveedor ausente o inválida.",
      waitUntil: null,
      waitMs: null
    };
  }
  const providerId = observation.providerId;
  const cooldownUntil = observation.cooldownUntil;
  if (typeof cooldownUntil === "string" && cooldownUntil.trim()) {
    const cooldownMs = parseTimestamp(cooldownUntil);
    if (cooldownMs === null) {
      return {
        providerId,
        status: "unknown",
        reason: "cooldownUntil inválido (no es un timestamp ISO interpretable): estado desconocido, nunca se permite.",
        waitUntil: null,
        waitMs: null
      };
    }
    if (cooldownMs > nowMs) {
      return {
        providerId,
        status: "cooldown",
        reason: "Cooldown activo declarado por el proveedor hasta " + cooldownUntil + ".",
        waitUntil: cooldownUntil,
        waitMs: cooldownMs - nowMs
      };
    }
    // Cooldown vencido: continúa la evaluación normal.
  }
  const errorKind = observation.errorKind;
  if (typeof errorKind === "string" && QUOTA_ERROR_PATTERN.test(errorKind)) {
    return {
      providerId,
      status: "exhausted",
      reason: "errorKind \"" + errorKind + "\" indica cuota/rate-limit sin cooldown futuro válido: bloqueado.",
      waitUntil: null,
      waitMs: null
    };
  }
  if (observation.available !== true) {
    return {
      providerId,
      status: "unknown",
      reason: "available no es explícitamente true (ausente/false/null): sin evidencia de disponibilidad.",
      waitUntil: null,
      waitMs: null
    };
  }
  const quota = observation.quota;
  if (!quota || quota.known !== true) {
    return {
      providerId,
      status: "unknown",
      reason: "available=true pero la cuota no está declarada conocida: estado desconocido.",
      waitUntil: null,
      waitMs: null
    };
  }
  // resetAt presente e ininterpretable ⇒ desconocido (jamás se permite).
  const resetAtPresent = quota.resetAt !== null && quota.resetAt !== undefined;
  const resetAtMs = resetAtPresent ? parseTimestamp(quota.resetAt) : null;
  if (resetAtPresent && resetAtMs === null) {
    return {
      providerId,
      status: "unknown",
      reason: "resetAt de cuota inválido (no es un timestamp interpretable): estado desconocido.",
      waitUntil: null,
      waitMs: null
    };
  }
  const remaining = quota.remaining;
  if (typeof remaining !== "number" || !Number.isFinite(remaining)) {
    return {
      providerId,
      status: "unknown",
      reason: "Cuota declarada conocida pero remaining no es un número finito: estado desconocido.",
      waitUntil: null,
      waitMs: null
    };
  }
  if (remaining <= 0) {
    const resetInfo = resetAtMs !== null ? " (resetAt " + quota.resetAt + ")" : "";
    return {
      providerId,
      status: "exhausted",
      reason: "Cuota agotada: remaining=" + remaining + resetInfo + ".",
      waitUntil: null,
      waitMs: null
    };
  }
  return {
    providerId,
    status: "available",
    reason: "Verificado disponible: available=true, cuota conocida y remaining=" + remaining + " > 0.",
    waitUntil: null,
    waitMs: null
  };
}

/**
 * Decide allow/wait/switch/blocked para el proveedor requerido. Fail-closed:
 * - Observaciones duplicadas de un proveedor ⇒ ese proveedor `unknown`.
 * - Solo un estado `available` verificado (del requerido o de una alternativa
 *   preferida) autoriza la ejecución.
 * - La espera (`wait`) usa EXACTAMENTE el cooldownUntil observado del
 *   requerido; jamás fabrica un plazo (5–10 s, 300 s, etc.).
 * - Sin requerido disponible ni alternativa verificada ⇒ `blocked` con
 *   waitUntil/waitMs nulos y motivo explícito.
 * Sin red, sin base de datos y sin variables de entorno.
 */
export function planProviderAvailability(input: {
  requiredProviderId: string;
  now: string;
  observations: readonly ProviderQuotaObservation[];
  preferredAlternatives?: readonly string[];
}): ProviderAvailabilityPlan {
  if (!input || typeof input.requiredProviderId !== "string" || !input.requiredProviderId.trim()) {
    throw new RangeError("planProviderAvailability requiere un requiredProviderId no vacío.");
  }
  if (typeof input.now !== "string" || parseTimestamp(input.now) === null) {
    throw new RangeError("planProviderAvailability requiere un instante `now` ISO válido.");
  }
  if (!Array.isArray(input.observations)) {
    throw new RangeError("planProviderAvailability requiere una lista de observaciones.");
  }
  const nowMs = parseTimestamp(input.now)!;
  const requiredProviderId = input.requiredProviderId.trim();
  const alternatives = (input.preferredAlternatives ?? []).map((id) => {
    if (typeof id !== "string" || !id.trim()) {
      throw new RangeError("preferredAlternatives contiene un identificador inválido.");
    }
    return id.trim();
  });
  // Índice de observaciones: duplicados ⇒ proveedor desconocido (fail-closed).
  const byProvider = new Map<string, ProviderQuotaObservation[]>();
  for (const observation of input.observations) {
    const id = observation && typeof observation.providerId === "string" ? observation.providerId : "";
    const list = byProvider.get(id) ?? [];
    list.push(observation);
    byProvider.set(id, list);
  }
  const evaluations = new Map<string, ProviderEvaluation>();
  const evaluate = (providerId: string): ProviderEvaluation => {
    const cached = evaluations.get(providerId);
    if (cached) return cached;
    const observations = byProvider.get(providerId);
    let evaluation: ProviderEvaluation;
    if (!observations || observations.length === 0) {
      evaluation = {
        providerId,
        status: "unknown",
        reason: "Sin observación registrada para este proveedor.",
        waitUntil: null,
        waitMs: null
      };
    } else if (observations.length > 1) {
      evaluation = {
        providerId,
        status: "unknown",
        reason: "Observaciones duplicadas para el mismo proveedor (" + observations.length +
          "): evidencia ambigua, estado desconocido por fail-closed.",
        waitUntil: null,
        waitMs: null
      };
    } else {
      evaluation = evaluateProviderObservation(observations[0], nowMs);
    }
    evaluations.set(providerId, evaluation);
    return evaluation;
  };
  const required = evaluate(requiredProviderId);
  let decision: ProviderAvailabilityDecision;
  let chosenProviderId: string;
  let waitUntil: string | null = null;
  let waitMs: number | null = null;
  let reason: string;
  if (required.status === "available") {
    decision = "allow";
    chosenProviderId = requiredProviderId;
    reason = "Proveedor requerido " + requiredProviderId + " verificado disponible: " + required.reason;
  } else {
    let verifiedAlternative: ProviderEvaluation | null = null;
    for (const alternativeId of alternatives) {
      const evaluation = evaluate(alternativeId);
      if (evaluation.status === "available") { verifiedAlternative = evaluation; break; }
    }
    if (verifiedAlternative) {
      decision = "switch";
      chosenProviderId = verifiedAlternative.providerId;
      reason = "Proveedor requerido " + requiredProviderId + " no disponible (" +
        required.status + ": " + required.reason +
        "); conmutación a la alternativa " + verifiedAlternative.providerId +
        " verificada disponible con las mismas reglas estrictas.";
    } else if (required.status === "cooldown") {
      decision = "wait";
      chosenProviderId = requiredProviderId;
      waitUntil = required.waitUntil;
      waitMs = required.waitMs;
      reason = "Proveedor requerido " + requiredProviderId + " en cooldown activo hasta " + waitUntil +
        " y sin alternativa verificada disponible: espera EXACTA al timestamp observado (sin plazos fabricados).";
    } else {
      decision = "blocked";
      chosenProviderId = requiredProviderId;
      reason = "Proveedor requerido " + requiredProviderId + " en estado " + required.status +
        " (" + required.reason + ") y sin alternativa verificada disponible: bloqueado, sin espera fabricada.";
    }
  }
  // Registro de evaluación: requerido + alternativas + resto de observados
  // (orden de primera aparición), todos con estado y motivo.
  const orderedIds = [requiredProviderId, ...alternatives];
  for (const id of byProvider.keys()) {
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }
  const evaluatedProviders = orderedIds
    .filter((id) => id !== "" || byProvider.has(""))
    .map((id) => evaluate(id));
  return { decision, providerId: chosenProviderId, waitUntil, waitMs, reason, evaluatedProviders };
}
