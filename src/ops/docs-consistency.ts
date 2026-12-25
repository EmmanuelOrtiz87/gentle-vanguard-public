/**
 * docs-consistency.ts — Verificador de consistencia de documentación de clientes.
 *
 * Valida que los documentos comerciales de un proyecto cliente sean consistentes
 * entre sí: versiones, hitos (suma 100%), montos (USD cuadran con el total),
 * opción de propiedad intelectual (+40%) y ausencia de referencias a "open source"
 * en el contrato (modelo de paquete cerrado GV).
 *
 * Uso:
 *   npx tsx src/ops/docs-consistency.ts <cliente-slug>     # un cliente
 *   npx tsx src/ops/docs-consistency.ts --all              # todos los clientes
 *
 * Exit code: 0 = consistente, 1 = inconsistencias encontradas.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const ROOT = resolve(import.meta.dirname, '../..');
const CLIENTS_DIR = join(ROOT, 'docs/clientes');

interface Milestone {
  percent?: number;
  usd?: number;
  name?: string;
}

interface CheckResult {
  ok: boolean;
  messages: string[];
}

function check(ok: boolean, msg: string, res: CheckResult): void {
  res.messages.push(`${ok ? 'OK  ' : 'FAIL'} ${msg}`);
  if (!ok) res.ok = false;
}

/**
 * Aviso de contratabilidad (NORM-CLIENTES-004): no bloquea el gate, pero deja
 * visible el incumplimiento del modelo comercial vigente. WARN porque el paquete
 * de la inmobiliaria conserva el modelo neto previo a esta revisión.
 */
function warn(ok: boolean, msg: string, res: CheckResult): void {
  res.messages.push(`${ok ? 'OK  ' : 'WARN'} ${msg}`);
}

/**
 * Modelo fiscal declarado en el contrato + condición fiscal del Prestador.
 * Gross-up (modelo vigente) = el Cliente grossifica para preservar el 100 % del neto.
 * Neto (modelo anterior)     = las retenciones del Cliente se discounted del pago.
 */
function checkModeloFiscal(contrato: string, res: CheckResult): void {
  const grossUp = /grossific|gross-?up/i.test(contrato);
  const neto = /retenciones aplicadas por el Cliente se consideran parte del pago/.test(contrato);
  warn(
    grossUp || neto,
    `contrato: modelo de impuestos declarado (${grossUp ? 'gross-up, neto garantizado al Prestador' : neto ? 'neto, retenciones se descuentan del pago' : 'sin declarar'})`,
    res,
  );

  const monotributo = /monotributo/i.test(contrato);
  const facturaC = /Factura\s*"?C"?/i.test(contrato);
  warn(
    monotributo || facturaC,
    'contrato: condición fiscal del Prestador declarada (Factura C / Monotributo)',
    res,
  );

  warn(
    /minorista vendedor/i.test(contrato),
    'contrato: liquidación cambiaria por tipo de cambio minorista vendedor del BCRA',
    res,
  );
  warn(
    /antes de (dar inicio|iniciar)/i.test(contrato) && /pago/i.test(contrato),
    'contrato: pago de cada fase antes de iniciar sus tareas',
    res,
  );
}

/** El precio no puede derivarse ni ajustarse por horas efectivamente invertidas. */
function checkPrecioNoVinculadoAHoras(doc: string, label: string, res: CheckResult): void {
  warn(
    !/(se factura|facturaci[oó]n|fijaci[oó]n|ajuste|se ajusta|proporcional)\s+(por|seg[uú]n|a)\s+las?\s+horas/i.test(
      doc,
    ),
    `${label}: precio no vinculado ni facturado por horas efectivas`,
    res,
  );
}

/**
 * ¿El addendum remite a las condiciones fiscales del contrato principal?
 *
 * Se busca por tokens en lugar de con una expresión regular: un patrón del tipo
 * `condiciones(?:\s+\w+){0,6} del contrato principal` anida cuantificadores y lo marca
 * eslint como *unsafe regex* (posible backtracking). Además el texto suele estar partido
 * por saltos de línea dentro de un blockquote, así que primero se normaliza.
 */
function remiteACondicionesContratoPrincipal(addendum: string): boolean {
  const tokens = addendum.toLowerCase().replace(/[*_>]/g, ' ').split(/\s+/).filter(Boolean);
  const COLA = 6; // palabras admitidas entre "condiciones" y "del contrato principal"
  const objetivo = ['del', 'contrato', 'principal'];
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i]!.startsWith('condiciones')) continue;
    const ventana = tokens.slice(i + 1, i + 1 + COLA + objetivo.length);
    for (let j = 0; j + objetivo.length <= ventana.length; j++) {
      if (objetivo.every((t, k) => ventana[j + k] === t)) return true;
    }
  }
  return false;
}

/** Los data JSON que van a presentación no deben exponer costo interno ni margen. */
function checkSinCostoInterno(
  data: Record<string, unknown>,
  keys: string[],
  label: string,
  res: CheckResult,
): void {
  const leaked = keys.filter((k) => {
    const v = data[k];
    return v !== undefined && v !== null && v !== '';
  });
  warn(
    leaked.length === 0,
    `${label}: sin desglose de costo interno ni margen${leaked.length ? ` (expone: ${leaked.join(', ')})` : ''}`,
    res,
  );
}

function readJson(p: string): Record<string, unknown> | null {
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readMd(p: string): string | null {
  if (!existsSync(p)) return null;
  return readFileSync(p, 'utf8');
}

/**
 * Artefactos que componen el paquete comercial de un cliente (NORM-CLIENTES-004).
 * Si NINGUNO existe, el directorio no es un paquete comercial (p. ej. `malabis`,
 * un kit de marca) y el gate lo declara fuera de alcance en vez de emitir FAILs
 * por documentos que nunca debio tener. El plan es compartido con el presupuesto
 * ARS autónomo. Cualquier artefacto exclusivo del paquete exige el control completo.
 */
const PLAN = '02-plan-de-trabajo/plan-de-trabajo.md';
const ARS_SOURCE = '09-reportes/presupuesto-cliente-ars.json';
const ARS_DOCUMENT = '01-propuesta/presupuesto-cliente-ars.md';
const COMMERCIAL_ARTIFACTS = [
  '06-anexos/contrato-servicios.md',
  '06-anexos/addendum.md',
  '01-propuesta/propuesta-proyecto.md',
  PLAN,
  '07-pitch/pitch-cliente-data.json',
  '08-kickoff/kickoff-data.json',
];

function isCommercialPackage(dir: string): boolean {
  return COMMERCIAL_ARTIFACTS.some((rel) => existsSync(join(dir, rel)));
}

const pesos = z.number().int().positive();
const rate = z.number().positive().max(1);
const arsQuote = z.object({
  currency: z.literal('ARS'),
  modules: z.array(z.object({ ars: pesos })).min(1),
  individual_total: pesos,
  discount_rate: z.number().min(0).lt(1),
  discount_ars: z.number().int().nonnegative(),
  pack_total: pesos,
  conditions: z.object({
    fixed_ars: z.literal(true),
    payment_rates: z.array(rate).min(1),
    ip_option_rate: rate,
  }),
  milestones_ars: z.array(pesos).min(1),
  ip_option_ars: pesos,
});

function checkArsQuote(dir: string, res: CheckResult): void {
  const parsed = arsQuote.safeParse(readJson(join(dir, ARS_SOURCE)));
  const md = readMd(join(dir, ARS_DOCUMENT));
  const plan = readMd(join(dir, PLAN));
  check(parsed.success, 'ARS: fuente JSON válida y precio fijo en pesos', res);
  check(Boolean(md?.trim()), 'ARS: presupuesto en Markdown presente', res);
  check(Boolean(plan?.trim()), 'ARS: plan de trabajo presente', res);
  if (!parsed.success || !md || !plan) return;

  const q = parsed.data;
  const rates = q.conditions.payment_rates;
  const payments = q.milestones_ars;
  const subtotal = q.modules.reduce((sum, item) => sum + item.ars, 0);
  const discount = Math.round(subtotal * q.discount_rate);
  const total = subtotal - discount;
  const option = Math.round(total * q.conditions.ip_option_rate);
  check(subtotal === q.individual_total, 'ARS: suma de módulos', res);
  check(discount === q.discount_ars && total === q.pack_total, 'ARS: descuento y total', res);
  check(option === q.ip_option_ars, 'ARS: importe de la opción de PI', res);
  check(
    Math.abs(rates.reduce((sum, r) => sum + r, 0) - 1) < 1e-9 &&
      payments.length === rates.length &&
      payments.every((amount, i) => amount === Math.round(total * rates[i]!)) &&
      payments.reduce((sum, amount) => sum + amount, 0) === total,
    'ARS: hitos por porcentaje y suma del 100% del precio',
    res,
  );

  const money = (n: number) => 'ARS ' + n.toLocaleString('es-AR');
  const percent = (n: number) => Number((n * 100).toFixed(8)) + '%';
  const lines = md
    .replaceAll('*', '')
    .split(/\r?\n/)
    .map((line) => line.trim());
  const text = lines.join(' ').replace(/\s+/g, ' ').toLowerCase();
  // El punto de miles no debe confundirse con un fin de oración.
  const has = (phrase: string) => (text + ' ').includes(phrase.toLowerCase() + ' ');
  const rows = lines
    .filter((line) => line.startsWith('|') && line.endsWith('|'))
    .map((line) => line.split('|').at(-2)?.trim())
    .filter((cell) => cell && /^ARS [\d.]+$/.test(cell));
  const amounts = [...q.modules.map((item) => item.ars), subtotal].map(money);
  check(
    rows.length === amounts.length && amounts.every((amount, i) => rows[i] === amount),
    'ARS: tabla de módulos y subtotal',
    res,
  );
  check(
    has(`descuento del ${percent(q.discount_rate)}, equivalente a ${money(discount)}.`) &&
      has(`total del conjunto es ${money(total)}.`),
    'ARS: descuento y precio del conjunto en el presupuesto',
    res,
  );
  const bullets = lines.filter((line) => /^- [\d.,]+%:/.test(line));
  check(
    bullets.length === rates.length &&
      rates.every((r, i) => bullets[i]?.startsWith(`- ${percent(r)}: ${money(payments[i] ?? 0)},`)),
    'ARS: porcentajes e importes de los hitos en el presupuesto',
    res,
  );
  check(
    has(
      `opción por ${money(option)} adicionales, equivalente al ${percent(q.conditions.ip_option_rate)},`,
    ) && has(`total de honorarios de ${money(total + option)}.`),
    'ARS: opción de PI y total en el presupuesto',
    res,
  );
  check(
    !/\b(?:USD|d[oó]lar(?:es)?)\b/i.test(md + '\n' + plan),
    'ARS: sin moneda USD en presupuesto y plan',
    res,
  );
  checkPrecioNoVinculadoAHoras(md, 'presupuesto ARS', res);
}

export function checkClient(slug: string, clientsDir = CLIENTS_DIR): CheckResult {
  const res: CheckResult = { ok: true, messages: [] };
  const dir = join(clientsDir, slug);
  res.messages.push(`\n=== ${slug} ===`);

  if ([ARS_SOURCE, ARS_DOCUMENT].some((file) => existsSync(join(dir, file)))) {
    checkArsQuote(dir, res);
    if (!COMMERCIAL_ARTIFACTS.some((file) => file !== PLAN && existsSync(join(dir, file))))
      return res;
  }
  if (!isCommercialPackage(dir)) {
    res.messages.push(
      `INFO sin estructura de paquete comercial (${COMMERCIAL_ARTIFACTS.length} artefactos ausentes): no aplica`,
    );
    return res;
  }

  // ── 1. Contrato ────────────────────────────────────────────────────────────
  const contrato = readMd(join(dir, '06-anexos/contrato-servicios.md'));
  if (contrato) {
    check(
      /cláusula 8\.3|clausula 8\.3/.test(contrato),
      'contrato: cláusula 8.3 (opción de compra PI) presente',
      res,
    );
    check(
      /cláusula 8\.2|clausula 8\.2/.test(contrato),
      'contrato: cláusula 8.2 (licencia de uso) presente',
      res,
    );
    check(/40 %|40%/.test(contrato), 'contrato: adicional 40% mencionado', res);
    check(
      !/open source|Open Source|open-source/i.test(contrato),
      "contrato: NO menciona 'open source'",
      res,
    );
    check(/Anexo VI|Anexo V/.test(contrato), 'contrato: anexo de entregables presente', res);
    check(/paquete cerrado/.test(contrato), "contrato: 'paquete cerrado' presente", res);
    check(
      /100 % adelantad|100% adelantad/.test(contrato),
      'contrato: pagos 100% adelantados presentes',
      res,
    );
    check(
      /no comenzará las actividades|no comenzara las actividades/.test(contrato),
      'contrato: no inicia etapa sin pago acreditado',
      res,
    );
    checkModeloFiscal(contrato, res);
    checkPrecioNoVinculadoAHoras(contrato, 'contrato', res);
    check(
      !/Plazo de pago: hasta 5 dias|5 dias habiles desde la aceptacion/.test(contrato),
      'contrato: sin plazo de pago post-aceptación (modelo viejo)',
      res,
    );
    const v = contrato.match(/Versión:\s*([\d.]+)/);
    if (v) res.messages.push(`INFO contrato versión: ${v[1]}`);
  } else {
    check(false, 'contrato: 06-anexos/contrato-servicios.md no encontrado', res);
  }

  // ── 2. Propuesta ───────────────────────────────────────────────────────────
  const propuesta = readMd(join(dir, '01-propuesta/propuesta-proyecto.md'));
  if (propuesta) {
    check(/14\.5/.test(propuesta), 'propuesta: sección 14.5 (PI y entregables) presente', res);
    check(/40 %|40%/.test(propuesta), 'propuesta: adicional 40% mencionado', res);
    check(
      /código fuente no forma parte|codigo fuente no forma parte/.test(propuesta),
      'propuesta: código fuente excluido del paquete estándar',
      res,
    );
    checkPrecioNoVinculadoAHoras(propuesta, 'propuesta', res);
  } else {
    check(false, 'propuesta: 01-propuesta/propuesta-proyecto.md no encontrado', res);
  }

  // ── 3. Plan de trabajo ─────────────────────────────────────────────────────
  const plan = readMd(join(dir, '02-plan-de-trabajo/plan-de-trabajo.md'));
  if (plan) {
    check(
      /compra de propiedad intelectual|opción de compra|opcion de compra/.test(plan),
      'plan: opción de PI mencionada en F6',
      res,
    );
    check(
      !/Pago inicial \(30|apertura del repositorio|GitHub del cliente/.test(plan),
      'plan: sin restos del modelo viejo (30% / apertura repo / GitHub cliente)',
      res,
    );
  }

  // ── 4. Pitch (JSON) ────────────────────────────────────────────────────────
  const pitch = readJson(join(dir, '07-pitch/pitch-cliente-data.json'));
  if (pitch) {
    const ms = (pitch.milestones as Milestone[]) || [];
    const pctSum = ms.reduce((a, m) => a + (m.percent || 0), 0);
    const usdSum = ms.reduce((a, m) => a + (m.usd || 0), 0);
    const fixed = (pitch.cost_summary as { fixed_price_usd?: number })?.fixed_price_usd;
    const pi = (pitch.cost_summary as { pi_option_usd?: number })?.pi_option_usd;
    const totalPi = (pitch.cost_summary as { total_with_pi_usd?: number })?.total_with_pi_usd;
    check(pctSum === 100, `pitch: hitos suman ${pctSum}% (debe ser 100)`, res);
    if (fixed) check(usdSum === fixed, `pitch: hitos USD ${usdSum} === fixed ${fixed}`, res);
    if (fixed && pi !== null && pi !== undefined)
      check(pi === Math.round(fixed * 0.4), `pitch: pi_option_usd ${pi} === 40% de ${fixed}`, res);
    if (fixed && pi !== null && pi !== undefined && totalPi !== null && totalPi !== undefined)
      check(totalPi === fixed + pi, `pitch: total_with_pi ${totalPi} === ${fixed}+${pi}`, res);
    checkSinCostoInterno(
      (pitch.cost_summary as Record<string, unknown>) ?? {},
      ['total_professional_usd', 'contingency_usd', 'margin_investment_usd'],
      'pitch',
      res,
    );
  } else {
    check(false, 'pitch: 07-pitch/pitch-cliente-data.json no encontrado', res);
  }

  // ── 5. Kickoff (JSON) ──────────────────────────────────────────────────────
  const kickoff = readJson(join(dir, '08-kickoff/kickoff-data.json'));
  if (kickoff) {
    const ms = (kickoff.milestones as Milestone[]) || [];
    const pctSum = ms.reduce((a, m) => a + (m.percent || 0), 0);
    const usdSum = ms.reduce((a, m) => a + (m.usd || 0), 0);
    // Precio fijo por cliente: kickoff.fixed_price_usd si existe, si no 1000 (proyectos promocionales base).
    const expectedFixed = (kickoff.fixed_price_usd as number | undefined) ?? 1000;
    check(pctSum === 100, `kickoff: hitos suman ${pctSum}% (debe ser 100)`, res);
    check(usdSum === expectedFixed, `kickoff: hitos USD ${usdSum} === ${expectedFixed}`, res);
    checkPrecioNoVinculadoAHoras(JSON.stringify(kickoff), 'kickoff', res);
  }

  // ── 6. Addendum ─────────────────────────────────────────────────────────────
  const addendum = readMd(join(dir, '06-anexos/addendum.md'));
  if (addendum) {
    checkPrecioNoVinculadoAHoras(addendum, 'addendum', res);
    warn(
      remiteACondicionesContratoPrincipal(addendum),
      'addendum: remite a las condiciones fiscales del contrato principal',
      res,
    );
  }

  return res;
}

function main(): void {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const slug = args.find((a) => !a.startsWith('--'));

  let slugs: string[];
  if (all) {
    slugs = readdirSync(CLIENTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
      .map((d) => d.name);
  } else if (slug) {
    slugs = [slug];
  } else {
    console.error('Uso: npx tsx src/ops/docs-consistency.ts <cliente-slug> | --all');
    process.exit(2);
  }

  let allOk = true;
  for (const s of slugs) {
    const r = checkClient(s);
    for (const m of r.messages) console.log(m);
    if (!r.ok) allOk = false;
  }

  console.log(allOk ? '\nTODO CONSISTENTE' : '\nHAY INCONSISTENCIAS');
  process.exit(allOk ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
