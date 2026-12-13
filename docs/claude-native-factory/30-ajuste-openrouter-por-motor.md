# 30 — Ajuste: favoritos de OpenRouter por motor (cierre económico RC8)

> Ajuste adicional al cierre de configuración económica de RC8 (doc 29), sin
> nueva versión ni misión. La propuesta definitiva se actualiza en el mismo
> archivo; sigue **sin aplicar**. Sin certificación integral.

## Verificación de precios (catálogo público de OpenRouter, 2026-12-13)

| Modelo | Prompt $/1M | Completion $/1M | Tools en catálogo | Clase |
|---|---|---|---|---|
| `meta/muse-ember-1.1:free` | 0 | 0 | sí | **free** |
| `deepseek/deepseek-v4.1-flash` | 0.14 | 0.42 | sí | known (pago bajo) |
| `z-ai/glm-5.3-flash` | 0.074 | 0.24 | sí | known (pago bajo) |
| `xiaomi/mimo-v2.6-flash` | 0.14 | 0.28 | sí | known (pago bajo) |

No existen variantes `:free` de DeepSeek/GLM/MiMo Flash en el catálogo
consultado. Económico ≠ gratuito: los tres Flash tienen coste adicional real.

## Persistencia y bloqueo

- Favoritos (27): Claude/OpenRouter = **solo** `meta/muse-ember-1.1:free`
  (`economy`). OpenCode/OpenRouter = Ember (`economy`, activo) +
  DeepSeek/GLM/MiMo Flash (`balanced`, **pendientes**).
- Los tres modelos de pago quedan registrados con `status=disabled` y coste
  `known` con sus precios reales: la política `subscription+free` los excluye
  además por clase. Ninguna ruta (Claude u OpenCode) puede seleccionarlos
  automáticamente; habilitarlos exige verificación de ruta + autorización
  humana de coste por `models.py` (export → editar → import con doble hash).
  El proveedor OpenRouter conserva `harness=claude`: no se usa `any` como
  atajo; la ruta OpenCode→OpenRouter queda pendiente de verificación separada
  (su credencial existe en el ejecutor, pero no se gastó inferencia de pago
  para probarla).
- Cadenas `preferredModels` de OpenCode: segmento OpenRouter en el orden del
  propietario (DeepSeek → GLM → MiMo → Ember), inertes mientras estén
  deshabilitados. Las de Claude no incluyen ningún Flash de OpenRouter.
- Todo lo demás del doc 29 se conserva (proveedores, favoritos,
  asignaciones originales intactas, predeterminado economic, contingencias).

## Propuesta actualizada (sigue sin aplicar)

Mismo archivo `~/.local/state/factory-gateway/proposals/model-proposal-economico-definitivo.json`
(`validate` OK: 27 favoritos, 22 modelos, 7 asignaciones; preview
«Asignaciones: cambios 0»):

| Hash | Valor |
|---|---|
| `configHash` | `2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c` (sin cambio: el canónico no se tocó) |
| `proposalHash` | `b8e4ad0dfb437bcd57cc9ba5a28297239db75d050a25fff328be18623da92953` |

El `proposalHash` del doc 29 (`4fe61441…`) queda obsoleto. Comando humano
exacto de aplicación (solo el propietario):

```bash
python3 native/models.py import --state-dir ~/.local/state/factory-gateway \
  --file ~/.local/state/factory-gateway/proposals/model-proposal-economico-definitivo.json \
  --apply --expect-hash 2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c \
  --expect-proposal-hash b8e4ad0dfb437bcd57cc9ba5a28297239db75d050a25fff328be18623da92953
```

## Verificación

- Test de mecanismo actualizado (`test_rc9_economic_mechanism_on_copy`):
  favoritos Claude/OpenRouter = solo Ember; OpenCode/OpenRouter = Ember +
  DeepSeek de pago pendiente; `route_select` de Claude nunca considera el
  modelo de pago deshabilitado. Suite completa en verde (ver commit).
- `/factory:setup` y README documentan la restricción por motor y el bloqueo.
- Sin costes habilitados, sin Use Balance, sin cambio de motor, sin auditoría
  cloud nueva.
