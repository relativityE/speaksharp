import { describe, expect, it } from 'vitest';
import type { LocalMeaningEvaluation, LocalMeaningStatus } from '@/services/objective/localMeaningEvaluation';
import { ALL_POINTS_FOUND_NOTE, focusMeaningReview, isPointsFoundNote, KEYWORDS_ONLY_NOTE, noFocusActionReason, POINTS_NOT_CREDITED, RECHECK_PENDING_NOTE, strengthFor } from '../focusMeaningReview';
import { savedNextActionCopy } from '../savedNextAction';

const LABELS = ['Costs fell ten percent', 'Hiring two engineers', 'Launch in March'];
const evaluation = (statuses: LocalMeaningStatus[]): LocalMeaningEvaluation => ({
    sessionId: 's1', ownerId: 'o1', epoch: 1, transcriptKey: 'k', points: statuses.map((status, i) => ({ id: `p${i}`, label: LABELS[i], status })),
});
const copyOf = (statuses: LocalMeaningStatus[]) => {
    const { action } = focusMeaningReview(evaluation(statuses));
    return action && savedNextActionCopy(action);
};

describe('focusMeaningReview — one result behind the action, the evidence and "What went well"', () => {
    it('the action names the point the person wrote, with one concrete tip for each missed point', () => {
        expect(copyOf(['covered', 'missing', 'covered'])).toEqual({
            title: 'Make this point next run: “Hiring two engineers”.',
            measure: 'This take: 2 of 3 points made.',
            tips: [{ label: 'Hiring two engineers', tip: 'Say it right after “Costs fell ten percent”.' }],
        });
        expect(copyOf(['missing', 'covered', 'missing'])).toMatchObject({
            title: 'Make these points next run: “Costs fell ten percent” and “Launch in March”.',
            tips: [{ tip: 'Open with it, before anything else.' }, { tip: 'Say it before you close.' }],
        });
    });

    it('every point made: no action, and the reason says so', () => {
        const review = focusMeaningReview(evaluation(['covered', 'covered', 'covered']));
        expect(review.action).toBeNull();
        expect(noFocusActionReason(review, undefined)).toBe(ALL_POINTS_FOUND_NOTE);
    });

    it('PO 2026-12-27: a partly made point is counted apart from the made ones and named in What to improve', () => {
        expect(copyOf(['covered', 'partial', 'missing'])).toEqual({
            title: 'Make this point next run: “Launch in March”.',
            measure: 'This take: 1 of 3 points made, 1 partly.',
            tips: [{ label: 'Launch in March', tip: 'Say it before you close.' }, { label: 'Hiring two engineers', tip: 'You made part of this point. Finish it.' }],
        });
        const review = focusMeaningReview(evaluation(['covered', 'partial', 'covered']));
        const note = noFocusActionReason(review, undefined)!;
        expect([review.action, note]).toEqual([null, 'All of your points were found, but you made only part of “Hiring two engineers”. Finish it next run.']);
        expect([note, ALL_POINTS_FOUND_NOTE, KEYWORDS_ONLY_NOTE].map(isPointsFoundNote)).toEqual([true, true, false]);
    });

    it('keywords only: a plain note, and a re-check line only while one is coming', () => {
        expect(noFocusActionReason(null, { keywordsOnly: true, recheckPending: false })).toBe(KEYWORDS_ONLY_NOTE);
        expect(noFocusActionReason(null, { keywordsOnly: true, recheckPending: true })).toBe(`${KEYWORDS_ONLY_NOTE} ${RECHECK_PENDING_NOTE}`);
    });

    it('NC: never says keywords decided a take when that is not known (reopened, or its words are gone)', () => {
        expect(noFocusActionReason(null, undefined)).toBeNull();
        expect(noFocusActionReason(null, { keywordsOnly: false, recheckPending: false })).toBeNull();
    });

    it.each([
        ['names the missed point', 'You explained the hiring plan clearly.'],
        ['uses another form of its word', 'Great case for new engineering roles.'],
        ['credits the whole set', 'You covered every topic with confidence.'],
        ['credits points by number', 'Point 2 landed well.'],
        ['paraphrases the missed point with none of its words', 'You explained who will join the team next.'],
        ['seems to be about delivery only', 'You opened with a clear number.'],
    ])('NC: a coach sentence that %s is replaced by the results, without an AI label', (_label, sentence) => {
        const shown = strengthFor(focusMeaningReview(evaluation(['covered', 'missing', 'covered'])), sentence);
        expect(shown).toEqual({ text: 'You made “Costs fell ten percent” and “Launch in March”.', source: undefined });
    });

    it('the coach\'s sentence is shown, as AI coaching, only when every point was fully made', () => {
        const all = focusMeaningReview(evaluation(['covered', 'covered', 'covered']));
        expect(strengthFor(all, 'You covered every topic.')).toEqual({ text: 'You covered every topic.', source: 'ai' });
        const partly = focusMeaningReview(evaluation(['covered', 'partial', 'covered']));
        expect(strengthFor(partly, 'You explained who will join the team next.'))
            .toEqual({ text: 'You made “Costs fell ten percent” and “Launch in March”.', source: undefined });
    });

    it('NC: with no finished meaning check, no sentence credits a point and none is called AI coaching', () => {
        expect(strengthFor(null, 'You made the cost point well.')).toEqual({ text: POINTS_NOT_CREDITED, source: undefined });
    });

    it('never credits a point that was only partly made as made, or invents a strength', () => {
        expect(focusMeaningReview(evaluation(['partial', 'missing', 'missing'])).strength).toBe('You partly made “Costs fell ten percent”.');
        expect(focusMeaningReview(evaluation(['missing', 'missing', 'missing'])).strength).toMatch(/None of your points were found/);
        expect(focusMeaningReview(evaluation(['covered', 'covered', 'covered'])).strength).toBe('You made all 3 of your points.');
    });
});
