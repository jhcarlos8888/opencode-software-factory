# 41 — P1: Contexto selectivo de skills RC8

> Objetivo: que cada especialista reciba solo las skills pertinentes a su rol
> y tarea, con selección DETERMINISTA sobre el catálogo real y evidencia
> íntegra verificable. Fallback honesto: si no hay selección demostrable, el
> runtime conserva el contexto original sin recortes.

## 1. Implementación

Verificada en dos variantes con las mismas reglas:

- TS: `control-center/src/api/selective-context.ts`
- CLI portable: `scripts/selective-context.py`

La selección es léxica y determinista, por rol y tarea, sobre el catálogo real
de skills de la fábrica. La variante TS (`loadSkillCatalog`) indexa el
catálogo MULTI-RAÍZ (ver §2); la variante Python CLI
(`scripts/selective-context.py`, actualizada en esta serie) sigue
indexando solo `.opencode/skills`.

## 2. Inventario del catálogo (verificado)

El proyecto tiene 16 archivos `SKILL.md` en total:

- 12 en `.opencode/skills` (continuous-workflow, dependency-audit,
  implementation-plan, independent-review, java-build-quality,
  metric-collector, project-discovery, security-audit, security-scan,
  spring-boot-architecture, systematic-debugging, test-and-repair).
- 1 en `.agents/skills` (`reverse-engineer-anything`).
- 3 en `native/plugin/skills` (`plan`, `status`, `workflow`).

El cargador TS (`loadSkillCatalog`, verificado) indexa las 4 raíces en orden
de precedencia: `.opencode/skills`, `.agents/skills`, `native/plugin/skills`
y `skills` (relativas a la raíz de la fábrica). Dedupe por `id` (gana la
primera raíz donde aparece), ids válidos `/^[a-z0-9][a-z0-9-]{0,63}$/`
(inválidos ignorados), lectura de `<raíz>/<id>/reference/SKILL.md` si existe
y si no `<raíz>/<id>/SKILL.md` (cubre el layout construido y el fuente), y
catálogo final ordenado por `id`. Resultado real: **16 skills indexadas**.

El CLI de Python (`scripts/selective-context.py`) sigue indexando únicamente
las 12 skills de `.opencode/skills`; su suite pasa 10/10. La indexación de 16
skills es de la variante TS. No existe selección de skills vía MCP.

## 3. Reglas de selección (idénticas en TS y Python)

- Puntuación por token normalizado (sin acentos, minúsculas, sin stopwords,
  longitud `>= 3`, con tolerancia de singular): 3 puntos por coincidencia en
  el `id` de la skill, 2 en `name`, 2 en `description`, 1 en encabezados
  `#`/`##`.
- Máximo 3 skills seleccionadas (`MAX_SELECTED_SKILLS = 3`).
- `MIN_TOP_SCORE = 6`: la mejor puntuación debe alcanzar el mínimo para que
  la selección sea demostrable.
- `MIN_SELECTED_SCORE = 3`: puntuación mínima por skill seleccionada.
- Corte limpio: sin empate en el corte de 3.

Fallback declarado (`mode: "full"`, `fallback: true`, motivo explícito) en
todos estos casos: sin coincidencias, puntuación baja por debajo de
`MIN_TOP_SCORE`, empate en el corte, catálogo vacío o error de lectura. En
fallback NO se recorta ni adjunta nada: el runtime conserva el contexto
original.

## 4. Evidencia adjunta íntegra y procedencia

- El contenido de las skills seleccionadas se adjunta ÍNTEGRO (nunca
  recortado a líneas o caracteres), con ruta relativa, rango de líneas real
  y SHA-256.
- TODAS las entradas del catálogo reciben referencias verificables
  (`id`, `path`, `sha256`, `lineCount`, `score`).
- La tarea cruda jamás se emite en la salida: solo su SHA-256.

## 5. Integración (opt-in)

- El perfil del harness adaptativo incorpora el campo opcional
  `selectiveContext?: boolean` (`control-center/src/api/adaptive-harness.ts`);
  `resolveAdaptiveHarness(true)` lo activa junto al resto del harness.
- En la ejecución, el bloque se construye con
  `buildSelectiveSkillContextReport(...)` y la selección o el fallback se
  registran en el log de la ejecución (nivel `success` o `warning`).
- El contexto de fallback es `""`: el prompt queda EXACTAMENTE igual que la
  línea base (byte-idéntico). No se añade un segundo orquestador, ni un
  agente/modelo/MCP nuevo.

### 5.1 Opciones aditivas del reporte (dedupe exacto y límite de bloque)

`buildSelectiveSkillContextReport(factoryRoot, role, task, options?)` acepta
`SelectiveContextOptions { existingText?, maxBlockChars? }` (aditivas; sin
opciones —o `{}`— la salida sigue siendo exactamente `{context, selection}`):

- **Dedupe EXACTO e íntegro**: si `existingText` es un string no vacío, toda
  skill cuyo contenido completo ya esté presente
  (`existingText.includes(skill.content)`, sin trim ni normalización) no se
  re-adjunta y su id se registra en `deduplicatedSkillIds`. Si tras dedupe no
  queda ninguna seleccionada ⇒ fallback con motivo `dedupe_completo:` y
  referencias del catálogo intactas. Un fragmento parcial NO deduplica.
- **Límite de bloque**: si el bloque formateado no vacío excede
  `maxBlockChars` (entero ≥ 1) ⇒ fallback con motivo `bloque_excede_margen:`
  (incluye longitudes), `context: ""` y `omittedByBudget` con los ids que
  iban a adjuntarse. Un `maxBlockChars` inválido ⇒ fallback `margen_invalido:`.
- El reporte añade métricas opt-in (`deduplicatedSkillIds`, `omittedByBudget`,
  `blockChars`) solo cuando corresponden; la tarea cruda jamás viaja en la
  salida (solo SHA-256).

### 5.2 Cableado nativo opt-in (`FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1`)

`native/runtime/optimization.mts` (`composeNativeDelegationPrompt`) compone,
SOLO con el flag activo, `instructions + prefijo selectivo + suffix`, donde el
prefijo literal es `\n\nCONTEXTO SELECTIVO DE SKILLS (EVIDENCIA ÍNTEGRA CON
PROCEDENCIA):\n` y el bloque se inserta ANTES del sufijo (el sufijo del
HANDOFF-ID se conserva literalmente). Margen total:
`FACTORY_NATIVE_ADAPTIVE_PROMPT_MAX_CHARS` o 90000 por defecto. Ante
selección no demostrable, margen insuficiente o error, el prompt final queda
byte-idéntico al baseline (`instructions + suffix`) y las métricas declaran
`fallback: true` con motivo explícito. Las métricas no contienen contenido
crudo del prompt, la tarea ni las skills (solo ids, longitudes y motivos). El
cableado real de delegaciones (planner/ledger/delegate) se documenta en los
docs 42 y 43.

## 6. Validación

```bash
control-center/node_modules/.bin/tsx --test control-center/src/api/selective-context.test.ts
# Resultado: 19/19 PASS (12 heredados + 7 nuevos: catálogo multi-raíz real de
# 16 skills, precedencia/dedupe entre raíces, layout construido, dedupe exacto
# vs fragmento, límite de bloque y conservación exacta del reporte sin options).

python3 scripts/selective-context.test.py
# Resultado: 10/10 PASS (variante Python CLI; indexa solo `.opencode/skills`).
```

La prueba P4 `test_native_optimization_delegate_mock_and_prompt`
(`native/test_pilot.py`, contra el artefacto construido) verifica además el
prompt selectivo real: con flag OFF es byte-idéntico al baseline; con flag ON
comienza con las instrucciones, contiene el prefijo literal, termina con el
sufijo + handoffId preservado, adjunta el contexto al especialista correcto
(`optimization.mode:"selected"`, métricas coherentes) y degrada a fallback por
margen con prompt idéntico al baseline.

Alcance verificado de las pruebas: cortes y umbrales, máximo de 3 skills,
fallback por catálogo vacío, errores de lectura/uso con código de salida 2,
entrada de tarea desde archivo, y que el prompt con `selectiveContext` vacío
o en fallback es idéntico al baseline.
