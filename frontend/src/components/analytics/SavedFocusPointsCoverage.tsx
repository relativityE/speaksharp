import { pointsMadeCopy } from '@/services/review/savedNextAction';
import React, { useEffect, useState } from 'react';
import { loadSavedFocusPointsCoverage, readSavedSessionProduct, summarizeSavedMeaning, type SavedFocusPointsCoverage as Coverage } from '@/services/objective/savedFocusPointsCoverage';
import { fmtDuration } from '@/utils/focusPace';
import { PRODUCT_NAMES } from '@/constants/productNames';

/**
 * #1258 / #1407 — the saved Focus Points result on the Analytics session detail.
 *
 * Shows exactly what the save persisted: each point the person entered, whether it was detected (and when), and the
 * detected total. Words, not colour alone, carry every state; the colours match the live rail (green Detected, red
 * Not detected, grey Not evaluated). The wording matches the live rail so the review and
 * Analytics never describe the same take differently. Renders nothing for an Open Mic session.
 */
export const SavedFocusPointsCoverage: React.FC<{ sessionId: string }> = ({ sessionId }) => {
    const [coverage, setCoverage] = useState<Coverage | null>(null);

    useEffect(() => {
        let active = true;
        setCoverage(null);
        void (async () => {
            const result = await loadSavedFocusPointsCoverage(sessionId);
            // #1535 (Codex P2 r4116741461): a failed Focus read is shown unless the durable product says this take was
            // Open Mic — then no Focus result is expected and the error would contradict the Open Mic review above it.
            // Focus Points, a legacy row without the marker, and a failed product read all keep the visible error.
            if (result.kind === 'error' && (await readSavedSessionProduct(sessionId)) === 'open_mic') {
                if (active) setCoverage({ kind: 'none' });
                return;
            }
            if (active) setCoverage(result);
        })();
        return () => { active = false; };
    }, [sessionId]);

    if (coverage === null || coverage.kind === 'none') return null;

    if (coverage.kind === 'error') {
        return (
            <p className="mt-4 text-sm text-muted-foreground" data-testid="saved-focus-points-error" role="status">
                {PRODUCT_NAMES.objective} results for this session couldn’t be loaded. Reload to try again.
            </p>
        );
    }

    const { verifiedDetected, verifiedCovered } = summarizeSavedMeaning(coverage.points);
    const made = verifiedCovered ?? 0;
    return (
        <section className="mt-4 rounded-lg border border-[hsl(var(--border))] p-4" data-testid="saved-focus-points" aria-label={`${PRODUCT_NAMES.objective} results`}>
            <div className="flex items-baseline justify-between gap-3">
                <h4 className="text-sm font-extrabold text-neutral-body">{PRODUCT_NAMES.objective}</h4>
                <p className="text-sm font-bold text-neutral-secondary" data-testid="saved-coverage-total">
                    {verifiedDetected === null ? 'Meaning unverified' : pointsMadeCopy(made, verifiedDetected - made, coverage.total, '/')}
                </p>
            </div>
            <ol className="mt-3 space-y-2.5">
                {coverage.points.map((point, i) => {
                    const verified = point.meaningVerified === true && point.status !== 'unavailable';
                    const partial = verified && point.status === 'detected' && point.partial === true;
                    const covered = verified && point.status === 'detected' && !partial;
                    const missing = verified && point.status === 'not_detected';
                    return (
                        <li
                            key={i}
                            data-testid={`focus-point-${i}`}
                            data-status={covered ? 'covered' : partial ? 'partial' : missing ? 'missing' : 'unverified'}
                            className="text-sm leading-snug"
                        >
                            <p className="text-neutral-body">{point.label}</p>
                            <p className={`mt-0.5 text-[12px] font-semibold ${covered ? 'text-status' : partial ? 'text-signature-text' : missing ? 'text-state-error' : 'text-neutral-muted'}`} data-testid={`focus-point-${i}-verdict`}>
                                {covered
                                    ? `Detected${point.detectedAtSeconds !== null ? ` at ${fmtDuration(point.detectedAtSeconds)}` : ''}`
                                    : partial
                                        // No time for partial: saved rows cannot tell a reliable anchor from a weak match.
                                        ? 'Partly detected'
                                        : missing ? 'Not detected' : 'Meaning unverified'}
                            </p>
                            {missing && (
                                <p className="mt-1 text-[13px] leading-snug text-state-error" data-testid={`focus-point-${i}-not-detected`}>
                                    We couldn’t detect this point in the transcript.
                                </p>
                            )}
                        </li>
                    );
                })}
            </ol>
            {/* G20 (as on the live rail, #1534): the detector's limitation is stated ONCE, below the list — never in a row. */}
            <p className="mt-3 text-[13px] leading-snug text-neutral-secondary" data-testid="saved-focus-points-note">
                {verifiedDetected === null ? 'Meaning-based detection could not be verified for every point in this take.' : 'We checked the meaning of what you said against each point, on this device. It can still miss a point made in very different words.'}
            </p>
        </section>
    );
};

export default SavedFocusPointsCoverage;
