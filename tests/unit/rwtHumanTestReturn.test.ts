import { describe, expect, it } from 'vitest';
import { latestScoredAfterShortTake, latestScoredVerdict, readLatestScoredInPage } from '../live/helpers/rwtLatestScored';
import { focusToOpenMicVerdict, openMicAfterFocus, readProductScreenInPage } from '../live/helpers/rwtFocusToOpenMic';

describe('PO human test 2026-12-27: Progress after a take too short to score', () => {
    const doc = (score: string, detail: string) => ({ querySelector: (sel: string) =>
        ({ textContent: sel.includes('interpretation') ? score : sel.includes('detail') ? detail : '',
            getAttribute: () => (sel.includes('scored-take') ? 'take-c' : null) }) }) as unknown as Document;
    const NOTE = 'Score from Dec 27, 5:10 PM. Your newest session has no score: 41 words, needs 75 and 20 seconds, needs 30.';
    const card = readLatestScoredInPage(undefined, doc('48/ 80', `+5 pts vs. your recent average (43). · ${NOTE}`));
    it('reads the score and the note', () => {
        expect(card).toEqual({ score: '48 / 80', note: NOTE, takeId: 'take-c' });
        expect(readLatestScoredInPage(undefined, doc('—', 'No score for this session'))).toEqual({ score: null, note: null, takeId: 'take-c' });
        expect(readLatestScoredInPage(undefined, { querySelector: () => null })).toBeNull();
    });
    it('PASS: the last full take\'s score stays, with the reason', () => {
        expect(latestScoredVerdict({ saved: true, want: '48 / 80', wantTake: 'take-c', card })).toMatchObject({ status: 'PASS', reason: 'latest_score_kept' });
    });
    it.each([
        ['FAIL', 'score_lost', { score: null, note: null, takeId: null }], ['FAIL', 'score_differs', { score: '48 / 100', note: NOTE, takeId: 'take-c' }],
        // The same number and a well-formed note, from a different session.
        ['FAIL', 'score_of_another_take', { score: '48 / 80', note: NOTE, takeId: 'take-b' }],
        ['FAIL', 'no_reason_shown', { score: '48 / 80', note: null, takeId: 'take-c' }], ['HOLD', 'card_unread', null],
    ])('%s %s', (status, reason, shown) => {
        expect(latestScoredVerdict({ saved: true, want: '48 / 80', wantTake: 'take-c', card: shown })).toMatchObject({ status, reason });
    });
    it('FAIL: a score whose session the page does not name', () => {
        expect(latestScoredVerdict({ saved: true, want: '48 / 80', wantTake: 'take-c', card: { score: '48 / 80', note: NOTE, takeId: null } }).reason).toBe('score_of_another_take');
    });
    it('signs in again before the short take, because the leg before it ends signed out (nightly 52581830652)', async () => {
        let signedIn = false;
        const order: string[] = [];
        const run = (signIn: () => Promise<void>) => latestScoredAfterShortTake({ signIn, want: '48 / 80', wantTake: 'take-c',
            recordShort: async () => { order.push('record'); return signedIn ? 'take-short' : null; }, readCard: async () => { order.push('read'); return card; } });
        expect(latestScoredVerdict(await run(async () => { order.push('sign-in'); signedIn = true; })).status).toBe('PASS');
        expect(order).toEqual(['sign-in', 'record', 'read']);
        order.length = 0;
        expect(latestScoredVerdict(await run(async () => { throw new Error('form not shown'); }))).toMatchObject({ status: 'HOLD', reason: 'not_signed_in_again' });
        expect(order).toEqual([]);
        // Signed in, but the short take did not save: held for that, and Progress is not read as if it had.
        expect(latestScoredVerdict(await run(async () => { order.push('sign-in'); signedIn = false; }))).toMatchObject({ status: 'HOLD', reason: 'short_take_not_saved' });
        expect(order).toEqual(['sign-in', 'record']);
    });
    it('HOLD: no short take, or no earlier score', () => {
        expect(latestScoredVerdict(null).reason).toBe('short_take_not_saved');
        expect(latestScoredVerdict({ saved: true, want: null, wantTake: 'take-c', card }).reason).toBe('no_earlier_score');
        expect(latestScoredVerdict({ saved: true, want: '48 / 80', wantTake: null, card }).reason).toBe('no_earlier_score');
    });
});

describe('PO human test 2026-12-27: Open Mic from a finished Focus Points take', () => {
    const review = { state: 'after', focusRail: true, start: false };
    const fresh = { state: 'before', focusRail: false, start: true };
    const run = async (screens: Array<typeof review>, press = true) => {
        const queue = [...screens];
        return focusToOpenMicVerdict(await openMicAfterFocus({ evaluate: async () => (queue.length > 1 ? queue.shift() : queue[0]) as never, waitForTimeout: async () => undefined },
            async () => { if (!press) throw new Error('menu'); }));
    };
    it('reads the screen', () => {
        const el = (state?: string) => ({ getAttribute: () => state ?? null });
        expect(readProductScreenInPage(undefined, { querySelector: ((s: string) => (s.includes('session-shell') ? el('before') : s.includes('mic-start') ? el() : null)) as never })).toEqual(fresh);
    });
    it('PASS: a fresh Open Mic start opens and stays', async () => { expect(await run([review, review, fresh])).toMatchObject({ status: 'PASS' }); });
    it('FAIL: the review stays, or comes straight back (the PO\'s bug)', async () => {
        expect(await run([review])).toMatchObject({ status: 'FAIL', reason: 'focus_review_stayed' });
        expect(await run([review, fresh, fresh, review])).toMatchObject({ status: 'FAIL', reason: 'focus_review_stayed' });
    });
    it('FAIL: a fresh start first seen as the wait ends has not been shown to stay', async () => {
        const between = { state: 'before', focusRail: false, start: false };
        const late = (fresh4: number) => run([review, review, ...Array.from({ length: 60 - fresh4 }, () => between), fresh]);
        expect(await late(1)).toMatchObject({ status: 'FAIL', reason: 'open_mic_not_settled' });
        expect(await late(3)).toMatchObject({ status: 'FAIL', reason: 'open_mic_not_settled' });
        expect(await late(4)).toMatchObject({ status: 'PASS' });
    });
    it('FAIL: the menu cannot be used, or no start is shown; HOLD: no finished review to leave', async () => {
        expect((await run([review], false)).reason).toBe('menu_not_usable');
        expect((await run([review, { ...fresh, start: false }])).reason).toBe('no_open_mic_start');
        expect(await run([fresh])).toMatchObject({ status: 'HOLD', reason: 'no_finished_focus_review' });
    });
});
