/**
 * U05: a sign-in problem that is not the person's email or password. The sign-in library reports a request that never got an
 * answer, and a 502/503/504 answer, as one error type; only the status tells them apart (0 or none = no answer).
 */
export const AUTH_NO_CONNECTION = 'We couldn’t connect. Check your connection, then try again.';
export const EMAIL_NOT_CONFIRMED = 'Confirm your email first. Open the link we sent you, then sign in.';

export type AuthOutage = 'no_connection' | 'service_down';

export function authOutage(err: unknown): AuthOutage | null {
  if (!err || typeof err !== 'object') return null;
  const { name, message, status } = err as { name?: unknown; message?: unknown; status?: unknown };
  if (typeof status === 'number' && status >= 500) return 'service_down';
  if (name === 'AuthRetryableFetchError') return 'no_connection';
  // Each browser words a request that got no answer differently.
  return !status && typeof message === 'string' && /failed to fetch|load failed|networkerror/i.test(message) ? 'no_connection' : null;
}
