/** PO 2026-12-24: the bar shows the speech download's status to 100%. What the service publishes for the percents it is given. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep the packaged WASM URLs out of the isolated evidence copy.
vi.mock('../engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
import TranscriptionService from '../TranscriptionService';
import { buildPolicyForUser } from '../TranscriptionPolicy';
import { useSessionStore } from '@/stores/useSessionStore';

type Inside = { mode: string; processModelLoadProgress(percent: number | null): void; markPrivateModelInitFailed(error: unknown): void };
let service: TranscriptionService;
let inside: Inside;
const shown = () => { const { modelLoadingProgress, sttStatus } = useSessionStore.getState(); return { bar: modelLoadingProgress, type: sttStatus.type, percent: sttStatus.progress, says: sttStatus.message }; };

beforeEach(() => {
    useSessionStore.getState().resetSession();
    service = new TranscriptionService({ policy: buildPolicyForUser(true, 'private'), onModelLoadProgress: vi.fn(), onReady: vi.fn(), onTranscriptUpdate: vi.fn() } as never);
    inside = service as unknown as Inside;
    inside.mode = 'private';
});
afterEach(async () => { await service.destroy(); useSessionStore.getState().resetSession(); });

it('RED: at 1% it is downloading at 1%, not “Download complete”', () => {
    inside.processModelLoadProgress(0);
    inside.processModelLoadProgress(1);
    expect(shown()).toEqual({ bar: 1, type: 'downloading', percent: 1, says: 'Downloading first-time setup files... 1%' });
});

it('a download that fails leaves no percent behind, and a retry starts from 0', () => {
    inside.processModelLoadProgress(60);
    inside.markPrivateModelInitFailed(new Error('network lost'));
    expect(shown()).toMatchObject({ bar: null, type: 'init-failed', percent: undefined });
    inside.processModelLoadProgress(0);
    expect(shown()).toMatchObject({ bar: 0, type: 'downloading' });
});
