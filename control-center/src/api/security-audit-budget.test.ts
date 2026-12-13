import assert from "node:assert/strict";
import test from "node:test";
import {
  availableSecurityAuditParallelism,
  cancelSecurityAuditBudget,
  createSecurityAuditBudget,
  criticReserveFor,
  freeSecurityAuditUnits,
  fundedSecurityAuditHunterCount,
  minimumSecurityAuditBudget,
  planSecurityAuditHuntWave,
  refundSecurityAuditHunters,
  resumeSecurityAuditBudget,
  securityAuditBudgetEvidence,
  securityAuditBudgetOverLimit,
  setSecurityAuditValidationReserve,
  spendSecurityAuditCritic,
  spendSecurityAuditHunter,
  spendSecurityAuditRecon,
  spendSecurityAuditVerifier,
  tickSecurityAuditBudget,
  validatorsPerCandidateFor,
  SecurityAuditBudgetConfigError,
  type SecurityAuditWaveResult,
} from "./security-audit-budget.js";
import { verificationStrategyFor } from "./security-audit-contracts.js";

function ledgerFor(profile: "quick" | "standard" | "deep", maxInvocations: number, pendingUnits = 0) {
  const created = createSecurityAuditBudget({
    profile,
    maxInvocations,
    maxConcurrency: 2,
    maxDurationMs: 60_000,
    pendingUnits,
  });
  assert.equal(created.ok, true, "el presupuesto mínimo debe ser aceptado");
  if (!created.ok) throw new Error("unreachable");
  return created.ledger;
}

/**
 * Simulación de solvencia REAL de una ola. Sustituye a la antigua aserción
 * `launched + perCandidate*launched <= rawFree + reserved.validation`, que era
 * tautológica: se deducía de la propia fórmula del tope sin ejecutar el flujo.
 * Reproduce el flujo real del orquestador contra el ledger devuelto por la ola:
 * (a) los hunters se cobran de verdad (la reserva atómica se devuelve antes,
 *     igual que hace `planHunterWave`) y cada gasto es `ok`;
 * (b) los candidatos descubiertos (≤ 1 por unidad lanzada) crecen la reserva a
 *     `perCandidate*launched` verificadores y con ella la ola ya no lanza nada;
 * (c) los `perCandidate*launched` verificadores se pagan todos, `ok`;
 * (d) el ledger final sigue bajo el tope.
 */
function assertWaveSolvency(wave: Extract<SecurityAuditWaveResult, { ok: true }>): void {
  const perCandidate = validatorsPerCandidateFor(wave.ledger.profile);
  // (a) Devolver la reserva atómica y cobrar cada hunter al lanzar.
  let running = refundSecurityAuditHunters(wave.ledger, wave.launched);
  for (let index = 0; index < wave.launched; index += 1) {
    const hunter = spendSecurityAuditHunter(running);
    assert.equal(hunter.ok, true, `hunter ${index + 1} se paga del excedente libre`);
    if (!hunter.ok) throw new Error("unreachable");
    running = hunter.ledger;
  }
  assert.equal(running.spent.hunters, wave.launched);
  // (b) La reserva cubre los verificadores de los candidatos lanzados y con
  // ella la caza se agota: sin excedente libre no se lanza nada (jamás por
  // encima del tope).
  const grown = setSecurityAuditValidationReserve(running, perCandidate * wave.launched);
  assert.equal(grown.shortfall, 0, "la reserva alcanza los verificadores de los candidatos");
  const noLaunch = planSecurityAuditHuntWave(grown.ledger, ["unit-extra"]);
  assert.equal(noLaunch.ok, false, "con la reserva completa no se lanza ningún hunter");
  if (!noLaunch.ok) {
    assert.equal(noLaunch.reason, "budget_cannot_reserve_critics_and_validation");
  }
  // (c) Los verificadores de todos los candidatos se pagan (reserva primero).
  let verifying = grown.ledger;
  for (let index = 0; index < perCandidate * wave.launched; index += 1) {
    const verifier = spendSecurityAuditVerifier(verifying);
    assert.equal(verifier.ok, true, `verificador ${index + 1} se paga`);
    if (!verifier.ok) throw new Error("unreachable");
    verifying = verifier.ledger;
  }
  // (d) Nunca se supera el tope.
  assert.equal(securityAuditBudgetOverLimit(verifying), false);
}

test("official minimums are 6 for quick and 7 for standard/deep", () => {
  assert.equal(criticReserveFor("quick"), 1);
  assert.equal(criticReserveFor("standard"), 2);
  assert.equal(criticReserveFor("deep"), 2);
  assert.equal(minimumSecurityAuditBudget("quick"), 6);
  assert.equal(minimumSecurityAuditBudget("standard"), 7);
  assert.equal(minimumSecurityAuditBudget("deep"), 7);

  for (const profile of ["standard", "deep"] as const) {
    assert.equal(createSecurityAuditBudget({
      profile, maxInvocations: 6, maxConcurrency: 1, maxDurationMs: 1000,
    }).ok, false);
    const accepted = createSecurityAuditBudget({
      profile, maxInvocations: 7, maxConcurrency: 1, maxDurationMs: 1000,
    });
    assert.equal(accepted.ok, true, `${profile} debe aceptar 7`);
  }
  const quickSix = createSecurityAuditBudget({
    profile: "quick", maxInvocations: 6, maxConcurrency: 1, maxDurationMs: 1000,
  });
  assert.equal(quickSix.ok, true);
  const tooSmall = createSecurityAuditBudget({
    profile: "quick", maxInvocations: 5, maxConcurrency: 1, maxDurationMs: 1000,
  });
  assert.deepEqual(tooSmall, {
    ok: false,
    reason: "budget_cannot_fund_reconnaissance_and_reserves",
  });
});

test("reserve gate rejects budgets that cannot fund recon and reserves", () => {
  // 4 recon + 2 críticos + 6 verificadores esperados no caben en 10.
  const cannotReserve = createSecurityAuditBudget({
    profile: "standard",
    maxInvocations: 10,
    maxConcurrency: 1,
    maxDurationMs: 1000,
    expectedCandidates: 3,
  });
  assert.deepEqual(cannotReserve, {
    ok: false,
    reason: "budget_cannot_fund_reconnaissance_and_reserves",
  });

  // Con duda se reserva el 30% del balance tras los críticos.
  const inDoubt = createSecurityAuditBudget({
    profile: "standard",
    maxInvocations: 20,
    maxConcurrency: 1,
    maxDurationMs: 1000,
    inDoubt: true,
  });
  assert.equal(inDoubt.ok, true);
  if (inDoubt.ok) {
    // balance = 20 - 4 - 2 = 14 → ceil(14 * 0.3) = 5
    assert.deepEqual(inDoubt.ledger.reserved, { recon: 4, critics: 2, validation: 5 });
    assert.equal(freeSecurityAuditUnits(inDoubt.ledger), 9);
  }
});

test("reserves exist before any hunter and evidence is inspectable", () => {
  const ledger = ledgerFor("standard", 20, 4);
  assert.deepEqual(ledger.reserved, { recon: 4, critics: 2, validation: 1 });
  assert.deepEqual(ledger.spent, { recon: 0, hunters: 0, critics: 0, verifiers: 0 });
  assert.equal(ledger.pendingUnits, 4);
  assert.equal(securityAuditBudgetOverLimit(ledger), false);

  const evidence = securityAuditBudgetEvidence(ledger);
  assert.equal(evidence.free, 13);
  assert.equal(evidence.pendingUnits, 4);
  assert.equal(evidence.wavesStarted, 0);
  assert.equal(evidence.concurrency.hunters, 2);
  assert.ok(evidence.concurrency.recon <= evidence.maxConcurrency);
  assert.deepEqual(evidence.deferredUnits, []);
});

test("hunters cannot start before the four baseline reconnaissance calls", () => {
  const ledger = ledgerFor("standard", 20);
  const blocked = planSecurityAuditHuntWave(ledger, ["unit-1", "unit-2"]);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.reason, "reconnaissance_not_completed");

  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (afterRecon.ok) {
    assert.deepEqual(afterRecon.ledger.reserved.recon, 0);
    assert.equal(afterRecon.ledger.spent.recon, 4);
    const wave = planSecurityAuditHuntWave(
      afterRecon.ledger,
      ["unit-1", "unit-2", "unit-3", "unit-4", "unit-5"],
    );
    assert.equal(wave.ok, true);
    if (wave.ok) {
      // Contrato de financiación: rawFree = 20 - 4 - (2 + 1) = 13 y con la
      // reserva de validación (1) caben floor((13 + 1) / 3) = 4 parejas
      // hunter + verificadores; la 5ª unidad se difiere con el motivo oficial.
      assert.equal(wave.launched, 4);
      assert.equal(wave.wave, 1);
      assert.deepEqual(
        wave.deferred.map((entry) => [entry.unitId, entry.reason]),
        [["unit-5", "hunt_budget_exhausted"]],
      );
      // Las reservas de críticos y validación siguen intactas.
      assert.deepEqual(wave.ledger.reserved, { recon: 0, critics: 2, validation: 1 });
      assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
      assert.equal(wave.ledger.pendingUnits, 0);
    }
  }
});

test("quick runs exactly one hunter wave with one reserved critic", () => {
  const ledger = ledgerFor("quick", 12);
  assert.equal(criticReserveFor("quick"), 1);
  assert.deepEqual(ledger.reserved, { recon: 4, critics: 1, validation: 1 });

  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");

  const first = planSecurityAuditHuntWave(afterRecon.ledger, ["a", "b", "c"]);
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.wave, 1);
    assert.equal(first.launched, 3);
    assert.deepEqual(first.ledger.reserved, { recon: 0, critics: 1, validation: 1 });
    const second = planSecurityAuditHuntWave(first.ledger, ["d"]);
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.reason, "quick_profile_single_wave");
      assert.deepEqual(second.unitIds, ["d"]);
    }
    // Misión IX §2: la continuación explícita (solo reanudación del mismo run)
    // permite continuar la ola lógica dentro del TOTAL persistido, sin
    // ampliarlo; sin la opción sigue rechazando (invariante anterior).
    const continuation = planSecurityAuditHuntWave(first.ledger, ["d"], 0, {
      allowQuickWaveContinuation: true,
    });
    assert.equal(continuation.ok, true);
    if (continuation.ok) assert.equal(continuation.launched, 1);
  }
});

test("a later wave that cannot finance a hunter rejects and keeps the post-wave critic", () => {
  const ledger = ledgerFor("standard", 10);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");

  const first = planSecurityAuditHuntWave(afterRecon.ledger, ["u1", "u2", "u3"]);
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error("ola 1 debía lanzarse");
  // Contrato de financiación: rawFree = 10 - 4 - (2 + 1) = 3 y con la reserva
  // de validación (1) caben floor((3 + 1) / 3) = 1 pareja hunter + verificadores.
  assert.equal(first.launched, 1);
  assert.deepEqual(
    first.deferred.map((entry) => [entry.unitId, entry.reason]),
    [
      ["u2", "hunt_budget_exhausted"],
      ["u3", "hunt_budget_exhausted"],
    ],
  );
  assert.deepEqual(first.ledger.reserved, { recon: 0, critics: 2, validation: 1 });

  const critic = spendSecurityAuditCritic(first.ledger, 1);
  assert.equal(critic.ok, true);
  if (!critic.ok) throw new Error("crítico post-ola disponible");
  // Queda el crítico final limpio reservado.
  assert.equal(critic.ledger.reserved.critics, 1);

  // La ola 2: free = 10 - (4+1) - (2+1+1) = 1, provisional free = 1 y
  // floor((1 + 1) / 3) = 0, así que NINGUNA unidad es financiable. Con el
  // contrato nuevo la ola se RECHAZA con el motivo oficial y el ledger de
  // entrada queda intacto: el crítico post-ola provisional NO se consume
  // (antes la ola aprobaba `launched: 0` y reservaba el crítico igualmente).
  const second = planSecurityAuditHuntWave(critic.ledger, ["u4", "u5"]);
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.reason, "budget_cannot_reserve_critics_and_validation");
    assert.deepEqual(second.unitIds, ["u4", "u5"]);
  }
  // El ledger de entrada no muta: reservas, gasto, olas y pendientes intactos.
  assert.deepEqual(critic.ledger.reserved, { recon: 0, critics: 1, validation: 1 });
  assert.deepEqual(critic.ledger.spent, { recon: 4, hunters: 1, critics: 1, verifiers: 0 });
  assert.equal(critic.ledger.wavesStarted, 1);
  assert.equal(critic.ledger.pendingUnits, 0);
  assert.equal(securityAuditBudgetOverLimit(critic.ledger), false);
});

test("hunter allowance spend defers the rest instead of exceeding the max", () => {
  const ledger = ledgerFor("standard", 10, 6);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");

  const wave = planSecurityAuditHuntWave(afterRecon.ledger, ["u1", "u2", "u3", "u4", "u5", "u6"]);
  assert.equal(wave.ok, true);
  if (wave.ok) {
    // Contrato de financiación: rawFree = 10 - 4 - (2 + 1) = 3 y con la reserva
    // de validación (1) caben floor((3 + 1) / 3) = 1 pareja hunter +
    // verificadores; el resto se difiere con el motivo oficial.
    assert.equal(wave.launched, 1);
    assert.deepEqual(
      wave.deferred.map((entry) => [entry.unitId, entry.reason]),
      [
        ["u2", "hunt_budget_exhausted"],
        ["u3", "hunt_budget_exhausted"],
        ["u4", "hunt_budget_exhausted"],
        ["u5", "hunt_budget_exhausted"],
        ["u6", "hunt_budget_exhausted"],
      ],
    );
    assert.equal(wave.ledger.spent.hunters, 1);
    // Solo la unidad lanzada deja de estar pendiente; las 5 diferidas se
    // registran en `deferredUnits` (contrato nuevo de `pendingUnits`).
    assert.equal(wave.ledger.pendingUnits, 5);
    assert.equal(wave.ledger.deferredUnits.length, 5);
    assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
    // free = 10 - 4 - 1 - (2 + 1) = 2: queda margen para reservar el crítico
    // post-ola de la ola 2 (1 hunter + 2 verificadores por unidad no caben ya).
    assert.equal(freeSecurityAuditUnits(wave.ledger), 2);
    // En standard/deep la ola 2 con free provisional = 10 - 5 - (3+1) = 1 y
    // floor((1 + 1) / 3) = 0 no puede financiar NINGUNA unidad: se rechaza con
    // el motivo oficial y el ledger de la ola 1 queda intacto (el crítico
    // post-ola provisional no se consume).
    const extraHunters = planSecurityAuditHuntWave(wave.ledger, ["u7"]);
    assert.equal(extraHunters.ok, false);
    if (!extraHunters.ok) {
      assert.equal(extraHunters.reason, "budget_cannot_reserve_critics_and_validation");
      assert.deepEqual(extraHunters.unitIds, ["u7"]);
    }
    assert.equal(wave.ledger.reserved.critics, 2);
    assert.equal(wave.ledger.wavesStarted, 1);
    assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
  }
});

test("a first wave with no hunting allowance rejects with the official reason", () => {
  // Mínimo oficial: todo el presupuesto queda reservado para recon, críticos
  // y verificación; la caza no puede financiar NINGUNA unidad y la ola se
  // rechaza con el motivo oficial (antes devolvía `ok` con 0 y las unidades
  // quedaban sin marcar ni diferir).
  const ledger = ledgerFor("standard", 7, 2);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  const wave = planSecurityAuditHuntWave(afterRecon.ledger, ["u1", "u2"]);
  assert.equal(wave.ok, false);
  if (!wave.ok) {
    assert.equal(wave.reason, "budget_cannot_reserve_critics_and_validation");
    assert.deepEqual(wave.unitIds, ["u1", "u2"]);
  }
  // El ledger de entrada queda intacto: reservas y gasto sin cambios, la
  // reserva del crítico no aumenta y nada se difiere en silencio.
  assert.deepEqual(afterRecon.ledger.reserved, { recon: 0, critics: 2, validation: 1 });
  assert.deepEqual(afterRecon.ledger.spent, { recon: 4, hunters: 0, critics: 0, verifiers: 0 });
  assert.equal(afterRecon.ledger.wavesStarted, 0);
  assert.equal(afterRecon.ledger.pendingUnits, 2);
  assert.deepEqual(afterRecon.ledger.deferredUnits, []);
  assert.equal(securityAuditBudgetOverLimit(afterRecon.ledger), false);
});

test("critic and validation exhaustion keep the official incomplete reasons", () => {
  const quick = ledgerFor("quick", 6);
  const recon = spendSecurityAuditRecon(quick, 4);
  assert.equal(recon.ok, true);
  if (!recon.ok) throw new Error("recon debía gastarse");

  const firstCritic = spendSecurityAuditCritic(recon.ledger, 1);
  assert.equal(firstCritic.ok, true);
  if (firstCritic.ok) {
    assert.equal(firstCritic.ledger.reserved.critics, 0);
    const secondCritic = spendSecurityAuditCritic(firstCritic.ledger, 1);
    assert.deepEqual(secondCritic, { ok: false, reason: "critic_budget_exhausted" });
  }

  const standard = ledgerFor("standard", 7);
  const recon2 = spendSecurityAuditRecon(standard, 4);
  assert.equal(recon2.ok, true);
  if (!recon2.ok) throw new Error("recon debía gastarse");
  const verifier = spendSecurityAuditVerifier(recon2.ledger, {
    fingerprints: ["src-handler-missing-check"],
  });
  assert.equal(verifier.ok, true);
  if (verifier.ok) {
    const exhausted = spendSecurityAuditVerifier(verifier.ledger, {
      fingerprints: ["src-parser-size-hypothesis"],
    });
    assert.equal(exhausted.ok, false);
    if (!exhausted.ok) {
      assert.equal(exhausted.reason, "validation_budget_exhausted");
      assert.deepEqual(exhausted.unvalidatedFingerprints, ["src-parser-size-hypothesis"]);
    }
    assert.equal(securityAuditBudgetOverLimit(verifier.ledger), false);
  }
});

test("concurrency is an integer >= 1 and never exceeds the remaining budget", () => {
  assert.throws(
    () => createSecurityAuditBudget({
      profile: "standard", maxInvocations: 7, maxConcurrency: 0, maxDurationMs: 1000,
    }),
    SecurityAuditBudgetConfigError,
  );
  assert.throws(
    () => createSecurityAuditBudget({
      profile: "standard", maxInvocations: 7, maxConcurrency: 1.5, maxDurationMs: 1000,
    }),
    SecurityAuditBudgetConfigError,
  );

  const ledger = ledgerFor("standard", 7);
  assert.equal(availableSecurityAuditParallelism(ledger, "recon"), 2);
  assert.equal(availableSecurityAuditParallelism(ledger, "hunters"), 0);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (afterRecon.ok) {
    assert.equal(availableSecurityAuditParallelism(afterRecon.ledger, "recon"), 0);
    assert.equal(availableSecurityAuditParallelism(afterRecon.ledger, "hunters"), 0);
    assert.equal(availableSecurityAuditParallelism(afterRecon.ledger, "critics"), 2);
    // La reserva de validación del mínimo oficial es de un verificador.
    assert.equal(availableSecurityAuditParallelism(afterRecon.ledger, "verifiers"), 1);
  }

  const wide = ledgerFor("deep", 40);
  const wideEvidence = securityAuditBudgetEvidence(wide);
  assert.equal(wideEvidence.concurrency.recon, 2);
  assert.ok(wideEvidence.concurrency.recon <= wide.maxConcurrency);
});

test("cancel blocks spending and resume restores it; duration expiry is final", () => {
  const ledger = ledgerFor("standard", 20);
  const cancelled = cancelSecurityAuditBudget(ledger);
  assert.equal(cancelled.state, "cancelled");
  assert.deepEqual(spendSecurityAuditRecon(cancelled, 1), { ok: false, reason: "run_cancelled" });
  assert.equal(availableSecurityAuditParallelism(cancelled, "recon"), 0);

  const resumed = resumeSecurityAuditBudget(cancelled);
  assert.equal(resumed.ok, true);
  if (resumed.ok) {
    assert.equal(resumed.ledger.state, "active");
    assert.equal(spendSecurityAuditRecon(resumed.ledger, 1).ok, true);
  }

  const expired = tickSecurityAuditBudget(ledger, 60_001);
  assert.equal(expired.state, "expired");
  assert.deepEqual(spendSecurityAuditRecon(expired, 1), { ok: false, reason: "max_duration_exhausted" });
  assert.deepEqual(resumeSecurityAuditBudget(expired), {
    ok: false,
    reason: "max_duration_exhausted",
  });
  assert.equal(tickSecurityAuditBudget(ledger, 60_000).state, "active");
  assert.throws(() => tickSecurityAuditBudget(ledger, -1), SecurityAuditBudgetConfigError);
});

test("an over-limit ledger is detected as such", () => {
  const ledger = ledgerFor("standard", 7);
  assert.equal(securityAuditBudgetOverLimit(ledger), false);
  const tampered = {
    ...ledger,
    spent: { recon: 4, hunters: 5, critics: 2, verifiers: 1 },
  };
  assert.equal(securityAuditBudgetOverLimit(tampered), true);
  const unlimited = { ...ledger, maxInvocations: null };
  assert.equal(securityAuditBudgetOverLimit(unlimited), false);
});

test("refundSecurityAuditHunters returns unlaunched wave spend without ever exceeding the cap", () => {
  const ledger = ledgerFor("quick", 8);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("unreachable");
  // Ola con 2 hunters reservados (gate atómico) y luego una cancelada.
  const wave = planSecurityAuditHuntWave(afterRecon.ledger, ["u-1", "u-2"]);
  assert.equal(wave.ok, true);
  if (!wave.ok) throw new Error("unreachable");
  assert.equal(wave.launched, 2);
  assert.equal(wave.ledger.spent.hunters, 2);

  // Devolver la unidad que nunca se invocó (vencimiento entre invocaciones).
  const refunded = refundSecurityAuditHunters(wave.ledger, 1);
  assert.equal(refunded.spent.hunters, 1);
  assert.equal(securityAuditBudgetOverLimit(refunded), false);

  // Corrección pura: el ledger original no muta y devolver de más queda a 0.
  assert.equal(wave.ledger.spent.hunters, 2);
  assert.equal(refundSecurityAuditHunters(wave.ledger, 99).spent.hunters, 0);
  assert.equal(refundSecurityAuditHunters(wave.ledger, 0), wave.ledger);
  assert.throws(() => refundSecurityAuditHunters(wave.ledger, -1), SecurityAuditBudgetConfigError);
});

test("verification strategy separates phases 3 and 5 except for quick", () => {
  const quick = verificationStrategyFor("quick");
  assert.equal(quick.separatePhase3AndPhase5, false);
  assert.equal(quick.hunterWaveLimit, 1);
  assert.equal(quick.finalRecordVerification, "same-fresh-verifier-as-candidate-validation");

  for (const profile of ["standard", "deep"] as const) {
    const strategy = verificationStrategyFor(profile);
    assert.equal(strategy.separatePhase3AndPhase5, true, profile);
    assert.equal(strategy.hunterWaveLimit, null, profile);
    assert.equal(strategy.finalRecordVerification, "fresh-agent-per-candidate", profile);
    assert.equal(strategy.candidateValidation, "fresh-agent-per-candidate", profile);
  }
});

// Paquete 4: reserva de validación adaptativa (protege la verificación
// independiente de los candidatos ya conocidos; los hunters solo consumen el
// excedente real tras ella).
test("the adaptive validation reserve grows to the known candidates and never shrinks", () => {
  const ledger = ledgerFor("quick", 12);
  assert.deepEqual(ledger.reserved, { recon: 4, critics: 1, validation: 1 });

  // Crece hasta los verificadores pedidos (cabe: 0+4+1+6 = 11 <= 12).
  const grown = setSecurityAuditValidationReserve(ledger, 6);
  assert.equal(grown.requested, 6);
  assert.equal(grown.granted, 6);
  assert.equal(grown.shortfall, 0);
  assert.deepEqual(grown.ledger.reserved, { recon: 4, critics: 1, validation: 6 });
  assert.equal(securityAuditBudgetOverLimit(grown.ledger), false);
  // Inmutable: el ledger original no muta y ningún otro campo se toca.
  assert.deepEqual(ledger.reserved, { recon: 4, critics: 1, validation: 1 });
  assert.deepEqual(grown.ledger.spent, ledger.spent);
  assert.equal(grown.ledger.pendingUnits, ledger.pendingUnits);
  assert.equal(grown.ledger.wavesStarted, ledger.wavesStarted);
  assert.deepEqual(grown.ledger.deferredUnits, ledger.deferredUnits);
  assert.deepEqual(grown.ledger.unvalidatedFingerprints, ledger.unvalidatedFingerprints);

  // Nunca decrece: pedir menos de lo ya reservado no reduce la reserva.
  const notShrunk = setSecurityAuditValidationReserve(grown.ledger, 1);
  assert.equal(notShrunk.requested, 1);
  assert.equal(notShrunk.granted, 6);
  assert.equal(notShrunk.shortfall, 0);
  assert.deepEqual(notShrunk.ledger.reserved, { recon: 4, critics: 1, validation: 6 });
  // Y crecer de nuevo sigue siendo posible.
  const grownAgain = setSecurityAuditValidationReserve(notShrunk.ledger, 7);
  assert.equal(grownAgain.granted, 7);
  assert.equal(grownAgain.shortfall, 0);
});

test("the adaptive validation reserve never pushes the ledger over maxInvocations", () => {
  // quick 8: tras gastar los 4 recon el disponible es 8 - 4 - 0 - 1 = 3.
  const ledger = ledgerFor("quick", 8);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("unreachable");

  const capped = setSecurityAuditValidationReserve(afterRecon.ledger, 5);
  assert.equal(capped.requested, 5);
  assert.equal(capped.granted, 3, "granted queda acotado por el techo");
  assert.equal(capped.shortfall, 2, "shortfall = minVerifiers - granted");
  assert.deepEqual(capped.ledger.reserved, { recon: 0, critics: 1, validation: 3 });
  // Invariante del techo: spent(4) + recon(0) + critics(1) + granted(3) = 8.
  assert.equal(securityAuditBudgetOverLimit(capped.ledger), false);
  assert.equal(freeSecurityAuditUnits(capped.ledger), 0);

  // El planificador de olas consume SOLO el excedente real: sin excedente
  // rechaza la ola con el motivo oficial y no toca la reserva de validación.
  const wave = planSecurityAuditHuntWave(capped.ledger, ["u1", "u2"]);
  assert.equal(wave.ok, false);
  if (!wave.ok) {
    assert.equal(wave.reason, "budget_cannot_reserve_critics_and_validation");
    assert.deepEqual(wave.unitIds, ["u1", "u2"]);
  }
  // El ledger de entrada queda intacto: la reserva de validación sigue en 3.
  assert.deepEqual(capped.ledger.reserved, { recon: 0, critics: 1, validation: 3 });
  assert.equal(securityAuditBudgetOverLimit(capped.ledger), false);
});

test("without maxInvocations the validation reserve concedes exactly what is asked", () => {
  const unlimited = createSecurityAuditBudget({
    profile: "standard",
    maxInvocations: null,
    maxConcurrency: 2,
    maxDurationMs: 1000,
  });
  assert.equal(unlimited.ok, true);
  if (!unlimited.ok) throw new Error("unreachable");
  assert.deepEqual(unlimited.ledger.reserved, { recon: 4, critics: 2, validation: 1 });

  const grown = setSecurityAuditValidationReserve(unlimited.ledger, 7);
  assert.equal(grown.requested, 7);
  assert.equal(grown.granted, 7, "reserva documental: concede lo pedido");
  assert.equal(grown.shortfall, 0);
  assert.deepEqual(grown.ledger.reserved, { recon: 4, critics: 2, validation: 7 });
  assert.equal(freeSecurityAuditUnits(grown.ledger), Number.POSITIVE_INFINITY);
  // Y nunca decrece tampoco sin tope.
  const notShrunk = setSecurityAuditValidationReserve(grown.ledger, 2);
  assert.equal(notShrunk.granted, 7);
  assert.deepEqual(notShrunk.ledger.reserved, { recon: 4, critics: 2, validation: 7 });
});

test("an invalid minVerifiers is rejected with the budget config error", () => {
  const ledger = ledgerFor("quick", 12);
  assert.throws(() => setSecurityAuditValidationReserve(ledger, -1), SecurityAuditBudgetConfigError);
  assert.throws(() => setSecurityAuditValidationReserve(ledger, 1.5), SecurityAuditBudgetConfigError);
  assert.throws(
    () => setSecurityAuditValidationReserve(ledger, "3" as unknown as number),
    SecurityAuditBudgetConfigError,
  );
  // El límite inferior válido (0) se acepta y no reduce la reserva.
  const zero = setSecurityAuditValidationReserve(ledger, 0);
  assert.equal(zero.granted, 1);
  assert.equal(zero.shortfall, 0);
});

// Contrato de financiación de olas (run real 9ee25cd7, presupuesto 24): en
// standard/deep con tope finito `planSecurityAuditHuntWave` no debe gastar todo
// el excedente libre en hunters; el coste agregado de cazar `h` unidades y
// verificar hasta `h` candidatos (h * (1 + perCandidate)) debe caber en
// `rawFree + reserved.validation`, para que las fases 3 y 5 no se queden sin
// presupuesto.
test("standard caps its hunt wave to fund its own verifiers", () => {
  const ledger = ledgerFor("standard", 24, 38);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");

  const units = Array.from({ length: 38 }, (_, index) => `unit-${index + 1}`);
  const wave = planSecurityAuditHuntWave(afterRecon.ledger, units);
  assert.equal(wave.ok, true);
  if (!wave.ok) throw new Error("la ola debía planificarse");
  // rawFree = 24 - 4 - (2 + 1) = 17; con la reserva de validación (1) caben
  // floor((17 + 1) / 3) = 6 parejas hunter + verificadores, no los 12 hunters
  // que se lanzaban consumiendo todo el excedente.
  assert.equal(wave.launched, 6);
  assert.equal(wave.deferred.length, 32);
  assert.deepEqual(
    wave.deferred.map((entry) => entry.reason),
    Array<string>(32).fill("hunt_budget_exhausted"),
  );
  assert.equal(wave.ledger.spent.hunters, 6);
  // Solo las 6 unidades lanzadas dejan de estar pendientes; las 32 diferidas
  // se registran en `deferredUnits`.
  assert.equal(wave.ledger.pendingUnits, 32);
  assert.equal(wave.ledger.wavesStarted, 1);
  assert.deepEqual(wave.ledger.reserved, { recon: 0, critics: 2, validation: 1 });
  assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
});

test("standard wave launch pays for its own verification end to end", () => {
  const ledger = ledgerFor("standard", 24, 38);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  const units = Array.from({ length: 38 }, (_, index) => `unit-${index + 1}`);
  const wave = planSecurityAuditHuntWave(afterRecon.ledger, units);
  assert.equal(wave.ok, true);
  if (!wave.ok) throw new Error("la ola debía planificarse");

  const perCandidate = validatorsPerCandidateFor("standard");
  assert.equal(perCandidate, 2);
  const rawFree = freeSecurityAuditUnits(afterRecon.ledger);
  // El tope liga de verdad: ya no se lanza todo el excedente libre (regresión
  // del run 9ee25cd7, que lanzó 12 hunters con presupuesto 24).
  assert.ok(wave.launched < rawFree, "el tope de financiación debe limitar la ola");
  // Simulación de solvencia real en lugar de la aserción tautológica
  // `launched + perCandidate*launched <= rawFree + reserved.validation`.
  assertWaveSolvency(wave);
});

test("deep caps its hunt wave and pays for its own verification like standard", () => {
  const deep = ledgerFor("deep", 24, 38);
  const deepRecon = spendSecurityAuditRecon(deep, 4);
  assert.equal(deepRecon.ok, true);
  if (!deepRecon.ok) throw new Error("recon debía gastarse");
  const units = Array.from({ length: 38 }, (_, index) => `unit-${index + 1}`);
  const deepWave = planSecurityAuditHuntWave(deepRecon.ledger, units);
  assert.equal(deepWave.ok, true);
  if (!deepWave.ok) throw new Error("la ola deep debía planificarse");
  // rawFree = 24 - 4 - (2 + 1) = 17; con la reserva de validación (1) caben
  // floor((17 + 1) / 3) = 6 parejas hunter + verificadores.
  assert.equal(deepWave.launched, 6);
  assert.equal(deepWave.deferred.length, 32);
  assert.equal(deepWave.ledger.spent.hunters, 6);
  assert.equal(securityAuditBudgetOverLimit(deepWave.ledger), false);
  // Simulación de solvencia equivalente a la de standard (sustituye a la
  // igualdad trivial deep === standard, que no ejercitaba el flujo real).
  assertWaveSolvency(deepWave);
});

// Rechazo seguro (defecto bloqueante): `huntCap` suma `reserved.validation`,
// pero los hunters solo se pagan del excedente libre (`spendCategory` con
// `key === null`). Sin `rawFree` en el mínimo, `huntCap > rawFree` lanzaba por
// encima del excedente y el gasto moría con `SecurityAuditBudgetConfigError`.
test("a high validation reserve caps the wave to the free surplus without throwing", () => {
  const ledger = ledgerFor("standard", 20, 10);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  const grown = setSecurityAuditValidationReserve(afterRecon.ledger, 12);
  assert.equal(grown.granted, 12);
  // rawFree = 20 - 4 - (2 + 12) = 2 y huntCap = floor((2 + 12) / 3) = 4: sin
  // el `rawFree` en el mínimo se intentarían 4 hunters con excedente 2.
  const before = freeSecurityAuditUnits(grown.ledger);
  const wave = planSecurityAuditHuntWave(
    grown.ledger,
    Array.from({ length: 10 }, (_, index) => `unit-${index + 1}`),
  );
  assert.equal(wave.ok, true, "la ola planifica sin lanzar SecurityAuditBudgetConfigError");
  if (wave.ok) {
    assert.ok(wave.launched <= before, "launched nunca supera el excedente libre");
    assert.equal(wave.launched, 2);
    assert.equal(wave.ledger.spent.hunters, 2);
    assert.equal(wave.ledger.pendingUnits, 8);
    assert.equal(wave.ledger.deferredUnits.length, 8);
    assert.deepEqual(wave.ledger.reserved, { recon: 0, critics: 2, validation: 12 });
    assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
  }
});

// Regresión del caso `launch === 0`: un standard con tope 8 y unidades
// planificadas no puede financiar ningún hunter (rawFree = 1 y
// floor((1 + 1) / 3) = 0); la ola se rechaza con el motivo oficial y la
// reserva de críticos del ledger devuelto/observado no cambia.
test("a standard budget of 8 with planned units rejects instead of approving a zero wave", () => {
  const ledger = ledgerFor("standard", 8, 2);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  const wave = planSecurityAuditHuntWave(afterRecon.ledger, ["u1", "u2"]);
  assert.equal(wave.ok, false);
  if (!wave.ok) {
    assert.equal(wave.reason, "budget_cannot_reserve_critics_and_validation");
    assert.deepEqual(wave.unitIds, ["u1", "u2"]);
  }
  // El ledger de entrada queda intacto: `reserved.critics` sin cambios.
  assert.deepEqual(afterRecon.ledger.reserved, { recon: 0, critics: 2, validation: 1 });
  assert.deepEqual(afterRecon.ledger.spent, { recon: 4, hunters: 0, critics: 0, verifiers: 0 });
  assert.equal(afterRecon.ledger.wavesStarted, 0);
  assert.equal(afterRecon.ledger.pendingUnits, 2);
  assert.deepEqual(afterRecon.ledger.deferredUnits, []);
  assert.equal(securityAuditBudgetOverLimit(afterRecon.ledger), false);
});

// Deduplicación de `deferredUnits`: la misma unidad nunca se acumula dos veces
// entre olas; se conserva el orden de primera aparición y la razón más reciente.
test("deferred units are deduplicated by unitId across waves", () => {
  const ledger = ledgerFor("standard", 24, 38);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  const units = Array.from({ length: 38 }, (_, index) => `unit-${index + 1}`);
  const first = planSecurityAuditHuntWave(afterRecon.ledger, units);
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error("la ola 1 debía planificarse");
  // La ola 1 difiere unit-7..unit-38 (32 entradas).
  const second = planSecurityAuditHuntWave(
    first.ledger,
    ["unit-7", "unit-8", "unit-39", "unit-40", "unit-41"],
  );
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error("la ola 2 debía planificarse");
  // huntCap de la ola 2 = floor((free 10 + 1) / 3) = 3 → lanzan unit-7,
  // unit-8 y unit-39; se difieren de nuevo unit-40 y unit-41 (nuevos) sin
  // duplicar a unit-8, que ya estaba diferida de la ola 1.
  const ids = second.ledger.deferredUnits.map((entry) => entry.unitId);
  assert.equal(new Set(ids).size, ids.length, "sin duplicados por unitId");
  assert.equal(ids.length, 34);
  assert.deepEqual(ids, [
    ...Array.from({ length: 32 }, (_, index) => `unit-${index + 7}`),
    "unit-40",
    "unit-41",
  ]);
  assert.deepEqual(
    second.ledger.deferredUnits.map((entry) => entry.reason),
    Array<string>(34).fill("hunt_budget_exhausted"),
  );
  assert.equal(second.ledger.pendingUnits, 29);
  assert.equal(securityAuditBudgetOverLimit(second.ledger), false);
});

test("quick still launches the entire free hunting surplus", () => {
  const ledger = ledgerFor("quick", 12);
  const afterRecon = spendSecurityAuditRecon(ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  // quick: reservas {recon: 4, critics: 1, validation: 1} → tras gastar recon,
  // rawFree = 12 - 4 - (1 + 1) = 6 y el comportamiento previo se conserva:
  // la ola lanza TODO el excedente libre aunque haya más unidades.
  const rawFree = freeSecurityAuditUnits(afterRecon.ledger);
  const wave = planSecurityAuditHuntWave(
    afterRecon.ledger,
    ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
  );
  assert.equal(wave.ok, true);
  if (!wave.ok) throw new Error("la ola quick debía planificarse");
  assert.equal(wave.launched, rawFree);
  assert.equal(wave.deferred.length, 3);
  assert.deepEqual(
    wave.deferred.map((entry) => entry.reason),
    ["hunt_budget_exhausted", "hunt_budget_exhausted", "hunt_budget_exhausted"],
  );
  assert.equal(wave.ledger.spent.hunters, rawFree);
  assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
});

test("an unlimited budget launches every planned unit without NaN", () => {
  const created = createSecurityAuditBudget({
    profile: "standard",
    maxInvocations: null,
    maxConcurrency: 2,
    maxDurationMs: 60_000,
    pendingUnits: 5,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("el presupuesto ilimitado debía aceptarse");
  const afterRecon = spendSecurityAuditRecon(created.ledger, 4);
  assert.equal(afterRecon.ok, true);
  if (!afterRecon.ok) throw new Error("recon debía gastarse");
  assert.equal(freeSecurityAuditUnits(afterRecon.ledger), Number.POSITIVE_INFINITY);

  const wave = planSecurityAuditHuntWave(
    afterRecon.ledger,
    ["u1", "u2", "u3", "u4", "u5"],
  );
  assert.equal(wave.ok, true);
  if (!wave.ok) throw new Error("la ola debía planificarse");
  // Con free = Infinity el cociente de financiación es Infinity también:
  // se lanzan todas las unidades, sin NaN ni excepciones.
  assert.ok(Number.isInteger(wave.launched), "launched debe ser un entero");
  assert.equal(wave.launched, 5);
  assert.equal(wave.deferred.length, 0);
  assert.equal(wave.ledger.spent.hunters, 5);
  assert.equal(wave.ledger.pendingUnits, 0);
  assert.equal(securityAuditBudgetOverLimit(wave.ledger), false);
});

test("committed candidate verification cannot finance another hunt wave",()=>{
  let l=ledgerFor("standard",12,3);
  for(let i=0;i<4;i++){const r=spendSecurityAuditRecon(l);assert.ok(r.ok);l=r.ledger;}
  const reserved=setSecurityAuditValidationReserve(l,4);assert.equal(reserved.shortfall,0);l=reserved.ledger;
  assert.equal(fundedSecurityAuditHunterCount(l,4),0);
  assert.equal(planSecurityAuditHuntWave(l,["next"],4).ok,false);
  assert.equal(l.spent.hunters,0);
  for(let i=0;i<4;i++){const r=spendSecurityAuditVerifier(l);assert.ok(r.ok);l=r.ledger;}
  assert.equal(l.spent.verifiers,4);assert.equal(securityAuditBudgetOverLimit(l),false);
});
