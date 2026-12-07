/**
 * J1.f / J7.d: a verified account deletion signs the user out, and the one-instance wrapper (SingleBrowserInstance)
 * then swaps the signed-in `<AccountAppInstance key={owner}>` for a plain fragment, which remounts the routed page.
 * Without this handoff the remounted deletion page has lost its result and never tells the user the account is gone.
 *
 * The handoff is deliberately minimal:
 * - in memory only (never written to storage), for the deletion route only;
 * - set only after the page has a verified deletion result;
 * - it names one fixed confirmation, never an account id, email, request id, status capability or credential;
 * - the remounted page reads it while rendering, and shows it only while signed out (it has no owner to match);
 * - every deletion page clears it when it unmounts: leaving the route, a new sign-in's remount, or the sign-out
 *   remount itself, which runs after the replacement page has already read it.
 * So it survives exactly the sign-out remount, and nothing reaches a later visit or a newly signed-in account.
 */
export type DeletionConfirmation = 'deleted' | 'deleted_notice' | 'deleted_cleanup_unverified';

let handedOff: DeletionConfirmation | null = null;

export const deletionConfirmationHandoff = {
    set(confirmation: DeletionConfirmation): void { handedOff = confirmation; },
    peek(): DeletionConfirmation | null { return handedOff; },
    clear(): void { handedOff = null; },
};
