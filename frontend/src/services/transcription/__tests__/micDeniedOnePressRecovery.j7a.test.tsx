/**
 * J7.a: after a refused microphone is allowed, ONE press on the same page records.
 *
 * A denied microphone is a microphone problem, not a Private model failure: mic acquisition runs before any model work.
 * Publishing it as `data-model-status="error"` made MicCard offer only "Retry Private setup" (`mic-retry`), which re-runs
 * model setup and never records, so the person needed a second press (and was told Private transcription had failed).
 * The page must instead keep offering the Start control it showed before the press (`mic-start`, or `mic-download` on a cold
 * model), so the one press after allowing the microphone re-requests it and records. A genuine setup failure keeps Retry.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, URL as NodeURL } from 'node:url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';
import type { NavigateFunction } from 'react-router-dom';
import TranscriptionService from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { Result } from '../modes/types';
import { createMicStream } from '../utils/audioUtils';
import type { MicStream } from '../utils/types';
import { MicCard } from '@/components/session/MicCard';
import { useSessionStore } from '@/stores/useSessionStore';
import { publishPageModelStatus, resetPageModelStatusForTests } from '../pageModelStatus';

vi.mock('../STTStrategyFactory');
// The engine strategy is mocked; this test does not need a speech WASM asset from the host checkout.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => {
    const prefix = '/test-wasm/';
    return {
        TRANSFORMERS_V2_WASM_PATH_PREFIX: prefix,
        TRANSFORMERS_V2_WASM_ASSET_URLS: Object.fromEntries(
            ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm']
                .map(name => [name, prefix + name]),
        ),
    };
});
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

const denied = () => Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
const grantedMic = () => ({ stop: vi.fn(), close: vi.fn(), onFrame: vi.fn().mockReturnValue(() => {}), offFrame: vi.fn(), sampleRate: 16000, state: 'ready' } as unknown as MicStream);

let engineInit: ReturnType<typeof vi.fn>;
function strategy(init: () => Promise<unknown>) {
    engineInit = vi.fn(init);
    vi.mocked(STTStrategyFactory.create).mockReturnValue({
        checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }),
        init: engineInit,
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        terminate: vi.fn().mockResolvedValue(undefined),
        getEngineType: vi.fn().mockReturnValue('whisper-turbo'),
    } as unknown as ReturnType<typeof STTStrategyFactory.create>);
}

const service = () => new TranscriptionService({
    onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn(), onReady: vi.fn(), onStatusChange: vi.fn(),
    session: null, navigate: vi.fn() as unknown as NavigateFunction, getAssemblyAIToken: vi.fn(),
});

const published = () => document.documentElement.getAttribute('data-model-status');

/** The MicCard capture control the person is offered for the page's published model status. */
function offeredControl(): string | null {
    render(<MicCard onStart={vi.fn()} onDownloadModel={vi.fn()} privateModelStatus={published() ?? 'idle'} />);
    const el = screen.queryByTestId('mic-start') ?? screen.queryByTestId('mic-download') ?? screen.queryByTestId('mic-retry');
    const id = el?.getAttribute('data-testid') ?? null;
    cleanup();
    return id;
}

beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.removeAttribute('data-model-status');
    resetPageModelStatusForTests();
});

describe('J7.a: a refused microphone, once allowed, records in one press on the same page', () => {
    it('G1: denied → the page keeps its Start control; allowed → one press records', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service(); // the page's service exists before the person presses
        publishPageModelStatus('ready'); // the cached model, before the press
        vi.mocked(createMicStream).mockRejectedValue(denied());
        await page.startTranscription().catch(() => undefined);
        expect(page.getStartError()?.name).toBe('NotAllowedError');
        expect(published()).toBe('ready');
        expect(offeredControl()).toBe('mic-start');

        // The person allows the microphone, then presses the offered Start once.
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        await page.startTranscription();
        expect(page.getState()).toBe('RECORDING');
        expect(published()).toBe('ready');
        // G5: the recovered take runs on the Private engine it was asked for; nothing fell back to Cloud.
        const modes = vi.mocked(STTStrategyFactory.create).mock.calls.map(([mode]) => mode);
        expect(modes.length).toBeGreaterThan(0);
        expect(modes.every((mode) => mode === 'private')).toBe(true);
    });

    it('G4: a cold model denied before any download keeps "Download & start recording", not Retry', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service();
        publishPageModelStatus('download-required');
        vi.mocked(createMicStream).mockRejectedValue(denied());
        await page.startTranscription().catch(() => undefined);
        expect(published()).toBe('download-required');
        expect(offeredControl()).toBe('mic-download');
        // The controller states the blocked microphone before it tears the refused service down.
        const blocked = { type: 'error' as const, message: 'Microphone access is blocked.' };
        useSessionStore.getState().setSTTStatus(blocked);
        // The refused service is torn down; its teardown must not replace the disclosed download with a plain Start.
        await page.destroy();
        // ...nor the blocked-microphone message with "Ready" (nightly J7.a: it was erased before anyone could read it).
        expect(useSessionStore.getState().sttStatus).toMatchObject(blocked);
        expect(published()).toBe('download-required');
        expect(offeredControl()).toBe('mic-download');
    });

    it('G3: still denied → the press re-asks, nothing records, no model setup runs, the Start control stays', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service();
        publishPageModelStatus('ready');
        vi.mocked(createMicStream).mockRejectedValue(denied());
        await page.startTranscription().catch(() => undefined);
        await page.startTranscription().catch(() => undefined);
        expect(vi.mocked(createMicStream)).toHaveBeenCalledTimes(2);
        expect(engineInit).not.toHaveBeenCalled();
        expect(page.getState()).not.toBe('RECORDING');
        expect(published()).toBe('ready');
        expect(offeredControl()).toBe('mic-start');
        // Sam: the warm Start control is still correct after the refused service's teardown.
        await page.destroy();
        expect(published()).toBe('ready');
        expect(offeredControl()).toBe('mic-start');
    });

    it('G2 (negative control): a genuine model-setup failure after a granted microphone still offers Retry', async () => {
        strategy(async () => Result.err(new Error('model setup failed')));
        const page = service();
        publishPageModelStatus('ready');
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        await page.startTranscription().catch(() => undefined);
        expect(page.getState()).toBe('INIT_FAILED');
        expect(published()).toBe('init-failed');
        expect(offeredControl()).toBe('mic-retry');
    });

    it('G6 (Sam): a stale mic refusal never masks a genuine model-setup failure on the next attempt', async () => {
        strategy(async () => Result.err(new Error('model setup failed')));
        const page = service();
        publishPageModelStatus('ready');
        vi.mocked(createMicStream).mockRejectedValue(denied());
        await page.startTranscription().catch(() => undefined);
        expect(published()).toBe('ready');
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        await page.startTranscription().catch(() => undefined);
        expect(page.getState()).toBe('INIT_FAILED');
        expect(published()).toBe('init-failed');
        expect(offeredControl()).toBe('mic-retry');
        await page.destroy(); // the failure, and its Retry, survive the teardown
        expect(published()).toBe('init-failed');
    });

    it('G6b (Sam): after a mic refusal, a later FAILED that is not a mic refusal still publishes the failure', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service();
        publishPageModelStatus('ready');
        vi.mocked(createMicStream).mockRejectedValue(denied());
        await page.startTranscription().catch(() => undefined);
        expect(published()).toBe('ready');
        // The microphone is allowed, but the engine fails to start recording: a real failure, not the old refusal.
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        const created = vi.mocked(STTStrategyFactory.create);
        created.mockReturnValue({
            checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }),
            init: vi.fn(async () => Result.ok(undefined)),
            start: vi.fn().mockRejectedValue(new Error('engine start failed')),
            stop: vi.fn().mockResolvedValue(undefined),
            terminate: vi.fn().mockResolvedValue(undefined),
            getEngineType: vi.fn().mockReturnValue('whisper-turbo'),
        } as unknown as ReturnType<typeof STTStrategyFactory.create>);
        await page.startTranscription().catch(() => undefined);
        expect(page.getState()).toBe('FAILED');
        expect(published()).toBe('error');
        expect(offeredControl()).toBe('mic-retry');
    });

    it('G7 (Sam ownership): a late refusal never overwrites a newer attempt\'s status on the page', async () => {
        strategy(async () => Result.err(new Error('model setup failed')));
        const older = service();
        publishPageModelStatus('ready');
        let refuse!: (e: Error) => void;
        vi.mocked(createMicStream).mockImplementationOnce(() => new Promise<MicStream>((_, reject) => { refuse = reject; }));
        const olderPress = older.startTranscription().catch(() => undefined);
        await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
        // A newer attempt (a new page service) takes the page while the older microphone request is still open.
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        const newer = service();
        await newer.startTranscription().catch(() => undefined);
        expect(newer.getState()).toBe('INIT_FAILED');
        expect(published()).toBe('init-failed');
        // The older request is refused late: it must not restore its stale pre-press status over the newer one.
        refuse(denied());
        await olderPress;
        expect(published()).toBe('init-failed');
        expect(offeredControl()).toBe('mic-retry');
        await older.destroy();
        expect(published()).toBe('init-failed');
    });

    it('G7b (Sam ownership): a late refusal never overwrites a newer attempt that shows the same in-progress status', async () => {
        strategy(async () => Result.ok(undefined));
        const older = service();
        publishPageModelStatus('ready');
        let refuse!: (e: Error) => void;
        let grant!: (m: MicStream) => void;
        vi.mocked(createMicStream)
            .mockImplementationOnce(() => new Promise<MicStream>((_, reject) => { refuse = reject; }))
            .mockImplementationOnce(() => new Promise<MicStream>((resolve) => { grant = resolve; }));
        const olderPress = older.startTranscription().catch(() => undefined);
        await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
        const newer = service();
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        const newerPress = newer.startTranscription().catch(() => undefined);
        await vi.waitFor(() => expect(grant).toBeTypeOf('function'));
        expect(published()).toBe('loading'); // the newer attempt is asking for the microphone
        refuse(denied());
        await olderPress;
        expect(published()).toBe('loading'); // still the newer attempt's status, not the older pre-press 'ready'
        grant(grantedMic());
        await newerPress;
        expect(newer.getState()).toBe('RECORDING');
        expect(published()).toBe('ready');
        await older.destroy();
        expect(published()).toBe('ready');
    });

    it('G7c (Sam ownership): a late refusal does not take the page, so the newer service still owns its own teardown', async () => {
        strategy(async () => Result.ok(undefined));
        const older = service();
        publishPageModelStatus('ready');
        let refuse!: (e: Error) => void;
        vi.mocked(createMicStream).mockImplementationOnce(() => new Promise<MicStream>((_, reject) => { refuse = reject; }));
        const olderPress = older.startTranscription().catch(() => undefined);
        await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
        vi.mocked(createMicStream).mockResolvedValue(grantedMic());
        const newer = service();
        await newer.startTranscription();
        expect(newer.getState()).toBe('RECORDING');
        refuse(denied());
        await olderPress;
        expect(published()).toBe('ready');
        await newer.destroy(); // the owner's clean teardown releases the page
        expect(published()).toBe('idle');
    });

    it('G8 (Sam ownership): a status written after the press (not by this attempt) survives a late refusal', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service();
        publishPageModelStatus('ready');
        let refuse!: (e: Error) => void;
        vi.mocked(createMicStream).mockImplementationOnce(() => new Promise<MicStream>((_, reject) => { refuse = reject; }));
        const press = page.startTranscription().catch(() => undefined);
        await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
        // e.g. useSessionLifecycle's foreground-return reload failure publishes Retry directly.
        publishPageModelStatus('init-failed');
        refuse(denied());
        await press;
        expect(published()).toBe('init-failed');
        expect(offeredControl()).toBe('mic-retry');
        await page.destroy();
        expect(published()).toBe('init-failed');
    });

    // Codex P1 (#2103): `data-model-status` is a signal. Writing it directly changes no application state, so it must
    // never decide what a refusal restores or whether the refusal is late.
    it('G9 (signal contract): a direct write to the attribute before the press never becomes the restored status', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service();
        publishPageModelStatus('ready'); // the application's status
        document.documentElement.setAttribute('data-model-status', 'download-required'); // a signal-only write
        vi.mocked(createMicStream).mockRejectedValue(denied());
        await page.startTranscription().catch(() => undefined);
        expect(published()).toBe('ready');
        expect(offeredControl()).toBe('mic-start');
    });

    it('G9b (signal contract): a direct write to the attribute while the microphone is pending never makes the refusal late', async () => {
        strategy(async () => Result.ok(undefined));
        const page = service();
        publishPageModelStatus('ready');
        let refuse!: (e: Error) => void;
        vi.mocked(createMicStream).mockImplementationOnce(() => new Promise<MicStream>((_, reject) => { refuse = reject; }));
        const press = page.startTranscription().catch(() => undefined);
        await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
        document.documentElement.setAttribute('data-model-status', 'init-failed'); // a signal-only write, no app state
        refuse(denied());
        await press;
        expect(published()).toBe('ready'); // this attempt's own refusal still restores its pre-press status
        expect(offeredControl()).toBe('mic-start');
    });

    it('G10 (signal contract): every production writer of the page model status publishes through the application state', () => {
        // A writer that set the attribute directly would bypass the publication generation, so a late refusal could overwrite it.
        // Read source bytes without putting one-line ?raw transforms into the coverage cache.
        const sourceRoot = fileURLToPath(new NodeURL('../../../', import.meta.url));
        const sources = readdirSync(sourceRoot, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
            .map((entry) => relative(sourceRoot, join(entry.parentPath, entry.name)).split(sep).join('/'))
            .filter((file) => !file.split('/').some((segment) => segment.startsWith('.')));
        const direct = sources
            .filter((file) => !file.split('/').includes('__tests__') && file !== 'services/transcription/pageModelStatus.ts')
            .filter((file) => /setAttribute\(\s*['"]data-model-status['"]/.test(readFileSync(join(sourceRoot, file), 'utf8')));
        expect(sources.length).toBeGreaterThan(100); // the scan really traversed the source tree
        expect(direct).toEqual([]);
    });
});
