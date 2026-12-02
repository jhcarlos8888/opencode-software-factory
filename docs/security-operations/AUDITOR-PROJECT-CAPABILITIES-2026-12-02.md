# Auditor: capacidades por proyecto
La ronda 4bc0264b-bb84-43f1-b78b-cf0fb4d866b9 registró 29 decisiones humanas, 9 aprobaciones automáticas nuevas y 8 reutilizaciones temporales. Un recibo de borrado protegido carecía de solicitud mediada. La prueba aislada de la API de OpenCode 2.1.4 confirmó que los permisos guardados podían evitar la consulta, pero las denegaciones explícitas prevalecían y la aprobación puntual no generaba permisos persistentes.

## Correcciones
- Descubrimiento y validación de scripts concretos del manifiesto; autorización explícita de una suite de pruebas incluye su cierre verificable. Los diagnósticos doctor y vision:model se autorizan por separado.
- Consultas exactas de Git y diagnósticos rutinarios. Reutilización temporal de shell ligada a la operación nativa completa, agente y raíz, también para Claude.
- Denegación nativa y mediada de operaciones destructivas; cancelación ante recibos protegidos. Consulta de permisos nativos antes de iniciar sesión y durante la ronda. Revocación de permisos guardados solo con autorización independiente para el proyecto canónico y respaldo privado. La revocación también afecta la CLI del proyecto.
- Interfaz de alcance por ronda y contadores separados de autoaprobación y reutilización humana.
## Evidencia
Reproducción de las 29 solicitudes: 17 automáticas con las instrucciones originales; 21 automáticas con check, doctor y vision:model explícitamente autorizados; ocho siguen requiriendo revisión. No se hizo una nueva ronda con modelos.
Se revocaron 64 permisos nativos antiguos exclusivamente de examResolve mediante la API oficial con respaldo privado; los otros proyectos conservan 24 y 52 permisos. No se modificó código del proyecto.
Verificación: 626 pruebas API, 22 Node y 25 Python, typecheck, seguridad, registro real de agentes y compilación correctos.
Los scripts autorizados ejecutan código confiable del proyecto. Las políticas y la vigilancia no constituyen un sandbox del sistema operativo ni eliminan todas las carreras con procesos externos.
