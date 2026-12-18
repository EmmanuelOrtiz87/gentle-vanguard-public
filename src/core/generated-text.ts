import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Keep the previous generation time when the rendered artifact is unchanged. */
export function writeGeneratedText(path: string, content: string, timestamp?: RegExp): void {
  if (existsSync(path)) {
    const previous = readFileSync(path, 'utf8');
    if (previous === content) return;
    if (timestamp) {
      const oldStamp = previous.match(timestamp);
      const newStamp = content.match(timestamp);
      if (oldStamp && newStamp && previous.replace(timestamp, newStamp[0]) === content) return;
    }
  }
  writeFileSync(path, content);
}
