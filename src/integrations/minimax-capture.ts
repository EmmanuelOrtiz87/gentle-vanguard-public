import { mkdtempSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSync } from '../core/run-command.js';
import { desktopEvidence, miniPrompt } from './client-task-evidence.js';

type CaptureIssue = 'window' | 'task' | 'incomplete' | 'reader';
class CaptureError extends Error {
  constructor(
    readonly category: CaptureIssue,
    message: string,
  ) {
    super(message);
  }
}

export function inspectMiniMax(
  row: Parameters<typeof desktopEvidence>[0],
  id: number,
  read = captureMiniMax,
) {
  const start = performance.now();
  const diagnostic = (category: CaptureIssue | 'complete') => ({
    category,
    durationMs: Math.round(performance.now() - start),
  });
  try {
    const captured = read(id);
    const evidence = desktopEvidence(row, id, captured.text);
    if (!evidence.complete) return { diagnostic: diagnostic('incomplete') };
    return {
      diagnostic: diagnostic('complete'),
      result: {
        ...evidence,
        source: 'windows-accessibility',
        selectedModel: captured.selectedModel,
      },
    };
  } catch (error) {
    return { diagnostic: diagnostic(error instanceof CaptureError ? error.category : 'reader') };
  }
}

// Nested buttons in Electron expose the same label twice. Collapse only adjacent UIA mirrors.
export function normalizeCapture(stdout: string, id: number) {
  const lines = stdout.trim().split(/\r?\n/);
  if (lines[0] !== miniPrompt(id)) throw new CaptureError('task', 'Unexpected MiniMax task');
  const selected = lines.filter(
    (line, i) =>
      !(
        line === lines[i - 1] &&
        ['Read skill engram-memory', 'Used Engram / Mem get observation'].includes(line)
      ),
  );
  if (
    !selected.includes('Read skill engram-memory') ||
    !selected.includes('Used Engram / Mem get observation')
  )
    throw new CaptureError('incomplete', 'Expand both MiniMax summaries before capturing');
  const models = selected.filter((s) => /^model=[a-zA-Z0-9._-]{1,64}$/.test(s));
  return {
    text: selected.join('\n'),
    selectedModel: models.length === 1 ? models[0].slice(6) : undefined,
  };
}

export function captureMiniMax(id: number) {
  if (process.platform !== 'win32' || !process.env.SystemRoot)
    throw Error('MiniMax capture requires Windows');
  const framework = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const dir = mkdtempSync(join(tmpdir(), 'gv-minimax-uia-'));
  const exe = join(dir, 'MiniMaxReader.exe');
  try {
    const compiled = runSync(
      join(framework, 'csc.exe'),
      [
        '/nologo',
        '/codepage:65001',
        '/out:' + exe,
        ...['UIAutomationTypes', 'UIAutomationClient', 'WindowsBase'].map(
          (lib) => '/r:' + join(framework, 'WPF', lib + '.dll'),
        ),
        fileURLToPath(new URL('./MiniMaxReader.cs', import.meta.url)),
      ],
      { cwd: dir, timeout: 15000 },
    );
    if (compiled.status !== 0) throw Error('MiniMax Windows accessibility binding unavailable');
    const result = runSync(exe, [], {
      cwd: dir,
      timeout: 15000,
      input: miniPrompt(id) + '\n',
      maxBuffer: 8192,
    });
    if (result.status !== 0 || result.error || result.signal)
      throw new CaptureError(
        result.status === 3 || result.status === 4
          ? 'window'
          : result.status === 6 || result.status === 7 || result.status === 8
            ? 'task'
            : 'reader',
        'MiniMax capture unavailable',
      );
    return normalizeCapture(result.stdout, id);
  } finally {
    if (existsSync(exe)) unlinkSync(exe);
    rmdirSync(dir);
  }
}
