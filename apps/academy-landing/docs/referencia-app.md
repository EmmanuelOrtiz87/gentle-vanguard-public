<!-- gv-app-reference v1 -->

# Web GentleVanguard · Referencia de la aplicación

Aplicación nativa de GentleVanguard.

Puertos declarados · 4188

Versión declarada en package.json · 0.1.0

[Abrir el manual de la aplicación](../README.md)

## Último ajuste registrado

- Configuración y dependencias · 1 (`catalog.json`)
- Documentación · 2 (`README.md`, `uso.md`)
- Interfaz y recursos · 1 (`index.html`)

Árbol de referencia · 0ed2225f3736641c

## Temas del manual

- `Captura de leads y contacto (self-contained)`
- `Catálogo JSON (catalog.json)`
- `Catálogo · refinamiento del 18-10-2026`
- `Deploy a GitHub Pages`
- `Estructura y pruebas`
- `Material de la charla`
- `Regenerar`
- `SEO`
- `Servir y publicar (sitio unificado)`
- `Troubleshooting`

## Comandos del proyecto

Ejecutalos desde la carpeta de la aplicación con sus dependencias instaladas.

- `npm run test:smoke`
- `npm run typecheck`

## Puntos de entrada

- `index.html`
- `start.sh`
- `stop.sh`

## Comportamientos cubiertos por pruebas

Son escenarios declarados. El resultado se comprueba al ejecutar las pruebas.

- `NUNCA ofrece algo fuera del rango de precio`
- `NUNCA ofrece algo que no se puede comprar (MPAGO_JS sin el tier)`
- `NUNCA ofrece el producto ya comprado`
- `SANS_SLUG viaja pero queda para revision (no se inventa producto)`
- `academy-landing: server real sirve index, catalogo y estilos canon`
- `applyTouchLimit es puro: no muta la entrada`
- `audita sobre disco y encuentra el duplicado real (mismo texto, distinto precio)`
- `carga huellas desde disco: kind, tier, title y contenido`
- `con popup bloqueado: el checkout se abre en la MISMA pestana (fallback)`
- `con popup permitido: la pestana de pago aterriza en el checkout`
- `directorio inexistente devuelve lista vacia`
- `el body enviado al bridge conserva tier, title y precio`
- `el bundle que ya contiene lo comprado se ofrece como upgrade de nivel`
- `el catalogo REAL carga y produce ofertas con contenido real`
- `el catalogo generado es JS plano valido y define GV_RECO`

Se muestran 15 de 72 entradas.

## Documentos relacionados

- [uso](uso.md)
