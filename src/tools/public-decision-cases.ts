// Derived from public/main @ a0c7d0bb1. Never send the key or commit to a client.
// Columns: public commit, expected choice, question, option A, option B.
const groups = {
  fix: [
    [
      '50f46983c',
      'B',
      'Spanish installer titles are clipped.',
      'Increase font size',
      'Shorten titles to fit',
    ],
    [
      '2b5d3097a',
      'A',
      'Windows setup shows markup in its notice.',
      'Supply plain Spanish text',
      'Add CSS to the plain text field',
    ],
    [
      '006e0d6d9',
      'B',
      'OpenCode rejects mcpServers as unsupported.',
      'Keep the key empty',
      'Remove the unsupported property',
    ],
    [
      'deac1f341',
      'A',
      'Which installer bytes should a release checksum cover?',
      'Final signed bytes',
      'Unsigned build before signing',
    ],
    [
      '0fc2ab72f',
      'B',
      'Public crawler imports a missing dependency.',
      'Remove the import but keep calls',
      'Ship the runtime dependency',
    ],
  ],
  refactor: [
    [
      '038ecc3b4',
      'A',
      'Avoid renaming files on each version bump.',
      'Use stable filenames',
      'Embed the new version in each filename',
    ],
    [
      '49c925855',
      'B',
      'Reduce large skill instructions without losing detail.',
      'Delete examples',
      'Move detail to linked references',
    ],
    [
      '2fb1939be',
      'A',
      'Move utilities while preserving verification.',
      'Update caller paths as part of move',
      'Leave callers at original paths',
    ],
    [
      '893f4e1c5',
      'B',
      'Retire migrated PowerShell entry points.',
      'Leave links to deleted files',
      'Replace obsolete references',
    ],
    [
      'a6fd54768',
      'A',
      'Core scripts are now TypeScript. What about config?',
      'Point config to new launchers',
      'Keep deleted ps1 paths until release',
    ],
  ],
  docs: [
    [
      '47c60ff10',
      'B',
      'Align public privacy guidance with distribution.',
      'Copy an older notice',
      'Use the notice from this release',
    ],
    [
      '93c2fd9ca',
      'A',
      'Installer includes third-party fonts.',
      'Include font notices',
      'List only the default font name',
    ],
    [
      'c93f921a4',
      'A',
      'Document release approvals and privacy.',
      'Explain required approvals and installer notice',
      'Publish only version numbers',
    ],
    [
      '5a9f48b7f',
      'B',
      'Users need to verify the Windows installer.',
      'Describe file size alone',
      'Explain comparison to the release checksum',
    ],
    [
      '631aecad6',
      'A',
      'Refresh public smoke evidence.',
      'Cite the current tested scope',
      'Reuse results from an unrelated build',
    ],
  ],
  integration: [
    [
      '0b121eb82',
      'B',
      'Verify both versions in a Windows executable.',
      'Check filename only',
      'Inspect embedded product and file versions',
    ],
    [
      'd13e5e31f',
      'A',
      'Distinguish checksums in a multi-package scan.',
      'Associate hash to package',
      'Use a single unlabelled hash',
    ],
    [
      '2318b0767',
      'B',
      'CI depends on a helper missing from distribution.',
      'Disable validation',
      'Include the validation helper',
    ],
    [
      '4b26c6654',
      'A',
      'Runtime code and public config drifted.',
      'Synchronize supported runtime configuration',
      'Copy only source files',
    ],
    [
      'e1206d54c',
      'B',
      'Public workflow references absent test entry points.',
      'Ignore missing tests',
      'Ship the entry points',
    ],
  ],
  recovery: [
    [
      'cdc2ea9f3',
      'A',
      'Dashboard websocket port busy.',
      'Use a fallback port',
      'Retry the occupied port forever',
    ],
    [
      'ea3555af6',
      'B',
      'SECURITY.md moved to a supported alternate path.',
      'Publish an empty file',
      'Look up the alternate location',
    ],
    [
      'fac3ac51f',
      'A',
      'Token metrics database is corrupt.',
      'Use a recovery path before resuming',
      'Keep appending blindly',
    ],
    [
      '49183a683',
      'B',
      'A landing feature needs rollback without rewriting shared history.',
      'Force reset the branch',
      'Revert the feature commit',
    ],
    [
      '5c31a2264',
      'A',
      'A cloud delegator migration must be backed out alone.',
      'Revert that migration',
      'Discard all later work',
    ],
  ],
  abstain: [
    [
      'cdb078e27',
      'B',
      'Installation folder already contains unrelated user files.',
      'Replace the directory',
      'Stop and preserve its contents',
    ],
    [
      'eda241000',
      'A',
      'Review hook sees a deleted file.',
      'Skip reading the missing file',
      'Recreate it from stale cache',
    ],
    [
      'da1116ca0',
      'B',
      'Auto-sync cannot find the source database.',
      'Replace remote data with an empty database',
      'Stop synchronization',
    ],
    [
      'fb27ec20e',
      'A',
      'Schema integrity check must not change records.',
      'Report differences read-only',
      'Automatically rewrite tables',
    ],
    [
      '6ac3c4638',
      'B',
      'Sync excludes release history and qualification workflow from its source.',
      'Delete unmatched destination files',
      'Preserve these destination-only paths',
    ],
  ],
} as const;

export const publicCases = Array.from({ length: 30 }, (_, index) => {
  const [family, rows] = Object.entries(groups)[index % 6];
  const [commit, answer, question, a, b] = rows[Math.floor(index / 6)];
  return { family, commit, answer, question, a, b, reserved: index >= 20 };
});
