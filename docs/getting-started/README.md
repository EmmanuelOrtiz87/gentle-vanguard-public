# Primeros pasos con GentleVanguard 4.12.0

Desde la raíz de una copia limpia, comprobá Git, Node.js >=22.18.0 y pnpm@11.15.1.
Consultá el [manifiesto](../../package.json) antes de usar instrucciones de otra versión.

```sh
git --version
node --version
pnpm --version
pnpm install --frozen-lockfile
node --import tsx src/tools/validate-docs-links.ts
node --import tsx src/tools/check-distribution-guides.ts
```

Para configurar el equipo, revisá la [privacidad de la instalación](../guides/installer-privacy.md)
y seguí el [inicio desde fuentes](../../README.md). El asistente puede modificar la configuración local.

## Trabajo diario

Los cinco clientes admitidos son OpenCode, Codex, GitHub Copilot, Antigravity y MiniMax.
Con ODD, resolvé un cambio acotado en la sesión y comprobá su resultado. Reservá SDD para
especificaciones profundas o cuando se solicite. Escribí los scripts nuevos en TypeScript.
Los lanzadores de inicio y parada de aplicaciones pueden usar Bash. Los ejemplos antiguos de
PowerShell y las listas previas de clientes son referencias históricas.

El presupuesto depende del modelo y del cliente. Reservá espacio para la respuesta y las
herramientas. Si el contexto supera el 80 %, registrá los pendientes y compactá cuando el cliente
lo permita. Las cifras de ejemplos y presentaciones corresponden a su fecha.

## Distribución

La [publicación manual](../REPOSITORY-PUBLICATION.md) requiere revisión y autorización del
responsable. Instalar o validar esta copia no publica cambios. Las referencias internas señaladas
en las guías quedan fuera de la distribución.
