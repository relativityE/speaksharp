import React from 'react';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import type { FillerEvidenceKind } from '@/contracts/fillerEvidence';
import { unconfirmedFillerReason } from './fillerReasonCopy';

/**
 * #1231 R2 — the after-state filler breakdown: a lean, ranked per-word list ("um ×4 · like ×2 · you know
 * ×1") so the user can see *which* fillers to target next. This is the on-session actionable REVIEW view;
 * the Analytics page keeps the deeper cross-session trend. It sits quietly under the transcript — it never
 * competes with the verdict/progress.
 *
 * Adding custom filler words happens BEFORE recording (in the before-state MicCard), never here — a word
 * must be tracked before a session to be counted in it (PO 2026-08-09). So this after-state view is
 * review-only: no manager.
 *
 * The full legacy `FillerWordsCard` (before/zero/counts state machine, badges, explanation) is retired by
 * the redesign; this keeps only the parts that make fillers actionable on-session.
 */
export interface FillerBreakdownProps {
    fillerData?: FillerCounts | null;
    /** Thin stats line, e.g. "5 fillers · 142 wpm · 2:04 spoken". */
    stats?: string;
    /** Max words shown before "+N more". */
    maxWords?: number;
    /**
     * #1472 — what the empty state may claim. Only a `verified_zero` says "no filler words detected"; an absent kind is
     * treated as unverified, so a caller that never learned completeness can never render a clean result.
     */
    evidence?: FillerEvidenceKind;
    /**
     * PO 2026-12-23 (option A): the take's own STT mode, so an unconfirmed zero says WHY. Private (whisper) drops "um"/"uh"
     * before the app sees them, so a zero there is the recognizer's silence, not the speaker's. Absent/unknown → generic.
     */
    engine?: string | null;
}

/** #1472: the empty-state sentence for each evidence kind. Anything short of a verified zero makes no clean claim. */
function emptyStateCopy(evidence: FillerEvidenceKind | undefined, engine: string | null | undefined): string {
    if (evidence === 'verified_zero') return 'No filler words detected this session.';
    if (evidence === 'no_speech') return 'No speech was transcribed, so filler words could not be measured.';
    if (evidence === 'unavailable') return 'Filler words could not be measured for this take.';
    return unconfirmedFillerReason(engine);
}

/** Ranked per-word counts (desc), excluding the synthetic `total` key and zero/invalid counts. */
function rankedFillers(fillerData?: FillerCounts | null): { word: string; count: number }[] {
    if (!fillerData || typeof fillerData !== 'object') return [];
    const rows: { word: string; count: number }[] = [];
    for (const word in fillerData) {
        if (word === 'total') continue;
        const count = (fillerData as Record<string, { count?: unknown }>)[word]?.count;
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) rows.push({ word, count });
    }
    return rows.sort((a, b) => b.count - a.count);
}

export const FillerBreakdown: React.FC<FillerBreakdownProps> = ({ fillerData, stats, maxWords = 6, evidence, engine }) => {
    const ranked = rankedFillers(fillerData);
    const shown = ranked.slice(0, maxWords);
    const extra = ranked.length - shown.length;

    return (
        <div className="flex flex-col gap-2" data-testid="filler-breakdown">
            {stats && <span className="text-[12px] text-neutral-secondary" data-testid="after-stats">{stats}</span>}

            {shown.length > 0 ? (
                <ul className="flex flex-wrap items-center gap-1.5" data-testid="filler-breakdown-list">
                    {shown.map(({ word, count }) => (
                        <li
                            key={word}
                            data-testid="filler-breakdown-word"
                            data-word={word}
                            className="flex items-center gap-1 rounded-full bg-signature-ground px-2 py-0.5 text-[12px] font-semibold text-ink"
                        >
                            <span>{word}</span>
                            <span className="text-signature-text" data-testid="filler-breakdown-count">×{count}</span>
                        </li>
                    ))}
                    {extra > 0 && <li className="text-[12px] text-neutral-secondary">+{extra} more</li>}
                </ul>
            ) : (
                <p className="text-[12px] text-neutral-secondary" data-testid="filler-breakdown-empty" data-evidence={evidence ?? 'unobservable'}>
                    {emptyStateCopy(evidence, engine)}
                </p>
            )}
        </div>
    );
};
