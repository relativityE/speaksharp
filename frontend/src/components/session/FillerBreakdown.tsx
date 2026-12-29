import React from 'react';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import { ZERO_FILLERS_COPY, type FillerEvidenceKind } from '@/contracts/fillerEvidence';
import { UH_AH_ESTIMATE_NOTE, namesUhOrAh } from '@/contracts/fillerCounts';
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
     * #1472 — what the empty state may claim. Only a `zero_detected` says "0 detected (best effort)"; an absent kind is
     * treated as unverified, so a caller that never learned whether a count ran can never render a zero.
     */
    evidence?: FillerEvidenceKind;
    /**
     * PO 2026-12-23 (option A): the take's own STT mode, so an unconfirmed zero says WHY. Private (whisper) drops "um"/"uh"
     * before the app sees them, so a zero there is the recognizer's silence, not the speaker's. Absent/unknown → generic.
     */
    engine?: string | null;
    /** The person's own tracked words in this take: shown apart, because the saved filler count never includes them. */
    ownWords?: Readonly<Record<string, number>> | null;
}

/** #1472: the empty-state sentence for each evidence kind. Anything short of a count that ran makes no zero claim. */
function emptyStateCopy(evidence: FillerEvidenceKind | undefined, engine: string | null | undefined): string {
    if (evidence === 'zero_detected') return `Filler words: ${ZERO_FILLERS_COPY}.`;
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
        // A saved map uses storage keys ("you_know"); the person reads words.
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) rows.push({ word: word.replace(/_/g, ' '), count });
    }
    return rows.sort((a, b) => b.count - a.count);
}

const WordChip: React.FC<{ word: string; count: number }> = ({ word, count }) => (
    <li
        data-testid="filler-breakdown-word"
        data-word={word}
        className="flex items-center gap-1 rounded-full bg-signature-ground px-2 py-0.5 text-[12px] font-semibold text-ink"
    >
        <span>{word}</span>
        <span className="text-signature-text" data-testid="filler-breakdown-count">×{count}</span>
    </li>
);

export const FillerBreakdown: React.FC<FillerBreakdownProps> = ({ fillerData, stats, maxWords = 6, evidence, engine, ownWords }) => {
    const ranked = rankedFillers(fillerData);
    const shown = ranked.slice(0, maxWords);
    const extra = ranked.length - shown.length;
    const own = Object.entries(ownWords ?? {}).filter(([, count]) => count > 0).sort(([, a], [, b]) => b - a);

    return (
        <div className="flex flex-col gap-2" data-testid="filler-breakdown">
            {stats && <span className="text-[12px] text-neutral-secondary" data-testid="after-stats">{stats}</span>}

            {shown.length > 0 ? (
                <ul className="flex flex-wrap items-center gap-1.5" data-testid="filler-breakdown-list">
                    {shown.map(({ word, count }) => <WordChip key={word} word={word} count={count} />)}
                    {extra > 0 && <li className="text-[12px] text-neutral-secondary">+{extra} more</li>}
                </ul>
            ) : (
                <p className="text-[12px] text-neutral-secondary" data-testid="filler-breakdown-empty" data-evidence={evidence ?? 'unobservable'}>
                    {emptyStateCopy(evidence, engine)}
                </p>
            )}
            {namesUhOrAh(ranked.map(({ word }) => word)) && (
                <p className="text-[12px] text-neutral-secondary" data-testid="filler-estimate-note">{UH_AH_ESTIMATE_NOTE}</p>
            )}
            {own.length > 0 && (
                <div data-testid="filler-breakdown-own-words">
                    <p className="text-[12px] text-neutral-secondary">Your own words (not in the filler count)</p>
                    <ul className="mt-1 flex flex-wrap items-center gap-1.5">
                        {own.map(([word, count]) => <WordChip key={word} word={word} count={count} />)}
                    </ul>
                </div>
            )}
        </div>
    );
};
