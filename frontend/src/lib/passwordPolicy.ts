/**
 * New and changed passwords need 15 characters: NIST SP 800-63B-4's minimum when a password is the only sign-in factor.
 * Length only, no composition rules. The server's own minimum is the enforcement; this check is for a clear, early message.
 * Signing in is never checked here, so an account whose password predates this rule keeps working.
 */
export const MIN_NEW_PASSWORD_LENGTH = 15;

/** Counts characters as the standard does (Unicode code points), so an emoji is one, not two. */
export const isNewPasswordTooShort = (password: string): boolean => [...password].length < MIN_NEW_PASSWORD_LENGTH;

export const PASSWORD_TOO_SHORT = `Your password must be at least ${MIN_NEW_PASSWORD_LENGTH} characters long.`;

/** The provider refused the new password itself, not the session or the reset link. */
export const isWeakPasswordError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'weak_password';
