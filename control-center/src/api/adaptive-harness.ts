import { EXECUTION_WAVES } from "./execution-waves.js";
import type { TaskPlan } from "./task-planner.js";

/**
 * Adaptive Agent Harness — Fase 7 (activación controlada).
 *
 * Perfil experimental y COMPATIBLE con el flujo tradicional: deshabilitado por
 * defecto. Cuando está deshabilitado, todos los mecanismos de la fábrica se
 * comportan exactamente como antes (prompts, handoffs íntegros y roster del
 * planificador tradicional). Ningún cambio de este módulo afecta modelos,
 * proveedores, favoritos, permisos o el Auditor automático.
 */
export interface AdaptiveHarnessProfile {
  enabled: boolean;
  /** Fase 1: la fuente única de instrucciones de rol es el system prompt del motor. */
  promptDedup: boolean;
  /** Fase 2: vistas selectivas deterministas de handoffs (el Árbitro recibe íntegros). */
  selectiveHandoffs: boolean;
  /** Fase 4: roster por niveles 1-4 en lugar del equipo fijo de 5-6 agentes. */
  adaptiveRoster: boolean;
  /**
   * Contexto selectivo de skills: bloque aditivo con evidencia íntegra y
   * procedencia derivada del catálogo `.opencode/skills`. Opcional para no
   * romper perfiles previos; se activa junto al resto del harness.
   */
  selectiveContext?: boolean;
  /**
   * Fase 10 (opt-in): presupuestos de la vista selectiva planificados por
   * rol/nivel y concurrencia por olas derivada del planificador determinista.
   * Opcional para no romper perfiles previos; sin la marca, los prompts y los
   * grupos de olas conservan el comportamiento certificado anterior.
   */
  adaptiveOptimization?: boolean;
}

export const ADAPTIVE_HARNESS_ENV_VAR = "FACTORY_ADAPTIVE_HARNESS";

/**
 * Resuelve y valida el perfil adaptativo. Acepta exclusivamente `boolean`.
 * El valor por defecto es DESHABILITADO; el entorno solo puede activarlo de
 * forma explícita (`1`/`true`), nunca desactivar una activación explícita
 * por API. Cualquier otro valor del entorno se ignora de forma conservadora.
 */
export function resolveAdaptiveHarness(
  raw: unknown,
  env: Record<string, string | undefined> = process.env
): AdaptiveHarnessProfile {
  if (raw !== undefined && typeof raw !== "boolean") {
    throw new RangeError("adaptiveHarness admite exclusivamente true o false.");
  }
  const envFlag = env[ADAPTIVE_HARNESS_ENV_VAR];
  const envEnabled = envFlag === "1" || envFlag === "true";
  const enabled = raw === true || (raw === undefined && envEnabled);
  return {
    enabled,
    promptDedup: enabled,
    selectiveHandoffs: enabled,
    adaptiveRoster: enabled,
    selectiveContext: enabled,
    adaptiveOptimization: enabled
  };
}

export type AdaptiveTier = 1 | 2 | 3 | 4;

export interface AdaptiveRoster {
  tier: AdaptiveTier;
  agents: string[];
  reasons: string[];
}

const ALL_AGENTS = ["architect", "build", "implementer", "reviewer", "tester", "reverse", "cloud-arbiter"] as const;

/**
 * Fase 4 — roster adaptativo DETERMINISTA (sin llamadas adicionales a ningún
 * LLM). Decide el equipo por nivel a partir de las señales que el planificador
 * tradicional ya extrajo de la instrucción real. Los siete especialistas se
 * conservan; este contrato solo reduce participantes para tareas simples y
 * NUNCA sustituye una petición explícita de equipo completo ni una selección
 * manual del usuario (esa selección vive en las asignaciones del equipo y se
 * respeta mediante `selectAgentsForTask`, sin cambios).
 *
 * Nivel 1: consulta/experimento documental → Arquitecto.
 * Nivel 2: corrección funcional o verificación puntual → Implementador + Tester.
 * Nivel 3: desarrollo de módulo o riesgo moderado → + Arquitecto y Revisor.
 * Nivel 4: alto riesgo/alcance amplio/auditoría → equipo completo tradicional.
 */
export function adaptiveRosterFromPlan(
  plan: Pick<TaskPlan, "kind" | "complexity" | "depth" | "recommendedAgents" | "securityOperation">,
  instructions: string,
  requestsFullTeam: boolean
): AdaptiveRoster {
  if (requestsFullTeam) {
    return {
      tier: 4,
      agents: [...ALL_AGENTS],
      reasons: [
        "La instrucción exige la participación del equipo completo; el roster adaptativo no lo reduce."
      ]
    };
  }
  // Ingeniería inversa: activación condicional del especialista correspondiente.
  const reverseSelected = plan.recommendedAgents.includes("reverse");
  const base: AdaptiveRoster = (() => {
    switch (plan.kind) {
      case "explanation":
      case "general":
        return { tier: 1, agents: ["architect"], reasons: [
          "Consulta o explicación sin cambios ni verificaciones: basta el Arquitecto en solo lectura."
        ] };
      case "diagnosis":
        return { tier: 2, agents: ["architect", "reviewer"], reasons: [
          "Diagnóstico en solo lectura: Arquitecto para la causa y Revisor para el contraste independiente."
        ] };
      case "testing":
        return { tier: 2, agents: ["tester", "build"], reasons: [
          "Verificación solicitada: Tester ejecuta la evidencia real y Build valida el sistema de construcción."
        ] };
      case "architecture-review":
        return { tier: 4, agents: ["architect", "reviewer", "tester", "cloud-arbiter"], reasons: [
          "Revisión amplia de arquitectura: se conservan todos los controles de lectura, verificación y arbitraje."
        ] };
      case "implementation": {
        const riskSignals = plan.securityOperation.kind === "guidance" || plan.securityOperation.kind === "full_audit";
        if (plan.complexity === "high") {
          return {
            tier: 4,
            agents: ["architect", "implementer", "reviewer", "tester", "build", "cloud-arbiter"],
            reasons: [
              "Complejidad alta o alcance amplio: se conserva el equipo tradicional completo con todos los controles."
            ]
          };
        }
        // Señal determinista de alcance modular: un módulo, servicio, endpoint o
        // persistencia nueva requiere planificación arquitectónica previa; un
        // cambio cosmético o puntual no.
        const moduleScope = /modulo|module|servicio|service|endpoint|api\b|controlador|controller|persistencia|base de datos|crud|autenticacion|integracion/i.test(instructions);
        if (moduleScope || riskSignals) {
          return {
            tier: 3,
            agents: riskSignals
              ? ["architect", "implementer", "tester", "reviewer"]
              : ["architect", "implementer", "tester"],
            reasons: [
              riskSignals
                ? "Se detectaron señales de riesgo (seguridad) junto a cambios: se incorpora Revisor independiente."
                : "Desarrollo de módulo o servicio: Arquitecto planifica, Implementador aplica y Tester aporta la evidencia real."
            ]
          };
        }
        return {
          tier: 2,
          agents: ["implementer", "tester"],
          reasons: [
            "Cambio acotado con verificación: Implementador aplica y Tester aporta la evidencia real; el Árbitro no participa por defecto en tareas simples."
          ]
        };
      }
    }
  })();
  if (reverseSelected && !base.agents.includes("reverse")) {
    base.agents = [...base.agents, "reverse"];
    base.reasons.push("Se detectaron referencias explícitas a binarios o ingeniería inversa: se activa Reverse.");
    if (base.tier < 3) base.tier = 3;
  }
  return base;
}

/**
 * Fase 4 — representación de dependencias. Deriva el plan de olas efectivo a
 * partir del roster seleccionado conservando el orden canónico (descubrimiento
 * → reconstrucción → propuesta → pruebas → revisión → arbitraje). El orden
 * fijo previene ciclos; la concurrencia entre motores y la serialización por
 * motor quedan garantizadas por el orquestador existente, sin cambios.
 */
export function deriveWavePlan(selectedAgentIds: readonly string[]): Array<{ id: string; agentIds: string[] }> {
  const selected = new Set(selectedAgentIds);
  return EXECUTION_WAVES
    .map((wave) => ({ id: wave.id, agentIds: wave.agentIds.filter((agentId) => selected.has(agentId)) }))
    .filter((wave) => wave.agentIds.length > 0);
}

export interface SpecialistRequest {
  agentId: string;
  reason: string;
}

const SPECIALIST_REQUEST_PATTERN = /^[ \t>*-]*SOLICITAR_ESPECIALISTA:[ \t]*([a-z][a-z-]*)[ \t]*[—–-][ \t]*(.{8,400})[ \t]*$/;

/**
 * Fase 4 — contrato de escalamiento controlado. Un agente PUEDE solicitar la
 * incorporación de otro especialista con una línea canónica; el orquestador la
 * registra y la somete a decisión humana. Esta función solo detecta y valida:
 * NUNCA activa agentes, concede permisos ni consume presupuesto por sí misma.
 * El identificador solicitado debe ser uno de los siete especialistas reales.
 */
export function parseSpecialistRequests(content: string): SpecialistRequest[] {
  const requests: SpecialistRequest[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const match = SPECIALIST_REQUEST_PATTERN.exec(rawLine.trim());
    if (!match) continue;
    const agentId = match[1]!;
    if (!(ALL_AGENTS as readonly string[]).includes(agentId)) continue;
    requests.push({ agentId, reason: match[2]!.trim() });
  }
  return requests.slice(0, 4);
}
