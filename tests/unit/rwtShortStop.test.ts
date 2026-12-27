// @vitest-environment jsdom
/**
 * J1.c (Sam, 21 Nov): the short-Stop substep's probe, save tap, row reader, settle wait and row. The verdict is the nightly
 * oracle's own `shortStopVerdict` (never a copy), so these tests drive the real oracle with what the step would observe.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    J1C_LEG, J1C_ROW, NOT_YET_RECORDING, SHORT_STOP_MAX_MS, SHORT_STOP_SETTLE_MS, SETTLED_DISCARD_TEXT, ShortStopSaveTap, UNSETTLED_DISCARD_TEXT, armShortStopProbe, awaitStopUsable,
    awaitShortStopSettled, emptyShortStopObservation, readPersistedId, readShortStopProbe, sentFrom, sessionRowsReader, sessionSavedSince, shortStopInput,
    shortStopRow, shortStopTakeOf, shownFacts, stopFacts, type ShortStopObservation, type ShortStopProbeState,
} from '../live/helpers/rwtShortStop';

type Row = { step: string; verdict: string; detail: string; evidence?: Record<string, unknown> };
const sink = () => { const rows: Row[] = []; return { rows, row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence?: Record<string, unknown>) => rows.push({ step, verdict, detail, evidence }) }; };
const plan = createRequire(import.meta.url)('../../tools/cloud-test/nightly/journey-plan.cjs') as {
    NEW_ROWS: ReadonlyArray<{ leg: string; assertion: string }>; ALL_LEGS: ReadonlyArray<{ id: string; caseId: string | null }>;
};

const SAVED = [{ id: 's1', status: 'completed' }, { id: 's2', status: 'completed' }, { id: 's3', status: 'completed' }, { id: 's4', status: 'completed' }];
/** A short Stop the product discarded and settled: its new row is marked failed, it said "too short", nothing completed. */
const good = (o: Partial<ShortStopObservation> = {}): ShortStopObservation => ({
    ...emptyShortStopObservation(), startPressed: true, settled: true, rowsBefore: SAVED, rowsAfter: [...SAVED, { id: 'probe', status: 'failed' }],
    acceptedCompletingSaves: 0, acceptedFailedMarks: 1, acceptedUnreadableSaves: 0, pendingSaves: 0, stopPressedWhileRecording: true,
    startToStopMs: 1_800, savedConfirmationShown: false, notSavedShown: true, unsettledDiscardShown: false, coachingRequests: 0, liveTracksAfterStop: 0,
    sessionSavedSent: 0, persistedIdBefore: { id: null }, persistedIdAfter: { id: null }, ...o,
});
const judge = (o: ShortStopObservation) => { const r = sink(); shortStopRow(r, o); expect(r.rows).toHaveLength(1); return r.rows[0]; };

describe('J1.c is the plan\'s own new row on its own leg', () => {
    it('the row name is the design\'s J1.c assertion, and J1.c is a leg of AHT-01', () => {
        expect(plan.NEW_ROWS.filter((r) => r.leg === J1C_LEG).map((r) => r.assertion)).toEqual([J1C_ROW]);
        expect(plan.ALL_LEGS.find((l) => l.id === J1C_LEG)?.caseId).toBe('AHT-01');
        expect(judge(good()).step).toBe(J1C_ROW);
    });
});

describe('shortStopRow: the real oracle on what the step observed', () => {
    it('PASS: a settled discard (one new row marked failed, "too short" shown) and a discard that left no row', () => {
        expect(judge(good())).toMatchObject({ verdict: 'PASS', detail: 'nothing saved after a short Stop; its row settled as failed' });
        expect(judge(good({ rowsAfter: SAVED, acceptedFailedMarks: 0 })).verdict).toBe('PASS');
    });
    it('FAIL: the take completed, an earlier take changed, a completing save was accepted, the page said saved, or said nothing', () => {
        expect(judge(good({ rowsAfter: [...SAVED, { id: 'probe', status: 'completed' }] })).verdict).toBe('FAIL');
        expect(judge(good({ rowsAfter: [{ id: 's1', status: 'failed' }, ...SAVED.slice(1)] })).verdict).toBe('FAIL');
        expect(judge(good({ acceptedCompletingSaves: 1 })).verdict).toBe('FAIL');
        expect(judge(good({ savedConfirmationShown: true })).verdict).toBe('FAIL');
        expect(judge(good({ notSavedShown: false })).verdict).toBe('FAIL');
    });
    it('FAIL closed: an accepted save whose status could not be read counts as completing the take', () => {
        expect(shortStopInput(good({ acceptedUnreadableSaves: 1 })).acceptedCompletingSaves).toBe(1);
        expect(judge(good({ acceptedUnreadableSaves: 1 })).verdict).toBe('FAIL');
        expect(shortStopInput(good({ acceptedUnreadableSaves: null })).acceptedCompletingSaves).toBeNull();
    });
    it('HOLD: not exercised, not settled, the discard not cleared, or anything unobserved (never a guess)', () => {
        expect(judge(good({ stopPressedWhileRecording: false })).verdict).toBe('HOLD');
        expect(judge(good({ settled: false })).verdict).toBe('HOLD');
        expect(judge(good({ notSavedShown: false, unsettledDiscardShown: true, rowsAfter: [...SAVED, { id: 'probe', status: 'active' }] })).verdict).toBe('HOLD');
        for (const k of ['rowsBefore', 'rowsAfter', 'acceptedCompletingSaves', 'acceptedFailedMarks', 'acceptedUnreadableSaves', 'stopPressedWhileRecording',
            'savedConfirmationShown', 'notSavedShown', 'unsettledDiscardShown', 'coachingRequests', 'liveTracksAfterStop', 'sessionSavedSent',
            'persistedIdBefore', 'persistedIdAfter'] as const) {
            expect({ k, v: judge(good({ [k]: null })).verdict }).toEqual({ k, v: 'HOLD' });
        }
        expect(judge(emptyShortStopObservation()).verdict).toBe('HOLD');
    });
    it('nightly audit Dec 23 (#8): FAIL on coaching, a live track, a false session_saved or a newly bound persisted id', () => {
        expect(judge(good({ coachingRequests: 1 })).verdict).toBe('FAIL');
        expect(judge(good({ liveTracksAfterStop: 1 })).verdict).toBe('FAIL');
        expect(judge(good({ sessionSavedSent: 1 })).verdict).toBe('FAIL');
        expect(judge(good({ persistedIdAfter: { id: 's4' } })).verdict).toBe('FAIL');
        expect(judge(good({ persistedIdBefore: { id: 's4' }, persistedIdAfter: { id: 's4' } })).verdict).toBe('PASS');
        // The oracle sees exactly what the step observed.
        expect(shortStopInput(good({ coachingRequests: 2, liveTracksAfterStop: 1, sessionSavedSent: 3 }))).toMatchObject({
            coachingRequests: 2, liveTracksAfterStop: 1, sessionSavedSent: 3, persistedIdBefore: { id: null }, persistedIdAfter: { id: null } });
        const row = judge(good({ persistedIdAfter: { id: 's4' } }));
        expect(row.evidence).toMatchObject({ persistedIdBeforeSet: false, persistedIdAfterSet: true, persistedIdChanged: true, sessionSavedSent: 0 });
        expect(JSON.stringify(row)).not.toContain('"s4"');
    });
    it('carries the step\'s closed reason, and counts and booleans only: no session id reaches the row', () => {
        const row = judge(good({ settled: false, reason: 'the short-Stop take could not be stopped' }));
        expect(row.detail).toBe('the page did not settle after Stop; the short-Stop take could not be stopped');
        const all = judge(good());
        expect(all.evidence).toMatchObject({ leg: J1C_LEG, rowsBefore: 4, rowsAfter: 5, acceptedFailedMarks: 1, startToStopMs: 1_800 });
        // Counts, booleans and the leg; `codes` is the oracle's own fixed codes only (run 51690450753).
        const { codes, ...facts } = all.evidence ?? {};
        expect(Object.values(facts).every((v) => v === null || typeof v === 'number' || typeof v === 'boolean' || v === J1C_LEG)).toBe(true);
        expect(codes).toMatch(/^(?:[a-z][a-z-]{0,47}(?:,[a-z][a-z-]{0,47})*)?$/);
        expect(JSON.stringify(all)).not.toMatch(/"s1"|"probe"/);
    });
    it('a verdict outside PASS/FAIL/HOLD, or none, is a HOLD', () => {
        const r = sink();
        expect(shortStopRow(r, good(), () => ({ outcome: 'NOT RUN' as never, detail: 'x' }))).toBe('HOLD');
        expect(shortStopRow(r, good(), () => undefined as never)).toBe('HOLD');
        expect(r.rows[1].detail).toBe('the short-Stop oracle gave no verdict');
    });
});

describe('stopFacts / shownFacts / shortStopTakeOf', () => {
    const probe = (o: Partial<ShortStopProbeState> = {}): ShortStopProbeState => ({ startAt: 100, notRecordingAt: 1_184, recordingAt: 1_200, timerSeconds: 0, stopAt: 1_900, stopWhileRecording: true, saved: false,
        settledMessage: true, unsettledMessage: false, ...o });
    it('a Stop on the recording recorder inside the bound is a short Stop', () => {
        expect(stopFacts(probe())).toEqual({ startPressed: true, stopPressedWhileRecording: true, startToStopMs: 1_800, startToRecordingMs: 1_100, recordedAtMostMs: 716, stopRange: 'clear', stopTooLate: false });
        expect(stopFacts(probe({ recordingAt: null }))).toMatchObject({ stopPressedWhileRecording: true, startToRecordingMs: null, recordedAtMostMs: null });
    });
    it('CASUALTY: a slow Stop, a Stop off the recorder, a missing click or an unreadable probe is never a short Stop', () => {
        // Without its marks nothing shows that only the start was slow, so the whole interval must be inside.
        const unmarked = { notRecordingAt: null, recordingAt: null };
        expect(stopFacts(probe({ ...unmarked, stopAt: 100 + SHORT_STOP_MAX_MS }))).toMatchObject({ stopPressedWhileRecording: false, stopRange: 'unproven', stopTooLate: false });
        expect(stopFacts(probe({ ...unmarked, stopAt: 100 + SHORT_STOP_MAX_MS - 1 })).stopPressedWhileRecording).toBe(true);
        expect(stopFacts(probe({ stopWhileRecording: false })).stopPressedWhileRecording).toBe(false);
        expect(stopFacts(probe({ stopWhileRecording: null })).stopPressedWhileRecording).toBe(false);
        expect(stopFacts(probe({ stopAt: 50 })).stopPressedWhileRecording).toBe(false);
        expect(stopFacts(probe({ stopAt: null }))).toEqual({ startPressed: true, stopPressedWhileRecording: false, startToStopMs: null, startToRecordingMs: null, recordedAtMostMs: null, stopRange: null, stopTooLate: null });
        expect(stopFacts(probe({ startAt: null }))).toEqual({ startPressed: false, stopPressedWhileRecording: false, startToStopMs: null, startToRecordingMs: null, recordedAtMostMs: null, stopRange: null, stopTooLate: null });
        expect(stopFacts(null)).toEqual({ startPressed: null, stopPressedWhileRecording: null, startToStopMs: null, startToRecordingMs: null, recordedAtMostMs: null, stopRange: null, stopTooLate: null });
    });
    it('PO 2026-12-26, a range and not one exact cutoff: a slow start still counts while the recording itself is short, and is named', () => {
        // Nightly 52052101790: about 4.5 s from the Start click, of which about 2.1 s was recording. The app calls that too short, and so does this.
        const slow = stopFacts(probe({ notRecordingAt: 2_384, recordingAt: 2_400, timerSeconds: 2, stopAt: 4_569 }));
        expect(slow).toEqual({ startPressed: true, stopPressedWhileRecording: true, startToStopMs: 4_469, startToRecordingMs: 2_300, recordedAtMostMs: 2_185, stopRange: 'slow-start', stopTooLate: false });
        const row = judge(good({ ...slow }));
        expect([row.verdict, row.evidence?.stopRange, row.evidence?.startToRecordingMs, row.evidence?.recordedAtMostMs]).toEqual(['PASS', 'slow-start', 2_300, 2_185]);
        // A slow start never excuses the product: a take that was saved still fails.
        expect(judge(good({ ...slow, acceptedCompletingSaves: 1 })).verdict).toBe('FAIL');
    });
    it('CASUALTY: a recording past the range is too late by its own code, and never passes', () => {
        const late = stopFacts(probe({ notRecordingAt: 2_384, recordingAt: 2_400, timerSeconds: 3, stopAt: 2_384 + SHORT_STOP_MAX_MS }));
        expect(late).toMatchObject({ stopPressedWhileRecording: false, stopRange: 'too-late', stopTooLate: true });
        const row = judge(good({ ...late }));
        expect([row.verdict, row.evidence?.codes]).toEqual(['HOLD', 'stop-too-late']);
        // Off the recorder is not "too late", however long it took.
        expect(judge(good({ ...stopFacts(probe({ stopWhileRecording: false, stopAt: 9_000 })) })).evidence?.codes).toBe('stop-not-exercised');
        expect(SHORT_STOP_MAX_MS).toBe(4_000);
    });
    it('CASUALTY (Sam 2026-12-26): the recording is timed from before it can have begun; a late, missing or disordered mark never makes a take short', () => {
        const slow = { startAt: 100, notRecordingAt: 2_384, recordingAt: 2_400, timerSeconds: 2, stopAt: 5_000 };
        expect(stopFacts(probe(slow)).stopRange).toBe('slow-start');
        // The page was slow to show RECORDING: it may have begun any time after 900, so the take may be 4.1 s, whatever the later mark says.
        expect(stopFacts(probe({ ...slow, notRecordingAt: 900, recordingAt: 4_900, timerSeconds: 0 }))).toMatchObject({ stopPressedWhileRecording: false, recordedAtMostMs: 4_100, stopRange: 'too-late' });
        for (const [label, o] of Object.entries<Partial<ShortStopProbeState>>({
            'never seen before recording': { notRecordingAt: null }, 'never seen recording': { recordingAt: null },
            'not-recording mark before Start': { notRecordingAt: 50 }, 'marks swapped': { notRecordingAt: 2_400, recordingAt: 2_384 }, 'recording seen after Stop': { recordingAt: 5_001 },
            'timer not shown': { timerSeconds: null }, 'timer older than the take': { timerSeconds: 3 }, 'timer below zero': { timerSeconds: -1 }, 'timer not whole seconds': { timerSeconds: 1.5 },
        })) {
            const facts = stopFacts(probe({ ...slow, ...o }));
            expect({ label, short: facts.stopPressedWhileRecording, range: facts.stopRange }).toEqual({ label, short: false, range: 'unproven' });
            const row = judge(good({ ...facts }));
            expect([label, row.verdict, row.evidence?.codes]).toEqual([label, 'HOLD', 'stop-not-exercised']);
        }
    });
    it('CASUALTY: a Stop before the Start is never a short Stop, however small the difference', () => {
        expect(stopFacts(probe({ startAt: 100.4, notRecordingAt: 100.4, recordingAt: 100.4, stopAt: 100 }))).toMatchObject({ stopPressedWhileRecording: false, stopRange: null });
    });
    it('what the page said comes from the probe, and is unknown without one', () => {
        expect(shownFacts(probe({ saved: true, unsettledMessage: true }))).toEqual({ savedConfirmationShown: true, notSavedShown: true, unsettledDiscardShown: true });
        expect(shownFacts(null)).toEqual({ savedConfirmationShown: null, notSavedShown: null, unsettledDiscardShown: null });
    });
    it('the take is a no-save probe only when the short Stop was exercised', () => {
        expect(shortStopTakeOf(good())).toBe('probe');
        expect(shortStopTakeOf(good({ startPressed: false }))).toBe('not-started');
        expect(shortStopTakeOf(good({ stopPressedWhileRecording: false }))).toBe('unknown');
        expect(shortStopTakeOf(good({ stopPressedWhileRecording: null }))).toBe('unknown');
        expect(shortStopTakeOf(good({ startPressed: null }))).toBe('unknown');
        expect(shortStopTakeOf(null)).toBe('unknown');
    });
});

describe('the in-page probe (the product\'s DOM, simulated)', () => {
    /** `page.evaluate` runs the probe's own function in this document, as the browser would. */
    const page = { evaluate: async (fn: (a?: unknown) => unknown, arg?: unknown) => fn(arg) } as never;
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const runtime = (word: string | null) => { if (word === null) document.documentElement.removeAttribute('data-runtime-state'); else document.documentElement.setAttribute('data-runtime-state', word); };
    const render = (recording: boolean, stopDisabled = false) => {
        runtime(recording ? 'RECORDING' : 'READY');
        document.body.innerHTML = `<div data-testid="live-session-header" data-session-saved="false"><span data-testid="status-message-text">Ready</span></div>
            <button data-testid="mic-start">Start</button>${recording ? `<div data-testid="recorder-bar"><button data-testid="recorder-stop" ${stopDisabled ? 'disabled' : ''}>Stop</button><span data-testid="recorder-timer">00:01</span></div>` : ''}`;
    };
    const say = (text: string) => { document.querySelector('[data-testid="status-message-text"]')!.textContent = text; };
    const click = (id: string) => (document.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));

    it('times both clicks on the page clock, reads the recorder at the Stop click, and sees a "too short" shown after Stop', async () => {
        render(false);
        await armShortStopProbe(page);
        const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
        click('mic-start');
        clock.mockReturnValue(2_500);
        render(true);
        click('recorder-stop');
        clock.mockRestore();
        render(false);
        say('Session too short (1s). Minimum 5s required.');
        await tick();
        expect(await readShortStopProbe(page)).toEqual({ startAt: 1_000, notRecordingAt: 1_000, recordingAt: null, timerSeconds: 1, stopAt: 2_500, stopWhileRecording: true, saved: false, settledMessage: true, unsettledMessage: false });
    });
    it('marks the last moment before RECORDING on every frame, then the first moment of it, once, from the app\'s own state', async () => {
        const frames: Array<() => void> = [];
        const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => { frames.push(fn as () => void); return 1; });
        const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
        const frame = (at: number) => { clock.mockReturnValue(at); const due = frames.splice(0); due.forEach((fn) => fn()); return due.length; };
        const marks = async () => { const s = await readShortStopProbe(page); return [s?.notRecordingAt, s?.recordingAt]; };
        try {
            render(false);
            await armShortStopProbe(page);
            await tick();
            expect(await marks(), 'nothing before Start').toEqual([null, null]);
            clock.mockReturnValue(100);
            click('mic-start');
            expect(await marks()).toEqual([100, null]);
            runtime('INITIATING');
            expect([frame(116), await marks()]).toEqual([1, [116, null]]);
            // A state that can't be read, or that a Start never passes through, is not "not recording yet".
            for (const word of [null, '', 'recording', 'STOPPING', 'PLANTED']) {
                runtime(word);
                expect([word, frame(120), await marks()]).toEqual([word, 1, [116, null]]);
            }
            // The recorder shown late or early changes nothing: only the app's own state counts.
            runtime('RECORDING');
            expect([frame(132), await marks()]).toEqual([1, [116, 132]]);
            render(true);
            clock.mockReturnValue(900);
            await tick();
            expect([frame(916), await marks()], 'marked once, and no frame is asked for again').toEqual([0, [116, 132]]);
        } finally { raf.mockRestore(); clock.mockRestore(); runtime(null); }
    });
    it('the wait before Stop needs the visible recorder, a usable Stop, no Start control and no other recording state', async () => {
        const asked: Array<{ polling?: unknown; timeout?: unknown }> = [];
        let usable: unknown = null;
        const waiting = { waitForFunction: async (fn: (a: unknown) => unknown, arg: unknown, opts: object) => { asked.push(opts); usable = fn(arg); } } as never;
        const shown = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as never);
        const check = async () => { await awaitStopUsable(waiting); return usable; };
        const noStart = () => document.querySelector('[data-testid="mic-start"]')?.remove();
        try {
            render(true); noStart();
            expect(await check()).toBe(true);
            for (const word of ['STOPPING', 'INITIATING', 'recording', null]) {
                runtime(word);
                expect([word, await check()]).toEqual([word, false]);
            }
            render(true);
            expect(await check(), 'Start still shown').toBe(false);
            render(true, true); noStart();
            expect(await check(), 'Stop disabled').toBe(false);
            render(false); noStart();
            expect(await check(), 'no recorder').toBe(false);
            render(true); noStart();
            shown.mockReturnValue([] as never);
            expect(await check(), 'recorder not visible').toBe(false);
        } finally {
            shown.mockRestore();
            runtime(null);
        }
        expect(asked.every((o) => o.polling === 'raf' && o.timeout === 15_000)).toBe(true);
    });
    it('a message shown and then replaced is still seen; the unsettled warning is its own fact', async () => {
        render(false);
        await armShortStopProbe(page);
        click('mic-start');
        render(true);
        click('recorder-stop');
        render(false);
        say('Session too short (2s). It wasn\'t saved, but we couldn\'t finish clearing it.');
        await tick();
        say('Ready');
        await tick();
        const p = await readShortStopProbe(page);
        expect(p).toMatchObject({ settledMessage: false, unsettledMessage: true, saved: false });
    });
    it('CASUALTY: a saved confirmation after Stop is seen; a disabled Stop is not a Stop while recording', async () => {
        render(false);
        await armShortStopProbe(page);
        click('mic-start');
        render(true, true);
        click('recorder-stop');
        render(false);
        document.querySelector('[data-testid="live-session-header"]')!.setAttribute('data-session-saved', 'true');
        await tick();
        expect(await readShortStopProbe(page)).toMatchObject({ stopWhileRecording: false, saved: true });
    });
    it('nothing before the Stop click counts, and a runtime state other than recording is not recording', async () => {
        render(false);
        await armShortStopProbe(page);
        say('Session too short (1s). Minimum 5s required.');
        document.querySelector('[data-testid="live-session-header"]')!.setAttribute('data-session-saved', 'true');
        await tick();
        expect(await readShortStopProbe(page)).toMatchObject({ startAt: null, stopAt: null, saved: false, settledMessage: false });
        render(true);
        runtime('STOPPING');
        click('recorder-stop');
        runtime(null);
        expect(await readShortStopProbe(page)).toMatchObject({ stopWhileRecording: false });
    });
    it('an unarmed or malformed probe reads as unknown', async () => {
        delete (window as unknown as { __rwtShortStop?: unknown }).__rwtShortStop;
        expect(await readShortStopProbe(page)).toBeNull();
        (window as unknown as { __rwtShortStop?: unknown }).__rwtShortStop = { startAt: null, notRecordingAt: 'x', recordingAt: null, timerSeconds: null, stopAt: null, stopWhileRecording: null, saved: false, settledMessage: false, unsettledMessage: false };
        expect(await readShortStopProbe(page)).toBeNull();
        const failing = { evaluate: async () => { throw new Error('page closed'); } } as never;
        expect(await readShortStopProbe(failing)).toBeNull();
    });
    it('the states a Start passes through are the app\'s own', () => {
        const source = readFileSync(resolve(__dirname, '../../frontend/src/services/SpeechRuntimeController.ts'), 'utf8');
        const states = [.../export type RuntimeState =([\s\S]*?);/.exec(source)![1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
        expect(states).toEqual(expect.arrayContaining([...NOT_YET_RECORDING, 'RECORDING']));
        expect(NOT_YET_RECORDING).not.toContain('RECORDING');
    });
    it('the messages match the product\'s own copy (useSessionLifecycle.ts) with the leading emoji removed', () => {
        expect(SETTLED_DISCARD_TEXT.test('Session too short (3s). Minimum 5s required.')).toBe(true);
        expect(UNSETTLED_DISCARD_TEXT.test('Session too short (3s). It wasn\'t saved, but we couldn\'t finish clearing it.')).toBe(true);
        expect(SETTLED_DISCARD_TEXT.test('Session too short (3s). It wasn\'t saved, but we couldn\'t finish clearing it.')).toBe(false);
        const source = readFileSync(resolve(__dirname, '../../frontend/src/hooks/useSessionLifecycle.ts'), 'utf8');
        expect(source).toContain('message: `⚠️ Session too short (${elapsedAtStop}s). Minimum ${MIN_SESSION_DURATION_SECONDS}s required.`');
        expect(source).toContain('message: `⚠️ Session too short (${elapsedAtStop}s). It wasn\'t saved, but we couldn\'t finish clearing it.`');
    });
});

describe('awaitShortStopSettled', () => {
    const state = (o: Partial<ShortStopProbeState> = {}): ShortStopProbeState => ({ startAt: 0, stopAt: 1, stopWhileRecording: true, saved: false,
        settledMessage: false, unsettledMessage: false, ...o });
    const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };
    const ready = async () => 'READY';
    it('settles as soon as the recorder is gone, nothing is pending and the page has spoken', async () => {
        const c = clock();
        const reads = [state(), state(), state({ settledMessage: true })];
        const r = await awaitShortStopSettled({ ...c, readProbe: async () => reads.shift() ?? state({ settledMessage: true }), recorderGone: async () => true, pendingSaves: () => 0, runtimeState: ready });
        expect(r).toMatchObject({ settled: true, probe: { settledMessage: true } });
        expect(c.now()).toBe(500);
    });
    it('a pending save or a live recorder keeps it waiting; at the bound it is not settled', async () => {
        const c = clock();
        const r = await awaitShortStopSettled({ ...c, readProbe: async () => state({ settledMessage: true }), recorderGone: async () => true, pendingSaves: () => 1, runtimeState: ready });
        expect(r.settled).toBe(false);
        expect(c.now()).toBe(SHORT_STOP_SETTLE_MS);
        const live = await awaitShortStopSettled({ ...clock(), readProbe: async () => state({ settledMessage: true }), recorderGone: async () => false, pendingSaves: () => 0, runtimeState: ready });
        expect(live.settled).toBe(false);
        const broken = await awaitShortStopSettled({ ...clock(), readProbe: async () => state({ settledMessage: true }), recorderGone: async () => { throw new Error('x'); }, pendingSaves: () => 0, runtimeState: ready });
        expect(broken.settled).toBe(false);
    });
    it('a quiet terminal page that never speaks settles at the bound (so the oracle can fail its silence); an unreadable probe never settles', async () => {
        const c = clock();
        const r = await awaitShortStopSettled({ ...c, readProbe: async () => state(), recorderGone: async () => true, pendingSaves: () => 0, runtimeState: ready });
        expect(r).toMatchObject({ settled: true, probe: { settledMessage: false, unsettledMessage: false, saved: false } });
        expect(c.now()).toBe(SHORT_STOP_SETTLE_MS);
        const blind = await awaitShortStopSettled({ ...clock(), readProbe: async () => null, recorderGone: async () => true, pendingSaves: () => 0, runtimeState: ready });
        expect(blind).toEqual({ probe: null, settled: false, finalizing: false, runtimeState: 'READY' });
    });
    // Review, 25 Dec: a delayed finalization (recorder gone, no save request yet, no message) is not a settled discard.
    it('a page still finalizing at the bound is not settled: it reports finalizing, within the same bound (no extension)', async () => {
        for (const stillIn of ['STOPPING', 'RECORDING', 'ENGINE_INITIALIZING', 'INITIATING']) {
            const c = clock();
            const r = await awaitShortStopSettled({ ...c, readProbe: async () => state(), recorderGone: async () => true, pendingSaves: () => 0, runtimeState: async () => stillIn });
            expect(r).toMatchObject({ settled: false, finalizing: true });
            expect(c.now()).toBe(SHORT_STOP_SETTLE_MS);
        }
        // Even when the page has spoken: a message before the runtime ends is not yet the end.
        const spoke = await awaitShortStopSettled({ ...clock(), readProbe: async () => state({ settledMessage: true }), recorderGone: async () => true, pendingSaves: () => 0, runtimeState: async () => 'STOPPING' });
        expect(spoke).toMatchObject({ settled: false, finalizing: true });
    });
    it('a terminal state reached inside the bound settles then, and an unread state is neither settled nor finalizing', async () => {
        const c = clock();
        const states = ['STOPPING', 'STOPPING', 'READY'];
        const r = await awaitShortStopSettled({ ...c, readProbe: async () => state({ settledMessage: true }), recorderGone: async () => true, pendingSaves: () => 0,
            runtimeState: async () => states.shift() ?? 'READY' });
        expect(r).toMatchObject({ settled: true, finalizing: false });
        expect(c.now()).toBe(500);
        // Review, 25 Dec: an unknown or unrecognized state string is unread too, never proven finalizing.
        for (const unread of [async () => null, async () => '', async () => { throw new Error('gone'); }, async () => 'stopping', async () => 'SOMETHING_NEW', async () => 'STOPPING ']) {
            const u = await awaitShortStopSettled({ ...clock(), readProbe: async () => state(), recorderGone: async () => true, pendingSaves: () => 0, runtimeState: unread });
            expect(u).toMatchObject({ settled: false, finalizing: false, runtimeState: null });
        }
    });
    it('keeps the last state read that is one of the app\'s ten words, so a HOLD says which (an unknown string never replaces it)', async () => {
        const states = ['STOPPING', 'SOMETHING_NEW', null];
        const r = await awaitShortStopSettled({ ...clock(), readProbe: async () => state(), recorderGone: async () => true, pendingSaves: () => 0,
            runtimeState: async () => (states.length ? states.shift()! : 'SOMETHING_NEW') });
        expect(r).toMatchObject({ settled: false, finalizing: false, runtimeState: 'STOPPING' });
        const finishing = await awaitShortStopSettled({ ...clock(), readProbe: async () => state(), recorderGone: async () => true, pendingSaves: () => 0, runtimeState: async () => 'STOPPING' });
        expect(finishing).toMatchObject({ settled: false, finalizing: true, runtimeState: 'STOPPING' });
    });
});

describe('J1.c delayed finalization (review, 25 Dec): HOLD still-finalizing, never a settled discard; hard failures still FAIL', () => {
    const finalizing = (o: Partial<ShortStopObservation> = {}) => good({ settled: false, finalizing: true, notSavedShown: false,
        rowsAfter: [...SAVED, { id: 'probe', status: 'active' }], acceptedFailedMarks: 0, ...o });
    it('a take still finalizing when the bound ended HOLDs with its own code, not page-not-settled and not a FAIL', () => {
        const row = judge(finalizing());
        expect(row.verdict).toBe('HOLD');
        expect(row.evidence?.codes).toBe('still-finalizing');
        expect(judge(good({ settled: false })).evidence?.codes).toBe('page-not-settled');
    });
    it('the row records the last runtime state word, and never any other string', () => {
        expect(judge(finalizing({ runtimeState: 'STOPPING' })).evidence).toMatchObject({ finalizing: true, runtimeState: 'STOPPING' });
        expect(judge(finalizing({ runtimeState: 'session-abc' as never })).evidence?.runtimeState).toBeNull();
        expect(judge(good()).evidence?.runtimeState).toBeNull();
    });
    it('precedence (review, 25 Dec): a settled, exercised short Stop with one unread field still FAILs a confirmed hard failure', () => {
        for (const [o, code] of [[{ liveTracksAfterStop: 1 }, 'mic-live-after-stop'], [{ coachingRequests: 1 }, 'coaching-request-sent'],
            [{ rowsAfter: [...SAVED, { id: 'probe', status: 'completed' }] }, 'take-saved']] as const) {
            for (const unread of [{ sessionSavedSent: null }, { acceptedFailedMarks: null }, { notSavedShown: null }, { persistedIdBefore: null }] as const) {
                const row = judge(good({ ...(o as Partial<ShortStopObservation>), ...(unread as Partial<ShortStopObservation>) }));
                expect(row.verdict).toBe('FAIL');
                expect(String(row.evidence?.codes).split(',')).toContain(code);
            }
        }
        // Without a confirmed hard failure, the unread field still HOLDs not-observed.
        expect(judge(good({ sessionSavedSent: null })).evidence?.codes).toBe('not-observed');
        // A short Stop that was not exercised is not judged for hard failures: it holds.
        expect(judge(good({ stopPressedWhileRecording: false, liveTracksAfterStop: 1, settled: false })).verdict).toBe('HOLD');
        expect(judge(good({ stopPressedWhileRecording: null, liveTracksAfterStop: 1 })).verdict).toBe('HOLD');
    });
    it('a truly terminal page without the discard message still FAILs not-saved-not-shown', () => {
        const row = judge(good({ settled: true, finalizing: false, notSavedShown: false, unsettledDiscardShown: false }));
        expect(row.verdict).toBe('FAIL');
        expect(String(row.evidence?.codes).split(',')).toContain('not-saved-not-shown');
    });
    it('a completed save, a live track, a coaching request or a bound id while finalizing is still a failure', () => {
        for (const [o, code] of [
            [{ rowsAfter: [...SAVED, { id: 'probe', status: 'completed' }] }, 'take-saved'],
            [{ liveTracksAfterStop: 1 }, 'mic-live-after-stop'],
            [{ coachingRequests: 1 }, 'coaching-request-sent'],
            [{ acceptedCompletingSaves: 1 }, 'complete-request-accepted'],
            [{ savedConfirmationShown: true }, 'saved-confirmation-shown'],
            [{ sessionSavedSent: 1 }, 'session-saved-sent'],
            [{ persistedIdAfter: { id: 'probe' } }, 'persisted-id-bound'],
            [{ rowsAfter: [{ id: 's1', status: 'active' }, ...SAVED.slice(1), { id: 'probe', status: 'active' }] }, 'earlier-saved-take-changed'],
        ] as const) {
            const row = judge(finalizing(o as Partial<ShortStopObservation>));
            expect(row.verdict).toBe('FAIL');
            expect(String(row.evidence?.codes).split(',')).toContain(code);
            // The same failure on a page that never settled at all.
            expect(judge(good({ settled: false, ...(o as Partial<ShortStopObservation>) })).verdict).toBe('FAIL');
        }
    });
});

describe('ShortStopSaveTap', () => {
    const fakeContext = () => {
        const handlers: Record<string, Array<(x: unknown) => void>> = {};
        return {
            on: (ev: string, h: (x: unknown) => void) => { (handlers[ev] ??= []).push(h); },
            off: (ev: string, h: (x: unknown) => void) => { handlers[ev] = (handlers[ev] ?? []).filter((x) => x !== h); },
            emit: (ev: string, x: unknown) => (handlers[ev] ?? []).forEach((h) => h(x)),
        };
    };
    const req = (url: string, body: unknown, status: number | null, method = 'POST') => ({
        method: () => method, url: () => url,
        postDataJSON: () => { if (body === 'unreadable') throw new Error('x'); return body; },
        response: async () => (status === null ? null : { status: () => status }),
    });
    const SAVE = 'https://x.supabase.co/rest/v1/rpc/complete_session_v2';
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    it('counts accepted saves by p_status, holds unanswered ones pending, and never accepts an error, a null answer or a failure', async () => {
        const f = fakeContext();
        const tap = new ShortStopSaveTap();
        tap.attach(f as never);
        const failedOk = req(SAVE, { p_status: 'failed' }, 200);
        const completedOk = req(SAVE, { p_status: 'completed' }, 204);
        const failed500 = req(SAVE, { p_status: 'failed' }, 500);
        const noAnswer = req(SAVE, { p_status: 'failed' }, null);
        const aborted = req(`${SAVE}?x=1`, { p_status: 'completed' }, 200);
        const open = req(SAVE, { p_status: 'failed' }, 200);
        const unreadable = req(SAVE, 'unreadable', 200);
        for (const r of [failedOk, completedOk, failed500, noAnswer, aborted, open, unreadable]) f.emit('request', r);
        expect(tap.pending).toBe(7);
        for (const r of [failedOk, completedOk, failed500, noAnswer, unreadable]) f.emit('requestfinished', r);
        f.emit('requestfailed', aborted);
        await flush();
        expect({ pending: tap.pending, completing: tap.acceptedCompletingSaves, failed: tap.acceptedFailedMarks, unreadable: tap.acceptedUnreadable })
            .toEqual({ pending: 1, completing: 1, failed: 1, unreadable: 1 });
    });
    it('counts coaching requests, ignores other requests and GETs, and stops counting once detached', async () => {
        const f = fakeContext();
        const tap = new ShortStopSaveTap();
        tap.attach(f as never);
        f.emit('request', req('https://x.supabase.co/functions/v1/get-ai-suggestions', {}, 200));
        f.emit('request', req(SAVE, { p_status: 'completed' }, 200, 'GET'));
        f.emit('request', req('https://x.supabase.co/rest/v1/rpc/acquire_recording_lease', {}, 200));
        expect({ coaching: tap.coachingRequests, pending: tap.pending }).toEqual({ coaching: 1, pending: 0 });
        tap.detach();
        tap.detach();
        f.emit('request', req(SAVE, { p_status: 'completed' }, 200));
        f.emit('request', req('https://x.supabase.co/functions/v1/get-ai-suggestions', {}, 200));
        expect({ coaching: tap.coachingRequests, pending: tap.pending }).toEqual({ coaching: 1, pending: 0 });
    });
    it('nightly 51804393186: the recording-start check is not a coaching request; anything else sent there still is', () => {
        const EDGE = 'https://x.supabase.co/functions/v1/get-ai-suggestions';
        const start = { operation: 'mic_start_readiness', leaseId: '7e4fc020-ea55-4bd0-9fc1-2bec97e54965', consentRevision: 3 };
        const count = (body: unknown) => {
            const f = fakeContext();
            const tap = new ShortStopSaveTap();
            tap.attach(f as never);
            f.emit('request', req(EDGE, body, 204));
            return tap.coachingRequests;
        };
        expect(count(start)).toBe(0);
        for (const body of [{ sessionId: start.leaseId }, { ...start, transcript: 'x' }, { ...start, leaseId: 'x' }, { operation: 'mic_start_readiness' }, null, 'unreadable']) {
            expect(count(body)).toBe(1);
        }
    });
});

describe('sessionRowsReader', () => {
    const admin = (answer: unknown, seen: unknown[] = []) => ({
        from: (t: string) => ({ select: (c: string) => ({ eq: (k: string, v: string) => { seen.push([t, c, k, v]); return typeof answer === 'function' ? (answer as () => unknown)() : Promise.resolve(answer); } }) }),
    });
    it('reads the account\'s own rows (id and status only), bound by its id', async () => {
        const seen: unknown[] = [];
        const rows = await sessionRowsReader(admin({ data: [{ id: 'a', status: 'completed', extra: 1 }, { id: 'b', status: null }], error: null }, seen) as never, 'owner')();
        expect(rows).toEqual([{ id: 'a', status: 'completed' }, { id: 'b', status: null }]);
        expect(seen).toEqual([['sessions', 'id,status', 'user_id', 'owner']]);
    });
    it('CASUALTY: an error, a malformed answer, a throw, a timeout, no client or no owner is unobserved (null), never an empty list', async () => {
        expect(await sessionRowsReader(admin({ data: null, error: { code: 'x' } }) as never, 'o')()).toBeNull();
        expect(await sessionRowsReader(admin({ data: [{ id: '', status: 'completed' }], error: null }) as never, 'o')()).toBeNull();
        expect(await sessionRowsReader(admin({ data: [{ id: 'a', status: 3 }], error: null }) as never, 'o')()).toBeNull();
        expect(await sessionRowsReader(admin(() => { throw new Error('x'); }) as never, 'o')()).toBeNull();
        expect(await sessionRowsReader(admin(() => new Promise(() => undefined)) as never, 'o', 5)()).toBeNull();
        expect(await sessionRowsReader(null, 'o')()).toBeNull();
        expect(await sessionRowsReader(admin({ data: [], error: null }) as never, '')()).toBeNull();
        expect(await sessionRowsReader(admin({ data: [], error: null }) as never, 'o')()).toEqual([]);
    });
});

describe('J1.c telemetry window and persisted-id read (nightly audit Dec 23, #8)', () => {
    const tap = (events: Array<{ event: string; at: number; capturedAt?: number }>, blindAt: number[] = [], undecodable = 0) => ({ events, blindAt, undecodable });
    it('counts only session_saved captured after the Start; an earlier take\'s late-decoded event is not counted', () => {
        const from = sentFrom(tap([]), 1_000);
        expect(sessionSavedSince(tap([{ event: 'session_saved', at: 1_200, capturedAt: 900 }, { event: 'session_started', at: 1_100 }]), from)).toBe(0);
        expect(sessionSavedSince(tap([{ event: 'session_saved', at: 1_500, capturedAt: 1_400 }]), from)).toBe(1);
        expect(sessionSavedSince(tap([{ event: 'session_saved', at: 1_500 }]), from)).toBe(1);
    });
    it('is unknown (null), never zero, when a hidden or undecodable body in the window could carry one, or no window opened', () => {
        expect(sessionSavedSince(tap([], [1_100]), sentFrom(tap([]), 1_000))).toBeNull();
        expect(sessionSavedSince(tap([], [900]), sentFrom(tap([]), 1_000))).toBe(0);
        expect(sessionSavedSince(tap([], [], 2), sentFrom(tap([], [], 1), 1_000))).toBeNull();
        expect(sessionSavedSince(tap([]), null)).toBeNull();
    });
    it('reads the persisted id as { id }, absent as { id: null }, and an unreadable page as null', async () => {
        expect(await readPersistedId({ evaluate: async () => 'abc' } as never)).toEqual({ id: 'abc' });
        expect(await readPersistedId({ evaluate: async () => null } as never)).toEqual({ id: null });
        expect(await readPersistedId({ evaluate: async () => '' } as never)).toBeNull();
        // A non-string attribute value is unreadable, never an id.
        expect(await readPersistedId({ evaluate: async () => 42 } as never)).toBeNull();
        expect(await readPersistedId({ evaluate: async () => { throw new Error('closed'); } } as never)).toBeNull();
    });
});

describe('J1.c wiring (the Open Mic journey and the shared runner)', () => {
    const spec = readFileSync(resolve(__dirname, '../live/rwt-open-mic-first-session.live.spec.ts'), 'utf8');
    const runner = readFileSync(resolve(__dirname, '../live/helpers/rwtJourney.ts'), 'utf8');
    it('runs as its own step after J1.a\'s last check and before F9, with its own HOLD on any failure', () => {
        const numeric = spec.indexOf("await test.step('saved and displayed comparison numbers match'");
        const j1c = spec.indexOf("await test.step('J1.c — a short Stop saves nothing'");
        // G10 (Dec 25): J1.d no longer runs in J1 (it has its own account, rwt-j1-own-account.live.spec.ts); F9 follows J1.c.
        const f9 = spec.indexOf("await test.step('J1.a — Products → Focus Points after a cold Open Mic start'");
        expect([numeric > -1, j1c > numeric, f9 > j1c]).toEqual([true, true, true]);
        expect(spec).not.toContain("await test.step('J1.d —");
        const step = spec.slice(j1c, f9);
        expect(step).toContain("const obs = await shortStopEvidence(page, `${SUITE}-short-stop`, sessionRowsReader(admin as never, capturedUid),\n                        () => captureGate().confirm(), tap);");
        // #1835: a changed privacy choice is the run's stop, rethrown after J1.c records its own HOLD.
        const caught = step.slice(step.indexOf('} catch (error) {'));
        expect(caught.indexOf("receipt.row(J1C_ROW, 'HOLD'")).toBeGreaterThan(0);
        expect(caught.indexOf("if (error instanceof Error && error.message.startsWith('HOLD practice consent:')) throw error;"))
            .toBeGreaterThan(caught.indexOf("receipt.row(J1C_ROW, 'HOLD'"));
        expect(step).toContain('shortStopTake = shortStopTakeOf(obs);');
        expect(step).toContain('shortStopRow(receipt, obs);');
        expect(step).toContain("shortStopTake = 'unknown';");
        expect(step).toContain("receipt.row(J1C_ROW, 'HOLD', `the J1.c short Stop did not complete (${name})`, { leg: J1C_LEG });");
    });
    it('probe-save-isolation judges take 5 as J1.c\'s probe only when it was exercised', () => {
        const isolation = spec.slice(spec.indexOf("await steps.step('probe saves isolated'"), spec.indexOf("await steps.step('owned pages closed'"));
        expect(isolation).toContain("else if (shortStopTake === 'unknown') aliveReceipt(receipt, alive).row('probe saves isolated', 'HOLD'");
        expect(isolation).toContain('AHT01_DESIGNED_TAKES, AHT01_DESIGNED_SAVES);');
    });
    it('the runner arms the probe and reads the rows before its one Start, and waits for the page to settle before the rows after', () => {
        const fn = runner.slice(runner.indexOf('export async function shortStopEvidence('), runner.indexOf('async function boundedTeardown('));
        const order = ['await armShortStopProbe(page);', 'obs.rowsBefore = await readRows();', 'obs.persistedIdBefore = await readPersistedId(page);',
            'const sentWindow = telemetry ? sentFrom(telemetry, Date.now()) : null;', 'await startBenchmarkRecording(page, label, undefined, consent);', 'await awaitStopUsable(page);',
            'await stopBenchmarkRecording(page, label, SHORT_STOP_SETTLE_MS);', 'await awaitShortStopSettled({', 'obs.rowsAfter = await readRows();',
            'obs.persistedIdAfter = await readPersistedId(page);', 'obs.sessionSavedSent = telemetry ? sessionSavedSince(telemetry, sentWindow) : null;'].map((x) => fn.indexOf(x));
        expect(order.every((i) => i > -1)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(fn.match(/startBenchmarkRecording\(/g)).toHaveLength(1);
        // Nothing slow runs between recording and Stop (nightly 52052101790).
        expect(fn).not.toContain('expectBenchmarkRecordingStarted');
        expect(fn).toContain('tap.detach();');
        expect(fn).not.toMatch(/mic-retry|ai-suggestions-retry|\.click\(/);
    });
});
