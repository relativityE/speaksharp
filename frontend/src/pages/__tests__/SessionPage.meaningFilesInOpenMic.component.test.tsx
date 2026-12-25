/**
 * PO 2026-12-24: "moving from open mic download to focus points caused a new download instead of using cache."
 *
 * The real page, matcher, worker code and Cache Storage calls over small stand-in files: what is requested, by whom and how
 * often. Stand-ins: the files, the model library, and the speech model's status (the lifecycle's mocked answer).
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const library = vi.hoisted(() => ({ ready: Promise.resolve() }));
const PIN = vi.hoisted(() => ({ list: [] as { url: string; sha256: string; bytes: number }[] }));
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@/services/objective/meaning/meaningAssetPins', async (orig) => ({
    ...await orig<typeof import('@/services/objective/meaning/meaningAssetPins')>(), meaningModelResponsePins: () => PIN.list,
}));
vi.mock('@xenova/transformers', () => ({
    env: {},
    AutoTokenizer: { from_pretrained: async () => { await library.ready; return async () => ({}); } },
    AutoModelForSequenceClassification: {
        from_pretrained: async () => Object.assign(async () => ({ logits: { data: [0, 0, 0] } }), { config: { id2label: { 0: 'contradiction', 1: 'entailment', 2: 'neutral' } } }),
    },
}));
import { act, fireEvent, render, screen, waitFor } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { MEANING_NOT_KEPT_BAR_COPY } from '@/hooks/useFocusMeaningSetup';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';
import { MeaningMatcher, peekMeaningMatcher, resetMeaningMatcherForTests, type MeaningWorkerLike } from '@/services/objective/meaning/MeaningMatcher';
import { meaningFilesUnderWay, resetMeaningFilesForTests } from '@/services/objective/meaning/meaningFilesFetch';
import { MEANING_MODEL_CACHE } from '@/services/objective/meaning/meaningAssetPins';
import type { MeaningWorkerRequest, MeaningWorkerResponse } from '@/services/objective/meaning/meaningWorkerProtocol';

vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ data: undefined, isFetching: false, failureCount: 0, refetch: vi.fn() }) }));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const actual = await orig<typeof import('@/contexts/AuthProvider')>();
    return { ...actual, useAuthProvider: () => ({ session: { user: { id: 'user-1' } } }) };
});

const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };
const given = (privateModelStatus: string) => { vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockImplementation(() => ({
    isListening: false, isReady: true,
    metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready' as const, message: 'Ready' }, modelLoadingProgress: null, mode: 'private' as const, setMode: vi.fn(),
    privateModelStatus, canUsePrivateStt: true,
    elapsedTime: 0, handleStartStop: vi.fn(), showAnalyticsPrompt: false, setShowAnalyticsPrompt: vi.fn(), settleReviewLatency: vi.fn(),
    sessionFeedbackMessage: null, pauseMetrics: { totalPauses: 0, averagePauseDuration: 0, longPauses: 0, pauseRate: 0 },
    transcriptContent: '', fillerData: {}, isProUser: true, isButtonDisabled: false, sunsetModal: { type: 'daily', open: false },
}) as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>); };

const SCOPE = 'https://app.test/models/nli-deberta-v3-xsmall/';
const CONFIG = `${SCOPE}config.json`;
const MODEL = `${SCOPE}onnx/model.onnx`;
const FILES: Record<string, Uint8Array> = { [CONFIG]: new Uint8Array(100).fill(1), [MODEL]: new Uint8Array(900).fill(7) };

/** Cache Storage: it outlives any page or worker. */
let stored: Map<string, Uint8Array>;
let requested: string[];
/** What the network does with the model file: answer, wait (`release` lets it go on half-way through), or fail. */
let network: 'up' | 'slow' | 'held' | 'down';
let release: () => void;
/** The last file's write to the cache; a test can hold it, then refuse it. */
let commit: Promise<void>;
/** The cache's answer to a look-up; a test can hold it, so that Focus Points opens while Open Mic's fetch is still looking. */
let look: Promise<void>;
let workers: number;
let instance = 0;

const respond = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (!FILES[url]) throw new Error(`unexpected request: ${url}`);
    requested.push(url);
    if (url === MODEL && network === 'down') throw new TypeError('network lost');
    if (url !== MODEL || network === 'up') return new Response(FILES[url].slice());
    const bytes = FILES[url];
    if (network === 'slow') return new Response(new ReadableStream({
        async start(stream) {
            for (let at = 0; at < bytes.length; at += 90) { await new Promise((r) => setTimeout(r, 15)); stream.enqueue(bytes.slice(at, at + 90)); }
            stream.close();
        },
    }));
    return new Response(new ReadableStream({
        start(stream) {
            stream.enqueue(bytes.slice(0, 450));
            release = () => {
                if (network === 'down') { stream.error(new TypeError('network lost')); return; }
                stream.enqueue(bytes.slice(450));
                stream.close();
            };
        },
    }));
};

/** The real worker code, one fresh instance per worker, in this process. */
const createWorker = (): MeaningWorkerLike => {
    workers += 1;
    const scope = { location: { href: 'https://app.test/' }, onmessage: null as ((e: { data: MeaningWorkerRequest }) => void) | null, postMessage: (_: MeaningWorkerResponse) => {} };
    const worker: MeaningWorkerLike = { onmessage: null, onerror: null, terminate: () => {}, postMessage: (data) => { void started.then(() => scope.onmessage!({ data })); } };
    scope.postMessage = (response) => { worker.onmessage?.({ data: response } as MessageEvent<MeaningWorkerResponse>); };
    vi.stubGlobal('self', scope);
    const started = import(/* @vite-ignore */ `../../services/objective/meaning/meaning.worker.ts?instance=${++instance}`);
    return worker;
};
/** A new page load on the same device: nothing in memory, only what storage holds. */
const openPage = async () => {
    resetMeaningFilesForTests();
    resetMeaningMatcherForTests(null);
    requested = [];
    workers = 0;
    return render(<SessionPage />);
};
/** The page asks for its matcher by name; hand it one whose worker runs here. */
const chooseFocus = () => act(async () => {
    if (!peekMeaningMatcher()) resetMeaningMatcherForTests(new MeaningMatcher({ createWorker, origin: 'https://app.test' }));
    useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
});
const chooseOpenMic = () => act(async () => { useSessionStore.getState().setActiveObjectiveBrief(null); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
const kept = () => waitFor(() => expect([...stored.keys()].sort()).toEqual([CONFIG, MODEL].sort()));
const startOpen = () => { expect(screen.getByTestId('mic-start')).toBeEnabled(); expect(screen.getByTestId('session-start-stop-button-mobile')).toBeEnabled(); };
const startHeld = () => { expect(screen.getByTestId('mic-start')).toBeDisabled(); expect(screen.getByTestId('session-start-stop-button-mobile')).toBeDisabled(); };
const nothingSaid = () => { expect(screen.getByTestId('session-page')).not.toHaveTextContent(/meaning|focus points (needs|isn’t)/i); };

beforeEach(() => {
    vi.clearAllMocks();
    resetMeaningFilesForTests();
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    localStorage.clear();
    PIN.list = Object.entries(FILES).map(([url, bytes]) => ({ url, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }));
    stored = new Map();
    network = 'up';
    commit = Promise.resolve();
    look = Promise.resolve();
    library.ready = Promise.resolve();
    vi.stubGlobal('fetch', respond);
    vi.stubGlobal('caches', { open: async (name: string) => {
        expect(name).toBe(MEANING_MODEL_CACHE);
        return {
            match: async (url: string) => { await look; return stored.has(url) ? new Response(stored.get(url)!.slice()) : undefined; },
            put: async (url: string, response: Response) => { const bytes = new Uint8Array(await response.arrayBuffer()); if (url === MODEL) await commit; stored.set(url, bytes); },
            delete: async (url: string) => stored.delete(url),
        };
    } });
    useSessionStore.getState().resetSession();
    useSessionStore.setState({ progressGate: null, progressGateResolvedFor: 'user-1' });
    vi.mocked(RecoveryHook.useUnresolvedRecovery).mockReturnValue({
        recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn(),
    } as unknown as ReturnType<typeof RecoveryHook.useUnresolvedRecovery>);
    given('ready');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetMeaningMatcherForTests(null); useSessionStore.getState().resetSession(); localStorage.clear(); });

describe('Open Mic fetches the meaning files, so Focus Points starts no new download', () => {
    it.each(['on the same page', 'after a reload'])('RED: a cold Open Mic, then the first Focus Points visit %s: ready with no request', async (when) => {
        const page = await openPage();
        await kept();
        expect(requested, 'each file once').toEqual([CONFIG, MODEL]);
        expect(workers, 'no worker is started to fetch files').toBe(0);
        if (when === 'after a reload') { page.unmount(); await openPage(); await settle(); }
        requested = [];
        await chooseFocus();
        await waitFor(startOpen);
        expect(peekMeaningMatcher()!.isReady()).toBe(true);
        expect(requested).toEqual([]);
    });

    it('RED: the first speech download: nothing is fetched beside it, and the meaning files follow as soon as speech is ready', async () => {
        given('download-required');
        const page = await openPage();
        await settle();
        given('loading');
        page.rerender(<SessionPage />);
        await settle();
        expect(requested).toEqual([]);
        given('ready');
        page.rerender(<SessionPage />);
        await kept();
    });

    it('RED: speech already on the device and one meaning file missing: only that file is fetched', async () => {
        given('idle'); // a return visit whose speech model already answered ready
        stored.set(CONFIG, FILES[CONFIG]);
        await openPage();
        await kept();
        expect(requested).toEqual([MODEL]);
    });

    it('RED: Open Mic can start while the files are still arriving, and says nothing about them', async () => {
        network = 'held';
        await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        startOpen();
        nothingSaid();
    });

    it('RED: Focus Points opened mid-fetch joins it: Start is held with its progress, and no file is requested twice', async () => {
        network = 'held';
        await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await chooseFocus();
        startHeld();
        await waitFor(() => expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('55%'));
        await chooseOpenMic();
        startOpen();
        await chooseFocus();
        startHeld();
        expect(workers, 'the model loads only once its files are here').toBe(0);
        await act(async () => { release(); });
        await waitFor(startOpen);
        expect(requested).toEqual([CONFIG, MODEL]);
        expect(workers).toBe(1);
    });

    it('RED: the fetch fails: Open Mic is untouched and it is not tried over and over; Focus Points then fetches only what is missing', async () => {
        network = 'down';
        const page = await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await settle();
        startOpen();
        nothingSaid();
        given('loading'); page.rerender(<SessionPage />);
        given('ready'); page.rerender(<SessionPage />);
        await settle();
        expect(requested).toHaveLength(2);

        requested = [];
        network = 'up';
        await chooseFocus();
        await waitFor(startOpen);
        expect(requested).toEqual([MODEL]);
    });

    it('RED: a joined fetch that fails holds Start with Focus Points’ own Try again, which fetches only what is missing', async () => {
        network = 'held';
        await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await chooseFocus();
        network = 'down';
        await act(async () => { release(); });
        const retry = await screen.findByTestId('focus-meaning-retry');
        startHeld();
        await chooseOpenMic();
        startOpen();
        await chooseFocus();
        requested = [];
        network = 'up';
        fireEvent.click(screen.queryByTestId('focus-meaning-retry') ?? retry);
        await waitFor(startOpen);
        expect(requested).toEqual([MODEL]);
    });
});

/** Every percentage the Focus Points bar shows, in order, and whether Start was held beside it. */
const watchBar = () => {
    const seen: { pct: number; held: boolean }[] = [];
    const read = () => {
        const bar = document.querySelector('[aria-label="Meaning-based detection download"]');
        const pct = Number(bar?.getAttribute('aria-valuenow'));
        if (bar && seen[seen.length - 1]?.pct !== pct) seen.push({ pct, held: (screen.getByTestId('mic-start') as HTMLButtonElement).disabled });
    };
    const observer = new MutationObserver(read);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    return { seen, stop: () => observer.disconnect() };
};
const runsOnceTo100 = (seen: { pct: number; held: boolean }[]) => {
    expect(seen.every((s) => s.held), 'Start is held beside the bar').toBe(true);
    expect(seen.map((s) => s.pct)).toEqual(seen.map((s) => s.pct).sort((a, b) => a - b));
    expect(seen[seen.length - 1].pct).toBe(100);
    expect(screen.queryByTestId('focus-meaning-progress'), 'gone once Start opens').not.toBeInTheDocument();
};

describe('PO: "Open Mic doesn’t need Meaning model, only STT. Only Focus Points uses both"; the bar shows progress to 100%, with no size', () => {
    it('Open Mic: opens as soon as speech is ready, with the meaning files still arriving and nothing said about them', async () => {
        network = 'held';
        given('loading');
        const page = await openPage();
        nothingSaid();
        expect(screen.getByTestId('mic-start')).toBeDisabled();
        given('ready');
        page.rerender(<SessionPage />);
        startOpen();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await settle();
        startOpen();
        nothingSaid();
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('Focus Points opened cold: one bar runs to 100%, then Start opens', async () => {
        network = 'slow';
        given('ready');
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        resetMeaningMatcherForTests(new MeaningMatcher({ createWorker, origin: 'https://app.test' }));
        requested = [];
        const bar = watchBar();
        render(<SessionPage />);
        await waitFor(startOpen, { timeout: 4000 });
        bar.stop();
        expect(bar.seen.length).toBeGreaterThan(3);
        runsOnceTo100(bar.seen);
    });

    it('RED: Focus Points opened mid-fetch: the same bar carries on to 100%, and no second one starts again at 0', async () => {
        network = 'slow';
        await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        const bar = watchBar();
        await chooseFocus();
        await waitFor(startOpen, { timeout: 4000 });
        bar.stop();
        expect(bar.seen.length).toBeGreaterThan(3);
        runsOnceTo100(bar.seen);
    });

    it('RED: with every file here but the model still starting, it says so and never looks finished', async () => {
        await openPage();
        await kept();
        await settle();
        let begin = () => {};
        library.ready = new Promise<void>((resolve) => { begin = resolve; });
        await chooseFocus();
        await waitFor(() => expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('Loaded 100%. Starting meaning-based detection…'));
        expect(screen.getByTestId('live-session-header')).toHaveTextContent('Loaded 100%. Starting meaning-based detection…');
        startHeld();
        await act(async () => { begin(); });
        await waitFor(startOpen);
    });

    it('a download that fails never showed 100%', async () => {
        network = 'held';
        await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        const bar = watchBar();
        await chooseFocus();
        await waitFor(() => expect(bar.seen.map((s) => s.pct)).toEqual([55]));
        network = 'down';
        await act(async () => { release(); });
        await screen.findByTestId('focus-meaning-retry');
        bar.stop();
        expect(Math.max(...bar.seen.map((s) => s.pct))).toBe(55);
        expect(document.body).not.toHaveTextContent('100%');
        startHeld();
    });

    // Sam: "Hold then reject the last cache commit after the final stream byte; the UI must never say Complete."
    it.each(['Focus Points’ own download', 'Open Mic’s, joined by Focus Points'])('RED: %s: the last byte is in but its cache write hangs, then is refused: never 100%%, Start held, Open Mic usable', async (whose) => {
        let refuse: () => void = () => {};
        commit = new Promise<void>((_, reject) => { refuse = () => reject(new DOMException('storage broke', 'UnknownError')); });
        const own = whose.startsWith('Focus');
        if (own) {
            useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
            resetMeaningMatcherForTests(new MeaningMatcher({ createWorker, origin: 'https://app.test' }));
            requested = [];
            render(<SessionPage />);
        } else {
            await openPage();
        }
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await settle();
        const bar = watchBar();
        if (!own) await chooseFocus();
        await waitFor(() => expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('99%'));
        startHeld();
        await chooseOpenMic();
        startOpen();
        await chooseFocus();
        startHeld();
        await act(async () => { refuse(); });
        await screen.findByTestId('focus-meaning-retry');
        bar.stop();
        startHeld();
        expect(bar.seen.map((s) => s.pct)).not.toContain(100);
        expect(document.body).not.toHaveTextContent(/100%|complete/i);
        expect([...stored.keys()]).toEqual([CONFIG]);
        await chooseOpenMic();
        startOpen();
    });

    // PO 2026-12-24: with no room to keep them, the files serve this visit, and the status bar says the next one downloads again.
    it.each(['Focus Points’ own download', 'Open Mic’s, joined by Focus Points'])('RED: %s: no room to keep the last file: Focus Points opens anyway, never says 100%%, and discloses the next download', async (whose) => {
        commit = Promise.reject(new DOMException('full', 'QuotaExceededError'));
        commit.catch(() => {});
        const own = whose.startsWith('Focus');
        const bar = watchBar();
        if (own) {
            useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
            resetMeaningMatcherForTests(new MeaningMatcher({ createWorker, origin: 'https://app.test' }));
            requested = [];
            render(<SessionPage />);
        } else {
            await openPage();
            await chooseFocus();
        }
        await waitFor(startOpen);
        bar.stop();
        expect(screen.getByTestId('live-session-header')).toHaveTextContent(MEANING_NOT_KEPT_BAR_COPY);
        expect(screen.queryByTestId('focus-meaning-retry')).not.toBeInTheDocument();
        expect(bar.seen.map((s) => s.pct)).not.toContain(100);
        expect([...stored.keys()]).toEqual([CONFIG]);
        // The background fetch found out by trying; Focus Points then downloads that one file for the visit.
        expect(requested).toEqual(own ? [CONFIG, MODEL] : [CONFIG, MODEL, MODEL]);
        await chooseOpenMic();
        startOpen();
        nothingSaid();
    });

    // Sam: "exercise a corrupt pre-existing last file with early switch; never claim verified completion prematurely."
    it.each([['corrupt', 900], ['cut short', 1]])('RED: the last file kept on this device is %s, and Focus Points joins while Open Mic looks: no 100%% until its replacement is checked and kept (%i bytes)', async (_, size) => {
        stored.set(CONFIG, FILES[CONFIG]);
        stored.set(MODEL, new Uint8Array(size).fill(9));
        network = 'held';
        let found = () => {};
        look = new Promise<void>((resolve) => { found = resolve; });
        await openPage();
        await waitFor(() => expect(meaningFilesUnderWay()).not.toBeNull());
        const bar = watchBar();
        await chooseFocus();
        await waitFor(() => expect(bar.seen).toHaveLength(1));
        // Every status the bar is drawn from, not only the ones a render happened to catch.
        const told: number[] = [];
        peekMeaningMatcher()!.subscribe(() => { const now = peekMeaningMatcher()!.getStatus(); if (now.kind === 'downloading') told.push(now.pct); });
        await act(async () => { found(); });
        await waitFor(() => expect(requested).toEqual([MODEL]));
        await waitFor(() => expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('Downloading meaning-based detection… 55%'));
        startHeld();
        expect([...told, ...bar.seen.map((s) => s.pct)], 'before the replacement is here').not.toContain(100);
        await chooseOpenMic();
        startOpen();
        await chooseFocus();
        await act(async () => { release(); });
        await waitFor(startOpen);
        bar.stop();
        expect(stored.get(MODEL)).toEqual(FILES[MODEL]);
        expect(requested).toEqual([MODEL]);
        expect(workers, 'one load finishes the job').toBe(1);
        expect(told).toEqual([...told].sort((a, b) => a - b));
        expect(told[told.length - 1]).toBe(100);
    });

    // Sign-out clears local storage, the receipt with it, but not the model files.
    it.each(['opened straight away', 'opened while Open Mic is still looking'])('RED: after a sign-out the files are still here: Focus Points %s says Loading, never Downloading, and requests nothing', async (when) => {
        const page = await openPage();
        await kept();
        await settle();
        page.unmount();
        localStorage.clear();
        const said = new Set<string>();
        const observer = new MutationObserver(() => { (document.body.textContent?.match(/(Down)?load(ing|ed)\b[^.…]*/gi) ?? []).forEach((s) => said.add(s)); });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        let found = () => {};
        if (when === 'opened straight away') {
            useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
            resetMeaningMatcherForTests(new MeaningMatcher({ createWorker, origin: 'https://app.test' }));
            requested = [];
            render(<SessionPage />);
        } else {
            look = new Promise<void>((resolve) => { found = resolve; });
            await openPage();
            await waitFor(() => { if (!meaningFilesUnderWay()) throw new Error('the fetch has not begun'); });
            await chooseFocus();
            await screen.findByTestId('focus-meaning-progress');
        }
        await act(async () => { found(); });
        await waitFor(startOpen);
        observer.disconnect();
        expect(requested).toEqual([]);
        expect([...said].filter((s) => /meaning|100%/i.test(s)).length).toBeGreaterThan(0);
        expect([...said].filter((s) => /^download/i.test(s))).toEqual([]);
    });

    it('RED: Focus Points states no download size', async () => {
        network = 'held';
        await openPage();
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await chooseFocus();
        await screen.findByTestId('focus-meaning-progress');
        expect(document.body).not.toHaveTextContent(/\d\s?(MB|megabytes)/i);
    });
});

describe('controls', () => {
    it('Focus Points first: its own load gets the files, and Open Mic afterwards starts no second fetch', async () => {
        network = 'held';
        useSessionStore.getState().setActiveObjectiveBrief(BRIEF);
        resetMeaningMatcherForTests(new MeaningMatcher({ createWorker, origin: 'https://app.test' }));
        requested = [];
        render(<SessionPage />);
        await waitFor(() => expect(requested).toEqual([CONFIG, MODEL]));
        await chooseOpenMic();
        await settle();
        await act(async () => { release(); });
        await waitFor(() => expect(peekMeaningMatcher()!.isReady()).toBe(true));
        expect(requested).toEqual([CONFIG, MODEL]);
    });

    it('with the feature off, Open Mic fetches nothing', async () => {
        vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'false');
        await openPage();
        await settle();
        startOpen();
        expect(requested).toEqual([]);
        expect(localStorage).toHaveLength(0);
    });
});
