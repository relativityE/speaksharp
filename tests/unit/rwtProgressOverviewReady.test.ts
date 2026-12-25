// Run 51690450753 (J1.d progress-header-counts-saved-takes FAIL): the header's count and its oldest date are separate loads from
// the stat cards, so the old read, which waited for one card only, could read the header before it said anything. These tests
// reproduce that slow load on a fake page and pin the fix: one bounded window, condition-based, and the same FAIL codes after it.
import { describe, expect, it } from 'vitest';
import { type OverviewPage, OVERVIEW_READY_MS, progressHeaderVerdict, readOverviewWhenReady } from '../live/helpers/rwtProgressOverview';

const LINE = "You've done 3 sessions since Dec 20.";
const LATEST = 'Latest: Open Mic, Dec 24 · Working on Speak clearly';
/** A page whose elements appear at their own times (ms after the start; missing = never), on a real clock. */
function slowPage(appearAt: Record<string, number>, line = LINE) {
    const t0 = Date.now();
    const visible = (id: string) => id in appearAt && Date.now() - t0 >= appearAt[id];
    const waits: Array<{ id: string; timeout: number }> = [];
    const page: OverviewPage = {
        getByTestId: (id: string) => ({ first: () => ({ waitFor: ({ timeout }: { timeout: number }) => {
            waits.push({ id, timeout });
            return new Promise<void>((resolve, reject) => {
                const due = id in appearAt ? Math.max(0, appearAt[id] - (Date.now() - t0)) : Infinity;
                if (due <= timeout) setTimeout(resolve, due); else setTimeout(() => reject(new Error('timeout')), timeout);
            });
        } }) }),
        evaluate: async <T,>() => ({ headerLine: visible('progress-header-line') ? line : null, latest: visible('progress-header-latest') ? LATEST : null,
            focusText: 'Speak clearly', focusSelected: 'speak_clearly', statCards: ['session_improvement'] }) as unknown as T,
    };
    return { page, waits, elapsed: () => Date.now() - t0 };
}
const judge = (read: Awaited<ReturnType<typeof readOverviewWhenReady>>, savedTakes = 3) =>
    progressHeaderVerdict({ read, savedTakes, newestProduct: 'open_mic' });

describe('Progress header: the count and date load after the cards', () => {
    it('reproduction: reading when the card shows, the slow header is read empty and FAILs header_count_missing', async () => {
        const { page } = slowPage({ 'stat-card-session_improvement': 10, 'progress-header-line': 120, 'progress-header-latest': 120 });
        const v = judge(await readOverviewWhenReady(page, 'session_improvement', { budgetMs: 2_000 }));
        expect([v.status, v.reason]).toEqual(['FAIL', 'header_count_missing']);
    });
    it('fix: inside the same window, the read waits for the header and PASSes, returning as soon as it shows', async () => {
        const { page, elapsed } = slowPage({ 'stat-card-session_improvement': 10, 'progress-header-line': 120, 'progress-header-latest': 130 });
        const v = judge(await readOverviewWhenReady(page, 'session_improvement', { header: true, budgetMs: 2_000 }));
        expect(v.status).toBe('PASS');
        expect(elapsed()).toBeLessThan(1_000);
    });
    it('no fixed sleep: everything already shown is read at once', async () => {
        const { page, elapsed } = slowPage({ 'stat-card-session_improvement': 0, 'progress-header-line': 0, 'progress-header-latest': 0 });
        expect(judge(await readOverviewWhenReady(page, 'session_improvement', { header: true, budgetMs: 2_000 })).status).toBe('PASS');
        expect(elapsed()).toBeLessThan(200);
    });
    it('negative: a header still missing at the end of the window FAILs header_count_missing, and the wait never passes the budget', async () => {
        const { page, waits, elapsed } = slowPage({ 'stat-card-session_improvement': 10 });
        const v = judge(await readOverviewWhenReady(page, 'session_improvement', { header: true, budgetMs: 300 }));
        expect([v.status, v.reason]).toEqual(['FAIL', 'header_count_missing']);
        expect(elapsed()).toBeLessThan(800);
        expect(waits.every((w) => w.timeout <= 300)).toBe(true);
    });
    it('negative: a header that shows with the wrong count still FAILs header_count_not_saved', async () => {
        const { page } = slowPage({ 'stat-card-session_improvement': 10, 'progress-header-line': 60, 'progress-header-latest': 60 }, "You've done 2 sessions since Dec 20.");
        const v = judge(await readOverviewWhenReady(page, 'session_improvement', { header: true, budgetMs: 2_000 }));
        expect([v.status, v.reason]).toEqual(['FAIL', 'header_count_not_saved']);
    });
    it('one window: the card and the header share the existing 15-second budget, not one each', async () => {
        expect(OVERVIEW_READY_MS).toBe(15_000);
        let clock = 0;
        const timeouts: number[] = [];
        const page: OverviewPage = {
            getByTestId: () => ({ first: () => ({ waitFor: async ({ timeout }: { timeout: number }) => { timeouts.push(timeout); clock += 6_000; } }) }),
            evaluate: async <T,>() => null as unknown as T,
        };
        await readOverviewWhenReady(page, 'session_improvement', { header: true, now: () => clock });
        expect(timeouts).toEqual([15_000, 9_000, 3_000]);
    });
});
