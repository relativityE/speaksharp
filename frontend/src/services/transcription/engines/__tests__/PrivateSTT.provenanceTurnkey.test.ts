/**
 * Turn-key STT, coordinator finding 3 (save attribution): the SAVED model is only what the worker reported loading for this
 * facade's engine — never the selection. A selected model with no take-bound worker evidence saves as unknown (no metadata,
 * so the save stores NULL and attribution is `unverified`). The selection is still DECLARED to attestation as the expected
 * model, which is intention, not provenance.
 */
import { describe, expect, it, vi } from 'vitest';
import { CANDIDATES, type CandidateId } from '../../candidateRegistry';

const selected = vi.hoisted(() => ({ id: 'v2:base.en' as string }));
vi.mock('../../candidateSelection', async (orig) => ({
    ...(await orig() as Record<string, unknown>),
    effectiveCandidate: () => ({ candidate: CANDIDATES[selected.id as CandidateId], fallbackCause: null }),
}));

type Internals = { engine: unknown; _engineType: string | null; resolvedSelection: (freeze?: boolean) => unknown };

async function facade(id: string, loaded?: string | null) {
    selected.id = id;
    vi.resetModules();
    const { PrivateSTT } = await import('../PrivateSTT');
    const stt = new PrivateSTT({ onTranscriptUpdate: vi.fn(), onReady: vi.fn() });
    if (loaded !== undefined) {
        const internals = stt as unknown as Internals;
        internals.resolvedSelection(true);
        internals._engineType = 'transformers-js';
        internals.engine = { type: 'transformers-js', getLoadedModel: () => loaded };
    }
    return stt;
}

describe('saved Private provenance comes only from the worker-reported loaded model', () => {
    it('NEGATIVE CONTROL: tiny SELECTED, never loaded → no save metadata (stored NULL, unverified); tiny is only declared', async () => {
        const stt = await facade('xenova:whisper-tiny.en');
        expect(stt.getMetadata()).toBeNull();
        expect(stt.getDeclaredModel()).toBe('whisper-tiny.en');
    });
    it('engine resolved but the worker has not reported a load → still no save metadata', async () => {
        expect((await facade('xenova:whisper-tiny.en', null)).getMetadata()).toBeNull();
    });
    it('POSITIVE: tiny selected and the worker reported tiny → saved as tiny with its candidate identity', async () => {
        const meta = (await facade('xenova:whisper-tiny.en', 'whisper-tiny.en')).getMetadata();
        expect([meta?.modelName, meta?.engineVersion, meta?.candidateId]).toEqual(['whisper-tiny.en', 'private_v2:whisper-tiny.en', 'xenova:whisper-tiny.en']);
    });
    it('MISMATCH: tiny selected but the worker reported base → saved as what RAN, without claiming the tiny candidate', async () => {
        const meta = (await facade('xenova:whisper-tiny.en', 'whisper-base.en')).getMetadata();
        expect([meta?.modelName, meta?.engineVersion, meta?.candidateId]).toEqual(['whisper-base.en', 'private_v2:whisper-base.en', undefined]);
    });
    it('BASELINE: base selected and loaded → base, unchanged', async () => {
        const meta = (await facade('v2:base.en', 'whisper-base.en')).getMetadata();
        expect([meta?.modelName, meta?.candidateId]).toEqual(['whisper-base.en', 'v2:base.en']);
    });
});
