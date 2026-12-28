/**
 * #1045 finding 1 — pause evidence must be validated STRUCTURALLY, never by object truthiness.
 *
 * `pause_metrics: {}` is a truthy object carrying no measurement. Treating its presence as evidence
 * let an empty snapshot contribute a 0 to the pause aggregate, which is the same false claim as the
 * missing-data case it was meant to fix. A snapshot counts as evidence only when every measurement
 * field is present and finite.
 *
 * A zero among measured values is real evidence and is kept: "you took no long pauses" is a finding.
 * PO 2026-12-23 (A6): a snapshot whose values are ALL zero is different. It is also exactly what the app saves when no
 * audio reached the pause detector, so a saved all-zero row supports no claim (the rule repeat comparisons already use).
 * Only the take's own detector can say the zeros were measured; it passes `measuredThisTake`. Such a take is saved with
 * `PAUSES_MEASURED_KEY`, so someone who spoke without one countable pause still gets their score later. Rows without the mark
 * (older ones, and any take whose detector heard nothing) keep claiming nothing.
 */
export const PAUSES_MEASURED_KEY = 'pausesMeasured';
export const PAUSES_MEASURED = 1;

export const PAUSE_EVIDENCE_FIELDS = [
    'silencePercentage',
    'transitionPauses',
    'extendedPauses',
    'longestPause',
] as const;

export const hasValidPauseEvidence = (snapshot: unknown, measuredThisTake = false): boolean => {
    if (!hasCompletePauseSnapshot(snapshot)) return false;
    return measuredThisTake || (snapshot as Record<string, unknown>)[PAUSES_MEASURED_KEY] === PAUSES_MEASURED || PAUSE_EVIDENCE_FIELDS.some((field) => (snapshot as Record<string, unknown>)[field] !== 0);
};

/** Every pause field is present and finite. Says nothing about whether an all-zero snapshot was measured. */
export const hasCompletePauseSnapshot = (snapshot: unknown): boolean => {
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) return false;
    const record = snapshot as Record<string, unknown>;
    return PAUSE_EVIDENCE_FIELDS.every((field) => {
        const value = record[field];
        return typeof value === 'number' && Number.isFinite(value);
    });
};
