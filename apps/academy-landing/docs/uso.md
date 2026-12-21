# Academy Landing · Guía de uso

Catálogo público estático de formación (`http://127.0.0.1:4188/academy/` en local; https://gentlevanguard.github.io/academy/ publicado). Se inicia junto a la web corporativa desde la tarjeta Web GentleVanguard de Command Center.

## 1. Recorrer y filtrar el catálogo

1. Abrí la portada de Academy y elegí un objetivo de aprendizaje o una pestaña de tipo (cursos, eBooks, toolkits o paquetes).
2. Usá la búsqueda y el selector de tema para acotar resultados. El botón «Ver todo el material» restablece filtros y paginación.
3. Abrí cualquier ficha para revisar alcance, cantidad de módulos o páginas y precio vigente. Pulsá `Escape` para volver al catálogo conservando el foco en la tarjeta seleccionada.

## 2. Revisar compra directa o consulta

1. Si la ficha ofrece pago directo con MercadoPago, revisá el producto, el importe en USD y, cuando corresponda, la cotización BCRA y el total en ARS antes de continuar.
2. Si el producto requiere consulta, elegí WhatsApp o correo y revisá el mensaje preparado y el destinatario antes de enviarlo. Consultar no equivale a comprar ni habilita el acceso por sí solo.
3. Para verificar la experiencia visual en tema claro y oscuro sin enviar datos reales, corré `npm run qa:native-ui` desde la raíz. Revisá que las acciones principales conserven el mismo gradiente y color de texto al pasar del catálogo al detalle y al pago.

## 3. Regenerar y validar antes de publicar

1. Tras cambios en cursos, eBooks, toolkits o precios en `apps/academy-web/data/`, regenerá con `node scripts/build-landing.mjs` desde `apps/academy-web`.
2. Comprobá concordancia y controles desde la raíz con `npm run academy:artifacts`, `npm run web:academy:parity`, `npm run web:catalog:verify` y `npm run web:chrome:verify`.
3. Controlá `talkResourcesEnabled` en `config/academy-landing.json` antes de publicar con `npm run web:publish`.

[Volver a la presentación de Academy Landing](../README.md)
