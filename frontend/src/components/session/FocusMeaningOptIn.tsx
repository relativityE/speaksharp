/**
 * Focus Points — meaning-based detection, ON BY DEFAULT when `VITE_FOCUS_MEANING_MATCHER_ENABLED` is on (PO 2026-11-29:
 * "There's no separate opt-in for meaning model … it's on by default").
 *
 * Renders NOTHING unless the flag is on. When on, opening Focus Points sets it up with no button:
 *   - a browser that loaded it before is made ready from the verified cache first (no network for model files);
 *   - otherwise (or on a cache miss) the pinned files are downloaded once, with truthful byte-level progress;
 *   - a failure says the points will be checked by keywords and offers a retry.
 *
 * The model runs on this device, during the take and for the final check at Stop. While it is not ready the page says the
 * points are keyword-based, and Stop keeps the keyword verdict, which credits no point.
 */
import React, { useEffect } from 'react';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import { setUpMeaningDetection } from '@/services/objective/meaning/setUpMeaningDetection';
import { useMeaningMatcherStatus } from '@/services/objective/meaning/useMeaningMatcherStatus';
import { MEANING_MODEL_APPROX_MB } from '@/services/objective/meaning/meaningAssetPins';

export const MEANING_PREPARING_COPY = 'Preparing meaning-based detection…';
export const MEANING_READY_COPY = 'Meaning-based detection is ready';
export const MEANING_ABOUT_COPY = `Checks your points by meaning as you speak, on this device (about ${MEANING_MODEL_APPROX_MB} MB, downloaded once).`;

const FocusMeaningOptInControl: React.FC = () => {
    const status = useMeaningMatcherStatus();

    // On by default: set up once on mount (cache first, else one download). A failure waits for the user's Try again — a remount
    // never restarts it.
    useEffect(() => { void setUpMeaningDetection(); }, []);

    const retry = () => { void setUpMeaningDetection(undefined, { retry: true }); };

    return (
        <section
            data-testid="focus-meaning-opt-in"
            aria-label="Meaning-based detection"
            className="mt-3 rounded-2xl border border-neutral-border-strong bg-card p-4"
        >
            {(status.kind === 'absent' || status.kind === 'consented') && (
                <p role="status" data-testid="focus-meaning-preparing" className="text-[13px] font-semibold text-neutral-body">
                    {MEANING_PREPARING_COPY}
                </p>
            )}
            {status.kind === 'downloading' && (
                <div role="status" data-testid="focus-meaning-progress">
                    <p className="text-[13px] font-semibold text-neutral-body">
                        {status.fromCache ? 'Loading meaning-based detection…' : 'Downloading meaning-based detection…'} {status.pct}%
                    </p>
                    <div
                        role="progressbar"
                        aria-label="Meaning-based detection download"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={status.pct}
                        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-neutral-border-soft"
                    >
                        <div className="h-full bg-focus-points" style={{ width: `${status.pct}%` }} />
                    </div>
                </div>
            )}
            {status.kind === 'ready' && (
                <p role="status" data-testid="focus-meaning-ready" className="text-[13px] font-semibold text-status">
                    {MEANING_READY_COPY}
                </p>
            )}
            {status.kind === 'failed' && (
                <div role="alert" data-testid="focus-meaning-failed">
                    <p className="text-[13px] font-semibold text-state-error">
                        Meaning-based detection couldn&rsquo;t be set up. Your points will be checked by keywords.
                    </p>
                    <button
                        type="button"
                        onClick={retry}
                        data-testid="focus-meaning-retry"
                        className="mt-2 rounded-lg border border-neutral-border-strong px-3 py-1.5 text-[13px] font-bold text-neutral-body hover:bg-neutral-border-soft"
                    >
                        Try again
                    </button>
                </div>
            )}
            {status.kind !== 'failed' && (
                <p data-testid="focus-meaning-about" className="mt-2 text-[12px] leading-snug text-neutral-secondary">{MEANING_ABOUT_COPY}</p>
            )}
        </section>
    );
};

/** Flag gate first, so the flag-off render calls no hooks and touches no matcher. */
const FocusMeaningOptIn: React.FC = () => (isFocusMeaningMatcherEnabled() ? <FocusMeaningOptInControl /> : null);

export default FocusMeaningOptIn;
