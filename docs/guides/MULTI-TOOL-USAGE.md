> [Guía vigente de instalación y uso](../getting-started/README.md). Las rutas, cifras y herramientas de versiones anteriores se conservan como referencia histórica.

# Uso de GentleVanguard por cliente

El soporte se limita a OpenCode, Codex, GitHub Copilot, Antigravity y MiniMax. MiniMax sigue en
evaluación. Consultá el mapa de destinos (referencia interna).

## Inicio

Abrí el repositorio en el cliente elegido. Para OpenCode seguí la sección Sesiones OpenCode del
manual y usá `npm run opencode:session` para aislar el modelo de sesión. Para Copilot revisá las
instrucciones de GitHub y la configuración del espacio de VS Code. Para los demás clientes comprobá
el perfil local sin editar archivos personales.

## Verificación

1. Ejecutá `npm run tools:audit` para identificar problemas de estructura.
2. Simulá la distribución con `node --import tsx src/integrations/skill-sync.ts --sync --dry`.
   Filtrá mediante `--tools opencode,codex,copilot,antigravity,minimax` o un subconjunto.
3. Compará los cambios locales antes de sincronizar. Reiniciá la sesión del cliente para validar la
   carga.
4. Seguí el [protocolo de evidencia](COMPATIBILITY-MATRIX.md) para comprobar la ejecución y registrá
   incompatibilidades en homologación (referencia interna).
