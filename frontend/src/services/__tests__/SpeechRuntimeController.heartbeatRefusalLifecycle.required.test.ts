// @vitest-environment jsdom
/**
 * J4, J5.b and J6: what a refused heartbeat does to the REAL controller lifecycle.
 *
 * heartbeatLeaseContract.required.test.ts proves the refusal reaches `transition('FAILED')`, but it observes a mocked
 * transition, so it cannot show the two things the person depends on:
 *
 *   1. The old engine actually stops. A refused take must leave RECORDING, stop beating, and have its service destroyed
 *      (the microphone and worker released), not keep capturing words that can never be saved.
 *   2. A refusal that belongs to an older take cannot reach a newer one. When take A's heartbeat is still in flight as
 *      the person stops A and starts B, A's late refusal must not fail B, destroy B's engine, or replace B's status line
 *      with A's "access ended" message.
 *
 * These drive the real controller: Start → heartbeat → refusal → visible hold → teardown, and Start A → Stop A →
 * Start B → A's late answer. Only the service factory, storage and the server are stubbed. The factory keeps
 * SessionManager's contract (reuse the cached service until it is destroyed), as in failedStopServiceReuse.test.ts.
 * The Progress start gate is opened, because A's Progress is not evaluated here and would otherwise hold B.
 * The heartbeat period and the visible hold are shortened on the instance so the real timers run quickly.
 *
 * Case 1 fails on main (the loop ignores a resolved refusal, so the take keeps recording and beating) and passes with
 * the heartbeat fix. Case 2 is the ownership guard for that fix: it passes on main because main ignores the answer
 * altogether, and it must keep passing once the fix acts on refusals. Each case has a positive control.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@/stores/useSessionStore';
import type { TranscriptionServiceOptions } from '@/services/transcription/TranscriptionService';
import { completeSession, heartbeatSession, saveSession } from '../../lib/storage';
import { __resetRecordingIntentForTests } from '../recordingIntent';
import { SpeechRuntimeController } from '../SpeechRuntimeController';
import { __resetAccessRefusalForTests } from '../accessRefusal';

type FakeService = {
    isServiceDestroyed: () => boolean;
    updateCallbacks: (callbacks: Partial<TranscriptionServiceOptions>) => void;
};

const factory = vi.hoisted(() => ({
    queue: [] as FakeService[],
    active: null as FakeService | null,
}));

vi.mock('@/services/transcription/TranscriptionService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/services/transcription/TranscriptionService')>();
    return {
        ...actual,
        getTranscriptionService: vi.fn((callbacks: Partial<TranscriptionServiceOptions>) => {
            if (factory.active && !factory.active.isServiceDestroyed()) {
                factory.active.updateCallbacks(callbacks);
                return factory.active;
            }
            const next = factory.queue.shift();
            if (!next) throw new Error('test harness: no service queued for this take');
            next.updateCallbacks(callbacks);
            factory.active = next;
            return next;
        }),
    };
});
vi.mock('../../lib/logger', () => ({
    default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn(),
    heartbeatSession: vi.fn(),
    completeSession: vi.fn(),
    updateSession: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/services/objective/finalizeObjectiveSessionOnSave', () => ({
    finalizeObjectiveSessionOnSave: vi.fn().mockResolvedValue({ ok: true, coverage: [] }),
}));
// Recording Progress for A's saved take is not the subject here, and its evaluation is not stubbed, so A's save
// leaves Progress owed and the real start gate would hold B. Opening that one gate lets B start; everything else is real.
vi.mock('@/services/progress/progressStartGate', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/services/progress/progressStartGate')>();
    return { ...actual, evaluateStartGate: vi.fn(() => ({ allowed: true })) };
});
vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } }) },
        functions: { invoke: vi.fn().mockResolvedValue({ data: null, error: null }) },
    })),
}));

type PrivateController = {
    state: string;
    acceptedAttempt: { recordingId: string; service: unknown } | null;
    HEARTBEAT_PERIOD_MS: number;
    VISIBLE_HOLD_DURATION_MS: number;
    startRecording: (policy: unknown, words: string[]) => Promise<unknown>;
    stopRecording: () => Promise<unknown>;
};

const POLICY = {
    allowNative: false, allowCloud: false, allowPrivate: true,
    preferredMode: 'private', allowFallback: false, executionIntent: 'test',
};

/** A live recording service, terminal only once `destroy()` has resolved. */
const recordingService = (name: string) => {
    const svc = {
        name,
        destroyed: false,
        live: {} as Partial<TranscriptionServiceOptions>,
        isServiceDestroyed: vi.fn(() => svc.destroyed),
        warmUp: vi.fn().mockResolvedValue(undefined),
        getMode: vi.fn().mockReturnValue('private'),
        getStrategy: vi.fn().mockReturnValue(null),
        getState: vi.fn(() => (svc.destroyed ? 'TERMINATED' : 'RECORDING')),
        getMetadata: vi.fn().mockReturnValue({
            engineVersion: 'test-engine', modelName: 'test-model', deviceType: 'browser',
        }),
        startTranscription: vi.fn().mockResolvedValue(undefined),
        getStartTime: vi.fn().mockReturnValue(Date.now() - 6_000),
        stopTranscription: vi.fn().mockResolvedValue({
            success: true, transcript: `${name} take words.`, stats: { total_words: 3, accuracy: 1 },
        }),
        destroy: vi.fn(async () => { await Promise.resolve(); svc.destroyed = true; }),
        setSessionId: vi.fn(),
        updateCallbacks: vi.fn((callbacks: Partial<TranscriptionServiceOptions>) => { svc.live = callbacks; }),
        fsm: { is: vi.fn((state: string) => state === 'RECORDING' && !svc.destroyed) },
    };
    return svc;
};

const newController = () => {
    const Controller = SpeechRuntimeController as unknown as new () => SpeechRuntimeController;
    const c = new Controller() as unknown as PrivateController;
    c.state = 'READY';
    c.HEARTBEAT_PERIOD_MS = 20;
    c.VISIBLE_HOLD_DURATION_MS = 40;
    return c;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};
/** What the person reads in the recorder's status line. */
const shown = () => {
    const { message, detail } = useSessionStore.getState().sttStatus as { message?: string; detail?: string };
    return `${message ?? ''} ${detail ?? ''}`;
};
const beatsFor = (sessionId: string) =>
    vi.mocked(heartbeatSession).mock.calls.filter((call) => call[0] === sessionId).length;

const REFUSALS = [
    ['a fenced take (session_not_active)', { success: false, error: 'session_not_active' }],
    ['a take that is not the caller\'s (session_not_found)', { success: false, error: 'session_not_found' }],
    ['a paid lapse (trial_expired)', { success: false, error: 'trial_expired' }],
] as const;

beforeEach(() => {
    __resetRecordingIntentForTests();
    // A paid-lapse case records the account's refusal for the page's life; each case starts on a fresh page.
    __resetAccessRefusalForTests();
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setRuntimeState('READY');
    factory.queue.length = 0;
    factory.active = null;
    vi.mocked(saveSession).mockReset()
        .mockResolvedValueOnce({ status: 'saved', session: { id: 'session-A' } } as never)
        .mockResolvedValueOnce({ status: 'saved', session: { id: 'session-B' } } as never);
    vi.mocked(completeSession).mockReset().mockResolvedValue({ success: true } as never);
    vi.mocked(heartbeatSession).mockReset();
});
afterEach(() => { vi.mocked(heartbeatSession).mockReset(); });

describe('a refused heartbeat stops the take\'s own engine', () => {
    it.each(REFUSALS)('%s leaves RECORDING, stops beating and destroys the old engine', async (_label, refusal) => {
        vi.mocked(heartbeatSession).mockResolvedValue(refusal as never);
        const c = newController();
        const serviceA = recordingService('A');
        factory.queue.push(serviceA);

        await c.startRecording(POLICY, []);
        expect(c.acceptedAttempt?.service, 'A was admitted on its own service').toBe(serviceA);

        // The first beat is immediate; then the visible hold elapses and the teardown runs.
        await wait(150);
        await settle();

        expect(c.state, 'the refused take is no longer recording').not.toBe('RECORDING');
        expect(serviceA.destroy, 'the old engine was destroyed, releasing the microphone').toHaveBeenCalled();
        expect(beatsFor('session-A'), 'the refused take stopped beating at the first refusal').toBe(1);
    });

    it('control: a take whose heartbeat succeeds keeps recording on its engine', async () => {
        vi.mocked(heartbeatSession).mockResolvedValue({ success: true } as never);
        const c = newController();
        const serviceA = recordingService('A');
        factory.queue.push(serviceA);

        await c.startRecording(POLICY, []);
        await wait(150);
        await settle();

        expect(c.state).toBe('RECORDING');
        expect(serviceA.destroy).not.toHaveBeenCalled();
        expect(beatsFor('session-A')).toBeGreaterThan(1);
    });
});

describe('a late refusal from an older take cannot reach the newer take', () => {
    it.each(REFUSALS)('%s for take A, answered after B started, neither fails B nor relabels it', async (_label, refusal) => {
        let answerA: (value: unknown) => void = () => undefined;
        const heldA = new Promise((resolve) => { answerA = resolve; });
        vi.mocked(heartbeatSession).mockImplementation(((sessionId: string) =>
            sessionId === 'session-A' ? heldA : Promise.resolve({ success: true })) as never);

        const c = newController();
        const serviceA = recordingService('A');
        const serviceB = recordingService('B');
        factory.queue.push(serviceA, serviceB);

        await c.startRecording(POLICY, []);
        await settle();
        expect(beatsFor('session-A'), "A's first beat is in flight").toBe(1);

        await c.stopRecording();
        await settle();
        expect(serviceA.destroy, "A's normal stop retired its engine").toHaveBeenCalled();

        await c.startRecording(POLICY, []);
        await settle();
        expect(c.acceptedAttempt?.service, 'B runs on its own service').toBe(serviceB);
        expect(c.state).toBe('RECORDING');
        const statusB = shown();

        // A's heartbeat finally answers with a refusal.
        answerA(refusal);
        await wait(150);
        await settle();

        expect(c.state, "A's refusal did not fail B").toBe('RECORDING');
        expect(serviceB.destroy, "A's refusal did not stop B's engine").not.toHaveBeenCalled();
        expect(shown(), "B's status line is still B's").toBe(statusB);
        expect(shown()).not.toMatch(/access (has )?ended|not saved|wasn't saved/i);
        // Positive control: B's own heartbeat is still running.
        expect(beatsFor('session-B')).toBeGreaterThan(1);
    });
});
