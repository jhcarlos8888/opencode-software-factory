import {DatabaseSync} from "node:sqlite";
import {planProviderAvailability} from "../../control-center/src/api/adaptive-optimization.js";
import type {
  ProviderAvailabilityPlan,
  ProviderAvailabilityStatus,
  ProviderQuotaObservation
} from "../../control-center/src/api/adaptive-optimization.js";

// Colector de disponibilidad de proveedores (fase A, SOLO LECTURA).
//
// Lee el estado FAMR real de la base SQLite en `dbPath` con una conexión
// readOnly que SIEMPRE se cierra; jamás escribe, migra ni modifica tablas.
// Sin red y sin variables de entorno para decidir disponibilidad: la única
// fuente es la BD entregada. Cualquier error de BD se degrada a observaciones
// vacías con un `error` informativo; este módulo nunca lanza por la BD.
//
// Catálogo ≠ cuota: un proveedor habilitado y conectado NO implica cuota
// conocida; la cuota solo se declara `known` con evidencia explícita de la
// fila de modelo. El planificador consultivo (planProviderAvailability) es
// quien interpreta las observaciones; aquí solo se recogen con fidelidad.

export interface CollectedProviderObservations {
  observations: ProviderQuotaObservation[];
  error?: string;
}

export interface DelegationAvailabilityEvaluation {
  /** true SOLO cuando el proveedor requerido está verificado disponible (plan `allow`). */
  enabled: boolean;
  /** Veto fail-closed: SOLO con estado explícito cooldown/exhausted del requerido. */
  veto: boolean;
  plan: ProviderAvailabilityPlan | null;
  requiredProviderId: string;
  requiredStatus: ProviderAvailabilityStatus | "missing";
  observationsCount: number;
  reason: string;
  note: string;
}

const CONSULTIVE_NOTE =
  "Plan consultivo de disponibilidad sobre FAMR (sin segundo router): unknown nunca bloquea; " +
  "solo hay veto fail-closed con estado explícito cooldown/exhausted del proveedor requerido; " +
  "el plan nunca conmuta proveedores automáticamente.";

interface ModelRow {
  exact_id: unknown;
  quota_kind: unknown;
  quota_json: unknown;
  cooldown_until: unknown;
  status: unknown;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** Cuota declarada conocida SOLO con remaining numérico finito en quota_json. */
function parseKnownQuota(quotaJson: unknown): ProviderQuotaObservation["quota"] {
  if (typeof quotaJson !== "string" || !quotaJson.trim()) return {known: false};
  let parsed: unknown;
  try {
    parsed = JSON.parse(quotaJson);
  } catch {
    return {known: false};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {known: false};
  const record = parsed as Record<string, unknown>;
  const remaining = record.remaining;
  if (typeof remaining !== "number" || !Number.isFinite(remaining)) return {known: false};
  const resetRaw = typeof record.resetAt === "string" ? record.resetAt
    : typeof record.reset_at === "string" ? record.reset_at : null;
  return {
    known: true,
    remaining,
    limit: typeof record.limit === "number" && Number.isFinite(record.limit) ? record.limit : null,
    resetAt: resetRaw
  };
}

/** Cooldown no vencido: máximo timestamp futuro válido, tal cual; si hay un
 * valor no vacío ininterpretable se incluye tal cual (el planificador lo
 * marcará unknown; nunca se inventa otro). */
function resolveCooldownUntil(candidates: string[], atMs: number): string | null {
  const future: Array<{value: string; ms: number}> = [];
  const uninterpretable: string[] = [];
  for (const candidate of candidates) {
    const parsed = Date.parse(candidate);
    if (!Number.isFinite(parsed)) {
      if (candidate.trim()) uninterpretable.push(candidate);
      continue;
    }
    if (Number.isFinite(atMs) && parsed > atMs) future.push({value: candidate, ms: parsed});
  }
  if (future.length) {
    return future.reduce((best, item) => (item.ms > best.ms ? item : best)).value;
  }
  return uninterpretable.length ? uninterpretable[0]! : null;
}

function authorizedModelByProvider(authorizedModels: readonly string[] | undefined): {
  byProvider: Map<string, string[]>;
  all: Set<string> | null;
} {
  if (!authorizedModels) return {byProvider: new Map(), all: null};
  const byProvider = new Map<string, string[]>();
  const all = new Set<string>();
  for (const model of authorizedModels) {
    const id = nonEmptyString(model);
    if (!id) continue;
    const provider = id.split("/")[0] ?? "";
    if (!provider) continue;
    all.add(id);
    const list = byProvider.get(provider) ?? [];
    if (!list.includes(id)) list.push(id);
    byProvider.set(provider, list);
  }
  return {byProvider, all};
}

/**
 * Recoge UNA observación por proveedor (en orden, sin duplicados) leyendo la
 * BD readOnly. Fail-closed: si `router_providers` o `router_models` no existen
 * o fallan, devuelve observaciones vacías con `error`; la ausencia de la tabla
 * de cooldowns degrada solo esa parte.
 */
export function collectProviderObservations(input: {
  dbPath: string;
  providerIds: readonly string[];
  authorizedModels?: readonly string[];
  exactModels?: Record<string, string>;
  at?: string;
}): CollectedProviderObservations {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(input.dbPath, {readOnly: true});
  } catch (error) {
    return {observations: [], error: "apertura_bd_fail_closed: " + errorMessage(error)};
  }
  try {
    const at = input.at ?? new Date().toISOString();
    const atMs = Date.parse(at);

    let providerRows: Map<string, {enabled: unknown; connection_ref: unknown}>;
    try {
      const rows = db.prepare(
        "SELECT provider_id, enabled, connection_ref FROM router_providers"
      ).all() as Array<{provider_id: unknown; enabled: unknown; connection_ref: unknown}>;
      providerRows = new Map();
      for (const row of rows) {
        const id = nonEmptyString(row.provider_id);
        if (id && !providerRows.has(id)) providerRows.set(id, row);
      }
    } catch (error) {
      return {observations: [], error: "router_providers_fail_closed: " + errorMessage(error)};
    }

    let modelsReachable: boolean;
    try {
      db.prepare(
        "SELECT exact_id, quota_kind, quota_json, cooldown_until, status FROM router_models LIMIT 1"
      ).get();
      modelsReachable = true;
    } catch (error) {
      return {observations: [], error: "router_models_fail_closed: " + errorMessage(error)};
    }
    void modelsReachable;

    let providerCooldowns: Map<string, string[]>;
    try {
      const rows = db.prepare(
        "SELECT provider_id, cooldown_until FROM router_provider_cooldowns"
      ).all() as Array<{provider_id: unknown; cooldown_until: unknown}>;
      providerCooldowns = new Map();
      for (const row of rows) {
        const id = nonEmptyString(row.provider_id);
        const until = nonEmptyString(row.cooldown_until);
        if (!id) continue;
        const list = providerCooldowns.get(id) ?? [];
        if (until && !list.includes(until)) list.push(until);
        providerCooldowns.set(id, list);
      }
    } catch {
      // Tabla de cooldowns ausente: solo degrada esa parte (sin cooldown).
      providerCooldowns = new Map();
    }

    const authorized = authorizedModelByProvider(input.authorizedModels);
    // exactModels efectivo: un pin EXPLÍCITO de input.exactModels manda (p. ej.
    // el modelo REQUERIDO fijado por evaluateDelegationProviderAvailability);
    // la derivación de authorizedModels solo rellena proveedores sin pin
    // (primer modelo autorizado por proveedor).
    const exactModels: Record<string, string> = {};
    if (input.exactModels) {
      for (const [provider, model] of Object.entries(input.exactModels)) {
        const id = nonEmptyString(model);
        if (provider && id) exactModels[provider] = id;
      }
    }
    if (authorized.all) {
      for (const [provider, models] of authorized.byProvider) {
        if (exactModels[provider] !== undefined) continue;
        const first = models[0];
        if (first) exactModels[provider] = first;
      }
    }

    const observations: ProviderQuotaObservation[] = [];
    const seen = new Set<string>();
    for (const rawProviderId of input.providerIds) {
      const providerId = nonEmptyString(rawProviderId);
      if (!providerId || seen.has(providerId)) continue;
      seen.add(providerId);

      const providerRow = providerRows.get(providerId);
      const available =
        !!providerRow &&
        providerRow.enabled === 1 &&
        typeof providerRow.connection_ref === "string" &&
        providerRow.connection_ref.trim() !== "";

      // Filas de modelo seleccionadas: solo las del proveedor; un pin
      // explícito (el modelo requerido) se evalúa AUNQUE no figure en la
      // lista de autorizados (el filtro de autorizados se aplica al resto);
      // con exact_id fijado, solo esa fila. Sin filas ⇒ cuota desconocida
      // (jamás se fabrica cuota).
      let selected: ModelRow[] = [];
      try {
        const all = db.prepare(
          "SELECT exact_id, quota_kind, quota_json, cooldown_until, status FROM router_models WHERE provider_id=?"
        ).all(providerId) as Array<ModelRow>;
        selected = all.filter((row) => {
          const exactId = nonEmptyString(row.exact_id);
          if (!exactId) return false;
          const pinned = exactModels[providerId];
          if (pinned !== undefined && exactId === pinned) return true;
          if (authorized.all && !authorized.all.has(exactId)) return false;
          return pinned === undefined || exactId === pinned;
        });
      } catch {
        selected = [];
      }

      const disabled = selected.some((row) => nonEmptyString(row.status) === "disabled");

      let quota: ProviderQuotaObservation["quota"] = {known: false};
      let errorKind: string | null = null;
      if (selected.length) {
        const exhausted = selected.some((row) => nonEmptyString(row.quota_kind) === "exhausted");
        if (exhausted) {
          // Cuota agotada declarada: errorKind explícito, SIN remaining fabricado.
          errorKind = "quota-exhausted";
        } else if (selected.every((row) => nonEmptyString(row.quota_kind) === "known")) {
          const parsed = selected.map((row) => parseKnownQuota(row.quota_json));
          if (parsed.every((q) => q?.known === true && typeof q.remaining === "number" && Number.isFinite(q.remaining))) {
            const min = parsed.reduce((best, item) => ((item!.remaining as number) < (best!.remaining as number) ? item : best))!;
            quota = min;
          }
        }
      }

      const cooldownCandidates: string[] = [];
      for (const row of selected) {
        const until = nonEmptyString(row.cooldown_until);
        if (until && !cooldownCandidates.includes(until)) cooldownCandidates.push(until);
      }
      for (const until of providerCooldowns.get(providerId) ?? []) {
        if (!cooldownCandidates.includes(until)) cooldownCandidates.push(until);
      }

      const observation: ProviderQuotaObservation = {
        providerId,
        available,
        cooldownUntil: resolveCooldownUntil(cooldownCandidates, atMs),
        quota,
        errorKind
      };
      if (disabled) observation.available = false;
      observations.push(observation);
    }
    return {observations};
  } catch (error) {
    return {observations: [], error: "bd_fail_closed: " + errorMessage(error)};
  } finally {
    try {
      db.close();
    } catch {
      // Cierre best-effort; nunca lanza.
    }
  }
}

/**
 * Evaluación consultiva de disponibilidad para la delegación a un modelo
 * requerido. `veto` SOLO con estado explícito cooldown/exhausted del
 * proveedor requerido; `unknown`, `available` u otro estado jamás veta y
 * jamás conmuta proveedores (el plan puede decir switch/blocked por unknown,
 * pero aquí es solo consultivo). Nunca lanza: con entradas inválidas o plan
 * imposible devuelve una evaluación con `plan: null` y `veto: false`.
 */
export function evaluateDelegationProviderAvailability(input: {
  dbPath: string;
  requiredModel: string;
  authorizedModels?: readonly string[];
  preferredAlternatives?: readonly string[];
  exactModels?: Record<string, string>;
  now?: string;
}): DelegationAvailabilityEvaluation {
  const now = input.now ?? new Date().toISOString();
  const requiredProviderId =
    typeof input.requiredModel === "string" ? (input.requiredModel.split("/")[0] ?? "") : "";
  if (!requiredProviderId.trim()) {
    return {
      enabled: false,
      veto: false,
      plan: null,
      requiredProviderId: "",
      requiredStatus: "missing",
      observationsCount: 0,
      reason:
        "modelo_requerido_invalido: requiredModel debe tener la forma '<proveedor>/<modelo>' con proveedor no vacío; sin evaluación (no bloquea).",
      note: CONSULTIVE_NOTE
    };
  }

  const authorizedModels = Array.isArray(input.authorizedModels)
    ? input.authorizedModels.filter((model): model is string => typeof model === "string" && !!model.trim())
    : undefined;
  const alternatives: string[] = [];
  const exactModels: Record<string, string> = {};
  if (authorizedModels) {
    // Alternativas SOLO de proveedores derivados de los modelos autorizados,
    // en orden, distintos del requerido y únicos; para cada proveedor se toma
    // su primer modelo autorizado. El proveedor requerido se ancla a SU modelo
    // requerido: la evaluación debe juzgar exactamente el modelo a delegar.
    const seenProvider = new Set<string>();
    for (const model of authorizedModels) {
      const provider = model.split("/")[0] ?? "";
      if (!provider) continue;
      if (!seenProvider.has(provider)) {
        seenProvider.add(provider);
        if (provider !== requiredProviderId) {
          exactModels[provider] = model;
          alternatives.push(provider);
        }
      }
    }
    // Si el proveedor requerido no apareciera en authorizedModels, el ancla
    // igualmente juzga el modelo requerido exacto.
    exactModels[requiredProviderId] = input.requiredModel;
  } else {
    // Sin authorizedModels: exactModels ancla el requerido a su modelo exacto.
    exactModels[requiredProviderId] = input.requiredModel;
  }

  const collected = collectProviderObservations({
    dbPath: input.dbPath,
    providerIds: [requiredProviderId, ...alternatives],
    authorizedModels,
    exactModels,
    at: now
  });

  let plan: ProviderAvailabilityPlan | null = null;
  let planError: string | null = null;
  try {
    plan = planProviderAvailability({
      requiredProviderId,
      now,
      observations: collected.observations,
      preferredAlternatives: alternatives
    });
  } catch (error) {
    // now inválido u otra inconsistencia: consultivo, sin bloquear.
    planError = errorMessage(error);
  }

  const requiredEvaluation = plan?.evaluatedProviders.find((item) => item.providerId === requiredProviderId);
  const requiredStatus: ProviderAvailabilityStatus | "missing" = requiredEvaluation
    ? requiredEvaluation.status
    : "missing";
  const veto = requiredStatus === "cooldown" || requiredStatus === "exhausted";
  const enabled = plan !== null && requiredStatus === "available" && plan.decision === "allow";
  const requiredReason = requiredEvaluation ? " (" + requiredEvaluation.reason + ")" : "";
  const reason = veto
    ? "veto_fail_closed: proveedor requerido " + requiredProviderId + " en estado " + requiredStatus +
      requiredReason + "; no se autoriza la delegación hasta que el estado observado cambie."
    : "consultivo: decisión del plan " + (plan ? plan.decision : "no_calculada") +
      (planError ? " (error consultivo: " + planError + ")" : "") +
      "; estado del proveedor requerido " + requiredProviderId + ": " + requiredStatus + requiredReason +
      "; unknown no bloquea ni conmuta automáticamente.";
  return {
    enabled,
    veto,
    plan,
    requiredProviderId,
    requiredStatus,
    observationsCount: collected.observations.length,
    reason,
    note: CONSULTIVE_NOTE
  };
}
