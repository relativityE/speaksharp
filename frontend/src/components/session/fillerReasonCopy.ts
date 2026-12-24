/** PO 2026-12-23 option A: a zero over words states why it cannot be confirmed; never a clean claim (#1472 stands). */
export const PRIVATE_ZERO_REASON = 'Fillers couldn\u2019t be confirmed for this take: Private mode often misses \u201cum\u201d and \u201cuh\u201d.';
export const GENERIC_ZERO_REASON = 'Fillers couldn\u2019t be confirmed for this take.';

export function unconfirmedFillerReason(engine: string | null | undefined): string {
    return engine === 'private' ? PRIVATE_ZERO_REASON : GENERIC_ZERO_REASON;
}
