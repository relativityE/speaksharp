/**
 * PO human test 2026-12-27 (H: "Finalizing" looked stuck): from Stop to the final transcript the draft stays on screen and the
 * finalizing time runs. J1.a, armed just before the first take's Stop. One in-page sampler and a pure verdict; no Playwright import.
 * Content-free: word counts and times only, never a word of the draft.
 *
 * On screen: `transcript-live-indicator` while recording, then `transcript-finalizing-banner` with `transcript-finalizing-timer`
 * (" 00:07": the time so far, never an estimate), over the draft in `transcript-content` or `transcript-draft-at-stop`. Before the fix the draft gave way
 * to "Loading your transcript…" and the time was a fixed estimate.
 */
export const AFTER_STOP_ROW = 'after Stop the draft stays and the finalizing time runs';
export const AFTER_STOP_RECORD = '__ssAfterStop';
const SAMPLE_MS = 200;
/** A wait shorter than this can end before the clock's first tick, so it need not show one. */
const TICK_MS = 2_000;
/** A repaint between two samples is not the draft going away. */
const GAP_MS = 1_000;

export interface AfterStopRecord {
    /** Words on screen at the last sample while recording. */
    draftWords: number;
    /** From the live indicator going to the final transcript (or the read), and how much of it said "Finalizing". */
    waitMs: number; finalizingMs: number;
    /** The longest unbroken time between Stop and the final transcript, on any screen, with fewer than half the draft's words shown. */
    longestWithoutDraftMs: number;
    /** The clock's first and last reading, in seconds, and whether it ever ran backwards; null when it was never shown. */
    firstClock: number | null; lastClock: number | null; wentBack: boolean;
    /** The time line ever held a second time or "about": an estimate of how long it will take. */
    estimateShown: boolean;
    /** The take was saved, or its final transcript shown, before the read. */
    settled: boolean;
}

type Env = { doc: Pick<Document, 'querySelector'> & { documentElement: Pick<Element, 'getAttribute'> }; win: Record<string, unknown>; now: () => number; every: (fn: () => void, ms: number) => unknown };

/** Self-contained (page.evaluate serialises it). Re-arming replaces the last sampler. */
export function armAfterStopInPage(a: { record: string; sampleMs: number; env?: Env }): boolean {
    const doc = a.env?.doc ?? document;
    const win = (a.env?.win ?? window) as unknown as Record<string, unknown>;
    const now = a.env?.now ?? (() => performance.now());
    const every = a.env?.every ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
    if (win[`${a.record}Timer`] !== undefined) clearInterval(win[`${a.record}Timer`] as number);
    const rec: AfterStopRecord = { draftWords: 0, waitMs: 0, finalizingMs: 0, longestWithoutDraftMs: 0, firstClock: null, lastClock: null, wentBack: false, estimateShown: false, settled: false };
    const words = (sel: string) => ((doc.querySelector(sel)?.textContent ?? '').match(/\S+/g) ?? []).length;
    const shown = (id: string) => doc.querySelector(`[data-testid="${id}"]`) !== null;
    const savedAtArm = doc.documentElement.getAttribute('data-session-persisted-id');
    let last = now();
    let stopped = false;
    let without = 0;
    const sample = () => {
        const at = now();
        const step = at - last;
        last = at;
        if (rec.settled) return;
        const draft = Math.max(words('[data-testid="transcript-content"]'), words('[data-testid="transcript-draft-at-stop"]'), words('[data-testid="local-review-transcript"]'));
        const finalizing = shown('transcript-finalizing-banner');
        if (!stopped && !finalizing && shown('transcript-live-indicator')) { rec.draftWords = draft; return; }
        stopped = true;
        const savedId = doc.documentElement.getAttribute('data-session-persisted-id');
        if (!finalizing && doc.documentElement.getAttribute('data-session-persisted') === 'true' && savedId && savedId !== savedAtArm) { rec.settled = true; return; }
        rec.waitMs += step;
        // Every screen until the take settles counts, with or without the banner: words gone behind a loading line are gone.
        without = draft * 2 < rec.draftWords ? without + step : 0;
        rec.longestWithoutDraftMs = Math.max(rec.longestWithoutDraftMs, without);
        if (!finalizing) return;
        rec.finalizingMs += step;
        const line = doc.querySelector('[data-testid="transcript-finalizing-timer"]')?.textContent ?? '';
        if (/about/i.test(line) || (line.match(/\d+:\d\d/g) ?? []).length > 1) rec.estimateShown = true;
        const clock = /(\d+):(\d\d)/.exec(line);
        if (!clock) return;
        const seconds = Number(clock[1]) * 60 + Number(clock[2]);
        if (rec.lastClock !== null && seconds < rec.lastClock) rec.wentBack = true;
        rec.firstClock ??= seconds;
        rec.lastClock = seconds;
    };
    win[a.record] = rec;
    win[`${a.record}Timer`] = every(sample, a.sampleMs);
    sample();
    return true;
}

/** Self-contained (page.evaluate): the record so far, and the sampler stopped. null: none was armed in this document. */
export function readAfterStopInPage(a: { record: string; env?: Pick<Env, 'win'> }): AfterStopRecord | null {
    const win = (a.env?.win ?? window) as unknown as Record<string, unknown>;
    const rec = win[a.record] as AfterStopRecord | undefined;
    if (!rec) return null;
    clearInterval(win[`${a.record}Timer`] as number);
    delete win[`${a.record}Timer`];
    return { ...rec };
}

/** The slice of a Playwright page the watch uses (stubbable). */
export interface AfterStopPage { evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R> }

/** Call before Stop. Never throws: a page that cannot be armed or read back is reported as null. */
export async function armAfterStopWatch(page: AfterStopPage): Promise<{ read(): Promise<AfterStopRecord | null> }> {
    const armed = await page.evaluate(armAfterStopInPage, { record: AFTER_STOP_RECORD, sampleMs: SAMPLE_MS }).then((ok) => ok === true, () => false);
    return { read: async () => (armed ? await page.evaluate(readAfterStopInPage, { record: AFTER_STOP_RECORD }).catch(() => null) : null) };
}

export type AfterStopVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };
const v = (status: AfterStopVerdict['status'], reason: string, detail: string): AfterStopVerdict => ({ status, reason, detail });
const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** HOLD only when the page was never watched. Everything a person would see wrong is a FAIL that names it. */
export function afterStopVerdict(r: AfterStopRecord | null | undefined): AfterStopVerdict {
    if (!r) return v('HOLD', 'after_stop_unread', 'the screen between Stop and the saved take was not watched');
    // First: an estimate is wrong however short the wait was.
    if (r.estimateShown) return v('FAIL', 'estimate_shown', 'the finalizing line promised how long it would take, not only the time so far');
    if (!r.settled) return v('FAIL', 'never_settled', `the take had not finished saving when the screen was read (${s(r.waitMs)} after Stop)`);
    if (r.draftWords === 0) return v('FAIL', 'no_draft_at_stop', 'no live words were on screen when the take was stopped');
    if (r.longestWithoutDraftMs > GAP_MS) return v('FAIL', 'draft_gone', `the ${r.draftWords}-word draft was off the screen for ${s(r.longestWithoutDraftMs)} before the final transcript`);
    if (r.waitMs < TICK_MS) return v('PASS', 'finished_at_once', `the final transcript came ${s(r.waitMs)} after Stop, before a counter was needed`);
    if (r.finalizingMs === 0) return v('FAIL', 'no_finalizing_status', `nothing on screen said the transcript was being finalized for ${s(r.waitMs)}`);
    if (r.finalizingMs >= TICK_MS && (r.lastClock === null || r.firstClock === null)) return v('FAIL', 'no_clock', `no running time was shown during ${s(r.finalizingMs)} of finalizing`);
    if (r.wentBack) return v('FAIL', 'clock_went_back', 'the finalizing time ran backwards');
    if (r.finalizingMs >= TICK_MS && r.lastClock === r.firstClock) return v('FAIL', 'clock_stood_still', `the finalizing time did not move in ${s(r.finalizingMs)}`);
    return v('PASS', 'draft_and_clock_shown', `the ${r.draftWords}-word draft stayed on screen and the finalizing time ran for ${s(r.finalizingMs)}`);
}
