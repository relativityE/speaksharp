// #2272 report-only Private warm-failure observation. Content-free by construction: a bounded count of attempted (blocked)
// model downloads and one closed readiness category. Printed only when the warm stage has already failed; it never feeds a
// verdict or an assertion, and carries no URL, path, identifier or text.
export const WARM_MODEL_STATUSES = ['ready', 'idle', 'loading', 'download-required', 'init-failed', 'error'] as const;

export function warmObservationLine(attempted: number, status: string | null): string {
  const count = Number.isSafeInteger(attempted) && attempted >= 0 ? String(Math.min(attempted, 999)) : 'unknown';
  const readiness = status === null ? 'missing' : (WARM_MODEL_STATUSES as readonly string[]).includes(status) ? status : 'other';
  return `PRIVATE_WARM_OBSERVATION attempted=${count} readiness=${readiness}`;
}
