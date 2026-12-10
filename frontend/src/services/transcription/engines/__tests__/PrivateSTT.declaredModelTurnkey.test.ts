/**
 * Turn-key STT (PO directive 2026-12-01): the model the app DECLARES before its engine has loaded (the pre-recording
 * attestation intent) must be the effective selection, never a hard-wired Whisper default. Found by the real-worker
 * browser proof: with the config line set to the then-bundled Tiny candidate, Tiny loaded but the declared model was `whisper-base.en`.
 * Drives the REAL facade's `getDeclaredModel()` before any engine is resolved. That declaration is intention only: the save
 * metadata (`getMetadata()`) stays empty until the worker reports a load (PrivateSTT.provenanceTurnkey.test.ts).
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

async function declaredBeforeLoad(id: string) {
    selected.id = id;
    vi.resetModules();
    const { PrivateSTT } = await import('../PrivateSTT');
    const stt = new PrivateSTT({ onTranscriptUpdate: vi.fn(), onReady: vi.fn() });
    return { declared: stt.getDeclaredModel(), saved: stt.getMetadata() };
}

describe('the declared (pre-load) Private model follows the effective selection', () => {
    it('BASELINE: base.en selected → declares whisper-base.en', async () => {
        expect(await declaredBeforeLoad('v2:base.en')).toEqual({ declared: 'whisper-base.en', saved: null });
    });
    it('SWAP: the alternate selected → declares test-whisper, not the Whisper base default', async () => {
        expect(await declaredBeforeLoad('test:alternate-whisper')).toEqual({ declared: 'test-whisper', saved: null });
    });
});
