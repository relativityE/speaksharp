// @vitest-environment jsdom
/**
 * J4, J5.b and J6: the heartbeat contract as decided, written fail-first for the product fix.
 *
 * The rule: keep the three-failure safeguard. A definitive lease refusal (the take was fenced or is not the caller's)
 * ends the take truthfully at once. A transient failure (no network) counts toward the existing limit, and the take
 * fails as `heartbeat_failure` on the third in a row. An actual success resets the count.
 *
 * Trial expiry (Sam's ruling): the server's own heartbeat verdict decides, never a client clock or the subscription
 * tier. A take admitted during the trial gets a successful heartbeat after expiry (it reports the free tier) and must
 * keep recording, then finish and save. A paid account that lapses mid-take gets a refused heartbeat
 * (`trial_expired`), and its save is refused too, so the take is unsavable: it stops at the first refusal. Internally it
 * fails as `usage_exceeded` and keeps the server's `trial_expired` reason. The person is told their access ended and
 * the take wasn't saved, never that they used up an allowance. Nothing reports success. The message is read from the
 * session store, so the fix publishes it on the heartbeat path beside the transition, as the stop path does.
 *
 * The server side of both is tested in tests/db/j1e-take-crosses-trial-expiry-1900 ("the ordinary take started in
 * trial keeps billing, then completes with its words after expiry"; "a paid account that lapses mid-take is refused at
 * heartbeat and at save"). The answers stubbed below are those tests' shapes.
 *
 * Today the real `heartbeatSession()` resolves `{ success: false }` for both kinds and drops the server's reason, and
 * the recording loop counts only rejections, so every case below except the reset control fails on main. That is
 * intended: this file is the regression for the product fix and belongs with it, not with a test-only change.
 *
 * Same seams as heartbeatSessionContract.test.ts: the real wrapper and the real `@supabase/supabase-js` client over a
 * stubbed `fetch` (no network), and the real heartbeat loop with only the state machine's transition observed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const holder = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: () => {
        if (!holder.client) throw new Error('heartbeat contract: no client bound for this call');
        return holder.client;
    },
}));
vi.mock('@/lib/logger', () => ({
    default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { heartbeatSession } from '@/lib/storage';
import { SpeechRuntimeController } from '@/services/SpeechRuntimeController';
import { recordingFailureCode } from '@/services/recordingFailureCode';
import { useSessionStore } from '@/stores/useSessionStore';

type Answer = () => Promise<Response>;
let beats = 0;
const bind = (answers: Answer[] | Answer) => {
    const next = (i: number) => (Array.isArray(answers) ? answers[Math.min(i, answers.length - 1)] : answers);
    holder.client = createClient('http://heartbeat-contract.invalid', 'anon-key', {
        global: { fetch: (async () => next(beats++)()) as typeof fetch },
        auth: { persistSession: false, autoRefreshToken: false },
    });
};
const json = (body: unknown, status = 200): Answer => async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const offline: Answer = async () => { throw new TypeError('Failed to fetch'); };
const ok = json({ success: true, final_status: 'active' });
const fenced = json({ success: false, error: 'session_not_active', final_status: 'completed' });
const notMine = json({ success: false, error: 'session_not_found' });
/** heartbeat_session for a paid account that lapsed mid-take: refused, and the save will be refused too. */
const paidLapse = json({ success: false, error: 'trial_expired', subscription_status: 'free' });
/** heartbeat_session for a take admitted during the trial, after expiry: billed and accepted, on the free tier. */
const admittedAfterExpiry = json({
    success: true, subscription_status: 'free', at_cap: false, accepted_seconds: 1, final_status: 'active',
});

type HeartbeatLoop = {
    startHeartbeat: (sessionId: string, service: { getState: () => string }) => void;
    stopHeartbeat: () => void;
};
const loop = () => {
    const c = Object.create(SpeechRuntimeController.prototype) as HeartbeatLoop & Record<string, unknown>;
    c.heartbeatVersion = 0;
    c.heartbeatInterval = null;
    c.HEARTBEAT_PERIOD_MS = 1_000;
    c.MAX_HEARTBEAT_FAILURES = 3;
    const transition = vi.fn(async (_state: string, _error?: unknown) => undefined);
    c.transition = transition;
    const failures = () => transition.mock.calls.filter((call) => call[0] === 'FAILED');
    return { c, failures };
};
const recording = { getState: () => 'RECORDING' };

beforeEach(() => {
    beats = 0;
    holder.client = null;
    useSessionStore.getState().setSTTStatus({ type: 'idle', message: 'Ready to record' });
});
/** What the person reads in the recorder's status line. */
const shown = () => {
    const { message, detail } = useSessionStore.getState().sttStatus as { message?: string; detail?: string };
    return `${message ?? ''} ${detail ?? ''}`;
};

describe('heartbeatSession keeps the server\'s refusal reason', () => {
    it.each([
        ['a fenced or closed take', fenced, 'session_not_active'],
        ['a take that is not the caller\'s', notMine, 'session_not_found'],
        ['a paid lapse (usage refusal)', paidLapse, 'trial_expired'],
    ])('%s resolves as a failure that names the reason', async (_label, answer, reason) => {
        bind(answer);
        const result = await heartbeatSession('take-1', 30);
        expect(result.success).toBe(false);
        expect(result.error).toBe(reason);
    });
});

describe('the recording loop honours the result it is given', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it.each([
        ['a fenced or closed take', fenced],
        ['a take that is not the caller\'s', notMine],
    ])('%s ends the take at the first refused beat and stops beating', async (_label, answer) => {
        bind(answer);
        const { c, failures } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(failures()).toHaveLength(1);
        expect(beats).toBe(1);
    });

    it('three transient failures in a row fail the take once, as heartbeat_failure', async () => {
        bind(offline);
        const { c, failures } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(failures()).toHaveLength(1);
        expect(recordingFailureCode(failures()[0][1])).toBe('heartbeat_failure');
        expect(beats).toBe(3);
    });

    it('two transient failures do not end the take', async () => {
        bind([offline, offline, ok]);
        const { c, failures } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(failures()).toHaveLength(0);
    });

    it('a paid lapse mid-take stops the take at the first refusal, as a usage refusal, never as success', async () => {
        bind(paidLapse);
        const { c, failures } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(failures()).toHaveLength(1);
        expect(recordingFailureCode(failures()[0][1])).toBe('usage_exceeded');
        expect(String((failures()[0][1] as Error).message)).toContain('trial_expired');
        expect(beats).toBe(1);
    });

    it('a paid lapse tells the person their access ended and the take was not saved, not that they used up an allowance', async () => {
        bind(paidLapse);
        const { c } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(shown()).toMatch(/access (has )?ended/i);
        expect(shown()).toMatch(/(was not|wasn't) saved/i);
        expect(shown()).not.toMatch(/allowance|usage|limit|used up|minutes left/i);
        expect(shown()).not.toMatch(/your (session|take|recording) was saved/i);
    });

    it('a take admitted during the trial keeps recording after expiry: its heartbeat succeeds on the free tier', async () => {
        bind(admittedAfterExpiry);
        const { c, failures } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(failures()).toHaveLength(0);
        expect(beats).toBeGreaterThanOrEqual(6);
        expect(shown()).not.toMatch(/access (has )?ended|not saved|wasn't saved/i);
    });

    it('control: a success between failures resets the count', async () => {
        bind([offline, offline, ok, offline, offline, ok]);
        const { c, failures } = loop();
        c.startHeartbeat('take-1', recording);
        for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(1_000);
        c.stopHeartbeat();
        expect(failures()).toHaveLength(0);
        expect(beats).toBeGreaterThanOrEqual(6);
    });
});
