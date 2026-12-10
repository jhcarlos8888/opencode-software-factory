import { explicitlyRequestsCatalogTest } from "./auditor-test-recipes.js";
import { detectSecurityAuditIntent, SECURITY_AMBIGUOUS_SIGNAL_IDS } from "./security-audit-intent.js";

/** Vocabulario security que convierte un guidance general en metadata security. */
const SECURITY_VOCABULARY =
  /seguridad|ciberseguridad|vulnerab|xss|csrf|cve|pen[\s-]?test|auditor[ií]a|hallazgo|findings?|malware|inyecci[oó]n|phishing|brecha|incidente/i;

export interface PlanTaskOptions {
  /**
   * Ruta de remediación explícita: desactiva la clasificación security para
   * que el flujo tradicional use su plan normal de implementación.
   */
  securityRemediation?: boolean;
}

export type TaskKind = "explanation" | "diagnosis" | "implementation" | "testing" | "architecture-review" | "general";
export type ResearchDepth = "quick" | "focused" | "deep";
export type TaskPermissionProfile = "read-only" | "workspace-write" | "approval-required";
export type TaskPermissionMode = "automatic" | "manual";
/** Operación security detectada en la instrucción (sin arrancar la auditoría). */
export type SecurityOperationKind = "none" | "guidance" | "full_audit" | "remediation";

export interface SecurityOperationMeta {
  kind: SecurityOperationKind;
  requiresClarification: boolean;
  matchedSignals: readonly string[];
}
export interface TaskPlan {
  kind: TaskKind;
  complexity: "low" | "medium" | "high";
  depth: ResearchDepth;
  recommendedAgents: string[];
  reasons: string[];
  changesExpected: boolean;
  /** Metadata aditiva: no cambia el equipo, los permisos ni el plan. */
  securityOperation: SecurityOperationMeta;
}

function normalize(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
/** Classifies requested work independently from repository size/complexity. */
export function planTask(
  instructions: string,
  depthOverride?: ResearchDepth,
  options: PlanTaskOptions = {},
): TaskPlan {
  // Logs and fenced evidence remain in the original agent prompt, but are
  // not operator commands. Preserve prose after a pasted log or stack trace.
  const intent = instructions
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:`{3,}|~{3,})[ \t]*$/gm, "")
    .split(/\r?\n/)
    .filter(line => !/^\s*(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\d{2}:\d{2}:\d{2}[.,]|at\s+\S+\(|Caused by:|\.\.\. \d+ more|<\?xml|<\/?[\w.-]+:)/.test(line))
    .join("\n");
  const text = normalize(intent);
  // Normalize intent before assigning a write-capable team. Natural Spanish
  // requests often use gerunds, polite questions or results ("quiero la letra
  // más grande") instead of the imperative "modifica". Keep explicit negative
  // clauses out of the positive-action match, without suppressing later work:
  // "no cambies el Word, aumenta la letra en la web" is an implementation.
  const negativeActions = /\b(?:sin|no|nunca|evita|evitar|evites|prohibido|abstente de|no quiero(?: que)?|no necesito(?: que)?|no debes|no debe|no se debe)\s+(?:(?:que|hacer|realizar|se|los|las|el|la)\s+){0,3}(?:aument\w*|agrand\w*|increment\w*|ampli\w*|reduc\w*|disminu\w*|achic\w*|cambi\w*|ajust\w*|modific\w*|implement\w*|crea\w*|agreg\w*|corrig\w*|correg\w*|escrib\w*|arranc\w*|levant\w*|despleg\w*|realizar cambios|hacer cambios|commit|push)\b/g;
  // Coordinated prohibitions must not turn "no realices commit, push ni
  // despliegue" into a positive push/deploy request. Stop at the list end,
  // preserving independent positive clauses ("no hagas commit, aumenta...").
  const negativeOperationLists = /\b(?:no|sin|nunca|evita|prohibido)\s+(?:(?:que|hacer|hagas?|realizar|realices?|ejecutar|ejecutes?|el|un|git)\s+){0,5}(?:commit|commitear|push|despliegue|desplegar|despliegues?|deploy)(?:(?:\s*,\s*|\s+(?:ni|y|e|o)\s+)(?:git\s+)?(?:commit|commitear|push|despliegue|desplegar|despliegues?|deploy)\b)*/g;
  // Role names are not action verbs. In particular, "el Implementador"
  // must not grant write access when the request is only to run tests.
  const actionableText = text.replace(negativeOperationLists, "").replace(negativeActions, "")
    .replace(/\bimplementador(?:a|es|as)?\b/g, "");
  // Questions about *how* to change something ask for an explanation, not
  // for permission to change the repository. A subsequent explicit order
  // ("y hazlo") must still trigger implementation.
  const asksHowRatherThanDo = /^(?:(?:hola|buenas|oye)[,!\s]*)*(?:(?:me puedes|puedes|podrias)\s+)?(?:explicame|explicar|explica|dime|indicame|quiero saber|quisiera saber|necesito saber|como puedo|como podria|como se puede|como hago|que debo hacer|que hay que hacer|por que)\b/.test(text.replace(/^[¿¡\s]+/, ""));
  const explicitFollowThrough = /\b(?:y|ademas|tambien|despues|luego)\s+(?:hazlo|hacelo|implementalo|aplicalo|cambialo|corrigelo|modificalo|ejecutalo|haz(?:lo)?\s+ahora|implementa|aplica|modifica|cambia|corrige|aumenta|agranda)\b/.test(actionableText);
  const broadScope = /todo el proyecto|proyecto completo|de extremo a extremo|integral|todos los modulos|toda la arquitectura|redisenar|migracion completa|auditoria completa/.test(text);
  const explicitDeep = /auditoria|audita|diseno arquitectonico|investigacion profunda|comparativa|analisis exhaustivo|seguridad|rendimiento|performance/.test(text);
  const asksArchitectureReview = /analiza.*arquitectura|revisa.*arquitectura|evaluacion.*arquitectura|arquitectura.*actual/.test(text);
  const explicitChangeVerb = /\b(?:implementa\w*|crea\w*|agrega\w*|anade\w*|modific\w*|corrig\w*|correg\w*|refactor\w*|migra\w*|actualiz\w*|desarroll\w*|mejor\w*|aplica\w*)\b/.test(actionableText);
  const naturalChangeVerb = /\b(?:aument\w*|agrand\w*|increment\w*|ampli\w*|reduc\w*|disminu\w*|achic\w*|agrandec\w*|ajust\w*|personaliz\w*|redimension\w*|reorganiz\w*|reorden\w*|reubic\w*|cambi\w*|subir|sube|suba|subiendo|bajar|baja|baje|bajando)\b/.test(actionableText)
    || /\b(?:letra|fuente|texto|tipografia|botones?|interfaz|pantalla|pagina|vistas?)\b.{0,65}\b(?:mas grandes?|mas pequenos?|mas legibles?|mas visibles?|de mayor tamano|de menor tamano)\b/.test(actionableText);
  const followUpChangeRequest = /(?:sigue|seguir|continua|continuar|aplica|aplicar|realiza|realice|realizar|haz|hacer|hagamos|efectua|efectuar|ejecuta|ejecutar).{0,70}(?:correcciones?|arreglos?|mejoras?|cambios?|ajustes?)/.test(actionableText);
  // Operational work (launching/deploying an app and publishing Git commits)
  // is actionable even when it contains no request to edit application code.
  // Check it before the testing branch, so "verifica ... y levanta el
  // proyecto; haz commit y push" does not become a read-only task.
  const operationText = actionableText.replace(/\b(?:se|ya se|actualmente se)\s+(?:levanta|arranca|despliega)\b/g, "");
  const asksForOperations = /\b(?:levantar|levantemos|levanta|arrancar|arranquemos|arranca|iniciar el servidor|iniciar la aplicacion|poner en marcha|desplegar|despliega|deploy|npm start|commit|commitear|push)\b/.test(operationText);
  // A user often resolves a pending contract decision by specifying the
  // required output, not by saying "implement". Do not treat the explanatory
  // "porque/por que" later in that requirement as a diagnosis request.
  const requiredOutputBehavior =
    /\b(?:campos?|atributos?|respuestas?|endpoints?|api|json|valores?|propiedades?|objetos?|resultados?)\b.{0,120}\b(?:deben|deberian|debe|deberia|tienen que|tiene que|necesitan|necesita|quiero que|necesito que)\b.{0,90}\b(?:estar|ser|salir|responder|devolver|retornar|entregar|incluir|conservar|mantener|mostrar|venir|quedar|contener|tener|llegar)\w*\b/.test(actionableText)
    || /\b(?:no vamos a|no quiero que|no deben|no deberian|no debe|no deberia)\s+(?:incluir|devolver|retornar|responder|entregar|mostrar)\w*\s+(?:null|nulos?|vacio|vacios|undefined)\b/.test(text);
  const asksOnlyToAssess = /\b(?:solo|solamente|unicamente)\s+(?:revisa|analiza|verifica|explica|investiga|diagnostica|comprueba|evalua)\b/.test(text)
    || /\b(?:revisa|analiza|verifica|comprueba|evalua|investiga|confirma)\s+(?:si|como|por que)\b/.test(text)
    || /^\s*¿/.test(instructions);
  const asksForChange = (explicitChangeVerb || naturalChangeVerb || followUpChangeRequest || asksForOperations || (requiredOutputBehavior && !asksOnlyToAssess))
    && (!asksHowRatherThanDo || explicitFollowThrough);
  const asksForDiagnosis = /error|falla|fallo|bug|problema|no funciona|investiga|diagnostica|causa|por que/.test(text);
  const asksForTests = explicitlyRequestsCatalogTest(intent) || /\b(?:pruebas?|tests?|testing|cobertura)\b/.test(text)
    || (!asksForDiagnosis && /validar|valida|verifica|verificacion/.test(text));
  const asksForArtifact = /\b(?:request|curl|soap|payload|json|xml|query|consulta sql)\b/.test(text)
    && /\b(?:arma\w*|pas[ae]\w*|dame|entrega\w*|prepara\w*|muestra\w*|genera\w*)\b/.test(text);
  const asksForExplanation = /explica|explicame|de que trata|que hace|describe|resumen|resume|en un parrafo|overview/.test(text);
  const asksForReverse = /ingenieria inversa|descompil|desensambl|binario|\.dll|\.exe|\.so|\.class|\bjar\b/.test(text);
  let kind: TaskKind = "general";
  let agents = ["architect"];
  let depth: ResearchDepth = "focused";
  let complexity: TaskPlan["complexity"] = "medium";
  let changesExpected = false;
  const reasons: string[] = [];
  if (asksForChange) {
    kind = "implementation"; changesExpected = true;
    agents = broadScope || explicitDeep
      ? ["architect", "implementer", "reviewer", "tester", "build", "cloud-arbiter"]
      : ["architect", "implementer", "reviewer", "tester", "cloud-arbiter"];
    if (asksForTests) agents = [...new Set([...agents, "tester", "build"])];
    depth = broadScope || explicitDeep ? "deep" : "focused";
    complexity = broadScope || explicitDeep ? "high" : "medium";
    reasons.push(asksForOperations && !explicitChangeVerb && !naturalChangeVerb && !followUpChangeRequest
      ? "La instruccion solicita operaciones de despliegue, arranque o Git, que requieren un agente ejecutor."
      : "La instruccion solicita cambios en el codigo.");
  } else if (asksForTests) {
    kind = "testing"; agents = ["tester", "build"]; depth = "focused"; complexity = "medium";
    if (broadScope && (asksArchitectureReview || /\barquitectura\b/.test(text))) {
      agents = ["architect", "build", "tester", "reviewer", "cloud-arbiter"];
      depth = "deep"; complexity = "high";
      reasons.push("La validacion integral necesita revision arquitectonica y arbitraje, sin cambios de codigo.");
    }
    reasons.push("La instruccion solicita validacion o pruebas.");
  } else if (asksForArtifact && !asksForTests) {
    kind = asksForDiagnosis ? "diagnosis" : "explanation";
    agents = ["architect"]; depth = "focused"; complexity = "low";
    reasons.push("Se solicita un entregable técnico listo para usar, sin cambios en el repositorio.");
  } else if (asksForDiagnosis) {
    kind = "diagnosis"; agents = ["architect", "reviewer"];
    depth = explicitDeep || broadScope ? "deep" : "focused";
    complexity = explicitDeep || broadScope ? "high" : "medium";
    reasons.push("La instruccion busca identificar una causa o investigar un problema.");
    reasons.push("Se mantiene en solo lectura porque no se solicitaron cambios.");
  } else if (asksForExplanation && !explicitDeep) {
    kind = "explanation"; agents = ["architect"]; depth = "quick"; complexity = "low";
    reasons.push("La instruccion solicita una explicacion o resumen, no una modificacion.");
    reasons.push("Basta una exploracion documental y de archivos representativos.");
  } else if (explicitDeep || broadScope || asksArchitectureReview) {
    kind = "architecture-review"; agents = ["architect", "reviewer", "tester", "cloud-arbiter"];
    if (asksForReverse) agents.push("reverse");
    depth = "deep"; complexity = "high";
    reasons.push("El objetivo requiere una revision amplia o especializada.");
    reasons.push("Se seleccionan especialistas de lectura y validacion; no se habilitan cambios.");
  } else {
    reasons.push("No se detecto una accion especifica; se propone una exploracion focalizada con el Arquitecto.");
  }
  if (asksForReverse && !agents.includes("reverse")) {
    agents.push("reverse"); depth = "deep"; complexity = "high";
    reasons.push("Se detectaron referencias explicitas a binarios o ingenieria inversa.");
  }
  if (broadScope) reasons.push("El alcance declarado abarca multiples modulos o el proyecto completo.");
  // Metadata aditiva: NO cambia el equipo, changesExpected ni los permisos.
  // El plan tradicional se conserva exactamente igual para cualquier
  // instrucción (p. ej. "Corrige CVE…" o "auditoría de cobertura"); solo la
  // ruta de remediación explícita desactiva esta clasificación.
  const securityDetection = options.securityRemediation
    ? { intent: "guidance" as const, requiresClarification: false, matchedSignals: [] as string[] }
    : detectSecurityAuditIntent(intent);
  const securityKind: SecurityOperationKind = options.securityRemediation
    ? "none"
    : securityDetection.intent === "full_audit" || securityDetection.intent === "remediation"
      ? securityDetection.intent
      : securityDetection.intent === "guidance" &&
          (securityDetection.matchedSignals.some((id) => SECURITY_AMBIGUOUS_SIGNAL_IDS.has(id)) ||
            SECURITY_VOCABULARY.test(intent))
        ? "guidance"
        : "none";
  const selectedDepth = depthOverride ?? depth;
  return {
    kind, complexity, depth: selectedDepth, recommendedAgents: agents, reasons, changesExpected,
    securityOperation: {
      kind: securityKind,
      requiresClarification: securityDetection.requiresClarification,
      matchedSignals: securityDetection.matchedSignals
    }
  };
}


export interface ProjectTeamRecommendation {
  depth: ResearchDepth;
  recommendedAgents: string[];
  reasons: string[];
}

/**
 * Selects a baseline team from project evidence only.
 * It deliberately does not inspect a user task: the user supplies that later
 * through the work conversation, where planTask() classifies the real request.
 */
export function recommendProjectTeam(
  project: {
    complexity: "low" | "medium" | "high" | "very-high";
    stackCount: number;
    moduleCount: number;
    manifestCount: number;
  },
  depth: ResearchDepth
): ProjectTeamRecommendation {
  const reasons: string[] = [];
  let tier: "low" | "medium" | "high" = project.complexity === "very-high"
    ? "high"
    : project.complexity;

  if (project.stackCount > 1 || project.manifestCount > 2 || project.moduleCount >= 4) {
    if (tier === "low") tier = "medium";
    reasons.push("La arquitectura presenta varios stacks, manifiestos o módulos que requieren coordinación.");
  }
  if (project.moduleCount >= 8 || project.stackCount >= 4 || project.complexity === "very-high") {
    tier = "high";
    reasons.push("El volumen o la distribución modular justifican un equipo multidisciplinario completo.");
  }

  const recommendedAgents = ["architect", "build", "implementer", "reviewer", "cloud-arbiter"];
  if (tier !== "low") {
    recommendedAgents.push("tester");
    reasons.push("Se incorpora QA/Tester para validar módulos y dependencias del proyecto.");
  }
  if (tier === "high") {
    recommendedAgents.push("reverse");
    reasons.push("Se incorpora Reverse para apoyar el análisis especializado de componentes y dependencias complejas.");
  }
  if (reasons.length === 0) {
    reasons.push("El tamaño y la arquitectura permiten comenzar con un equipo base, sin activar especialistas adicionales de forma preventiva.");
  }
  reasons.push(
    depth === "quick"
      ? "La preconsulta rápida limita el recorrido estructural y prioriza los indicadores principales."
      : depth === "deep"
        ? "La preconsulta profunda amplía el recorrido de carpetas y la detección de módulos para reducir puntos ciegos."
        : "La preconsulta focalizada equilibra cobertura estructural y velocidad."
  );

  return { depth, recommendedAgents, reasons };
}

/**
 * Resolves effective permissions per task without mutating the saved team
 * configuration. Automatic mode grants workspace writes only to Implementer
 * when the task plan explicitly expects changes. Tester keeps human approval
 * for commands; analysis and arbitration roles remain read-only.
 */
export function resolveAgentPermissionProfile(
  agentId: string,
  taskPlan: Pick<TaskPlan, "kind" | "changesExpected">,
  permissionMode: TaskPermissionMode,
  configuredProfile: TaskPermissionProfile
): { permissionProfile: TaskPermissionProfile; reason: string } {
  if (permissionMode === "manual") {
    return {
      permissionProfile: configuredProfile,
      reason: "Perfil fijado manualmente en la configuración del equipo."
    };
  }

  if (agentId === "implementer" && taskPlan.changesExpected) {
    return {
      permissionProfile: "workspace-write",
      reason: "La tarea solicita cambios; Implementer recibe escritura limitada al workspace."
    };
  }

  if (agentId === "tester" && (taskPlan.kind === "testing" || taskPlan.changesExpected)) {
    return {
      permissionProfile: "approval-required",
      reason: "Tester conserva aprobación humana, salvo verificaciones locales concretas autorizadas y comprobadas por el Auditor en modo automático."
    };
  }

  return {
    permissionProfile: "read-only",
    reason: taskPlan.changesExpected
      ? "Este rol analiza o revisa; no necesita modificar el proyecto."
      : "La tarea no solicita modificaciones; se conserva solo lectura."
  };
}

export interface TaskAgentAvailability {
  agentId: string;
  enabled: boolean;
}

export interface TaskAgentSelection {
  selectedAgentIds: string[];
  skippedAgentIds: string[];
  unavailableRequiredAgentIds: string[];
  mandatoryAgentIds: string[];
}

/**
 * Converts a task plan into the actual roster for an execution.
 * The task plan is the source of truth for the roster. There are no hidden
 * always-on agents: cross-engine arbitration must be recommended explicitly.
 * The plan never mutates saved assignments. Required agents that are disabled
 * remain disabled and block the run with an actionable message at admission.
 */
export function selectAgentsForTask(
  assignments: TaskAgentAvailability[],
  taskPlan: Pick<TaskPlan, "recommendedAgents">,
  mandatoryAgentIds: string[] = []
): TaskAgentSelection {
  const required = [...new Set([...taskPlan.recommendedAgents, ...mandatoryAgentIds])];
  const assignmentById = new Map(assignments.map((assignment) => [assignment.agentId, assignment]));
  const unavailableRequiredAgentIds = required.filter((agentId) => !assignmentById.get(agentId)?.enabled);
  const selectedAgentIds = required.filter((agentId) => assignmentById.get(agentId)?.enabled);
  const selectedSet = new Set(selectedAgentIds);
  const skippedAgentIds = assignments
    .filter((assignment) => assignment.enabled && !selectedSet.has(assignment.agentId))
    .map((assignment) => assignment.agentId);
  return {
    selectedAgentIds,
    skippedAgentIds,
    unavailableRequiredAgentIds,
    mandatoryAgentIds: [...new Set(mandatoryAgentIds)]
  };
}
