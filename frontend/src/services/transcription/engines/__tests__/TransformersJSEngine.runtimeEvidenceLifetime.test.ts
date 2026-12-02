// @vitest-environment happy-dom
/**
 * Coordinator/Codex finding on the turn-key PR: the page-level worker identity (`__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__`,
 * the only source of `__STT_IDENTITY__.modelId`) must belong to the CURRENT engine lifetime. A new initialization clears it
 * at once; a failed or torn-down engine clears only the evidence it published itself; a stale engine never wipes a
 * successor's evidence.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/TestFlags', () => ({ ENV: { isE2E: false, isTest: false, debug: false } }));
vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

type Mode = { kind: 'load'; model: string } | { kind: 'silent' } | { kind: 'fail' };
const modes: Mode[] = [];

class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    private readonly mode: Mode = modes.shift() ?? { kind: 'silent' };
    postMessage = vi.fn((message: { id: number; type: string }) => {
        queueMicrotask(() => {
            const reply = (data: Record<string, unknown>) => this.onmessage?.({ data: { id: message.id, ...data } } as MessageEvent);
            if (message.type === 'destroy') return reply({ type: 'destroyed' });
            if (message.type !== 'init') return reply({ type: 'ready' });
            if (this.mode.kind === 'silent') return;
            if (this.mode.kind === 'fail') return reply({ type: 'error', errorName: 'Error', errorMessage: 'load failed' });
            reply({ type: 'loaded', model: this.mode.model, loadTimeMs: 5, device: 'wasm' });
            reply({ type: 'ready' });
        });
    });
    terminate = vi.fn();
}

const evidence = () => (window as unknown as { __PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__?: { model?: string } }).__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__?.model ?? null;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the page-level v2 worker identity belongs to the current engine lifetime', () => {
    beforeEach(() => {
        modes.length = 0;
        delete (window as unknown as Record<string, unknown>).__PRIVATE_V2_WORKER_RUNTIME_EVIDENCE__;
        vi.stubGlobal('Worker', FakeWorker);
        // The worker path is chosen for a supported desktop browser (as in TransformersJSEngine.worker.test.ts).
        vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36');
    });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    const engine = async () => {
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        return new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
    };

    it('POSITIVE: a successful load publishes the model it loaded', async () => {
        modes.push({ kind: 'load', model: 'whisper-base.en' });
        const a = await engine();
        expect((await a.init()).isOk).toBe(true);
        expect([evidence(), a.getLoadedModel()]).toEqual(['whisper-base.en', 'whisper-base.en']);
        await a.destroy();
    });

    it('a load followed by a PENDING replacement reports no model until the replacement reports its own', async () => {
        modes.push({ kind: 'load', model: 'whisper-base.en' }, { kind: 'silent' });
        const a = await engine();
        await a.init();
        const b = await engine();
        void b.init();
        await settle();
        expect(evidence()).toBeNull();
        expect(b.getLoadedModel()).toBeNull();
        await b.destroy();
        await a.destroy();
    });

    it('a load followed by a FAILED replacement reports no model, not the previous one', async () => {
        modes.push({ kind: 'load', model: 'whisper-base.en' }, { kind: 'fail' });
        const a = await engine();
        await a.init();
        const b = await engine();
        expect((await b.init()).isOk).toBe(false);
        expect(evidence()).toBeNull();
        await b.destroy();
        await a.destroy();
    });

    it('OWNERSHIP: tearing down the old engine never wipes the successor\'s evidence; tearing down the owner clears it', async () => {
        modes.push({ kind: 'load', model: 'whisper-base.en' }, { kind: 'load', model: 'whisper-tiny.en' });
        const a = await engine();
        await a.init();
        const b = await engine();
        await b.init();
        expect(evidence()).toBe('whisper-tiny.en');
        await a.destroy();
        expect(evidence()).toBe('whisper-tiny.en');
        await b.destroy();
        expect(evidence()).toBeNull();
    });
});
