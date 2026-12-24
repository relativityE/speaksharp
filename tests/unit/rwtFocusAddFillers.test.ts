// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADD_FILLERS_BINDING, ADD_FILLERS_RECORD, ADD_FILLERS_TESTID, type AddFillersPage, type AddFillersSeen, armAddFillersObserverInPage,
    armAddFillersWatch, FOCUS_ADD_FILLERS_ROW, focusAddFillersVerdict, type InPageEnv, OWN_WORD_EDITOR_TESTID, readAddFillersRecordInPage,
    UNPRESSABLE_MS } from '../live/helpers/rwtFocusAddFillers';

/**
 * A fake Focus review after Stop, with a fake MutationObserver and clock. v5 (SessionAfterState.tsx:74-81 with
 * SessionOverhaulView.tsx:1360-1363, at v5): while the review is still checking (no covered quote yet) the default footer's
 * `after-add-fillers` button shows and has no handler, so a press opens nothing; once coverage lands, `coverage-footer` replaces it.
 * v6b2 (SessionAfterState.tsx:75-77): the fallback footer is `after-stats` alone, so the control never renders.
 * `render(n)` changes how many controls are in the page and fires the observer, as React's commit does.
 */
const review = (o: { renamed?: boolean; clickable?: boolean; opens?: boolean; bindingFails?: boolean; evaluateFails?: boolean } = {}) => {
    let clock = 0;
    let shown = 0;
    const observers: Array<() => void> = [];
    const win: Record<string, unknown> = {};
    const env: InPageEnv = {
        doc: { querySelectorAll: (sel: string) => (sel === `[data-testid="${ADD_FILLERS_TESTID}"]` ? Array.from({ length: o.renamed ? 0 : shown }, () => ({}))
            : sel.startsWith('button') && o.renamed ? Array.from({ length: shown }, () => ({ textContent: 'Add your filler words' })) : []) } as unknown as InPageEnv['doc'],
        win, now: () => clock,
        MO: class { constructor(private cb: () => void) {} observe() { observers.push(this.cb); } disconnect() { observers.splice(observers.indexOf(this.cb), 1); } } as unknown as InPageEnv['MO'],
    };
    const log: string[] = [];
    const page = {
        evaluate: async (fn: (arg: never) => unknown, arg: unknown) => {
            if (o.evaluateFails) throw new Error('page closed');
            return fn({ ...(arg as object), env } as never);
        },
        exposeBinding: async (name: string, cb: (source: unknown) => unknown) => {
            if (o.bindingFails) throw new Error('already registered');
            win[name] = () => cb({});
        },
        getByTestId: (id: string) => ({
            first: () => ({
                click: async () => { log.push(`click ${id} @${clock}`); if (o.clickable === false || o.renamed || shown === 0) throw new Error('not clickable'); },
                waitFor: async () => { log.push(`wait ${id}`); if (id !== OWN_WORD_EDITOR_TESTID || !o.opens) throw new Error('not shown'); },
            }),
        }),
        getByRole: () => ({ first: () => ({ click: async () => { log.push(`click by words @${clock}`); if (shown === 0) throw new Error('not clickable'); } }) }),
        keyboard: { press: async (k: string) => { log.push(`key ${k}`); } },
    } as unknown as AddFillersPage;
    const render = (n: number, atMs: number) => { clock = atMs; shown = n; for (const cb of [...observers]) cb(); };
    return { page, log, render, win, env };
};
const tick = () => new Promise((res) => setTimeout(res, 0));

describe(`M12: ${FOCUS_ADD_FILLERS_ROW}`, () => {
    it('names the row, the ids and the page-side names; the bound for an unpressable control', () => {
        expect(FOCUS_ADD_FILLERS_ROW).toBe('Focus review shows no dead filler-word control');
        expect([ADD_FILLERS_TESTID, OWN_WORD_EDITOR_TESTID]).toEqual(['after-add-fillers', 'user-filler-words-input']);
        expect([ADD_FILLERS_BINDING, ADD_FILLERS_RECORD, UNPRESSABLE_MS]).toEqual(['__ssAddFillersShown', '__ssAddFillersRecord', 300]);
    });
    it('the in-page observer records each appearance and calls the binding the moment the control renders', () => {
        const r = review();
        let calls = 0;
        r.win[ADD_FILLERS_BINDING] = () => { calls += 1; };
        expect(armAddFillersObserverInPage({ id: ADD_FILLERS_TESTID, binding: ADD_FILLERS_BINDING, record: ADD_FILLERS_RECORD, env: r.env })).toBe(true);
        r.render(1, 500);
        expect(calls).toBe(1);
        r.render(1, 600);                                      // still shown: no second call
        r.render(0, 700);
        r.render(1, 900);
        expect(calls).toBe(2);
        expect(readAddFillersRecordInPage({ record: ADD_FILLERS_RECORD, stop: true, env: { win: r.win, now: () => 950 } }))
            .toEqual({ maxShown: 1, intervals: [{ shownAt: 500, goneAt: 700 }, { shownAt: 900, goneAt: null }], readAt: 950 });
        r.render(0, 1_000);                                    // disconnected: nothing more is recorded
        expect(readAddFillersRecordInPage({ record: ADD_FILLERS_RECORD, stop: false, env: { win: r.win, now: () => 1_100 } })?.intervals[1].goneAt).toBeNull();
    });
    it("FAILs v5: the control shows while the review checks, is pressed at once through the binding, and opens nothing", async () => {
        const r = review();
        const w = await armAddFillersWatch(r.page);          // armed before Stop
        r.render(1, 1_000);                                   // the review's first commit after Stop: the dead button
        await tick();
        r.render(0, 2_800);                                   // coverage lands; the coverage footer replaces it
        const seen = await w.stop();
        expect(seen).toMatchObject({ armed: true, maxShown: 1, longestShownMs: 1_800, stillShown: false, pressed: true, opened: false });
        expect(r.log.filter((l) => l.startsWith('click'))).toEqual([`click ${ADD_FILLERS_TESTID} @1000`]);
        expect(r.log).toContain('key Escape');
        expect(focusAddFillersVerdict(seen)).toMatchObject({ status: 'FAIL', reason: 'control_does_nothing' });
    });
    it('#27: the same dead control under another id, found by its words, still FAILs', async () => {
        const r = review({ renamed: true });
        const w = await armAddFillersWatch(r.page);
        r.render(1, 1_000);
        await tick();
        const seen = await w.stop();
        expect(seen).toMatchObject({ maxShown: 1, pressed: true, opened: false });
        expect(focusAddFillersVerdict(seen).reason).toBe('control_does_nothing');
    });
    it('a window shorter than one 250 ms sample (the old polling) is still seen and pressed, so v5 FAILs every run', async () => {
        const r = review();
        const w = await armAddFillersWatch(r.page);
        r.render(1, 1_010);                                   // between two 250 ms samples (1000, 1250)
        await tick();                                         // the binding's press lands while it is shown
        r.render(0, 1_110);                                   // gone 100 ms later, before the next sample
        const seen = await w.stop();
        expect(seen).toMatchObject({ maxShown: 1, longestShownMs: 100, pressed: true, opened: false });
        expect(focusAddFillersVerdict(seen).reason).toBe('control_does_nothing');
    });
    it("PASSes v6b2: the control never renders (and the ruled alternative: it opens the own-word editor)", async () => {
        const none = review();
        const w = await armAddFillersWatch(none.page);
        none.render(0, 1_000);
        const seen = await w.stop();
        expect(seen).toMatchObject({ armed: true, maxShown: 0, pressed: null });
        expect(focusAddFillersVerdict(seen)).toMatchObject({ status: 'PASS', reason: 'no_control' });
        const wired = review({ opens: true });
        const w2 = await armAddFillersWatch(wired.page);
        wired.render(1, 1_000);
        await tick();
        expect(focusAddFillersVerdict(await w2.stop())).toMatchObject({ status: 'PASS', reason: 'opens_own_word_action' });
    });
    it('PIN: v6b2 renders after-add-fillers nowhere in frontend/src; the own-word editor id is rendered', () => {
        expect(readFileSync('frontend/src/components/session/SessionAfterState.tsx', 'utf8')).toMatch(/footer=\{fillerFooter \?\? \(\s*<span data-testid="after-stats">\{transcript\.stats\}<\/span>\s*\)\}/);
        const files: string[] = [];
        const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== '__tests__') walk(p); } else if (/\.tsx?$/.test(f)) files.push(p); } };
        walk('frontend/src');
        expect(files.filter((f) => readFileSync(f, 'utf8').includes(ADD_FILLERS_TESTID))).toEqual([]);
        expect(readFileSync('frontend/src/components/session/UserFillerWordsManager.tsx', 'utf8')).toContain(`data-testid="${OWN_WORD_EDITOR_TESTID}"`);
    });
    it('HOLDS-BARS §3: gone before a press under 300 ms PASSes; 300 ms or more, or still shown, unpressed HOLDs', () => {
        const base: AddFillersSeen = { armed: true, maxShown: 1, longestShownMs: 120, stillShown: false, pressed: false, opened: null };
        expect(focusAddFillersVerdict(base)).toMatchObject({ status: 'PASS', reason: 'gone_before_pressable' });
        expect(focusAddFillersVerdict({ ...base, longestShownMs: UNPRESSABLE_MS })).toMatchObject({ status: 'HOLD', reason: 'control_not_pressed' });
        expect(focusAddFillersVerdict({ ...base, stillShown: true })).toMatchObject({ status: 'HOLD', reason: 'control_not_pressed' });
    });
    it('FAILs two controls; HOLDs an unarmed page or a lost record; a refused binding still presses on the read', async () => {
        const two = review();
        const w = await armAddFillersWatch(two.page);
        two.render(2, 1_000);
        expect(focusAddFillersVerdict(await w.stop())).toMatchObject({ status: 'FAIL', reason: 'control_twice' });
        const closed = review({ evaluateFails: true });
        expect(focusAddFillersVerdict(await (await armAddFillersWatch(closed.page)).stop())).toMatchObject({ status: 'HOLD', reason: 'review_unread' });
        expect(focusAddFillersVerdict(null).reason).toBe('review_unread');
        const noBinding = review({ bindingFails: true });
        const w3 = await armAddFillersWatch(noBinding.page);
        noBinding.render(1, 1_000);
        const seen = await w3.stop();
        expect(seen).toMatchObject({ pressed: true, opened: false, stillShown: true });
        expect(focusAddFillersVerdict(seen).reason).toBe('control_does_nothing');
    });
    it('readAddFillersRecordInPage: null when nothing was armed; stop disconnects the observer', () => {
        const r = review();
        expect(readAddFillersRecordInPage({ record: ADD_FILLERS_RECORD, stop: true, env: { win: r.win, now: () => 0 } })).toBeNull();
    });
});
