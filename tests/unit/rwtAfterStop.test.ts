import { describe, expect, it } from 'vitest';
import { afterStopVerdict, armAfterStopInPage, armAfterStopWatch, readAfterStopInPage, type AfterStopRecord } from '../live/helpers/rwtAfterStop';

type Screen = { live?: boolean; banner?: boolean; clock?: string; content?: string; kept?: string; saved?: string | null };
const WORDS = 'one two three four five six seven eight nine ten';

/** Plays one screen per 200 ms sample. */
function play(screens: Screen[]) {
    let at = 0;
    let screen = screens[0];
    let tick: () => void = () => {};
    const el = (text: string | undefined) => (text === undefined ? null : { textContent: text });
    const byId: Record<string, () => unknown> = {
        'transcript-live-indicator': () => (screen.live ? el('Draft') : null), 'transcript-finalizing-banner': () => (screen.banner ? el('Finalizing') : null),
        'transcript-finalizing-timer': () => el(screen.clock), 'transcript-content': () => el(screen.content), 'transcript-draft-at-stop': () => el(screen.kept),
    };
    const env = {
        doc: { querySelector: (sel: string) => byId[/"(.+)"/.exec(sel)![1]](),
            documentElement: { getAttribute: (n: string) => (n === 'data-session-persisted' ? (screen.saved ? 'true' : 'false') : screen.saved ?? null) } },
        win: {} as Record<string, unknown>, now: () => at, every: (fn: () => void) => { tick = fn; return 1; },
    };
    armAfterStopInPage({ record: 'r', sampleMs: 200, env: env as never });
    for (const next of screens.slice(1)) { at += 200; screen = next; tick(); }
    return afterStopVerdict(readAfterStopInPage({ record: 'r', env }));
}
const times = (n: number, of: (i: number) => Screen) => Array.from({ length: n }, (_, i) => of(i));
const live: Screen = { live: true, content: WORDS };
const clock = (i: number) => ` 00:${String(Math.floor(i / 5)).padStart(2, '0')} (about 00:15)`;
const done: Screen = { saved: 'take-1', content: WORDS };

describe('PO human test 2026-12-27: from Stop to the final transcript', () => {
    it('PASS: the draft stays, first in the live card and then in the review, and the time runs', () => {
        expect(play([live, ...times(20, (i) => ({ banner: true, clock: clock(i), ...(i < 10 ? { content: WORDS } : { kept: WORDS }) })), done]))
            .toMatchObject({ status: 'PASS', reason: 'draft_and_clock_shown' });
    });
    it('PASS: a take that is final almost at once needs no counter', () => {
        expect(play([live, { banner: true, content: WORDS, clock: clock(0) }, done])).toMatchObject({ status: 'PASS', reason: 'finished_at_once' });
    });
    it.each<[string, (i: number) => Screen]>([
        ['draft_gone', (i) => ({ banner: true, clock: clock(i), content: 'Loading your transcript…' })],
        ['clock_stood_still', () => ({ banner: true, clock: ' 00:15', content: WORDS })],
        ['no_clock', () => ({ banner: true, content: WORDS })],
        ['clock_went_back', (i) => ({ banner: true, clock: clock(20 - i), content: WORDS })],
        ['no_finalizing_status', () => ({ content: WORDS })],
    ])('FAIL %s: what the PO would see wrong is named', (reason, of) => {
        expect(play([live, ...times(20, of), done])).toMatchObject({ status: 'FAIL', reason });
    });
    it('FAIL: a take with no live words, or one that never finished saving', () => {
        expect(play([{ live: true, content: '' }, ...times(20, (i) => ({ banner: true, clock: clock(i) })), done])).toMatchObject({ status: 'FAIL', reason: 'no_draft_at_stop' });
        expect(play([live, ...times(20, (i) => ({ banner: true, clock: clock(i), content: WORDS }))])).toMatchObject({ status: 'FAIL', reason: 'never_settled' });
    });
    it('CONTROL: an earlier take\'s save is not this one\'s, and one repaint is not the draft going away', () => {
        const before = { saved: 'take-0' };
        expect(play([{ ...live, ...before }, ...times(20, (i) => ({ banner: true, clock: clock(i), content: i === 7 ? '' : WORDS, ...before })), { ...done, ...before }]).reason).toBe('never_settled');
        expect(play([live, ...times(20, (i) => ({ banner: true, clock: clock(i), content: i === 7 ? '' : WORDS })), done]).status).toBe('PASS');
    });
    it('a page that cannot be watched is unread, never a pass', async () => {
        const watch = await armAfterStopWatch({ evaluate: async () => { throw new Error('closed'); } });
        expect(afterStopVerdict(await watch.read())).toMatchObject({ status: 'HOLD', reason: 'after_stop_unread' });
        const rec = { draftWords: 3 } as AfterStopRecord;
        expect(readAfterStopInPage({ record: 'r', env: { win: { r: rec } } })).toEqual(rec);
    });
});
