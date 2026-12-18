/** Local probes must never fall through to a host CLI, even during retries. */
export const LOCAL_EDITORIAL_MODEL = 'ollama/qwen2.5-coder:7b';
export function localEditorialOnly() {
  return process.env.GV_EDITORIAL_LOCAL_ONLY === '1';
}

export function probePreservesFacts(text: string) {
  return (
    /\b123\b/.test(text) &&
    ['2026-11-19', '12,5 EUR', '[[123456]]'].every((value) => text.includes(value))
  );
}
