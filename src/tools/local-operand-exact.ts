/** Narrow, offline alternative for the two Spanish instruction forms in the operand lab. */
import { pathToFileURL } from 'node:url';

const sumFirst =
  /^Suma (?<a>-?(?:0|[1-9]\d*)) y (?<b>-?(?:0|[1-9]\d*)), invierte y cuenta las letras de "(?<word>[a-záéíóúüñ]+)"\.$/u;
const wordFirst =
  /^Cuenta e invierte "(?<word>[a-záéíóúüñ]+)"\. También suma (?<a>-?(?:0|[1-9]\d*)) y (?<b>-?(?:0|[1-9]\d*))\.$/u;

export function solveOperands(text: string) {
  if (text.length > 256) return null;
  const normalized = text.normalize('NFC');
  const values = (sumFirst.exec(normalized) ?? wordFirst.exec(normalized))?.groups;
  if (!values) return null;
  const a = Number(values.a),
    b = Number(values.b),
    word = values.word,
    sum = a + b;
  if (![a, b, sum].every(Number.isSafeInteger) || word.length > 32) return null;
  return { sum, reversed: [...word].reverse().join(''), count: word.length };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = process.argv.length === 3 ? solveOperands(process.argv[2]) : null;
  console.log(JSON.stringify(result));
  if (!result) process.exitCode = 2;
}
