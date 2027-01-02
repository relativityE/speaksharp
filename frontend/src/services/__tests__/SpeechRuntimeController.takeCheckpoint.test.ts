// @vitest-environment jsdom
/**
 * J5.c: while a take RECORDS, the REAL controller writes its content-free checkpoint every 5 s (the numbers Stop would
 * save now), beside the billing heartbeat and stopped with it. Only with saving on (PO, Dec 7 22:59Z; Sam's opt-in
 * call), and once the server says saving is off nothing more is sent. Never before 5 s of take or meaningful words,
 * never once the take is no longer recording, at most one request in flight, no words in the checkpoint, logs or
 * telemetry, and a failed or offline checkpoint never fails or ends the take.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeechRuntimeController } from '../SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';
import { checkpointSession, heartbeatSession } from '../../lib/storage';
import { buildTakeCheckpoint, getMeasuringTake, setMeasuringTake } from '@/utils/takeCheckpoint';
import { usePracticePrivacyStore } from '@/services/practicePrivacy';
import { analyticsBuffer } from '../AnalyticsBuffer';
import logger from '../../lib/logger';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('../../lib/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 'take-1' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    checkpointSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/services/telemetry/fillerMeasurement', () => ({ emitFillerMeasurement: vi.fn() }));
vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({ auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'u' } } } }) } })),
}));

const SAID = 'so um today I want to talk about how our team plans the quarter';
const WORDS = /today|talk|team|plans|quarter|partial/i;
const savingOn = (on: boolean) => usePracticePrivacyStore.setState({
    ownerId: 'u', status: 'chosen', transcriptSave: on, aiCoaching: false, revision: 1,
});
type Priv = { startHeartbeat: (id: string, svc: unknown) => void; stopHeartbeat: () => void; state: string };

describe('J5.c: the live take\'s checkpoint', () => {
    let controller: SpeechRuntimeController;
    let engineState: string;
    let startedAt: number;
    const priv = () => controller as unknown as Priv;
    const svc = () => ({ getState: () => engineState, getStartTime: () => startedAt });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-07T21:00:00Z'));
        controller = SpeechRuntimeController.getInstance();
        useSessionStore.getState().resetSession();
        useSessionStore.getState().updateTranscript(SAID, 'and a partial never counted');
        engineState = 'RECORDING';
        startedAt = Date.now();
        savingOn(true);
        vi.clearAllMocks();
    });
    afterEach(() => { priv().stopHeartbeat(); vi.useRealTimers(); });

    it('every 5 s while RECORDING it sends what Stop would save now, from committed text only', async () => {
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(5_000);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(vi.mocked(checkpointSession).mock.calls.map((c) => c[0])).toEqual(['take-1', 'take-1']);
        const expected = buildTakeCheckpoint({ transcript: SAID, durationSeconds: 10, pauseMetrics: useSessionStore.getState().pauseMetrics });
        expect(vi.mocked(checkpointSession).mock.calls[1][1]).toEqual(expected);
        expect(JSON.stringify(vi.mocked(checkpointSession).mock.calls)).not.toMatch(/partial|quarter|today/);
        expect(vi.mocked(heartbeatSession)).toHaveBeenCalledWith('take-1', expect.any(Number)); // billing beat unchanged
    });

    it('speech kept from before the clock counts in the length, as it does at Stop', async () => {
        priv().startHeartbeat('take-1', { ...svc(), getTakeSeconds: (atMs: number) => (atMs - startedAt) / 1000 + 3 });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(vi.mocked(checkpointSession).mock.calls[0][1]).toEqual(
            buildTakeCheckpoint({ transcript: SAID, durationSeconds: 8, pauseMetrics: useSessionStore.getState().pauseMetrics }));
    });

    it('sends nothing when not RECORDING (starting, stopping, finalizing) or with no meaningful words yet', async () => {
        engineState = 'ENGINE_INITIALIZING';
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(5_000);
        engineState = 'STOPPING';
        await vi.advanceTimersByTimeAsync(5_000);
        engineState = 'RECORDING';
        useSessionStore.getState().updateTranscript('', 'only a partial so far');
        await vi.advanceTimersByTimeAsync(5_000);
        expect(checkpointSession).not.toHaveBeenCalled();
    });

    it('stops with the heartbeat: nothing more is sent once the take stops', async () => {
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(5_000);
        priv().stopHeartbeat();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(checkpointSession).toHaveBeenCalledTimes(1);
    });

    it('while it records, the take is this page\'s measuring take (never claimed by the reopened-page settle); not once it stops', () => {
        setMeasuringTake(null);
        priv().startHeartbeat('take-1', svc());
        expect(getMeasuringTake()).toBe('take-1');
        priv().startHeartbeat('take-2', svc()); // a new take replaces it
        expect(getMeasuringTake()).toBe('take-2');
        priv().stopHeartbeat();
        expect(getMeasuringTake()).toBeNull();
        setMeasuringTake('someone-else');
        priv().stopHeartbeat(); // clears only its own registration
        expect(getMeasuringTake()).toBe('someone-else');
        setMeasuringTake(null);
    });

    it('one request at a time, and a failing or hanging checkpoint never fails, ends or slows the take', async () => {
        let finish: (v: { success: boolean }) => void = () => undefined;
        vi.mocked(checkpointSession).mockImplementationOnce(() => new Promise((r) => { finish = r; }));
        vi.mocked(checkpointSession).mockRejectedValue(new Error('network'));
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(15_000);
        expect(checkpointSession).toHaveBeenCalledTimes(1); // the first is still in flight
        finish({ success: false });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(vi.mocked(checkpointSession).mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(priv().state).not.toBe('FAILED');
        expect(useSessionStore.getState().runtimeState).not.toBe('FAILED');
    });

    it('saving off (or no recorded choice): nothing is sent, and nothing at all once saving is turned off mid-take', async () => {
        usePracticePrivacyStore.setState({ ownerId: 'u', status: 'unknown', transcriptSave: false, aiCoaching: false, revision: null });
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(10_000);
        savingOn(false);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(checkpointSession).not.toHaveBeenCalled();
        savingOn(true);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(checkpointSession).toHaveBeenCalledTimes(1);
        savingOn(false);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(checkpointSession).toHaveBeenCalledTimes(1);
        expect(vi.mocked(heartbeatSession)).toHaveBeenCalled(); // billing is not consent-gated: it never was
    });

    it('once the server says saving is off for this take, nothing more is sent for it', async () => {
        vi.mocked(checkpointSession).mockResolvedValue({ success: false, error: 'saving_not_opted_in' });
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(30_000);
        expect(checkpointSession).toHaveBeenCalledTimes(1);
    });

    it('no words reach the checkpoint, the logs or telemetry, whatever the server answers', async () => {
        const pushed = vi.spyOn(analyticsBuffer, 'push');
        vi.mocked(checkpointSession)
            .mockResolvedValueOnce({ success: true })
            .mockResolvedValueOnce({ success: false, error: 'not_live_lease' })
            .mockResolvedValueOnce({ success: false, error: 'transport' })
            .mockRejectedValueOnce(new Error(`network: ${SAID}`));
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(20_000);
        expect(checkpointSession).toHaveBeenCalledTimes(4);
        const log = vi.mocked(logger);
        const logged = [log.info, log.warn, log.error, log.debug].flatMap((f) => f.mock.calls);
        const sent = vi.mocked(checkpointSession).mock.calls;
        expect(JSON.stringify(sent)).not.toMatch(WORDS);
        expect(JSON.stringify(logged)).not.toMatch(WORDS);
        expect(JSON.stringify(pushed.mock.calls)).not.toMatch(WORDS);
        expect(vi.mocked(log.debug).mock.calls.filter((c) => String(c[1]).includes('[J5.c]')))
            .toEqual([[{ code: 'not_live_lease' }, expect.any(String)], [{ code: 'transport' }, expect.any(String)]]);
        for (const [, checkpoint] of sent) {
            expect(Object.keys(checkpoint).sort()).toEqual(['clarity_score', 'duration_seconds', 'filler_counts', 'pause_metrics', 'total_words', 'wpm']);
        }
        pushed.mockRestore();
    });

    it('offline: every checkpoint fails in transport and the take records on, untouched', async () => {
        vi.mocked(checkpointSession).mockResolvedValue({ success: false, error: 'transport' });
        const said = useSessionStore.getState().transcript.transcript;
        priv().startHeartbeat('take-1', svc());
        await vi.advanceTimersByTimeAsync(60_000);
        expect(vi.mocked(checkpointSession).mock.calls.length).toBe(12); // kept trying, one at a time
        expect(priv().state).not.toBe('FAILED');
        expect(useSessionStore.getState().runtimeState).not.toBe('FAILED');
        expect(useSessionStore.getState().transcript.transcript).toBe(said);
    });
});
