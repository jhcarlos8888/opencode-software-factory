# Manual de configuración de modelos — Native Edition

## Autoridad y precedencias
1. **SQLite aislada** (`<state-dir>/control-center/control-center.sqlite`, tablas `favorite_models` y `agent_assignments`) — fuente operativa autoritativa de la Native Edition.
2. **JSON versionado** (`native/models.py export`) — representación legible/exportable/importable; NO es una segunda autoridad: solo surte efecto al importarlo por la CLI humana.
3. **Favoritos** = preferencias guardadas (no disponibilidad). **Catálogo** (`models.py catalog`, caché `model-catalog.json`) = modelos *declarados* por la CLI `opencode models`; una entrada NO demuestra cuota ni disponibilidad real.
4. **Asignación** = motor+modelo por especialista (7: architect, build, implementer, reviewer, tester, reverse, cloud-arbiter). **Modelo efectivo** = el asignado si la ruta lo ejecuta (OpenCode); para especialistas `claude`, el subagente nativo hereda el modelo de la sesión (no se afirma un modelo concreto no observado). **Modelo observado** = solo el que reporta telemetría runtime de una ejecución real/contrato.

Sin credenciales en el JSON (la validación rechaza claves `*key*/*token*/*secret*/*password*/*credential*`).

## Flujo humano (único canal de aplicación)
```bash
# 1. Exportar estado vigente (BD aislada; --state-dir canónico, sin symlinks, fuera del estado activo)
python3 native/models.py export --state-dir <STATE_DIR> --out config.json
# 2. Editar config.json (favoritos = conjunto COMPLETO; asignaciones ausentes se conservan)
python3 native/models.py validate --file config.json
# 3. Preview (estado PREPARADA): muestra diff y configHash; no escribe
python3 native/models.py import --state-dir <STATE_DIR> --file config.json
# 4. Aplicar (estado APLICADA) solo con el hash revisado del preview:
python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py import --state-dir <STATE_DIR> --file config.json --apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>
#    → transacción BEGIN IMMEDIATE; respaldo previo model-config-backup-*.json (0600, O_EXCL, sin sobrescritura) en <STATE_DIR>
# 5. Revertir:
python3 native/models.py revert --state-dir <STATE_DIR> --backup model-config-backup-<...>.json
```
`--apply` exige AMBOS hashes: `--expect-hash` (estado anterior, detecta concurrencia) y `--expect-proposal-hash` (contenido exacto revisado, detecta alteración de la propuesta). Ninguno por sí solo es autorización. Ninguna herramienta MCP ni argumento de modelo aplica cambios; `/factory:models|favorites|assign|profile` solo consultan (`get_model_config`) y preparan JSON.

## Migración desde la fábrica original (solo lectura, nunca automática)
```bash
python3 native/models.py migrate-from-original --out migracion.json   # WAL mode=ro; solo favoritos+asignaciones
python3 native/models.py import --state-dir <STATE_DIR> --file migracion.json        # preview+diff
python3 native/models.py import --state-dir <STATE_DIR> --file migracion.json --apply --expect-hash <hash>
```
No copia sesiones, historiales, credenciales ni grants. La operación es reversible con el respaldo generado.

## Perfiles (/factory:profile)
`economic|balanced|premium|custom` en el campo `profiles` del JSON exportado: plantillas **vacías** (sin marcadores) que el usuario rellena por especialista con modelIds de favoritos. Distintos de los perfiles de conexión (`profiles.json` del adaptador OpenCode: `opencode-go`/`anthropic`…). Nunca se activan automáticamente.

## Validación de estructura
Engine ∈ {opencode, claude}; tier ∈ {economy, balanced, premium}; asignaciones opencode exigen `proveedor/modelo`; duplicados, claves desconocidas, `enabled` no booleano y marcadores `CAMBIAR_*` se rechazan. Los snapshots de rondas ya creadas no cambian al importar (identidad histórica inmutable, verificada en `test_model_config_management`).

## Fase 3: administración del registro (CLI humana)
`discover --file fixture|opencode models` (declarado, deshabilitado) · `provider-connect --provider P --kind K --connection-ref env:NOMBRE` (solo referencia; el secreto jamás entra por CLI) · `provider-revoke` (enabled=0 y referencia eliminada) · `quota-view` (registro+cooldowns; catálogo ≠ disponibilidad) · `decisions-view` · `recover-model --reason` (único canal de reactivación). Los comandos conversacionales solo consultan/preparan; aplicar cambios de modelos pasa por esta CLI.
