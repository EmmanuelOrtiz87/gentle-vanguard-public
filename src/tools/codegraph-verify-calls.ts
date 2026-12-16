/**
 * Cross-check direct TS calls in a bounded set of files. No indexing or project builds.
 * node --import tsx src/tools/codegraph-verify-calls.ts src/tools/mcp-suggest.ts checkDemandMap
 */
import Database from 'better-sqlite3';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

function unresolved(symbol: string): string[] {
  const db = new Database('.codegraph/codegraph.db', { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare(
        "SELECT DISTINCT file_path AS file FROM unresolved_refs WHERE reference_name=? AND reference_kind='calls' AND file_path LIKE '%.ts' ORDER BY file_path LIMIT 101",
      )
      .all(symbol) as { file: string }[];
    if (rows.length > 100) throw Error('Más de 100 candidatos. Indicá archivos concretos.');
    return rows.map((r) => r.file);
  } finally {
    db.close();
  }
}

export function verifyCalls(target: string, symbol: string, files: string[], root = process.cwd()) {
  const base = realpathSync(root);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts'],
    types: [],
    noEmit: true,
  };
  const sources = new Map<string, ts.SourceFile>();
  function add(file: string) {
    const absolute = realpathSync(resolve(base, file));
    const local = relative(base, absolute);
    if (isAbsolute(local) || local.startsWith('..') || !local.endsWith('.ts'))
      throw Error('Se requiere un archivo .ts dentro del proyecto');
    const key = absolute.replaceAll('\\', '/');
    if (!sources.has(key))
      sources.set(
        key,
        ts.createSourceFile(key, readFileSync(absolute, 'utf8'), ts.ScriptTarget.ES2022, true),
      );
    return key;
  }
  const destination = add(target);
  files.forEach(add);
  const host = ts.createCompilerHost(options);
  // The built-in Promise type lets TypeScript resolve destructured await import().
  const libDir = dirname(ts.getDefaultLibFilePath(options));
  const isLib = (name: string) =>
    dirname(name) === libDir && /\/lib\.[a-z0-9.]+\.d\.ts$/.test(name);
  const standard = ts.createCompilerHost(options);
  host.getSourceFile = (name, version) =>
    sources.get(name) ?? (isLib(name) ? standard.getSourceFile(name, version) : undefined);
  host.fileExists = (name) => sources.has(name) || (isLib(name) && standard.fileExists(name));
  host.readFile = (name) =>
    sources.get(name)?.text ?? (isLib(name) ? standard.readFile(name) : undefined);
  host.writeFile = () => {
    throw Error('Solo lectura');
  };
  const program = ts.createProgram([...sources.keys()], options, host);
  if (program.getSyntacticDiagnostics().length)
    throw Error('Hay errores de sintaxis en los archivos indicados');
  const checker = program.getTypeChecker();
  const source = sources.get(destination)!;
  const module = checker.getSymbolAtLocation(source);
  const exported =
    module && checker.getExportsOfModule(module).find((item) => item.name === symbol);
  const declarations = exported?.getDeclarations()?.filter(ts.isFunctionDeclaration);
  if (!declarations?.length)
    throw Error('Se requiere una función exportada por el archivo indicado');
  const calls: Array<{ file: string; line: number }> = [];
  for (const [path, file] of sources) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        if (
          declaration &&
          ts.isFunctionDeclaration(declaration) &&
          declarations.includes(declaration)
        ) {
          calls.push({
            file: relative(base, path).replaceAll('\\', '/'),
            line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { target, symbol, filesChecked: sources.size, calls, exhaustive: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, symbol, ...files] = process.argv.slice(2);
  if (!target || !symbol) throw Error('Uso: <archivo.ts> <función exportada> [consumidores.ts...]');
  const candidates = files.length ? files : unresolved(symbol);
  console.log(
    JSON.stringify(
      {
        ...verifyCalls(target, symbol, candidates),
        source: files.length ? 'explicit' : 'unresolved_refs',
      },
      null,
      2,
    ),
  );
}
