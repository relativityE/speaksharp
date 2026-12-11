// @vitest-environment jsdom
/**
 * F3 (repeat-take wait): Start may begin while the engine's warm-up decode still runs, but SETUP TIME KEEPS ITS
 * OLD ENDPOINT.
 *
 * Before F3 the engine's init waited for the warm-up, so `total_ms` ended when the warm-up did. With F3 the init
 * returns when the session is loaded. If the setup clock stopped there, a build with F3 would report a shorter
 * `total_ms` for the same work, and a browser comparison would read that moved endpoint as a speedup. So the
 * acquisition outcome is recorded when the warm-up settles, and classified there the way a failed or cancelled
 * init always was. Each case below is compared with the same work done the old way (warm-up inside init).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import posthog from 'posthog-js';
import { sttRegistry } from '@/services/transcription/STTRegistry';
import { CANDIDATES } from '@/services/transcription/candidateRegistry';
import { analyticsBuffer } from '@/services/AnalyticsBuffer';
import { __resetAcquisitionTelemetry, markIdentitySettled } from '@/services/transcription/modelAcquisitionTelemetry';
import { PrivateSTT } from '@/services/transcription/engines/PrivateSTT';
import { TeardownRejectionError } from '@/contracts/STTEngine';

vi.mock('posthog-js', () => ({
    default: { capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), get_distinct_id: vi.fn(() => 'anon'), __loaded: true },
}));
vi.mock('@/services/transcription/candidateSelection', async (orig) => {
    const actual = await orig() as Record<string, unknown>;
    return { ...actual, effectiveCandidate: () => ({ candidate: CANDIDATES['v2:base.en'], fallbackCause: null }) };
});

const captured = () => (posthog.capture as unknown as { mock: { calls: Array<[string, Record<string, unknown>]> } }).mock.calls;
const events = (name: string) => captured().filter((c) => c[0] === name).map((c) => c[1]);
const success = () => events('private_model_acquisition_success');
const failure = () => events('private_model_acquisition_failure');
const cancelled = () => events('private_model_acquisition_cancelled');
async function drain() {
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
}

const PROBE_MS = 400;
/** Pipeline built, session loaded: where an F3 init returns. */
const LOADED_MS = 1_400;
/** The one-second silent warm-up decode, padded to the 30 s window. */
const WARMUP_MS = 4_000;

let clock = 0;
const advance = (ms: number) => { clock += ms; };

type PrivateAccess = {
    initSelectedEngine: (t: string) => Promise<{ isOk: boolean }>;
    publishResolvedIdentity: () => void;
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

/**
 * Registers an engine whose init takes `initMs` and fails with `initError` if given. With `warmUp`, it behaves like
 * the F3 engine: init returns at `loaded` and `whenWarmedUp()` settles later. Without it, it behaves like the engine
 * before F3, whose init included the warm-up.
 */
function stageEngine({ initMs, initError, warmUp }: { initMs: number; initError?: Error; warmUp?: Promise<Error | null> }) {
    (globalThis as unknown as { caches: unknown }).caches = {
        match: async () => { advance(PROBE_MS / 12); return undefined; },
    };
    sttRegistry.clear();
    sttRegistry.register('transformers-js', (() => ({
        init: vi.fn(async () => {
            advance(initMs);
            return initError ? { isOk: false as const, error: initError } : { isOk: true as const, data: undefined };
        }),
        start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined),
        transcribe: vi.fn(async () => ''),
        getMetadata: () => ({ engineVersion: 'test', modelName: 'test', deviceType: 'browser' }),
        ...(warmUp ? { whenWarmedUp: () => warmUp } : {}),
    })) as never);
    const stt = new PrivateSTT({} as never) as unknown as PrivateAccess;
    stt.publishResolvedIdentity = () => {};
    return stt;
}

beforeEach(() => {
    vi.clearAllMocks();
    __resetAcquisitionTelemetry();
    analyticsBuffer.queue.length = 0;
    analyticsBuffer.ready = true;
    analyticsBuffer.resetIdentity();
    markIdentitySettled();
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((() => []) as typeof performance.getEntriesByType);
});
afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as unknown as { caches?: unknown }).caches;
});

describe('F3: setup time still ends when the warm-up decode ends', () => {
    it('CONTROL: before F3, init includes the warm-up and total_ms ends with it', async () => {
        const stt = stageEngine({ initMs: LOADED_MS + WARMUP_MS });
        expect((await stt.initSelectedEngine('transformers-js')).isOk).toBe(true);
        await drain();
        expect(success()).toHaveLength(1);
        expect(success()[0]!.total_ms).toBe(PROBE_MS + LOADED_MS + WARMUP_MS);
    });

    it('init returns at loaded, but setup is recorded at the end of the warm-up, with the same total as before', async () => {
        const warmUp = deferred<Error | null>();
        const stt = stageEngine({ initMs: LOADED_MS, warmUp: warmUp.promise });

        // Start can go ahead now: init has returned while the warm-up still runs.
        expect((await stt.initSelectedEngine('transformers-js')).isOk).toBe(true);
        await drain();
        expect(success(), 'setup is not over until the warm-up is').toHaveLength(0);

        advance(WARMUP_MS);
        warmUp.resolve(null);
        await drain();
        expect(success()).toHaveLength(1);
        expect(success()[0]!.total_ms, 'same work, same endpoint, same number').toBe(PROBE_MS + LOADED_MS + WARMUP_MS);
        expect(failure()).toHaveLength(0);
    });

    it('a warm-up that fails after init is recorded as the same setup failure a failed init was', async () => {
        const error = () => new Error('TransformersJS worker request timed out after 120000ms (init).');

        const before = stageEngine({ initMs: LOADED_MS + WARMUP_MS, initError: error() });
        expect((await before.initSelectedEngine('transformers-js')).isOk).toBe(false);
        await drain();
        expect(failure()).toHaveLength(1);
        const baseline = failure()[0]!;
        expect(baseline.error_code).toBe('timeout');
        vi.clearAllMocks();
        __resetAcquisitionTelemetry();
        markIdentitySettled();
        clock = 0;

        const warmUp = deferred<Error | null>();
        const after = stageEngine({ initMs: LOADED_MS, warmUp: warmUp.promise });
        expect((await after.initSelectedEngine('transformers-js')).isOk).toBe(true);
        advance(WARMUP_MS);
        warmUp.resolve(error());
        await drain();

        expect(success(), 'a setup whose warm-up failed never reads as a success').toHaveLength(0);
        expect(failure()).toHaveLength(1);
        expect(failure()[0]!.error_code).toBe(baseline.error_code);
        expect(failure()[0]!.total_ms).toBe(baseline.total_ms);
    });

    it('a teardown during the warm-up is recorded as a cancelled setup, never a failure or a success', async () => {
        const warmUp = deferred<Error | null>();
        const stt = stageEngine({ initMs: LOADED_MS, warmUp: warmUp.promise });
        expect((await stt.initSelectedEngine('transformers-js')).isOk).toBe(true);
        advance(1_000);
        warmUp.resolve(new TeardownRejectionError('TransformersJS worker destroyed.'));
        await drain();

        expect(success()).toHaveLength(0);
        expect(failure()).toHaveLength(0);
        expect(cancelled()).toHaveLength(1);
        expect(cancelled()[0]!.total_ms).toBe(PROBE_MS + LOADED_MS + 1_000);
    });
});
