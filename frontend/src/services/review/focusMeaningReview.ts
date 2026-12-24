/**
 * PO 2026-12-23 (item 7) — everything the review says about a Focus take's points, from ONE result: the meaning check that
 * finished on this device for this exact take (`localMeaningEvaluation.ts`). The action, its measure, the evidence line and
 * "What went well" all read the same statuses, so they cannot contradict each other. Pure.
 */
import type { LocalMeaningEvaluation } from '@/services/objective/localMeaningEvaluation';
import { focusNextAction, type SavedNextAction } from './savedNextAction';

export const LOCAL_MEANING_LABEL = 'Meaning checked on this device for this take';
/** Shown when the check found every point. */
export const ALL_POINTS_FOUND_NOTE = 'All of your points were found, so there’s no point to work on next.';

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
    missedLabels: string[];
}

const quote = (labels: readonly string[]): string => {
    const quoted = labels.map((label) => `“${label}”`);
    return quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
};

export function focusMeaningReview(evaluation: Pick<LocalMeaningEvaluation, 'points'>): FocusMeaningReview {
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
            label: p.label, status: p.status === 'missing' ? 'not_detected' as const : 'detected' as const, meaningVerified: true,
        }))),
        evidence: [`${LOCAL_MEANING_LABEL}.`],
        strength,
        missedLabels: points.filter((p) => p.status === 'missing').map((p) => p.label),
    };
}

const contentWords = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.slice(0, 5));

/**
 * "What went well" for a take whose points were checked by meaning. The coach's sentence is kept only when it cannot be
 * crediting a point this check did not find: it shares no content word with a missed point and says nothing about the points
 * as a set. Otherwise the sentence comes from the results themselves, with no AI label. It errs towards the results.
 */
export function strengthFor(review: FocusMeaningReview, coachSentence: string): { text: string; source: 'ai' | undefined } {
    if (review.missedLabels.length === 0) return { text: coachSentence, source: 'ai' };
    const said = new Set(contentWords(coachSentence));
    const aboutTheSet = /\b(points?|all|every(?:thing)?|each|both|topics?|goals?)\b/i.test(coachSentence);
    const namesMissed = review.missedLabels.some((label) => contentWords(label).some((word) => said.has(word))
        || contentWords(label).length === 0);
    return aboutTheSet || namesMissed ? { text: review.strength, source: undefined } : { text: coachSentence, source: 'ai' };
}

/** Why a Focus take shows no next step; null when the reason isn't known, and the ordinary line stands. */
export function noFocusActionReason(
    review: FocusMeaningReview | null, take: { keywordsOnly: boolean; recheckPending: boolean } | undefined,
): string | null {
    if (review) return ALL_POINTS_FOUND_NOTE;
    if (!take?.keywordsOnly) return null;
    return take.recheckPending ? `${KEYWORDS_ONLY_NOTE} ${RECHECK_PENDING_NOTE}` : KEYWORDS_ONLY_NOTE;
}
