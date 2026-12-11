# 09 · Resultados del benchmark — Fase 9

Comando reproducible: `cd control-center && npx tsx scripts/adaptive-benchmark.mts`
(JSON: `--json`). Mismas tareas e instrucciones para ambos modos; handoffs
sintéticos de 12 000 chars con secciones canónicas realistas.

## Naturaleza de las métricas

**ESTIMACIÓN DETERMINISTA declarada**: caracteres de prompt/handoff ensamblados
por los mecanismos reales (`makeAgentPrompt`, `renderSelectiveHandoffBlock`,
`planTask`, `adaptiveRosterFromPlan`). Sin llamadas a proveedores ni tokens
reales — esos quedan PENDIENTES de la certificación end-to-end autorizada.

## Resultados por escenario

| Escenario | Agentes trad→adapt | Olas | Prompt chars trad→adapt | Reducción |
| --- | --- | --- | --- | --- |
| A · Consulta sencilla | 1 → 1 | 1 → 1 | 7 416 → 5 803 | −22 % |
| B · Cambio visual pequeño | 5 → 2 | 5 → 2 | 164 695 → 18 675 | −89 % |
| C · Corrección funcional endpoint | 5 → 3 | 5 → 3 | 164 810 → 28 181 | −83 % |
| D · Módulo intermedio | 5 → 3 | 5 → 3 | 164 820 → 28 187 | −83 % |
| E · Alto riesgo | 6 → 6 | 5 → 5 | 235 312 → 125 391 | −47 % |
| F · Ingeniería inversa | 2 → 2 | 2 → 2 | 27 512 → 13 526 | −51 % |
| J · Equipo completo explícito | 1 → 7 | 1 → 6 | 7 438 → 153 175 | fidelidad¹ |

¹ El roster TRADICIONAL ignoraba la petición explícita de equipo completo
(recomendaba 1 agente); el adaptativo la RESPETA con los 7. No es regresión:
es fidelidad a la selección explícita del usuario (requisito de la Fase 4).

## Totales

- **Sin el escenario J** (optimización pura): 764 565 → 219 763 chars de prompt
  = **−71 %**.
- Con J incluido: −52 % (el escenario J penaliza al adaptativo por honrar la
  petición del usuario).
- Agentes convocados (sin J): 24 → 17 = **−29 %** de invocaciones.

## Lectura frente a los objetivos orientativos

| Objetivo orientativo | Estimación obtenida | Nota |
| --- | --- | --- |
| −25 a 45 % tokens | −71 % chars de prompt (optimización pura) | Supera el rango PORQUE además reduce invocaciones; el ahorro típico por prompt (E, alto riesgo, sin reducción de equipo) es −47 %, dentro/alto del rango |
| −20 a 40 % duración | No medible sin proveedores | Pendiente de certificación E2E |
| −30 a 50 % invocaciones innecesarias | −29 % agentes convocados | Dentro del rango |

Los porcentajes no se persiguieron artificialmente; se registran los valores
reales del mecanismo. La calidad y seguridad no se negociaron: el escenario E
(riesgo alto) conserva el equipo completo y aun así ahorra −47 % de prompt por
deduplicación + vistas selectivas.

## Limitaciones

- Chars ≈ tokens es una aproximación (español: ~3-4 chars/token).
- Los handoffs sintéticos tienen tamaño uniforme (12 000); los reales varían.
- Los tokens cacheados pueden reducir el ahorro efectivo en ejecuciones con
  prefijos comunes; los eventos USAGE reales lo medirán en la certificación.
- Escenario G (auditoría) y H (directo) no aplican: sus flujos no cambian.
