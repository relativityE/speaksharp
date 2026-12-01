/**
 * Turn-key STT adoption (PO directive 2026-12-01): once a candidate is qualified, the ONE `candidate` line in
 * `config/private-stt.config.json` must be the only thing that decides which model every reader reports. This file swaps
 * that one line (via the config module) to a candidate made activation-ready HERE ONLY — standing in for the separate,
 * reviewed qualification step — and requires every model reader to follow it. Shipping config stays `v2:base.en`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const config = vi.hoisted(() => ({ value: { candidate: 'v2:base.en' } as Record<string, unknown> }));
vi.mock('../../../config/private-stt.config.json', () => ({ get default() { return config.value; } }));
vi.mock('../candidateRegistry', async (importOriginal) => {
    const real = await importOriginal<typeof import('../candidateRegistry')>();
    // Test-only stand-in for qualification: tiny.en is activation-ready in THIS file, nowhere else.
    const tiny = { ...real.CANDIDATES['xenova:whisper-tiny.en'], activationReady: true, notReadyReason: undefined };
    return { ...real, CANDIDATES: { ...real.CANDIDATES, 'xenova:whisper-tiny.en': tiny } };
});

async function readers() {
    vi.resetModules();
    const { effectiveCandidate } = await import('../candidateSelection');
    const { resolvePrivateModel } = await import('../utils/privateModelFlag');
    const { PRIV_STT_MODELS } = await import('../sttConstants');
    const { ModelManager } = await import('../ModelManager');
    const { collectSttIdentityFromWindow } = await import('../sttIdentity');
    const identity = collectSttIdentityFromWindow({ __SPEECH_RUNTIME_DEBUG__: () => ({ serviceMode: 'private' }) } as unknown as Window);
    return {
        effective: effectiveCandidate({ candidate: config.value.candidate as string }, { VITE_INTERNAL_BUILD: 'false' }, false, null).candidate,
        resolved: resolvePrivateModel(),
        configuredDefault: PRIV_STT_MODELS.DEFAULT,
        sizeMb: ModelManager.getModelSizeMB('transformers-js'),
        identityKey: identity.modelId,
    };
}

describe('turn-key STT: one config line decides every model reader', () => {
    beforeEach(() => { config.value = { candidate: 'v2:base.en' }; });

    it('BASELINE: the shipping config reports base.en everywhere', async () => {
        const r = await readers();
        expect(r.effective.id).toBe('v2:base.en');
        expect(r.resolved).toBe('whisper-base.en');
        expect(r.configuredDefault).toBe('whisper-base.en');
        expect(r.identityKey).toBe('whisper-base.en');
        expect(r.sizeMb).toBe(r.effective.execution.expectedDownloadMb);
    });

    it('ONE-LINE SWAP: a qualified candidate in the config line is what every reader reports', async () => {
        config.value = { candidate: 'xenova:whisper-tiny.en' };
        const r = await readers();
        expect(r.effective.id).toBe('xenova:whisper-tiny.en');
        expect(r.resolved).toBe('whisper-tiny.en');
        expect(r.configuredDefault).toBe('whisper-tiny.en');
        expect(r.identityKey).toBe('whisper-tiny.en');
        expect(r.sizeMb).toBe(r.effective.execution.expectedDownloadMb);
    });

    it('REVERT: putting the same line back restores base.en everywhere', async () => {
        config.value = { candidate: 'xenova:whisper-tiny.en' };
        await readers();
        config.value = { candidate: 'v2:base.en' };
        const r = await readers();
        expect([r.effective.id, r.resolved, r.configuredDefault, r.identityKey]).toEqual(['v2:base.en', 'whisper-base.en', 'whisper-base.en', 'whisper-base.en']);
    });

    it('SAFETY KILL still outranks the config line: a killed swap reports and runs the floor model', async () => {
        config.value = { candidate: 'xenova:whisper-tiny.en' };
        vi.doMock('../safetyKill', async (importOriginal) => ({ ...(await importOriginal<typeof import('../safetyKill')>()), isRemoteSafetyKillEngaged: () => true }));
        try {
            vi.resetModules();
            const { effectiveCandidate } = await import('../candidateSelection');
            const { resolvePrivateModel } = await import('../utils/privateModelFlag');
            expect(effectiveCandidate().candidate.id).toBe('v2:base.en');
            expect(resolvePrivateModel()).toBe('whisper-base.en');
        } finally {
            vi.doUnmock('../safetyKill');
        }
    });

    it('NEGATIVE: an unknown id refuses — no reader silently reports a different model', async () => {
        config.value = { candidate: 'xenova:whisper-nonexistent' };
        vi.resetModules();
        const { activeCandidate } = await import('../candidateSelection');
        expect(() => activeCandidate(config.value as { candidate: string }, { VITE_INTERNAL_BUILD: 'false' })).toThrow(/unknown Private STT candidate/);
    });

    it('NEGATIVE: an activation-ineligible id refuses in a production build', async () => {
        config.value = { candidate: 'parakeet:tdt-v3:int8' };
        vi.resetModules();
        const { activeCandidate } = await import('../candidateSelection');
        expect(() => activeCandidate(config.value as { candidate: string }, { VITE_INTERNAL_BUILD: 'false' })).toThrow(/not approved as a production default/);
    });
});
