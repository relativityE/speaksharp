// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMPARISON_PROMISE, OPEN_MIC_PROGRESS_CARD_ROW, progressCardInPage, progressCardVerdict } from '../live/helpers/rwtOpenMicProgressCard';

/**
 * A fake start screen from v5's markup (components/session/ClarityVsLastSessionCard.tsx:41-102): one `<section
 * data-testid="clarity-vs-last-session" data-progress-body=… aria-label="Your progress">`, so both selectors find the SAME
 * element. Texts are the component's own strings.
 */
const screen = (cards: Array<{ body: string | null; text: string; testid?: boolean }>, rest = 'Start speaking Your filler words um uh') => {
    const els = cards.map((c) => ({ textContent: c.text, getAttribute: (a: string) => (a === 'data-progress-body' ? c.body : null), testid: c.testid ?? true }));
    return progressCardInPage({ body: { innerText: [rest, ...cards.map((c) => c.text)].join('\n') }, querySelectorAll: (sel: string) => (sel === '[data-testid="clarity-vs-last-session"]' ? els.filter((e) => e.testid)
        : sel === '[aria-label="Your progress"]' ? els : []) } as unknown as Pick<Document, 'querySelectorAll'>);
};
// v5, the next take's start after one saved take (no second comparable run): the empty body and its promise (:90-97).
const V5_EMPTY = { body: 'no-history', text: `Your progress No comparable run yet. ${COMPARISON_PROMISE}` };
// v5 with two comparable runs: the legacy clarity move (:53-84).
const V5_NUMERIC = { body: 'numeric', text: 'Your progress 72% → 78% Clearer than your 23 Dec session. Fillers, errors, pace' };

describe(`M5: ${OPEN_MIC_PROGRESS_CARD_ROW}`, () => {
    it('names the row; reads one card found by its test id and its label', () => {
        expect(OPEN_MIC_PROGRESS_CARD_ROW).toBe('the Open Mic start shows no clarity score or unkept comparison');
        expect(screen([V5_EMPTY])).toMatchObject({ cards: 1, text: V5_EMPTY.text, body: 'no-history' });
        expect(screen([{ ...V5_NUMERIC, testid: false }]).cards).toBe(1);
    });
    it("FAILs v5's start after a full saved take (J4.b's next take): the promise that is never kept", () => {
        expect(progressCardVerdict(screen([V5_EMPTY]), true)).toMatchObject({ status: 'FAIL', reason: 'promise_not_kept' });
    });
    it("FAILs v5's numeric body: the legacy clarity move shown as progress", () => {
        expect(progressCardVerdict(screen([V5_NUMERIC]), true)).toMatchObject({ status: 'FAIL', reason: 'clarity_score_shown' });
        expect(progressCardVerdict(screen([V5_NUMERIC]), false).reason).toBe('clarity_score_shown');
        // A relabelled card that still carries a score is still a score.
        expect(progressCardVerdict(screen([{ body: null, text: 'Your progress 72% → 78%', testid: false }]), true).reason).toBe('clarity_score_shown');
    });
    it('PASSes the ruled fix: no progress card, or a card with no score and no unkept promise', () => {
        expect(progressCardVerdict(screen([]), true)).toMatchObject({ status: 'PASS', reason: 'no_progress_card' });
        expect(progressCardVerdict(screen([{ body: null, text: 'Your progress Pace, pauses and fillers are on your review.' }]), true).status).toBe('PASS');
        // The promise on a brand-new account is not yet broken.
        expect(progressCardVerdict(screen([V5_EMPTY]), false).status).toBe('PASS');
    });
    it('#25/#38 by what is on screen: the score or the promise under a new element with no known id still FAILs; unread HOLDs', () => {
        for (const text of ['Clearer than your 23 Dec session.', 'Clear Delivery 78%', '72% → 78%']) expect(progressCardVerdict(screen([], text), true).reason).toBe('clarity_score_shown');
        expect(progressCardVerdict(screen([], COMPARISON_PROMISE), true).reason).toBe('promise_not_kept');
        expect(progressCardVerdict(screen([], COMPARISON_PROMISE), false).status).toBe('PASS');
        expect(progressCardVerdict(screen([], ''), true)).toMatchObject({ status: 'HOLD', reason: 'screen_unread' });
    });
    it('FAILs two cards; HOLDs an unread screen or an unknown earlier save', () => {
        expect(progressCardVerdict(screen([V5_EMPTY, { ...V5_EMPTY }]), true).reason).toBe('card_twice');
        expect(progressCardVerdict(null, true).reason).toBe('start_unread');
        expect(progressCardVerdict(screen([V5_EMPTY]), null).reason).toBe('previous_save_unknown');
    });
});

/**
 * v6b2 (Elon, SHA256 5a564bd6…): the Open Mic before-rail is the tracked-filler card alone (SessionOverhaulView.tsx:1117-1123,
 * `: (<TrackedFillerWordsCard />)`), ClarityVsLastSessionCard.tsx and useClarityMove.ts are deleted, and no session component
 * carries `aria-label="Your progress"` or `clarity-vs-last-session`. Read from the source at test time.
 */
describe('M5 on v6b2: the Open Mic start renders no progress card', () => {
    const VIEW = readFileSync('frontend/src/components/session/SessionOverhaulView.tsx', 'utf8');
    it('PIN: the non-objective before-rail is the tracked-filler card alone; the clarity card is gone from the app', () => {
        const block = VIEW.slice(VIEW.indexOf('const beforeRail = isObjective'), VIEW.indexOf('const confidencePre'));
        const code = block.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
        expect(code.endsWith(': ( <TrackedFillerWordsCard /> );')).toBe(true);
        expect(VIEW).not.toContain('ClarityVsLastSessionCard');
        expect(existsSync('frontend/src/components/session/ClarityVsLastSessionCard.tsx')).toBe(false);
        expect(existsSync('frontend/src/hooks/useClarityMove.ts')).toBe(false);
        const dir = 'frontend/src/components/session';
        const offenders = readdirSync(dir).filter((f) => f.endsWith('.tsx'))
            .filter((f) => /aria-label="Your progress"|clarity-vs-last-session/.test(readFileSync(`${dir}/${f}`, 'utf8')));
        expect(offenders).toEqual([]);
    });
    it("PASSes v6b2's start after a full saved take (no card); FAILs v5's on the same account", () => {
        expect(progressCardVerdict(screen([]), true)).toMatchObject({ status: 'PASS', reason: 'no_progress_card' });
        expect(progressCardVerdict(screen([V5_EMPTY]), true)).toMatchObject({ status: 'FAIL', reason: 'promise_not_kept' });
    });
});
