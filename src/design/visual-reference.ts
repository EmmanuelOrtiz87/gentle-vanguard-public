import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

export async function difference(expected: Buffer, actual: Buffer) {
  const decode = (png: Buffer) =>
    sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const [a, b] = await Promise.all([decode(expected), decode(actual)]);
  const { width, height } = a.info;
  if (width !== b.info.width || height !== b.info.height) return { resized: true, changed: 1 };
  let changed = 0;
  const diff = Buffer.alloc(width * height * 4);
  for (let i = 0; i < a.data.length; i += 4) {
    for (let j = i; j < i + 4; j++) {
      if (Math.abs(a.data[j] - b.data[j]) > 12) {
        changed++;
        diff.writeUInt32BE(0xff245fff, i);
        break;
      }
    }
  }
  return {
    resized: false,
    changed: changed / (width * height),
    diff: changed
      ? await sharp(diff, { raw: { width, height, channels: 4 } })
          .png()
          .toBuffer()
      : undefined,
  };
}

export function references(label: string, record: boolean) {
  if (!/^[a-z0-9_-]{1,50}$/.test(label)) throw Error('Nombre de referencia inválido');
  const dir = join('.runtime', 'gv-visual', label);
  const target = join(dir, 'reference');
  if (record && existsSync(target)) throw Error('La referencia ya existe. Usá otro nombre.');
  const output = record ? target : join(dir, 'comparison-' + Date.now());
  mkdirSync(output, { recursive: true });
  const names: string[] = [];
  const errors: string[] = [];
  return {
    async check(name: string, bytes: Buffer) {
      if (!/^[a-z0-9_-]+$/.test(name) || names.includes(name))
        throw Error('Caso inválido o duplicado ' + name);
      names.push(name);
      const file = name + '.png';
      writeFileSync(join(output, file), bytes, { flag: 'wx' });
      if (record) return;
      const { resized, changed, diff } = await difference(readFileSync(join(target, file)), bytes);
      if (diff) writeFileSync(join(output, name + '-diff.png'), diff);
      if (resized || changed > 0.001)
        errors.push(name + ' ' + (resized ? 'dimensiones' : (changed * 100).toFixed(3) + '%'));
    },
    finish() {
      if (!names.length) throw Error('No hay capturas');
      const list = JSON.stringify(names.sort(), null, 2);
      if (!record && readFileSync(join(target, 'cases.json'), 'utf8') !== list)
        errors.push('Cambió la lista de casos');
      writeFileSync(join(output, 'cases.json'), list);
      writeFileSync(join(output, 'failures.json'), JSON.stringify(errors, null, 2));
      console.log(output, names.length, 'capturas', errors.length, 'diferencias');
      if (errors.length) throw Error(errors.join(', '));
    },
  };
}
