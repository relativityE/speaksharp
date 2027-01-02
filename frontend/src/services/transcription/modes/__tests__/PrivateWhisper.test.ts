/**
 * @file PrivateWhisper.test.ts
 * @description Unit Test for the Service Integration layer.
 * @verification_scope
 * - Verifies delegation to the `PrivateSTT` facade.
 * - Verifies stream lifecycle management (start/stop/process).
 * - Verifies error propagation from the underlying engine.
 */
// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ✅ CRITICAL: Unmock for THIS file only (Prevent Over-Mocking)
vi.unmock('../PrivateWhisper');

import PrivateWhisper, { buildPrivateTimingSummary } from '../PrivateWhisper';
import { collapseTranscriptRepetitionLoops } from '@/utils/repetitionRisk';
import { Result } from '../types';
import { deriveFocusCoverage } from '@/utils/focusCoverage';
import { MicStream } from '../../utils/types';
import { PRIV_CLOUD_AUDIO, PRIV_STT, PRIV_STT_DERIVED, SESSION_PAUSE } from '../../sttConstants';
import { emptyFocusDetectionStats, type FocusDetectionStats } from '../../utils/focusDetectionPass';
import { OPEN_MIC_MAX_WAIT_SECONDS, WORD_SAFE_SEARCH_SECONDS } from '../../utils/wordSafeCut';
import { mergeFinalTranscriptUpdate, selectStopTranscript } from '../../TranscriptionService';
import { LEAD_IN_SAMPLES } from '../../utils/quietSpeech';

// Global mocks to prevent resolution errors
vi.mock('@xenova/transformers', () => ({}));

// Decoder assets are not used by these tests; keep Vite from resolving WASM in the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

// Mock the PrivateSTT facade
// We hoist the mocks so we can access them in the test body if needed
const mocks = vi.hoisted(() => ({
    init: vi.fn(),
    checkAvailability: vi.fn(),
    transcribe: vi.fn(),
    // The engine's own session lifecycle. PrivateWhisper never called these, so a streaming engine's
    // live stream was never opened and every decode used a fresh standalone one.
    engineStart: vi.fn(),
    engineStop: vi.fn(),
    reset: vi.fn(),
    stop: vi.fn(),
    isMeaningfullySilent: vi.fn().mockReturnValue(false),
    processAudioFrame: vi.fn()
}));

vi.mock('../../audio/pauseDetector', () => ({
    PauseDetector: vi.fn().mockImplementation(() => ({
        isMeaningfullySilent: mocks.isMeaningfullySilent,
        processAudioFrame: mocks.processAudioFrame,
        getCurrentSilenceDurationSeconds: vi.fn().mockReturnValue(0)
    }))
}));

vi.mock('../../engines/PrivateSTT', () => {
    const MockPrivateSTT = vi.fn().mockImplementation(() => ({
        init: mocks.init,
        checkAvailability: mocks.checkAvailability,
        transcribe: mocks.transcribe,
        start: mocks.engineStart,
        stop: mocks.engineStop,
        getMetadata: vi.fn().mockReturnValue({ candidateId: 'v2:base.en', engineVersion: 'private_v2', modelName: 'base.en', deviceType: 'browser' }),
        getEngineType: vi.fn().mockReturnValue('transformers-js')
    }));
    return {
        PrivateSTT: MockPrivateSTT,
        createPrivateSTT: vi.fn(() => new MockPrivateSTT())
    };
});

/** Speech followed by a real pause. An Open Mic piece that is still voiced at its end waits for one (openMicCut). */
const speech = (samples: number, level = 0.5): Float32Array => {
    const audio = new Float32Array(samples).fill(level);
    return audio.fill(0, Math.max(0, samples - Math.round(PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ)));
};

describe('PrivateWhisper (Facade Wrapper)', () => {
    let privateWhisper: PrivateWhisper;
    const mockCallbacks = {
        onTranscriptUpdate: vi.fn(),
        onModelLoadProgress: vi.fn(),
        onReady: vi.fn(),
        onStatusChange: vi.fn()
    };

    beforeEach(() => {
        mocks.init.mockReset();
        mocks.checkAvailability.mockReset();
        mocks.transcribe.mockReset();
        mocks.engineStart.mockReset();
        mocks.engineStop.mockReset();
        mocks.reset.mockReset();
        mocks.stop.mockReset();
        mocks.isMeaningfullySilent.mockReset();
        mocks.processAudioFrame.mockReset();

        // Setup successful init
        mocks.init.mockResolvedValue(Result.ok('transformers-js'));
        mocks.checkAvailability.mockResolvedValue({ isAvailable: false, reason: 'CACHE_MISS', message: 'Download required' });
        mocks.isMeaningfullySilent.mockReturnValue(false);

        // Setup successful transcription
        mocks.transcribe.mockResolvedValue(Result.ok('Test transcript'));

        privateWhisper = new PrivateWhisper(mockCallbacks);
    });

    it('initializes by delegating to PrivateSTT', async () => {
        await privateWhisper.init();
        expect(mocks.init).toHaveBeenCalled();
        // Check if callbacks are passed? 
        // PrivateWhisper likely passes its own internal callbacks or the ones provided.
    });

    it('delegates availability checks to PrivateSTT before initializing', async () => {
        const availability = await privateWhisper.checkAvailability();

        expect(mocks.checkAvailability).toHaveBeenCalledOnce();
        expect(availability).toEqual({ isAvailable: false, reason: 'CACHE_MISS', message: 'Download required' });
        expect(mocks.init).not.toHaveBeenCalled();
    });

    it('paints first words on a short warm take and preserves the opening on cold replay', async () => {
        vi.useFakeTimers();
        let resolveFirst!: (value: Result<string>) => void;
        mocks.transcribe.mockReturnValueOnce(new Promise<Result<string>>((resolve) => { resolveFirst = resolve; }));
        await privateWhisper.init();

        let frame: ((audio: Float32Array) => void) | undefined;
        const sampleRate = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
        const poll = PRIV_STT.PROCESSING_INTERVAL_MS;
        const samplesPerPoll = sampleRate * poll / 1000;
        await privateWhisper.start({
            state: 'ready', sampleRate, onFrame: vi.fn((cb: (audio: Float32Array) => void) => { frame = cb; return () => { }; }),
            offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
        });
        expect(frame).toBeDefined();
        // Feed audio at real-time cadence, not a full utterance at t=0. Neither no audio nor a
        // sub-minimum buffer earns a decode; exactly enough speech reaches the next existing poll.
        await vi.advanceTimersByTimeAsync(poll);
        expect(mocks.transcribe).not.toHaveBeenCalled();

        let sent = 0;
        while (sent < PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES) {
            const count = Math.min(samplesPerPoll, PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES - sent);
            frame?.(speech(count, 0.5));
            sent += count;
            expect(mocks.transcribe).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(poll);
            expect(mocks.transcribe).toHaveBeenCalledTimes(sent < PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES ? 0 : 1);
        }
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        expect((mocks.transcribe.mock.calls[0][0] as Float32Array).length).toBe(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES);

        // A slow result stays private until it exists. The next poll sees enough new speech, but
        // may not launch a competing decode while the first one still owns the model.
        frame?.(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.4));
        await vi.advanceTimersByTimeAsync(2 * poll);
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalled();

        resolveFirst(Result.ok('Hello world'));
        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledExactlyOnceWith({
            // The text covers only the audio its decode was given. Speech that arrived while it ran is not in it, so it is not counted.
            transcript: { partial: 'Hello world', heardSeconds: PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES / sampleRate },
        });
        await privateWhisper.stop();

        // New cold take: the mic replays the speech gathered while the model was loading.
        mocks.transcribe.mockClear();
        vi.mocked(mockCallbacks.onTranscriptUpdate).mockClear();
        const oldest = speech(sampleRate, 0.2);
        // More than the warm catch-up cap, but within the mic's 15s replay limit.
        const newest = speech(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES, 0.4);
        mocks.transcribe.mockImplementationOnce(async (audio: Float32Array) =>
            Result.ok(audio[0] === oldest[0] ? 'Keep the opening words' : 'These are later words'));
        await privateWhisper.start({
            state: 'ready', sampleRate, onFrame: vi.fn((cb: (audio: Float32Array) => void) => {
                cb(oldest);
                cb(newest);
                return () => { };
            }),
            offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
        });

        expect(mocks.transcribe).not.toHaveBeenCalled();
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(poll);
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        const audio = mocks.transcribe.mock.calls[0][0] as Float32Array;
        expect(audio).toHaveLength(oldest.length + newest.length);
        expect(audio[0]).toBe(oldest[0]);
        expect(audio[oldest.length]).toBe(newest[0]);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledExactlyOnceWith({
            transcript: expect.objectContaining({ partial: 'Keep the opening words' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('lifecycle: the engine session is started with the mic and stopped on Stop', async () => {
        /**
         * #1405 root cause. PrivateWhisper never called `privateSTT.start()` or `.stop()`, so
         * `MoonshineStreamingEngine.start()` never ran, no live stream was ever created, and every decode
         * fell to the standalone fresh-stream path. Three previous rounds of finality work were therefore
         * inert in production: the branch they depended on could not be reached.
         *
         * v2/v4 `onStart` is a log-only no-op, so this delegation changes nothing for them.
         */
        vi.useFakeTimers();
        mocks.transcribe.mockResolvedValue(Result.ok('text'));
        await privateWhisper.init();

        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn(() => () => { }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);
        expect(mocks.engineStart, 'the engine session must be opened').toHaveBeenCalled();
        // The MIC is what a streaming engine needs to open its session; starting without it would leave
        // the engine unable to receive frames.
        expect(mocks.engineStart.mock.calls[0][0]).toBe(mockMic);
        expect(mocks.engineStop, 'nothing may close the session before Stop').not.toHaveBeenCalled();

        await privateWhisper.stop();
        expect(mocks.engineStop, 'the engine session must be closed on Stop').toHaveBeenCalled();

        vi.useRealTimers();
    });

    describe('#1848 the finalize summary names its take', () => {
        const timing = () => (window as unknown as { __PRIVATE_TIMING__?: { takeSeq: number | null; finalizeDecodeMs: number | null; finalizeWaitMs: number | null } }).__PRIVATE_TIMING__;
        const speakingMic = () => {
            let frameCallback: ((frame: Float32Array) => void) | undefined;
            const mic: MicStream = {
                state: 'ready',
                sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
                onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
                offFrame: vi.fn(),
                stop: vi.fn(),
                close: vi.fn(),
                _mediaStream: new MediaStream(),
            };
            return { mic, speak: () => frameCallback?.(new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.5)) };
        };

        it('stamps a fresh take number at each recording start, and keeps it through Stop', async () => {
            vi.useFakeTimers();
            await privateWhisper.init();

            const first = speakingMic();
            await privateWhisper.start(first.mic);
            const takeA = privateWhisper.getFinalizeTakeSeq();
            expect(takeA).toEqual(expect.any(Number));
            expect(timing()?.takeSeq).toBe(takeA);
            first.speak();
            await privateWhisper.stop();
            expect(timing()?.takeSeq, 'the finalize numbers are published under the stopping take').toBe(takeA);
            expect(timing()?.finalizeDecodeMs).toEqual(expect.any(Number));

            const second = speakingMic();
            await privateWhisper.start(second.mic);
            const takeB = privateWhisper.getFinalizeTakeSeq();
            expect(takeB).toBeGreaterThan(takeA as number);
            expect(timing()?.takeSeq).toBe(takeB);
            await privateWhisper.stop();
            vi.useRealTimers();
        });

        type Internals = { isProcessing: boolean; finalizeWaitMs: number | null; finalizePrepMs: number | null; finalizeDecodeMs: number | null };

        it('OVERLAP (decode): a newer start while the old whole-utterance decode is in flight keeps the old decode time out', async () => {
            vi.useFakeTimers();
            await privateWhisper.init();
            let finishDecode: (v: unknown) => void = () => undefined;
            mocks.transcribe.mockImplementationOnce(() => new Promise((resolve) => { finishDecode = resolve; }));

            const older = speakingMic();
            await privateWhisper.start(older.mic);
            older.speak();
            const stopping = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(0);
            // The older take is past its finalize ceiling; the next recording starts on this same instance.
            const newer = speakingMic();
            await privateWhisper.start(newer.mic);
            const newerTake = privateWhisper.getFinalizeTakeSeq();
            finishDecode(Result.ok('late text'));
            await stopping;

            const internals = privateWhisper as unknown as Internals;
            expect(internals.finalizeDecodeMs, 'the older take\'s decode time must not land in the newer take').toBeNull();
            expect(timing()?.takeSeq).toBe(newerTake);
            expect(timing()?.finalizeDecodeMs).toBeNull();
            vi.useRealTimers();
        });

        it.each(['an error', 'out of time', 'words'] as const)('OVERLAP (result): an older take that ends late in %s leaves the newer take\'s words and failure state alone', async (ending) => {
            const { FinalDecodeTimeoutError } = await import('../types');
            vi.useFakeTimers();
            await privateWhisper.init();
            let finishDecode: (v: unknown) => void = () => undefined;
            mocks.transcribe.mockImplementationOnce(() => new Promise((resolve) => { finishDecode = resolve; }));
            const older = speakingMic();
            await privateWhisper.start(older.mic);
            older.speak();
            const stopping = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(0);
            const newer = speakingMic();
            await privateWhisper.start(newer.mic);
            newer.speak();
            mocks.transcribe.mockClear();
            finishDecode(ending === 'words' ? Result.ok('late text') : Result.err(ending === 'an error' ? new Error('worker transcription failed') : new FinalDecodeTimeoutError(1)));
            await stopping;

            expect(mocks.transcribe, 'the newer take\'s audio is not decoded for the older one').not.toHaveBeenCalled();
            expect(await privateWhisper.getTranscript()).toBe('');
            expect(privateWhisper.didFinalDecodeFail()).toBe(false);
            expect(privateWhisper.isTranscriptIncomplete()).toBe(false);
            vi.useRealTimers();
        });

        it('OVERLAP (engine start pending): the take is current from the start call, not from the engine\'s reply', async () => {
            vi.useFakeTimers();
            await privateWhisper.init();
            let finishDecode: (v: unknown) => void = () => undefined;
            mocks.transcribe.mockImplementationOnce(() => new Promise((resolve) => { finishDecode = resolve; }));

            const older = speakingMic();
            await privateWhisper.start(older.mic);
            older.speak();
            const stopping = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(0);
            // The newer start is waiting on the engine when the older decode finishes.
            let engineReady: () => void = () => undefined;
            mocks.engineStart.mockImplementationOnce(() => new Promise<void>((resolve) => { engineReady = resolve; }));
            const newer = speakingMic();
            const starting = privateWhisper.start(newer.mic);
            await vi.advanceTimersByTimeAsync(0);
            finishDecode(Result.ok('late text'));
            await stopping;
            // Before the engine replies, the newer take already has empty intervals of its own.
            expect(timing()).toMatchObject({ takeSeq: privateWhisper.getFinalizeTakeSeq(), finalizeWaitMs: null, finalizePrepMs: null, finalizeDecodeMs: null });
            engineReady();
            await starting;

            expect((privateWhisper as unknown as Internals).finalizeDecodeMs, 'the older decode must not survive into the newer take').toBeNull();
            expect(timing()).toMatchObject({ takeSeq: privateWhisper.getFinalizeTakeSeq(), finalizeDecodeMs: null });
            vi.useRealTimers();
        });

        it('OVERLAP (wait): an older drain that ends during the newer take\'s own Stop does not overwrite its wait', async () => {
            vi.useFakeTimers();
            await privateWhisper.init();
            const internals = privateWhisper as unknown as Internals;

            const older = speakingMic();
            await privateWhisper.start(older.mic);
            older.speak();
            // A live decode stays in flight, so each stop waits in its drain until the drain cap.
            internals.isProcessing = true;
            const olderStop = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(20);
            const newer = speakingMic();
            await privateWhisper.start(newer.mic);
            newer.speak();
            await vi.advanceTimersByTimeAsync(980);
            // The newer take's own Stop starts at ~1s; the older drain hits its cap at ~5s, first.
            const newerStop = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(4_100);
            await olderStop;
            expect(internals.finalizeWaitMs, 'the older drain must not write a wait into the newer take').toBeNull();

            // CONTROL: the newer stop's own drain then writes its own wait.
            internals.isProcessing = false;
            await vi.advanceTimersByTimeAsync(20);
            await newerStop;
            expect(internals.finalizeWaitMs).toEqual(expect.any(Number));
            vi.useRealTimers();
        });

        it('OVERLAP (wait, prep): a newer start during the old stop\'s drain keeps every older interval out', async () => {
            vi.useFakeTimers();
            await privateWhisper.init();
            const internals = privateWhisper as unknown as Internals;

            const older = speakingMic();
            await privateWhisper.start(older.mic);
            older.speak();
            // A live decode is in flight at Stop, so the older stop waits in its drain.
            internals.isProcessing = true;
            const stopping = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(20);
            // The newer take starts and speaks enough that the older stop's commit reaches prep and decode.
            const newer = speakingMic();
            await privateWhisper.start(newer.mic);
            const newerTake = privateWhisper.getFinalizeTakeSeq();
            newer.speak();
            internals.isProcessing = false;
            await vi.advanceTimersByTimeAsync(20);
            await stopping;

            expect(mocks.transcribe, 'the older stop\'s commit must have run its decode').toHaveBeenCalled();
            expect(internals.finalizeWaitMs, 'older drain wait').toBeNull();
            expect(internals.finalizePrepMs, 'older prep').toBeNull();
            expect(internals.finalizeDecodeMs, 'older decode').toBeNull();
            expect(timing()).toMatchObject({ takeSeq: newerTake, finalizeWaitMs: null, finalizePrepMs: null, finalizeDecodeMs: null });
            vi.useRealTimers();
        });
    });

    it('finality: live windows are non-final and public stop() commits exactly one final decode', async () => {
        /**
         * #1405 — the terminal commit is the transcript authority, and it must SAY so.
         *
         * `onStop()` calls `commitWholeUtteranceTranscript()` first; `processAudio({ force: true })` runs
         * only as a fallback when that commit returns empty. With the primary commit sending no finality,
         * a streaming engine answered with its interim, PrivateWhisper stored it, and — being non-empty —
         * the fallback was skipped, so the authoritative forced pass never ran and trailing speech stayed
         * missing on every ordinary take.
         *
         * This drives the real lifecycle: init → MicStream.onFrame → timed live processing → public
         * stop(), and distinguishes the decodes by the finality they were asked with.
         */
        vi.useFakeTimers();
        mocks.transcribe.mockImplementation(async (_audio: Float32Array, options?: { final?: boolean }) => (
            options?.final
                ? Result.ok('I think that is basically it')
                : Result.ok('I think')
        ));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };
        await privateWhisper.start(mockMic);

        // Two live windows of speech before Stop.
        for (let window = 0; window < 2; window++) {
            frameCallback?.(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.5));
            await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        }

        const finalityOf = (call: unknown[]) => (call[1] as { final?: boolean } | undefined)?.final === true;
        const liveCalls = mocks.transcribe.mock.calls.filter((c) => !finalityOf(c));
        expect(liveCalls.length, 'live windows must have run').toBeGreaterThanOrEqual(1);
        expect(mocks.transcribe.mock.calls.some(finalityOf), 'nothing may finalize before Stop').toBe(false);

        const callsBeforeStop = mocks.transcribe.mock.calls.length;
        await privateWhisper.stop();

        const finalCalls = mocks.transcribe.mock.calls.filter(finalityOf);
        expect(finalCalls.length, 'public stop() commits exactly one final decode').toBe(1);
        // The final call comes after every live call.
        const finalIndex = mocks.transcribe.mock.calls.findIndex(finalityOf);
        expect(finalIndex, 'the final decode follows the live windows').toBeGreaterThanOrEqual(callsBeforeStop);
        // The complete transcript is authoritative, not the interim the live windows returned.
        expect(await privateWhisper.getTranscript()).toContain('basically it');

        const afterStop = mocks.transcribe.mock.calls.length;
        await privateWhisper.stop();
        expect(mocks.transcribe.mock.calls.length, 'repeated Stop must not decode again').toBe(afterStop);

        vi.useRealTimers();
    });

    it('#1818: the take keeps which text a complete filler pass produced, until the next take starts', async () => {
        vi.useFakeTimers();
        let used = true;
        mocks.transcribe.mockImplementation(async (_audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean }) => (
            options?.spokenFillers && used ? { isOk: true, data: 'I um, think so', fillerMark: 3 } : Result.ok('I think so')
        ));
        await privateWhisper.init();
        const take = async () => {
            let frameCallback: ((frame: Float32Array) => void) | undefined;
            await privateWhisper.start({ state: 'ready', sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
                onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }) } as MicStream);
            const atStart = privateWhisper.getCountedTranscript();
            frameCallback?.(new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.5));
            await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            await privateWhisper.stop();
            return atStart;
        };
        expect(await take()).toBeNull();
        expect(privateWhisper.getCountedTranscript()).toEqual({ text: expect.stringContaining('um, think so'), mark: 3 });
        used = false;
        expect(await take(), 'an earlier take never vouches for this one').toBeNull();
        expect(privateWhisper.getCountedTranscript(), 'a decode that did not say').toBeNull();
        vi.useRealTimers();
    });

    it('CR-2: a final decode that ran out of time keeps the words decoded while speaking, says so, and is not decoded again', async () => {
        const { FinalDecodeTimeoutError } = await import('../types');
        vi.useFakeTimers();
        let failure: Error | null = new FinalDecodeTimeoutError(220_000);
        let finalText = 'words heard while speaking';
        mocks.transcribe.mockImplementation(async (_audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean }) => (
            options?.spokenFillers ? (failure ? Result.err(failure) : Result.ok(finalText)) : Result.ok('words heard while speaking')
        ));
        await privateWhisper.init();
        const take = async () => {
            let frameCallback: ((frame: Float32Array) => void) | undefined;
            await privateWhisper.start({ state: 'ready', sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
                onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }) } as MicStream);
            expect(privateWhisper.isTranscriptIncomplete(), 'an earlier take never marks this one').toBe(false);
            // Two windows that agree: the live text is kept, not only previewed.
            for (const level of [0.11, 0.22, 0.33]) {
                frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, level));
                await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            }
            mocks.transcribe.mockClear();
            await privateWhisper.stop();
            const finals = mocks.transcribe.mock.calls.filter(([, options]) => options?.spokenFillers);
            const after = mocks.transcribe.mock.calls.slice(mocks.transcribe.mock.calls.findIndex(([, options]) => options?.spokenFillers) + 1);
            return { finals, after };
        };

        const timedOut = await take();
        expect(timedOut.finals).toHaveLength(1);
        const budget = timedOut.finals[0]![1].budgetMs;
        expect(budget).toBeGreaterThan(200_000);
        expect(budget).toBeLessThanOrEqual(PRIV_STT.FINALIZE_DECODE_BUDGET_MS);
        expect(timedOut.after, 'there is no time left for another decode').toHaveLength(0);
        expect(await privateWhisper.getTranscript()).toContain('words heard while speaking');
        expect(privateWhisper.isTranscriptIncomplete()).toBe(true);

        // Any other failure, or a final decode with no words: its fallback decode still runs, the live words are kept, and they are
        // not presented as complete (live text leaves out very quiet speech, and the forced-tail guards can drop what was held).
        for (const [error, text] of [[new Error('worker transcription failed'), ''], [null, '']] as const) {
            failure = error; finalText = text;
            const failed = await take();
            expect(failed.after.length).toBeGreaterThan(0);
            expect(await privateWhisper.getTranscript()).toContain('words heard while speaking');
            expect(privateWhisper.isTranscriptIncomplete()).toBe(true);
            expect(privateWhisper.didFinalDecodeFail(), 'an empty answer is not a failure').toBe(error !== null);
        }
        // CONTROL: no words live or at the end is silence, not an incomplete transcript.
        const heardLive = mocks.transcribe.getMockImplementation();
        mocks.transcribe.mockImplementation(async () => Result.ok(''));
        await take();
        expect(await privateWhisper.getTranscript()).toBe('');
        expect(privateWhisper.isTranscriptIncomplete()).toBe(false);
        expect(privateWhisper.didFinalDecodeFail(), 'an earlier take\'s failure never marks this one').toBe(false);
        mocks.transcribe.mockImplementation(heardLive!);
        // CONTROL: a decode that finishes.
        failure = null; finalText = 'words heard while speaking';
        await take();
        expect(privateWhisper.isTranscriptIncomplete()).toBe(false);
        vi.useRealTimers();
    });

    it('CR-2: the final decode ends before the ceiling that loses the take', () => {
        expect(PRIV_STT.FINALIZE_DECODE_BUDGET_MS).toBeLessThanOrEqual(PRIV_STT.FINALIZE_HARD_TIMEOUT_MS - 15_000);
    });

    it('PauseDetector per-frame tracking gates transcription on silence', async () => {
        vi.useFakeTimers();
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        // PauseDetector only reports meaningful silence after the configured
        // silence duration has elapsed, so model repeated browser frames rather
        // than one giant synthetic frame.
        mocks.isMeaningfullySilent.mockReturnValue(false);

        if (frameCallback) {
            const silentFrame = new Float32Array(
                Math.ceil(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES / 4),
            ).fill(0.001);

            for (let i = 0; i < 4; i += 1) {
                frameCallback(silentFrame);
                await vi.advanceTimersByTimeAsync(Math.ceil(SESSION_PAUSE.MIN_SILENCE_MS / 4));
            }
        }

        mocks.isMeaningfullySilent.mockReturnValue(true);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        // Silence detected → transcription skipped
        expect(mocks.transcribe).not.toHaveBeenCalled();

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('RMS VAD: processes audio chunks (RMS >= 0.01)', async () => {
        vi.useFakeTimers();
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        // Simulate audio frame (high amplitude squares) above the batching threshold.
        const audioFrame = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.5);
        if (frameCallback) {
            frameCallback(audioFrame);
        }

        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        // Verify: transcribe SHOULD be called
        expect(mocks.transcribe).toHaveBeenCalled();

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: waits for speech start and includes preroll in first Private chunk', async () => {
        vi.useFakeTimers();
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        const prerollFrame = new Float32Array(PRIV_STT_DERIVED.SPEECH_START_PREROLL_SAMPLES).fill(0.001);
        const speechFrame = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.5);

        frameCallback?.(prerollFrame);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mocks.transcribe).not.toHaveBeenCalled();

        frameCallback?.(speechFrame);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        const firstAudio = mocks.transcribe.mock.calls[0][0] as Float32Array;
        expect(firstAudio.length).toBe(prerollFrame.length + speechFrame.length);
        expect(firstAudio[0]).toBeCloseTo(0.001);
        expect(firstAudio[prerollFrame.length]).toBeCloseTo(0.5);

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: tolerates brief low-energy dips during speech start', async () => {
        vi.useFakeTimers();
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        const speechFrame = new Float32Array(1_000).fill(0.5);
        const quietDip = new Float32Array(1_600).fill(0.001);

        frameCallback?.(speechFrame);
        frameCallback?.(quietDip);
        frameCallback?.(speechFrame);
        frameCallback?.(quietDip);
        frameCallback?.(speechFrame);
        frameCallback?.(quietDip);
        frameCallback?.(speechFrame);

        const remainingSamples = PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES - ((speechFrame.length * 4) + (quietDip.length * 3));
        frameCallback?.(speech(remainingSamples, 0.5));

        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        const firstAudio = mocks.transcribe.mock.calls[0][0] as Float32Array;
        expect(firstAudio[0]).toBeCloseTo(0.5);
        expect(firstAudio[speechFrame.length]).toBeCloseTo(0.001);
        expect(firstAudio[speechFrame.length + quietDip.length]).toBeCloseTo(0.5);

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: preserves a short failed speech-start candidate as preroll', async () => {
        vi.useFakeTimers();
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        const shortOpener = new Float32Array(1_900).fill(0.5);
        const toleratedQuiet = new Float32Array(PRIV_STT_DERIVED.SPEECH_START_RESET_TOLERANCE_SAMPLES).fill(0.001);
        const resetQuiet = new Float32Array(80).fill(0.001);
        const realSpeech = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.4);

        frameCallback?.(shortOpener);
        frameCallback?.(toleratedQuiet);
        frameCallback?.(resetQuiet);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mocks.transcribe).not.toHaveBeenCalled();

        frameCallback?.(realSpeech);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        const firstAudio = mocks.transcribe.mock.calls[0][0] as Float32Array;
        const openerIndex = firstAudio.findIndex((sample) => sample > 0.49 && sample < 0.51);
        const speechIndex = firstAudio.findIndex((sample) => sample > 0.39 && sample < 0.41);

        expect(openerIndex).toBeGreaterThanOrEqual(0);
        expect(speechIndex).toBeGreaterThan(openerIndex);
        expect(firstAudio[openerIndex]).toBeCloseTo(0.5);
        expect(firstAudio[speechIndex]).toBeCloseTo(0.4);

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: drops short forced stop tail after transcript exists', async () => {
        vi.useFakeTimers();
        mocks.transcribe.mockResolvedValue(Result.ok('the stale smell of old beer'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(2);

        const shortTail = speech(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES - 1, 0.02);
        frameCallback?.(shortTail);

        await privateWhisper.stop();

        expect(mocks.transcribe).toHaveBeenCalledTimes(3);
        vi.useRealTimers();
    });

    it('REGRESSION: defers low-energy post-transcript tail instead of wiping it before stop', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            currentTranscript: string;
            audioChunks: Float32Array[];
            bufferedSampleCount: number;
            hasDetectedSpeech: boolean;
            processAudio: (options?: { force?: boolean }) => Promise<void>;
        };
        const tailAmplitude = SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 2;
        const lowEnergyTail = new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES + 500).fill(tailAmplitude);

        engine.currentTranscript = 'the stale smell of old beer';
        engine.audioChunks = [lowEnergyTail];
        engine.bufferedSampleCount = lowEnergyTail.length;
        engine.hasDetectedSpeech = true;

        await engine.processAudio();

        expect(mocks.transcribe).not.toHaveBeenCalled();
        expect(engine.audioChunks).toHaveLength(1);
        expect(engine.bufferedSampleCount).toBe(lowEnergyTail.length);
    });

    it('REGRESSION: retains recognized low-energy opener audio for the next first-transcript decode', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            status: string;
            audioChunks: Float32Array[];
            bufferedSampleCount: number;
            hasDetectedSpeech: boolean;
            processAudio: (options?: { force?: boolean }) => Promise<void>;
        };
        const opener = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES + 500, 0.033);
        const continuation = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES + 700, 0.09);

        engine.status = 'transcribing';
        engine.audioChunks = [opener];
        engine.bufferedSampleCount = opener.length;
        engine.hasDetectedSpeech = true;
        mocks.transcribe.mockResolvedValueOnce(Result.ok('We'));

        await engine.processAudio();

        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalled();

        engine.audioChunks = [continuation];
        engine.bufferedSampleCount = continuation.length;
        mocks.transcribe.mockResolvedValueOnce(Result.ok('We, um, find joy in the simplest things'));

        await engine.processAudio();

        expect(mocks.transcribe).toHaveBeenCalledTimes(2);
        const secondAudio = mocks.transcribe.mock.calls[1][0] as Float32Array;
        expect(secondAudio.length).toBe(opener.length + continuation.length);
        expect(secondAudio[0]).toBeCloseTo(0.033);
        expect(secondAudio[opener.length]).toBeCloseTo(0.09);
    });

    it('REGRESSION: drops tiny forced stop transcript fragments after transcript exists', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('the stale smell of old beer'))
            .mockResolvedValueOnce(Result.ok('the stale smell of old beer continues'))
            // Whole-utterance stop decode now runs FIRST and is the saved authority.
            // When it succeeds the forced-tail rolling decode is skipped, so the
            // earlier ' or' tiny-tail path is no longer exercised on this run.
            .mockResolvedValueOnce(Result.ok('the stale smell of old beer continues'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(2);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(2);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenNthCalledWith(1, {
            transcript: expect.objectContaining({ partial: 'the stale smell of old beer' }),
        });
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenNthCalledWith(2, {
            transcript: expect.objectContaining({ final: 'the stale smell of old beer continues' }),
        });

        const tailLongEnoughToForce = speech(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES + 100, 0.05);
        frameCallback?.(tailLongEnoughToForce);

        await privateWhisper.stop();

        // 2 live decodes + 1 whole-utterance stop decode. The forced-tail decode is
        // skipped because the whole-utterance commit succeeded (post-Stop latency fix).
        expect(mocks.transcribe).toHaveBeenCalledTimes(3);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(3);
        vi.useRealTimers();
    });

    it('REGRESSION: finalizes the best visible first provisional when local agreement shortens the final candidate', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('the stale smell of old beer'))
            .mockResolvedValueOnce(Result.ok('the stale smell of old beer like lingers'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'the stale smell of old beer' }),
        });

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ final: 'the stale smell of old beer like lingers' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: caps repeated pre-transcript metadata retries so bad context cannot snowball', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('[MUSIC PLAYING]'))
            .mockResolvedValueOnce(Result.ok('[inaudible]'))
            .mockResolvedValueOnce(Result.ok('(speaking in foreign language)'))
            .mockResolvedValueOnce(Result.ok('Fresh transcript has enough words'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        const chunkA = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.11);
        const chunkB = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.22);
        const chunkC = speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.33);
        const chunkD = speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.44);

        frameCallback?.(chunkA);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        frameCallback?.(chunkB);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        frameCallback?.(chunkC);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        frameCallback?.(chunkD);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(4);
        expect((mocks.transcribe.mock.calls[0][0] as Float32Array).length).toBe(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES);
        expect((mocks.transcribe.mock.calls[1][0] as Float32Array).length).toBe(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES * 2);
        expect((mocks.transcribe.mock.calls[2][0] as Float32Array).length).toBe(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES * 3);
        expect((mocks.transcribe.mock.calls[3][0] as Float32Array).length).toBeGreaterThanOrEqual(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(1);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledWith({
            transcript: expect.objectContaining({ partial: 'Fresh transcript has enough words' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION (J3.b): post-transcript live decodes keep all audio since the last decode, bounded by the catch-up cap; Stop keeps the full utterance', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('private local preview words'))
            .mockResolvedValueOnce(Result.ok('private local full final transcript'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);
        (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = 'existing committed words';

        const longLiveChunk = new Float32Array(
            PRIV_STT_DERIVED.LIVE_DECODE_WINDOW_SAMPLES + PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES,
        ).fill(0.5);

        frameCallback?.(longLiveChunk);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        // Under the catch-up cap, nothing gathered since the last decode is dropped (the old 3 s window dropped 1 s here).
        expect(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES).toBeGreaterThan(longLiveChunk.length);
        expect((mocks.transcribe.mock.calls[0][0] as Float32Array).length).toBe(longLiveChunk.length);

        await privateWhisper.stop();

        expect(mocks.transcribe).toHaveBeenCalledTimes(2);
        expect((mocks.transcribe.mock.calls[1][0] as Float32Array).length).toBe(longLiveChunk.length);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: { final: 'private local full final transcript', replacesRollingTranscript: true },
        });

        vi.useRealTimers();
    });

    it('J3.b: a live decode that drops audio marks the take live-incomplete; the next take starts clean', async () => {
        vi.useFakeTimers();
        mocks.transcribe.mockResolvedValue(Result.ok('private live words here'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };
        const updates = () => (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => (c[0] as { transcript: { partial?: string; final?: string; liveTextIncomplete?: boolean } }).transcript);

        // Take 1: more audio piled up than the catch-up cap holds, so the live decode drops its oldest part.
        await privateWhisper.start(mockMic);
        (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = 'existing committed words';
        frameCallback?.(new Float32Array(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES + PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect((mocks.transcribe.mock.calls[0][0] as Float32Array).length).toBe(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES);
        // Every live update of this take (rolling finals and partials alike) carries the mark.
        const takeOneLive = updates();
        expect(takeOneLive.length).toBeGreaterThan(0);
        expect(takeOneLive.every((t) => t.liveTextIncomplete === true)).toBe(true);
        await privateWhisper.stop();
        // The whole-utterance Stop decode covers the full recording: it carries no incomplete mark.
        expect(updates()[updates().length - 1]).toEqual({ final: 'private live words here', replacesRollingTranscript: true });

        // Take 2 (negative control): audio within the cap is never dropped, so no update carries the mark.
        (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockClear();
        mocks.transcribe.mockClear();
        await privateWhisper.start(mockMic);
        (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = 'existing committed words';
        const speech = new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES * 2).fill(0.5);
        frameCallback?.(speech);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        // An endpoint wait is not an audio drop: hold the voiced samples, then send
        // the entire fresh buffer exactly once when sufficient quiet arrives.
        expect(mocks.transcribe).not.toHaveBeenCalled();
        const quietTail = new Float32Array(Math.round(
            PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
        ));
        frameCallback?.(quietTail);
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);
        const sent = mocks.transcribe.mock.calls[0][0] as Float32Array;
        expect(sent.length).toBe(speech.length + quietTail.length);
        expect(sent.slice(0, speech.length)).toEqual(speech);
        expect(sent.slice(speech.length)).toEqual(quietTail);
        expect(updates().length).toBeGreaterThan(0);
        expect(updates().some((t) => 'liveTextIncomplete' in t)).toBe(false);
        await privateWhisper.stop();
        vi.useRealTimers();
    });

    describe('J3.b overlap marker pass', () => {
        const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
        /** Unbroken speech. By default as long as a live piece may wait for a pause (U08), so it is decoded at once. */
        const batch = (seconds = OPEN_MIC_MAX_WAIT_SECONDS) => new Float32Array(Math.round(seconds * SR)).fill(0.5);
        /** One ordinary live piece. */
        const short = () => batch(PRIV_STT.LIVE_ENDPOINT_BATCH_SECONDS);
        type Upd = { partial?: string; final?: string; focusDetectionText?: string };
        const updates = () => (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as { transcript: Upd }).transcript);
        /** The marker pass's own counters; the take's pass times are read by `passTimes`. */
        const stats = () => {
            const { runs, skipped, skippedWouldDelay, overruns, skippedAfterOverrun } = window.__PRIVATE_FOCUS_DETECT__!;
            return { runs, skipped, skippedWouldDelay, overruns, skippedAfterOverrun };
        };
        const passTimes = () => {
            const { mainPasses, mainLastMs, mainMaxMs, extraMaxMs } = window.__PRIVATE_FOCUS_DETECT__!;
            return { mainPasses, mainLastMs, mainMaxMs, extraMaxMs };
        };
        let frame: ((f: Float32Array) => void) | undefined;
        let nowSpy: { mockRestore: () => void } | undefined;
        const begin = async (decodeMs: number, engineType?: string, focusTake = true) => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
            const base = Date.now();
            nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - base);
            (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockClear();
            const texts = ['after that we will pilot the board with water', 'team before anyone else uses it', 'pilot the board with one team before anyone else uses it'];
            mocks.transcribe.mockImplementation(async () => {
                if (decodeMs > 0) await new Promise((r) => setTimeout(r, decodeMs));
                return Result.ok(texts.shift() ?? 'later words');
            });
            await privateWhisper.init();
            if (engineType) (privateWhisper as unknown as { engineType: string }).engineType = engineType;
            const mic: MicStream = { state: 'ready', sampleRate: SR, onFrame: vi.fn((cb: (f: Float32Array) => void) => { frame = cb; return () => { }; }),
                offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream() };
            privateWhisper.setFocusDetection(focusTake);
            await privateWhisper.start(mic);
            (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = 'existing committed words';
        };
        const finish = async () => { const stopped = privateWhisper.stop(); await vi.advanceTimersByTimeAsync(10_000); await stopped; nowSpy?.mockRestore(); vi.useRealTimers(); };

        it('after a cut inside speech, re-decodes the last two pieces once and sends that text apart from the transcript', async () => {
            await begin(0);
            const a = batch(); const b = batch();
            frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(b); await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.transcribe).toHaveBeenCalledTimes(3);
            const det = mocks.transcribe.mock.calls[2][0] as Float32Array;
            expect(det.length).toBe(a.length + b.length);
            expect(mocks.transcribe.mock.calls[2][1]).toEqual({ final: false });
            const live = updates();
            expect(live.filter((u) => u.final).map((u) => u.final)).toEqual(['after that we will pilot the board with water', 'team before anyone else uses it']);
            expect(live.filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'pilot the board with one team before anyone else uses it' }]);
            expect(live.some((u) => (u.final ?? '').includes('one team') || (u.partial ?? '').includes('one team'))).toBe(false);
            expect(stats()).toEqual({ runs: 1, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0 });
            await finish();
        });

        it('PO 2026-12-25: a Focus take counts its live speech passes and times the slowest; an Open Mic take records none', async () => {
            await begin(400);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(2000);
            expect(window.__PRIVATE_FOCUS_DETECT__!.mainRunningSinceMs).toBeNull();
            expect(passTimes()).toEqual({ mainPasses: 2, mainLastMs: 400, mainMaxMs: 400, extraMaxMs: stats().runs === 1 ? 400 : 0 });
            await finish();
            await begin(400, undefined, false);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(2000);
            expect(passTimes()).toEqual({ mainPasses: 0, mainLastMs: 0, mainMaxMs: 0, extraMaxMs: 0 });
            await finish();
        });

        it('a live pass that fails, or ends after its take, is no longer shown as running and never touches the next take', async () => {
            const own = () => (privateWhisper as unknown as { focusDetectStats: FocusDetectionStats });
            const settles: { ok: (r: unknown) => void; fail: (e: Error) => void }[] = [];
            const running = async () => {
                await begin(0);
                mocks.transcribe.mockImplementation(() => new Promise((ok, fail) => { settles.push({ ok, fail }); }));
                frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(window.__PRIVATE_FOCUS_DETECT__!.mainRunningSinceMs).toEqual(expect.any(Number));
            };
            await running();
            settles.pop()!.fail(new Error('engine gone')); await vi.advanceTimersByTimeAsync(0);
            expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ mainRunningSinceMs: null, mainPasses: 0 });
            settles.splice(0);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            expect(settles).toHaveLength(1);
            // The next take has begun, with its own pass running, when the old pass ends.
            own().focusDetectStats = { ...emptyFocusDetectionStats(), mainRunningSinceMs: 123 };
            window.__PRIVATE_FOCUS_DETECT__ = { ...own().focusDetectStats };
            (privateWhisper as unknown as { finalizeTakeSeq: number }).finalizeTakeSeq += 1;
            settles.pop()!.ok(Result.ok('old words')); await vi.advanceTimersByTimeAsync(0);
            expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ mainRunningSinceMs: 123, mainPasses: 0 });
            mocks.transcribe.mockImplementation(async () => Result.ok('later words'));
            await finish();
        });

        it('Open Mic take (no Focus points): runs no marker decode and sends no detection text', async () => {
            await begin(0, undefined, false);
            const a = speech(batch().length); const b = speech(batch().length);
            frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(b); await vi.advanceTimersByTimeAsync(1000);
            // Only the two live decodes: no third, joined decode.
            expect(mocks.transcribe).toHaveBeenCalledTimes(2);
            const live = updates();
            expect(live.filter((u) => u.final).map((u) => u.final)).toEqual(['after that we will pilot the board with water', 'team before anyone else uses it']);
            expect(live.some((u) => u.focusDetectionText !== undefined)).toBe(false);
            expect(stats()).toEqual({ runs: 0, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0 });
            // The setting is per take: the next take on the same engine, as a Focus Points take, runs the pass again.
            await finish();
            mocks.transcribe.mockClear();
            await begin(0, undefined, true);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.transcribe).toHaveBeenCalledTimes(3);
            expect(stats()?.runs).toBe(1);
            await finish();
        });

        it('yields on a slow device: a decode that could still be running when the next live decode is due is skipped and counted', async () => {
            await begin(1500);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS + 1500);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000 + 1500);
            expect(mocks.transcribe).toHaveBeenCalledTimes(2);
            expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
            expect(stats()).toEqual({ runs: 0, skipped: 1, skippedWouldDelay: 1, overruns: 0, skippedAfterOverrun: 0 });
            await finish();
        });

        it('does nothing after a cut in quiet audio', async () => {
            await begin(0);
            const quietEnd = batch(); quietEnd.fill(0, quietEnd.length - Math.round(0.2 * SR));
            frame?.(quietEnd); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.transcribe).toHaveBeenCalledTimes(2);
            expect(stats()).toEqual({ runs: 0, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0 });
            await finish();
        });

        // Each call answers from `script` in order; `ms(audio)` is its cost on the fake clock. Records each call's start.
        const scripted = (script: string[], ms: (audio: Float32Array) => number) => {
            const calls: { atMs: number; samples: number; final: boolean }[] = [];
            mocks.transcribe.mockImplementation(async (audio: Float32Array, opts?: { final?: boolean }) => {
                calls.push({ atMs: performance.now(), samples: audio.length, final: opts?.final === true });
                const cost = ms(audio);
                if (cost > 0) await new Promise((r) => setTimeout(r, cost));
                return Result.ok(script.shift() ?? 'later words');
            });
            return calls;
        };

        it('never joins pieces across a gap: a tiny fragment dropped between two pieces clears the previous piece', async () => {
            await begin(0);
            const calls = scripted(['after that we will pilot the board with water', 'or', 'team before anyone else uses it', 'SHOULD NOT DECODE'], () => 0);
            const n = batch().length;
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            expect(calls.map((c) => c.samples)).toEqual([n, n, n]);
            expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
            expect(stats()).toEqual({ runs: 0, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0 });
            await finish();
        });

        it('control: a piece retained whole for retry keeps the join contiguous, so the pass decodes all three pieces', async () => {
            await begin(0);
            const calls = scripted(['after that we will pilot the board with water', '', 'team before anyone else uses it', 'pilot the board with one team before anyone else uses it'], () => 0);
            const n = batch().length;
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            expect(calls.map((c) => c.samples)).toEqual([n, n, 2 * n, 3 * n]);
            expect(updates().filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'pilot the board with one team before anyone else uses it' }]);
            await finish();
        });

        describe('nightly 52581830652: a cut between words is heard again only when the meaning check asks', () => {
            /** Speech that is cut at the short gap near its end: the piece ends quiet, but the speaker was still talking. */
            const gapped = () => { const f = short(); const at = Math.round(1.6 * SR); f.fill(0, at, at + Math.round(0.3 * SR)); return f; };
            const cuts = () => (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mock.calls
                .map((c) => (c[0] as { transcript: { focusCut?: { id: number; before: string; after: string } } }).transcript.focusCut).filter((c) => c !== undefined);
            const reread = () => { const { rereadsAsked, rereads } = window.__PRIVATE_FOCUS_DETECT__!; return { rereadsAsked, rereads }; };
            const twoPieces = async (costMs: number, focusTake = true, wait = 1000) => {
                await begin(0, undefined, focusTake);
                const calls = scripted(['On the board.', 'Every task has an owner.', 'On the board, every task has an owner.'], () => costMs);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS + costMs);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(wait + costMs);
                return calls;
            };

            it('offers both sides of the cut and decodes nothing until asked; asked, it hears both pieces once, apart from the transcript', async () => {
                const calls = await twoPieces(0);
                expect(calls).toHaveLength(2);
                expect(cuts()).toEqual([{ id: expect.any(Number), before: 'On the board.', after: 'Every task has an owner.' }]);
                privateWhisper.requestFocusReread(cuts()[0]!.id);
                privateWhisper.requestFocusReread(cuts()[0]!.id);
                await vi.advanceTimersByTimeAsync(0);
                expect(calls).toHaveLength(3);
                expect(calls[2]).toMatchObject({ samples: calls[0].samples + calls[1].samples, final: false });
                expect(updates().filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'On the board, every task has an owner.' }]);
                expect(updates().filter((u) => u.final).map((u) => u.final)).toEqual(['On the board.', 'Every task has an owner.']);
                expect(reread()).toEqual({ rereadsAsked: 1, rereads: 1 });
                await finish();
            });

            it('waits for a live decode that is running, and never runs beside one', async () => {
                const calls = await twoPieces(300);
                const id = cuts()[0]!.id;
                frame?.(gapped());
                for (let i = 0; i < 40 && calls.length < 3; i++) await vi.advanceTimersByTimeAsync(50);
                expect(calls).toHaveLength(3);
                privateWhisper.requestFocusReread(id);
                expect(calls).toHaveLength(3);
                await vi.advanceTimersByTimeAsync(300);
                expect(calls).toHaveLength(4);
                expect(calls[3].samples).toBe(calls[0].samples + calls[1].samples);
                expect(calls[3].atMs).toBeGreaterThanOrEqual(calls[2].atMs + 300);
                await finish();
            });

            it('an unknown cut, a stopped take and the next take hear nothing again', async () => {
                const calls = await twoPieces(0);
                const id = cuts()[0]!.id;
                privateWhisper.requestFocusReread(id + 1);
                await vi.advanceTimersByTimeAsync(0);
                expect(calls).toHaveLength(2);
                await finish();
                const stopped = calls.length;
                privateWhisper.requestFocusReread(id);
                await begin(0);
                const next = scripted([], () => 0);
                privateWhisper.requestFocusReread(id);
                await vi.advanceTimersByTimeAsync(0);
                expect(calls).toHaveLength(stopped);
                expect(next).toHaveLength(0);
                await finish();
            });

            describe('U16: the next cut arrives while the meaning check is still deciding about the last one', () => {
                const ACROSS_1 = 'On the board, every task has an owner.';
                const ACROSS_2 = 'Every task has an owner and one date.';
                /** `pieces` pieces of speech, so `pieces - 1` cuts; then whatever is heard again. */
                const spoken = async (pieces: number, again: string[], costMs = 0) => {
                    await begin(0);
                    const calls = scripted([...['On the board.', 'Every task has an owner.', 'And one date.', 'We start in May.'].slice(0, pieces), ...again], () => costMs);
                    for (let i = 0; i < pieces; i++) { frame?.(gapped()); await vi.advanceTimersByTimeAsync((i === 0 ? PRIV_STT.PROCESSING_INTERVAL_MS : 1000) + costMs); }
                    expect(calls).toHaveLength(pieces);
                    expect(cuts()).toHaveLength(pieces - 1);
                    return calls;
                };
                const heardAcross = () => updates().filter((u) => u.focusDetectionText !== undefined).map((u) => u.focusDetectionText);

                it('RED: the last cut can still be asked for, with its own two pieces and not the newer ones; then the newer cut too', async () => {
                    const calls = await spoken(3, [ACROSS_1, ACROSS_2]);
                    const [first, second] = cuts();
                    privateWhisper.requestFocusReread(first!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(4);
                    expect(calls[3]).toMatchObject({ samples: calls[0].samples + calls[1].samples, final: false });
                    expect(mocks.transcribe.mock.calls[3]![0]).not.toEqual(mocks.transcribe.mock.calls[2]![0]);
                    privateWhisper.requestFocusReread(second!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(5);
                    expect(calls[4].samples).toBe(calls[1].samples + calls[2].samples);
                    expect(heardAcross()).toEqual([ACROSS_1, ACROSS_2]);
                    expect(reread()).toEqual({ rereadsAsked: 2, rereads: 2 });
                    await finish();
                });

                it('each is heard once, and asking for the newer one gives up the older', async () => {
                    const calls = await spoken(3, [ACROSS_2]);
                    const [first, second] = cuts();
                    privateWhisper.requestFocusReread(second!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    privateWhisper.requestFocusReread(second!.id);
                    privateWhisper.requestFocusReread(first!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(4);
                    expect(heardAcross()).toEqual([ACROSS_2]);
                    await finish();
                });

                it('two live pieces later it is too old: it is not kept, and the newer cut still is', async () => {
                    const calls = await spoken(4, ['across the second cut']);
                    const [first, second] = cuts();
                    privateWhisper.requestFocusReread(first!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(4);
                    expect(reread()).toEqual({ rereadsAsked: 0, rereads: 0 });
                    privateWhisper.requestFocusReread(second!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(5);
                    await finish();
                });

                it('asked for while the piece that makes it too old is being decoded, it is not started', async () => {
                    const calls = await spoken(3, [], 300);
                    const first = cuts()[0]!.id;
                    frame?.(gapped());
                    for (let i = 0; i < 40 && calls.length < 4; i++) await vi.advanceTimersByTimeAsync(50);
                    expect(calls).toHaveLength(4);
                    privateWhisper.requestFocusReread(first);
                    await vi.advanceTimersByTimeAsync(300);
                    expect(calls).toHaveLength(4);
                    expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ rereadsAsked: 1, rereads: 0, rereadsSkipped: 1 });
                    await finish();
                });

                it('RED: both asked for while a live piece is being decoded: the newer one replaces the older, which is counted as not started; one extra decode, no queue', async () => {
                    const calls = await spoken(3, ['We start in May.', ACROSS_2], 300);
                    const [first, second] = cuts();
                    frame?.(gapped());
                    for (let i = 0; i < 40 && calls.length < 4; i++) await vi.advanceTimersByTimeAsync(50);
                    expect(calls).toHaveLength(4);
                    privateWhisper.requestFocusReread(first!.id);
                    privateWhisper.requestFocusReread(second!.id);
                    expect(calls).toHaveLength(4);
                    expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ rereadsAsked: 2, rereads: 0, rereadsSkipped: 1 });
                    await vi.advanceTimersByTimeAsync(700);
                    expect(calls).toHaveLength(5);
                    expect(calls[4].samples).toBe(calls[1].samples + calls[2].samples);
                    expect(calls[4].atMs).toBeGreaterThanOrEqual(calls[3].atMs + 300);
                    expect(heardAcross()).toEqual([ACROSS_2]);
                    expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ rereadsAsked: 2, rereads: 1, rereadsSkipped: 1 });
                    await finish();
                });

                it('with too much speech waiting it is not started', async () => {
                    const calls = await spoken(3, []);
                    const first = cuts()[0]!.id;
                    (privateWhisper as unknown as { bufferedSampleCount: number }).bufferedSampleCount = Math.round(PRIV_STT.LIVE_DECODE_CATCHUP_MAX_SECONDS * SR) + SR;
                    privateWhisper.requestFocusReread(first);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(3);
                    expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ rereads: 0, rereadsSkipped: 1 });
                    (privateWhisper as unknown as { bufferedSampleCount: number }).bufferedSampleCount = 0;
                    await finish();
                });

                it('Stop and the next take drop both, and one still being heard at Stop sends nothing', async () => {
                    const calls = await spoken(3, []);
                    const [first, second] = cuts();
                    await finish();
                    const stopped = calls.length;
                    for (const cut of [first, second]) privateWhisper.requestFocusReread(cut!.id);
                    await begin(0);
                    const next = scripted([], () => 0);
                    for (const cut of [first, second]) privateWhisper.requestFocusReread(cut!.id);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(calls).toHaveLength(stopped);
                    expect(next).toHaveLength(0);
                    await finish();
                    await spoken(3, [], 300);
                    privateWhisper.requestFocusReread(cuts().slice(-2)[0]!.id);
                    const stopping = privateWhisper.stop();
                    await vi.advanceTimersByTimeAsync(10_000); await stopping;
                    expect(heardAcross()).toEqual([]);
                    nowSpy?.mockRestore(); vi.useRealTimers();
                });
            });

            it('a second listen that ends after Stop sends nothing', async () => {
                await twoPieces(300);
                privateWhisper.requestFocusReread(cuts()[0]!.id);
                const stopping = privateWhisper.stop();
                await vi.advanceTimersByTimeAsync(10_000); await stopping;
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                nowSpy?.mockRestore(); vi.useRealTimers();
            });

            it('one that fails leaves the next live decode free to run', async () => {
                await twoPieces(0);
                mocks.transcribe.mockRejectedValueOnce(new Error('engine busy'));
                privateWhisper.requestFocusReread(cuts()[0]!.id);
                await vi.advanceTimersByTimeAsync(0);
                const before = mocks.transcribe.mock.calls.length;
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(1000);
                expect(mocks.transcribe.mock.calls.length).toBe(before + 1);
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                await finish();
            });

            it('a second listen that runs too long turns every extra decode off for the rest of the take, counted once', async () => {
                await begin(0);
                const n = gapped().length;
                const calls = scripted(['On the board.', 'Every task has an owner.'], (audio) => (audio.length > n * 1.5 ? 3100 : 0));
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(1000);
                privateWhisper.requestFocusReread(cuts()[0]!.id);
                await vi.advanceTimersByTimeAsync(3200);
                expect(stats()).toMatchObject({ overruns: 1 });
                const heard = calls.length, offered = cuts().length;
                for (let k = 0; k < 3; k++) { frame?.(gapped()); await vi.advanceTimersByTimeAsync(1000); }
                expect(calls.length).toBe(heard + 3);
                expect(cuts()).toHaveLength(offered);
                await finish();
            });

            it('one asked for while the device slowed down is not started', async () => {
                await twoPieces(0);
                const id = cuts()[0]!.id;
                const slow = scripted([], () => 2600);
                frame?.(gapped());
                for (let i = 0; i < 40 && slow.length < 1; i++) await vi.advanceTimersByTimeAsync(50);
                privateWhisper.requestFocusReread(id);
                await vi.advanceTimersByTimeAsync(2700);
                expect(slow).toHaveLength(1);
                expect(window.__PRIVATE_FOCUS_DETECT__).toMatchObject({ rereadsAsked: 1, rereads: 0, rereadsSkipped: 1 });
                await finish();
            });

            it('never offered: an Open Mic take, a pause at the cut, or a device too slow to hear it again within the limit', async () => {
                await twoPieces(0, false);
                expect(cuts()).toEqual([]);
                await finish();
                await begin(0);
                scripted([], () => 0);
                const paused = () => { const f = batch(); f.fill(0, f.length - Math.round(0.4 * SR)); return f; };
                frame?.(paused()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(paused()); await vi.advanceTimersByTimeAsync(1000);
                expect(cuts()).toEqual([]);
                await finish();
                await twoPieces(2600);
                expect(updates().filter((u) => u.final)).toHaveLength(2);
                expect(cuts()).toEqual([]);
                await finish();
            });
        });

        it('circuit breaker: one pass that overruns its budget turns the pass off for the rest of the take, counted', async () => {
            await begin(0);
            const n = batch().length;
            // Live decodes cost nothing, so the budget is the 1 s minimum fill; the one marker decode takes 1.5 s.
            const calls = scripted([], (audio) => (audio.length > n ? 1500 : 0));
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            for (let k = 0; k < 3; k++) { frame?.(batch()); await vi.advanceTimersByTimeAsync(2500); }
            expect(calls.filter((c) => c.samples > n)).toHaveLength(1);
            expect(calls.filter((c) => c.samples === n)).toHaveLength(4);
            expect(stats()).toEqual({ runs: 1, skipped: 2, skippedWouldDelay: 0, overruns: 1, skippedAfterOverrun: 2 });
            await finish();
        });

        it('a new take re-arms the pass after an overrun', async () => {
            await begin(0);
            const n = batch().length;
            scripted([], (audio) => (audio.length > n ? 1500 : 0));
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(2500);
            expect(stats()?.overruns).toBe(1);
            await finish();
            await begin(0);
            const calls = scripted([], () => 0);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            expect(calls.filter((c) => c.samples > n)).toHaveLength(1);
            expect(stats()).toEqual({ runs: 1, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0 });
            await finish();
        });

        it('Stop during a marker decode: no live or marker decode starts after Stop, and the final decode waits at most that one pass', async () => {
            await begin(0);
            const n = batch().length;
            const markerMs = 400;
            const calls = scripted(['after that we will pilot the board with water', 'team before anyone else uses it', 'pilot the board with one team before anyone else uses it', 'final words'],
                (audio) => (audio.length === 2 * n ? markerMs : 0));
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch());
            for (let i = 0; i < 40 && !calls.some((c) => c.samples === 2 * n && !c.final); i++) await vi.advanceTimersByTimeAsync(25);
            const marker = calls.find((c) => c.samples === 2 * n && !c.final);
            expect(marker).toBeDefined();
            frame?.(batch());
            const stopAtMs = performance.now();
            const callsBeforeStop = calls.length;
            const stopped = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(10_000);
            await stopped;
            const afterStop = calls.slice(callsBeforeStop);
            expect(afterStop.every((c) => c.final)).toBe(true);
            const finalCall = afterStop.find((c) => c.final);
            expect(finalCall).toBeDefined();
            // Bound: the in-flight marker decode ends by marker start + its cost, never later than the plan budget (1 s here).
            expect(finalCall!.atMs - stopAtMs).toBeLessThanOrEqual(markerMs);
            expect(finalCall!.atMs).toBeGreaterThanOrEqual(marker!.atMs + markerMs);
            expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
            nowSpy?.mockRestore(); vi.useRealTimers();
        });

        it('Stop to final transcript: an overrunning marker decode in flight adds only its remaining time, and the final decode never overlaps it', async () => {
            await begin(0);
            const n = batch().length;
            const markerMs = 1500; // over its 1 s budget: the worst case the circuit breaker allows once per take
            const finalMs = 300;
            const calls = scripted(['after that we will pilot the board with water', 'team before anyone else uses it', 'pilot the board with one team before anyone else uses it', 'final words'],
                (audio) => (audio.length === 2 * n ? markerMs : audio.length > 2 * n ? finalMs : 0));
            const finalAt: number[] = [];
            (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { replacesRollingTranscript?: boolean } }) => {
                if (u.transcript.replacesRollingTranscript) finalAt.push(performance.now());
            });
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch());
            for (let i = 0; i < 40 && !calls.some((c) => c.samples === 2 * n); i++) await vi.advanceTimersByTimeAsync(25);
            const marker = calls.find((c) => c.samples === 2 * n)!;
            await vi.advanceTimersByTimeAsync(20); // Stop lands just after the marker decode started: the worst moment
            frame?.(batch());
            const stopAtMs = performance.now();
            const stopped = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(10_000);
            await stopped;
            const finalCall = calls.find((c) => c.final)!;
            expect(finalCall.atMs).toBeGreaterThanOrEqual(marker.atMs + markerMs); // no overlap on the shared engine
            expect(finalAt).toHaveLength(1);
            const stopToFinalMs = finalAt[0] - stopAtMs;
            const markerRemainingMs = marker.atMs + markerMs - stopAtMs;
            // Everything Stop waits for: the rest of the one marker decode, then the final decode itself (+ the 10 ms drain poll).
            expect(stopToFinalMs).toBeLessThanOrEqual(markerRemainingMs + finalMs + 10);
            expect(stopToFinalMs).toBeGreaterThanOrEqual(markerRemainingMs + finalMs);
            nowSpy?.mockRestore(); vi.useRealTimers();
        });

        it('Stop then Retry while a marker decode overruns past the Stop drain cap: nothing of the old take reaches the new one', async () => {
            await begin(0);
            const n = batch().length;
            const markerMs = 8000; // past the 5 s drain cap, so Stop finalizes and Retry starts while it still runs
            const liveMs = 200;
            const finalMs = 300;
            const stopDrainCapMs = 5000; // PrivateWhisper's STOP_INFLIGHT_DRAIN_CAP_MS
            type Call = { atMs: number; endMs: number; samples: number; final: boolean; heldSlot: boolean };
            const calls: Call[] = [];
            let markers = 0;
            mocks.transcribe.mockImplementation(async (audio: Float32Array, opts?: { final?: boolean }) => {
                const call: Call = { atMs: performance.now(), endMs: 0, samples: audio.length, final: opts?.final === true, heldSlot: false };
                calls.push(call);
                const marker = !call.final && audio.length === 2 * n;
                const nth = marker ? ++markers : 0;
                const cost = call.final ? finalMs : marker ? (nth === 1 ? markerMs : 0) : liveMs;
                await new Promise((r) => setTimeout(r, cost));
                call.endMs = performance.now();
                // The decode slot must still be held by whoever issued this decode when it returns.
                call.heldSlot = (privateWhisper as unknown as { isProcessing: boolean }).isProcessing;
                return Result.ok(call.final ? 'final words' : marker ? (nth === 1 ? 'OLD TAKE pilot the board with one team' : 'pilot the board with one team before anyone else uses it') : 'live words');
            });
            const finals: string[] = [];
            (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string; replacesRollingTranscript?: boolean } }) => {
                if (u.transcript.replacesRollingTranscript) finals.push(u.transcript.final ?? '');
            });
            // Take A: two voiced pieces, so the marker decode starts; Stop lands just after it.
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS + liveMs);
            frame?.(batch());
            for (let i = 0; i < 80 && markers === 0; i++) await vi.advanceTimersByTimeAsync(25);
            const oldMarker = calls.find((c) => !c.final && c.samples === 2 * n)!;
            expect(oldMarker).toBeDefined();
            await vi.advanceTimersByTimeAsync(20);
            frame?.(batch());
            const stopped = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(stopDrainCapMs + finalMs + 100);
            await stopped;
            // Take A's final transcript was emitted, from a final decode that started while the marker decode still ran.
            expect(finals).toEqual(['final words']);
            const finalCall = calls.find((c) => c.final)!;
            expect(finalCall.atMs).toBeLessThan(oldMarker.atMs + markerMs);
            // Retry: take B starts on the same instance while take A's marker decode is still in flight.
            const retryAtMs = performance.now();
            expect(retryAtMs).toBeLessThan(oldMarker.atMs + markerMs);
            await privateWhisper.start({ state: 'ready', sampleRate: SR, onFrame: vi.fn((cb: (f: Float32Array) => void) => { frame = cb; return () => { }; }),
                offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream() } as MicStream);
            (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = 'existing committed words';
            frame?.(batch());
            for (let t = 0; t < 4000; t += PRIV_STT.PROCESSING_INTERVAL_MS) await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(2500);
            // Take A's marker text never reached take B; take B's own marker pass ran (its breaker was not tripped by A).
            expect(updates().filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'pilot the board with one team before anyone else uses it' }]);
            expect(stats()).toEqual({ runs: 1, skipped: 0, skippedWouldDelay: 0, overruns: 0, skippedAfterOverrun: 0 });
            const oldMarkerEndMs = oldMarker.atMs + markerMs;
            const takeB = calls.filter((c) => !c.final && c.atMs >= retryAtMs);
            // No take B decode started while take A's decode held the slot, and no two live or marker decodes ever overlapped.
            expect(takeB.length).toBeGreaterThanOrEqual(3);
            expect(takeB.every((c) => c.atMs >= oldMarkerEndMs)).toBe(true);
            const live = calls.filter((c) => !c.final).sort((a, b) => a.atMs - b.atMs);
            for (let i = 1; i < live.length; i++) expect(live[i].atMs).toBeGreaterThanOrEqual(live[i - 1].endMs);
            // Take A's cleanup never released a decode take B had in flight.
            expect(calls.filter((c) => !c.final).every((c) => c.heldSlot)).toBe(true);
            await finish();
        });

        it('control: Stop then Retry while a main live decode is stuck past the Stop drain cap: its text never reaches the new take', async () => {
            await begin(0);
            const decodeMs = 8000; // a live decode stuck past the 5 s drain cap
            const finalMs = 300;
            const stopDrainCapMs = 5000; // PrivateWhisper's STOP_INFLIGHT_DRAIN_CAP_MS
            type Call = { atMs: number; endMs: number; final: boolean; heldSlot: boolean };
            const calls: Call[] = [];
            mocks.transcribe.mockImplementation(async (_audio: Float32Array, opts?: { final?: boolean }) => {
                const call: Call = { atMs: performance.now(), endMs: 0, final: opts?.final === true, heldSlot: false };
                calls.push(call);
                const first = calls.length === 1;
                await new Promise((r) => setTimeout(r, call.final ? finalMs : first ? decodeMs : 200));
                call.endMs = performance.now();
                call.heldSlot = (privateWhisper as unknown as { isProcessing: boolean }).isProcessing;
                return Result.ok(call.final ? 'final words' : first ? 'OLD TAKE live words' : 'new take words');
            });
            let inRetry = false;
            const afterRetry: { final?: string; partial?: string; focusDetectionText?: string }[] = [];
            const finals: string[] = [];
            (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string; partial?: string; focusDetectionText?: string; replacesRollingTranscript?: boolean } }) => {
                if (u.transcript.replacesRollingTranscript) finals.push(u.transcript.final ?? '');
                if (inRetry) afterRetry.push(u.transcript);
            });
            frame?.(batch());
            for (let i = 0; i < 80 && calls.length === 0; i++) await vi.advanceTimersByTimeAsync(25);
            const stuck = calls[0];
            expect(stuck).toBeDefined();
            await vi.advanceTimersByTimeAsync(20);
            frame?.(batch());
            const stopped = privateWhisper.stop();
            await vi.advanceTimersByTimeAsync(stopDrainCapMs + finalMs + 100);
            await stopped;
            expect(finals).toEqual(['final words']);
            // Retry: take B starts while take A's live decode is still running.
            expect(performance.now()).toBeLessThan(stuck.atMs + decodeMs);
            inRetry = true;
            await privateWhisper.start({ state: 'ready', sampleRate: SR, onFrame: vi.fn((cb: (f: Float32Array) => void) => { frame = cb; return () => { }; }),
                offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream() } as MicStream);
            frame?.(batch());
            for (let t = 0; t < 5000; t += PRIV_STT.PROCESSING_INTERVAL_MS) await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            const said = afterRetry.map((u) => `${u.final ?? ''} ${u.partial ?? ''} ${u.focusDetectionText ?? ''}`).join(' | ');
            expect(said).not.toContain('OLD TAKE');
            expect((privateWhisper as unknown as { currentTranscript: string }).currentTranscript).not.toContain('OLD TAKE');
            // Take B still transcribes once the stuck decode has returned (its first text shows as provisional), one decode at a time.
            expect(afterRetry.some((u) => (u.partial ?? u.final) === 'new take words')).toBe(true);
            const live = calls.filter((c) => !c.final).sort((a, b) => a.atMs - b.atMs);
            for (let i = 1; i < live.length; i++) expect(live[i].atMs).toBeGreaterThanOrEqual(live[i - 1].endMs);
            expect(live.every((c) => c.heldSlot)).toBe(true);
            await finish();
        });

        it('runs only on the shipping transformers.js engine', async () => {
            await begin(0, 'transformers-js-v4');
            frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
            frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.transcribe).toHaveBeenCalledTimes(2);
            expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
            await finish();
        });

        describe('word-safe cut', () => {
            // A voiced piece with a short gap between two words ending `beforeEnd` seconds before its end.
            const gapped = (beforeEnd = 0.25, a = batch()) => {
                a.fill(0, a.length - Math.round((beforeEnd + 0.08) * SR), a.length - Math.round(beforeEnd * SR));
                return a;
            };
            const audioCalls = () => mocks.transcribe.mock.calls.map((c) => ({ audio: c[0] as Float32Array, final: (c[1] as { final?: boolean } | undefined)?.final === true }));

            it.each([0.25, 1.2])('cuts a voiced piece at the gap between words %s s before its end and decodes the rest first in the next piece, nothing lost or repeated', async (beforeEnd) => {
                await begin(0);
                scripted([], () => 0);
                const a = gapped(beforeEnd); const b = batch();
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                const live = audioCalls().filter((c) => !c.final);
                const head = live[0].audio;
                expect(head.length).toBeLessThan(a.length);
                expect(a.length - head.length).toBeLessThanOrEqual(Math.round(WORD_SAFE_SEARCH_SECONDS * SR));
                expect(a[head.length]).toBe(0); // the cut is inside the gap
                expect(head).toEqual(a.slice(0, head.length));
                // The next live decode starts with the carried audio, then the new piece, which has no gap and is decoded whole.
                const next = live[1].audio;
                expect(next).toEqual(Float32Array.from([...a.slice(head.length), ...b]));
                expect(head.length + next.length).toBe(a.length + b.length);
                await finish();
            });

            it('continuous speech with no pause is decoded whole every time: live text is never held past the wait limit', async () => {
                await begin(0);
                scripted([], () => 0);
                const n = batch().length; // the longest a piece waits
                for (let k = 0; k < 4; k++) { frame?.(batch()); await vi.advanceTimersByTimeAsync(k === 0 ? PRIV_STT.PROCESSING_INTERVAL_MS : 1000); }
                // Marker decodes hold two pieces; every live decode holds one whole piece, never a cut one.
                expect(audioCalls().filter((c) => !c.final && c.audio.length <= n).map((c) => c.audio.length)).toEqual([n, n, n, n]);
                expect(updates().filter((u) => u.final !== undefined || u.partial !== undefined).length).toBeGreaterThanOrEqual(4);
                await finish();
            });

            it.each([['failed', () => Result.err(new Error('decode failed'))], ['gave no words', () => Result.ok('')], ['threw', () => { throw new Error('worker gone'); }]])('no live draft outlives Stop when the final decode %s', async (_name, final) => {
                await begin(0);
                const drafts = () => (privateWhisper as unknown as { livePieces: unknown[] }).livePieces;
                frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(drafts()).toHaveLength(1);
                mocks.transcribe.mockImplementation(async () => final());
                const stopped = privateWhisper.stop().catch(() => undefined);
                await vi.advanceTimersByTimeAsync(10_000); await stopped;
                expect(drafts()).toEqual([]);
                nowSpy?.mockRestore(); vi.useRealTimers();
            });

            it('U08 Focus Points: 2.25 s pieces with no pause are decoded once, at the limit, and Stop and Retry lose and repeat nothing', async () => {
                const said = (level: number) => new Float32Array(short().length).fill(level);
                await begin(0);
                scripted([], () => 0);
                const pieces = [0.41, 0.42, 0.43, 0.44, 0.45].map(said);
                const whole = (parts: Float32Array[]) => Float32Array.from(parts.flatMap((part) => [...part]));
                const live = () => audioCalls().filter((c) => !c.final && c.audio.length <= 2 * short().length).map((c) => c.audio);
                for (const [i, piece] of pieces.entries()) {
                    frame?.(piece); await vi.advanceTimersByTimeAsync(1000);
                    expect(live(), `after piece ${i + 1}`).toHaveLength(Math.floor((i + 1) / 2)); // none before the limit, one at it
                }
                expect(live()).toEqual([whole(pieces.slice(0, 2)), whole(pieces.slice(2, 4))]);
                await finish(); // Stop while the fifth piece is still waiting
                const finals = audioCalls().filter((c) => c.final).map((c) => c.audio);
                expect(finals).toEqual([whole(pieces)]);
                mocks.transcribe.mockClear();
                await begin(0); // Retry
                scripted([], () => 0);
                const next = [0.51, 0.52].map(said);
                for (const piece of next) { frame?.(piece); await vi.advanceTimersByTimeAsync(1000); }
                expect(live()).toEqual([whole(next)]);
                await finish();
            });

            it('U08 Focus Points: later speech waits for a pause, or for the limit; the first words never wait', async () => {
                await begin(0);
                scripted([], () => 0);
                const a = short(); const b = short();
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()).toHaveLength(0); // still mid-word
                frame?.(b); await vi.advanceTimersByTimeAsync(1000); // past the limit: decoded whole
                expect(audioCalls()[0].audio).toEqual(Float32Array.from([...a, ...b]));
                await finish();
                mocks.transcribe.mockClear();
                await begin(0);
                (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = '';
                scripted([], () => 0);
                frame?.(short()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()).toHaveLength(1);
                await finish();
            });

            it.each([[true, { textKey: expect.any(String), at: [{ word: 7, seconds: expect.any(Number) }] }], [false, undefined]])('U15: the finished transcript says where the speaker paused, in a Focus Points take only (%s)', async (focus, pauses) => {
                await begin(0, undefined, focus);
                scripted(['Thank you all for coming in today.', 'We will win back our customers.', 'Thank you all for coming in today We will win back our customers'], () => 0);
                const ended = () => { const f = short(); f.fill(0, f.length - Math.round(0.3 * SR)); return f; };
                frame?.(ended()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(ended()); await vi.advanceTimersByTimeAsync(1000);
                await finish();
                const finished = updates().filter((u) => (u as { replacesRollingTranscript?: boolean }).replacesRollingTranscript);
                expect(finished).toHaveLength(1);
                expect((finished[0] as { pauses?: unknown }).pauses).toEqual(pauses);
                expect((privateWhisper as unknown as { livePieces: unknown[] }).livePieces, 'the live drafts are not kept').toEqual([]);
            });

            it.each([['a silence', 0.6, [{ word: 7, seconds: expect.any(Number) }]], ['CONTROL: a short gap inside a phrase', 0.14, undefined]] as const)('U15: a piece cut in %s', async (_name, quiet, at) => {
                await begin(0);
                scripted(['Thank you all for coming in today.', 'We will win back our customers.', 'Thank you all for coming in today We will win back our customers'], () => 0);
                // The next sentence has already begun when the piece is taken, so it is cut and the rest is carried.
                const f = batch(3); const from = Math.round(2.2 * SR); f.fill(0, from, from + Math.round(quiet * SR));
                frame?.(f); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()[0].audio.length, 'cut in the middle of the quiet').toBe(from + Math.round((quiet / 2) * SR));
                const rest = short(); rest.fill(0, rest.length - Math.round(0.3 * SR));
                frame?.(rest); await vi.advanceTimersByTimeAsync(1000);
                await finish();
                const finished = updates().filter((u) => (u as { replacesRollingTranscript?: boolean }).replacesRollingTranscript);
                expect((finished[0] as { pauses?: { at: unknown } }).pauses?.at).toEqual(at);
            });

            it('U08 Open Mic: speech that goes on waits for a pause, nothing is lost or repeated, and the next take starts empty', async () => {
                await begin(0, undefined, false);
                scripted([], () => 0);
                const a = short(); const b = short(); b.fill(0, Math.round(0.4 * SR), Math.round(0.7 * SR));
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()).toHaveLength(0); // still mid-word
                frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                const head = audioCalls()[0].audio;
                expect(head).toEqual(Float32Array.from([...a, ...b]).slice(0, head.length));
                expect(head[head.length - 1]).toBe(0); // cut inside the pause
                // Stop while the rest is held: the final decode still has the whole take.
                await finish();
                const whole = audioCalls().filter((c) => c.final).reduce((n, c) => n + c.audio.length, 0);
                expect(whole).toBeGreaterThanOrEqual(a.length + b.length);
                mocks.transcribe.mockClear();
                await begin(0, undefined, false);
                scripted([], () => 0);
                const c = short(); c.fill(0, c.length - Math.round(0.2 * SR));
                frame?.(c); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()[0].audio).toEqual(c);
                await finish();
            });

            it('U08: a lone "um" after the first words shows live; another tiny fragment still does not', async () => {
                await begin(0, undefined, false);
                scripted(['our main goal is to win back customers', 'Um.', 'or'], () => 0);
                const quietEnd = () => { const q = batch(); q.fill(0, q.length - Math.round(0.2 * SR)); return q; };
                frame?.(quietEnd()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                for (let k = 0; k < 2; k++) { frame?.(quietEnd()); await vi.advanceTimersByTimeAsync(1000); }
                expect(updates().filter((u) => u.final !== undefined).map((u) => u.final)).toEqual(['our main goal is to win back customers', 'Um.']);
                await finish();
            });

            describe('U08: soft speech after the first words', () => {
                /** Words of 0.2 s, 0.08 s apart, from `from` to `to` seconds of `seconds`, over a quiet room. */
                const said = (seconds: number, from: number, to: number, loudness: number) => Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => {
                    const t = i / SR;
                    return (i % 2 ? 1 : -1) * (t >= from && t < to && (t - from) % 0.28 < 0.2 ? loudness : 0.0016);
                });
                const after = async (audio: Float32Array, text: string, endOfFirst = 0) => {
                    await begin(0, undefined, false);
                    scripted(['our main goal is to win back customers', text], () => 0);
                    const first = batch(); first.fill(0, first.length - Math.round(0.2 * SR)); first.fill(endOfFirst, first.length - Math.round(0.18 * SR), first.length - Math.round(0.12 * SR));
                    frame?.(first); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    frame?.(audio); await vi.advanceTimersByTimeAsync(1000);
                    const shown = updates().filter((u) => u.final !== undefined).map((u) => u.final).slice(1);
                    await finish();
                    return shown;
                };

                it('a soft sentence well above the room shows live', async () => {
                    expect(await after(said(5, 0.5, 4, 0.035), 'This part is spoken quietly.')).toEqual(['This part is spoken quietly.']);
                });

                it('CONTROL: a steady noise of the same loudness is still not decoded', async () => {
                    expect(await after(new Float32Array(5 * SR).fill(0.025), 'words nobody said')).toEqual([]);
                });

                it('PO 12-30: a sentence softer than the fixed level shows live too', async () => {
                    expect(await after(said(5, 0.5, 3, 0.013), 'This part is spoken quietly.')).toEqual(['This part is spoken quietly.']);
                });

                it.each([
                    ['a take spoken quietly from its first word shows its words', () => said(4, 0.5, 2.5, 0.013), /good morning everyone/],
                    ['CONTROL: words invented over a steady noise of the same loudness stay hidden', () => new Float32Array(4 * SR).fill(0.0078), /^$/],
                ] as const)('PO 12-30, blank live text: %s', async (_name, audio, shows) => {
                    await begin(0, undefined, false);
                    (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = '';
                    scripted(['good morning everyone and thank you'], () => 0);
                    const piece = audio();
                    expect(Math.sqrt(piece.reduce((sum, v) => sum + v * v, 0) / piece.length), 'under the fixed level').toBeLessThan(0.01);
                    frame?.(piece); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS + 1000);
                    expect(audioCalls().filter((c) => !c.final).length, 'the app did listen to it').toBeGreaterThan(0);
                    const text = updates().map((u) => u.partial ?? u.final ?? '').join(' ');
                    expect(text.trim()).toMatch(shows);
                    await finish();
                });

                /** A quiet take from its first word: what was confirmed, and how much audio each live decode was given. */
                const quietTake = async (pieces: Float32Array[], texts: string[]) => {
                    await begin(0, undefined, false);
                    (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = '';
                    scripted([...texts], () => 0);
                    for (const piece of pieces) { frame?.(piece); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS + 1000); }
                    const got = { confirmed: updates().map((u) => u.final).filter(Boolean), draft: updates().map((u) => u.partial ?? '').join('|'), decoded: audioCalls().filter((c) => !c.final).map((c) => c.audio.length) };
                    await finish();
                    return got;
                };
                const LINES = ['good morning everyone and thank you', 'our main goal this quarter is clear', 'we will answer every call today'];
                const noise = () => new Float32Array(4 * SR).fill(0.0078);

                it('PO 12-30: a quiet take is confirmed after three sentences of its own, and no sentence is heard or shown twice', async () => {
                    const spoken = LINES.map(() => said(4, 0.5, 2.5, 0.013));
                    const { confirmed, decoded } = await quietTake(spoken, LINES);
                    expect(confirmed).toEqual([LINES.join(' ')]);
                    expect(decoded).toEqual(spoken.map((piece) => piece.length));
                });

                it.each([
                    ['the same words again and again over quiet speech-like sound', () => LINES.map(() => said(4, 0.5, 2.5, 0.013)), ['thanks for watching this video']],
                    ['one quiet sentence, then words invented over a steady noise', () => [said(4, 0.5, 2.5, 0.013), noise(), noise(), noise()], LINES],
                ] as const)('PO 12-30 CONTROL, never confirmed: %s', async (_name, pieces, texts) => {
                    const script = pieces().map((_, i) => texts[i % texts.length]);
                    const { confirmed, draft } = await quietTake(pieces(), script);
                    expect(draft, 'the first sentence is on screen as a draft').toContain(script[0]);
                    expect(confirmed).toEqual([]);
                });

                it('a lone "Yes" with quiet on both sides shows live', async () => {
                    expect(await after(said(2.5, 0.8, 1.28, 0.3), 'Yes.')).toEqual(['Yes.']);
                });

                it('CONTROL: the same text from a sound that runs on from another is still dropped', async () => {
                    expect(await after(said(2.5, 0, 0.48, 0.3), 'Yes.', 0.02)).toEqual([]);
                });

                it('a lone word that starts its piece gets back the quiet the piece before took, and shows live', async () => {
                    const word = said(2.5, 0.04, 0.52, 0.3);
                    expect(await after(word, 'Yes.')).toEqual(['Yes.']);
                    const live = audioCalls().filter((c) => !c.final);
                    const heard: Float32Array = live[live.length - 1].audio;
                    expect(heard.length).toBe(word.length + LEAD_IN_SAMPLES);
                    expect(heard.slice(LEAD_IN_SAMPLES)).toEqual(word);
                    expect(heard.slice(0, LEAD_IN_SAMPLES).every((v) => v === 0)).toBe(true);
                });
            });

            it('a piece that already ends quietly is decoded whole', async () => {
                await begin(0);
                scripted([], () => 0);
                const quietEnd = batch(); quietEnd.fill(0, quietEnd.length - Math.round(0.2 * SR));
                frame?.(quietEnd); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()[0].audio.length).toBe(quietEnd.length);
                await finish();
            });

            it('Open Mic take: a short gap inside a phrase is waited past, then takes the ordinary cut at the limit, and no marker decode runs', async () => {
                await begin(0, undefined, false);
                scripted([], () => 0);
                const a = gapped(0.25, short()); const b = short(); // 4.5 s with one 80 ms gap: past the 4 s limit once b is in
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()).toHaveLength(0);
                frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                const live = audioCalls().filter((c) => !c.final);
                expect(live[0].audio).toEqual(a.slice(0, live[0].audio.length));
                expect(a[live[0].audio.length]).toBe(0);
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                await finish();
            });

            it('never cuts a piece retained for retry: the retried audio is decoded whole with the new audio', async () => {
                await begin(0);
                const calls = scripted(['', 'team before anyone else uses it'], () => 0);
                const a = batch(); const b = gapped();
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                expect(calls.filter((c) => !c.final).map((c) => c.samples)).toEqual([a.length, a.length + b.length]);
                await finish();
            });

            describe('#2174 slow device: the first-commit cut and the numeric-loop retry', () => {
                // begin() starts from a committed transcript; these takes have none yet.
                const noCommitYet = () => { (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = ''; };
                const join = (...parts: Float32Array[]) => Float32Array.from(parts.flatMap((p) => [...p]));

                it('the committing decode (retried audio plus new audio) is cut at the gap between words, and the rest leads the next live decode', async () => {
                    await begin(0);
                    noCommitYet();
                    scripted(['here is our plan for a better', 'here is our plan for a better weekly handoff first', 'updates get lost across scattered tools'], () => 0);
                    const a = batch(); const b = gapped(); const c = batch();
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS); // held: first agreement round
                    frame?.(b); await vi.advanceTimersByTimeAsync(1000); // retried `a` + `b`: agrees, commits
                    frame?.(c); await vi.advanceTimersByTimeAsync(1000);
                    const live = audioCalls().filter((c) => !c.final);
                    expect(live[0].audio).toEqual(a); // no gap near its end: decoded whole
                    const ab = join(a, b);
                    const head = live[1].audio;
                    expect(head.length).toBeLessThan(ab.length);
                    expect(ab.length - head.length).toBeLessThanOrEqual(Math.round(WORD_SAFE_SEARCH_SECONDS * SR));
                    expect(ab[head.length]).toBe(0); // the cut is inside the gap
                    expect(head).toEqual(ab.slice(0, head.length));
                    // The first transcript committed from the cut decode, and the next live decode starts with the carried audio.
                    expect(updates().some((u) => (u.final ?? '').startsWith('here is our plan for a better'))).toBe(true);
                    expect(live[2].audio).toEqual(join(ab.slice(head.length), c));
                    expect(head.length + live[2].audio.length).toBe(a.length + b.length + c.length);
                    await finish();
                });

                it('a held decode that is cut keeps the order: its retry is the head, then the carry, then new audio, nothing lost or repeated', async () => {
                    await begin(0);
                    noCommitYet();
                    scripted(['here is our plan', 'here is our plan for a better weekly handoff first', 'updates get lost'], () => 0);
                    const a = short(); const g = gapped(0.25, short()); const c = short();
                    frame?.(a); frame?.(g); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS); // held: first agreement round
                    const ag = join(a, g);
                    const head = audioCalls()[0].audio;
                    expect(head.length).toBeLessThan(ag.length);
                    expect(ag[head.length]).toBe(0);
                    frame?.(c); await vi.advanceTimersByTimeAsync(1000);
                    const live = audioCalls().filter((c) => !c.final);
                    // The retry decode holds the whole take so far, in order: the retained head, the carry and the new piece.
                    expect(live[1].audio).toEqual(join(ag, c));
                    await finish();
                });

                it('a decode too short to commit after a cut (under 2 s) is decoded whole', async () => {
                    await begin(0);
                    noCommitYet();
                    scripted([], () => 0);
                    const g = gapped(0.25, short()); // 2.25 s; a cut in its gap would leave about 1.96 s
                    expect(g.length - Math.round(0.29 * SR)).toBeLessThan(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * SR);
                    frame?.(g); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    expect(audioCalls()[0].audio).toEqual(g);
                    await finish();
                });

                it('after the first commit, a carry-led decode that loops into numbers is decoded again with the next piece, so its words are not lost', async () => {
                    await begin(0);
                    scripted(['after that we will', 'that we will pilot the board with 1,2,3,3,3,3,3', 'that we will pilot the board with one team before anyone else uses it'], () => 0);
                    const a = gapped(); const b = batch(); const c = short();
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    frame?.(b); await vi.advanceTimersByTimeAsync(1000); // carry + b: loops into numbers
                    frame?.(c); await vi.advanceTimersByTimeAsync(1000);
                    const live = audioCalls().filter((c) => !c.final);
                    const head = live[0].audio.length;
                    expect(head).toBeLessThan(a.length);
                    expect(live[1].audio).toEqual(join(a.slice(head), b));
                    // The looped piece leads the next decode, followed by the new piece: nothing lost, reordered or repeated.
                    expect(live[2].audio).toEqual(join(a.slice(head), b, c));
                    const finals = updates().filter((u) => u.final).map((u) => u.final);
                    expect(finals).toEqual(['after that we will', 'that we will pilot the board with one team before anyone else uses it']);
                    expect(finals.some((f) => /\d/.test(f ?? ''))).toBe(false);
                    // The marker decode after that commit joins the take's pieces once each, in order: no audio twice.
                    expect(live[3].audio).toEqual(join(a, b, c));
                    await finish();
                });

                it('if the second decode loops too, only the words before the loop are kept, and the take goes on', async () => {
                    await begin(0);
                    // The fourth decode is the marker decode after the trimmed commit.
                    scripted(['after that we will', 'that we will pilot the board with 1,2,3,3,3,3,3', 'that we will pilot the board with one 2,3,3,3,3,3', 'marker text', 'before anyone else uses it'], () => 0);
                    const a = gapped(); const b = batch(); const c = short(); const d = batch();
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                    frame?.(c); await vi.advanceTimersByTimeAsync(1000);
                    frame?.(d); await vi.advanceTimersByTimeAsync(1000);
                    const live = audioCalls().filter((c) => !c.final);
                    expect(live[2].audio).toEqual(join(a.slice(live[0].audio.length), b, c));
                    expect(live[3].audio).toEqual(join(a, b, c));
                    // No third try: the piece after the trimmed decode is decoded on its own.
                    expect(live[4].audio).toEqual(d);
                    const finals = updates().filter((u) => u.final).map((u) => u.final);
                    expect(finals).toEqual(['after that we will', 'that we will pilot the board with one', 'before anyone else uses it']);
                    await finish();
                });

                it('a number really repeated ("7, 7, 7, 7") is kept when two decodes of its audio agree', async () => {
                    await begin(0);
                    scripted(['after that we will', 'read the code 7, 7, 7, 7', 'read the code 7, 7, 7, 7, 7.', 'marker text', 'before anyone else uses it'], () => 0);
                    const a = gapped(); const b = batch(); const c = short(); const d = batch();
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                    // One decode alone proves nothing: the words are held for the second, not dropped or shown.
                    expect(updates().filter((u) => u.final).map((u) => u.final)).toEqual(['after that we will']);
                    frame?.(c); await vi.advanceTimersByTimeAsync(1000);
                    frame?.(d); await vi.advanceTimersByTimeAsync(1000);
                    const finals = updates().filter((u) => u.final).map((u) => u.final);
                    expect(finals).toEqual(['after that we will', 'read the code 7, 7, 7, 7, 7.', 'before anyone else uses it']);
                    await finish();
                });

                describe('quiet speech that ends in a repeated number, then a pause', () => {
                    // Loud enough to be held for a second decode (0.03), quiet enough that the pause after it averages under the pause gate.
                    const quiet = () => new Float32Array(batch().length).fill(0.035);
                    const pause = () => new Float32Array(2 * SR);
                    const quietTake = async (texts: string[]) => {
                        await begin(0);
                        scripted(texts, () => 0);
                        (privateWhisper as unknown as { pauseDetector: { isMeaningfullySilent(): boolean } }).pauseDetector.isMeaningfullySilent = () => true;
                        frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                        frame?.(quiet()); await vi.advanceTimersByTimeAsync(1000);
                    };
                    const shown = () => updates().filter((u) => u.final).map((u) => u.final);

                    it('CASUALTY: the words are still shown live, not lost in the pause', async () => {
                        await quietTake(['after that we will', 'read the code 7, 7, 7, 7', 'read the code 7, 7, 7, 7', 'marker text']);
                        expect(shown()).toEqual(['after that we will']); // held for its second decode
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        expect(shown()).toEqual(['after that we will', 'read the code 7, 7, 7, 7']);
                        await finish();
                    });

                    it.each([['comes back empty', ''], ['hears only a noise tag', '[BLANK_AUDIO]']])('a second decode that %s confirms no number: only the words before it are shown, once', async (_name, second) => {
                        await quietTake(['after that we will', 'read the code 7, 7, 7, 7', second, 'marker text']);
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        expect(shown()).toEqual(['after that we will', 'read the code']);
                        await finish();
                    });

                    it('CONTROL: with no words before the numbers, an empty second decode shows nothing', async () => {
                        await quietTake(['after that we will', '7, 7, 7, 7', '', 'marker text']);
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        expect(shown()).toEqual(['after that we will']);
                        await finish();
                    });

                    it('CONTROL: two decodes that differ are still a decoder loop, so no number is shown', async () => {
                        await quietTake(['after that we will', 'pilot the board with 1,2,3,3,3,3,3', 'pilot the board with one 2,3,3,3,3,3', 'marker text']);
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        expect(shown()).toEqual(['after that we will', 'pilot the board with one']);
                        await finish();
                    });

                    it('CONTROL: a pause with nothing held is still never decoded', async () => {
                        await quietTake(['after that we will', 'before anyone else uses it', 'marker text']);
                        const before = audioCalls().length;
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        frame?.(pause()); await vi.advanceTimersByTimeAsync(2000);
                        expect(audioCalls().length).toBe(before);
                        await finish();
                    });
                });

                it('a spoken list of different numbers is emitted at once, with no second decode', async () => {
                    await begin(0);
                    scripted(['after that we will', 'hire in groups of 10, 20, 30.', 'marker text'], () => 0);
                    const a = gapped(); const b = batch();
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                    expect(updates().filter((u) => u.final).map((u) => u.final)).toEqual(['after that we will', 'hire in groups of 10, 20, 30.']);
                    await finish();
                });

                it('control: a carry-led silence hallucination ("Thank you.") is still dropped, not decoded again', async () => {
                    await begin(0);
                    scripted(['after that we will', 'Thank you.', 'before anyone else uses it'], () => 0);
                    const a = gapped(); const b = batch(); const c = batch();
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                    frame?.(c); await vi.advanceTimersByTimeAsync(1000);
                    const live = audioCalls().filter((c) => !c.final);
                    expect(live[2].audio).toEqual(c);
                    expect(updates().filter((u) => u.final).map((u) => u.final)).toEqual(['after that we will', 'before anyone else uses it']);
                    await finish();
                });

                it('Open Mic take on a first visit: a start that begins with speech from before the model was ready waits for a pause too, and waiting spends no cold-start decode', async () => {
                    await begin(0, undefined, false);
                    noCommitYet();
                    const engine = privateWhisper as unknown as { coldStartBacklog: boolean; coldStartDecodes: number };
                    engine.coldStartBacklog = true; engine.coldStartDecodes = 0;
                    scripted(['here is our plan', 'here is our plan for a better weekly handoff first'], () => 0);
                    const said = (seconds: number, from: number, to: number) => new Float32Array(Math.round(seconds * SR)).fill(0.5).fill(0, Math.round(from * SR), Math.round(to * SR));
                    frame?.(said(4.7, 4.4, 4.7)); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    expect(audioCalls().map((c) => c.audio.length)).toEqual([Math.round(4.7 * SR)]);
                    frame?.(said(1.5, 0, 0)); await vi.advanceTimersByTimeAsync(2000);
                    expect(audioCalls()).toHaveLength(1); // mid-word: many checks, no decode
                    expect(engine.coldStartDecodes).toBe(1);
                    frame?.(said(1, 0.5, 1)); await vi.advanceTimersByTimeAsync(1000);
                    expect(audioCalls()[1].audio.length).toBe(Math.round(7.2 * SR)); // the opening, whole, plus the new sentence
                    await finish();
                });

                it('Open Mic take: the first words are confirmed with new speech, never by hearing the same audio twice', async () => {
                    await begin(0, undefined, false);
                    noCommitYet();
                    scripted(['here is our plan', 'here is our plan for a better weekly handoff first'], () => 0);
                    const said = (seconds: number, from: number, to: number) => new Float32Array(Math.round(seconds * SR)).fill(0.5).fill(0, Math.round(from * SR), Math.round(to * SR));
                    frame?.(said(2.6, 2.1, 2.4)); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    const first = audioCalls()[0].audio;
                    frame?.(said(0.6, 0, 0)); await vi.advanceTimersByTimeAsync(1000);
                    expect(audioCalls()).toHaveLength(1); // nothing new to hear up to a pause yet
                    frame?.(said(2, 1.4, 1.8)); await vi.advanceTimersByTimeAsync(1000);
                    const second = audioCalls()[1].audio;
                    expect(second.length).toBeGreaterThan(first.length + SR);
                    expect(second.slice(0, first.length)).toEqual(first);
                    await finish();
                });
            });

            it('Stop: the final decode takes the whole take, carried audio included, and is never cut', async () => {
                await begin(0);
                const finals: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string; replacesRollingTranscript?: boolean } }) => {
                    if (u.transcript.replacesRollingTranscript) finals.push(u.transcript.final ?? '');
                });
                mocks.transcribe.mockImplementation(async (_audio: Float32Array, opts?: { final?: boolean }) => Result.ok(opts?.final ? 'final words' : 'live words'));
                const a = gapped();
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                const head = audioCalls()[0].audio.length;
                expect(head).toBeLessThan(a.length);
                await finish();
                const calls = audioCalls();
                const finalCall = calls.find((c) => c.final);
                expect(finalCall?.audio.length).toBe(a.length);
                expect(finalCall?.audio).toEqual(a);
                // No live decode after the first one was cut: Stop's forced pass never cuts.
                expect(calls.filter((c) => !c.final).slice(1).every((c) => c.audio.length <= a.length - head)).toBe(true);
                expect(finals).toEqual(['final words']);
            });

            it('Stop fallback (whole-take decode empty): the forced decode takes exactly the carried audio, so the saved text loses no word to the cut', async () => {
                await begin(0, 'whisper-turbo');
                const texts: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                    if (u.transcript.final) texts.push(u.transcript.final);
                });
                const a = gapped();
                // The whole-take decode (all of `a`) comes back empty; every other decode returns its piece.
                const words = ['after that we will pilot the board with one', 'team before anyone else'];
                mocks.transcribe.mockImplementation(async (audio: Float32Array) => Result.ok(audio.length === a.length ? '' : words.shift() ?? ''));
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                const head = audioCalls()[0].audio.length;
                expect(head).toBeLessThan(a.length);
                // The carried tail is far below the 2 s a forced Stop tail otherwise needs.
                expect(a.length - head).toBeLessThan(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES);
                await finish();
                const calls = audioCalls();
                expect(calls.filter((c) => c.audio.length === a.length)).toHaveLength(1); // the whole-take decode, empty
                const pieces = calls.filter((c) => c.audio.length !== a.length);
                // The live head plus Stop's forced decode of the carried audio are the whole take, in order, once each.
                expect(pieces).toHaveLength(2);
                expect(pieces[1].audio).toEqual(a.slice(head));
                expect(new Float32Array([...pieces[0].audio, ...pieces[1].audio])).toEqual(a);
                // On this path the stop-time text is the live transcript with the forced tail appended: every carried word is in it.
                expect(texts).toEqual(['after that we will pilot the board with one']);
                const cutSaved = (privateWhisper as unknown as { currentTranscript: string }).currentTranscript;
                expect(cutSaved).toBe('existing committed words after that we will pilot the board with one team before anyone else');

                // Paired against an Open Mic piece of the same length that ends in a pause, so it is decoded whole live; the same empty whole-take decode at Stop.
                // The saved text is word for word the same, so the cut adds no duplicate, invented or lost word.
                mocks.transcribe.mockClear();
                await begin(0, 'whisper-turbo', false);
                let wholeCalls = 0;
                mocks.transcribe.mockImplementation(async (audio: Float32Array) => Result.ok(audio.length === a.length && ++wholeCalls === 1 ? 'after that we will pilot the board with one team before anyone else' : ''));
                frame?.(speech(a.length)); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()[0].audio.length).toBe(a.length); // not cut
                await finish();
                const uncutSaved = (privateWhisper as unknown as { currentTranscript: string }).currentTranscript;
                expect(cutSaved).toBe(uncutSaved);
                const saved = cutSaved.split(/\s+/);
                expect(new Set(saved.slice(3)).size).toBe(saved.length - 3); // every spoken word once
            });

            it('Stop fallback control: the forced-tail guards still drop a hallucinated carried tail, and a short tail with no carry is still dropped', async () => {
                await begin(0, 'whisper-turbo');
                const texts: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                    if (u.transcript.final) texts.push(u.transcript.final);
                });
                const g = gapped();
                let live = 0;
                mocks.transcribe.mockImplementation(async (audio: Float32Array) => Result.ok(audio.length === g.length ? '' : (++live === 1 ? 'live piece 1' : 'Thank you.')));
                frame?.(g); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                await finish();
                expect(texts).toEqual(['live piece 1']);
                expect((privateWhisper as unknown as { currentTranscript: string }).currentTranscript).toBe('existing committed words live piece 1');

                // No cut (the piece ends quietly), then a short voiced tail: dropped at Stop exactly as before.
                mocks.transcribe.mockClear();
                await begin(0, 'whisper-turbo');
                const texts2: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                    if (u.transcript.final) texts2.push(u.transcript.final);
                });
                const quietEnd = batch(); quietEnd.fill(0, quietEnd.length - Math.round(0.2 * SR));
                const tail = new Float32Array(Math.round(0.3 * SR)).fill(0.5);
                const whole = quietEnd.length + tail.length;
                live = 0;
                mocks.transcribe.mockImplementation(async (audio: Float32Array) => Result.ok(audio.length === whole ? '' : `live piece ${++live}`));
                frame?.(quietEnd); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(tail);
                await finish();
                // Only the live piece and the empty whole-take decode ran: the short tail was dropped, as before.
                expect(audioCalls().map((c) => c.audio.length).sort((x, y) => x - y)).toEqual([quietEnd.length, whole]);
                expect(texts2).toEqual(['live piece 1']);
                expect((privateWhisper as unknown as { currentTranscript: string }).currentTranscript).toBe('existing committed words live piece 1');
            });

            // What TranscriptionService.stopTranscription saves: the visible text it built from the finals it was sent, or the
            // engine's own transcript when that is longer.
            const serviceStopResult = async (sentFinals: string[]) => selectStopTranscript(
                sentFinals.reduce((visible, f) => mergeFinalTranscriptUpdate(visible, f), 'existing committed words'),
                await privateWhisper.getTranscript());

            it('Stop fallback, one-word carry: the forced decode of the carry returns bare "one", and the saved result keeps it once', async () => {
                await begin(0, 'whisper-turbo');
                const sent: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                    if (u.transcript.final) sent.push(u.transcript.final);
                });
                const a = gapped();
                const words = ['after that we will pilot the board with', 'one'];
                mocks.transcribe.mockImplementation(async (audio: Float32Array) => Result.ok(audio.length === a.length ? '' : words.shift() ?? ''));
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                const head = audioCalls()[0].audio.length;
                await finish();
                const forced = audioCalls().filter((c) => c.audio.length !== a.length)[1];
                expect(forced.audio).toEqual(a.slice(head));
                expect(await serviceStopResult(sent)).toBe('existing committed words after that we will pilot the board with one');
            });

            it('a one-word carry followed by a pause is kept live and saved; a hallucinated carry decode is still dropped', async () => {
                // A soft voice, so the carry plus the pause after it reads as a low-energy pause tail to the live silence gate.
                for (const [carryText, kept] of [['one', true], ['Thank you.', false]] as const) {
                    mocks.transcribe.mockClear();
                    await begin(0, 'whisper-turbo');
                    const sent: string[] = [];
                    (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                        if (u.transcript.final) sent.push(u.transcript.final);
                    });
                    const a = gapped().map((x) => x * 0.08);
                    let wholeTake = true;
                    const words = ['after that we will pilot the board with', carryText];
                    mocks.transcribe.mockImplementation(async (_audio: Float32Array, opts?: { final?: boolean }) => { if (opts?.final && wholeTake) { wholeTake = false; return Result.ok(''); } return Result.ok(words.shift() ?? ''); });
                    frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                    const head = audioCalls()[0].audio.length;
                    expect(head).toBeLessThan(a.length);
                    for (let i = 0; i < 25; i++) { frame?.(new Float32Array(Math.round(0.1 * SR)).fill(0.001)); await vi.advanceTimersByTimeAsync(100); }
                    // The carry was decoded live, led by its own audio, before Stop.
                    const live = audioCalls().filter((c) => !c.final);
                    expect(live).toHaveLength(2);
                    expect(live[1].audio.slice(0, a.length - head)).toEqual(a.slice(head));
                    await finish();
                    expect(await serviceStopResult(sent)).toBe(`existing committed words after that we will pilot the board with${kept ? ' one' : ''}`);
                }
            });

            it('a carry-led decode that returns only metadata keeps the carry: the next live decode starts with the carried audio', async () => {
                await begin(0, 'whisper-turbo');
                const sent: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                    if (u.transcript.final) sent.push(u.transcript.final);
                });
                const a = gapped();
                const words = ['[Music]', 'one team before anyone else'];
                let wholeTake = true;
                mocks.transcribe.mockImplementation(async (_audio: Float32Array, opts?: { final?: boolean }) => { if (opts?.final && wholeTake) { wholeTake = false; return Result.ok(''); } return Result.ok(words.shift() ?? ''); });
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                const head = audioCalls()[0].audio.length;
                expect(head).toBeLessThan(a.length); // cut word-safe: the rest is carried
                // A short pause, then speech again: the speech start must not replace the buffer that holds the carry.
                for (let i = 0; i < 5; i++) { frame?.(new Float32Array(Math.round(0.1 * SR)).fill(0.001)); await vi.advanceTimersByTimeAsync(100); }
                frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
                const live = audioCalls().filter((c) => !c.final);
                expect(live.length).toBeGreaterThanOrEqual(2);
                expect(live[1].audio.slice(0, a.length - head)).toEqual(a.slice(head));
                expect(sent).toEqual(['one team before anyone else']);
                await finish();
            });

            it('Stop fallback, carry then fresh speech: the guards judge only the fresh audio, as they judged a tail before', async () => {
                // Fresh audio under 2 s after the carry: dropped as before, and only the carry is decoded.
                await begin(0, 'whisper-turbo');
                const sent: string[] = [];
                (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mockImplementation((u: { transcript: { final?: string } }) => {
                    if (u.transcript.final) sent.push(u.transcript.final);
                });
                const a = gapped();
                const short = new Float32Array(Math.round(0.3 * SR)).fill(0.5);
                const words = ['after that we will pilot the board with', 'one'];
                mocks.transcribe.mockImplementation(async (audio: Float32Array) => Result.ok(audio.length === a.length + short.length ? '' : words.shift() ?? ''));
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                const head = audioCalls()[0].audio.length;
                frame?.(short);
                await finish();
                const pieces = audioCalls().filter((c) => c.audio.length !== a.length + short.length);
                expect(pieces).toHaveLength(2);
                expect(pieces[1].audio).toEqual(a.slice(head)); // the carry alone: the fresh short tail was not decoded
                expect(await serviceStopResult(sent)).toBe('existing committed words after that we will pilot the board with one');

                // Quiet fresh audio of any length after the carry: dropped as a low-energy tail, as before.
                mocks.transcribe.mockClear();
                await begin(0, 'whisper-turbo');
                const quiet = new Float32Array(Math.round(2.5 * SR)).fill(0.001);
                const words2 = ['after that we will pilot the board with', 'one'];
                let wholeTake = true; // Stop's first final decode is the whole-take decode: force it empty.
                mocks.transcribe.mockImplementation(async (_audio: Float32Array, opts?: { final?: boolean }) => { if (opts?.final && wholeTake) { wholeTake = false; return Result.ok(''); } return Result.ok(words2.shift() ?? ''); });
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(quiet);
                await finish();
                const pieces2 = audioCalls().filter((c, i) => i !== audioCalls().findIndex((d) => d.final));
                expect(pieces2.map((c) => c.audio.length)).toEqual([head, a.length - head]);

                // Fresh speech of 2 s or more after the carry: decoded together with the carry, as a tail that long was before.
                mocks.transcribe.mockClear();
                await begin(0, 'whisper-turbo');
                const long = new Float32Array(Math.round(2.2 * SR)).fill(0.5);
                const words3 = ['after that we will pilot the board with', 'one team before anyone else'];
                wholeTake = true;
                mocks.transcribe.mockImplementation(async (_audio: Float32Array, opts?: { final?: boolean }) => { if (opts?.final && wholeTake) { wholeTake = false; return Result.ok(''); } return Result.ok(words3.shift() ?? ''); });
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(long);
                await finish();
                const pieces3 = audioCalls().filter((c, i) => i !== audioCalls().findIndex((d) => d.final));
                expect(pieces3.map((c) => c.audio.length)).toEqual([head, a.length - head + long.length]);
            });

            it('the visible transcript keeps every mark as decoded; a sentence continued across the cut goes to the Focus check alone', async () => {
                // A non-shipping engine runs no marker decode, so every decode here is a live decode. The join costs no decode.
                await begin(0, 'whisper-turbo');
                scripted(['after that we will pilot the board.', 'with one team before anyone else uses it.'], () => 0);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
                expect(updates().filter((u) => u.final !== undefined).map((u) => u.final)).toEqual(['after that we will pilot the board.', 'with one team before anyone else uses it.']);
                expect(updates().filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'after that we will pilot the board with one team before anyone else uses it.' }]);
                await finish();
            });

            it('negative control: two real sentences are never joined, and "?", "!" and abbreviations reach the transcript unchanged', async () => {
                await begin(0, 'whisper-turbo');
                scripted(['an owner and deadline to every task.', 'So teammates know who to contact.', 'Is it ready?', 'then we call Dr.', 'Smith runs the board.'], () => 0);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                for (let k = 0; k < 4; k++) { frame?.(gapped()); await vi.advanceTimersByTimeAsync(1000); }
                expect(updates().filter((u) => u.final !== undefined).map((u) => u.final)).toEqual(['an owner and deadline to every task.', 'So teammates know who to contact.', 'Is it ready?', 'then we call Dr.', 'Smith runs the board.']);
                // "task." + "So …" and "Dr." + "Smith …" start with a capital; "ready?" is not a full stop. None is joined.
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                // And a Focus point spoken across a real sentence break stays unmarked live.
                expect(deriveFocusCoverage(['every task so teammates know'], updates().filter((u) => u.final).map((u) => u.final).join(' '), 0, undefined, false).rows[0].status).not.toBe('covered');
                await finish();
            });

            it('negative control: a real sentence break after a pause is never joined, even in lower case; the same text across a word-safe cut is', async () => {
                const pieces = ['name an owner for every task.', 'so teammates know who to ask.'];
                const point = ['every task so teammates know'];
                const quietEnd = () => { const q = batch(); q.fill(0, q.length - Math.round(0.2 * SR)); return q; };
                await begin(0, 'whisper-turbo');
                scripted([...pieces], () => 0);
                frame?.(quietEnd()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
                expect(updates().filter((u) => u.final !== undefined).map((u) => u.final)).toEqual(pieces);
                // The speaker paused before "so": a lower-case first word is not evidence of a continued sentence.
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                const liveTexts = updates().flatMap((u) => [u.final, u.focusDetectionText]).filter((t): t is string => !!t);
                expect(liveTexts.some((t) => deriveFocusCoverage(point, t, 0, undefined, false).rows[0].status === 'covered')).toBe(false);
                await finish();

                // Control: the same words across a word-safe cut (speech went on) are one sentence, and are joined.
                mocks.transcribe.mockClear();
                await begin(0, 'whisper-turbo');
                scripted([...pieces], () => 0);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(batch()); await vi.advanceTimersByTimeAsync(1000);
                expect(updates().filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'name an owner for every task so teammates know who to ask.' }]);
                await finish();
            });

            it('Open Mic take: the same pieces send no Focus text and the transcript is unchanged', async () => {
                await begin(0, 'whisper-turbo', false);
                scripted(['after that we will pilot the board.', 'with one team before anyone else uses it.'], () => 0);
                frame?.(speech(batch().length)); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(speech(batch().length)); await vi.advanceTimersByTimeAsync(1000);
                expect(updates().filter((u) => u.final !== undefined).map((u) => u.final)).toEqual(['after that we will pilot the board.', 'with one team before anyone else uses it.']);
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                await finish();
            });

            it('a word-safe cut drops no audio, so a voiced previous boundary is still repaired; a real dropped-audio cap still refuses the join', async () => {
                await begin(0);
                const calls = scripted(['after that we will pilot the board with water', 'team before anyone', 'pilot the board with one team before anyone'], () => 0);
                const a = batch(); const b = gapped();
                frame?.(a); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(b); await vi.advanceTimersByTimeAsync(1000);
                const head = calls[1].samples;
                expect(head).toBeLessThan(b.length); // the second piece was cut word-safe
                expect(calls.map((c) => c.samples)).toEqual([a.length, head, a.length + head]);
                expect(updates().filter((u) => u.focusDetectionText !== undefined)).toEqual([{ focusDetectionText: 'pilot the board with one team before anyone' }]);
                expect(stats()?.runs).toBe(1);
                await finish();

                // Control: a window capped because the live buffer overran drops audio, so the pass does not join across it.
                mocks.transcribe.mockClear();
                await begin(0);
                const capCalls = scripted(['after that we will pilot the board with water', 'team before anyone', 'SHOULD NOT DECODE'], () => 0);
                frame?.(batch()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                frame?.(new Float32Array(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES + PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.5));
                await vi.advanceTimersByTimeAsync(1000);
                expect(capCalls).toHaveLength(2);
                expect(capCalls[1].samples).toBe(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES);
                expect(updates().some((u) => u.focusDetectionText !== undefined)).toBe(false);
                expect(stats()?.runs).toBe(0);
                await finish();
            });

            it('Stop → Retry: no carried audio crosses into the next take', async () => {
                await begin(0);
                scripted([], () => 0);
                frame?.(gapped()); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect((privateWhisper as unknown as { audioChunks: Float32Array[] }).audioChunks.length).toBeGreaterThan(0);
                await finish();
                mocks.transcribe.mockClear();
                await begin(0);
                expect((privateWhisper as unknown as { audioChunks: Float32Array[] }).audioChunks).toHaveLength(0);
                scripted([], () => 0);
                const b = batch();
                frame?.(b); await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
                expect(audioCalls()[0].audio).toEqual(b);
                await finish();
            });
        });
    });

    it('J3.b: a capped live decode that yields no text still reports the gap during the take', async () => {
        vi.useFakeTimers();
        mocks.transcribe.mockResolvedValue(Result.ok(''));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };
        const updates = () => (mockCallbacks.onTranscriptUpdate as ReturnType<typeof vi.fn>).mock.calls
            .map((c) => (c[0] as { transcript: { partial?: string; final?: string; liveTextIncomplete?: boolean } }).transcript);

        await privateWhisper.start(mockMic);
        (privateWhisper as unknown as { currentTranscript: string }).currentTranscript = 'existing committed words';
        frameCallback?.(new Float32Array(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES + PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect((mocks.transcribe.mock.calls[0][0] as Float32Array).length).toBe(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES);
        // The capped decode produced no text and no further live text follows, yet the take must still be marked.
        expect(updates().filter((t) => !t.final && !t.partial)).toEqual([{ liveTextIncomplete: true }]);
        // One-shot: a second capped, empty decode does not repeat it.
        frameCallback?.(new Float32Array(PRIV_STT_DERIVED.LIVE_DECODE_CATCHUP_MAX_SAMPLES + PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(updates().filter((t) => !t.final && !t.partial)).toHaveLength(1);
        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: emits filler-only opener and low-energy provisional tail as live text', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('Um.'))
            .mockResolvedValueOnce(Result.ok('the stale smell of old beer.'))
            .mockResolvedValueOnce(Result.ok('like lingers.'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.006));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'Um.' }),
        });

        frameCallback?.(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES * 2, 0.012));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'Um. the stale smell of old beer.' }),
        });

        frameCallback?.(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES * 2, 0.006));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'Um. the stale smell of old beer. like lingers.' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: holds first transcript until overlapping decode locally agrees', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('unconfirmed opener has words'))
            .mockResolvedValueOnce(Result.ok('different opener text continues'))
            .mockResolvedValueOnce(Result.ok('different opener text continues here'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.11));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(1);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'unconfirmed opener has words' }),
        });

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.22));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(2);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'different opener text continues' }),
        });

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.33));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(3);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ final: 'different opener text continues here' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: rejects unsafe non-speech marker candidates before first final transcript', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('Stay, my told wild'))
            .mockResolvedValueOnce(Result.ok('*Spits* "Stay, my told wild tales to frightened him."'))
            .mockResolvedValueOnce(Result.ok('They, like, told wild tales to frighten him'))
            .mockResolvedValueOnce(Result.ok('They, like, told wild tales to frighten him'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        for (let i = 0; i < 4; i += 1) {
            frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
            await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        }

        const emitted = mockCallbacks.onTranscriptUpdate.mock.calls.map((call) => JSON.stringify(call[0]));
        expect(emitted.some((payload) => payload.includes('*Spits*'))).toBe(false);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ final: 'They, like, told wild tales to frighten him' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: whole-utterance stop decode sanitizes and replaces degraded rolling text', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            currentTranscript: string;
            wholeUtteranceTranscript: string;
            utteranceAudioChunks: Float32Array[];
            utteranceSampleCount: number;
            commitWholeUtteranceTranscript: () => Promise<void>;
            getTranscript: () => Promise<string>;
        };

        engine.currentTranscript = 'Happy, light, tune up the new shoes.';
        const audio = new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES + 500).fill(0.25);
        engine.utteranceAudioChunks = [audio];
        engine.utteranceSampleCount = audio.length;
        mocks.transcribe.mockResolvedValueOnce(Result.ok('*Spits* The puppy, like, chewed up the new shoes. 7, 7, 7, 7.'));

        await engine.commitWholeUtteranceTranscript();

        expect(engine.wholeUtteranceTranscript).toBe('The puppy, like, chewed up the new shoes. 7, 7, 7, 7.');
        expect(await engine.getTranscript()).toBe('The puppy, like, chewed up the new shoes. 7, 7, 7, 7.');
        // The whole-utterance stop decode is AUTHORITATIVE: it must carry replacesRollingTranscript
        // so downstream merges REPLACE (not append onto) the garbled streaming preview (#87/#88 guard).
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: { final: 'The puppy, like, chewed up the new shoes. 7, 7, 7, 7.', replacesRollingTranscript: true },
        });
    });

    it('FIX A v2: mid-utterance SOFT speech is retained (not dropped) so the second half is never lost', async () => {
        // Bug fixed: the per-frame drop deleted any continuous sub-partial-speech run
        // longer than the tail allowance, so a softly-spoken second half of a sentence
        // was lost from the buffer -> content loss. v2 keeps ALL frames during recording
        // and only trims TRAILING silence at finalize.
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            utteranceSampleCount: number;
            utteranceLastRealSpeechSamples: number;
            appendFrameToUtteranceAudio: (frame: Float32Array, energy: { rms: number; peak: number }) => void;
        };
        const FRAME = 1024;
        const realSpeech = { rms: PRIV_STT.FIRST_TRANSCRIPT_PARTIAL_MIN_RMS + 0.02, peak: 0.4 };
        const soft = { rms: SESSION_PAUSE.SILENCE_RMS_THRESHOLD + 0.01, peak: 0.1 }; // below the partial-speech bar

        // real speech -> long SOFT passage (>tail) -> real speech again.
        for (let i = 0; i < 5; i += 1) engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.3), realSpeech);
        const softFrames = Math.ceil(PRIV_STT_DERIVED.UTTERANCE_SILENCE_TAIL_SAMPLES / FRAME) + 20;
        for (let i = 0; i < softFrames; i += 1) engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.02), soft);
        for (let i = 0; i < 5; i += 1) engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.3), realSpeech);

        // The soft middle is fully retained (would have been dropped by the old code).
        expect(engine.utteranceSampleCount).toBe((10 + softFrames) * FRAME);
        // Last real speech is the final block, so finalize keeps the whole utterance.
        expect(engine.utteranceLastRealSpeechSamples).toBe((10 + softFrames) * FRAME);
    });

    it('FIX A v2: TRAILING silence after the last real speech is bounded at finalize (h1_6 stays fixed)', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            utteranceSampleCount: number;
            utteranceLastRealSpeechSamples: number;
            appendFrameToUtteranceAudio: (frame: Float32Array, energy: { rms: number; peak: number }) => void;
        };
        const FRAME = 1024;
        const realSpeech = { rms: PRIV_STT.FIRST_TRANSCRIPT_PARTIAL_MIN_RMS + 0.02, peak: 0.4 };
        const chatter = { rms: SESSION_PAUSE.SILENCE_RMS_THRESHOLD + 0.01, peak: 0.1 };

        for (let i = 0; i < 5; i += 1) engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.3), realSpeech);
        const chatterFrames = Math.ceil(PRIV_STT_DERIVED.UTTERANCE_SILENCE_TAIL_SAMPLES / FRAME) + 20;
        for (let i = 0; i < chatterFrames; i += 1) engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.02), chatter);

        // Last real speech is the 5-frame block; finalize trims chatter past last-speech + tail.
        expect(engine.utteranceLastRealSpeechSamples).toBe(5 * FRAME);
        const finalizeKeptSamples = Math.min(
            engine.utteranceSampleCount,
            engine.utteranceLastRealSpeechSamples + PRIV_STT_DERIVED.UTTERANCE_SILENCE_TAIL_SAMPLES,
        );
        expect(finalizeKeptSamples).toBeLessThanOrEqual(5 * FRAME + PRIV_STT_DERIVED.UTTERANCE_SILENCE_TAIL_SAMPLES);
        expect(finalizeKeptSamples).toBeLessThan(engine.utteranceSampleCount); // trailing chatter trimmed
    });

    it('FIX A: a real-speech frame after chatter resets the tail allowance (quiet-but-real endings preserved)', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            utteranceSampleCount: number;
            appendFrameToUtteranceAudio: (
                frame: Float32Array,
                energy: { rms: number; peak: number },
            ) => void;
        };
        const FRAME = 1024;
        const realSpeech = { rms: PRIV_STT.FIRST_TRANSCRIPT_PARTIAL_MIN_RMS + 0.05, peak: 0.5 };
        const chatter = { rms: SESSION_PAUSE.SILENCE_RMS_THRESHOLD + 0.005, peak: 0.05 };

        engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.4), realSpeech);
        // some chatter (within allowance), then real speech again, then more speech
        engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.02), chatter);
        engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.4), realSpeech);
        engine.appendFrameToUtteranceAudio(new Float32Array(FRAME).fill(0.4), realSpeech);
        // All real-speech frames + the one tolerated chatter frame are retained.
        expect(engine.utteranceSampleCount).toBe(4 * FRAME);
    });

    it('REGRESSION: whole-utterance stop decode rejects only pure hallucination after cleanup', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            currentTranscript: string;
            wholeUtteranceTranscript: string;
            utteranceAudioChunks: Float32Array[];
            utteranceSampleCount: number;
            commitWholeUtteranceTranscript: () => Promise<void>;
        };

        engine.currentTranscript = 'stable visible transcript';
        const audio = new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES + 500).fill(0.25);
        engine.utteranceAudioChunks = [audio];
        engine.utteranceSampleCount = audio.length;
        mocks.transcribe.mockResolvedValueOnce(Result.ok('*noise* Thanks.'));

        await engine.commitWholeUtteranceTranscript();

        expect(engine.wholeUtteranceTranscript).toBe('');
        expect(engine.currentTranscript).toBe('stable visible transcript');
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalledWith({
            transcript: expect.objectContaining({ final: 'Thanks.' }),
        });
    });

    it('REGRESSION: resets whole-utterance audio at the start of each recording', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            utteranceAudioChunks: Float32Array[];
            utteranceSampleCount: number;
        };
        engine.utteranceAudioChunks = [new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.2)];
        engine.utteranceSampleCount = PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES;

        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn(() => () => { }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        expect(engine.utteranceAudioChunks).toEqual([]);
        expect(engine.utteranceSampleCount).toBe(0);

        await privateWhisper.stop();
    });

    it('spoken numbers at the end of the take are saved, not treated as decoder junk', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            currentTranscript: string;
            utteranceAudioChunks: Float32Array[];
            utteranceSampleCount: number;
            wholeUtteranceTranscript: string | null;
            commitWholeUtteranceTranscript: () => Promise<void>;
            getTranscript: () => Promise<string>;
        };
        engine.currentTranscript = 'The budget is';
        const audio = new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES + 500).fill(0.25);
        engine.utteranceAudioChunks = [audio];
        engine.utteranceSampleCount = audio.length;
        mocks.transcribe.mockResolvedValueOnce(Result.ok('The budget is 500.'));

        await engine.commitWholeUtteranceTranscript();

        expect(engine.wholeUtteranceTranscript).toBe('The budget is 500.');
        expect(await engine.getTranscript()).toBe('The budget is 500.');
    });

    it('a forced final that ends in a spoken list of numbers is kept, not dropped with its words', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            status: string;
            currentTranscript: string;
            audioChunks: Float32Array[];
            bufferedSampleCount: number;
            hasDetectedSpeech: boolean;
            processAudio: (options?: { force?: boolean }) => Promise<void>;
        };
        const tailAudio = new Float32Array(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES + 200).fill(0.5);
        engine.status = 'transcribing';
        engine.currentTranscript = 'We will hire people in groups of';
        engine.audioChunks = [tailAudio];
        engine.bufferedSampleCount = tailAudio.length;
        engine.hasDetectedSpeech = true;
        mocks.transcribe.mockResolvedValueOnce(Result.ok('10, 20, 30.'));

        await engine.processAudio({ force: true });

        expect(engine.currentTranscript).toBe('We will hire people in groups of 10, 20, 30.');
    });

    it('REGRESSION: a first final that loops into one number leaves the clean preview up and is decoded again', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('Basically, a dash of peppers foil.'))
            .mockResolvedValueOnce(Result.ok('Basically, a dash of peppers, oil, beef stew. 1,2,3,3,3,3,3'))
            .mockResolvedValueOnce(Result.ok('Basically, a dash of peppers, oil, beef stew.'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'Basically, a dash of peppers foil.' }),
        });

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'Basically, a dash of peppers foil.' }),
        });

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);

        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ final: 'Basically, a dash of peppers, oil, beef stew.' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: drops unsupported forced final tails instead of appending stop hallucinations', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            status: string;
            currentTranscript: string;
            audioChunks: Float32Array[];
            bufferedSampleCount: number;
            hasDetectedSpeech: boolean;
            processAudio: (options?: { force?: boolean }) => Promise<void>;
        };
        const tailAudio = new Float32Array(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES + 200).fill(0.5);

        engine.status = 'transcribing';
        engine.currentTranscript = 'Basically, a dash of peppers, oil, beef stew.';
        engine.audioChunks = [tailAudio];
        engine.bufferedSampleCount = tailAudio.length;
        engine.hasDetectedSpeech = true;
        mocks.transcribe.mockResolvedValueOnce(Result.ok("Y'all are in each other. I'm gonna leave here."));

        await engine.processAudio({ force: true });

        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalledWith({
            transcript: expect.objectContaining({ final: "Y'all are in each other. I'm gonna leave here." }),
        });
        expect(engine.currentTranscript).toBe('Basically, a dash of peppers, oil, beef stew.');
    });

    it('REGRESSION: drops low-energy forced tails before Whisper inference', async () => {
        await privateWhisper.init();
        const engine = privateWhisper as unknown as {
            status: string;
            currentTranscript: string;
            audioChunks: Float32Array[];
            bufferedSampleCount: number;
            hasDetectedSpeech: boolean;
            processAudio: (options?: { force?: boolean }) => Promise<void>;
        };
        const tailAudio = new Float32Array(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES + 200).fill(0.0001);

        engine.status = 'transcribing';
        engine.currentTranscript = 'Basically, a dash of peppers, oil, beef stew.';
        engine.audioChunks = [tailAudio];
        engine.bufferedSampleCount = tailAudio.length;
        engine.hasDetectedSpeech = true;
        mocks.transcribe.mockResolvedValueOnce(Result.ok("Y'all are in each other. I'm gonna leave here."));

        await engine.processAudio({ force: true });

        expect(mocks.transcribe).not.toHaveBeenCalled();
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalled();
        expect(engine.currentTranscript).toBe('Basically, a dash of peppers, oil, beef stew.');
    });

    it('REGRESSION: preserves audio chunks arriving during inference', async () => {
        vi.useFakeTimers();
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        // 1. Send first frame above the production batching threshold
        if (frameCallback) frameCallback(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.5));

        // 2. Trigger processing at the production poll interval.
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);

        // 3. CRITICAL: While "thinking" (it's awaiting the 200ms mock delay), send more audio
        if (frameCallback) frameCallback(speech(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES, 0.1));

        // 4. Advance past the post-transcript paint grace and next production poll.
        await vi.advanceTimersByTimeAsync(
            PRIV_STT.POST_TRANSCRIPT_PAINT_GRACE_MS + PRIV_STT.PROCESSING_INTERVAL_MS
        );
        await vi.runOnlyPendingTimersAsync();

        expect(mocks.transcribe).toHaveBeenCalledTimes(2);

        await privateWhisper.stop();
        vi.useRealTimers();
    });

    it('REGRESSION: stop waits for in-flight inference, then processes tail audio before teardown', async () => {
        await privateWhisper.init();

        let resolveFirst!: (value: Result<string>) => void;
        const firstInference = new Promise<Result<string>>((resolve) => {
            resolveFirst = resolve;
        });
        mocks.transcribe
            .mockReturnValueOnce(firstInference)
            // Whole-utterance stop decode runs first and is the saved authority; it
            // succeeds here, so the forced-tail rolling decode is skipped.
            .mockResolvedValueOnce(Result.ok('first stable words continue with tail'));

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);
        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));

        const processAudio = (privateWhisper as unknown as {
            processAudio: (options?: { force?: boolean }) => Promise<void>;
        }).processAudio.bind(privateWhisper);
        const firstProcessing = processAudio();
        await vi.waitFor(() => expect(mocks.transcribe).toHaveBeenCalledTimes(1));

        frameCallback?.(speech(PRIV_STT_DERIVED.FORCE_FINAL_MIN_SAMPLES + 200, 0.5));

        const stopPromise = privateWhisper.stop();
        await Promise.resolve();
        expect(mocks.transcribe).toHaveBeenCalledTimes(1);

        resolveFirst(Result.ok('first stable words continue'));
        await firstProcessing;
        await stopPromise;

        // Stop still waits for the in-flight live inference (call 1), then runs the
        // whole-utterance decode (call 2) which is the saved authority. The forced
        // tail decode is skipped because the whole-utterance commit succeeded.
        expect(mocks.transcribe).toHaveBeenCalledTimes(2);
        // Finalize-status-before-wait fix: once Stop is requested (isStopping=true),
        // the in-flight live result is NOT emitted to the UI — it would otherwise
        // paint a stale partial over the "Processing speech locally…" finalizing
        // state. It still accumulates into currentTranscript (no data loss); the
        // whole-utterance commit is the only authoritative final emitted.
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalledWith({
            transcript: expect.objectContaining({ partial: 'first stable words continue' }),
        });
        expect(mockCallbacks.onStatusChange).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'info', message: 'Processing speech locally…' }),
        );
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: { final: 'first stable words continue with tail', replacesRollingTranscript: true },
        });
    });

    it('REGRESSION: holds exact first-result hallucinations but allows real thanks phrases once confirmed', async () => {
        vi.useFakeTimers();
        mocks.transcribe
            .mockResolvedValueOnce(Result.ok('Thanks.'))
            .mockResolvedValueOnce(Result.ok('Thanks everyone for joining today'))
            .mockResolvedValueOnce(Result.ok('Thanks everyone for joining today again'));
        await privateWhisper.init();

        let frameCallback: ((frame: Float32Array) => void) | undefined;
        const mockMic: MicStream = {
            state: 'ready',
            sampleRate: PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
            onFrame: vi.fn((cb: (frame: Float32Array) => void) => { frameCallback = cb; return () => { }; }),
            offFrame: vi.fn(),
            stop: vi.fn(),
            close: vi.fn(),
            _mediaStream: new MediaStream(),
        };

        await privateWhisper.start(mockMic);

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).not.toHaveBeenCalled();

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(1);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ partial: 'Thanks everyone for joining today' }),
        });

        frameCallback?.(speech(PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS * PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ, 0.5));
        await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenCalledTimes(2);
        expect(mockCallbacks.onTranscriptUpdate).toHaveBeenLastCalledWith({
            transcript: expect.objectContaining({ final: 'Thanks everyone for joining today again' }),
        });

        await privateWhisper.stop();
        vi.useRealTimers();
    });
});

describe('collapseTranscriptRepetitionLoops (Private saved-transcript duplication, verdict A)', () => {
    it('collapses an immediately-repeated phrase loop (>=3x) to one instance', () => {
        expect(collapseTranscriptRepetitionLoops('we should wait we should wait we should wait'))
            .toBe('we should wait');
    });

    it('collapses a repeated full sentence (the Whisper-loop signature)', () => {
        const looped = 'Um. Basically, we should literally, like, wait. '
            + 'Um. Basically, we should literally, like, wait. '
            + 'Um. Basically, we should literally, like, wait.';
        expect(collapseTranscriptRepetitionLoops(looped))
            .toBe('Um. Basically, we should literally, like, wait.');
    });

    it('collapses an exact verbatim whole-text doubling', () => {
        expect(collapseTranscriptRepetitionLoops('alpha beta gamma delta alpha beta gamma delta'))
            .toBe('alpha beta gamma delta');
    });

    it('does NOT touch a normal transcript with no contiguous loop', () => {
        const normal = 'The quick brown fox jumps over the lazy dog and then it runs away.';
        expect(collapseTranscriptRepetitionLoops(normal)).toBe(normal);
    });

    it('preserves a 2x phrase repeat (not a clear loop)', () => {
        expect(collapseTranscriptRepetitionLoops('I think I think therefore I am'))
            .toBe('I think I think therefore I am');
    });

    it('preserves single-word repeats like "no no no"', () => {
        expect(collapseTranscriptRepetitionLoops('no no no')).toBe('no no no');
        expect(collapseTranscriptRepetitionLoops('that is very very good')).toBe('that is very very good');
    });

    it('collapses a loop embedded mid-transcript but keeps the surrounding text', () => {
        expect(collapseTranscriptRepetitionLoops('intro words then the same then the same then the same outro words'))
            .toBe('intro words then the same outro words');
    });

    it('leaves a short single-word repeat (3-5x) alone but collapses a long stutter', () => {
        expect(collapseTranscriptRepetitionLoops('it was so so so good')).toBe('it was so so so good');
        // A 6x single-word stutter reduces to a 2-word floor (still conservative, removes the loop).
        expect(collapseTranscriptRepetitionLoops('start here go go go go go go end here'))
            .toBe('start here go go end here');
    });

    it('handles empty / short input safely', () => {
        expect(collapseTranscriptRepetitionLoops('')).toBe('');
        expect(collapseTranscriptRepetitionLoops('hi there')).toBe('hi there');
    });
});

describe('buildPrivateTimingSummary (window.__PRIVATE_TIMING__, Quality-Push Slice 1)', () => {
    const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ; // 16000

    it('returns null timings + null anchor before recording starts', () => {
        const s = buildPrivateTimingSummary({
            streamStartAtMs: null, speechStartAtMs: null,
            firstProvisionalAtMs: null, firstFinalAtMs: null, finalizeDecodeMs: null,
            finalizeWaitMs: null, finalizePrepMs: null,
            utteranceSampleCount: 0, decodedSampleCount: 0, peakBufferedSamples: 0, nowMs: 1234,
        });
        expect(s.anchor).toBeNull();
        expect(s.timeToFirstProvisionalMs).toBeNull();
        expect(s.timeToFirstFinalMs).toBeNull();
        expect(s.finalizeDecodeMs).toBeNull();
        expect(s.finalizeWaitMs).toBeNull();
        expect(s.finalizePrepMs).toBeNull();
        expect(s.utteranceSeconds).toBe(0);
        expect(s.peakBufferedSeconds).toBe(0);
        expect(s.updatedAtMs).toBe(1234);
    });

    it('#1848: carries the take number through, null when none is given', () => {
        const base = {
            streamStartAtMs: null, speechStartAtMs: null,
            firstProvisionalAtMs: null, firstFinalAtMs: null, finalizeDecodeMs: null,
            finalizeWaitMs: null, finalizePrepMs: null,
            utteranceSampleCount: 0, decodedSampleCount: 0, peakBufferedSamples: 0, nowMs: 1,
        };
        expect(buildPrivateTimingSummary(base).takeSeq).toBeNull();
        expect(buildPrivateTimingSummary({ ...base, takeSeq: 12 }).takeSeq).toBe(12);
    });

    it('measures timeToFirst* from speech-start when available', () => {
        const s = buildPrivateTimingSummary({
            streamStartAtMs: 1000, speechStartAtMs: 1500,
            firstProvisionalAtMs: 2500, firstFinalAtMs: 4500, finalizeDecodeMs: 800,
            finalizeWaitMs: 9962, finalizePrepMs: 120,
            utteranceSampleCount: SR, decodedSampleCount: SR, peakBufferedSamples: 3 * SR, nowMs: 9000,
        });
        expect(s.anchor).toBe('speech');
        expect(s.timeToFirstProvisionalMs).toBe(1000); // 2500 - 1500
        expect(s.timeToFirstFinalMs).toBe(3000);        // 4500 - 1500
        expect(s.finalizeDecodeMs).toBe(800);   // branch 3 (model decode)
        expect(s.finalizeWaitMs).toBe(9962);    // branch 1 (drain + cleanup)
        expect(s.finalizePrepMs).toBe(120);     // branch 2 (concat/capture prep)
        expect(s.utteranceSeconds).toBe(1);
        expect(s.peakBufferedSeconds).toBe(3);
    });

    it('falls back to stream-start anchor when speech-start is unset', () => {
        const s = buildPrivateTimingSummary({
            streamStartAtMs: 1000, speechStartAtMs: null,
            firstProvisionalAtMs: 2000, firstFinalAtMs: null, finalizeDecodeMs: null,
            finalizeWaitMs: null, finalizePrepMs: null,
            utteranceSampleCount: 0, decodedSampleCount: 0, peakBufferedSamples: 0, nowMs: 5000,
        });
        expect(s.anchor).toBe('stream');
        expect(s.timeToFirstProvisionalMs).toBe(1000); // 2000 - 1000
        expect(s.timeToFirstFinalMs).toBeNull();
    });

    it('clamps a pre-anchor timestamp to 0 (never negative)', () => {
        const s = buildPrivateTimingSummary({
            streamStartAtMs: 1000, speechStartAtMs: 2000,
            firstProvisionalAtMs: 1500, firstFinalAtMs: null, finalizeDecodeMs: null,
            finalizeWaitMs: null, finalizePrepMs: null,
            utteranceSampleCount: 0, decodedSampleCount: 0, peakBufferedSamples: 0, nowMs: 3000,
        });
        expect(s.timeToFirstProvisionalMs).toBe(0); // 1500 < 2000 anchor -> clamped
    });

    it('decodedUtteranceSeconds is the authoritative ruler, independent of a raw sample-count over-count (#891)', () => {
        // Reproduces the observed over-count: raw utteranceSampleCount reported ~142.9s while the audio
        // actually decoded (post-trim) was ~93.88s. decodedUtteranceSeconds must reflect the TRUE decoded
        // length so RTF/duration accounting is not corrupted by the accumulator, while the raw field stays
        // visible as a cross-check.
        const s = buildPrivateTimingSummary({
            streamStartAtMs: 0, speechStartAtMs: 0,
            firstProvisionalAtMs: null, firstFinalAtMs: null, finalizeDecodeMs: 24346,
            finalizeWaitMs: null, finalizePrepMs: null,
            utteranceSampleCount: Math.round(142.9 * SR),   // inflated raw accumulator
            decodedSampleCount: Math.round(93.88 * SR),     // true decoded/kept length
            peakBufferedSamples: 0, nowMs: 1,
        });
        expect(s.utteranceSeconds).toBeCloseTo(142.9, 1);        // raw exposed (over-counted)
        expect(s.decodedUtteranceSeconds).toBeCloseTo(93.88, 1); // ruler = true decoded length
        // RTF must be based on the decoded ruler (24346 / (93.88*1000) ≈ 0.259), not the inflated raw.
        expect(s.finalizeDecodeMs! / (s.decodedUtteranceSeconds * 1000)).toBeCloseTo(0.259, 2);
    });

    // #1089 hard capture backstop at the REAL crossing boundary: a frame begins BELOW the cap and would
    // cross it. Production must CLAMP that frame to the remaining head so the buffer never exceeds
    // MAX_UTTERANCE_SAMPLES, drop the overrun tail, fire the duration-only signal exactly once, and preserve
    // the first/middle/final ACCEPTED samples.
    describe('#1089 capture backstop — crossing frame is clamped, never exceeds MAX', () => {
        it('clamps a frame that crosses MAX to the remaining head, drops the overrun, signals once, preserves sentinels', async () => {
            const onCaptureLimitReached = vi.fn();
            // Self-sufficient mock setup (this describe is outside the facade beforeEach), so the test also
            // passes when run in isolation.
            mocks.init.mockResolvedValue(Result.ok('transformers-js'));
            mocks.checkAvailability.mockResolvedValue({ isAvailable: true });
            const capped = new PrivateWhisper({
                onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn(), onReady: vi.fn(),
                onStatusChange: vi.fn(), onCaptureLimitReached,
            });
            await capped.init();
            const engine = capped as unknown as {
                utteranceSampleCount: number;
                utteranceAudioChunks: Float32Array[];
                appendFrameToUtteranceAudio: (frame: Float32Array, energy: { rms: number; peak: number }) => void;
            };
            const MAX = PRIV_STT_DERIVED.MAX_UTTERANCE_SAMPLES;
            const realSpeech = { rms: PRIV_STT.FIRST_TRANSCRIPT_PARTIAL_MIN_RMS + 0.02, peak: 0.4 };

            // Fill to MAX - n with two frames (n samples of headroom remain), then send a frame LARGER than n
            // so it must be clamped to exactly n.
            const n = 1000;
            expect((MAX - n) % 2).toBe(0);
            const F = (MAX - n) / 2;
            const frame1 = new Float32Array(F).fill(0.3); frame1[0] = 0.111;      // first accepted sample
            const frame2 = new Float32Array(F).fill(0.3); frame2[0] = 0.222;      // a middle accepted sample
            engine.appendFrameToUtteranceAudio(frame1, realSpeech);
            engine.appendFrameToUtteranceAudio(frame2, realSpeech);
            expect(engine.utteranceSampleCount).toBe(MAX - n); // still below the cap; headroom = n

            const crossing = new Float32Array(5000).fill(0.3); // 5000 > n → must clamp to n
            crossing[n - 1] = 0.333;  // becomes the FINAL accepted sample after clamp
            crossing[n] = 0.999;      // the FIRST overrun sample — must be DROPPED
            engine.appendFrameToUtteranceAudio(crossing, realSpeech);

            // Never exceeds MAX; the crossing frame contributed exactly its remaining head (n samples).
            expect(engine.utteranceSampleCount).toBe(MAX);
            expect(engine.utteranceAudioChunks.length).toBe(3);
            expect(engine.utteranceAudioChunks[2].length).toBe(n); // overrun tail dropped, only the head kept
            expect(onCaptureLimitReached).toHaveBeenCalledTimes(1);
            expect(onCaptureLimitReached).toHaveBeenCalledWith({
                bufferedSeconds: expect.any(Number),
                limitSeconds: PRIV_STT.MAX_UTTERANCE_SECONDS,
            });

            // A further frame after the cap is refused entirely and does not re-signal.
            engine.appendFrameToUtteranceAudio(new Float32Array(1024).fill(0.3), realSpeech);
            expect(engine.utteranceSampleCount).toBe(MAX);
            expect(onCaptureLimitReached).toHaveBeenCalledTimes(1);

            // First / middle / final ACCEPTED sentinels preserved; the dropped overrun sample is absent.
            expect(engine.utteranceAudioChunks[0][0]).toBeCloseTo(0.111, 5);
            expect(engine.utteranceAudioChunks[1][0]).toBeCloseTo(0.222, 5);
            expect(engine.utteranceAudioChunks[2][n - 1]).toBeCloseTo(0.333, 5); // final accepted sample
            expect(engine.utteranceAudioChunks[2][n]).toBeUndefined();           // 0.999 overrun never stored
        });
    });
});
