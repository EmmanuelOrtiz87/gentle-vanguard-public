# Academy Landing (pública)

Landing comercial estática y autocontenida de GentleVanguard Academy (`/academy/`). Expone la
portada de aprendizaje, el catálogo paginado con portadas, precios y alcance por ficha,
acompañamiento y contacto revisable por WhatsApp o correo.

![Portada Open Graph de GentleVanguard Academy](og-cover.png)


Compará el precio y el alcance de un curso y prepará una consulta sobre la propuesta.

Al cambiar entre los temas claro y oscuro, comprobá el contraste de las pestañas, los filtros y
la paginación. Con movimiento reducido, el texto y el fondo de esos controles cambian a la vez.
El recorrido local de `npm run qa:native-ui` revisa ambos temas sin enviar consultas.

**[Encontrar una propuesta de formación](docs/uso.md)**

## Servir y publicar (sitio unificado)

Publicada en https://gentlevanguard.github.io/academy/. La raíz del host es la web corporativa.
Command Center muestra una sola tarjeta **Web GentleVanguard**; el ID `academy-landing` se conserva como alias compatible.
Los launchers `start.sh` y `stop.sh` delegan en el ciclo de vida de corporate-web.
Vista local: http://127.0.0.1:4188/academy/.
Fuente del catálogo: esta carpeta y su generador; no se duplica el catálogo en corporate-web.
Construcción única: `npm run web:prepare`. Validación: `npm run web:check` y `npm run web:verify`.
Publicación única: `npm run web:publish` (`-- --dry-run` sólo prepara y valida).
La exportación excluye scripts, README privados, runtime y launchers.

## Material de la charla

`config/academy-landing.json` controla `talkResourcesEnabled` (booleano). Está en `false`
hasta que se dicte la charla. Oculta sus materiales (`talk` en el manifest), la sección,
el enlace y las entradas del catálogo público; conserva el contenido original en Academy.
Para habilitarlo, cambiar a `true` y ejecutar `npm run web:publish`. La preparación regenera
la landing desde este parámetro y valida el resultado antes de publicar. Para volver a
ocultarlo, cambiar a `false` y publicar. No se controla con parámetros de URL ni localStorage.
Este control de publicación no revoca archivos descargados ni restringe por autenticación
los assets estáticos que ya se habían publicado.

## Regenerar

```bash
cd apps/academy-web
node scripts/build-landing.mjs
```

El script lee los manifests de `data/ebooks/`, `data/toolkits/` y `data/courses/` y genera el HTML
con el catálogo embebido + copia los covers SVG de los productos destacados a `covers/`. Regenerar
después de agregar productos y validar con `npm run academy:artifacts`.

## Captura de leads y contacto (self-contained)

La conversión **no depende del stack**:

El selector de objetivos muestra tres materiales en orden de aprendizaje. Las fichas, los
precios y las consultas salen del catálogo publicado. Al elegir otro objetivo se limpian
los filtros anteriores. El botón de restablecer vuelve al catálogo completo.

El formulario abre un borrador en la aplicación de correo. WhatsApp abre el chat con el
mensaje preparado. En ambos casos el visitante revisa y confirma el envío. Si se eligió un
objetivo, el borrador incluye esa elección. Abrir un borrador no confirma la recepción.

La integración del formulario con el CRM se habilita con `LANDING_LOCAL_CRM_ENABLED=true`
solo en loopback. Comparte el control de entorno de `postLead` con el checkout.

**Config de contacto**: objeto `CONTACT` al inicio del `<script>` en el HTML generado — se edita en
el generador (`apps/academy-web/scripts/build-landing.mjs`, variables `whatsappUrl` /
`whatsappPhone` / `email`) y se regenera.

La venta directa requiere que la clave de producto y el importe en USD coincidan con
`src/mp-bridge/catalog.json`. Si falta esa coincidencia, la ficha ofrece consultar
disponibilidad. El carrito local guarda solo la clave, el precio y la fecha. Al volver se comprueba
que la oferta siga vigente. Para ampliar el cobro directo hay que sincronizar también el servicio
y validar la entrega de cada material.

Con la modalidad `ARS-BCRA-4-v1` habilitada, verificá el total en pesos, la cotización del BCRA y su fecha antes de pasar a Mercado Pago. Si cambia la cotización, revisá el nuevo total. Si una compra no aparece, comprobá el estado de la operación antes de intentar otro pago.

## Catálogo JSON (`catalog.json`)

Export machine-readable del catálogo completo: counts, pricing por tier, y todos los productos visibles con
metadata (id, título, tipo, páginas, audiencia, links, priceTier). Consumible por integraciones
externas (CRM, checkout, agregadores). Se regenera con el script.

## SEO

La landing incluye Open Graph (`og:title`/`og:description`/`og:image`), Twitter Card, JSON-LD
(`EducationalOrganization`), `covers/og-cover.svg` (más `og-cover.png` y `og-cover.webp` en la raíz,
1200×630 con marca GV), `sitemap.xml` y `robots.txt`. La URL del sitemap se configura con
`ACADEMY_LANDING_URL` al regenerar (por defecto GitHub Pages).

## Deploy a GitHub Pages

Academy se publica junto con la web corporativa mediante el proceso manual del sitio unificado. El catálogo público es una exportación estática. Los cambios del stack requieren una nueva preparación, validación y publicación.

## Estructura y pruebas

| Archivo | Responsabilidad |
| --- | --- |
| `index.html` | Landing generada (no editar a mano; regenerar desde `academy-web`) |
| `academy.js` / `academy.css` / `experience.js` / `offers.css` | Comportamiento de portada, experiencia interactiva y bloques comerciales |
| `catalog.js` / `catalog.css` / `catalog.json` | Catálogo paginado, filtros y export JSON machine-readable |
| `covers/*.svg` | Portadas SVG de productos y `covers/og-cover.svg` |
| `../academy-web/scripts/build-landing.mjs` | Script generador (fuente de verdad del template) |
| `scripts/` | Suites y utilidades de verificación local |

```bash
cd apps/academy-landing
npm run typecheck
npm run test:smoke
```

Desde la raíz del stack: `npm run web:catalog:verify`, `npm run web:chrome:verify`,
`npm run web:academy:parity` y `npm run web:gate`.

## Troubleshooting

| Síntoma | Solución |
| --- | --- |
| Producto nuevo no aparece en la landing | Regenerar con `node scripts/build-landing.mjs` desde `apps/academy-web` y repetir `npm run web:academy:parity`. |
| Falla la venta directa en una ficha | Comprobar que clave y precio USD coincidan exactamente con `src/mp-bridge/catalog.json`. |
| Material de charla visible antes de tiempo | Confirmar `"talkResourcesEnabled": false` en `config/academy-landing.json` y volver a preparar la publicación. |


## Catálogo · refinamiento del 18-10-2026

Tarjetas compactas con portada, resumen normalizado, precio y compra visibles. Descripción completa en detalle accesible; grilla de 1/2/3/4 columnas. Desde el 19-10-2026 se navega por páginas numeradas con Anterior/Siguiente. Búsqueda y tema filtran la vista seleccionada y su estado se explica junto al control de restablecimiento. El generador y `catalog-card.mjs` conservan esta estructura al regenerar; la presentación normaliza el nombre público sin renombrar slugs o el catálogo fuente. Precios en cada ficha y pack; acompañamiento y alcance usan `landing-sections.mjs`/`offers.css`, sin cambiar tarifas ni política comercial. Diseño y límites: [DESIGN.md](DESIGN.md). Regresión: `npm run web:catalog:verify`. Command Center mantiene una sola entrada pública, Web GentleVanguard, puerto 4188.

### Simplificación y continuidad corporativa · 19-10-2026

La vista inicial reúne los materiales públicos de los tres registros de Academy. La búsqueda opera en el tipo seleccionado y el estado visible explica tipo, texto, tema y cantidad. “Ver todo el material” restablece esos criterios y la página. Se retiró el comparador que actuaba como segunda navegación; precio y compra permanecen en las fichas y el pack mantiene una consulta independiente. Cabecera, retorno a la empresa como botón, menú móvil, tema claro/oscuro y back-to-top usan criterios GV. La portada añade arte propio de aprendizaje. Fuentes: `academy-page.mjs`, `academy.css/js`, `catalog.js`; shell/fonts/tokens se verifican con `npm run design:surfaces:check`. El español continúa según el waiver; no se afirma traducción integral ni certificación total de accesibilidad.

Cabecera, marca, icono de tema, cierre y footer comparten ahora `src/web-presence/public-chrome.css` con la web corporativa. El builder unificado carga esa capa después de las composiciones locales: los ajustes compartidos se realizan allí, sin duplicarlos en `academy.css` y `site.css`. `npm run web:chrome:verify` compara el resultado renderizado en cuatro anchos y ambos temas; ejecutar además la QA de catálogo al cambiar controles o márgenes. Evidencia en `.runtime/qa-public-chrome/`.

### Publicación y límites de contacto

`npm run web:gate` valida el export exacto; `web:publish` y la sincronización `--landing` lo exigen antes de enviar archivos. El comprobante externo al sitio se vincula con inventario, bytes y verificadores. Ver `docs/architecture/public-web-release-gate.md`. La QA bloquea escrituras y tráfico a otros orígenes; no genera ventas, contactos ni métricas.

Métricas externas desactivadas por defecto (`LANDING_TRACK_URL` vacío). CRM local sólo con `LANDING_LOCAL_CRM_ENABLED=true` y hostname loopback; la web pública no escribe en el `127.0.0.1` del visitante. Nombre/correo excluidos de eventos de contacto. `MP_BRIDGE_URL=''` desactiva explícitamente el bridge; consultar su health no certifica compra o entrega.

### Concordancia y medición

Ejecutá `npm run web:academy:parity` después de regenerar Academy. Agregá `-- --live` tras publicar para contrastar las fichas, el catálogo público y la revisión del servicio de pagos. El informe distingue material privado, consulta, compra y diferencias de título. Usa el tipo y el identificador juntos porque un curso y un ebook pueden compartir nombre de ruta. Inspecciona el contenido disponible en el portal local. La verificación de permisos se ejecuta aparte con `npm --prefix apps/academy-portal run verify:delivery`. Ninguna de estas pruebas realiza un cobro.

Las dos portadas emiten el evento local `gv:intent` en `document`. Su campo `detail` solo incluye la superficie (`corporate` o `academy`) y la acción (`whatsapp`, `email`, `checkout` o `payment`). Indica una intención del visitante. No confirma envíos, ingresos ni ventas. No se almacenan estos eventos ni se envían a un servicio externo por defecto.
