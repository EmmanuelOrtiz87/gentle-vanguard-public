import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

function inside(root: string, target: string) {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

// Only repository mirrors share the source tree. Keep standalone exports portable.
export function windsurfLinks(body: string, source: string, plugin: string, root = process.cwd()) {
  const name = basename(dirname(source));
  if (
    resolve(source) !== resolve(root, 'skills', name, 'SKILL.md') ||
    resolve(plugin) !== resolve(root, '.windsurf', 'plugins', name)
  )
    return body;
  const base = realpathSync(root);
  let fence = '';
  return body
    .split('\n')
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker || fence) {
        if (!fence) fence = marker ?? '';
        else if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
        return line;
      }
      return line.replace(
        /(`+).*?\1|(?<!\\)\]\(([^\s()?#]+)([?#][^\s()]*)?\)/g,
        (original, code, url: string, suffix: string | undefined) => {
          if (code || /^(?:[a-z][\w+.-]*:|[/\\])/i.test(url) || /%|\\/.test(url)) return original;
          const target = resolve(dirname(source), url);
          if (!inside(root, target) || !existsSync(target) || !inside(base, realpathSync(target)))
            return original;
          const link = relative(plugin, target).split(sep).join('/');
          return '](' + link + (url.endsWith('/') ? '/' : '') + (suffix ?? '') + ')';
        },
      );
    })
    .join('\n');
}
