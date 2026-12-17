# 46 — Aceptación real de contingencia gratuita RC8

Fecha: 2026-12-17. Runtime instalado del commit 848f0c2, inventario 111/111.
Este informe actualiza el estado operativo de los docs 38 y 45, que conservan
sus afirmaciones históricas. Las pruebas siguientes utilizan datos sintéticos
y bases aisladas; no certifican producción ni modifican la base canónica.

## Evidencia de modelos y catálogo

Se ejecutaron 26 sondas CLI de lectura de archivo y reproducción exacta de un
marcador: 17 aprobadas, 5 timeout, 2 bloqueos de privacidad, 1 modelo no
disponible y 1 respuesta incorrecta. Los 17 éxitos reportaron coste cero en
los eventos de consumo registrados. El resultado de CLI no demuestra por sí
solo paridad del SDK Claude, ejecución mediante gateway ni autorización de
datos empresariales. No se habilitó facturación adicional.

- OpenCode Free: 10/11; Tidepool Alpha respondió modelo no disponible.
- OpenCode Go: SubQ Savant Free aprobó; Beam e Iceman Contributor bloqueados
  por la política de privacidad, que no se modificó.
- OpenRouter: 5/10; Nemotron Lightning, Super VL, Ultra, Nano Omni y Flint.
  Gemma 4 26B/31B y Toolcall/Toolcall Fast agotaron el tiempo; LFM 3 1.7B
  leyó el archivo pero no devolvió el marcador exacto.
- NVIDIA: Nemotron 3.5 Lightning aprobó; GLM-5.3 Flash timeout.
- Groq: no se ejecutó inferencia por falta de confirmación de plan sin cargos.

## Ronda mixta de siete especialistas

Run: 484eec7e-fbfc-4fbb-a9b6-76aefedfffc1.
Thread: 21bf06c3-5886-49e4-ba0a-98c81b94cc85.

| Especialista | Motor | ID exacto |
|---|---|---|
| architect | Claude | lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround |
| build | OpenCode | opencode/deepseek-v4.1-flash-free |
| implementer | OpenCode | opencode/mimo-v2.6-flash-free |
| reverse | OpenCode | opencode/deepseek-v4.1-flash-free |
| tester | OpenCode | opencode/deepseek-v4.1-flash-free |
| reviewer | Claude | lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround |
| cloud-arbiter | Claude | lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround |

Siete delegaciones reales, 7 informes originales recuperados y verificados
SHA-256, 8 reservas liquidadas, 3 credenciales efímeras revocadas, 1/1 prueba
unitaria independiente, 53,359 s. Se comprobó transmisión por handoffRefs
de un marcador aleatorio entre motores; el Tester además leyó el archivo
original. Datos sintéticos, sandbox ro, sin uso de Go ni coste externo
reportado. El operador de pruebas invocó las herramientas MCP en orden;
no se certificó planificación autónoma del coordinador en esta ronda.

Entrada/salida: LM Studio 14.977/164; OpenCode 7.700/193. Los contadores
de caché y razonamiento son separados; no sumar como gasto monetario.
La primera ronda 19a56b3f falló por una línea vacía adicional. Se conservó y
se lanzó una nueva ronda con criterio de formato que ignora líneas vacías
sin admitir otro contenido. Los hashes verificaron el texto original íntegro.
Las rondas previas de OpenCode conservaron fallos funcionales de MiMo
(cabecera en lugar del dato) y de Tester con Hy4/Ember (sin texto final).
No se repitieron operaciones de escritura de resultado incierto.

## Aceptación de edición real

Run: 5b1b5723-663a-4002-a8c5-e3f432baf008.

Proyecto sintético Python: total(a,b) restaba en vez de sumar. El harness
autorizado confirmó 2/2 pruebas fallidas. Primero se verificó que un grant ro
bloqueaba la edición antes de reservar tokens. Con grant rw limitado al
proyecto, el Implementador DeepSeek Free cambió solo calculator.py a
return a + b. Se revocó rw antes de la revisión; pruebas y configuración
conservaron sus hashes. El harness independiente obtuvo 2/2 aprobadas y el
Tester DeepSeek Free confirmó la corrección con lectura de ambos archivos.
Handoffs 2/2, reservas liquidadas 2/2, coste reportado cero y grants
revocados. No se concedió acceso a código empresarial.
Entrada/salida observada: Implementador 2757/238; Tester 2347/203.
La prueba demuestra reparación acotada, no construcción Java ni auditoría
integral con la nueva combinación.

## Propuesta de contingencia y límites

La propuesta local de registro conserva 27 favoritos, 7 asignaciones,
proveedores y preferencias existentes, y perfiles economic/balanced/premium.
Usa el perfil custom previamente vacío para las siete asignaciones de la
tabla; añade diez candidatos deshabilitados. DeepSeek y MiMo tienen evidencia
de evaluación real y se proponen con toolsVerified, evaluationOnly y
productionDataAllowed=false. Precio observado cero no garantiza cuota futura.
Los nuevos candidatos no se habilitan por su mera presencia o sonda CLI.

El overlay custom solo selecciona semillas; las preferencias FAMR vigentes
siguen siendo globales y pueden admitir Go. No equivale a política free-only
de sesión ni garantiza exclusión de todas las rutas de pago. El coordinador
se selecciona aparte. Antes de usar este perfil, revisar el router y aplicar
únicamente por el canal humano de doble hash. No se aplicó la propuesta ni
se modificó el estado canónico. Pendientes: política económica por sesión
para especialistas, aplicación humana y validación de rutas efectivas,
Groq sin cargos, aceptación de desarrollo más representativa y
certificación humana. Ambas rondas terminaron succeeded con certification
not-granted.

## Evidencia privada

Los informes, scripts de ensayo, SQLite aisladas, logs y manifiestos
SHA-256 se conservan localmente en los respaldos de integración. No se
publican bases, tokens, credenciales, rutas personales ni archivos privados.
Los IDs de ronda anteriores permiten identificar las evidencias locales.
