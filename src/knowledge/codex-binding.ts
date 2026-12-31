/** Resolve only. The host lifecycle owns registration, never the collector. */
export function assessBinding(
  status: number | null,
  stdout: string,
  expected: string | undefined,
): boolean {
  if (status !== 0 || !expected || expected.trim() !== expected) return false;
  try {
    const receipt: unknown = JSON.parse(stdout);
    return (
      typeof receipt === 'object' &&
      receipt !== null &&
      'session_id' in receipt &&
      receipt.session_id === expected
    );
  } catch {
    // Malformed resolver output cannot establish session ownership.
    return false;
  }
}
