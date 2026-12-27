/**
 * PO 2026-12-23 (item 7) — everything the review says about a Focus take's points, from ONE result: the meaning check that
 * finished on this device for this exact take (`localMeaningEvaluation.ts`). The action, its measure, the evidence line and
 * "What went well" all read the same statuses, so they cannot contradict each other. Pure.
 */
import type { LocalMeaningEvaluation } from '@/services/objective/localMeaningEvaluation';
import type { SavedFocusPoint } from '@/services/objective/savedFocusPointsCoverage';
import { focusNextAction, type SavedNextAction } from './savedNextAction';

export const LOCAL_MEANING_LABEL = 'Meaning checked on this device for this take';
/** Shown when the check found every point. */
export const ALL_POINTS_FOUND_NOTE = 'All of your points were found, so there’s no point to work on next.';

/** Shown when the check found every point but some were only partly made: it names them. */
export const partlyFoundNote = (labels: readonly string[]): string => `All of your points were found, but you made only part of ${quote(labels)}. Finish ${labels.length === 1 ? 'it' : 'them'} next run.`;
/** Either sentence above, for a reader that has only the shown words. */
export const isPointsFoundNote = (sentence: string): boolean =>
    sentence === ALL_POINTS_FOUND_NOTE || /^All of your points were found, but you made only part of “.+”\. Finish (it|them) next run\.$/s.test(sentence);

/** Shown when only keywords were checked: no "cover this next run", and why (item 7a). */
export const KEYWORDS_ONLY_NOTE = 'Your points were checked by keywords only, so there’s no next step to suggest from them.';
/** Added while the model is on its way: this take is checked again once it is ready. */
export const RECHECK_PENDING_NOTE = 'We’ll check this take again when meaning-based detection is ready.';

export interface FocusMeaningReview {
    /** The one action, or null when every point was found. */
    action: SavedNextAction | null;
    evidence: string[];
    /** "What went well", from the same statuses. */
    strength: string;
    /** Every point was fully made. */
    allMade: boolean;
    /** The points only partly made, in the person's words. */
    partly: string[];
}

const quote = (labels: readonly string[]): string => {
    const quoted = labels.map((label) => `“${label}”`);
    return quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
};

export function focusMeaningReview(evaluation: { points: readonly Pick<LocalMeaningEvaluation['points'][number], 'label' | 'status'>[] }): FocusMeaningReview {
    const { points } = evaluation;
    const made = points.filter((p) => p.status === 'covered').map((p) => p.label);
    const partly = points.filter((p) => p.status === 'partial').map((p) => p.label);
    const strength = made.length === points.length
        ? (points.length === 1 ? `You made your point: ${quote(made)}.` : `You made all ${points.length} of your points.`)
        : made.length > 0 ? `You made ${quote(made)}.`
            : partly.length > 0 ? `You partly made ${quote(partly)}.`
                : 'You finished the take. None of your points were found in what you said this time.';
    return {
        action: focusNextAction(points.map((p) => ({
            label: p.label, status: p.status === 'missing' ? 'not_detected' as const : 'detected' as const, partial: p.status === 'partial', meaningVerified: true,
        }))),
        evidence: [`${LOCAL_MEANING_LABEL}.`],
        strength,
        allMade: made.length === points.length,
        partly,
    };
}

/**
 * The same review for a reopened take, from its saved results. Only when the saved rows say the meaning check decided every
 * point; otherwise null, and the take stays unverified.
 */
export function savedFocusReview(points: readonly SavedFocusPoint[]): FocusMeaningReview | null {
    if (points.length === 0 || !points.every((p) => p.meaningVerified === true && p.status !== 'unavailable')) return null;
    return focusMeaningReview({ points: points.map((p) => ({
        label: p.label, status: p.status === 'not_detected' ? 'missing' as const : p.partial === true ? 'partial' as const : 'covered' as const,
    })) });
}

/** "What went well" when no finished meaning check stands behind this take's points (keywords only, or a take saved without one). */
export const POINTS_NOT_CREDITED = 'You finished the take. Its points weren’t confirmed by meaning, so none are credited here.';

/**
 * "What went well" on a Focus take. The coach's sentence can credit a point in any words, and no word rule can tell which, so
 * it is shown only when the meaning check found every point fully made. Otherwise the sentence comes from the results, or, with
 * no results, credits nothing. Neither carries the AI label. The coach's own answer stays as saved; only the display changes.
 */
export function strengthFor(review: FocusMeaningReview | null, coachSentence: string): { text: string; source: 'ai' | undefined } {
    if (review?.allMade) return { text: coachSentence, source: 'ai' };
    return { text: review?.strength ?? POINTS_NOT_CREDITED, source: undefined };
}

/** Why a Focus take shows no next step; null when the reason isn't known, and the ordinary line stands. */
export function noFocusActionReason(
    review: FocusMeaningReview | null, take: { keywordsOnly: boolean; recheckPending: boolean } | undefined,
): string | null {
    if (review) return review.partly.length > 0 ? partlyFoundNote(review.partly) : ALL_POINTS_FOUND_NOTE;
    if (!take?.keywordsOnly) return null;
    return take.recheckPending ? `${KEYWORDS_ONLY_NOTE} ${RECHECK_PENDING_NOTE}` : KEYWORDS_ONLY_NOTE;
}
