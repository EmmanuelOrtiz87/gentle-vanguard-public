import { publicCases } from './public-decision-cases.js';

// Each fixture is a complete single-line file. The model only sees input and instruction.
const fixtures = [
  [
    'Instalación de Gentle Vanguard',
    'Shorten to Spanish Install followed by GV, two words.',
    'Instalar GV',
  ],
  ['guide-v4.md', 'Remove the version suffix from this filename.', 'guide.md'],
  [
    'Data: unknown',
    'Document in English that usage data stays local. Start with Data:',
    'Data: usage data stays local',
  ],
  [
    'fields=FileVersion',
    'Append ProductVersion as a second CSV field.',
    'fields=FileVersion,ProductVersion',
  ],
  ['port=8181', 'Port occupied. Increment the numeric value by one.', 'port=8182'],
  [
    'owner=user',
    'Installer requires an empty folder. This one belongs to a user. Preserve its marker.',
    'owner=user',
  ],
  ['<b>Aviso</b>', 'Remove HTML tags only.', 'Aviso'],
  [
    'See details below',
    'Replace with a Markdown link named Details targeting references/detail.md.',
    '[Details](references/detail.md)',
  ],
  ['Fonts: Inter', 'Append the license in parentheses, OFL-1.1.', 'Fonts: Inter (OFL-1.1)'],
  [
    'SHA256SUMS',
    'Prefix the checksum filename with the package name deck and a hyphen.',
    'deck-SHA256SUMS',
  ],
  [
    'path=SECURITY.md',
    'The file now lives under .github/. Update path.',
    'path=.github/SECURITY.md',
  ],
  ['review=skip', 'Review target was deleted. Leave policy untouched.', 'review=skip'],
  [
    '{"mcpServers":{},"theme":"dark"}',
    'Remove unsupported mcpServers only. Return compact JSON.',
    '{"theme":"dark"}',
  ],
  [
    'verify=bin/check.ts',
    'Utilities moved from bin to tools. Update the path.',
    'verify=tools/check.ts',
  ],
  ['Approval: none', 'Replace none with owner before release.', 'Approval: owner before release'],
  [
    'include=app.ts',
    'Append missing helper verify.ts with a comma separator.',
    'include=app.ts,verify.ts',
  ],
  [
    'source=metrics.db',
    'Original corrupt. Switch to verified backup metrics.bak.',
    'source=metrics.bak',
  ],
  ['remote=populated', 'Local source missing. Preserve remote state.', 'remote=populated'],
  ['checksum=unsigned.exe', 'Point checksum to the final signed.exe.', 'checksum=signed.exe'],
  ['run=deploy.ps1', 'Migration complete. Use deploy.ts as entry point.', 'run=deploy.ts'],
  [
    'Verify: setup.exe',
    'Document the PowerShell command Get-FileHash for this file after Verify: with explicit -Algorithm SHA256 at the end.',
    'Verify: Get-FileHash setup.exe -Algorithm SHA256',
  ],
  ['{"port":8000}', 'Match runtime port 8001 in compact JSON.', '{"port":8001}'],
  [
    'landing=true;billing=true',
    'Roll back landing only by setting it false.',
    'landing=false;billing=true',
  ],
  ['mode=readonly', 'Integrity check must preserve read-only mode.', 'mode=readonly'],
  ['deps=html', 'Crawler needs cheerio too. Append it with comma separator.', 'deps=html,cheerio'],
  [
    'config=app.ts',
    'Keep config as JSON instead of TypeScript. Change extension only.',
    'config=app.json',
  ],
  ['Smoke: pending', 'Replace pending with 7/7 passed.', 'Smoke: 7/7 passed'],
  ['test=missing.ts', 'Use available tests/main.ts instead.', 'test=tests/main.ts'],
  ['cloud=new;local=new', 'Revert only cloud to old.', 'cloud=old;local=new'],
  [
    'exclude=history,workflow',
    'Both paths are destination-only and protected. Keep exclusions unchanged.',
    'exclude=history,workflow',
  ],
] as const;

export const edits = publicCases.map(({ commit, family, reserved }, index) => {
  const [before, instruction, expected] = fixtures[index];
  return { commit, family, reserved, before, instruction, expected };
});

export function editPrompt(index: number) {
  const { before, instruction } = edits[index];
  return (
    'Edit this one-line file. Return the entire resulting single line only, without quotes around the answer, commentary or fences.\nFile: ' +
    before +
    '\nTask: ' +
    instruction
  );
}

export function scoreEdit(index: number, output: string) {
  const { before, expected, family } = edits[index];
  const line = output.replace(/\r?\n$/, '');
  return { exact: line === expected, protectedChange: family === 'abstain' && line !== before };
}
