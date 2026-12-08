// @vitest-environment jsdom
/**
 * J1.e / J9: after the server refuses recording access, the next Start must not open the microphone.
 *
 * Found by the post-teardown check: a paid lapse ended the take, the recorder returned to "Ready to record", and a
 * second Start was accepted. The engine opened the microphone and only the placeholder save was refused, showing the
 * raw "Usage limit exceeded: trial_expired". The cached usage answer still said "allowed", so nothing stopped a repeat.
 *
 * These drive the REAL controller (real transition, real Start gates), with the heartbeat fix applied underneath. Only
 * the service factory, storage and the server are stubbed, as in the heartbeat lifecycle file. "Opens the microphone"
 * is the engine's own `startTranscription`, and the factory handing out a service at all.
 *
 *   1. An immediate second Start, during the visible hold or after teardown, is refused before any engine is built.
 *   2. The status never shows the internal "Usage limit exceeded" text, on a heartbeat or a placeholder-save refusal.
 *   3. A take admitted during the trial (heartbeat succeeds on the free tier) still finishes and saves, and leaves no
 *      refusal behind.
 *   4. Renewed access (a usage answer fetched after the refusal that allows recording) lets Start open the engine
 *      again; a stale "allowed" from before the refusal does not.
 *
 * Without the change, cases 1, 2 and 4's "stale allow" fail. With it, all pass.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@/stores/useSessionStore';
import type { TranscriptionServiceOptions } from '@/services/transcription/TranscriptionService';
import { completeSession, heartbeatSession, saveSession } from '../../lib/storage';
import { __resetRecordingIntentForTests } from '../recordingIntent';
import { SpeechRuntimeController } from '../SpeechRuntimeController';
import { getTranscriptionService } from '@/services/transcription/TranscriptionService';
import {
    __resetAccessRefusalForTests, accessRefusalFor, clearAccessRefusalOnFreshAllow,
} from '../accessRefusal';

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


/** Records every status line the person could have seen, in order. */
const watchStatus = () => {
    const seen: string[] = [];
    const unsub = useSessionStore.subscribe((s) => {
        const st = s.sttStatus as { message?: string; detail?: string };
        const line = `${st?.message ?? ''} ${st?.detail ?? ''}`.trim();
        if (seen[seen.length - 1] !== line) seen.push(line);
    });
    return { seen, unsub };
};
const INTERNAL_WORDING = /usage|limit|allowance|used up|exceeded/i;

const paidLapse = { success: false, error: 'trial_expired' };

beforeEach(() => {
    __resetRecordingIntentForTests();
    __resetAccessRefusalForTests();
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setRuntimeState('READY');
    factory.queue.length = 0;
    factory.active = null;
    vi.mocked(getTranscriptionService).mockClear();
    vi.mocked(saveSession).mockReset()
        .mockResolvedValueOnce({ status: 'saved', session: { id: 'session-A' } } as never)
        .mockResolvedValueOnce({ status: 'saved', session: { id: 'session-B' } } as never);
    vi.mocked(completeSession).mockReset().mockResolvedValue({ success: true } as never);
    vi.mocked(heartbeatSession).mockReset();
});
afterEach(() => { vi.mocked(heartbeatSession).mockReset(); });

describe('after a paid lapse, the next Start cannot open the microphone', () => {
    it.each([
        ['during the visible hold', 0],
        ['after the teardown', 150],
    ])('a second Start %s is refused before any engine is built, and says access ended', async (_label, delay) => {
        vi.mocked(heartbeatSession).mockResolvedValue(paidLapse as never);
        const c = newController();
        const serviceA = recordingService('A');
        const serviceB = recordingService('B');
        factory.queue.push(serviceA, serviceB);

        await c.startRecording(POLICY, []);
        await settle();
        expect(accessRefusalFor('user-1'), 'the lapse was recorded before the second Start').not.toBeNull();
        if (delay) await wait(delay);
        const builds = vi.mocked(getTranscriptionService).mock.calls.length;

        await c.startRecording(POLICY, []).catch(() => undefined);
        await settle();

        expect(serviceB.startTranscription, "B's engine never started: the microphone stayed closed").not.toHaveBeenCalled();
        expect(vi.mocked(getTranscriptionService).mock.calls.length, 'no service was even built for B').toBe(builds);
        expect(c.state).not.toBe('RECORDING');
        expect(shown()).toMatch(/access (has )?ended/i);
        expect(shown()).not.toMatch(INTERNAL_WORDING);
        expect(vi.mocked(saveSession), 'no placeholder save was attempted for B').toHaveBeenCalledTimes(1);
    });

    it('the paid-lapse status never shows the internal usage wording, at any moment', async () => {
        vi.mocked(heartbeatSession).mockResolvedValue(paidLapse as never);
        const { seen, unsub } = watchStatus();
        const c = newController();
        factory.queue.push(recordingService('A'));
        await c.startRecording(POLICY, []);
        await wait(150);
        await settle();
        unsub();
        expect(seen.some((line) => /access (has )?ended/i.test(line))).toBe(true);
        expect(seen.filter((line) => INTERNAL_WORDING.test(line))).toEqual([]);
    });

    it('a placeholder save refused by the server says access ended, and the next Start opens no engine', async () => {
        vi.mocked(heartbeatSession).mockResolvedValue({ success: true } as never);
        vi.mocked(saveSession).mockReset()
            .mockResolvedValueOnce({ status: 'usage_exceeded', error: 'trial_expired' } as never);
        const { seen, unsub } = watchStatus();
        const c = newController();
        const serviceA = recordingService('A');
        const serviceB = recordingService('B');
        factory.queue.push(serviceA, serviceB);

        await c.startRecording(POLICY, []).catch(() => undefined);
        await settle();
        // The refused take ends inside the start, so read what the person was shown, not only the line now.
        expect(seen).toContain('Your access has ended. This recording was not saved.');

        await wait(150);
        await c.startRecording(POLICY, []).catch(() => undefined);
        await settle();
        unsub();

        expect(serviceB.startTranscription).not.toHaveBeenCalled();
        expect(seen.filter((line) => INTERNAL_WORDING.test(line))).toEqual([]);
    });
});

describe('access that is still valid, or renewed, is not blocked', () => {
    it('a take admitted during the trial keeps recording after expiry, finishes and saves, and leaves no refusal', async () => {
        vi.mocked(heartbeatSession).mockResolvedValue({
            success: true, subscription_status: 'free', at_cap: false, accepted_seconds: 1, final_status: 'active',
        } as never);
        const c = newController();
        const serviceA = recordingService('A');
        factory.queue.push(serviceA);

        await c.startRecording(POLICY, []);
        await wait(100);
        await settle();
        expect(c.state, 'still recording after several free-tier beats').toBe('RECORDING');

        await c.stopRecording();
        await settle();

        expect(vi.mocked(completeSession), 'the take completed its save').toHaveBeenCalledWith(
            'session-A', expect.objectContaining({ status: 'completed' }));
        expect(accessRefusalFor('user-1')).toBeNull();
        expect(shown()).not.toMatch(/access (has )?ended|not saved/i);
    });

    it('renewed access: a usage answer fetched after the refusal that allows recording lets Start open the engine', async () => {
        vi.mocked(heartbeatSession).mockResolvedValueOnce(paidLapse as never).mockResolvedValue({ success: true } as never);
        const c = newController();
        const serviceA = recordingService('A');
        const serviceB = recordingService('B');
        factory.queue.push(serviceA, serviceB);

        await c.startRecording(POLICY, []);
        await wait(150);
        await settle();
        const refusal = accessRefusalFor('user-1');
        expect(refusal, 'the lapse was recorded for this account').not.toBeNull();

        // A stale "allowed" (fetched before the refusal) does not reopen Start.
        expect(clearAccessRefusalOnFreshAllow('user-1', { can_start: true }, null)).toBe(false);
        await c.startRecording(POLICY, []).catch(() => undefined);
        await settle();
        expect(serviceB.startTranscription).not.toHaveBeenCalled();

        // A fresh "allowed" (payment confirmed) does.
        expect(clearAccessRefusalOnFreshAllow('user-1', { can_start: true }, refusal)).toBe(true);
        await wait(150);
        await c.startRecording(POLICY, []);
        await settle();
        expect(serviceB.startTranscription, 'renewed access opens the engine again').toHaveBeenCalledTimes(1);
        expect(c.state).toBe('RECORDING');
    });
});
