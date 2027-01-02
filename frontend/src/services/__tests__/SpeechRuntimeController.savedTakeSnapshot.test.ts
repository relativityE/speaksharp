// @vitest-environment jsdom
/**
 * #2/#8/#17 (A6, Dec 23) — THE REVIEW AND THE RECEIPT SHOW WHAT THE ROW HOLDS.
 *
 * PO's take: the review and `session_saved` read the page's LIVE numbers (135 words, 92 WPM) while the row persisted the
 * finalized take (121 words, 81 WPM). The controller now publishes the acknowledged save's own numbers, content-free, at
 * the owned seam where the save is acknowledged (first pass or Retry Save), from the exact values sent to the server, so
 * a consumer never has to read live counters. A failed or unconfirmed save publishes nothing.
 *
 * Harness: the #1429 C1 batch-engine harness (as SpeechRuntimeController.fillerAfterFinalize); only the persistence
 * boundary is mocked.
 */
import type { NewFillerMark } from '@/contracts/fillerMethod';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SpeechRuntimeController } from '../SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';
import { ITranscriptionService } from '../../hooks/useSpeechRecognition/useTranscriptionService';
import { completeSession } from '../../lib/storage';
import { countFillerWords, ownWordCounts } from '../../utils/fillerWordUtils';
import { authEpoch, setCurrentLogin } from '../loginSessionLog';
import { clearSessionRecoveryDraft, getSessionRecoveryDraft, saveSessionRecoveryDraft } from '../sessionRecoveryDraft';

vi.mock('../transcription/engines/transformersV2WasmAssets', () => {
    const prefix = '/test-private-v2/';
    const files = ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm'];
    return {
        TRANSFORMERS_V2_WASM_PATH_PREFIX: prefix,
        TRANSFORMERS_V2_WASM_ASSET_URLS: Object.fromEntries(files.map(file => [file, prefix + file])),
    };
});
vi.mock('../../lib/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 'test-sess' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({ auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'test-user' } } } }) } })),
}));

const BEFORE_STOP = 'So um I want to make um three points um about the rollout plan';
// The final decode adds words the live view never showed: the 135 → 121 class of mismatch, in the other direction.
const DECODED_DURING_FINALIZING = 'and that is why we should start the pilot next week with one team';

type Row = { duration?: number; metrics?: { totalWords?: number; wpm?: number; clarityScore?: number; fillerCounts?: Record<string, number>; pauseMetrics?: Record<string, number> } };

describe('A6 — the acknowledged save publishes its own numbers', () => {
    let controller: SpeechRuntimeController;
    const spoke = (speechSpanSeconds: number, speechStartSeconds = 0) => useSessionStore.setState((s) => ({ pauseMetrics: { ...s.pauseMetrics, speechSpanSeconds, speechStartSeconds } }));
    const lastRow = (): Row => {
        const calls = vi.mocked(completeSession).mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        return calls[calls.length - 1][1] as Row;
    };
    const engine = (trailing: string | null, counted?: string | null, wholeTake = false, mark: NewFillerMark = 2): ITranscriptionService => ({
        getMode: vi.fn().mockReturnValue('private'),
        getStartTime: vi.fn().mockReturnValue(Date.now() - 30_000),
        stopTranscription: vi.fn(async () => {
            if (trailing !== null) {
                (controller as unknown as { handleTranscriptUpdate: (u: unknown) => void })
                    .handleTranscriptUpdate({ transcript: { final: trailing, partial: '', ...(wholeTake ? { replacesRollingTranscript: true } : {}) } });
            }
            return { transcript: '', stats: { accuracy: 0.95, total_words: 20, filler_words: {} }, countedTranscript: typeof counted === 'string' ? { text: counted, mark } : counted };
        }),
        destroy: vi.fn().mockResolvedValue(undefined),
        isServiceDestroyed: () => false,
        getState: vi.fn().mockReturnValue('RECORDING'),
        subscribe: vi.fn(() => vi.fn()),
        fsm: { is: vi.fn().mockReturnValue(false) },
    } as unknown as ITranscriptionService);

    beforeEach(() => {
        localStorage.clear();
        controller = SpeechRuntimeController.getInstance();
        const c = controller as unknown as Record<string, unknown>;
        c.state = 'RECORDING';
        c.initialized = true;
        c.isEngineReady = true;
        c.isEmissionsSafe = true;
        c.sessionId = 'test-sess';
        c.pendingFullSaveRetry = null;
        c.pendingAttributionRetry = null;
        useSessionStore.getState().resetSession();
        useSessionStore.getState().setRuntimeState('RECORDING');
        useSessionStore.getState().updateTranscript(BEFORE_STOP, '');
        useSessionStore.getState().updateFillerData(countFillerWords(BEFORE_STOP));
        vi.clearAllMocks();
        setCurrentLogin('test-user', 1);
    });
    afterEach(() => {
        const c = controller as unknown as { service: unknown; capturedUserId: string | null };
        c.service = null;
        c.capturedUserId = null;
        setCurrentLogin(null, null);
    });

    it('RED: a confirmed first-pass save publishes exactly the numbers the row was sent, bound to its session', async () => {
        (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING);
        spoke(28);
        await controller.stopRecording();
        const row = lastRow();
        const snap = useSessionStore.getState().savedTakeSnapshot;
        expect(snap, 'an acknowledged save publishes its numbers').not.toBeNull();
        expect(snap).toMatchObject({ sessionId: 'test-sess', ownerId: 'test-user' });
        expect(snap?.metrics).toMatchObject({
            durationSeconds: row.duration,
            wordCount: row.metrics?.totalWords,
            wpm: row.metrics?.wpm, // the canonical value sent to the server, not recomputed from the rounded duration
            clarityScore: row.metrics?.clarityScore,
            fillerEvidenceKind: 'observed',
        });
        expect(snap?.metrics.pauseMetrics, 'only measured pauses; none are invented').toEqual(row.metrics?.pauseMetrics);
        expect(snap?.metrics.fillerCount, 'the headline the user sees: 3 um').toBe(3);
        expect(snap?.metrics.fillerCounts, 'the per-word map the row was sent').toEqual(row.metrics?.fillerCounts);
        expect(Object.isFrozen(snap?.metrics.fillerCounts)).toBe(true);
    });

    it('RED (criterion 6): pace is saved over the speech, the length over the whole take, and the saved numbers say so', async () => {
        (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING);
        spoke(20, 6);
        await controller.stopRecording();
        const row = lastRow();
        expect(row.duration).toBe(30);
        expect(row.metrics?.wpm).toBe(Math.round((row.metrics!.totalWords! / 20) * 60));
        expect(row.metrics?.pauseMetrics).toMatchObject({ speechSpanSeconds: 20 });
        expect(row.metrics?.pauseMetrics).not.toHaveProperty('speechStartSeconds');
        expect(useSessionStore.getState().savedTakeSnapshot?.metrics.wpm).toBe(row.metrics?.wpm);
    });
    it('a take whose speech was not measured saves no pace, and its review works none out', async () => {
        (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING);
        await controller.stopRecording();
        expect(lastRow().metrics).not.toHaveProperty('wpm');
        expect(lastRow().metrics?.totalWords).toBeGreaterThan(0);
        expect(useSessionStore.getState().savedTakeSnapshot?.metrics.wpm).toBeNull();
    });

    describe('#1818: the save says how its fillers were found', () => {
        const saved = async (counted?: string | null, wholeTake = true, mark: NewFillerMark = 2) => {
            (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING, counted, wholeTake, mark);
            await controller.stopRecording();
            return lastRow().metrics?.pauseMetrics;
        };
        it.each([2, 3, 4, 5] as const)('marks the take whose saved text was counted way %i', async (mark) => {
            expect(await saved(DECODED_DURING_FINALIZING, true, mark)).toMatchObject({ fillerPass: mark });
        });
        it.each([['a plain decode', null], ['an engine without the pass', undefined], ['a pass whose text is not the one saved', 'um some other decode']])('no mark for %s', async (_name, text) => {
            expect(await saved(text)).not.toHaveProperty('fillerPass');
        });
        it('no mark when the saved text is longer live text that only contains what the pass produced', async () => {
            expect(await saved(DECODED_DURING_FINALIZING, false)).not.toHaveProperty('fillerPass');
        });
        it('a failed save keeps the mark through Retry Save', async () => {
            vi.mocked(completeSession).mockResolvedValueOnce({ success: false, completionNotSent: true } as never);
            (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING, DECODED_DURING_FINALIZING, true);
            await controller.stopRecording().catch(() => undefined);
            const c = controller as unknown as { retryRecordingSave: () => Promise<boolean>; attestSessionEngine: unknown; completeProgressForRecording: unknown };
            c.attestSessionEngine = vi.fn(async () => ({ attributed: true }));
            c.completeProgressForRecording = vi.fn(async () => {});
            vi.mocked(completeSession).mockResolvedValueOnce({ success: true } as never);
            expect(await c.retryRecordingSave()).toBe(true);
            expect(lastRow().metrics?.pauseMetrics).toMatchObject({ fillerPass: 2 });
        });
    });

    it('keeps the person\'s own tracked words for this review only: in the snapshot, never in the saved row', async () => {
        useSessionStore.getState().updateFillerData(countFillerWords(BEFORE_STOP, ['rollout']));
        (controller as unknown as { service: unknown }).service = engine(null);
        (controller as unknown as { userWords: string[] }).userWords = ['rollout'];
        try { await controller.stopRecording(); } finally { (controller as unknown as { userWords: string[] }).userWords = []; }
        const snap = useSessionStore.getState().savedTakeSnapshot;
        expect(snap?.metrics.ownWordCounts).toEqual({ rollout: 1 });
        expect(Object.isFrozen(snap?.metrics.ownWordCounts)).toBe(true);
        expect(snap?.metrics.fillerCount, 'they are not fillers').toBe(3);
        expect(lastRow().metrics?.fillerCounts, 'the saved map holds only the approved keys').not.toHaveProperty('rollout');
    });

    it('a word the person chose is theirs even when the app also tracks it; an unchosen marker and a counted filler are not', () => {
        const counts = countFillerWords('um literally so um basically', ['literally']);
        expect(ownWordCounts(counts, ['literally'])).toEqual({ literally: 1 });
        expect(ownWordCounts(counts, []), 'nothing chosen').not.toHaveProperty('basically');
        expect(ownWordCounts(countFillerWords('um um', ['um']), ['um']), 'um is already in the filler count').toEqual({});
    });

    describe('the stop hands its caller the exact take it saved', () => {
        const stopWith = async (trailing: string | null) => {
            (controller as unknown as { service: unknown }).service = engine(trailing);
            const onTakeSaved = vi.fn();
            await controller.stopRecording({ onTakeSaved }).catch(() => undefined);
            return onTakeSaved;
        };
        it('RED: once, frozen, with the same id, owner and numbers the review is given', async () => {
            const onTakeSaved = await stopWith(DECODED_DURING_FINALIZING);
            expect(onTakeSaved).toHaveBeenCalledTimes(1);
            const handed = onTakeSaved.mock.calls[0][0];
            expect(handed).toEqual(useSessionStore.getState().savedTakeSnapshot);
            expect(handed).toMatchObject({ sessionId: 'test-sess', ownerId: 'test-user', metrics: { wordCount: lastRow().metrics?.totalWords } });
            expect(Object.isFrozen(handed) && Object.isFrozen(handed.metrics), 'a later take cannot rewrite it').toBe(true);
        });
        it('NC: nothing for a save that did not land', async () => {
            vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
            expect(await stopWith(null)).not.toHaveBeenCalled();
        });
        it('NC: nothing when someone else signed in while the save was awaited', async () => {
            vi.mocked(completeSession).mockImplementationOnce(async () => { setCurrentLogin('someone-else', 2); return { success: true } as never; });
            expect(await stopWith(null)).not.toHaveBeenCalled();
        });
        it('NC: nothing when the same person signed out and back in while the save was awaited; that login has its own takes', async () => {
            vi.mocked(completeSession).mockImplementationOnce(async () => {
                setCurrentLogin(null, null);
                setCurrentLogin('test-user', 2);
                return { success: true } as never;
            });
            expect(await stopWith(null)).not.toHaveBeenCalled();
            expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
        });
        it('control: the same login applied again (a token refresh) keeps the take\'s numbers', async () => {
            vi.mocked(completeSession).mockImplementationOnce(async () => { setCurrentLogin('test-user', 1); return { success: true } as never; });
            expect(await stopWith(null)).toHaveBeenCalledTimes(1);
        });
        it('NC: nothing when the lifecycle moved on while the save was awaited, so the stop no longer owns the page', async () => {
            vi.mocked(completeSession).mockImplementationOnce(async () => {
                (controller as unknown as { lifecycleVersion: number }).lifecycleVersion += 1;
                return { success: true } as never;
            });
            expect(await stopWith(null)).not.toHaveBeenCalled();
        });
        it('control: a caller that throws does not change a successful save', async () => {
            (controller as unknown as { service: unknown }).service = engine(null);
            await controller.stopRecording({ onTakeSaved: () => { throw new Error('caller'); } });
            expect(useSessionStore.getState().sessionSaved).toBe(true);
            expect(useSessionStore.getState().savedTakeSnapshot).not.toBeNull();
        });
    });

    const ZERO_PAUSES = { totalPauses: 0, averagePauseDuration: 0, longestPause: 0, pausesPerMinute: 0, silencePercentage: 0, transitionPauses: 0, extendedPauses: 0 };
    const savedWith = async (publish: () => void) => {
        (controller as unknown as { service: unknown }).service = engine(null);
        publish();
        await controller.stopRecording();
        return { snap: useSessionStore.getState().savedTakeSnapshot, row: lastRow() };
    };

    it('RED (A6 witness): zeros measured in THIS take are measured; the same zeros without its detector are unavailable', async () => {
        const store = useSessionStore.getState();
        const measured = await savedWith(() => store.setPauseMetrics(ZERO_PAUSES, store.pauseTake));
        expect(measured.snap?.metrics).toMatchObject({ pauseEvidence: 'measured', pauseMetrics: ZERO_PAUSES });
        expect(measured.row.metrics?.pauseMetrics, 'the row says its zeros were measured').toEqual({ ...ZERO_PAUSES, pausesMeasured: 1 });
        expect(Object.keys(measured.row.metrics ?? {}), 'nothing new is saved').not.toContain('pauseEvidence');
    });

    it('a take waiting for its save to be retried keeps the measured mark, and no other new key', () => {
        const kept = (pauseMetrics: object) => {
            saveSessionRecoveryDraft({ sessionId: 's-zero', userId: 'user-1', recoveryState: 'finalized_pending_save', durationSeconds: 60, mode: 'private',
                metrics: { totalWords: 120, pauseMetrics: pauseMetrics as Record<string, number> } });
            return getSessionRecoveryDraft()?.metrics?.pauseMetrics;
        };
        expect(kept({ ...ZERO_PAUSES, pausesMeasured: 1 })).toEqual({ ...ZERO_PAUSES, pausesMeasured: 1 });
        expect(kept({ ...ZERO_PAUSES, pausesMeasured: 2 })).toBeUndefined();
        clearSessionRecoveryDraft();
    });

    it('A6 witness: default zeros, never measured, are saved as before but shown as unavailable', async () => {
        const { snap, row } = await savedWith(() => useSessionStore.getState().setPauseMetrics(ZERO_PAUSES));
        expect(snap?.metrics.pauseEvidence).toBe('unavailable');
        expect(row.metrics?.pauseMetrics).toEqual(ZERO_PAUSES);
    });

    it('A6 witness: a late value from an earlier take neither replaces this take\'s pauses nor vouches for them', async () => {
        const earlier = useSessionStore.getState().pauseTake;
        const { snap } = await savedWith(() => {
            useSessionStore.getState().beginPauseTake();
            useSessionStore.getState().setPauseMetrics({ ...ZERO_PAUSES, totalPauses: 9, longestPause: 4 }, earlier);
        });
        expect(snap?.metrics).toMatchObject({ pauseEvidence: 'unavailable', pauseMetrics: ZERO_PAUSES });
    });

    it('RED: a final decode that changes the words is reflected (saved = shown), never the live count at Stop', async () => {
        const liveWords = BEFORE_STOP.split(/\s+/).length;
        (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING);
        await controller.stopRecording();
        const snap = useSessionStore.getState().savedTakeSnapshot;
        expect(snap?.metrics.wordCount).toBe(lastRow().metrics?.totalWords);
        expect(snap?.metrics.wordCount, 'the live count at Stop is not what was saved').not.toBe(liveWords);
    });

    it('a take whose count ran and found no fillers publishes 0, the same zero the saved row gives', async () => {
        useSessionStore.getState().updateTranscript('We should start the pilot next week with one team', '');
        useSessionStore.getState().updateFillerData(countFillerWords('We should start the pilot next week with one team'));
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording();
        const snap = useSessionStore.getState().savedTakeSnapshot;
        expect(snap?.metrics.fillerEvidenceKind).toBe('zero_detected');
        expect(snap?.metrics.fillerCount).toBe(0);
    });

    it('a failed save publishes no numbers (no success for a save that did not land)', async () => {
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording().catch(() => undefined);
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });

    it('RED: Retry Save publishes the ORIGINAL take\'s frozen numbers once the retry is confirmed', async () => {
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false, completionNotSent: true } as never);
        (controller as unknown as { service: unknown }).service = engine(DECODED_DURING_FINALIZING);
        spoke(28);
        await controller.stopRecording().catch(() => undefined);
        expect(useSessionStore.getState().savedTakeSnapshot, 'nothing before the retry lands').toBeNull();
        const firstPayload = lastRow();
        // The page moves on while the save is unresolved: live counters now say something else entirely.
        useSessionStore.getState().updateTranscript('a completely different later draft', '');

        const c = controller as unknown as { retryRecordingSave: () => Promise<boolean>; attestSessionEngine: unknown; completeProgressForRecording: unknown };
        c.attestSessionEngine = vi.fn(async () => ({ attributed: true }));
        c.completeProgressForRecording = vi.fn(async () => {});
        vi.mocked(completeSession).mockResolvedValueOnce({ success: true } as never);
        expect(await c.retryRecordingSave()).toBe(true);
        expect(lastRow(), 'the retry replays the same payload').toEqual(firstPayload);
        expect(useSessionStore.getState().savedTakeSnapshot).toMatchObject({
            sessionId: 'test-sess',
            ownerId: 'test-user',
            metrics: {
                wordCount: firstPayload.metrics?.totalWords,
                wpm: firstPayload.metrics?.wpm,
                durationSeconds: firstPayload.duration,
            },
        });
    });

    it('RED (owner): someone else signing in while the save is awaited never receives the earlier person\'s numbers', async () => {
        setCurrentLogin('test-user', 1);
        vi.mocked(completeSession).mockImplementationOnce(async () => { setCurrentLogin('someone-else', 2); return { success: true } as never; });
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording();
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });

    it('RED (owner): signing out while the save is awaited leaves no numbers behind', async () => {
        vi.mocked(completeSession).mockImplementationOnce(async () => { setCurrentLogin(null, null); return { success: true } as never; });
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording();
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });

    it('control (owner): Retry Save already stops at its own sign-in check, so nothing is published either', async () => {
        setCurrentLogin('test-user', 1);
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false, completionNotSent: true } as never);
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording().catch(() => undefined);
        const c = controller as unknown as { retryRecordingSave: () => Promise<boolean>; attestSessionEngine: unknown; completeProgressForRecording: unknown };
        c.attestSessionEngine = vi.fn(async () => ({ attributed: true }));
        c.completeProgressForRecording = vi.fn(async () => {});
        vi.mocked(completeSession).mockImplementationOnce(async () => { setCurrentLogin('someone-else', 2); return { success: true } as never; });
        await c.retryRecordingSave();
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });

    it('RED (owner): a take recorded by one account and saved under another has no numbers to show; the save itself is unchanged', async () => {
        (controller as unknown as { capturedUserId: string }).capturedUserId = 'recorded-by';
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording();
        expect(lastRow().metrics?.totalWords).toBeGreaterThan(0);
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });

    it('control (owner): the same person still signed in receives their numbers', async () => {
        setCurrentLogin('test-user', 1);
        (controller as unknown as { capturedUserId: string }).capturedUserId = 'test-user';
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording();
        expect(useSessionStore.getState().savedTakeSnapshot).toMatchObject({ sessionId: 'test-sess', ownerId: 'test-user' });
    });

    it('control: a failed Retry Save still publishes nothing', async () => {
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false, completionNotSent: true } as never);
        (controller as unknown as { service: unknown }).service = engine(null);
        await controller.stopRecording().catch(() => undefined);
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false } as never);
        const c = controller as unknown as { retryRecordingSave: () => Promise<boolean> };
        expect(await c.retryRecordingSave()).toBe(false);
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });

    it('control: a recovered retry with no frozen numbers (rehydrated from a draft) publishes none, never live values', async () => {
        const c = controller as unknown as Record<string, unknown> & { retryRecordingSave: () => Promise<boolean> };
        c.pendingFullSaveRetry = {
            sessionId: 'test-sess', authEpoch: authEpoch(), completeArgs: { status: 'completed' },
            attributionEvidence: null, progressContext: { mode: 'private' }, progressMetrics: { payload: null, persisted: false },
        };
        c.attestSessionEngine = vi.fn(async () => ({ attributed: true }));
        c.completeProgressForRecording = vi.fn(async () => {});
        vi.mocked(completeSession).mockResolvedValueOnce({ success: true } as never);
        expect(await c.retryRecordingSave(), 'the recovery itself succeeded').toBe(true);
        expect(useSessionStore.getState().completedSessionId, 'the recovered take is readable').toBe('test-sess');
        expect(useSessionStore.getState().savedTakeSnapshot).toBeNull();
    });
});
