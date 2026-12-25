// @vitest-environment node
/**
 * #1258 smoke run 38654466793 (PM 6181247850) — the Practice-again SAVE take did not reach the completed-session review,
 * and one catch around mic-ready → Start → recording-started → Stop → review lost WHICH boundary failed. The producer now
 * names the sub-step being attempted, records which presses actually completed, and reads the page state BEFORE teardown.
 * The rows stay HOLD: diagnostics explain an incomplete take, they never turn it into PASS.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';

type Step = 'mic_ready' | 'start' | 'recording_started' | 'stop' | 'review';
/** The sub-step the scripted page fails at (null = every step succeeds), and calls made, in order. */
const script = vi.hoisted(() => ({ failAt: null as Step | null, calls: [] as string[], evaluateHangs: false }));
const fail = (step: Step) => { if (script.failAt === step) throw new Error(`scripted failure at ${step}`); };

/** `receipt.row` raises `expect.soft` for each FAIL; a stand-in that records nothing is enough here. */
vi.mock('@playwright/test', () => {
    const matchers = (target: { __kind?: string }) => ({
        toBeEnabled: async () => undefined,
        toContainText: async () => { if (target.__kind === 'mic-status') fail('mic_ready'); },
        toBeVisible: async () => { if (target.__kind === 'review') fail('review'); },
        toBe: () => undefined,
    });
    const expect = Object.assign((target: { __kind?: string }) => matchers(target), {
        soft: () => ({ toBe: () => undefined }),
        poll: (fn: () => Promise<unknown>) => ({ toBe: async (v: unknown) => { if ((await fn()) !== v) throw new Error('poll'); } }),
    });
    return { expect, test: {} };
});
vi.mock('../live/helpers/benchmark-utils', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    startBenchmarkRecording: async (_p: unknown, label: string) => { script.calls.push(`start:${label}`); fail('start'); },
    expectBenchmarkRecordingStarted: async (_p: unknown, label: string) => { script.calls.push(`started:${label}`); fail('recording_started'); },
    // A scripted 'stop' failure here is a failed CLICK, so the post-click callback is not reached (the real helper's
    // click-vs-postcondition timing is exercised in rwtStopClickCallback1258.test.ts).
    stopBenchmarkRecording: async (_p: unknown, label: string, _timeout?: number, onClicked?: () => void) => {
        script.calls.push(`stop:${label}`); if (!label.endsWith('-teardown')) fail('stop'); onClicked?.();
    },
    confirmBenchmarkStopped: async () => undefined,
}));
/** The hold past the save minimum has its own suite (rwtSaveHold.test.ts); here it has held and pressed Stop. */
vi.mock('../live/helpers/rwtSaveHold', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    holdThenStop: async () => ({ hold: { ok: true, heldMs: 8_000, reason: null }, clicked: true }),
}));
vi.mock('../live/helpers/rwtStepDiagnostics', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readPracticeActionState: async () => null,
}));

const { nextStartEvidence, nextStartRows, practiceAgainEvidence, practiceAgainRows, RwtReceipt, stopIfNextTakeUnproven } = await import('../live/helpers/rwtJourney');

/** The next Start's own read of whether the app finished with the take. */
const FINISH_READ = /^\(\) => document\.documentElement\.getAttribute\(.data-runtime-state.\)$/;
/** A scripted page: the review shell appears unless the review step fails; evaluate answers by what it reads. */
const fakePage = (): Page => ({
    goto: async (url: string) => { script.calls.push(`goto:${url}`); },
    getByTestId: (id: string) => ({ __kind: id, click: async () => undefined }),
    waitForURL: async () => undefined,
    waitForTimeout: async (ms: number) => { script.calls.push(`wait:${ms}`); },
    locator: () => ({ __kind: 'review' }),
    getByText: () => ({ count: async () => 0 }),
    evaluate: (fn: () => unknown) => {
        const src = String(fn);
        if (FINISH_READ.test(src.trim())) return Promise.resolve('READY');
        if (src.includes('data-runtime-state')) {
            if (script.evaluateHangs) return new Promise(() => undefined);
            return Promise.resolve({ texts: [], runtimeState: 'recording', sessionState: 'during', persisted: false, modelStatus: 'ready',
                micStartPresent: false, micStartDisabled: null, recorderStopPresent: true, repeatActionPresent: false, repeatActionDisabled: null,
                controllerState: 'RECORDING', serviceState: 'RECORDING' });
        }
        if (src.includes('__rwtMicStreams__')) return Promise.resolve(0);
        if (src.includes('data-session-persisted-id')) return Promise.resolve('take-2');
        if (src.includes('data-session-persisted')) return Promise.resolve(true);
        return Promise.resolve(null);
    },
}) as unknown as Page;

beforeEach(() => { script.failAt = null; script.calls = []; script.evaluateHangs = false; });

describe('practiceAgainEvidence — the save take records the sub-step it stopped at', () => {
    it.each([
        ['mic_ready', false, false],
        ['start', false, false],
        ['recording_started', true, false],
        ['stop', true, false],
        ['review', true, true],
    ] as const)('a failure at %s is named, with only the presses that actually completed', async (step, startPressed, stopPressed) => {
        script.failAt = step;
        const ev = await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic');
        expect(ev).toMatchObject({
            reviewReached: false, saveTakeFailedStep: step, saveTakeStartPressed: startPressed, saveTakeStopPressed: stopPressed,
            reason: `the practice take did not reach the completed-session review (stopped at: ${step})`,
        });
        // The page state was read BEFORE teardown navigated away (closed values only).
        expect(ev.saveTakeFailure).toMatchObject({ readTimedOut: false, runtimeState: 'recording', sessionState: 'during', controllerState: 'RECORDING' });
        expect(script.calls.indexOf('goto:about:blank')).toBeGreaterThan(-1);
    });
    it('a page-state read that never settles is bounded and marked unread — the original failure stands', async () => {
        script.failAt = 'review';
        script.evaluateHangs = true;
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const ev = await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic');
            expect(ev).toMatchObject({ reviewReached: false, saveTakeFailedStep: 'review' });
            expect(ev.saveTakeFailure?.readTimedOut).toBe(true);
        } finally { vi.useRealTimers(); }
    });
    it('the save take records for the requested duration; the default and an invalid value record 7 s (behavioural)', async () => {
        await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic');
        await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic', [], undefined, { saveTakeMs: 42_000 });
        await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic', [], undefined, { saveTakeMs: 3_000 });
        expect(script.calls.filter((c) => c.startsWith('wait:'))).toEqual(['wait:7000', 'wait:42000', 'wait:7000']);
    });
    it('positive path: every step completes → the review is reached and no failed step is recorded', async () => {
        const ev = await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic');
        expect(ev).toMatchObject({ reviewReached: true, saveTakeFailedStep: null, saveTakeStartPressed: true, saveTakeStopPressed: true, saveTakeFailure: null,
            savedSessionId: 'take-2', saveTakeNewSession: true });
    });
});

describe('practiceAgainRows — an incomplete save take stays HOLD and carries its sub-step', () => {
    it.each(['mic_ready', 'start', 'recording_started', 'stop', 'review'] as const)('failed at %s → both rows HOLD with the step and page state', async (step) => {
        script.failAt = step;
        const ev = await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic');
        const receipt = new RwtReceipt('open-mic-first-session');
        practiceAgainRows(receipt, 'open_mic', ev);
        const start = receipt.rows.find((r) => r.step === 'review Practice again starts after the gate clears')!;
        const off = receipt.rows.find((r) => r.step === 'repeated take stopped, microphone off')!;
        expect([start.verdict, off.verdict]).toEqual(['HOLD', 'HOLD']);
        for (const row of [start, off]) {
            expect(row.evidence).toMatchObject({ saveTakeFailedStep: step, saveTakeStartPressed: ev.saveTakeStartPressed,
                saveTakeStopPressed: ev.saveTakeStopPressed, runtimeState: 'recording', sessionState: 'during', startFailureReadTimedOut: false });
        }
        // Zero live tracks after teardown does NOT prove the repeated take stopped: still HOLD, never PASS.
        expect(off.evidence?.liveTracksAfterStop).toBe(0);
        expect(off.verdict).toBe('HOLD');
    });
});

describe('#2055 (J3.b): the Practice-again detail opens in the caller\'s admitted document when the caller asks', () => {
    it('openDetail false → no goto, no Start: the take is never attempted and the reason names the document', async () => {
        const routes: string[] = [];
        const ev = await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'focus_points', [], undefined,
            { openDetail: async (route) => { routes.push(route); return false; } });
        expect(routes).toEqual(['/analytics/take-1']);
        expect(ev.reason).toBe('the Analytics detail did not open in the journey\'s own document');
        expect(script.calls.filter((c) => c.startsWith('goto:') || c.startsWith('start:'))).toEqual([]);
    });
    it('openDetail true → the router move replaces the goto; the take proceeds as before', async () => {
        const ev = await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic', [], undefined, { openDetail: async () => true });
        expect(script.calls.some((c) => c.startsWith('goto:/analytics/'))).toBe(false);
        expect(ev).toMatchObject({ reviewReached: true, saveTakeStartPressed: true });
    });
    it('control: every other caller is unchanged — no openDetail still opens the detail with goto', async () => {
        await practiceAgainEvidence(fakePage(), 'pa', 'take-1', 'open_mic');
        expect(script.calls[0]).toBe('goto:/analytics/take-1');
    });
});

describe('#2106 (#2055): the next Start opens /session in the caller\'s admitted document when the caller asks', () => {
    it('openSession false → no goto, no Start: nothing is pressed and the reason names the document', async () => {
        const routes: string[] = [];
        const next = await nextStartEvidence(fakePage(), 'ns', undefined, { openSession: async (route) => { routes.push(route); return false; } });
        expect(routes).toEqual(['/session']);
        expect(next).toMatchObject({ reason: 'the session page did not open in the journey\'s own document', stopped: false, nextStartMs: null });
        expect(script.calls.filter((c) => c.startsWith('goto:') || c.startsWith('start:'))).toEqual([]);
    });
    it('openSession true → the router move replaces the goto; the Start proceeds as before', async () => {
        const next = await nextStartEvidence(fakePage(), 'ns', undefined, { openSession: async () => true });
        expect(script.calls.some((c) => c.startsWith('goto:'))).toBe(false);
        expect(script.calls).toContain('start:ns');
        expect(next).toMatchObject({ stopped: true, reason: null });
    });
    it('control: every other caller is unchanged — no openSession still opens /session with goto', async () => {
        await nextStartEvidence(fakePage(), 'ns');
        expect(script.calls[0]).toBe('goto:/session');
    });
});

describe('nightly 51804393186: the next take is finished before the journey moves on', () => {
    // The recorder leaves the page at Stop while the take is still being saved; the runtime state says when the app is done with it.
    const savingPage = (states: Array<string | null>) => {
        const base = fakePage() as unknown as { evaluate: (fn: () => unknown) => Promise<unknown> };
        const reads: Array<string | null> = [];
        return { page: { ...base, evaluate: (fn: () => unknown) => {
            if (!FINISH_READ.test(String(fn).trim())) return base.evaluate(fn);
            const state = states.length > 1 ? states.shift()! : states[0];
            reads.push(state);
            return Promise.resolve(state);
        } } as unknown as Page, reads };
    };
    it('returns only once the app has left the saving state', async () => {
        const { page, reads } = savingPage(['STOPPING', 'STOPPING', 'READY']);
        const next = await nextStartEvidence(page, 'ns', undefined, { openSession: async () => true });
        expect(reads).toEqual(['STOPPING', 'STOPPING', 'READY']);
        expect(next).toMatchObject({ stopped: true, finished: true, reason: null });
        const receipt = new RwtReceipt('open-mic-first-session');
        nextStartRows(receipt, next);
        expect(receipt.rows.find((r) => r.step === 'next take stopped, microphone off')).toMatchObject({ verdict: 'PASS', evidence: { takeFinished: true } });
    });
    /** What the row says, and whether the journey may go on to the steps that leave the page. */
    const judged = (next: Awaited<ReturnType<typeof nextStartEvidence>>) => {
        const receipt = new RwtReceipt('open-mic-first-session');
        nextStartRows(receipt, next);
        let went = true;
        try { stopIfNextTakeUnproven(receipt, next, 'next Start without a hold'); } catch (e) { went = false; expect((e as Error).name).toBe('RwtJourneyStopped'); }
        const row = receipt.rows.find((r) => r.step === 'next take stopped, microphone off');
        expect(receipt.rows.some((r) => r.step === 'journey stopped after a fatal failure' && r.verdict === 'HOLD')).toBe(!went);
        return { verdict: row?.verdict, evidence: row?.evidence, went };
    };
    it.each([
        ['still finishing at the bound', 'STOPPING', false, 'FAIL'],
        ['no state on the page', null, null, 'HOLD'],
        ['a state this app does not have', 'DONE', null, 'HOLD'],
    ] as const)('%s: never a finish, never a pass, and nothing leaves the page', async (_name, state, finished, verdict) => {
        const now = vi.spyOn(Date, 'now');
        let t = 1_000_000;
        now.mockImplementation(() => (t += 30_000));
        try {
            const { page } = savingPage([state]);
            const next = await nextStartEvidence(page, 'ns', undefined, { openSession: async () => true });
            expect(next).toMatchObject({ stopped: true, finished });
            expect(judged(next)).toMatchObject({ verdict, went: false });
        } finally { now.mockRestore(); }
    });
    it('a state that is missing at first is waited for, not taken as finished', async () => {
        const { page, reads } = savingPage([null, 'STOPPING', 'READY']);
        const next = await nextStartEvidence(page, 'ns', undefined, { openSession: async () => true });
        expect(reads).toEqual([null, 'STOPPING', 'READY']);
        expect(judged(next)).toMatchObject({ verdict: 'PASS', went: true });
    });
    describe('a take held past the save minimum', () => {
        const run = (after: { persisted: string | null; id: string | null }, before: () => Promise<string | null> = async () => 'take-3') => {
            const base = fakePage() as unknown as { evaluate: (fn: () => unknown) => Promise<unknown> };
            const page = { ...base, evaluate: (fn: () => unknown) => {
                const src = String(fn);
                return !src.includes('data-session-persisted-id') ? base.evaluate(fn) : /persisted:/.test(src) ? Promise.resolve(after) : before();
            } } as unknown as Page;
            return nextStartEvidence(page, 'ns', undefined, { openSession: async () => true, holdPastSaveMinimum: true });
        };
        it('its own new saved session is the proof', async () => {
            const next = await run({ persisted: 'true', id: 'take-4' });
            expect(next).toMatchObject({ stopped: true, finished: true, savedNew: true });
            expect(judged(next)).toMatchObject({ verdict: 'PASS', went: true, evidence: { takeFinished: true, takeSavedNew: true } });
        });
        it.each([
            ['the earlier take\'s identity', { persisted: 'true', id: 'take-3' }],
            ['an unsaved take', { persisted: null, id: 'take-4' }],
            ['no identity', { persisted: 'true', id: null }],
        ])('%s is a FAIL and stops the journey on its page', async (_name, after) => {
            const next = await run(after);
            expect(next.savedNew).toBe(false);
            expect(judged(next)).toMatchObject({ verdict: 'FAIL', went: false });
        });
        it('an unreadable earlier identity never credits a saved session, old or new', async () => {
            const next = await run({ persisted: 'true', id: 'take-3' }, async () => { throw new Error('unread'); });
            expect(next.savedNew).toBeNull();
            expect(judged(next)).toMatchObject({ verdict: 'HOLD', went: false });
        });
    });
    it.each([
        ['a take that could not be stopped', { stopped: false, liveTracksAfterStop: 0, reason: 'the next take could not be stopped' }],
        ['a microphone still live after Stop', { liveTracksAfterStop: 1 }],
        ['a microphone count that was not read', { liveTracksAfterStop: null }],
        ['a hold that failed', { savedNew: true, saveHold: { ok: false, heldMs: 5_000, reason: 'the recording was dropped or replaced during the hold' } }],
    ] as const)('%s is a FAIL that stops the journey, even with the take finished', (_name, change) => {
        const good = { saveHold: null, holdSeen: false, nextStartMs: 900, stopped: true, finished: true, liveTracksAfterStop: 0, reason: null, startFailure: null };
        expect(judged(good)).toMatchObject({ verdict: 'PASS', went: true });
        expect(judged({ ...good, ...change })).toMatchObject({ verdict: 'FAIL', went: false });
    });
    it('a next Start that never recorded says nothing about finishing, and the journey stops there too', async () => {
        const next = await nextStartEvidence(fakePage(), 'ns', undefined, { openSession: async () => false });
        expect(next.finished).toBeUndefined();
        expect(next.savedNew).toBeUndefined();
        expect(judged(next)).toMatchObject({ verdict: 'FAIL', went: false });
    });
});
