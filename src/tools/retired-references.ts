import ts from 'typescript';
import { posix } from 'node:path';

export function isMonitored(name: string) {
  // GV Deck se valida con su árbol base mediante apps:private.
  return (
    (/\.[mc]?[jt]sx?$/.test(name) &&
      !/(^|\/)(vendor|dist|third_party|node_modules)\//.test(name) &&
      !name.startsWith('apps/gv-deck/source/ui/')) ||
    name === 'config/declarations.json' ||
    name === 'config/quality-gates.json' ||
    name === 'packages/gv-design-system/dist/cli/conformance.js'
  );
}
export function staleReferences(name: string, source: string, tracked: Set<string>) {
  const broken = new Set<string>();
  if (name.endsWith('.json')) {
    for (const [, target] of source.matchAll(
      /"(?:contractTest|tool)"\s*:\s*"((?:src|apps|tests|scripts)\/[^"]+)"/g,
    )) {
      if (!tracked.has(target)) broken.add(target);
    }
    return broken;
  }

  const mandatory =
    /^tests\/unit\/(rovo-pilot-local-evidence|alexandria-evaluation|alexandria-free-response|command-center-stop)\.test\.ts$/.test(
      name,
    );
  if (!mandatory && !/(import|require|export|apps\/)/.test(source)) return broken;
  const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
  const constants = new Map<string, string>();
  const imports: ts.Node[] = [];
  function visit(node: ts.Node) {
    if (
      mandatory &&
      ((ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
        ['skip', 'todo'].includes(node.name.text)) ||
        (ts.isPropertyAccessExpression(node) && ['skip', 'todo'].includes(node.name.text)))
    )
      broken.add(name + ' (prueba obligatoria omitida)');
    if (
      ts.isStringLiteralLike(node) &&
      /^apps\/[-\w]+\/[\w./-]+\.[jt]sx?$/.test(node.text) &&
      name.includes('gv-design-system/') &&
      !tracked.has(node.text)
    )
      broken.add(node.text);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isStringLiteralLike(node.initializer)
    )
      constants.set(node.name.text, node.initializer.text);
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) imports.push(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length
    )
      imports.push(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const node of imports) {
    const ref = ts.isStringLiteralLike(node)
      ? node.text
      : ts.isIdentifier(node)
        ? constants.get(node.text)
        : undefined;
    if (!ref?.startsWith('.')) continue;
    let target = posix.join(posix.dirname(name), ref);
    if (
      name.startsWith('apps/voice-studio/standalone/') &&
      !tracked.has(target.replace(/\.js$/, '.ts'))
    )
      target = target.replace(/^apps\/voice-studio\/standalone\//, '');
    if (
      name === 'apps/vanguard-connect/scripts/standalone.test.mjs' &&
      target === 'apps/vanguard-connect/scripts/installer.mjs' &&
      tracked.has('apps/vanguard-connect/scripts/installer.ts') &&
      tracked.has('apps/vanguard-connect/scripts/package-installer.ts')
    )
      continue;
    const base = target.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
    if (
      ![
        target,
        base,
        target.replace(/\.js$/, '.tsx'),
        ...['ts', 'tsx', 'js', 'mjs', 'cjs', 'json'].flatMap((ext) => [
          target + '.' + ext,
          target + '/index.' + ext,
        ]),
      ].some((file) => tracked.has(file))
    )
      broken.add(target);
  }
  return broken;
}

/** Scripts de la raíz y delegaciones a paquetes del monorepo. */
export function missingCommands(manifest: string, lookup: (file: string) => string | undefined) {
  const root = JSON.parse(manifest).scripts ?? {};
  const missing: string[] = [];
  for (const [id, command] of Object.entries(root)) {
    if (typeof command !== 'string') continue;
    const cd = command.match(/^cd (\S+) && (?:npm run |pnpm (?:run )?)([\w:-]+)/);
    if (cd) {
      const child = lookup(cd[1] + '/package.json');
      if (!child || !Object.hasOwn(JSON.parse(child).scripts ?? {}, cd[2]))
        missing.push(id + ' -> ' + cd[1] + '#' + cd[2]);
      continue;
    }
    for (const [, key] of command.matchAll(/\bnpm run ([\w:-]+)/g)) {
      if (!Object.hasOwn(root, key)) missing.push(id + ' -> ' + key);
    }
  }
  return missing;
}
