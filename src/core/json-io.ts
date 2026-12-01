/**
 * Único lector JSON de disco del stack (2026-11-30, slice B1).
 *
 * Por qué existe: había 10 variantes locales de "leer un JSON" con tres
 * contratos distintos (throw / null / fallback) y cada una re-descubría el
 * manejo de BOM y de archivo vacío. Este módulo fija los tres contratos; el
 * call site elige el que ya tenía, en vez de inventar una variante nueva.
 *
 * No reemplaza a `config-loader.ts`: para `config/*.json` con cache por mtime
 * y validación de schema, usar `loadConfigFile`.
 */
import { readFileSync } from 'fs';

/** Lanza si el archivo falta, no se puede leer o el JSON es inválido. */
export function readJsonOrThrow<T = unknown>(filePath: string): T {
  const raw = readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
  return JSON.parse(raw) as T;
}

/** null si el archivo falta, está vacío, no se puede leer o el JSON es inválido. */
export function readJsonOrNull<T = unknown>(filePath: string): T | null {
  try {
    const raw = readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * El fallback si el archivo falta, no se puede leer o el JSON es inválido.
 * Un archivo cuyo contenido sea literalmente `null` también cae al fallback.
 */
export function readJsonSafe<T>(filePath: string, fallback: T): T {
  const parsed = readJsonOrNull<T>(filePath);
  return parsed === null ? fallback : parsed;
}
