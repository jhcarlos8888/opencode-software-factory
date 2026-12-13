/**
 * Presupuesto oficial de invocaciones para un run `security-audit`
 * (SKILL.md § Cost budget). Funciones puras: ninguna lee el reloj ni la red.
 *
 * Gate pre-reconocimiento: 4 llamadas baseline de recon + críticos
 * (`quick` 1; `standard`/`deep` 2 = crítico post-ola + crítico final limpio)
 * + al menos 1 verificador ⇒ mínimo `quick` 6 y `standard`/`deep` 7.
 *
 * Las reservas se crean ANTES de cualquier hunter; con duda sobre el número de
 * candidatos se reserva un 30% del balance tras reservar críticos. Nunca se
 * gasta una reserva para cazar, nunca se supera `maxInvocations` y
 * `maxConcurrency` es siempre un entero >= 1.
 *
 * Motivos oficiales (`SecurityAuditIncompleteReason`) = los cuatro que
 * `SKILL.md` permite en `run_status: "incomplete"`. Los demás motivos de esta
 * función (`quick_profile_single_wave`, `reconnaissance_not_completed`,
 * `run_cancelled`, `max_duration_exhausted`, `hunt_budget_exhausted`) son
 * rechazos de puerta/evidencia de ledger y JAMÁS se usan como
 * `incomplete_reason`.
 */

import {
  validateSecurityAuditBudgetConfig,
  type SecurityAuditIncompleteReason,
  type SecurityAuditProfile,
} from "./security-audit-contracts.js";

export const SECURITY_AUDIT_RECON_BASELINE = 4;

export type SecurityAuditSpendCategory = "recon" | "hunters" | "critics" | "verifiers";

export type SecurityAuditBudgetState = "active" | "cancelled" | "expired";

export interface SecurityAuditBudgetReserves {
  recon: number;
  critics: number;
  validation: number;
}

export interface SecurityAuditBudgetSpent {
  recon: number;
  hunters: number;
  critics: number;
  verifiers: number;
}

export type SecurityAuditDeferredReason =
  | SecurityAuditIncompleteReason
  | "hunt_budget_exhausted";

export interface SecurityAuditDeferredUnit {
  unitId: string;
  reason: SecurityAuditDeferredReason;
}

export type SecurityAuditGateReason =
  | SecurityAuditIncompleteReason
  | "quick_profile_single_wave"
  | "reconnaissance_not_completed"
  | "run_cancelled"
  | "max_duration_exhausted"
  | "hunt_budget_exhausted";

export interface SecurityAuditBudgetLedger {
  readonly profile: SecurityAuditProfile;
  readonly maxInvocations: number | null;
  readonly maxConcurrency: number;
  readonly maxDurationMs: number;
  readonly reserved: SecurityAuditBudgetReserves;
  readonly spent: SecurityAuditBudgetSpent;
  /** Unidades planificadas aún sin asignar a un hunter. */
  readonly pendingUnits: number;
  readonly wavesStarted: number;
  readonly state: SecurityAuditBudgetState;
  readonly deferredUnits: readonly SecurityAuditDeferredUnit[];
  readonly unvalidatedFingerprints: readonly string[];
}

export type SecurityAuditBudgetResult =
  | { ok: true; ledger: SecurityAuditBudgetLedger }
  | {
      ok: false;
      reason: SecurityAuditGateReason;
      /** Unidades que la puerta impidió lanzar en esta ola. */
      unitIds?: readonly string[];
      /** Candidatos que no pudieron validarse por falta de presupuesto. */
      unvalidatedFingerprints?: readonly string[];
    };

export type SecurityAuditBudgetCreateResult =
  | { ok: true; ledger: SecurityAuditBudgetLedger }
  | { ok: false; reason: "budget_cannot_fund_reconnaissance_and_reserves" };

export type SecurityAuditWaveResult =
  | {
      ok: true;
      ledger: SecurityAuditBudgetLedger;
      wave: number;
      launched: number;
      deferred: readonly SecurityAuditDeferredUnit[];
    }
  | { ok: false; reason: SecurityAuditGateReason; unitIds: readonly string[] };

export class SecurityAuditBudgetConfigError extends Error {
  override readonly name = "SecurityAuditBudgetConfigError";
}

export interface SecurityAuditBudgetInput {
  profile: SecurityAuditProfile;
  maxInvocations: number | null;
  maxConcurrency: number;
  maxDurationMs: number;
  /** Unidades planificadas para el run (evidencia de pendientes). */
  pendingUnits?: number;
  /** Candidatos esperados; con duda usa `inDoubt`. */
  expectedCandidates?: number;
  inDoubt?: boolean;
}

/** Críticos obligatorios: `quick` 1 (final); `standard`/`deep` 2 (post-ola + final limpio). */
export function criticReserveFor(profile: SecurityAuditProfile): number {
  return profile === "quick" ? 1 : 2;
}

/** Mínimo oficial: 4 recon + críticos + al menos 1 verificador (6 ó 7). */
export function minimumSecurityAuditBudget(profile: SecurityAuditProfile): number {
  return SECURITY_AUDIT_RECON_BASELINE + criticReserveFor(profile) + 1;
}

function validatorsPerCandidate(profile: SecurityAuditProfile): number {
  // `standard`/`deep` mantienen fases 3 y 5 con agentes frescos distintos.
  return profile === "quick" ? 1 : 2;
}

/**
 * Verificadores que consume CADA candidato según el perfil: `quick` 1 (fases
 * 3 y 5 fusionadas) y `standard`/`deep` 2 (fase 3 + fase 5 con instancias
 * frescas distintas). La reserva de validación adaptativa usa este factor para
 * pedir el total real de verificadores por candidato.
 */
export function validatorsPerCandidateFor(profile: SecurityAuditProfile): number {
  return validatorsPerCandidate(profile);
}

function requireInteger(value: unknown, field: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) {
    throw new SecurityAuditBudgetConfigError(`${field} debe ser un entero >= ${minimum}`);
  }
  return value;
}

/**
 * Crea el ledger con las reservas ya hechas. Rechaza con
 * `budget_cannot_fund_reconnaissance_and_reserves` si el presupuesto pedido no
 * financia recon + críticos + reserva de validación (o el mínimo oficial).
 */
export function createSecurityAuditBudget(
  input: SecurityAuditBudgetInput,
): SecurityAuditBudgetCreateResult {
  const config = validateSecurityAuditBudgetConfig({
    maxInvocations: input.maxInvocations,
    maxConcurrency: input.maxConcurrency,
    maxDurationMs: input.maxDurationMs,
  });
  if (!config.ok) throw new SecurityAuditBudgetConfigError(config.error);
  const pendingUnits = input.pendingUnits === undefined
    ? 0
    : requireInteger(input.pendingUnits, "pendingUnits", 0);
  if (input.expectedCandidates !== undefined) {
    requireInteger(input.expectedCandidates, "expectedCandidates", 1);
  }
  if (!["quick", "standard", "deep"].includes(input.profile)) {
    throw new SecurityAuditBudgetConfigError(`profile inválido: ${JSON.stringify(input.profile)}`);
  }

  const critics = criticReserveFor(input.profile);
  const perCandidate = validatorsPerCandidate(input.profile);
  const expected = input.expectedCandidates;
  let validation: number;

  if (config.value.maxInvocations === null) {
    // Sin tope no hay gate: la reserva es documental.
    validation = expected === undefined ? 1 : Math.max(1, perCandidate * expected);
  } else {
    const max = config.value.maxInvocations;
    const minimum = minimumSecurityAuditBudget(input.profile);
    if (max < minimum) {
      return { ok: false, reason: "budget_cannot_fund_reconnaissance_and_reserves" };
    }
    const balanceAfterCritics = max - SECURITY_AUDIT_RECON_BASELINE - critics;
    validation = input.inDoubt === true
      ? Math.max(1, Math.ceil(balanceAfterCritics * 0.3))
      : expected === undefined ? 1 : Math.max(1, perCandidate * expected);
    if (SECURITY_AUDIT_RECON_BASELINE + critics + validation > max) {
      return { ok: false, reason: "budget_cannot_fund_reconnaissance_and_reserves" };
    }
  }

  return {
    ok: true,
    ledger: {
      profile: input.profile,
      maxInvocations: config.value.maxInvocations,
      maxConcurrency: config.value.maxConcurrency,
      maxDurationMs: config.value.maxDurationMs,
      reserved: {
        recon: SECURITY_AUDIT_RECON_BASELINE,
        critics,
        validation,
      },
      spent: { recon: 0, hunters: 0, critics: 0, verifiers: 0 },
      pendingUnits,
      wavesStarted: 0,
      state: "active",
      deferredUnits: [],
      unvalidatedFingerprints: [],
    },
  };
}

export interface ValidationReserveResult {
  ledger: SecurityAuditBudgetLedger;
  /** Verificadores pedidos (`minVerifiers`). */
  requested: number;
  /** Reserva de validación efectiva tras la operación. */
  granted: number;
  /** `minVerifiers - granted` acotado a >= 0. */
  shortfall: number;
}

/**
 * Reserva de validación adaptativa (Paquete 4). La reserva de validación
 * protege la verificación independiente de los candidatos YA conocidos: el
 * planificador de olas (`planSecurityAuditHuntWave`) consume solo el excedente
 * real tras esta reserva, de modo que descubrir más candidatos nunca deja a la
 * fase 3 sin presupuesto para validarlos.
 *
 * Reglas:
 * - `minVerifiers` es un entero >= 0 (si no, `SecurityAuditBudgetConfigError`).
 * - La reserva SOLO puede crecer: `granted >= ledger.reserved.validation`;
 *   jamás la reduce (con el ledger válido `disponible >= validation` siempre,
 *   así que `min(max(actual, minVerifiers), disponible)` nunca decrece).
 * - Jamás provoca `spentTotal + reserved.recon + reserved.critics + granted >
 *   maxInvocations`. Con `maxInvocations === null` se concede lo pedido
 *   (reserva documental: sin tope no hay gate que defender).
 * - `granted = min(max(actual, minVerifiers), disponible)`, con
 *   `disponible = max - spentTotal - reserved.recon - reserved.critics`.
 * - No modifica `spent`, `pendingUnits`, `wavesStarted` ni `deferredUnits`.
 * - Devuelve un ledger nuevo (inmutable).
 */
export function setSecurityAuditValidationReserve(
  ledger: SecurityAuditBudgetLedger,
  minVerifiers: number,
): ValidationReserveResult {
  requireInteger(minVerifiers, "minVerifiers", 0);
  const actual = ledger.reserved.validation;
  const requested = Math.max(actual, minVerifiers);
  let granted: number;
  if (ledger.maxInvocations === null) {
    // Sin tope la reserva es documental: se concede exactamente lo pedido.
    granted = requested;
  } else {
    const disponible =
      ledger.maxInvocations - spentTotal(ledger) - ledger.reserved.recon - ledger.reserved.critics;
    granted = Math.min(requested, Math.max(actual, disponible));
  }
  const next: SecurityAuditBudgetLedger = {
    ...ledger,
    reserved: { ...ledger.reserved, validation: granted },
  };
  if (securityAuditBudgetOverLimit(next)) {
    // Defensa en profundidad: jamás publicar un ledger fuera del tope.
    throw new SecurityAuditBudgetConfigError("la reserva de validación excedería maxInvocations");
  }
  return {
    ledger: next,
    requested: minVerifiers,
    granted,
    shortfall: Math.max(0, minVerifiers - granted),
  };
}

/**
 * Reconstruye un ledger de presupuesto a partir de la evidencia persistida
 * (para reanudación). Valida las formas y respeta el tope: nunca restaura un
 * gasto que exceda `maxInvocations`.
 */
export function restoreSecurityAuditBudget(
  input: SecurityAuditBudgetInput,
  spent: SecurityAuditBudgetSpent,
  reserved: SecurityAuditBudgetReserves,
  options: {
    pendingUnits?: number;
    deferredUnits?: readonly SecurityAuditDeferredUnit[];
    unvalidatedFingerprints?: readonly string[];
    wavesStarted?: number;
  } = {},
): SecurityAuditBudgetLedger {
  const created = createSecurityAuditBudget(input);
  if (!created.ok) {
    throw new SecurityAuditBudgetConfigError(
      "no se puede restaurar un presupuesto que no supera el gate mínimo",
    );
  }
  const counter = (value: number | undefined, field: string): number => {
    if (value === undefined) return 0;
    return requireInteger(value, field, 0);
  };
  const ledger: SecurityAuditBudgetLedger = {
    ...created.ledger,
    spent: {
      recon: counter(spent.recon, "spent.recon"),
      hunters: counter(spent.hunters, "spent.hunters"),
      critics: counter(spent.critics, "spent.critics"),
      verifiers: counter(spent.verifiers, "spent.verifiers"),
    },
    reserved: {
      recon: counter(reserved.recon, "reserved.recon"),
      critics: counter(reserved.critics, "reserved.critics"),
      validation: counter(reserved.validation, "reserved.validation"),
    },
    pendingUnits: options.pendingUnits ?? created.ledger.pendingUnits,
    wavesStarted: options.wavesStarted ?? 0,
    deferredUnits: [...(options.deferredUnits ?? [])],
    unvalidatedFingerprints: [...(options.unvalidatedFingerprints ?? [])],
  };
  if (securityAuditBudgetOverLimit(ledger)) {
    throw new SecurityAuditBudgetConfigError(
      "la evidencia restaurada excede maxInvocations",
    );
  }
  return ledger;
}

function totalFor(ledger: SecurityAuditBudgetLedger): number {
  return ledger.maxInvocations === null ? Number.POSITIVE_INFINITY : ledger.maxInvocations;
}

function spentTotal(ledger: SecurityAuditBudgetLedger): number {
  const { recon, hunters, critics, verifiers } = ledger.spent;
  return recon + hunters + critics + verifiers;
}

function reservedTotal(ledger: SecurityAuditBudgetLedger): number {
  const { recon, critics, validation } = ledger.reserved;
  return recon + critics + validation;
}

/** Unidades todavía gastables fuera de las reservas (Infinity si no hay tope). */
export function freeSecurityAuditUnits(ledger: SecurityAuditBudgetLedger): number {
  return Math.max(0, totalFor(ledger) - spentTotal(ledger) - reservedTotal(ledger));
}

/** Invariante «nunca exceder max»: `true` si el ledger se pasa del tope. */
export function securityAuditBudgetOverLimit(ledger: SecurityAuditBudgetLedger): boolean {
  if (ledger.maxInvocations === null) return false;
  return spentTotal(ledger) + reservedTotal(ledger) > ledger.maxInvocations;
}

function stateGateReason(ledger: SecurityAuditBudgetLedger): SecurityAuditGateReason | null {
  if (ledger.state === "cancelled") return "run_cancelled";
  if (ledger.state === "expired") return "max_duration_exhausted";
  return null;
}

function reserveKeyFor(
  category: SecurityAuditSpendCategory,
): keyof SecurityAuditBudgetReserves | null {
  if (category === "recon") return "recon";
  if (category === "critics") return "critics";
  if (category === "verifiers") return "validation";
  return null;
}

function exhaustionReason(category: SecurityAuditSpendCategory): SecurityAuditGateReason {
  if (category === "recon") return "budget_cannot_fund_reconnaissance_and_reserves";
  if (category === "critics") return "critic_budget_exhausted";
  if (category === "verifiers") return "validation_budget_exhausted";
  return "hunt_budget_exhausted";
}

function spendCategory(
  ledger: SecurityAuditBudgetLedger,
  category: SecurityAuditSpendCategory,
  amount: number,
): SecurityAuditBudgetResult {
  requireInteger(amount, "amount", 1);
  const blocked = stateGateReason(ledger);
  if (blocked) return { ok: false, reason: blocked };

  const key = reserveKeyFor(category);
  const poolAvailable = key === null ? 0 : ledger.reserved[key];
  const fromPool = Math.min(amount, poolAvailable);
  const rest = amount - fromPool;
  if (rest > freeSecurityAuditUnits(ledger)) {
    return { ok: false, reason: exhaustionReason(category) };
  }

  const reserved: SecurityAuditBudgetReserves = { ...ledger.reserved };
  if (key !== null) reserved[key] = poolAvailable - fromPool;
  const spent: SecurityAuditBudgetSpent = {
    recon: ledger.spent.recon + (category === "recon" ? amount : 0),
    hunters: ledger.spent.hunters + (category === "hunters" ? amount : 0),
    critics: ledger.spent.critics + (category === "critics" ? amount : 0),
    verifiers: ledger.spent.verifiers + (category === "verifiers" ? amount : 0),
  };
  const next: SecurityAuditBudgetLedger = { ...ledger, reserved, spent };
  if (securityAuditBudgetOverLimit(next)) {
    // Defensa en profundidad: jamás publicar un ledger fuera del tope.
    throw new SecurityAuditBudgetConfigError("el gasto excedería maxInvocations");
  }
  return { ok: true, ledger: next };
}

/** Gasta llamadas de recon (primero la reserva baseline de 4). */
export function spendSecurityAuditRecon(
  ledger: SecurityAuditBudgetLedger,
  amount = 1,
): SecurityAuditBudgetResult {
  return spendCategory(ledger, "recon", amount);
}

/** Spend one hunter immediately before launch, never from validation reserves. */
export function spendSecurityAuditHunter(ledger: SecurityAuditBudgetLedger): SecurityAuditBudgetResult {
  return spendCategory(ledger, "hunters", 1);
}

/** Gasta críticos (primero la reserva de críticos). */
export function spendSecurityAuditCritic(
  ledger: SecurityAuditBudgetLedger,
  amount = 1,
): SecurityAuditBudgetResult {
  return spendCategory(ledger, "critics", amount);
}

/**
 * Gasta verificadores (primero la reserva de validación). Con
 * `validation_budget_exhausted` devuelve además los fingerprints sin validar:
 * no se reclasifican como `needs_validation` ni entran en `findings.json`.
 */
export function spendSecurityAuditVerifier(
  ledger: SecurityAuditBudgetLedger,
  input: { amount?: number; fingerprints?: readonly string[] } = {},
): SecurityAuditBudgetResult {
  const amount = input.amount ?? 1;
  const result = spendCategory(ledger, "verifiers", amount);
  if (!result.ok && input.fingerprints !== undefined && input.fingerprints.length > 0) {
    return { ...result, unvalidatedFingerprints: [...input.fingerprints] };
  }
  return result;
}

/**
 * Reserva el crítico de la ola y lanza hunters con el tope de financiación:
 * cada unidad lanzada debe caber junto con la verificación independiente de su
 * candidato en el excedente libre más la reserva de validación
 * (`standard`/`deep`); `quick` usa el excedente libre tal cual.
 *
 * - `quick`: exactamente una ola; una segunda se rechaza con
 *   `quick_profile_single_wave`.
 * - `standard`/`deep`: la ola 1 usa ya reservados; cada ola posterior debe
 *   reservar de nuevo su crítico post-ola o se rechaza con
 *   `budget_cannot_reserve_critics_and_validation`.
 * - Si hay unidades pendientes y NINGUNA es financiable (`launch === 0`), la
 *   ola se rechaza con `budget_cannot_reserve_critics_and_validation` y el
 *   ledger de entrada queda intacto (la reserva provisional del crítico no se
 *   filtra al llamante); el orquestador difiere las unidades con ese motivo.
 * - Los hunters SOLO se pagan del excedente libre (`spendCategory` con
 *   `key === null`); la reserva de validación financia verificación, jamás
 *   caza. Hipótesis del tope: como máximo UN candidato por unidad lanzada; los
 *   candidatos adicionales que los hunters descubran pueden agotar la fase 5 y
 *   eso se reporta como `validation_budget_exhausted`.
 * - La reserva de validación y el crítico final nunca se tocan.
 * - Caza solo tras completar las 4 llamadas baseline de recon.
 */
/** Already owed validation calls are not available to finance new hunters. */
export function fundedSecurityAuditHunterCount(ledger: SecurityAuditBudgetLedger, committedVerifiers = 0): number {
  if(!Number.isSafeInteger(committedVerifiers)||committedVerifiers<0) throw new SecurityAuditBudgetConfigError("invalid committed validation calls");
  const rawFree=Math.max(0,Math.floor(freeSecurityAuditUnits(ledger)));
  const perCandidate=validatorsPerCandidateFor(ledger.profile);
  if(perCandidate===1) return rawFree;
  return Math.max(0,Math.min(rawFree,Math.floor((rawFree+ledger.reserved.validation-committedVerifiers)/(1+perCandidate))));
}

export function planSecurityAuditHuntWave(
  ledger: SecurityAuditBudgetLedger,
  unitIds: readonly string[],
  committedVerifiers = 0,
  options?: {
    /**
     * Misión IX §2: continuación de UNA ola lógica entre segmentos de una MISMA
     * auditoría reanudada. Sin esta opción el perfil quick rechaza toda ola con
     * `wavesStarted >= 1` (una sola ola por ejecución); un run reanudado cuya
     * primera ola quedó interrumpida jamás podría continuar (las unidades se
     * diferían para siempre). Solo la activa el orquestador cuando el segmento
     * actual es una reanudación del mismo run; el límite por ejecución
     * (`wavesRun >= 1` en phaseTwoHunting) y el presupuesto total persistido se
     * siguen aplicando, así que no amplía ni el gasto ni la ventana.
     */
    allowQuickWaveContinuation?: boolean;
  },
): SecurityAuditWaveResult {
  if (!Array.isArray(unitIds) || unitIds.some((id) => typeof id !== "string" || id.length === 0)) {
    throw new SecurityAuditBudgetConfigError("unitIds debe ser una lista de strings no vacíos");
  }
  const blocked = stateGateReason(ledger);
  if (blocked) return { ok: false, reason: blocked, unitIds };
  if (ledger.reserved.recon > 0) {
    return { ok: false, reason: "reconnaissance_not_completed", unitIds };
  }
  if (ledger.profile === "quick" && ledger.wavesStarted >= 1 && options?.allowQuickWaveContinuation !== true) {
    return { ok: false, reason: "quick_profile_single_wave", unitIds };
  }

  let reserved: SecurityAuditBudgetReserves = { ...ledger.reserved };
  if (ledger.wavesStarted >= 1) {
    // Ola posterior en standard/deep: reservar ANTES su crítico post-ola.
    if (freeSecurityAuditUnits(ledger) < 1) {
      return { ok: false, reason: "budget_cannot_reserve_critics_and_validation", unitIds };
    }
    reserved = { ...reserved, critics: reserved.critics + 1 };
  }
  const provisional: SecurityAuditBudgetLedger = { ...ledger, reserved };
  // Financiación de la ola: cazar `h` unidades compromete hasta `h` candidatos,
  // cada uno con `perCandidate` verificadores (fase 3 + fase 5 en
  // standard/deep). Esos verificadores pueden salir de la reserva de
  // validación, por eso se suma `provisional.reserved.validation` al excedente
  // libre antes de dividir entre `1 + perCandidate` (1 hunter + `perCandidate`
  // verificadores por unidad). Así el coste agregado
  // `h * (1 + perCandidate)` cabe siempre en `rawFree + validation` y la fase 5
  // no se queda sin presupuesto. En `quick` las fases 3 y 5 están fusionadas (1
  // verificador por candidato ya cubierto) y se conserva el comportamiento
  // previo: cazar todo el excedente libre. Con `maxInvocations === null`
  // `rawFree` es Infinity y el cociente también, así que se lanza todo sin NaN.
  const launch = Math.min(unitIds.length, fundedSecurityAuditHunterCount(provisional, committedVerifiers));
  if (unitIds.length > 0 && launch === 0) {
    // Ninguna unidad es financiable: rechazo seguro con el motivo oficial y el
    // ledger de entrada intacto (el `provisional` local —con el crítico
    // post-ola aún sin consumir— no se filtra al llamante). Con `unitIds`
    // vacío la ola puede seguir aprobando 0 (no hay nada que diferir).
    return { ok: false, reason: "budget_cannot_reserve_critics_and_validation", unitIds };
  }
  const deferred: SecurityAuditDeferredUnit[] = unitIds
    .slice(launch)
    .map((unitId) => ({ unitId, reason: "hunt_budget_exhausted" as const }));

  const spent: SecurityAuditBudgetSpent = {
    ...provisional.spent,
    hunters: provisional.spent.hunters + launch,
  };
  // Acumulación deduplicada por `unitId`: se conserva el orden de primera
  // aparición y la razón más reciente (un `Map` mantiene la posición de la
  // primera inserción aunque se sobrescriba el valor).
  const deferredById = new Map<string, SecurityAuditDeferredReason>();
  for (const entry of provisional.deferredUnits) deferredById.set(entry.unitId, entry.reason);
  for (const entry of deferred) deferredById.set(entry.unitId, entry.reason);
  const next: SecurityAuditBudgetLedger = {
    ...provisional,
    spent,
    // Solo las unidades LANZADAS dejan de estar pendientes; las diferidas se
    // registran en `deferredUnits` y el orquestador las marca en el ledger de
    // cobertura. Decrementar por toda la ola inflaba el hueco aparente.
    pendingUnits: Math.max(0, provisional.pendingUnits - launch),
    wavesStarted: provisional.wavesStarted + 1,
    deferredUnits: [...deferredById].map(([unitId, reason]) => ({ unitId, reason })),
  };
  if (securityAuditBudgetOverLimit(next)) {
    throw new SecurityAuditBudgetConfigError("el gasto excedería maxInvocations");
  }
  return {
    ok: true,
    ledger: next,
    wave: next.wavesStarted,
    launched: launch,
    deferred,
  };
}

/**
 * Devuelve caza reservada por una ola que nunca llegó a invocarse (p. ej.
 * vencimiento del presupuesto de duración entre invocaciones de la ola): el
 * gasto publicado debe reflejar SOLO invocaciones realmente lanzadas. Es una
 * corrección pura decreciente: devolver jamás puede exceder `maxInvocations`.
 */
export function refundSecurityAuditHunters(
  ledger: SecurityAuditBudgetLedger,
  amount: number,
): SecurityAuditBudgetLedger {
  requireInteger(amount, "amount", 0);
  if (amount === 0 || ledger.spent.hunters === 0) return ledger;
  const hunters = Math.max(0, ledger.spent.hunters - amount);
  return { ...ledger, spent: { ...ledger.spent, hunters } };
}

/**
 * Slots simultáneos disponibles ahora mismo para una categoría: nunca supera
 * `maxConcurrency` ni lo que la reserva + saldo permite gastar en esa
 * categoría. Devuelve 0 si el run está cancelado o expirado.
 */
export function availableSecurityAuditParallelism(
  ledger: SecurityAuditBudgetLedger,
  category: SecurityAuditSpendCategory,
): number {
  if (ledger.state !== "active") return 0;
  const key = reserveKeyFor(category);
  const pool = key === null ? 0 : ledger.reserved[key];
  const spendable = freeSecurityAuditUnits(ledger) + pool;
  return Math.min(ledger.maxConcurrency, Math.max(0, Math.floor(spendable)));
}

/** Cancela el run (los gastos quedan bloqueados hasta `resume`). */
export function cancelSecurityAuditBudget(ledger: SecurityAuditBudgetLedger): SecurityAuditBudgetLedger {
  if (ledger.state === "expired") return ledger;
  return { ...ledger, state: "cancelled" };
}

/** Reanuda un run cancelado; un run expirado por duración no se reanuda. */
export function resumeSecurityAuditBudget(ledger: SecurityAuditBudgetLedger): SecurityAuditBudgetResult {
  if (ledger.state === "expired") return { ok: false, reason: "max_duration_exhausted" };
  if (ledger.state === "cancelled") return { ok: true, ledger: { ...ledger, state: "active" } };
  return { ok: true, ledger };
}

/** Marca expirado si el tiempo transcurrido supera `maxDurationMs`. */
export function tickSecurityAuditBudget(
  ledger: SecurityAuditBudgetLedger,
  elapsedMs: number,
): SecurityAuditBudgetLedger {
  if (typeof elapsedMs !== "number" || Number.isNaN(elapsedMs) || elapsedMs < 0) {
    throw new SecurityAuditBudgetConfigError("elapsedMs debe ser un número >= 0");
  }
  if (ledger.state === "active" && elapsedMs > ledger.maxDurationMs) {
    return { ...ledger, state: "expired" };
  }
  return ledger;
}

export interface SecurityAuditBudgetEvidence {
  profile: SecurityAuditProfile;
  state: SecurityAuditBudgetState;
  maxInvocations: number | null;
  maxConcurrency: number;
  maxDurationMs: number;
  reserved: SecurityAuditBudgetReserves;
  spent: SecurityAuditBudgetSpent;
  /** `null` cuando no hay tope de invocaciones. */
  free: number | null;
  pendingUnits: number;
  wavesStarted: number;
  deferredUnits: readonly SecurityAuditDeferredUnit[];
  unvalidatedFingerprints: readonly string[];
  concurrency: Record<SecurityAuditSpendCategory, number>;
}

/** Evidencia pura de reservas, gastos, unidades pendientes y concurrencia. */
export function securityAuditBudgetEvidence(
  ledger: SecurityAuditBudgetLedger,
): SecurityAuditBudgetEvidence {
  const free = freeSecurityAuditUnits(ledger);
  return {
    profile: ledger.profile,
    state: ledger.state,
    maxInvocations: ledger.maxInvocations,
    maxConcurrency: ledger.maxConcurrency,
    maxDurationMs: ledger.maxDurationMs,
    reserved: { ...ledger.reserved },
    spent: { ...ledger.spent },
    free: Number.isFinite(free) ? free : null,
    pendingUnits: ledger.pendingUnits,
    wavesStarted: ledger.wavesStarted,
    deferredUnits: [...ledger.deferredUnits],
    unvalidatedFingerprints: [...ledger.unvalidatedFingerprints],
    concurrency: {
      recon: availableSecurityAuditParallelism(ledger, "recon"),
      hunters: availableSecurityAuditParallelism(ledger, "hunters"),
      critics: availableSecurityAuditParallelism(ledger, "critics"),
      verifiers: availableSecurityAuditParallelism(ledger, "verifiers"),
    },
  };
}
