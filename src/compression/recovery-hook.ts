// SessionStart stdout is additional context. Never interpolate transcript data or paths.
import { pathToFileURL } from 'node:url';

export function recoveryHint(event: { hook_event_name?: string; source?: string }) {
  if (event?.hook_event_name !== 'SessionStart' || event.source !== 'compact') return;
  return 'GV-recover/1 Si falta código, usá npm run -s optimize:output -- --recover --file RUTA --locate LITERAL (o --lines N:M). Continuá con el cursor solo si hace falta.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  try {
    const hint = recoveryHint(JSON.parse(input));
    if (hint) console.log(hint);
  } catch {
    // An optional hint must not interrupt recovery on malformed host input.
  }
}
