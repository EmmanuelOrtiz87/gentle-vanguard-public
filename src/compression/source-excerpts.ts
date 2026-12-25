import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

/** UTF-8 budget for numbered source lines, excluding the cursor and serialization. */
function linePage(limit: number, sourceBytes?: number) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Expected a positive --max-lines');
  if (sourceBytes !== undefined && (!Number.isSafeInteger(sourceBytes) || sourceBytes < 1))
    throw Error('Expected a positive --source-bytes');
  const lines: string[] = [];
  let remaining = sourceBytes;
  return {
    lines,
    append(n: number, text: string) {
      if (lines.length === limit) return false;
      const line = n + ':' + text;
      if (remaining !== undefined) {
        const size = Buffer.byteLength(line) + (lines.length ? 1 : 0);
        if (size > remaining) {
          if (!lines.length)
            throw Error('Line ' + n + ' requires --source-bytes ' + size + ' or more');
          return false;
        }
        remaining -= size;
      }
      lines.push(line);
      return true;
    },
  };
}

/** One-based inclusive ranges. Preserve source text, merge overlaps and never abbreviate code. */
export function sourceExcerpt(source: string, ranges: string, limit = 40, sourceBytes?: number) {
  const page = linePage(limit, sourceBytes);
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const spans = ranges
    .split(',')
    .map((range) => {
      const parts = range.split(':');
      if (parts.length > 2 || parts.some((p) => !/^[1-9]\d*$/.test(p)))
        throw Error('Expected --lines N or N:M, separated by commas');
      const start = Number(parts[0]),
        end = Number(parts[1] ?? parts[0]);
      if (start > end || end > lines.length)
        throw Error('Range outside source (lines: ' + lines.length + ')');
      return { start, end };
    })
    .sort((a, b) => a.start - b.start);
  const remaining: string[] = [];
  let last = 0;
  for (const { start, end } of spans) {
    let n = Math.max(start, last + 1);
    if (!remaining.length) while (n <= end && page.append(n, lines[n - 1])) n++;
    if (n <= end) remaining.push(n + ':' + end);
    last = Math.max(last, end);
  }
  return { lines: page.lines, next: remaining.join(',') || null };
}

function validateLookup(needle: string, from: number, limit: number) {
  if (!needle || /[\r\n]/.test(needle)) throw Error('Expected a nonempty, single-line literal');
  if (![from, limit].every((n) => Number.isSafeInteger(n) && n > 0))
    throw Error('Expected positive --from and --max-lines');
}

/** Literal single-file lookup. Return the first omitted hit as the resume cursor. */
export function locateLines(source: string, needle: string, from = 1, limit = 40) {
  validateLookup(needle, from, limit);
  const hits: number[] = [];
  const lines = source.split(/\r?\n/);
  for (let i = from - 1; i < lines.length; i++) {
    if (!lines[i].includes(needle)) continue;
    if (hits.length === limit) return { hits, next: i + 1 };
    hits.push(i + 1);
  }
  return { hits, next: null };
}

/** Resume at the first omitted source line, even inside overlapping neighborhoods. */
export function matchingLines(
  source: string,
  needle: string,
  from = 1,
  limit = 40,
  around = 0,
  sourceBytes?: number,
) {
  if (!Number.isSafeInteger(around) || around < 0) throw Error('Expected nonnegative --around');
  validateLookup(needle, from, limit);
  const sourceLines = source.split(/\r?\n/);
  if (sourceLines.at(-1) === '') sourceLines.pop();
  const { lines, append } = linePage(limit, sourceBytes);
  let cursor = from;
  for (let n = Math.max(1, from - around); n <= sourceLines.length; n++) {
    if (!sourceLines[n - 1].includes(needle)) continue;
    cursor = Math.max(cursor, n - around);
    while (cursor <= Math.min(sourceLines.length, n + around)) {
      if (!append(cursor, sourceLines[cursor - 1])) return { lines, next: cursor };
      cursor++;
    }
  }
  return { lines, next: null };
}

export function printExcerpt(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: 'string' },
      recover: { type: 'boolean' },
      lines: { type: 'string' },
      locate: { type: 'string' },
      show: { type: 'boolean' },
      around: { type: 'string' },
      from: { type: 'string' },
      'max-lines': { type: 'string', default: '40' },
      'source-bytes': { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  if (!values.file || (values.locate === undefined) === (values.lines === undefined))
    throw Error('Use --file with either --lines or --locate');
  if (values.recover) {
    values['source-bytes'] ??= '2048';
    if (values.locate !== undefined) {
      values.show = true;
      values.around ??= '2';
    }
  }
  const render = (page: { lines: string[]; next: string | number | null }, cursor: string) => {
    const marked = values.recover && page.lines.length > 0;
    if (values.json) return JSON.stringify(marked ? { ...page, recovery: 'GV-read/1' } : page);
    return [
      ...(marked ? ['GV-read/1'] : []),
      ...page.lines,
      ...(page.next ? ['… ' + cursor + ' ' + page.next] : []),
    ].join('\n');
  };
  if (values.around !== undefined && (!values.show || !/^\d+$/.test(values.around)))
    throw Error('--around requires --show and a nonnegative integer');
  const budget = values['source-bytes'];
  if (
    budget !== undefined &&
    (!/^[1-9]\d*$/.test(budget) ||
      !Number.isSafeInteger(Number(budget)) ||
      (!values.lines && !values.show))
  )
    throw Error('--source-bytes requires a positive integer with --lines or --show');
  const sourceBytes = budget === undefined ? undefined : Number(budget);
  if (values.locate !== undefined) {
    if (values.show) {
      const page = matchingLines(
        readFileSync(values.file, 'utf8'),
        values.locate,
        Number(values.from ?? 1),
        Number(values['max-lines']),
        Number(values.around ?? 0),
        sourceBytes,
      );
      console.log(render(page, '--from') || '0 matches');
      return;
    }
    const { hits, next } = locateLines(
      readFileSync(values.file, 'utf8'),
      values.locate,
      Number(values.from ?? 1),
      Number(values['max-lines']),
    );
    if (values.json) console.log(JSON.stringify({ hits, next }));
    else
      console.log(
        hits.length
          ? '--lines ' + hits.join(',') + (next ? '\n… --from ' + next : '')
          : '0 matches',
      );
    return;
  }
  if (values.show) throw Error('--show requires --locate');
  if (!values.lines || values.from !== undefined)
    throw Error('--lines requires ranges without --from');
  const report = sourceExcerpt(
    readFileSync(values.file, 'utf8'),
    values.lines,
    Number(values['max-lines']),
    sourceBytes,
  );
  console.log(render(report, '--lines'));
}
