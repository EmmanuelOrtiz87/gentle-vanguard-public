import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  finalizePublicRuntime,
  PUBLIC_EDITORIAL_SOURCES,
  PUBLIC_EXCLUDED_SOURCE_PATHS,
} from '../installer/payload.js';

/** Owner-approved source closure for src/orchestration/editorial-audio.ts. */
export function syncPublicEditorialSources(privateRepo: string, targetDir: string): void {
  const files = PUBLIC_EDITORIAL_SOURCES;
  for (const file of files) {
    if (!existsSync(join(privateRepo, file))) {
      throw new Error(`Public editorial source missing: ${file}`);
    }
  }
  for (const file of files) {
    const target = join(targetDir, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(privateRepo, file), target);
  }
}

export function removePrivatePublicSources(targetDir: string, privateRepo = targetDir): void {
  finalizePublicRuntime(privateRepo, targetDir);
  for (const relativePath of PUBLIC_EXCLUDED_SOURCE_PATHS) {
    const absolutePath = join(targetDir, relativePath);
    if (existsSync(absolutePath)) rmSync(absolutePath, { recursive: true, force: true });
  }
}
