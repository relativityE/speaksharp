/**
 * Sam's review of guard v2 (2026-12-24): the check that withholds a take must sit at every place this service opens the
 * microphone, not only at the start of `startTranscription`, which still awaits a policy change and a teardown after it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TranscriptionService from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { Result } from '../modes/types';
import { createMicStream } from '../utils/audioUtils';
import { CaptureWithheldError } from '../captureWithheld';
import { buildPolicyForUser } from '../TranscriptionPolicy';
import type { MicStream } from '../utils/types';

// This suite reads no speech-engine asset. Keep the packaged WASM URLs out of the isolated evidence copy.
vi.mock('../engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('../STTStrategyFactory');
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));

const REASON = 'Start unlocks when meaning-based detection is ready.';
const policy = buildPolicyForUser(true, 'private');
const engine = { start: vi.fn(), terminate: vi.fn() };
let lost: boolean;
let service: TranscriptionService;
let stream: { stop: ReturnType<typeof vi.fn>; onFrame: ReturnType<typeof vi.fn> };

beforeEach(() => {
    vi.clearAllMocks();
    lost = false;
    stream = { stop: vi.fn(), onFrame: vi.fn(() => () => {}) };
    vi.mocked(createMicStream).mockImplementation(async () => stream as unknown as MicStream);
    engine.start.mockResolvedValue(undefined);
    engine.terminate.mockResolvedValue(undefined);
    vi.mocked(STTStrategyFactory.create).mockReturnValue({
        checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }), init: vi.fn().mockResolvedValue(Result.ok(undefined)),
        stop: vi.fn().mockResolvedValue(undefined), getEngineType: () => 'mock', getTranscript: vi.fn().mockResolvedValue(''), ...engine,
    } as unknown as ReturnType<typeof STTStrategyFactory.create>);
    service = new TranscriptionService({
        onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn(), onReady: vi.fn(), onStatusChange: vi.fn(), session: null,
        navigate: vi.fn() as never, getAssemblyAIToken: vi.fn(), policy,
    });
    service.setCaptureGuard(() => (lost ? REASON : null));
});
afterEach(async () => { await service.destroy().catch(() => undefined); });

const start = () => service.startTranscription(policy, [], { focusDetection: true }).then(() => null, (error: unknown) => error);

describe('a withheld take never reaches the microphone', () => {
    it.each([
        ['the first microphone request (a service that has not been prepared)', async () => {}],
        ['the microphone request of a prepared engine', async () => { await service.warmUp('private'); }],
    ])('RED: lost during the policy change — %s is never made', async (_label, prepare) => {
        await prepare();
        vi.spyOn(service, 'updatePolicy').mockImplementation(async () => { await Promise.resolve(); lost = true; });
        expect(await start()).toBeInstanceOf(CaptureWithheldError);
        expect(createMicStream).not.toHaveBeenCalled();
        expect(engine.start).not.toHaveBeenCalled();
        expect(service.getState(), 'a refusal is not an engine or microphone failure').not.toBe('FAILED');
    });

    it.each([
        ['an unprepared service', async () => {}],
        ['a prepared engine', async () => { await service.warmUp('private'); }],
    ])('RED: lost while the person answers the prompt, %s — the microphone closes and no engine is prepared for the take', async (_label, prepare) => {
        await prepare();
        const created = vi.mocked(STTStrategyFactory.create).mock.calls.length;
        vi.mocked(createMicStream).mockImplementation(async () => { lost = true; return stream as unknown as MicStream; });
        const refused = await start();
        expect(refused).toBeInstanceOf(CaptureWithheldError);
        expect((refused as Error).message).toBe(REASON);
        expect(vi.mocked(STTStrategyFactory.create).mock.calls.length, 'nothing more is prepared after the answer').toBe(created);
        expect(service.getStartError(), 'the microphone was not refused').toBeNull();
        expect(engine.start).not.toHaveBeenCalled();
        await service.destroy();
        expect(stream.stop).toHaveBeenCalled();
    });

    it('CONTROL: with nothing lost, both routes still record', async () => {
        expect(await start()).toBeNull();
        expect(service.getState()).toBe('RECORDING');
        expect(createMicStream).toHaveBeenCalledTimes(1);
    });

    it('CONTROL: with no guard set, as in Open Mic, a lost meaning model changes nothing', async () => {
        lost = true;
        service.setCaptureGuard(null);
        expect(await start()).toBeNull();
        expect(service.getState()).toBe('RECORDING');
    });
});
