/** Offline check for Markdown shipped at product root and under docs/. */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkDistributionGuides(directory: string) {
  const root = realpathSync(directory);
  const files: string[] = [];
  function visit(dir: string) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.name === 'node_modules' || item.name === '.git') continue;
      const file = join(dir, item.name);
      if (item.isDirectory() && (dir !== root || item.name === 'docs')) visit(file);
      else if (item.isFile() && /\.md$/i.test(item.name)) files.push(file);
    }
  }
  visit(root);
  for (const required of ['README.md', 'docs/getting-started/README.md']) {
    if (!files.includes(resolve(root, required))) throw Error('Missing product guide ' + required);
  }
  let links = 0;
  const broken: Array<{ file: string; url: string }> = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)|^\s*\[[^\]]+\]:\s+(\S+)/gm)) {
      const url = (match[1] ?? match[2]).trim().replace(/^<|>$/g, '').split(/[?#]/, 1)[0];
      if (!url || /^(?:https?:|mailto:|tel:|\/\/)/i.test(url)) continue;
      links++;
      const dest = resolve(dirname(file), decodeURIComponent(url));
      if (existsSync(dest)) {
        const path = relative(root, realpathSync(dest));
        if (!isAbsolute(path) && path.split(sep)[0] !== '..') continue;
      }
      broken.push({ file: relative(root, file), url });
    }
  }
  return { files: files.length, links, broken };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkDistributionGuides(process.argv[2] ?? process.cwd());
  console.log(JSON.stringify(result));
  if (result.broken.length) process.exitCode = 1;
}
