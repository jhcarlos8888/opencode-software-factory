import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { relative } from "node:path";

/**
 * Contexto selectivo de skills (harness adaptativo, fase experimental).
 *
 * Selección DETERMINISTA de skills por rol y tarea sobre el catálogo real
 * (`.opencode/skills/<id>/SKILL.md`), con las mismas reglas que
 * `scripts/selective-context.py`:
 *
 * - Puntuación léxica por token: 3 (id), 2 (name), 2 (description),
 *   1 (encabezados `#`/`##`). Tokens normalizados sin acentos, >= 3
 *   caracteres y sin stopwords, con variante de singular tolerada.
 * - La selección solo se emite con evidencia suficiente: mejor puntuación
 *   >= MIN_TOP_SCORE, corte de 3 sin empate y puntuación mínima por skill.
 * - En caso contrario se declara fallback (`mode: "full"`) con motivo
 *   explícito y NO se recorta ni adjunta nada: el runtime conserva el
 *   contexto original.
 * - La evidencia adjunta viaja ÍNTEGRA (nunca recortada) con ruta, líneas
 *   reales y SHA-256; todo el catálogo recibe referencias verificables.
 *
 * Esta función pura jamás incluye la tarea cruda en la salida (solo su
 * SHA-256) ni secrets: solo procedencia y contenido de skills del
 * directorio local de la fábrica.
 */

export const SELECTIVE_CONTEXT_VERSION = 1;
export const MAX_SELECTED_SKILLS = 3;
export const MIN_TOP_SCORE = 6;
export const MIN_SELECTED_SCORE = 3;

/** Palabras vacías (español e inglés, sin acentos, 3+ caracteres). */
const STOPWORDS: ReadonlySet<string> = new Set([
  "que", "los", "las", "del", "una", "uno", "unos", "unas", "para", "con",
  "por", "como", "este", "esta", "estos", "estas", "eso", "ese", "esa",
  "esos", "esas", "mas", "pero", "sin", "sobre", "entre", "desde", "hasta",
  "cuando", "donde", "cual", "cuales", "todo", "toda", "todos", "todas",
  "hay", "ser", "son", "fue", "the", "and", "for", "with", "not", "are",
  "was", "this", "that", "from", "have", "has", "will", "you", "your",
  "use", "using", "its", "their", "than", "then", "when", "what", "which",
  "into", "per"
]);

export interface SkillCatalogEntry {
  /** Identificador del subdirectorio de la skill. */
  id: string;
  /** Ruta relativa al raíz de la fábrica, con separadores POSIX. */
  path: string;
  name: string;
  description: string;
  /** Contenido íntegro del SKILL.md (sin recortes). */
  content: string;
  /** SHA-256 del contenido íntegro (UTF-8). */
  sha256: string;
  /** Número real de líneas del fichero. */
  lineCount: number;
}

export interface SelectedSkill {
  id: string;
  path: string;
  name: string;
  description: string;
  /** Contenido íntegro, nunca recortado. */
  content: string;
  lineStart: number;
  lineEnd: number;
  lineCount: number;
  sha256: string;
  score: number;
}

export interface SkillReference {
  id: string;
  path: string;
  sha256: string;
  lineCount: number;
  score: number;
}

export interface SkillSelection {
  version: number;
  mode: "selected" | "full";
  fallback: boolean;
  reason: string;
  role: string;
  /** SHA-256 de la tarea; la tarea cruda nunca se incluye. */
  taskSha256: string;
  selected: SelectedSkill[];
  /** Referencias de TODO el catálogo, aunque no se adjunte el contenido. */
  references: SkillReference[];
}

function stripAccents(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

const TOKEN_PATTERN = /[a-z0-9]+/g;

function tokenize(text: string): string[] {
  const lowered = stripAccents(text).toLowerCase();
  const tokens: string[] = [];
  for (const token of lowered.matchAll(TOKEN_PATTERN)) {
    if (token[0]!.length >= 3 && !STOPWORDS.has(token[0]!)) tokens.push(token[0]!);
  }
  return tokens;
}

function singular(token: string): string {
  return token.length >= 4 && token.endsWith("s") ? token.slice(0, -1) : token;
}

function fieldTokenSet(text: string): Set<string> {
  const tokens = tokenize(text);
  const set = new Set(tokens);
  for (const token of tokens) {
    if (token.length >= 4) set.add(singular(token));
  }
  return set;
}

function tokenMatches(field: ReadonlySet<string>, token: string): boolean {
  return field.has(token) || (token.length >= 4 && field.has(singular(token)));
}

function parseFrontmatter(content: string): { name: string; description: string } {
  const meta = { name: "", description: "" };
  const lines = content.split("\n");
  if (!lines.length || lines[0]!.trim() !== "---") return meta;
  for (const line of lines.slice(1)) {
    const stripped = line.trim();
    if (stripped === "---") break;
    const match = /^(name|description)\s*:\s*(.*)$/.exec(stripped);
    if (match && !meta[match[1] as "name" | "description"]) {
      meta[match[1] as "name" | "description"] = match[2]!.trim().replace(/^["']|["']$/g, "");
    }
  }
  return meta;
}

/** Encabezados `#` y `##` en orden de documento, ignorando frontmatter y
 * bloques de código cercados (sin perder secciones ni fusionarlas). */
export function extractHeaders(content: string): string[] {
  const headers: string[] = [];
  const lines = content.split("\n");
  let inFrontmatter = lines[0]?.trim() === "---";
  let inFence = false;
  let fenceMarker = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const trimmed = line.trim();
    if (index === 0 && trimmed === "---") continue;
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fenceMatch[1]!;
      } else if (fenceMatch[1] === fenceMarker) {
        inFence = false;
        fenceMarker = "";
      }
      continue;
    }
    if (inFence) continue;
    const headerMatch = /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headerMatch) headers.push(headerMatch[2]!.trim());
  }
  return headers;
}

export function countLines(content: string): number {
  const stripped = content.replace(/\n+$/, "");
  return stripped ? stripped.split("\n").length : 0;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function indexSkill(entry: SkillCatalogEntry): {
  idTokens: Set<string>;
  nameTokens: Set<string>;
  descriptionTokens: Set<string>;
  headerTokens: Set<string>;
} {
  return {
    idTokens: fieldTokenSet(entry.id),
    nameTokens: fieldTokenSet(entry.name),
    descriptionTokens: fieldTokenSet(entry.description),
    headerTokens: fieldTokenSet(extractHeaders(entry.content).join("\n"))
  };
}

function scoreSkill(index: ReturnType<typeof indexSkill>, uniqueTokens: readonly string[]): number {
  let score = 0;
  for (const token of uniqueTokens) {
    if (tokenMatches(index.idTokens, token)) score += 3;
    if (tokenMatches(index.nameTokens, token)) score += 2;
    if (tokenMatches(index.descriptionTokens, token)) score += 2;
    if (tokenMatches(index.headerTokens, token)) score += 1;
  }
  return score;
}

/**
 * Selección determinista por rol y tarea sobre el catálogo dado. Función
 * pura: mismas entradas ⇒ mismas salidas, incluidos los fallback.
 */
export function selectSkillsForRoleAndTask(
  catalog: readonly SkillCatalogEntry[],
  role: string,
  task: string
): SkillSelection {
  const taskSha256 = sha256Hex(task);
  const uniqueTokens = [...new Set(tokenize(role + " " + task))];
  const indexes = new Map<string, ReturnType<typeof indexSkill>>();
  const scored = catalog.map((entry) => {
    const index = indexes.get(entry.id) ?? indexSkill(entry);
    indexes.set(entry.id, index);
    return { entry, score: scoreSkill(index, uniqueTokens) };
  }).sort((a, b) => b.score - a.score || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
  const references: SkillReference[] = scored.map((item) => ({
    id: item.entry.id,
    path: item.entry.path,
    sha256: item.entry.sha256,
    lineCount: item.entry.lineCount,
    score: item.score
  }));

  const payload = (
    mode: "selected" | "full",
    fallback: boolean,
    reason: string,
    selected: SelectedSkill[]
  ): SkillSelection => ({
    version: SELECTIVE_CONTEXT_VERSION,
    mode,
    fallback,
    reason,
    role,
    taskSha256,
    selected,
    references
  });

  if (!catalog.length) {
    return payload("full", true, "catalogo_vacio: no se pudo leer ninguna skill del directorio de skills.", []);
  }
  if (!scored.length || scored.every((item) => item.score === 0)) {
    return payload("full", true, "sin_coincidencias: ningún token del rol o de la tarea coincide con el catálogo.", []);
  }
  const top = scored[0]!.score;
  if (top < MIN_TOP_SCORE) {
    return payload("full", true,
      `puntuacion_insuficiente: la mejor puntuación (${top}) está por debajo del mínimo (${MIN_TOP_SCORE}).`, []);
  }
  const candidates = scored.filter((item) => item.score >= MIN_SELECTED_SCORE).slice(0, MAX_SELECTED_SKILLS);
  if (scored.length > MAX_SELECTED_SKILLS && candidates.length === MAX_SELECTED_SKILLS &&
      scored[MAX_SELECTED_SKILLS - 1]!.score === scored[MAX_SELECTED_SKILLS]!.score) {
    return payload("full", true,
      "empate_en_corte: hay empate de puntuación en el límite de 3 skills; la selección no es demostrable.", []);
  }
  const selected: SelectedSkill[] = candidates.map((item) => ({
    id: item.entry.id,
    path: item.entry.path,
    name: item.entry.name,
    description: item.entry.description,
    content: item.entry.content,
    lineStart: 1,
    lineEnd: item.entry.lineCount,
    lineCount: item.entry.lineCount,
    sha256: item.entry.sha256,
    score: item.score
  }));
  return payload("selected", false,
    `seleccion_demostrable: mejor puntuación ${top} >= ${MIN_TOP_SCORE} y corte de ${MAX_SELECTED_SKILLS} sin empate.`,
    selected);
}

/** Raíces de skills indexadas, en orden de precedencia (la primera gana por id). */
const SKILL_ROOT_SEGMENTS: readonly string[] = [
  ".opencode/skills",
  ".agents/skills",
  "native/plugin/skills",
  "skills"
];

const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Lee el catálogo real de la fábrica indexando múltiples raíces, en orden de
 * precedencia: `.opencode/skills`, `.agents/skills`, `native/plugin/skills` y
 * `skills` (relativas a `factoryRoot`). El primer id observado gana (dedupe
 * entre raíces). Para cada subdirectorio con id válido se intenta primero
 * `<raíz>/<id>/reference/SKILL.md` (layout construido, con el original
 * preservado) y, si falta, `<raíz>/<id>/SKILL.md` (layout fuente y punteros).
 * El catálogo final se ordena por id ascendente. Tolera raíces inexistentes y
 * errores de lectura devolviendo las entradas legibles (o catálogo vacío: la
 * selección resultante será fallback seguro).
 */
export async function loadSkillCatalog(factoryRoot: string): Promise<SkillCatalogEntry[]> {
  const byId = new Map<string, SkillCatalogEntry>();
  for (const segments of SKILL_ROOT_SEGMENTS) {
    const skillsDir = `${factoryRoot}/${segments}`;
    let children;
    try {
      children = await readdir(skillsDir, { withFileTypes: true });
    } catch {
      // Raíz inexistente o ilegible: se continúa con la siguiente sin abortar.
      continue;
    }
    for (const child of children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!child.isDirectory()) continue;
      if (!SKILL_ID_PATTERN.test(child.name)) continue; // id inválido: ignorado.
      if (byId.has(child.name)) continue; // El id ya fue indexado por una raíz previa.
      let file: string | null = null;
      let content: string | null = null;
      for (const candidate of [`${skillsDir}/${child.name}/reference/SKILL.md`, `${skillsDir}/${child.name}/SKILL.md`]) {
        try {
          content = await readFile(candidate, "utf8");
          file = candidate;
          break;
        } catch {
          // Layout ausente: se prueba el siguiente candidato.
        }
      }
      if (content === null || file === null) continue; // Skill ilegible: se excluye sin abortar.
      const meta = parseFrontmatter(content);
      byId.set(child.name, {
        id: child.name,
        path: relative(factoryRoot, file).replaceAll("\\", "/"),
        name: meta.name || child.name,
        description: meta.description,
        content,
        sha256: sha256Hex(content),
        lineCount: countLines(content)
      });
    }
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function formatSelectionBody(selection: SkillSelection): string {
  const lines: string[] = [];
  lines.push(
    "Modo: " + selection.mode + " · Rol: " + selection.role +
    " · Selección determinista por rol y tarea (SHA-256 de la tarea: " + selection.taskSha256 + ").");
  selection.selected.forEach((skill, position) => {
    lines.push("");
    lines.push("SKILL " + (position + 1) + "/" + selection.selected.length + ": " + skill.id +
      " · puntuación " + skill.score);
    lines.push("Fuente: " + skill.path + " · Líneas " + skill.lineStart + "-" + skill.lineEnd +
      " · SHA-256: " + skill.sha256);
    lines.push("CONTENIDO ÍNTEGRO:");
    lines.push(skill.content.trimEnd());
  });
  lines.push("");
  lines.push("REFERENCIAS DEL CATÁLOGO COMPLETO (verificables, contenido no adjuntado):");
  for (const reference of selection.references) {
    lines.push("- " + reference.id + " · " + reference.path + " · SHA-256: " + reference.sha256 +
      " · Líneas: " + reference.lineCount + " · Puntuación: " + reference.score);
  }
  return lines.join("\n");
}

export interface SelectiveSkillContextReport {
  /** Texto listo para el prompt; "" si fallback o error (el runtime conserva el contexto original). */
  context: string;
  selection: SkillSelection;
  /**
   * Ids de skills seleccionadas cuyo contenido íntegro YA estaba presente en
   * `options.existingText` y por tanto no se re-adjunta (dedupe exacto).
   * Solo se incluye cuando hubo dedupe no vacío.
   */
  deduplicatedSkillIds?: string[];
  /**
   * Ids de skills que iban a adjuntarse y quedaron fuera porque el bloque
   * formateado excedía `options.maxBlockChars`. Solo en fallback de margen.
   */
  omittedByBudget?: string[];
  /** Longitud del bloque formateado cuando se adjunta un bloque no vacío. */
  blockChars?: number;
}

/** Opciones ADITIVAS del reporte: sin ellas la salida es idéntica a la histórica. */
export interface SelectiveContextOptions {
  /**
   * Texto existente sobre el que se deduplica: toda skill cuyo contenido
   * íntegro (coincidencia exacta, sin normalizar) ya esté presente NO se
   * re-adjunta y su id se registra en `deduplicatedSkillIds`.
   */
  existingText?: string;
  /**
   * Máximo de caracteres del bloque adjuntado. Si el bloque formateado
   * excede el margen se declara fallback (`bloque_excede_margen`) y no se
   * adjunta nada; el runtime conserva el texto original.
   */
  maxBlockChars?: number;
}

/**
 * Calcula la selección y devuelve el reporte completo para trazabilidad del
 * ledger. Los errores de lectura se degradan a fallback seguro con `context: ""`.
 *
 * Sin `options` (o sin `existingText`/`maxBlockChars`) la salida es EXACTAMENTE
 * la histórica `{ context, selection }`, sin campos extra. Las opciones solo
 * añaden dedupe exacto, control de margen y métricas (`blockChars`).
 */
export async function buildSelectiveSkillContextReport(
  factoryRoot: string,
  role: string,
  task: string,
  options: SelectiveContextOptions = {}
): Promise<SelectiveSkillContextReport> {
  const existingText = typeof options?.existingText === "string" && options.existingText !== ""
    ? options.existingText
    : undefined;
  const hasAdditiveOptions = existingText !== undefined || options?.maxBlockChars !== undefined;
  try {
    const catalog = await loadSkillCatalog(factoryRoot);
    const selection = selectSkillsForRoleAndTask(catalog, role, task);
    let selected = selection.selected;
    let deduplicatedSkillIds: string[] | undefined;
    // Dedupe exacto e íntegro: solo se excluye la skill cuyo contenido
    // completo ya está presente en el texto existente (sin trim ni
    // normalización); un fragmento parcial NO deduplica.
    if (existingText !== undefined && selected.length) {
      const removed = selected.filter((skill) => existingText.includes(skill.content)).map((skill) => skill.id);
      if (removed.length) {
        const remaining = selected.filter((skill) => !existingText.includes(skill.content));
        if (!remaining.length) {
          return {
            context: "",
            selection: {
              ...selection,
              mode: "full",
              fallback: true,
              reason: "dedupe_completo: todo el contenido de las skills seleccionadas ya está presente íntegro en el texto existente; no se re-adjunta nada.",
              selected: []
            },
            deduplicatedSkillIds: removed
          };
        }
        selected = remaining;
        deduplicatedSkillIds = removed;
      }
    }
    if (selection.mode !== "selected" || !selected.length) {
      // Fallback natural (o dedupe imposible): salida histórica, sin campos extra.
      return { context: "", selection };
    }
    const effectiveSelection = selected === selection.selected
      ? selection
      : { ...selection, selected };
    const context = formatSelectionBody(effectiveSelection);
    const maxBlockChars = options.maxBlockChars;
    if (maxBlockChars !== undefined) {
      if (typeof maxBlockChars !== "number" || !Number.isInteger(maxBlockChars) || maxBlockChars < 1) {
        return {
          context: "",
          selection: {
            ...effectiveSelection,
            mode: "full",
            fallback: true,
            reason: "margen_invalido: maxBlockChars debe ser un entero finito >= 1; no se adjunta nada.",
            selected: []
          },
          ...(deduplicatedSkillIds ? { deduplicatedSkillIds } : {})
        };
      }
      if (context.length > maxBlockChars) {
        return {
          context: "",
          selection: {
            ...effectiveSelection,
            mode: "full",
            fallback: true,
            reason: "bloque_excede_margen: el bloque formateado (" + context.length +
              " caracteres) excede el margen máximo (" + maxBlockChars + "); no se adjunta nada y el runtime conserva el texto original.",
            selected: []
          },
          omittedByBudget: selected.map((skill) => skill.id),
          ...(deduplicatedSkillIds ? { deduplicatedSkillIds } : {})
        };
      }
    }
    return {
      context,
      selection: effectiveSelection,
      ...(hasAdditiveOptions ? { blockChars: context.length } : {}),
      ...(deduplicatedSkillIds ? { deduplicatedSkillIds } : {})
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      context: "",
      selection: {
        version: SELECTIVE_CONTEXT_VERSION,
        mode: "full",
        fallback: true,
        reason: "error_lectura: " + message,
        role,
        taskSha256: sha256Hex(task),
        selected: [],
        references: []
      }
    };
  }
}

/**
 * Devuelve el bloque de contexto selectivo listo para el prompt SOLO si la
 * selección es segura. Si hay fallback o error devuelve "" y el runtime
 * conserva el contexto original sin cambios.
 */
export async function buildSelectiveSkillContext(
  factoryRoot: string,
  role: string,
  task: string,
  options: SelectiveContextOptions = {}
): Promise<string> {
  return (await buildSelectiveSkillContextReport(factoryRoot, role, task, options)).context;
}
