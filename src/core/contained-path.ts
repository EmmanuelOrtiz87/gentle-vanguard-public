import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { samePath } from './path-identity.js';

/**
 * Resolve a child of a trusted directory. Inspect each existing component, including
 * dangling links, before permitting a new file. Not a lock against concurrent renames.
 */
export function containedPath(root: string, child: string, kind: 'file' | 'directory'): string {
  const parts = child.split(/[\\/]/);
  let path = realpathSync.native(root);
  for (const [index, part] of parts.entries()) {
    if (!part || /[:\0]|[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))
      throw new Error('Ruta relativa inválida');
    path = join(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) continue;
    const directory = index < parts.length - 1 || kind === 'directory';
    if (
      info.isSymbolicLink() ||
      (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
      !samePath(path, realpathSync.native(path))
    )
      throw new Error('No se permiten enlaces ni rutas de tipo inesperado');
  }
  return path;
}
