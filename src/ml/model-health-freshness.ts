const HEALTH_CACHE_TTL_MS = 5 * 60 * 1000;

/** Health probes write ISO timestamps. A clock skew must not extend eligibility. */
export function isHealthCacheFresh(
  health: { lastChecked?: string | null } | undefined,
  now = Date.now(),
): boolean {
  const stamp = health?.lastChecked;
  if (
    typeof stamp !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d{1,9}|)(?:Z|[+-]\d\d:\d\d)$/.test(stamp)
  )
    return false;
  // Date.parse normalizes impossible dates such as February 30.
  const day = stamp.slice(0, 10);
  const midnight = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day)
    return false;
  const age = now - Date.parse(stamp);
  return age >= 0 && age <= HEALTH_CACHE_TTL_MS;
}
