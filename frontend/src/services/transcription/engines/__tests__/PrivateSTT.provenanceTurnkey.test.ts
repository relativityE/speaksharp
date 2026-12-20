/**
 * Turn-key STT, coordinator finding 3 (save attribution): the SAVED model is only what the worker reported loading for this
 * facade's engine — never the selection. A selected model with no take-bound worker evidence saves as unknown (no metadata,
 * so the save stores NULL and attribution is `unverified`). The selection is still DECLARED to attestation as the expected
 * model, which is intention, not provenance.
 */
import { describe, expect, it, vi } from 'vitest';
import { CANDIDATES, type CandidateId } from '../../candidateRegistry';

const alternate = {
    ...CANDIDATES['v2:base.en'],
    id: 'test:alternate-whisper',
    execution: { ...CANDIDATES['v2:base.en'].execution, localModelId: 'test-whisper' },
};
const selected = vi.hoisted(() => ({ id: 'v2:base.en' as string }));
vi.mock('../../candidateSelection', async (orig) => ({
    ...(await orig() as Record<string, unknown>),
    effectiveCandidate: () => ({ candidate: selected.id === alternate.id ? alternate : CANDIDATES[selected.id as CandidateId], fallbackCause: null }),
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
    it('NEGATIVE CONTROL: the alternate SELECTED, never loaded → no save metadata (stored NULL, unverified); the alternate is only declared', async () => {
        const stt = await facade('test:alternate-whisper');
        expect(stt.getMetadata()).toBeNull();
        expect(stt.getDeclaredModel()).toBe('test-whisper');
    });
    it('engine resolved but the worker has not reported a load → still no save metadata', async () => {
        expect((await facade('test:alternate-whisper', null)).getMetadata()).toBeNull();
    });
    it('POSITIVE: the alternate selected and the worker reported the alternate → saved as the alternate with its candidate identity', async () => {
        const meta = (await facade('test:alternate-whisper', 'test-whisper')).getMetadata();
        expect([meta?.modelName, meta?.engineVersion, meta?.candidateId]).toEqual(['test-whisper', 'private_v2:test-whisper', 'test:alternate-whisper']);
    });
    it('MISMATCH: the alternate selected but the worker reported base → saved as what RAN, without claiming the the alternate candidate', async () => {
        const meta = (await facade('test:alternate-whisper', 'whisper-base.en')).getMetadata();
        expect([meta?.modelName, meta?.engineVersion, meta?.candidateId]).toEqual(['whisper-base.en', 'private_v2:whisper-base.en', undefined]);
    });
    it('BASELINE: base selected and loaded → base, unchanged', async () => {
        const meta = (await facade('v2:base.en', 'whisper-base.en')).getMetadata();
        expect([meta?.modelName, meta?.candidateId]).toEqual(['whisper-base.en', 'v2:base.en']);
    });
});
