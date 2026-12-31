/** Offline comparison on fixed synthetic examples. Never accept a store, endpoint or free text. */
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';
import { engramExecutable, labEnvironment } from './engram-native-lab.js';

import { reserve, reserveAbsent } from './engram-hybrid-reserve.js';
const model = 'all-minilm:latest';
const digest = '1b226e2802dbb772b5fc32a58f103ca1804ef7501331012de126ab22f67475ef';
const limit = 5,
  floor = 0.5,
  k = 60;
const kinds = ['literal', 'paraphrase', 'hard'];
// Language | document | verbatim terms | reformulation | competing vocabulary or near miss.
const samples = `
es|Restaurar la base SQLite desde la copia nocturna.|restaurar copia nocturna|recuperar respaldo de madrugada|restaurar base sin crear copia
es|Crear una copia de la base SQLite cada viernes.|crear copia viernes|guardar respaldo semanal|crear copia SQLite antes de restaurar
es|Revocar el acceso del operador con la clave robada.|revocar acceso operador|bloquear usuario comprometido|revocar clave de operador y no renovarla
es|Renovar la clave del operador al vencer el acceso.|renovar clave operador|cambiar contraseña caducada|renovar acceso sin revocar al operador
es|Reintentar el pago de una factura rechazada.|pago factura rechazada|volver a cobrar recibo denegado|reintentar pago sin anular factura
es|Anular el pago de una factura duplicada.|anular factura duplicada|cancelar cobro repetido|anular pago duplicado sin reintentar
en|Restore the SQLite database from the nightly copy.|restore nightly copy|recover yesterday's backup|restore database without creating a copy
en|Create a copy of the SQLite database every Friday.|create copy Friday|save a weekly backup|create SQLite copy before restoring
en|Revoke operator access after a stolen key.|revoke operator access|disable compromised user|revoke operator key instead of renewing
en|Renew the operator key when access expires.|renew operator key|replace expired credentials|renew access without revoking the operator
en|Retry payment for a rejected invoice.|retry rejected invoice|charge a declined bill again|retry payment without canceling invoice
en|Cancel payment for a duplicate invoice.|cancel duplicate invoice|void repeated charge|cancel payment instead of retrying
pt|Restaurar o banco SQLite usando a cópia noturna.|restaurar copia noturna|recuperar backup da madrugada|restaurar banco sem criar cópia
pt|Criar uma cópia do banco SQLite toda sexta-feira.|criar cópia sexta|salvar backup semanal|criar cópia SQLite antes de restaurar
pt|Revogar o acesso do operador após o roubo da chave.|revogar acesso operador|bloquear usuário comprometido|revogar chave do operador sem renovar
pt|Renovar a chave do operador quando o acesso expirar.|renovar chave operador|trocar senha vencida|renovar acesso sem revogar o operador
pt|Repetir o pagamento de uma fatura rejeitada.|repetir fatura rejeitada|tentar cobrar conta recusada novamente|repetir pagamento sem cancelar fatura
pt|Cancelar o pagamento de uma fatura duplicada.|cancelar fatura duplicada|anular cobrança repetida|cancelar pagamento em vez de repetir
`
  .trim()
  .split('\n')
  .map((s) => s.trim().split('|'));
export const documents = samples.map((row) => row[1]);
const absent = [
  ['es', 'pronóstico del tiempo', 'cifrar la copia SQLite', 'enviar factura por correo'],
  ['en', 'tomorrow weather forecast', 'encrypt SQLite copy', 'email invoice to customer'],
  ['pt', 'previsão do tempo', 'criptografar cópia SQLite', 'enviar fatura por email'],
];
type Label = { id: string; gold: number | null };
function fixture(
  samples: string[][],
  absent: string[][],
): Array<Label & { query: string; lang: string; kind: string }> {
  return [
    ...samples.flatMap(([lang, , ...queries], i) =>
      queries.map((query, j) => ({
        id: lang + '-' + ((i % 6) + 1) + '-' + kinds[j],
        lang,
        kind: kinds[j],
        query,
        gold: i + 1,
      })),
    ),
    ...absent.flatMap(([lang, ...queries]) =>
      queries.map((query, j) => ({
        id: lang + '-none-' + (j + 1),
        lang,
        kind: 'none',
        query,
        gold: null,
      })),
    ),
  ];
}
export const cases = fixture(samples, absent);
export const reserveCases = fixture(reserve, reserveAbsent);
export const reserveDocuments = reserve.map((r) => r[1]);
export function parseNative(output: string) {
  if (/^No memories found for: "[^"\r\n]*"$/.test(output.trim())) return [];
  const count = Number(output.match(/^Found (\d+) memor(?:y|ies):/)?.[1]);
  const hits = [...output.matchAll(/^\[(\d+)\] #(\d+) \(decision\)/gm)];
  const ids = hits.map((m) => Number(m[2]));
  if (
    !count ||
    count > limit ||
    ids.length !== count ||
    new Set(ids).size !== count ||
    ids.some((id, i) => id < 1 || id > documents.length || Number(hits[i][1]) !== i + 1)
  )
    throw Error('Unexpected Engram search output');
  return ids;
}

function native(documents: string[], cases: { query: string }[], includeAny = false) {
  const exe = engramExecutable();
  if (!exe) throw Error('Engram unavailable');
  const cwd = mkdtempSync(resolve('.gv-hybrid-'));
  try {
    const cli = (...args: string[]) => {
      const r = runSync(exe, args, { cwd, env: labEnvironment(cwd), timeout: 15000 });
      if (r.status !== 0) throw Error('Engram ' + args[0] + ' failed');
      return r.stdout.trim();
    };
    const version = cli('version');
    cli('export', 'empty.json', '--all');
    const db = new Database(join(cwd, 'engram.db'), { fileMustExist: true });
    try {
      const schema = db
        .prepare("SELECT sql FROM sqlite_master WHERE name='observations_fts'")
        .pluck()
        .get();
      if (
        !String(schema).includes("tokenize='trigram remove_diacritics 1'") ||
        db.prepare('SELECT count(*) FROM observations').pluck().get() !== 0
      )
        throw Error('Expected empty Engram trigram database');
      db.exec("INSERT INTO sessions(id,project,directory) VALUES('test','gv-lab','.')");
      const insert = db.prepare(
        "INSERT INTO observations(id,session_id,type,title,content,project,created_at,updated_at) VALUES(?,'test','decision','I2',?,'gv-lab','2026-01-01 00:00:00','2026-01-01 00:00:00')",
      );
      documents.forEach((doc, i) => insert.run(i + 1, doc));
      if (
        documents.some(
          (doc, i) =>
            !db
              .prepare(
                'SELECT rowid FROM observations_fts WHERE observations_fts MATCH ? AND rowid=?',
              )
              .get('"' + doc + '"', i + 1),
        )
      )
        throw Error('Incomplete native index');
    } finally {
      db.close();
    }
    const rank = (mode: string) =>
      cases.map(({ query }) =>
        parseNative(
          cli('search', query, '--project', 'gv-lab', '--limit', String(limit), '--match', mode),
        ),
      );
    return { version, rankings: rank('all'), partial: includeAny ? rank('any') : [] };
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function normalize(raw: unknown, count: number): number[][] {
  if (!Array.isArray(raw) || raw.length !== count) throw Error('Missing embeddings');
  return raw.map((v) => {
    if (!Array.isArray(v) || v.length !== 384 || !v.every(Number.isFinite))
      throw Error('Invalid embedding');
    const norm = Math.hypot(...v);
    if (!Number.isFinite(norm) || norm === 0) throw Error('Invalid norm');
    return v.map((x) => x / norm);
  });
}
async function embed(documents: string[], cases: { query: string }[]) {
  const local = 'http://127.0.0.1:11434/api/';
  async function request(path: string, body?: string) {
    const response = await fetch(local + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body } : {}),
    });
    if (!response.ok) throw Error('Ollama ' + path + ' failed');
    return response.json();
  }
  const check = async () => {
    const tags = (await request('tags')) as { models: { name: string; digest: string }[] };
    if (!tags.models.some((m) => m.name === model && m.digest === digest))
      throw Error('Local model missing or changed');
  };
  await check();
  const input = [...documents, ...cases.map((c) => c.query)];
  const result = (await request('embed', JSON.stringify({ model, input, truncate: false }))) as {
    embeddings: unknown;
    model: string;
  };
  if (result.model !== model) throw Error('Model mismatch');
  await check();
  return normalize(result.embeddings, input.length);
}

function ordered(scores: Array<[number, number]>) {
  return scores
    .sort(([a, x], [b, y]) => y - x || a - b)
    .slice(0, limit)
    .map(([id]) => id);
}
export function rankVectors(query: number[], docs: number[][]) {
  return ordered(
    docs.flatMap((doc, i) => {
      const score = doc.reduce((s, n, j) => s + n * query[j], 0);
      return score >= floor ? [[i + 1, score] as [number, number]] : [];
    }),
  );
}
export function rrf(fts: number[], vector: number[]) {
  const scores = new Map<number, number>();
  for (const ranking of [fts, vector])
    ranking.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  return ordered([...scores]);
}

type Engine = 'fts' | 'vector' | 'hybrid';
type Row = Label & Record<Engine, number[]>;
export function metrics(rows: Row[], engine: Engine) {
  if (!rows.length) throw Error('No observations');
  const ranks = rows.filter((r) => r.gold !== null).map((r) => r[engine].indexOf(r.gold!) + 1);
  const correct = ranks.filter((r) => r === 1).length;
  const returned = rows.filter((r) => r[engine].length > 0).length;
  return {
    queries: rows.length,
    positives: ranks.length,
    correct,
    returned,
    precision1: returned ? correct / returned : null,
    recall1: ranks.length ? correct / ranks.length : null,
    recall3: ranks.length ? ranks.filter((r) => r > 0 && r <= 3).length / ranks.length : null,
    mrr5: ranks.length ? ranks.reduce((s, r) => s + (r ? 1 / r : 0), 0) / ranks.length : null,
    negatives: rows.length - ranks.length,
    falseAnswers: rows.filter((r) => r.gold === null && r[engine].length > 0).length,
  };
}
export function compare(rows: Row[], engine: Engine) {
  const unsafeReturns: string[] = [],
    wins: string[] = [],
    losses: string[] = [];
  for (const row of rows) {
    const hit = (e: Engine) => (row[e][0] ?? null) === row.gold;
    if (!row.fts.length && row[engine].length && !hit(engine)) unsafeReturns.push(row.id);
    if (hit(engine) !== hit('fts')) (hit(engine) ? wins : losses).push(row.id);
  }
  return { wins, losses, unsafeReturns };
}
export function assess(rows: Array<Row & { kind: string }>) {
  const literals = rows.filter((r) => r.kind === 'literal');
  if (literals.length !== documents.length || literals.some((r) => r.fts[0] !== r.gold))
    throw Error('Missing native positive controls');
  const { losses, unsafeReturns } = compare(rows, 'hybrid');
  return losses.length || unsafeReturns.length ? 'REGRESSION' : 'NO_OBSERVED_LOSS';
}
export async function observe(split: 'calibration' | 'reserve' | 'original') {
  const observations = split === 'reserve' ? reserveCases : cases;
  const corpus = split === 'reserve' ? reserveDocuments : documents;
  if (corpus.length !== 18 || observations.length !== 63) throw Error('Invalid fixture size');
  const { version, rankings, partial } = native(corpus, observations, split !== 'original');
  const vectors = await embed(corpus, observations);
  return { version, model, digest, rankings, partial, vectors, corpus, observations };
}
// Fixed benchmark only. Reuse the isolated client without exposing a free-text API.
export async function observeSemantic(
  second:
    boolean | 'contrast' | 'actions' | 'pilot' | 'phrases' | 'paired' | 'separated' | 'contextual',
) {
  const { sample } = await import('./engram-semantic-reserve.js');
  const { corpus, observations } =
    second === 'phrases'
      ? (await import('./engram-phrase-reserve.js')).phraseReserve()
      : second === 'contextual' || second === 'paired' || second === 'separated'
        ? (await import('./engram-action-reserve.js')).reserve(
            second === 'contextual' ? second : second === 'separated',
          )
        : typeof second === 'string'
          ? (await import('./engram-multilingual-reserve.js'))[second]()
          : sample(second);
  const { intent } = await import('./engram-semantic-intent.js');
  const nativeRanks = native(corpus, observations, true);
  const vectors = await embed(corpus, observations);
  const focused = await embed(
    corpus.map((doc) => intent(doc).content),
    observations.map(({ query }) => ({ query: intent(query).content })),
  );
  return { ...nativeRanks, model, digest, vectors, focused, corpus, observations };
}
async function run() {
  const { version, rankings, vectors } = await observe('original');
  const docs = vectors.slice(0, documents.length);
  const rows = cases.map(({ id, gold, lang, kind }, i) => {
    const fts = rankings[i],
      vector = rankVectors(vectors[documents.length + i], docs);
    return { id, gold, lang, kind, fts, vector, hybrid: rrf(fts, vector) };
  });
  const summarize = (engine: Engine) => ({
    total: metrics(rows, engine),
    byGroup: Object.fromEntries(
      [...kinds, 'none', 'en', 'es', 'pt'].map((key) => [
        key,
        metrics(
          rows.filter((r) => r.lang === key || r.kind === key),
          engine,
        ),
      ]),
    ),
    ...compare(rows, engine),
  });
  const hybrid = summarize('hybrid');
  return {
    version,
    model,
    digest,
    k,
    floor,
    limit,
    documents: documents.length,
    status: assess(rows),
    fts: summarize('fts'),
    vector: summarize('vector'),
    hybrid,
    rows,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw Error('No arguments allowed');
    const report = await run();
    console.log(JSON.stringify(report));
    process.exitCode = report.status === 'REGRESSION' ? 1 : 0;
  } catch (error) {
    console.error(
      JSON.stringify({
        status: 'INCONCLUSIVE',
        reason: error instanceof Error ? error.message : 'Unknown failure',
      }),
    );
    process.exitCode = 2;
  }
}
