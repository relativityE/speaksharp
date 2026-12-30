// @vitest-environment node
/**
 * Nightly audit Dec 23 — the J1 review checks against the saved row (#5, #8, #37, #40). Each failing control changes one fact
 * of a passing observation; each "before" case is what the old rule accepted.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    REVIEW_HIGHLIGHT_ROW, REVIEW_WORD_COUNT_ROW, afterStatsWordCount, afterStatsWordsVerdict, fillerHeadlineVerdict, nextStepRuleVerdict,
    paceDirectionOf, reviewHighlightCounts, reviewHighlightsVerdict, savedKeyCounts, worstOf,
} from '../live/helpers/rwtJ1aReviewChecks';
import { FILLER_ADVICE } from '../live/helpers/rwtCoachingConsistency';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';
import { PRAISE_SOURCE_ROW, type PraiseRead, praiseInPage, praiseSourceVerdict } from '../live/helpers/rwtPraiseSource';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

describe('#8 after-stats word count = saved total_words', () => {
    it('parses the review\'s stats line', () => {
        expect(afterStatsWordCount('7 fillers · 135 words')).toBe(135);
        expect(afterStatsWordCount('1 word')).toBe(1);
        expect(afterStatsWordCount('1,204 words')).toBe(1204);
        expect(afterStatsWordCount('7 fillers')).toBeNull();
        expect(afterStatsWordCount(null)).toBeNull();
    });
    it('equal → PASS; the 135 → 121 mismatch → FAIL; no word count shown for a saved total → FAIL', () => {
        expect(afterStatsWordsVerdict({ stats: '7 fillers · 121 words', savedTotalWords: 121 }).verdict).toBe('PASS');
        expect(afterStatsWordsVerdict({ stats: '7 fillers · 135 words', savedTotalWords: 121 })).toMatchObject({ verdict: 'FAIL', reason: 'word-count-differs' });
        expect(afterStatsWordsVerdict({ stats: '7 fillers', savedTotalWords: 121 })).toMatchObject({ verdict: 'FAIL', reason: 'word-count-not-shown' });
    });
    it('unread stats or an unreadable saved total → HOLD, never PASS', () => {
        expect(afterStatsWordsVerdict({ stats: null, savedTotalWords: 121 }).verdict).toBe('HOLD');
        for (const bad of [null, undefined, -1, 1.5, '121']) expect(afterStatsWordsVerdict({ stats: '121 words', savedTotalWords: bad }).verdict).toBe('HOLD');
    });
});

describe('#37 review highlights per key = saved filler_counts (um, uh, ah, you_know; #38, #2300)', () => {
    const saved = { um: 4, uh: 0, ah: 3, you_know: 1 };
    const marks = ['Um,', 'um', 'Umm', 'um.', 'Ah,', 'ah', 'Ah', 'You know,'];
    it('counts mark texts by key through the declared variants; "you know" is one mark; other words count as other', () => {
        expect(reviewHighlightCounts(marks)).toEqual({ um: 4, uh: 0, ah: 3, you_know: 1, other: 0 });
        expect(reviewHighlightCounts(['Er,', 'like'])).toEqual({ um: 0, uh: 1, ah: 0, you_know: 0, other: 1 });
        expect(reviewHighlightCounts(["y'know", 'ya know', 'you'])).toEqual({ um: 0, uh: 0, ah: 0, you_know: 2, other: 1 });
    });
    it('NEGATIVE (#2300): a review that highlights um, uh and ah but not the saved "you know" FAILs; an extra one FAILs', () => {
        expect(reviewHighlightsVerdict({ marks: marks.filter((t) => t !== 'You know,'), savedFillerCounts: saved, duringTakeMarks: 6 }))
            .toMatchObject({ verdict: 'FAIL', reason: 'highlights-differ-from-saved' });
        expect(reviewHighlightsVerdict({ marks: [...marks, 'you know'], savedFillerCounts: saved, duringTakeMarks: 6 }).verdict).toBe('FAIL');
    });
    it('highlights equal saved per key → PASS; the old existence-only rule passed any non-empty set', () => {
        expect(reviewHighlightsVerdict({ marks, savedFillerCounts: saved, duringTakeMarks: 6 }).verdict).toBe('PASS');
        // Before: "live filler highlighting" was PASS whenever >0 marks showed. One missing or one extra highlight now FAILs.
        expect(reviewHighlightsVerdict({ marks: marks.slice(1), savedFillerCounts: saved, duringTakeMarks: 6 })).toMatchObject({ verdict: 'FAIL', reason: 'highlights-differ-from-saved' });
        expect(reviewHighlightsVerdict({ marks: [...marks, 'uh'], savedFillerCounts: saved, duringTakeMarks: 6 }).verdict).toBe('FAIL');
        // A take whose review highlights nothing while fillers were saved FAILs (it was FAIL before too).
        expect(reviewHighlightsVerdict({ marks: [], savedFillerCounts: saved, duringTakeMarks: 0 }).verdict).toBe('FAIL');
    });
    it('unread highlights or a malformed/missing saved map → HOLD (unavailable is never zero)', () => {
        expect(reviewHighlightsVerdict({ marks: null, savedFillerCounts: saved, duringTakeMarks: 6 }).verdict).toBe('HOLD');
        for (const bad of [null, [], { um: '4' }, { um: -1 }, { total: 7.5 }]) {
            expect(savedKeyCounts(bad)).toBeNull();
            expect(reviewHighlightsVerdict({ marks, savedFillerCounts: bad, duringTakeMarks: 6 }).verdict).toBe('HOLD');
        }
    });
    it('the during-take count is evidence only', () => {
        expect(reviewHighlightsVerdict({ marks, savedFillerCounts: saved, duringTakeMarks: 0 }).evidence.duringTakeMarks).toBe(0);
        expect(REVIEW_HIGHLIGHT_ROW).toBe('live filler highlighting');
    });
});

describe('#5 coachable filler headline from data-evidence, never empty → 0', () => {
    const read = (o: Partial<{ headline: number | null; emptyShown: boolean; emptyEvidence: string | null }>) =>
        ({ headline: null, emptyShown: false, emptyEvidence: null, ...o });
    it('saved counted total > 0: numeric headline equal → PASS; one more or one fewer → FAIL', () => {
        expect(fillerHeadlineVerdict({ read: read({ headline: 7 }), coachable: 7, countRan: true }).verdict).toBe('PASS');
        expect(fillerHeadlineVerdict({ read: read({ headline: 8 }), coachable: 7, countRan: true })).toMatchObject({ verdict: 'FAIL', reason: 'headline-differs' });
        expect(fillerHeadlineVerdict({ read: read({ headline: 6 }), coachable: 7, countRan: true })).toMatchObject({ verdict: 'FAIL', reason: 'headline-differs' });
    });
    it('saved coachable > 0 but the review shows an empty state (any evidence) → FAIL: an unverified zero', () => {
        for (const ev of ['unobservable', 'no_speech', 'unavailable', null]) {
            expect(fillerHeadlineVerdict({ read: read({ emptyShown: true, emptyEvidence: ev }), coachable: 7, countRan: true }))
                .toMatchObject({ verdict: 'FAIL', reason: 'unverified-zero-shown' });
        }
        expect(fillerHeadlineVerdict({ read: read({}), coachable: 7, countRan: true })).toMatchObject({ verdict: 'FAIL', reason: 'headline-missing' });
    });
    it('a count that ran and found none: the review must show 0 as best effort; anything else → FAIL', () => {
        const v = (o: Parameters<typeof read>[0]) => fillerHeadlineVerdict({ read: read(o), coachable: 0, countRan: true });
        expect(v({ headline: 0, emptyShown: true, emptyEvidence: 'zero_detected' })).toMatchObject({ verdict: 'PASS', reason: 'zero-detected-shown' });
        expect(v({ emptyShown: true, emptyEvidence: 'unobservable' })).toMatchObject({ verdict: 'FAIL', reason: 'zero-not-shown' });
        expect(v({ headline: 1, emptyShown: true, emptyEvidence: 'zero_detected' })).toMatchObject({ verdict: 'FAIL', reason: 'zero-not-shown' });
        expect(v({ headline: 0 })).toMatchObject({ verdict: 'FAIL', reason: 'empty-state-missing' });
    });
    it('a saved map that shows no count ran: the zero is withheld → PASS; a 0 headline or a zero state → FAIL', () => {
        const v = (o: Parameters<typeof read>[0]) => fillerHeadlineVerdict({ read: read(o), coachable: 0, countRan: false });
        expect(v({ emptyShown: true, emptyEvidence: 'unobservable' })).toMatchObject({ verdict: 'PASS', reason: 'zero-withheld' });
        expect(v({ headline: 0, emptyShown: true, emptyEvidence: 'unobservable' })).toMatchObject({ verdict: 'FAIL', reason: 'zero-claimed' });
        expect(v({ emptyShown: true, emptyEvidence: 'zero_detected' })).toMatchObject({ verdict: 'FAIL', reason: 'zero-claimed' });
        expect(v({})).toMatchObject({ verdict: 'FAIL', reason: 'empty-state-missing' });
    });
    it('no breakdown read → FAIL (as before)', () => {
        expect(fillerHeadlineVerdict({ read: null, coachable: 7, countRan: true }).verdict).toBe('FAIL');
    });
});

describe('#40 next-step rules (A, B, C)', () => {
    it('the filler rule matches the shared FILLER_ADVICE on the same phrases', () => {
        for (const next of ['Cut the filler words before each point.', 'Try pausing instead of saying um.', 'Fewer uhs next time.']) {
            expect(FILLER_ADVICE.test(next)).toBe(true);
            expect(nextStepRuleVerdict({ take: 'A', steps: [next], actionCode: null, paceRequired: false })).toMatchObject({ verdict: 'FAIL', reason: 'filler-next-step' });
        }
    });
    it('A: filler advice FAILs even when fillers were saved (the old rule passed it), in the shown or the saved step', () => {
        expect(nextStepRuleVerdict({ take: 'A', steps: ['Open with your main point.', 'Replace each um with a pause.'], actionCode: null, paceRequired: false }).verdict).toBe('FAIL');
        expect(nextStepRuleVerdict({ take: 'A', steps: ['Open with your main point.', ''], actionCode: null, paceRequired: false }).verdict).toBe('PASS');
        expect(nextStepRuleVerdict({ take: 'A', steps: ['', ''], actionCode: null, paceRequired: false }).verdict).toBe('HOLD');
    });
    it('B (SLOW_DOWN): "speed up" FAILs; "slow down" and descriptive "faster than" PASS', () => {
        const b = (step: string) => nextStepRuleVerdict({ take: 'B', steps: [step], actionCode: 'SLOW_DOWN', paceRequired: true });
        expect(b('Pick up the pace in the middle section.')).toMatchObject({ verdict: 'FAIL', reason: 'speed-up-for-fast-take' });
        expect(b('Speak a bit faster when you list the steps.').verdict).toBe('FAIL');
        expect(b('You spoke faster than your target; slow down at each new point.').verdict).toBe('PASS');
        expect(b('Pause after each sentence to slow your delivery.').verdict).toBe('PASS');
    });
    it('C (MAINTAIN): "slow down" or "speed up" FAILs; a negated form or a non-pace step PASSes', () => {
        const c = (step: string) => nextStepRuleVerdict({ take: 'C', steps: [step], actionCode: 'MAINTAIN', paceRequired: true });
        expect(c('Slow down when you introduce the board.')).toMatchObject({ verdict: 'FAIL', reason: 'pace-change-for-in-band-take' });
        expect(c('Speed up through the pilot details.').verdict).toBe('FAIL');
        expect(c('Keep this pace; there is no need to slow down.').verdict).toBe('PASS');
        expect(c('Name the owner of each task as you go.').verdict).toBe('PASS');
    });
    it('SPEED_UP: "slow down" FAILs', () => {
        expect(nextStepRuleVerdict({ take: 'X', steps: ['Slow down a little.'], actionCode: 'SPEED_UP', paceRequired: true }).verdict).toBe('FAIL');
    });
    it('B/C with an unread or unscored action → HOLD (never PASS); a filler step still FAILs first', () => {
        for (const a of [null, 'RECORD_BASELINE']) {
            expect(nextStepRuleVerdict({ take: 'B', steps: ['Name the owner.'], actionCode: a, paceRequired: true })).toMatchObject({ verdict: 'HOLD', reason: 'action-not-pace-scored' });
        }
        expect(nextStepRuleVerdict({ take: 'B', steps: ['Drop the fillers.'], actionCode: null, paceRequired: true }).verdict).toBe('FAIL');
    });
    it('paceDirectionOf ignores negated forms only', () => {
        expect(paceDirectionOf("Don't slow down here.")).toEqual({ speedUp: false, slowDown: false });
        expect(paceDirectionOf('Slow down here.')).toEqual({ speedUp: false, slowDown: true });
    });
    it('worstOf: FAIL over HOLD over PASS; nothing checked is HOLD', () => {
        const p = nextStepRuleVerdict({ take: 'B', steps: ['Slow down.'], actionCode: 'SLOW_DOWN', paceRequired: true });
        const h = nextStepRuleVerdict({ take: 'C', steps: [], actionCode: 'MAINTAIN', paceRequired: true });
        const f = nextStepRuleVerdict({ take: 'C', steps: ['Speed up.'], actionCode: 'MAINTAIN', paceRequired: true });
        expect(worstOf([p, h]).verdict).toBe('HOLD');
        expect(worstOf([p, h, f]).verdict).toBe('FAIL');
        expect(worstOf([p]).verdict).toBe('PASS');
        expect(worstOf([]).verdict).toBe('HOLD');
    });
});

describe('wiring', () => {
    const spec = src('tests/live/rwt-open-mic-first-session.live.spec.ts');

    it('the session PDF row also judges the browser\'s own name for the download', () => {
        expect(spec).toContain('const plainName = pdfFileNameIsPlain(download.suggestedFilename());');
        expect(spec).toContain("receipt.row('session PDF', carries && plainName ? 'PASS' : 'FAIL',");
    });
    it('the new and strengthened rows are written from the saved row, and the new rows are required', () => {
        expect(REVIEW_WORD_COUNT_ROW).toBe('review word count matches saved');
        expect(spec).toContain("select('filler_counts,transcript,total_words,duration,pause_metrics,wpm')");
        expect(spec).toContain('receipt.row(REVIEW_WORD_COUNT_ROW, words.verdict,');
        expect(spec).toContain('receipt.row(REVIEW_HIGHLIGHT_ROW, highlights.verdict,');
        expect(spec).toContain("receipt.row('coachable filler headline', headline.verdict,");
        // The during-take marks no longer decide the row.
        expect(spec).not.toContain("receipt.row('live filler highlighting', markTotal > 0");
        // #40: A in its own row; B and C folded into the J1.b proof row.
        // #2300: the step shown is read as one ShownNext; its title (a saved action) and the saved AI tip are both judged.
        expect(spec).toContain("const shownStepText = shownNextState.kind === 'saved_action' ? shownNextState.title : '';");
        expect(spec).toContain("nextStepRuleVerdict({ take: 'A', steps: [shownStepText, savedNext]");
        // #1: the first take's Try again is judged by #2300's one-step rule, against that take's own saved action.
        expect(spec).toContain('shownNextAgrees(retryNextState, persistedId, retryPair.next, retryExpected)');
        expect(spec).toContain("nextStepRuleVerdict({ take: 'B', steps: baselinePair ? [baselinePair.next] : [], actionCode: bPace?.actionCode ?? null, paceRequired: true })");
        expect(spec).toContain("nextStepRuleVerdict({ take: 'C', steps: repeatPair ? [repeatPair.next] : [], actionCode: repeatPace?.actionCode ?? null, paceRequired: true })");
        expect(requiredAutomatedRows('open-mic-first-session')!.product).toEqual(expect.arrayContaining([REVIEW_WORD_COUNT_ROW, REVIEW_HIGHLIGHT_ROW]));
    });
    it('J1.a negative control: no fixed wait; the counter is read inside the first capture-capable click', () => {
        expect(spec).not.toContain('await page.waitForTimeout(3_000); // give an eager acquisition time to show itself');
        expect(spec.match(/await noMicBeforeFirstCapture\(page, receipt\); await captureGate\(\)\.confirm\(\);/g)?.length).toBe(2);
        expect(spec).toContain("receipt.row('no mic on navigation', 'HOLD', 'no capture-capable click was reached");
    });
});

// Moved from tests/unit/rwtPraiseSource.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtPraiseSource.ts's helper contract runs this file, with J1's other review checks.
describe('rwtPraiseSource.ts (#23): the AI coaching label only on saved AI text', () => {
    const WELL = 'You kept a steady pace through the middle section.';
    const doc = (o: { cards?: number; labels?: number; text?: string }) => {
        const card = {
            querySelectorAll: (sel: string) => (sel === '[data-testid="review-what-went-well-source"]' ? Array.from({ length: o.labels ?? 1 }, () => ({ textContent: 'AI coaching' })) : []),
            querySelector: (sel: string) => (sel === '[data-testid="review-what-went-well"]' ? { textContent: o.text ?? WELL } : null),
        };
        return { querySelectorAll: (sel: string) => (sel === '[data-testid="review-what-went-well-card"]' ? Array.from({ length: o.cards ?? 1 }, () => card) : []) } as unknown as Pick<Document, 'querySelectorAll'>;
    };
    const read = (o: Parameters<typeof doc>[0] = {}): PraiseRead => praiseInPage(doc(o));

    describe('"What went well" is labelled AI coaching only for AI text (nightly audit Dec 24, #23)', () => {
        it('names the row and reads the card in the page', () => {
            expect(PRAISE_SOURCE_ROW).toBe('"What went well" is labelled AI coaching only for AI text');
            expect(read()).toEqual({ cards: 1, labels: 1, labelText: 'AI coaching', text: WELL });
        });
        it("PASS on today's Open Mic review (saved AI text, labelled) and a Focus take's app line (no label)", () => {
            expect(praiseSourceVerdict({ read: read(), savedAiWell: WELL, aiExpected: true }).status).toBe('PASS');
            expect(praiseSourceVerdict({ read: read({ labels: 0, text: 'Your points weren’t credited.' }), savedAiWell: WELL, aiExpected: false }).status).toBe('PASS');
            expect(praiseSourceVerdict({ read: read({ cards: 0 }), savedAiWell: null, aiExpected: true }).status).toBe('PASS');
        });
        it('fail-before: app text under an "AI coaching" label FAILs', () => {
            expect(praiseSourceVerdict({ read: read({ text: 'Your points weren’t credited.' }), savedAiWell: WELL, aiExpected: false })).toMatchObject({ status: 'FAIL', reason: 'app_text_labelled_ai' });
        });
        it.each([
            ['the saved AI text without its label', { labels: 0 }, WELL, true, 'ai_text_unlabelled'],
            ['another sentence under the label', { text: 'Great job overall!' }, WELL, true, 'labelled_text_not_saved'],
            ['the saved AI text not shown', { cards: 0 }, WELL, true, 'ai_card_missing'],
            ['two labels', { labels: 2 }, WELL, true, 'duplicated'],
            ['two cards', { cards: 2 }, WELL, true, 'duplicated'],
            ['a label with no AI coaching saved', {}, null, true, 'app_text_labelled_ai'],
        ] as const)('FAILs %s', (_n, over, saved, aiExpected, reason) => {
            expect(praiseSourceVerdict({ read: read(over), savedAiWell: saved, aiExpected })).toMatchObject({ status: 'FAIL', reason });
        });
        it('HOLDs on unread evidence', () => {
            expect(praiseSourceVerdict({ read: null, savedAiWell: WELL, aiExpected: true }).reason).toBe('review_unread');
            expect(praiseSourceVerdict({ read: read(), savedAiWell: undefined, aiExpected: true }).reason).toBe('saved_unread');
        });
    });
});
