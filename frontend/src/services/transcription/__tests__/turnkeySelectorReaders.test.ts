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
    // A synthetic candidate exercises config propagation without a second real model.
    const base = real.CANDIDATES['v2:base.en'];
    const alternate = {
        ...base, id: 'test:alternate-whisper',
        execution: { ...base.execution, localModelId: 'test-whisper', expectedDownloadMb: 45 },
    };
    return { ...real, CANDIDATES: { ...real.CANDIDATES, 'test:alternate-whisper': alternate } };
});

async function readers() {
    vi.resetModules();
    const { effectiveCandidate } = await import('../candidateSelection');
    const { resolvePrivateModel } = await import('../utils/privateModelFlag');
    const { PRIV_STT_MODELS } = await import('../sttConstants');
    const { ModelManager } = await import('../ModelManager');
    const { collectSttIdentityFromWindow } = await import('../sttIdentity');
    const dbg = { __SPEECH_RUNTIME_DEBUG__: () => ({ serviceMode: 'private' }) };
    const beforeLoad = collectSttIdentityFromWindow(dbg as unknown as Window);
    const loaded = (model: string) => collectSttIdentityFromWindow({ ...dbg, __PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__: { model } } as unknown as Window);
    return {
        effective: effectiveCandidate({ candidate: config.value.candidate as string }, { VITE_INTERNAL_BUILD: 'false' }, false, null).candidate,
        resolved: resolvePrivateModel(),
        configuredDefault: PRIV_STT_MODELS.DEFAULT,
        sizeMb: ModelManager.getModelSizeMB('transformers-js'),
        identityBeforeLoad: beforeLoad.modelId,
        identityAfterLoad: (model: string) => loaded(model).modelId,
    };
}

describe('turn-key STT: one config line decides every model reader', () => {
    beforeEach(() => { config.value = { candidate: 'v2:base.en' }; });

    it('BASELINE: the shipping config reports base.en everywhere', async () => {
        const r = await readers();
        expect(r.effective.id).toBe('v2:base.en');
        expect(r.resolved).toBe('whisper-base.en');
        expect(r.configuredDefault).toBe('whisper-base.en');
        // Identity is runtime evidence only: unknown before the worker reports, then exactly what it reported.
        expect(r.identityBeforeLoad).toBe('NOT_AVAILABLE');
        expect(r.identityAfterLoad('whisper-base.en')).toBe('whisper-base.en');
        expect(r.sizeMb).toBe(r.effective.execution.expectedDownloadMb);
    });

    it('ONE-LINE SWAP: a qualified candidate in the config line is what every reader reports', async () => {
        config.value = { candidate: 'test:alternate-whisper' };
        const r = await readers();
        expect(r.effective.id).toBe('test:alternate-whisper');
        expect(r.resolved).toBe('test-whisper');
        expect(r.configuredDefault).toBe('test-whisper');
        expect(r.identityBeforeLoad).toBe('NOT_AVAILABLE'); // the configured model is never claimed before the worker confirms it
        expect(r.identityAfterLoad('test-whisper')).toBe('test-whisper');
        expect(r.sizeMb).toBe(r.effective.execution.expectedDownloadMb);
    });

    it('REVERT: putting the same line back restores base.en everywhere', async () => {
        config.value = { candidate: 'test:alternate-whisper' };
        await readers();
        config.value = { candidate: 'v2:base.en' };
        const r = await readers();
        expect([r.effective.id, r.resolved, r.configuredDefault]).toEqual(['v2:base.en', 'whisper-base.en', 'whisper-base.en']);
    });

    it('SAFETY KILL still outranks the config line: a killed swap reports and runs the floor model', async () => {
        config.value = { candidate: 'test:alternate-whisper' };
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

describe('turn-key STT: saved provenance never claims the selected model ran', () => {
    beforeEach(() => { config.value = { candidate: 'v2:base.en' }; });

    it('NEGATIVE CONTROL: alternate model is SELECTED but never loads → the save metadata carries no model and no engine', async () => {
        config.value = { candidate: 'test:alternate-whisper' };
        vi.resetModules();
        const { unknownEngineSaveMetadata } = await import('../../SpeechRuntimeController');
        const metadata = unknownEngineSaveMetadata();
        expect(metadata.modelName).toBeUndefined();   // saved as NULL by the save RPC, never 'test-whisper'
        expect(metadata.engineVersion).toBeUndefined();
        expect(JSON.stringify(metadata)).not.toMatch(/whisper|base\.en|transformers-js/);
    });

    it('BOTH save paths (initial placeholder and final) use the unknown fallback, never the selection', async () => {
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const src = readFileSync(resolve(process.cwd(), process.cwd().endsWith('frontend') ? '' : 'frontend', 'src/services/SpeechRuntimeController.ts'), 'utf8');
        expect(src.match(/service\.getMetadata\?\.\(\) \|\| unknownEngineSaveMetadata\(\)/g)?.length).toBe(2);
        expect(src).not.toMatch(/modelName:\s*resolvePrivateModel\(\)/);
    });
});
