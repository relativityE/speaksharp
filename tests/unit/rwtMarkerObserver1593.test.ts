// @vitest-environment jsdom
/**
 * #1593 ledger case 3 (run 39180659914) — the take-bound marker observer, driven through jsdom's real MutationObserver.
 * The original oracle polled every 500 ms and stamped after sequential reads, so a timely transition could be first seen
 * late. Each change is only known to lie in (previous delivery, its own callback]; these controls exercise the actual page
 * helper and that interval. jsdom proves no live Chromium/audio alignment.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    armMarkerObserverInPage, bindTakeAcquisition, classifyMarkerTiming, disposeMarkerObserver, disposeMarkerObserverInPage,
    freezeMarkerObserver, freezeMarkerObserverInPage, focusDeliverySignal, decodeTimingSignal, lateMarkerBands, markerReactions, markerSteps, markerTimingStatus, pointCompleteAt, MARKER_RAIL_TEST_ID, MARKER_ROW_PREFIX, MARKER_SAMPLE_MS,
} from '../live/helpers/rwtMarkerObserver';

const w = window as unknown as Record<string, unknown>;
let now = 0;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const rail = (statuses: string[]) => {
    const list = document.createElement('div');
    list.setAttribute('data-testid', MARKER_RAIL_TEST_ID);
    statuses.forEach((s, i) => {
        const row = document.createElement('div');
        row.setAttribute('data-testid', `${MARKER_ROW_PREFIX}${i}`);
        row.setAttribute('data-status', s);
        list.appendChild(row);
    });
    document.body.appendChild(list);
    return list;
};
const row = (i: number) => document.querySelector(`[data-testid="${MARKER_ROW_PREFIX}${i}"]`) as HTMLElement;
const arm = (token = 'mo-1', count = 2) => armMarkerObserverInPage({ token, count, railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX });
// Point 0 spoken 2–6.21 s, point 1 from 9.02 s: point 0's earliest is 1.0 s, its deadline is 6.21 + 5 = 11.21 s.
const windows: ([number, number] | null)[] = [[2, 6.21], [9.02, 12]];
const INVOKED = 100_000;
const at = (sec: number) => INVOKED + Math.round(sec * 1000);
// The page re-renders constantly during a take (live transcript): any delivery advances the lower bound.
const heartbeat = async (sec: number) => {
    now = at(sec);
    document.body.appendChild(document.createElement('span'));
    await flush();
};
const verdict = (observations: Parameters<typeof classifyMarkerTiming>[0]['observations'], wins = windows, expectsLive = [true, false]) =>
    classifyMarkerTiming({ windows: wins, observations, invokedAtMs: INVOKED, expectsLive });

beforeEach(() => {
    now = INVOKED;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
    // Dispose on the clock that created the heartbeat, before restoring the real timers.
    for (const t of ['mo-1', 'mo-2', 'mo-9']) disposeMarkerObserverInPage(t);
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete w.__rwtMarkerObserver__;
    delete w.__rwtMicAcquisitionLog__;
    delete w.__rwtMicAcquisitions__;
    delete w.__NATIVE_BROWSER_TRACE__;
    document.body.innerHTML = '';
});

describe('take-bound marker observer (#1593 case 3)', () => {
    it('PO 2026-12-23: "Meaning unverified" is no mark. A take that opens unverified has a clean baseline, and its first detected mark is judged', async () => {
        rail(['unverified', 'unverified']);
        expect(arm()).toEqual({ ok: true });
        now = at(1);
        row(0).setAttribute('data-status', 'pending');
        row(1).setAttribute('data-status', 'pending');
        await flush();
        await heartbeat(8.5);
        now = at(8.9);
        row(0).setAttribute('data-status', 'covered');
        await flush();
        now = at(11.4);
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.initialAllPending).toBe(true);
        expect(verdict(sealed.observations)).toEqual(['ok@8.500..8.900', 'ok-no-change']);
    });

    it('a point that only ever shows "Meaning unverified" was never marked live', async () => {
        rail(['pending', 'pending']);
        arm();
        now = at(3);
        row(0).setAttribute('data-status', 'unverified');
        await flush();
        const v = verdict(freezeMarkerObserverInPage('mo-1')!.observations);
        expect(v[0]).toBe('no-live-change');
        expect(markerTimingStatus(v)).toBe('FAIL');
    });

    it('a timely transition is bounded inside the window, where 500 ms polling stamped it after the deadline', async () => {
        rail(['pending', 'pending']);
        expect(arm()).toEqual({ ok: true });
        await heartbeat(8.5);
        now = at(8.9); // the real transition, inside the 16.21 s deadline
        row(0).setAttribute('data-status', 'covered');
        await flush();
        now = at(16.4);
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.observations).toEqual([{ point: 0, status: 'covered', afterMs: at(8.5), observedAtMs: at(8.9), seq: 0, railGeneration: 1 }]);
        const v = verdict(sealed.observations);
        expect(v[0]).toBe('ok@8.500..8.900');
        expect(markerTimingStatus(v)).toBe('PASS');
        // RED for the old model: the same transition, first read by the poll at 16.40 s, is recorded as late.
        expect(verdict([{ point: 0, status: 'covered', afterMs: at(16.4), observedAtMs: at(16.4), seq: 0, railGeneration: 1 }])[0]).toBe('ok-late@16.400..16.400');
    });

    it('a truly late transition is recorded as late and passes (PO 2026-12-25)', async () => {
        rail(['pending', 'pending']);
        arm();
        await heartbeat(16.25);
        now = at(16.3);
        row(0).setAttribute('data-status', 'covered');
        await flush();
        const v = verdict(freezeMarkerObserverInPage('mo-1')!.observations);
        expect(v[0]).toBe('ok-late@16.250..16.300');
        expect(markerTimingStatus(v)).toBe('PASS');
    });

    it('Codex P2 r4362921631: a prior delivery exactly AT the deadline makes the change definitely late, not uncertain', async () => {
        rail(['pending', 'pending']);
        arm();
        await heartbeat(16.21); // the open lower bound excludes the deadline itself
        now = at(16.3);
        row(0).setAttribute('data-status', 'covered');
        await flush();
        const v = verdict(freezeMarkerObserverInPage('mo-1')!.observations);
        expect(v[0]).toBe('ok-late@16.210..16.300');
        expect(markerTimingStatus(v)).toBe('PASS');
        // The published late class pairs each PROVEN late point with a band of (exact lower bound - its limit); nothing else is named.
        const wide: ([number, number] | null)[] = [[2, 6], [8, 10], null, [12, 15]]; // limits 16, 20, none, 25
        const change = (point: number, after: number, seen = after + 0.5) => ({ point, status: 'covered', afterMs: INVOKED + after * 1000,
            observedAtMs: INVOKED + seen * 1000, seq: point, railGeneration: 1 });
        const bands = (observations: ReturnType<typeof change>[], extra: Partial<Parameters<typeof lateMarkerBands>[0]> = {}) =>
            lateMarkerBands({ windows: wide, observations, invokedAtMs: INVOKED, expectsLive: [true, true, false, true], ...extra });
        const edges = [[16, 'under-1s'], [16.9996, 'under-1s'], [17, '1-to-3s'], [18.9996, '1-to-3s'], [19, '3-to-10s'], [26, '3-to-10s'], [26.0004, 'over-10s']] as const;
        expect(edges.map(([after]) => [after, bands([change(0, after)])])).toEqual(edges.map(([after, band]) => [after, `1:${band}`]));
        expect(bands([change(0, 16.2), change(1, 9), change(3, 36)])).toBe('1:under-1s,4:over-10s');
        // The last still-pending heartbeat and the latest possible audio start each move the bound, as they do in the verdict.
        expect(bands([change(0, 16.2, 20)], { pendingSeenAtMs: [INVOKED + 19_500, null, null, null] })).toBe('1:3-to-10s');
        expect(bands([change(0, 17.5)], { audioStartLatestMs: INVOKED + 1000 })).toBe('1:under-1s');
        // Uncertain, early, missing and unspoken points are never banded.
        expect(bands([change(0, 15, 17), change(1, 0.2, 0.6), change(2, 30)])).toBe('none');
    });

    it('a change observed exactly AT the deadline is still on time (the upper bound is inclusive)', async () => {
        rail(['pending', 'pending']);
        arm();
        await heartbeat(8.5);
        now = at(16.21);
        row(0).setAttribute('data-status', 'covered');
        await flush();
        const v = verdict(freezeMarkerObserverInPage('mo-1')!.observations);
        expect(v[0]).toBe('ok@8.500..16.210');
        expect(markerTimingStatus(v)).toBe('PASS');
    });

    it('a delayed callback never reads as on time: across the 10 s line it is near the limit', async () => {
        rail(['pending', 'pending']);
        arm();
        await heartbeat(8.5);
        now = at(8.9);
        row(0).setAttribute('data-status', 'covered'); // mutated in time…
        now = at(16.6); // …but the callback runs late
        await flush();
        const v = verdict(freezeMarkerObserverInPage('mo-1')!.observations);
        expect(v[0]).toBe('ok-near-limit@8.500..16.600');
        expect(markerTimingStatus(v)).toBe('PASS');
    });

    it('Sam 7:34 #1: a delayed callback cannot hide an EARLY change (transition 0.50, callback 6.50, point fully said at 6.21)', async () => {
        rail(['pending', 'pending']);
        arm(); // armed at 0.00: the last delivery before the change
        now = at(0.5);
        row(0).setAttribute('data-status', 'covered');
        now = at(6.5);
        await flush();
        const early: ([number, number] | null)[] = [[2.91, 6.21], [9.02, 12]];
        const v = verdict(freezeMarkerObserverInPage('mo-1')!.observations, early);
        expect(v[0]).toBe('uncertain-early@0.000..6.500');
        expect(markerTimingStatus(v)).toBe('HOLD');
        // A definitely-early change is a FAIL.
        expect(verdict([{ point: 0, status: 'covered', afterMs: at(0.2), observedAtMs: at(0.6), seq: 0, railGeneration: 1 }], early)[0]).toBe('early@0.200..0.600');
    });

    it('batched transients are kept: an unspoken point that flickers is still marked-though-never-spoken', async () => {
        rail(['pending', 'pending']);
        arm();
        now = at(3);
        row(1).setAttribute('data-status', 'partial');
        row(1).setAttribute('data-status', 'pending'); // same delivery: the final state alone would hide it
        await flush();
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.observations.map((o) => `${o.point}:${o.status}`)).toEqual(['1:partial', '1:pending']);
        const v = verdict(sealed.observations, [[2, 6.21], null], [false, false]);
        expect(v[1]).toBe('marked-though-never-spoken');
        expect(markerTimingStatus(v)).toBe('FAIL');
    });

    it('Sam 7:34 #2: an unspoken row that flickers and is then replaced before the callback keeps its pre-removal evidence', async () => {
        const old = rail(['pending', 'pending']);
        arm();
        now = at(3);
        const unspoken = row(1);
        unspoken.setAttribute('data-status', 'partial'); // attached at mutation time: eligible evidence
        old.remove();
        unspoken.setAttribute('data-status', 'covered'); // after its rail's removal: stale, never accepted
        rail(['pending', 'pending']); // the replacement shows nothing marked
        await flush();
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        // Kept as generation-1 evidence. jsdom delivers no transient post-removal record to name the value it set, so it is
        // 'unknown' (a browser's transient record would name 'partial'); the later 'covered' write is never accepted.
        expect(sealed.observations).toContainEqual({ point: 1, status: 'unknown', afterMs: at(0), observedAtMs: at(3), seq: 0, railGeneration: 1 });
        expect(sealed.observations.some((o) => o.status === 'covered')).toBe(false);
        expect(sealed.railGenerations).toBe(2);
        const v = verdict(sealed.observations, [[2, 6.21], null], [false, false]);
        expect(v[1]).toBe('uncertain-unspoken-change@0.000..3.000'); // not ok-unspoken: the gap is non-PASS
        expect(markerTimingStatus(v)).toBe('HOLD');
        // With the transient record a browser delivers, the value is named and the flicker is a definite FAIL.
        expect(verdict([{ point: 1, status: 'partial', afterMs: at(0), observedAtMs: at(3), seq: 0, railGeneration: 1 }], [[2, 6.21], null], [false, false])[1])
            .toBe('marked-though-never-spoken');
    });

    it('Sam 3:42: a single ROW replaced before the callback keeps its pre-removal change (the rail survives); never ok-unspoken', async () => {
        rail(['pending', 'pending']);
        arm();
        now = at(3);
        const old = row(1);
        old.setAttribute('data-status', 'partial'); // attached at mutation time
        const clone = old.cloneNode(true) as HTMLElement;
        clone.setAttribute('data-status', 'pending');
        old.replaceWith(clone); // only this row is replaced; the rail survives
        await flush();
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.railGenerations).toBe(1);
        expect(sealed.observations[0]).toEqual({ point: 1, status: 'unknown', afterMs: at(0), observedAtMs: at(3), seq: 0, railGeneration: 1 });
        const v = verdict(sealed.observations, [[2, 6.21], null], [false, false]);
        expect(v[1]).not.toBe('ok-unspoken');
        expect(markerTimingStatus(v)).not.toBe('PASS');
    });

    it('Sam 6:09: a row replaced, then its parent LIST replaced (the outer rail survives) still keeps the pre-removal change; never PASS', async () => {
        const outer = rail([]); // the rail survives; an inner list holds the rows
        const list = document.createElement('div');
        ['pending', 'pending'].forEach((s, i) => {
            const r = document.createElement('div');
            r.setAttribute('data-testid', `${MARKER_ROW_PREFIX}${i}`);
            r.setAttribute('data-status', s);
            list.appendChild(r);
        });
        outer.appendChild(list);
        arm();
        now = at(3);
        const old = row(1);
        old.setAttribute('data-status', 'partial'); // attached at mutation time
        const rowClone = old.cloneNode(true) as HTMLElement;
        rowClone.setAttribute('data-status', 'pending');
        old.replaceWith(rowClone); // the row is replaced…
        const listClone = list.cloneNode(true) as HTMLElement;
        list.replaceWith(listClone); // …then its parent list, before the callback
        await flush();
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.railGenerations).toBe(1);
        expect(sealed.observations[0]).toEqual({ point: 1, status: 'unknown', afterMs: at(0), observedAtMs: at(3), seq: 0, railGeneration: 1 });
        const v = verdict(sealed.observations, [[2, 6.21], null], [false, false]);
        expect(v[1]).not.toBe('ok-unspoken');
        expect(markerTimingStatus(v)).not.toBe('PASS');
    });

    it('Sam 4:46: a same-id row OUTSIDE the rail cannot mask a late in-rail marker, connected or removed before the callback', async () => {
        const run = async (removeOutsider: boolean) => {
            now = INVOKED;
            document.body.innerHTML = '';
            rail(['pending', 'pending']);
            const outsider = document.createElement('div');
            outsider.setAttribute('data-testid', `${MARKER_ROW_PREFIX}0`);
            outsider.setAttribute('data-status', 'pending');
            document.body.appendChild(outsider); // outside the selected rail
            expect(arm()).toEqual({ ok: true });
            now = at(3);
            outsider.setAttribute('data-status', 'partial');
            now = at(3.5);
            outsider.setAttribute('data-status', 'covered');
            if (removeOutsider) outsider.remove(); // before the callback: its next record's oldValue would name 'partial'
            now = at(4);
            await flush();
            await heartbeat(16.25);
            now = at(16.3);
            (document.querySelector(`[data-testid="${MARKER_RAIL_TEST_ID}"] [data-testid="${MARKER_ROW_PREFIX}0"]`) as HTMLElement)
                .setAttribute('data-status', 'covered'); // the real in-rail marker, late against the 16.21 s deadline
            await flush();
            const sealed = freezeMarkerObserverInPage('mo-1')!;
            disposeMarkerObserverInPage('mo-1');
            return { sealed, v: verdict(sealed.observations) };
        };
        const connected = await run(false);
        expect(connected.sealed.observations.filter((o) => o.point === 0)).toEqual([
            { point: 0, status: 'covered', afterMs: at(16.25), observedAtMs: at(16.3), seq: 0, railGeneration: 1 },
        ]);
        expect(connected.v[0]).toBe('ok-late@16.250..16.300');
        expect(markerTimingStatus(connected.v)).toBe('PASS');
        const removed = await run(true);
        expect(removed.sealed.observations.filter((o) => o.point === 0 && o.status !== 'pending')[0].status).toBe('unknown');
        expect(removed.v[0]).not.toMatch(/^ok@/);
        expect(markerTimingStatus(removed.v)).not.toBe('PASS');
    });

    it('an expected rail replacement is followed (new generation); a change after the removal is refused as stale', async () => {
        const old = rail(['pending', 'pending']);
        arm();
        await heartbeat(3.5);
        const detachedRow = row(0);
        now = at(4);
        old.remove();
        rail(['partial', 'pending']); // the re-render carries the take's real progress
        detachedRow.setAttribute('data-status', 'covered'); // the old rail's row, after its removal
        await flush();
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.railGenerations).toBe(2);
        expect(sealed.observations).toEqual([{ point: 0, status: 'partial', afterMs: at(3.5), observedAtMs: at(4), seq: 0, railGeneration: 2 }]);
    });

    it('Stop-only detection: a change after the freeze is refused, the sealed window is unchanged, and the point has no live change', async () => {
        rail(['pending', 'pending']);
        arm();
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        now = at(13);
        row(0).setAttribute('data-status', 'covered');
        await flush();
        expect(freezeMarkerObserverInPage('mo-1')).toEqual(sealed); // idempotent; nothing changed it
        const v = verdict(sealed.observations);
        expect(v[0]).toBe('no-live-change');
        expect(markerTimingStatus(v)).toBe('FAIL');
    });

    it('arms only on a clean rail and refuses a second live observer', () => {
        rail(['partial', 'pending']);
        expect(arm()).toEqual({ ok: true });
        expect(freezeMarkerObserverInPage('mo-1')!.initialAllPending).toBe(false);
        disposeMarkerObserverInPage('mo-1');
        expect(arm('mo-2')).toEqual({ ok: true });
        expect(arm('mo-9')).toEqual({ ok: false, reason: 'another-observer-active' });
        expect(disposeMarkerObserverInPage('mo-2')).toBe(true);
        expect(disposeMarkerObserverInPage('mo-2')).toBe(false); // idempotent
    });
});

describe('Sam 7:34 #3: the acquisition copy is sealed with the window, in one token-validated evaluation', () => {
    it('freeze copies the log and stamps at freeze time; later acquisitions cannot change the sealed copy', () => {
        rail(['pending', 'pending']);
        w.__rwtMicAcquisitionLog__ = [{ id: 0, outcome: 'granted' }];
        w.__rwtMicAcquisitions__ = [50_000];
        arm();
        (w.__rwtMicAcquisitionLog__ as { id: number; outcome: string }[]).push({ id: 1, outcome: 'granted' });
        (w.__rwtMicAcquisitions__ as number[]).push(INVOKED);
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        expect(sealed.acquisitionsAtArm).toBe(1);
        expect(sealed.acquisitionLog).toEqual([{ id: 0, outcome: 'granted' }, { id: 1, outcome: 'granted' }]);
        expect(sealed.acquisitionMarks).toEqual([50_000, INVOKED]);
        (w.__rwtMicAcquisitionLog__ as { id: number; outcome: string }[]).push({ id: 2, outcome: 'granted' });
        expect(freezeMarkerObserverInPage('mo-1')!.acquisitionLog).toHaveLength(2);
        expect(bindTakeAcquisition(sealed.acquisitionLog, sealed.acquisitionMarks, sealed.acquisitionsAtArm)).toEqual({ ok: true, id: 1, invokedAtMs: INVOKED });
    });

    it('a replaced document (the token\'s state gone, another observer present) seals nothing: null, so the journey HOLDs', () => {
        rail(['pending', 'pending']);
        arm('mo-1');
        // Browser navigation releases the old document and its timers. Dropping just the jsdom
        // property would lose the only handle to the heartbeat while leaving its interval alive.
        const clearHeartbeat = vi.spyOn(globalThis, 'clearInterval');
        expect(disposeMarkerObserverInPage('mo-1')).toBe(true);
        expect(clearHeartbeat).toHaveBeenCalledTimes(1);
        arm('mo-9');
        expect(freezeMarkerObserverInPage('mo-1')).toBeNull();
    });
});

describe('the take is bound to exactly one fresh granted acquisition', () => {
    const marks = [50_000, 100_000, 100_500];
    it('binds the one fresh granted invocation', () => {
        expect(bindTakeAcquisition([{ id: 0, outcome: 'granted' }, { id: 1, outcome: 'granted' }], marks, 1)).toEqual({ ok: true, id: 1, invokedAtMs: 100_000 });
    });
    it('rejects old, missing, ambiguous, denied, unsettled and unstamped acquisitions', () => {
        expect(bindTakeAcquisition([{ id: 0, outcome: 'granted' }], marks, 1)).toEqual({ ok: false, reason: 'missing' });
        expect(bindTakeAcquisition([{ id: 1, outcome: 'granted' }, { id: 2, outcome: 'granted' }], marks, 1)).toEqual({ ok: false, reason: 'ambiguous' });
        expect(bindTakeAcquisition([{ id: 1, outcome: 'NotAllowedError' }], marks, 1)).toEqual({ ok: false, reason: 'denied' });
        expect(bindTakeAcquisition([{ id: 1, outcome: 'pending' }], marks, 1)).toEqual({ ok: false, reason: 'unsettled' });
        expect(bindTakeAcquisition([{ id: 5, outcome: 'granted' }], marks, 1)).toEqual({ ok: false, reason: 'unstamped' });
    });
});

describe('bounded cleanup through the finalizer, and the journey wiring', () => {
    it('a hung or closed page cannot stall freeze or disposal', async () => {
        vi.useFakeTimers();
        const hung = { evaluate: () => new Promise(() => undefined) } as never;
        const disposal = disposeMarkerObserver(hung, 'mo-1', 3_000);
        const freeze = freezeMarkerObserver(hung, 'mo-1', 5_000);
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(disposal).resolves.toBe(false);
        await expect(freeze).resolves.toBeNull();
        const closed = { evaluate: () => Promise.reject(new Error('Target closed')) } as never;
        await expect(disposeMarkerObserver(closed, 'mo-1')).resolves.toBe(false);
        await expect(disposeMarkerObserver(closed, null)).resolves.toBe(false);
    });

    it('arms before preparePrivateModelIfPrompted, freezes before the verdict and Stop, classifies only the sealed copy, disposes once', () => {
        const src = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
        const armedAt = src.indexOf('await armMarkerObserver(page, points.length, true)');
        expect(armedAt).toBeGreaterThan(-1);
        expect(armedAt).toBeLessThan(src.indexOf('preparePrivateModelIfPrompted(page, 900_000, atClick())'));
        const frozenAt = src.indexOf('await freezeMarkerObserver(page, armed.token)');
        expect(frozenAt).toBeGreaterThan(armedAt);
        expect(frozenAt).toBeLessThan(src.indexOf("receipt.row('marker timing vs audio'"));
        expect(frozenAt).toBeLessThan(src.indexOf('await stopMonitoredTake(page, firstMonitor, () => confirmBenchmarkStopped(page, suite, 180_000))')); // #1897: the first take's atomic Stop
        expect(src).toContain('bindTakeAcquisition(sealed.acquisitionLog, sealed.acquisitionMarks, sealed.acquisitionsAtArm)');
        expect(src).not.toMatch(/micAcquisitionLog\(page\)/);
        expect(src).toContain('const status = markerTimingStatus(verdicts);');
        const finalization = src.slice(src.indexOf('finalizer.once(async () => {'));
        expect(finalization).toContain("await steps.step('marker observer dispose', () => disposeMarkerObserver(page, markerToken));");
        expect(src).not.toMatch(/startedAt \+ 1_000/); // the Node-clock acquisition cutoff is gone
    });
});

/**
 * J3.b (Sam, 22 Nov, option 1; run 45034606112 had `uncertain-late@7.801..10.055` against a 9.02 s cutoff). A page-side
 * heartbeat records the last time each row was READ still pending (stamp taken before the read), so the lower bound can rise
 * above the previous delivery. Same cutoff and clock; an interval that still straddles the cutoff HOLDs. Proven three ways
 * through the real in-page observer: on time, definitely late, inconclusive when sampling stalls.
 */
describe('J3.b heartbeat: the last observed-pending time narrows the interval, never loosens it', () => {
    const SAMPLE = 100;
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
    /** One heartbeat tick at page time `sec` (the clock is mocked; only the interval timer is advanced). */
    const sampleAt = (sec: number) => { now = at(sec); vi.advanceTimersByTime(SAMPLE); };
    /** The take's point 0 changes to `covered`, observed by the MutationObserver at `sec`. */
    const changeAt = async (sec: number) => { now = at(sec); row(0).setAttribute('data-status', 'covered'); await flush(); };
    const take = async (lastPendingSec: number[], changeSec: number) => {
        rail(['pending', 'pending']);
        expect(armMarkerObserverInPage({ token: 'mo-1', count: 2, railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX, sampleMs: SAMPLE }).ok).toBe(true);
        await heartbeat(7.801);                 // the run's last delivery before the change
        for (const s of lastPendingSec) sampleAt(s);
        await changeAt(changeSec);
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        const withSampling = classifyMarkerTiming({ windows, observations: sealed.observations, invokedAtMs: INVOKED, expectsLive: [true, false], pendingSeenAtMs: sealed.pendingSeenAtMs });
        const deliveryOnly = classifyMarkerTiming({ windows, observations: sealed.observations, invokedAtMs: INVOKED, expectsLive: [true, false] });
        return { sealed, withSampling, deliveryOnly };
    };

    it('ON TIME: pending read at 8.95 s, change observed at 9.00 s -> ok (the delivery bound alone could not decide it)', async () => {
        const r = await take([8.0, 8.5, 8.95], 9.0);
        expect(r.sealed.pendingSeenAtMs[0]).toBe(at(8.95));
        expect(r.withSampling[0]).toBe('ok@8.950..9.000');
        expect(markerTimingStatus(r.withSampling)).toBe('PASS');
        expect(r.deliveryOnly[0]).toBe('ok@7.801..9.000');   // already inside here; the next two cases show the narrowing matters
    });
    it('DEFINITELY LATE: pending read at 16.25 s, change observed at 16.355 s -> recorded as late, where delivery-only only knew it was near the limit', async () => {
        const r = await take([8.5, 9.0, 10.5, 16.25], 16.355);
        expect(r.withSampling[0]).toBe('ok-late@16.250..16.355');
        expect(markerTimingStatus(r.withSampling)).toBe('PASS');
        expect(r.deliveryOnly[0]).toBe('ok-near-limit@7.801..16.355');
        expect(markerTimingStatus(r.deliveryOnly)).toBe('PASS');
    });
    it('WHEN SAMPLING STALLS: last pending read at 7.90 s, change observed at 16.355 s -> near the limit, never called on time', async () => {
        const r = await take([7.9], 16.355);    // the page stalled: no tick between 7.90 s and the change
        expect(r.withSampling[0]).toBe('ok-near-limit@7.900..16.355');
        expect(markerTimingStatus(r.withSampling)).toBe('PASS');
    });
    it('samples only before the first change and never after the freeze; the other point keeps sampling until its own change', async () => {
        const r = await take([8.5], 9.0);
        const before = r.sealed.pendingSeenAtMs.slice();
        // after the freeze, ticks (and a reverted status) change nothing in the sealed copy
        row(0).setAttribute('data-status', 'pending');
        sampleAt(11);
        expect(freezeMarkerObserverInPage('mo-1')!.pendingSeenAtMs).toEqual(before);
        expect(before[1]).toBe(at(8.5));         // point 1 was still pending at the last tick before the freeze
    });
    it('a row that flips back to pending AFTER its first change is never re-sampled (the lower bound cannot pass the change)', async () => {
        rail(['pending', 'pending']);
        armMarkerObserverInPage({ token: 'mo-1', count: 2, railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX, sampleMs: SAMPLE });
        sampleAt(8.5);
        await changeAt(9.0);
        now = at(9.2); row(0).setAttribute('data-status', 'pending'); await flush();
        sampleAt(9.5);
        expect(freezeMarkerObserverInPage('mo-1')!.pendingSeenAtMs[0]).toBe(at(8.5));
    });
    it('Sam 10:34: a point that briefly changes and returns to pending in ONE task, between ticks, keeps its real first change', async () => {
        rail(['pending', 'pending']);
        armMarkerObserverInPage({ token: 'mo-1', count: 2, railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX, sampleMs: SAMPLE });
        await heartbeat(7.801);
        sampleAt(8.5);
        // covered -> pending inside one task: the next heartbeat would read 'pending' again
        now = at(8.7);
        row(0).setAttribute('data-status', 'covered');
        row(0).setAttribute('data-status', 'pending');
        await flush();
        sampleAt(9.5);
        sampleAt(10.0);
        const sealed = freezeMarkerObserverInPage('mo-1')!;
        // the transient is kept as the first change, and no later pending read moved past it
        expect(sealed.observations.find((o) => o.point === 0)).toMatchObject({ status: 'covered', observedAtMs: at(8.7) });
        expect(sealed.pendingSeenAtMs[0]).toBe(at(8.5));
        const v = classifyMarkerTiming({ windows, observations: sealed.observations, invokedAtMs: INVOKED, expectsLive: [true, false], pendingSeenAtMs: sealed.pendingSeenAtMs });
        expect(v[0]).toBe('ok@8.500..8.700');
    });
    it('an older pending read never LOWERS the bound below the previous delivery (the later of the two wins)', () => {
        // pending read at 0.5 s (before the point's earliest, 1.0 s); a delivery at 7.801 s; change observed at 8.9 s
        const obs = [{ point: 0, status: 'covered', afterMs: at(7.801), observedAtMs: at(8.9), seq: 0, railGeneration: 1 }];
        const v = classifyMarkerTiming({ windows, observations: obs, invokedAtMs: INVOKED, expectsLive: [true, false], pendingSeenAtMs: [at(0.5), null] });
        expect(v[0]).toBe('ok@7.801..8.900');
    });
    it('a pending read at or after the observed change is a sampling anomaly: HOLD, never decided', () => {
        const obs = [{ point: 0, status: 'covered', afterMs: at(7.801), observedAtMs: at(9.0), seq: 0, railGeneration: 1 }];
        for (const seen of [at(9.0), at(9.5)]) {
            const v = classifyMarkerTiming({ windows, observations: obs, invokedAtMs: INVOKED, expectsLive: [true, false], pendingSeenAtMs: [seen, null] });
            expect(v[0]).toMatch(/^uncertain-sampling@/);
            expect(markerTimingStatus(v)).toBe('HOLD');
        }
    });
    it('each point keeps its own ten-second mark, its own last-detail moment and its own clock', () => {
        const src = readFileSync('tests/live/helpers/rwtMarkerObserver.ts', 'utf8');
        expect(src).toContain('const deadline = window[1] + LIVE_MARKER_MAX_AFTER_SECONDS;');
        expect(src).toContain('export const LIVE_MARKER_MAX_AFTER_SECONDS = 10;');
        expect(src).toContain('const complete = input.completeAtSec?.[i] ?? window[1];');
    });
});

/**
 * Codex P2 on #1950 (Sam, 23 Nov): page.evaluate ships a function as SOURCE TEXT, so it runs with none of this module's bindings.
 * Every in-page function must run on its own from its serialized text; calling the imported function hides a module reference.
 */
describe('in-page functions run from their serialized text alone (what page.evaluate actually sends)', () => {
    const serialized = <F extends (...args: never[]) => unknown>(fn: F): F => new Function(`return (${fn.toString()});`)() as F;
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });

    it('arm, heartbeat, freeze and dispose all run from source text, with the caller\'s sample period and without one', async () => {
        for (const sampleMs of [100, undefined]) {
            rail(['pending', 'pending']);
            const arm = serialized(armMarkerObserverInPage);
            const result = arm({ token: 'mo-9', count: 2, railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX, ...(sampleMs ? { sampleMs } : {}) });
            expect(result).toEqual({ ok: true });
            now = INVOKED + 8_000;
            vi.advanceTimersByTime(100);                          // one heartbeat tick, run inside the serialized function
            const sealed = serialized(freezeMarkerObserverInPage)('mo-9');
            expect(sealed?.pendingSeenAtMs[0]).toBe(INVOKED + 8_000);
            expect(serialized(disposeMarkerObserverInPage)('mo-9')).toBe(true);
            document.body.innerHTML = '';
            delete w.__rwtMarkerObserver__;
        }
    });

    it('the in-page fallback period equals MARKER_SAMPLE_MS', () => {
        expect(armMarkerObserverInPage.toString()).toMatch(new RegExp(`: ${MARKER_SAMPLE_MS}\\)`));
    });
    it('the live arm call passes the sample period explicitly', () => {
        const src = readFileSync(`${__dirname}/../live/helpers/rwtMarkerObserver.ts`, 'utf8');
        expect(src).toMatch(/page\.evaluate\(armMarkerObserverInPage, \{[^}]*sampleMs: MARKER_SAMPLE_MS/);
    });
});

it('calls a green on time only when the entire widened cued-playback interval is inside 10 s', () => {
    const first = (lo: number, hi: number) => classifyMarkerTiming({
        windows: [[2.91, 6.21], [9.02, 13.2], null], expectsLive: [true, false, false],
        invokedAtMs: 1000, audioStartLatestMs: 1080,
        observations: [{ point: 0, status: 'covered', afterMs: 1000 + lo, observedAtMs: 1000 + hi }] as Parameters<typeof classifyMarkerTiming>[0]['observations'],
    })[0];
    expect(first(6900, 7010)).toMatch(/^ok@/);
    expect(first(16220, 16290)).toMatch(/^ok-near-limit@/);
    expect(first(16300, 16400)).toMatch(/^ok-late@/);
    expect(first(-100, -50)).toMatch(/^early@/);
});

describe('Option A: independent ten-second marks; the order is recorded, never a failure (PO 2026-12-25)', () => {
    const obs = (point: number, lo: number, hi: number, seq: number) => ({
        point, status: 'covered', afterMs: at(lo), observedAtMs: at(hi), seq, railGeneration: 1,
    });
    const check = (observations: ReturnType<typeof obs>[]) => verdict(observations, windows, [true, true]);

    it('keeps an ordered marker after the next point starts when within its own ten seconds', () => {
        expect(check([obs(0, 10.065, 10.099, 0), obs(1, 13.300, 13.400, 1)]))
            .toEqual(['ok@10.065..10.099', 'ok@13.300..13.400']);
    });
    it('names a definite reverse order, and passes it', () => {
        const v = check([obs(1, 14.09, 14.10, 0), obs(0, 14.19, 14.20, 1)]);
        expect(v[1]).toBe('ok-reordered@14.090..14.100');
        expect(markerTimingStatus(v)).toBe('PASS');
    });
    it('accepts a coalesced render as non-decreasing order', () => {
        const v = check([obs(0, 14.09, 14.20, 0), obs(1, 14.09, 14.20, 1)]);
        expect(v[1]).toBe('ok@14.090..14.200');
        expect(markerTimingStatus(v)).toBe('PASS');
    });
    it('accepts overlapping, individually timely observations without treating overlap as a reversal', () => {
        const v = check([obs(0, 14.09, 14.20, 1), obs(1, 14.05, 14.15, 0)]);
        expect(markerTimingStatus(v)).toBe('PASS');
    });
});

describe('content-free Focus delivery signal', () => {
    const armSignal = () => armMarkerObserverInPage({ token: 'mo-1', count: 3, railTestId: MARKER_RAIL_TEST_ID,
        rowPrefix: MARKER_ROW_PREFIX, captureFocusArrivals: true });
    it('timestamps only controller arrivals, scopes them to the sealed take, and reports point 3 separately', async () => {
        rail(['pending', 'pending', 'pending']);
        expect(armSignal().ok).toBe(true);
        const sink = w.__NATIVE_BROWSER_TRACE__ as unknown[];
        sink.push({ event: 'store_focus_detection', detectionLength: 4 }); // before the audio origin
        now = at(2);
        sink.push({ event: 'store_guard_user_mismatch', actual: 'private-account', detectionLength: 99 });
        sink.push({ event: 'store_focus_detection', detectionLength: 12, text: 'private-transcript' });
        expect(sink.length).toBe(0);
        now = at(3);
        row(2).setAttribute('data-status', 'partial');
        await flush();
        const snap = freezeMarkerObserverInPage('mo-1')!;
        expect(w.__NATIVE_BROWSER_TRACE__).toBeUndefined();
        sink.push({ event: 'store_focus_detection', detectionLength: 15 });
        expect(freezeMarkerObserverInPage('mo-1')).toEqual(snap);
        expect(JSON.stringify(snap)).not.toMatch(/private-account|private-transcript/);
        expect(focusDeliverySignal(snap, at(1))).toEqual({
            focusControllerArrivalSamples: 1, focusControllerArrivalFirstMs: 1000, focusControllerArrivalLastMs: 1000,
            focusControllerArrivalTruncated: false, focusPoint3ObservedMs: 2000, focusPoint3ControllerArrivalsBeforeObservation: 1,
        });
        expect(focusDeliverySignal(snap, at(4))).toEqual({});
    });
    it('caps chronology, never infers a marker, and does not replace an existing recorder', () => {
        rail(['pending', 'pending', 'pending']);
        expect(armSignal().ok).toBe(true);
        const sink = w.__NATIVE_BROWSER_TRACE__ as unknown[];
        for (let i = 0; i < 40; i++) sink.push({ event: 'store_focus_detection', detectionLength: 6 });
        const snap = freezeMarkerObserverInPage('mo-1')!;
        expect(focusDeliverySignal(snap, INVOKED)).toMatchObject({
            focusControllerArrivalSamples: 32, focusControllerArrivalTruncated: true, focusPoint3ObservedMs: null,
        });
        const previous = [];
        w.__NATIVE_BROWSER_TRACE__ = previous;
        expect(armSignal().ok).toBe(true);
        expect(focusDeliverySignal(freezeMarkerObserverInPage('mo-1')!, INVOKED)).toEqual({});
        expect(w.__NATIVE_BROWSER_TRACE__).toBe(previous);
    });
});

describe('content-free live decode timing', () => {
    class FakeWorker extends EventTarget {
        sent: unknown[][] = [];
        postMessage(...call: unknown[]): void { this.sent.push(call); }
    }
    const original = FakeWorker.prototype.postMessage;
    let mono = 0;
    const ask = (worker: FakeWorker, id: number, atMs: number, type = 'transcribe') => { mono = atMs; worker.postMessage({ id, type, audio: 'private-audio' }, ['transfer']); };
    const reply = (worker: FakeWorker, id: number, atMs: number, type = 'result') => {
        mono = atMs; worker.dispatchEvent(new MessageEvent('message', { data: { id, type, transcript: 'private-transcript' } }));
    };
    const armTiming = (from = armMarkerObserverInPage, captureFocusArrivals = true) => from({ token: 'mo-1', count: 2,
        railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX, captureFocusArrivals });
    beforeEach(() => {
        mono = 0;
        vi.stubGlobal('Worker', FakeWorker);
        vi.spyOn(performance, 'now').mockImplementation(() => mono);
        rail(['pending', 'pending']);
    });
    afterEach(() => { FakeWorker.prototype.postMessage = original; vi.unstubAllGlobals(); });

    it.each([['as imported', armMarkerObserverInPage], ['from its source text', new Function(`return (${armMarkerObserverInPage.toString()});`)() as typeof armMarkerObserverInPage]])(
        'pairs each decode with its own reply, by worker and id, on the steady clock (%s)', (_name, from) => {
            const first = new FakeWorker(), second = new FakeWorker();
            expect(armTiming(from).ok).toBe(true);
            ask(first, 1, 0);                                    // before the audio origin: not this take's
            reply(first, 1, 9_000);
            now = at(2);
            ask(first, 2, 10_000); ask(second, 2, 10_100); ask(first, 3, 10_200);
            now = at(1);                                         // the wall clock stepping back cannot change a duration
            reply(second, 2, 10_400);                            // 300 ms, though the other worker's id 2 was asked first
            reply(first, 3, 14_200);                             // 4000 ms
            reply(first, 2, 10_500 + 4_000);                     // 4500 ms
            now = at(5);
            ask(first, 4, 20_000); reply(first, 4, 21_000, 'error');    // failed
            ask(first, 5, 22_000); reply(first, 99, 22_500);            // another id's reply is not its own
            ask(first, 6, 23_000, 'init'); reply(first, 6, 23_001);     // not a decode
            const snap = freezeMarkerObserverInPage('mo-1')!;
            reply(first, 5, 24_000);                             // after the window closed
            expect(freezeMarkerObserverInPage('mo-1')).toEqual(snap);
            expect(decodeTimingSignal(snap, at(1.5))).toEqual({ liveDecodesCompleted: 3, liveDecodeMedianMs: 4000, liveDecodeMaxMs: 4500, liveDecodesUnmatched: 2 });
            expect(JSON.stringify(snap)).not.toMatch(/private-/);
            expect(first.sent).toHaveLength(6);
            expect(first.sent[1]).toEqual([{ id: 2, type: 'transcribe', audio: 'private-audio' }, ['transfer']]);
            expect(FakeWorker.prototype.postMessage).toBe(original);
        });
    it('reports no decode as none, not as fast, and reports nothing when it was not asked to time', () => {
        armTiming();
        expect(decodeTimingSignal(freezeMarkerObserverInPage('mo-1')!, INVOKED)).toEqual({ liveDecodesCompleted: 0, liveDecodeMedianMs: null, liveDecodeMaxMs: null, liveDecodesUnmatched: 0 });
        armTiming(armMarkerObserverInPage, false);
        expect(FakeWorker.prototype.postMessage).toBe(original);
        expect(decodeTimingSignal(freezeMarkerObserverInPage('mo-1')!, INVOKED)).toEqual({});
        armTiming();
        expect(disposeMarkerObserverInPage('mo-1')).toBe(true);
        expect(FakeWorker.prototype.postMessage).toBe(original);
    });
    it('is evidence on the timing row only: the verdict is settled without it', () => {
        const src = readFileSync(`${__dirname}/../live/helpers/rwtFocusPointsJourney.ts`, 'utf8');
        expect(src.match(/decodeTimingSignal\(/g)).toHaveLength(1);
        expect(src).toMatch(/const status = markerTimingStatus\(verdicts\);[\s\S]{0,1800}\.\.\.decodeTimingSignal\(sealed, origin\)/);
    });
});

describe('PO 2026-12-25: green only when fully made; a correct late green passes and gets its real time', () => {
    // J3.b's shape: two fully made points, one made only in part, one never spoken.
    const w4: ([number, number] | null)[] = [[2, 6], [9, 13], [16, 20], null];
    const live = [true, true, false, false];
    const seen = (point: number, sec: number, status = 'covered') => ({ point, status, afterMs: at(sec - 0.1), observedAtMs: at(sec), seq: point, railGeneration: 1 });
    const judge = (observations: ReturnType<typeof seen>[]) => classifyMarkerTiming({ windows: w4, observations, invokedAtMs: INVOKED, expectsLive: live });

    it('PASS: both full points are green in time and the partly made one stays open until Stop', () => {
        const v = judge([seen(0, 15.9), seen(1, 14)]);
        expect(markerTimingStatus(judge([seen(0, 8), seen(1, 22.9)]))).toBe('PASS');
        expect(v[2]).toBe('ok-no-change');
    });
    it.each([
        ['a full point first shown as partly made', [seen(0, 8, 'partial'), seen(0, 9), seen(1, 14)], 0],
        ['the partly made point shown as partly made while recording', [seen(0, 8), seen(1, 14), seen(2, 21, 'partial')], 2],
        ['the partly made point shown green', [seen(0, 8), seen(1, 14), seen(2, 21)], 2],
    ] as const)('FAIL: %s', (_label, observations, point) => {
        const v = judge([...observations]);
        expect(v[point]).toBe('marked-though-not-fully-made');
        expect(markerTimingStatus(v)).toBe('FAIL');
    });

    const reactions = (observations: ReturnType<typeof seen>[], sealedSec: number | null) => markerReactions(
        { windows: w4, observations, invokedAtMs: INVOKED, expectsLive: live }, sealedSec === null ? null : at(sealedSec));
    it('each full point gets its time after its end; a late one keeps it and passes', () => {
        const late = [seen(0, 8), seen(1, 31)];
        expect(reactions(late, 40)).toBe('1:1900-2000,2:17900-18000');
        expect(markerTimingStatus(judge(late))).toBe('PASS');
        expect(lateMarkerBands({ windows: w4, observations: late, invokedAtMs: INVOKED, expectsLive: live })).toBe('2:3-to-10s');
    });
    it('FAIL before the last needed detail is said, HOLD across that moment, PASS after it, by the same rule for on-time and late marks', () => {
        const complete = [6, 12, 20, null];
        const at2 = (lo: number, hi: number) => classifyMarkerTiming({ windows: w4, invokedAtMs: INVOKED, expectsLive: live, completeAtSec: complete,
            observations: [seen(0, 31), { point: 1, status: 'covered', afterMs: at(lo), observedAtMs: at(hi), seq: 1, railGeneration: 1 }] });
        expect(at2(11.8, 11.99)[1]).toMatch(/^early@/);
        expect(markerTimingStatus(at2(11.8, 11.99))).toBe('FAIL');
        expect(at2(11.9, 12.1)[1]).toMatch(/^uncertain-early@/);
        expect(markerTimingStatus(at2(11.9, 12.1))).toBe('HOLD');
        expect(markerTimingStatus(at2(12, 12.1))).toBe('PASS');   // "to every task" is still being said
        expect(markerTimingStatus(at2(40, 40.1))).toBe('PASS');
        // The audio may have started up to 0.3 s later than measured: the same mark is then not established.
        expect(classifyMarkerTiming({ windows: w4, invokedAtMs: INVOKED, audioStartLatestMs: INVOKED + 300, expectsLive: live, completeAtSec: complete,
            observations: [seen(0, 31), { point: 1, status: 'covered', afterMs: at(12.1), observedAtMs: at(12.4), seq: 1, railGeneration: 1 }] })[1]).toMatch(/^uncertain-early@/);
    });
    it('points spoken out of order are judged in the order they are spoken: only the app reversing the speaker is "reordered"', () => {
        const windows: [number, number][] = [[7.54, 11.92], [2.87, 7.27]];
        const seen = (first: number, second: number) => [{ point: 0, status: 'covered', afterMs: first - 50, observedAtMs: first }, { point: 1, status: 'covered', afterMs: second - 50, observedAtMs: second }]
            .sort((x, y) => x.observedAtMs - y.observedAtMs) as Parameters<typeof classifyMarkerTiming>[0]['observations'];
        const judge = (first: number, second: number) => classifyMarkerTiming({ windows, observations: seen(first, second), invokedAtMs: 0, expectsLive: [true, true] }).map((v) => v.split('@')[0]);
        expect(judge(13_000, 9_000)).toEqual(['ok', 'ok']);
        expect(judge(13_000, 15_000)).toEqual(['ok-reordered', 'ok']);
    });
    it('a point is complete at the word where its meaning is, else at the end of its sentence, in both recordings', () => {
        const fixtures = JSON.parse(readFileSync('tests/fixtures/rwt/rwt-fixtures.manifest.json', 'utf8')).fixtures;
        expect(pointCompleteAt('focus_points_tts', fixtures.focus_points_tts.pointAudioWindows)).toEqual([10.46, 21.07, 5.32, 30.64]);
        expect(pointCompleteAt('focus_points_partial_tts', fixtures.focus_points_partial_tts.pointAudioWindows)).toEqual([12.68, 6.85, 17.58, null]);
        expect(readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8')).toContain('completeAtSec: pointCompleteAt(fixtureKey, windows),');
    });
    it.each([
        ['green halfway through its sentence', [seen(0, 4), seen(1, 31)], 0, /^early@/],
        ['green before it was spoken', [seen(0, 0.5), seen(1, 31)], 0, /^early@/],
        ['never green before Stop', [seen(0, 31)], 1, /^no-live-change$/],
        ['a point never spoken turned green', [seen(0, 8), seen(1, 31), seen(3, 32)], 3, /^marked-though-never-spoken$/],
        ['a partly made point turned green late', [seen(0, 8), seen(1, 31), seen(2, 45)], 2, /^marked-though-not-fully-made$/],
    ] as const)('a late correct green never excuses a wrong one: %s', (_label, observations, point, why) => {
        const v = judge([...observations]);
        expect(v[point]).toMatch(why);
        expect(markerTimingStatus(v)).toBe('FAIL');
    });
    // J3.b plays its 37 s recording again before Stop at 60 s (Sam's finding on 08ea5d3f).
    const replayed = (observations: Parameters<typeof judge>[0]) => classifyMarkerTiming({
        windows: w4, invokedAtMs: INVOKED, expectsLive: live, completeAtSec: [6, 12, 20, null], replayFromSec: 37, observations });
    it('a correct green at 35 s, before the recording starts again and before Stop, passes as late', () => {
        const v = replayed([seen(0, 8), seen(1, 35)]);
        expect(v[1]).toMatch(/^ok-late@/);
        expect(markerTimingStatus(v)).toBe('PASS');
    });
    it.each([['after the recording started again', 45], ['while it was starting again', 37.05]] as const)('a correct green %s passes, but is never called a first-telling time', (_label, sec) => {
        const v = replayed([seen(0, 8), seen(1, sec)]);
        expect(v[1]).toMatch(/^ok-after-replay@/);
        expect(markerTimingStatus(v)).toBe('PASS');
    });
    it.each([
        ['never green, through both tellings', [seen(0, 8)], 1, /^no-live-change$/],
        ['a partly made point turned green after the replay', [seen(0, 8), seen(1, 31), seen(2, 58)], 2, /^marked-though-not-fully-made$/],
        ['a point never spoken turned green after the replay', [seen(0, 8), seen(1, 31), seen(3, 50)], 3, /^marked-though-never-spoken$/],
        ['green before it was spoken', [seen(0, 4), seen(1, 45)], 0, /^early@/],
    ] as const)('the replay excuses nothing: %s', (_label, observations, point, why) => {
        const v = replayed([...observations]);
        expect(v[point]).toMatch(why);
        expect(markerTimingStatus(v)).toBe('FAIL');
    });
    it('no time: the full 20 s was watched, or the take ended first; the two are never confused, and neither passes', () => {
        expect(reactions([seen(0, 8)], 33)).toBe('1:1900-2000,2:not-observed-within-20s');
        expect(reactions([seen(0, 8)], 32.9)).toBe('1:1900-2000,2:not-observed-before-stop');
        expect(reactions([seen(0, 8), seen(1, 33.2)], 40)).toBe('1:1900-2000,2:not-observed-within-20s');
        expect(reactions([], null)).toBe('1:not-observed-before-stop,2:not-observed-before-stop');
        expect(markerTimingStatus(judge([seen(0, 8)]))).toBe('FAIL');
    });
    it('the app\'s own steps are printed from the point\'s end; anything that is not a position and four numbers is dropped', () => {
        const mark = { point: 1, textAtMs: at(15), askedAtMs: at(15.4), answeredAtMs: at(16), committedAtMs: at(16.02) };
        expect(markerSteps([mark, { ...mark, point: 3 }, { ...mark, committedAtMs: 'my words' }, null, 'x'], w4, INVOKED)).toBe('2:text 2000 asked 2400 answered 3000 onpage 3020');
        expect(markerSteps([], w4, INVOKED)).toBe('none');
        expect(markerSteps(null, w4, INVOKED)).toBe('unread');
    });
});
