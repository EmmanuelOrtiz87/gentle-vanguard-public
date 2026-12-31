# MercadoPago Checkout Bridge (P0-#2)

Puente serverless entre la landing estática (GitHub Pages) y la API de
Mercado Pago. La web muestra precios de referencia en dólares y el total en
pesos. El Worker crea la preferencia y el cliente paga en Checkout Pro externo.
El CRM y el portal reciben la venta por colas independientes.

## Por qué un bridge

La landing es 100% estática (GitHub Pages). Para usar Checkout Pro hace falta:

1. **Crear preferencias server-side** — el ACCESS_TOKEN de MercadoPago nunca
   debe llegar al navegador (cualquiera podría robarlo del HTML).
2. **Recibir webhooks** — MercadoPago notifica el pago a una URL pública; una
   página estática no puede recibirlos.

El bridge resuelve ambos: expone `/api/mp/preference` (crea la preferencia con
el token del lado servidor) y `/api/mp/webhook` (firma → verifica pago → notifica
la venta al CRM/hoja).

## Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/mp/quote?tier=course-base&slug=automatizacion-ia` | Devuelve `key`, `catalogRevision` y `quote` con `usd`, `ars`, `rate` y `date`. |
| POST | `/api/mp/preference` | Recibe `{ slug, tier, unitPrice, currency, catalogRevision, quote }` con la base en USD. Revalida el importe y genera la referencia y las URL de retorno en el servidor. Devuelve `{ preferenceId, initPoint, externalReference, catalogRevision, quote }`. |
| POST | `/api/mp/webhook` | Exige firma v1, `x-request-id` y `data.id` en la URL coincidente con el JSON de pago. Verifica el pago y notifica si `status === "approved"`. |
| GET | `/api/mp/health` | Estado del servicio, disponibilidad de credenciales, revisión del catálogo, modalidad de cobro y cantidad de productos. |

## Env vars (secrets)

| Variable | Obligatoria | Descripción |
|---|---|---|
| `MP_ACCESS_TOKEN` | ✅ | Access token de MercadoPago (Panel → Desarrollo → Credenciales). |
| `MP_WEBHOOK_SECRET` | ✅ | Clave secreta de Webhooks de la aplicación de Mercado Pago. |
| `MP_PUBLIC_KEY` | Activador | El activador la configura. El flujo alojado utiliza el enlace de Checkout Pro. |
| `SALES_KV` | ✅ | Espacio KV para cotizaciones, colas de ventas y certificados. Conservar el mismo espacio en los despliegues. |
| `SALES_POLL_SECRET` | ✅ | Secreto compartido con CRM y portal. Obligatorio para consultar y confirmar ventas, publicar certificados y ejecutar el diagnóstico. |
| `MP_BRIDGE_SECRET` | opcional | Si está definida, `/api/mp/preference` exige header `x-bridge-secret`. Protege contra uso abusivo del endpoint. |
| `CRM_WEBHOOK_URL` | opcional | URL que recibe la venta confirmada (POST JSON `{ event: "mp_sale", paymentId, status, amount, externalReference, payerEmail, ... }`). Ej: el Apps Script de la landing (misma hoja de leads) o un endpoint del CRM. |
| `ALLOWED_ORIGINS` | opcional | CSV de orígenes CORS. Default: `https://gentlevanguard.github.io` + localhost. |

## Antes de activar la firma entrante

En [Tus integraciones](https://www.mercadopago.com.ar/developers/panel/app), elegí la
aplicación que creó las preferencias y el entorno correspondiente. En Webhooks,
seleccioná Pagos y verificá la URL HTTPS del Worker con la ruta `/api/mp/webhook`.
Guardá la clave que proporciona Mercado Pago como secreto `MP_WEBHOOK_SECRET` en
Cloudflare. Usá el panel o ejecutá desde `src/mp-bridge` el comando
`npx wrangler secret put MP_WEBHOOK_SECRET` con entrada interactiva.
No reutilices el token de la API ni la clave de salida al CRM. Comprobá la
recepción de avisos firmados en pruebas antes del cambio de versión y conciliá
los pagos pendientes de preferencias antiguas que solo enviaban IPN.

Las nuevas preferencias solicitan `source_news=webhooks`. El Worker exige
[HMAC-SHA256 de Mercado Pago](https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks)
sobre el identificador del pago, el identificador de solicitud y la marca de tiempo.
Admite cinco minutos de diferencia de reloj. Devuelve 503 si falta el secreto,
401 si no puede autenticar el aviso y 400 si el cuerpo no coincide. Los IPN
sin firma no habilitan entregas. La firma no cubre el importe ni el estado.
Ambos se consultan en la API. Los reintentos legítimos conservan las mismas
claves de venta para CRM y Portal.

Probá la firma con `gv mp test-webhook` desde la raíz. Usa una clave efímera y
respuestas simuladas. Para validar la clave del proveedor, enviá una notificación
de pago de prueba desde la aplicación correspondiente a un receptor aislado.
Si la migración falla, restaurá la versión anterior del Worker y conciliá los pagos.

## Activación

```bash
npm run mp:activate   # flujo interactivo completo desde la raíz del repo
npm run mp:check      # solo diagnóstico: auth CF, secrets configurados, health
```

`mp:activate` hace todo: valida auth de Cloudflare → pide `MP_ACCESS_TOKEN` y
`MP_PUBLIC_KEY` con **entrada oculta** (nada queda en historial de shell ni en
archivos) → valida el formato (`TEST-`/`APP-`) → sube cada secret vía stdin →
`wrangler deploy` → health check del worker → ofrece regenerar la landing con
`MP_BRIDGE_URL`. Requisito único previo: `npx wrangler login` (una vez).
No-interactivo: `MP_ACCESS_TOKEN=… MP_PUBLIC_KEY=… npm run mp:activate`.

### Por qué las credenciales viven en Cloudflare (y no en CRM/landing)

La landing corre en el navegador del COMPRADOR y el worker en la nube — un
worker de Cloudflare **no puede leer** secretos guardados en tu CRM local
(local-first en tu PC, no expuesto a internet). Cargarlas en la landing las
expondría públicamente en el bundle. El diseño correcto (y ya implementado):
credenciales cifradas como **secrets del worker** (persistentes, solo
editables por el dueño vía `mp:activate`/dashboard CF), la landing recibe solo
la URL pública del bridge, y las ventas confirmadas llegan al CRM vía
`CRM_WEBHOOK_URL`. Rotación = re-ejecutar `mp:activate`.

### Equivalente manual (si preferís el dashboard)

```bash
cd src/mp-bridge
npx wrangler login
npx wrangler secret put MP_ACCESS_TOKEN
npx wrangler secret put MP_PUBLIC_KEY
npx wrangler secret put CRM_WEBHOOK_URL       # opcional
npm run mp:activate   # desde la raíz, incluye el lector privado
```

La URL del worker (`https://gv-mp-bridge.<subdomain>.workers.dev`) se configura
en la landing como `MP_BRIDGE_URL` al regenerar (`mp:activate` lo ofrece solo).

## Modo local (dev/tests)

```bash
MP_ACCESS_TOKEN=... MP_PUBLIC_KEY=... node --import tsx src/mp-bridge/worker.ts
# health: http://127.0.0.1:8787/api/mp/health
```

## Integración con la landing

`apps/academy-web/scripts/build-landing.mjs` acepta `MP_BRIDGE_URL`:

```bash
MP_BRIDGE_URL=https://gv-mp-bridge.<subdomain>.workers.dev node scripts/build-landing.mjs
```

### Del precio en dólares al cobro en pesos

1. Al abrir la ficha de compra, el navegador consulta el total en ARS. El Worker usa el
   [tipo de cambio minorista promedio vendedor del BCRA](https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias/4?limit=1).
   La caché dura hasta 180 segundos. Se rechazan fechas futuras o de más de cinco días
   calendario en Buenos Aires y se redondea el total al centavo.
2. El cliente ve el total, la fecha y la fuente. Al continuar, el servidor verifica el precio,
   la revisión y la cotización. Si cambian, responde 409 para que se confirme el nuevo importe.
   Si no se puede cotizar, responde 503 y se permite volver a intentar.
3. El enlace externo vence en 15 minutos. La cotización queda asociada a la referencia
   durante 90 días para verificar el importe original aunque el dólar cambie.
4. Solo la consulta del pago aprobado a Mercado Pago permite registrar la venta.
   Las discrepancias de importe o moneda quedan para revisión. El comprador descarga el material en el navegador donde inició la compra. El correo y WhatsApp siguen disponibles para asistencia. La URL pública de certificados no aloja la biblioteca.

Para preparar el catálogo sin cambiar la versión en servicio, ejecutar `npm run web:academy:rehearse`.
El comando escribe una propuesta en `.runtime/commerce/`, muestra las diferencias y ensaya el
recorrido del catálogo al portal con una respuesta simulada y una base en memoria. No crea
preferencias en Mercado Pago. Para contrastar todas las fichas, las cotizaciones y la
revisión en producción usar `npm run web:academy:parity -- --live --require-direct`.

Con una ventana de activación acordada y tras validar el alojamiento y la entrega, ejecutar
`node --import tsx src/commerce/build-academy-catalog.ts`, desplegar el worker y regenerar la landing.
El precio canónico es USD. Una venta en otra moneda requiere cotización confirmada.
La creación de una preferencia no acredita un pago ni prueba la entrega posterior.

Sin `MP_BRIDGE_URL`, la landing conserva el comportamiento actual (links
`mpago.la`) — la migración es no-destructiva.

## Flujo de venta completo (con bridge)

```
Usuario → Comprar → GET /api/mp/quote → confirmación del total en ARS
  → POST /api/mp/preference (server-side, token secreto)
  → Checkout Pro externo → pago en Mercado Pago
  → MercadoPago → POST /api/mp/webhook (Webhook firmado)
  → bridge verifica pago (GET /v1/payments/{id})
  → status=approved → verificar moneda e importe → colas sale: y consumer:portal:
  → (opcional) push firmado a CRM_WEBHOOK_URL si hay túnel
  → retorno informativo a la web
```

## Devoluciones totales del Portal

El webhook firmado requiere que la consulta del pago devuelva `refunded` y que el importe
reembolsado coincida con el total positivo. Guarda una entrada independiente por pago en
`consumer:portal:!refund:<id>`. Una aprobación tardía no la sobrescribe. El Portal lee ambas
entradas y conserva la baja. Un importe incoherente o la falta de almacenamiento devuelve 503.
Si falla la escritura, el puente devuelve 500 para admitir reintentos.

Actualizar el Portal antes que el puente. Comprobar la recepción de las notificaciones y la
sincronización. Conciliar aparte devoluciones previas, parciales, contracargos y asientos del CRM.
La baja no recupera copias descargadas ni modifica certificados.

## Conciliación local de Academy

`npm run mp:simulate` prueba el puente, la entrega, las devoluciones y la conciliación con datos
ficticios. El control `checkout` del monitor incluye los recorridos de devolución y conciliación.

Para conciliar, usá copias coherentes del Portal y del CRM tomadas al mismo corte y un extracto
JSON normalizado del proveedor. Incluí todo el historial de pagos aprobados, reembolsados,
en mediación o con contracargo de una organización. Un registro por pago en su estado vigente.
El siguiente ejemplo usa datos ficticios.

```json
{
  "tenant": "lab",
  "payments": [
    {
      "id": "781",
      "external_reference": "gv_order_demo",
      "currency_id": "ARS",
      "transaction_amount": 1500.25,
      "transaction_amount_refunded": 0,
      "status": "approved"
    }
  ]
}
```

```bash
npm run --silent mp:reconcile -- extracto.json portal.db crm.db
```

El comando abre las bases en modo de lectura. El código de salida 0 indica coincidencia, 2 indica
diferencias y 1 indica que el análisis no se pudo completar. Conservá el JSON resultante en un
espacio privado. Incluye identificadores de pago, la hora de control y los motivos por pago.
Las notas del CRM deben conservar la línea `MP <id> ref=<referencia>`. Una nota eliminada puede
impedir la vinculación. Las discrepancias y referencias compartidas requieren comprobación humana.

Los importes de entrada admiten ARS y USD con hasta dos decimales. La salida usa centavos por
moneda. `gross` suma operaciones aprobadas y reembolsadas antes de devoluciones. `refunds` suma
los importes devueltos declarados. `disputed` separa mediaciones y contracargos. No inferir el
saldo bancario de estos totales. No incluyen liquidaciones, comisiones ni retenciones.

## Seguimiento de disputas

Al recibir una notificación firmada de tipo `payment`, el puente consulta el pago. Registra
`charged_back`, `in_mediation`, devoluciones parciales e importes de devolución incoherentes en
`finance:`, fuera de las colas de ventas. La misma observación actualiza su hora de recepción.
No decide el resultado de la disputa ni modifica saldos. Una devolución parcial conserva el
tratamiento de la aprobación original. Una aprobación con devolución incoherente va a revisión.

Consultar `GET /api/mp/finance/events?paymentId=<id>` con `x-poll-secret` en el encabezado.
Si aparece `nextCursor`, pedir la página siguiente con `cursor`. La respuesta omite datos del
pagador y la referencia. El registro depende de la recepción de avisos de pago. No sustituye
los plazos del proveedor ni el seguimiento del expediente de contracargo.

## Arquitectura de cola at-least-once (polling — SIN túnel ni dominio)

Adoptada 2026-09-22. El CRM local consume las ventas por **polling** del
worker — cero túneles, cero dominio, sobrevive a reinicios y NAT (el CRM solo
hace requests salientes). Patrón absorbido de `src/posting/queue.ts`.

```
Worker (Cloudflare)                     CRM local (127.0.0.1:4792)
────────────────────                    ──────────────────────────
webhook MP → verifica pago
  → SALES_KV.put(sale:<pid>:<ref>)  ←── GET /api/mp/sales/pending (x-poll-secret)
                                        → firma Standard Webhooks
                                        → POST local /api/webhooks/mp-sale
                                        → deal "paid" (idempotente por ref)
  ←── POST /api/mp/sales/ack ──────    → KV.delete → cola vacía
```

- **Endpoints**: `GET /api/mp/sales/pending` (lista, `?limit=`) y
  `POST /api/mp/sales/ack` (`{keys: ["sale:..."]}`). Auth: header
  `x-poll-secret` = secret `SALES_POLL_SECRET` (mismo valor en el CRM).
- **CRM**: `apps/academy-crm/server/mp-sales-poller.ts` — el server carga
  `.runtime/academy-crm.env` él mismo (launcher-agnóstico: start.sh,
  command-center y arranque manual quedan cubiertos).
- **Idempotencia de punta a punta**: el CRM dedupea por `externalReference`;
  si el ack falla, la venta se re-procesa sin duplicar deals.
- El CRM consulta cada cinco minutos. La replicación de KV puede demorar la aparición de una venta.
- **Push por túnel (opcional)**: si `CRM_WEBHOOK_URL` está configurada, el
  worker además pushea firmado — la cola es el fallback confiable.

## Seguridad

- El ACCESS_TOKEN vive solo en el worker (secret de Cloudflare).
- `MP_BRIDGE_SECRET` opcional protege `/api/mp/preference` de abuso.
- El webhook verifica el pago contra la API real (no confía en el payload).
- CORS restringido a los orígenes de la landing.
- El Worker pide un reintento si la cotización aún no se replicó o falla una escritura de
  las colas. El CRM deduplica por referencia y el portal por identificador de pago.
- El portal consulta `consumer=portal` en páginas de 40 ventas al abrir la biblioteca.
  Reenvía `nextCursor` como `cursor` y conserva el avance en memoria si se agota el tiempo.
  El portal nunca borra las ventas de la cola. El CRM confirma solo sus propias claves.

## Acceso de CRM y portal

Configurá el mismo `SALES_POLL_SECRET` en el Worker y los consumidores. Enviá el valor
solo en la cabecera `x-poll-secret`. Sin secreto configurado en el Worker, la cola,
el espejo de certificados y el diagnóstico responden 503. Si falta la cabecera o el
valor no coincide, responden 401. Este control no cambia el checkout público.

El portal publica el espejo por `POST /api/mp/cert/mirror`. La consulta pública
`GET /api/mp/cert/<código>` conserva el vencimiento que se fijó al publicar el
certificado (730 días). La consulta tampoco restaura vencimientos que ya se perdieron.
Cada consulta de un certificado existente suma una lectura y una escritura auxiliares
en KV. El contador `cert-views:<código>` expira tras 24 horas de inactividad. Puede perder
incrementos concurrentes y su disponibilidad no condiciona la verificación.

## Troubleshooting (conocimiento absorbido 2026-09-21)

### 403 "At least one policy returned UNAUTHORIZED"

Código MP `PA_UNAUTHORIZED_RESULT_FROM_POLICIES` — la cuenta está bloqueada o
sus API keys revocadas por el Policy Agent de MercadoPago. El token falla en
TODOS los endpoints (incluso `GET /users/me`), no solo en preferencias.

Para diagnosticarlo, usá `GET {bridge}/api/mp/diag` con la cabecera `x-poll-secret`.
El Worker prueba `/users/me` primero en `api.mercadolibre.com` y después en
`api.mercadopago.com`. Devuelve el estado de cada consulta en `results`, en ese orden,
sin datos de cuenta ni cuerpos del proveedor. `httpStatus: null` indica que la sonda
falló sin obtener un estado utilizable. El campo global `ok` es verdadero si al menos
una consulta tuvo éxito.

Causas y soluciones (en orden):
1. **Validación de identidad incompleta** → Perfil MP → completar validación.
2. **Cuenta restringida** → revisar banners de restricción en la cuenta MP.
3. **App sin producto Checkout Pro** → Panel → app → agregar Checkout Pro.
4. **Credenciales de un usuario de prueba** (no de la app) → usar las de
   "Pruebas > Credenciales de prueba" de la APLICACIÓN.
5. **Aislar cuenta vs credenciales**: crear una app NUEVA → copiar sus
   credenciales de prueba → re-ejecutar `mp:activate` → si falla igual, es la
   cuenta → contactar soporte MP citando `PA_UNAUTHORIZED_RESULT_FROM_POLICIES`.

### Formatos de credenciales MP 2026

El prefijo YA NO distingue prueba vs producción: las credenciales de prueba
pueden empezar con `APP_USR-` (doc oficial: "el prefijo puede variar según la
solución"). La única forma de saber el tipo es la SECCIÓN del panel de donde se
copiaron ("Pruebas > Credenciales de prueba" vs "Producción > Credenciales de
producción"). `activate.ts` acepta `TEST-`, `APP_USR-` y `APP-`.

### Webhook de MP no llega al CRM

Verificar que `notification_url` de la preferencia apunte al WORKER
(`https://gv-mp-bridge...workers.dev/api/mp/webhook`), no a la landing — bug
corregido 2026-09-21 (antes usaba el `backUrl` de la landing → MP posteaba a
una página estática 404). Test de regresión en `worker.test.ts`.
  la notificación al CRM es best-effort y no bloquea.

## Descarga de compras en el navegador de origen

El activador arma el paquete con `node --import tsx src/commerce/build-private-reader.ts`. Para una versión de prueba ejecutar ese comando desde la raíz y usar Wrangler en el subdirectorio mp-bridge de la ruta generada. Mantener `run_worker_first = true` y el vínculo READER. Desplegar directamente desde el directorio fuente omite los materiales. Verificar la versión con `npm run web:academy:parity -- --live --require-direct`. Este control consulta las cotizaciones y exige que las rutas directas de cada archivo devuelvan 404.

El comprador recibe una prueba firmada al iniciar la compra. Se guarda en el navegador, fuera de la URL, durante siete días. Al volver, el navegador envía la prueba a POST /api/mp/download. El Worker comprueba la firma, la antigüedad, la referencia, la moneda, el importe y el estado vigente sin reembolsos en Mercado Pago. Si falta el identificador del retorno, se recupera de la notificación verificada. El archivo HTML es una copia para abrir sin conexión. El vencimiento o un reembolso bloquean nuevas descargas, pero no eliminan copias ya guardadas. Cambiar SALES_POLL_SECRET invalida pruebas vigentes.

No se incluye la biblioteca de archivos internos, el tutor conectado ni la emisión de certificados. Si el navegador borra su almacenamiento, se requiere asistencia para recuperar el acceso. Nunca pedir la prueba firmada al cliente. Verificar el pago en Mercado Pago antes de resolver una entrega manual.

La cuenta usa Workers Free. Con una página por ciclo se estiman 576 listados de KV diarios entre ambas apps encendidas. Hay que contar aparte reinicios, páginas adicionales y consultas manuales. Si se agota una cuota gratuita, puede interrumpirse temporalmente el servicio. Referencias [Workers](https://developers.cloudflare.com/workers/platform/limits/) y [KV](https://developers.cloudflare.com/kv/platform/pricing/).
