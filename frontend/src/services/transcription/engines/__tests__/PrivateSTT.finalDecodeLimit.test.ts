// @vitest-environment happy-dom
/**
 * Sam 2026-12-24 (CR-2): whichever engine a take ran on, a final decode that runs out of time is reported as exactly that, so the
 * review can say that words may be missing. The default engine keeps its own limit (it also has to end its worker).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinalDecodeTimeoutError } from '../../modes/types';

vi.mock('@xenova/transformers', () => ({}));
vi.mock('../transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));

describe('PrivateSTT: the final decode limit on every engine', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const audio = new Float32Array(16_000);
    const facade = async (engineType: string, transcribe: (...a: unknown[]) => Promise<unknown>) => {
        const { PrivateSTT } = await import('../PrivateSTT');
        const pstt = new PrivateSTT({ onTranscriptUpdate: vi.fn(), onReady: vi.fn() } as never);
        Object.assign(pstt, { engine: { transcribe }, _engineType: engineType });
        return pstt;
    };
    const never = () => new Promise(() => undefined);
    const settledAt = async (run: Promise<unknown>, ms: number) => {
        let done = false;
        void run.then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(ms - 1);
        expect(done, `not before ${ms} ms`).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        return await run as { isOk: boolean; error: Error };
    };

    it('v4: its 40 s limit on the final decode is reported as a final decode that ran out of time', async () => {
        const pstt = await facade('transformers-js-v4', never);
        const result = await settledAt(pstt.transcribe(audio, { final: true, budgetMs: 220_000 }), 40_000);
        expect(result.isOk).toBe(false);
        expect(result.error).toBeInstanceOf(FinalDecodeTimeoutError);
    });

    it('v4: never longer than the time the take has left', async () => {
        const pstt = await facade('transformers-js-v4', never);
        const result = await settledAt(pstt.transcribe(audio, { final: true, budgetMs: 9_000 }), 9_000);
        expect(result.error).toBeInstanceOf(FinalDecodeTimeoutError);
    });

    it('NEGATIVE CONTROL: a live v4 decode at the same limit is an ordinary failure', async () => {
        const pstt = await facade('transformers-js-v4', never);
        const result = await settledAt(pstt.transcribe(audio, { budgetMs: 220_000 }), 40_000);
        expect(result.isOk).toBe(false);
        expect(result.error).not.toBeInstanceOf(FinalDecodeTimeoutError);
    });

    it.each(['moonshine-streaming', 'granite-ctc', 'parakeet-tdt'])('%s: the final decode ends with the take\'s time; an answer in time and a live decode are unchanged', async (type) => {
        const stuck = await facade(type, never);
        const result = await settledAt(stuck.transcribe(audio, { final: true, budgetMs: 220_000 }), 220_000);
        expect(result.error).toBeInstanceOf(FinalDecodeTimeoutError);
        const transcribe = vi.fn(async () => ({ isOk: true, data: 'all of it' }));
        const quick = await facade(type, transcribe);
        const options = { final: true, budgetMs: 220_000 };
        expect(await quick.transcribe(audio, options)).toEqual({ isOk: true, data: 'all of it' });
        expect(transcribe, 'the engine is still told this is the final decode').toHaveBeenCalledWith(audio, options);
    });

    it('the default engine keeps its own limit: the facade adds none', async () => {
        const pstt = await facade('transformers-js', never);
        let done = false;
        void pstt.transcribe(audio, { final: true, budgetMs: 1_000 }).then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(300_000);
        expect(done).toBe(false);
    });
});
