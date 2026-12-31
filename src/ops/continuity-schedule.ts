/** Install each user-scoped task once. No replacement of existing tasks or launchers. */
import { existsSync, lstatSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSync } from '../core/run-command.js';
import { createHiddenVbs } from '../infrastructure/bootstrap.js';

const minutes = { engram: 3, nexus: 45 } as const;
export function launcher(store: keyof typeof minutes, root: string) {
  if (!['nexus', 'engram'].includes(store) || /[%\r\n"]/.test(root + process.execPath))
    throw Error('Unsupported task parameters');
  const name = 'Gentle-Vanguard-Continuity-' + store;
  const script = join(root, 'src', 'ops', 'continuity-backup.ts');
  const template = createHiddenVbs(name, script, root);
  const body = template.replace(
    /shell\.Run "([^\r\n]+)", 0, False/,
    'WScript.Quit shell.Run("$1 ' + store + ' run", 0, True)',
  );
  if (template === body) throw Error('Unsupported launcher template');
  return {
    name,
    body,
    interval: minutes[store],
    script,
    path: join(root, '.runtime', name + '.vbs'),
  };
}

// Use fixed PowerShell source. Paths and schedule data are passed separately.
const register = `
$ErrorActionPreference='Stop'
$name=$env:GV_CONTINUITY_NAME
$action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\\wscript.exe') -Argument ('//B //NoLogo "'+$env:GV_CONTINUITY_WRAPPER+'"') -WorkingDirectory $env:GV_CONTINUITY_ROOT
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes ([int]$env:GV_CONTINUITY_INTERVAL))
$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable -Hidden
$user=New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -Action $action -Trigger $trigger -Settings $settings -Principal $user -TaskName $name -Description 'Gentle Vanguard D5 verified local backup' | Out-Null
`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, store] = process.argv.slice(2);
  if (
    process.platform !== 'win32' ||
    process.argv.length !== 4 ||
    mode !== 'install' ||
    (store !== 'engram' && store !== 'nexus')
  )
    throw Error('Expected install engram|nexus on Windows');
  const root = resolve('.');
  if (
    !lstatSync(join(root, '.git')).isDirectory() ||
    !lstatSync(join(root, '.runtime')).isDirectory()
  )
    throw Error('Use primary checkout');
  const task = launcher(store, root);
  if (!existsSync(task.script)) throw Error('Backup implementation missing');
  const bytes = Buffer.from('\ufeff' + task.body, 'utf16le');
  if (!existsSync(task.path)) writeFileSync(task.path, bytes, { flag: 'wx' });
  if (!lstatSync(task.path).isFile() || !readFileSync(task.path).equals(bytes))
    throw Error('Conflicting launcher');
  const result = runSync(
    join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', register],
    {
      timeout: 30000,
      env: {
        GV_CONTINUITY_NAME: task.name,
        GV_CONTINUITY_INTERVAL: String(task.interval),
        GV_CONTINUITY_WRAPPER: task.path,
        GV_CONTINUITY_ROOT: root,
      },
    },
  );
  if (result.status !== 0) throw Error(result.error?.message ?? result.stderr.slice(-650));
  console.log(task.name + ' registered');
}
