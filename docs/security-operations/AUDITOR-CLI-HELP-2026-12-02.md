# Auditor: consulta de ayuda de OpenCode — 2026-12-02

Incidente: ejecución 87df4f21-e731-477c-8d8a-bde27bd23a62. La consulta
de ayuda absoluta de OpenCode produjo una decisión humana y el temporizador
canceló la ronda a los 300 segundos. El historial permanece inalterado.

Nueva regla: solo la consulta absoluta de ayuda del ejecutable instalado,
con raíz canónica y evidencia nativa exacta, para perfiles workspace-write.
Sin PATH ambiguo, comodines, cambios de entorno, redirecciones o argumentos
adicionales. No amplía perfiles read-only ni approval-required. Los bloqueos
de seguridad conservan precedencia. No concede autorizaciones persistentes
ni evita la revisión de operaciones desconocidas.

El replay de la solicitud histórica y su entrada nativa produjo auto;
sin evidencia nativa produjo human. Pruebas positivas y negativas de ambos
motores. No se inició otra sesión facturable para repetir el incidente.

El control de dependencias detectó GHSA-ghv9-86vm-4v8m en cross-spawn 7.0.6.
Actualización acotada del lockfile a 7.1.2. npm audit: 0 vulnerabilidades.
Verificación: 608 API + 22 Node + 25 Python = 655 PASS; typecheck, build,
validadores oficiales, dependencias y self-test del instalador PASS.

Despliegue sin ejecuciones activas; modelos e historial conservados.

Respaldo: service-backups/control-center.before-cli-help-20261202-092528.sqlite (0600).
Build verificado: sha256:94194fba94aa73b2167a9c22647b851394eefef7460329507b26b7371a2691bc.
Integridad: {'quickCheck': 'ok', 'foreignKeyViolations': 0, 'executions': 62, 'assignments': 7, 'audits': 5, 'verifiedRemediations': 1}.
