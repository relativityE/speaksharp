import React from 'react';
import { FillerBreakdown } from './FillerBreakdown';
import { unconfirmedFillerReason } from './fillerReasonCopy';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import type { FillerEvidenceKind } from '@/contracts/fillerEvidence';

/**
 * #1046 Focus Points — the after-only delivery strip (spec §5).
 *
 * Focus Points hides filler chrome during practice (it is a recall task; a second live scoring system
 * makes users worse at it). Delivery is still measured silently and surfaces exactly ONCE, here, as a
 * single line. The full Open-Floor-style breakdown is NOT inlined by default — it sits behind "Delivery
 * detail", revealed only on request.
 *
 * The line ties the disfluency to the coverage outcome WHEN the data supports it: with a missed point we
 * note the fillers may mark where the recall gap was; otherwise we state the plain count. We never claim
 * a linkage we cannot evidence (no per-filler timing is available in the view yet).
 */
export interface FocusDeliveryStripProps {
    fillerCount: number;
    fillerData?: FillerCounts | null;
    /** True when at least one point went uncovered — lets us honestly hint at the recall gap. */
    hasMissedPoint: boolean;
    /**
     * #1472 — what this run's filler measurement may claim. Only a `verified_zero` is "clean delivery"; an absent kind is
     * treated as unverified, so a zero the product cannot verify is never praised.
     */
    evidence?: FillerEvidenceKind;
    /** PO 2026-12-23 option A: the take's STT mode, so an unconfirmed zero states why (see FillerBreakdown). */
    engine?: string | null;
    /** The person's own tracked words in this take, shown apart from the fillers. */
    ownWords?: Readonly<Record<string, number>> | null;
    /** PO 2026-12-23: the saved take's three signals. A string is shown as is; null shows "—", with `reason` saying why. */
    signals?: { pace: string | null; pauses: string | null; fillers: string | null; reason: string | null } | null;
}

export const FocusDeliveryStrip: React.FC<FocusDeliveryStripProps> = ({ fillerCount, fillerData, hasMissedPoint, evidence, engine, ownWords, signals = null }) => {
    const [showDetail, setShowDetail] = React.useState(false);
    const plural = fillerCount === 1 ? 'filler' : 'fillers';
    const countClaimable = fillerCount > 0 || evidence === 'verified_zero';
    const line = fillerCount > 0
        ? (hasMissedPoint
            ? `Also worth noting: ${fillerCount} ${plural} — some may mark where a point slipped.`
            : `Also worth noting: ${fillerCount} ${plural}.`)
        : evidence === 'verified_zero'
            ? 'Also worth noting: no fillers this run — clean delivery.'
            : evidence === 'no_speech'
                ? 'Also worth noting: no speech was transcribed, so fillers were not measured.'
                : `Also worth noting: ${unconfirmedFillerReason(engine)}`;

    return (
        <section
            data-testid="focus-delivery-strip"
            className="mt-[14px] rounded-xl border border-neutral-border bg-white px-4 py-[15px]"
        >
            <div className="flex items-center justify-between gap-3">
                <p className="text-[14px] text-neutral-body">{line}</p>
                <button
                    type="button"
                    onClick={() => setShowDetail((v) => !v)}
                    data-testid="focus-delivery-detail-toggle"
                    aria-expanded={showDetail}
                    className="shrink-0 text-[13px] font-bold text-signature-text hover:underline"
                >
                    {showDetail ? 'Hide detail' : 'Delivery detail →'}
                </button>
            </div>
            {signals && (
                <div className="mt-2 text-[13px] font-semibold text-neutral-secondary" data-testid="focus-delivery-signals">
                    <span className="inline-flex flex-wrap gap-x-4 gap-y-1 [font-variant-numeric:tabular-nums]">
                        {([['Pace (wpm)', 'pace'], ['Pauses (/min)', 'pauses'], ['Fillers (/min)', 'fillers']] as const).map(([label, key]) => (
                            <span key={key} data-testid={`focus-delivery-${key}`} data-state={signals[key] === null ? 'unavailable' : 'measured'} data-value={signals[key] ?? undefined}>
                                {label}: <strong className="text-neutral-heading">{signals[key] ?? '—'}</strong>
                            </span>
                        ))}
                    </span>
                    {signals.reason && <p className="mt-1 font-normal" data-testid="focus-delivery-signals-reason">{signals.reason}</p>}
                </div>
            )}
            {showDetail && (
                <div className="mt-3 border-t border-neutral-border-soft pt-3">
                    <FillerBreakdown
                        fillerData={fillerData}
                        stats={countClaimable ? `${fillerCount} ${plural}` : undefined}
                        evidence={evidence}
                        engine={engine}
                        ownWords={ownWords}
                    />
                </div>
            )}
        </section>
    );
};

export default FocusDeliveryStrip;
