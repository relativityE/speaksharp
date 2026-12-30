/**
 * PO 2026-12-24: "progress bar shows user download status till 100%". Opening the points form starts the meaning model's
 * download (nightly 51690450753, J3.a and J3.b): no bar was shown until the session page had loaded, so on a fast link the whole
 * download went by unseen. These drive the real app shell, Practice page, dialog, session page and matcher; the form's own fields,
 * the recording lifecycle and the model's worker are stand-ins.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import App from '../App';
import { useSessionStore } from '@/stores/useSessionStore';
import { MeaningMatcher, resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

const session = vi.hoisted(() => { let open = () => {}; const loaded = new Promise<void>((resolve) => { open = resolve; }); return { loaded, open: () => open() }; });
/** The session page's own code arrives only when the test says so, as on a first visit. */
vi.mock('../pages/SessionPage', async (orig) => { await session.loaded; return orig(); });
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const auth = { user: { id: 'u-1' }, session: { access_token: 't', user: { id: 'u-1' } }, loading: false, signOut: async () => {} };
    return { ...await orig<typeof import('@/contexts/AuthProvider')>(), useAuthProvider: () => auth };
});
const nav = vi.hoisted(() => ({ go: (_to: string): void => undefined }));
vi.mock('../components/Navigation', async () => {
    const { useNavigate } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    const Navigation = () => { const go = useNavigate(); nav.go = (to) => { void go(to); }; return <nav data-testid="navigation" />; };
    return { default: Navigation };
});
vi.mock('../pages/PricingPage', () => ({ PricingPage: () => <div data-testid="pricing-page" /> }));
vi.mock('../components/ProfileGuard', () => ({ ProfileGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../components/ProtectedRoute', () => ({ ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../components/TrialServiceBoundary', async (orig) => ({ ...await orig<typeof import('../components/TrialServiceBoundary')>(), TrialServiceBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/hooks/useCheckoutNotifications', () => ({ useCheckoutNotifications: vi.fn() }));
vi.mock('../hooks/useCriticalQueries', () => ({ useCriticalQueries: () => ({ isResolved: true }) }));
vi.mock('@/hooks/useRecentPracticeSummary', () => ({ useRecentPracticeSummary: () => ({ data: [], isLoading: false }) }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ data: undefined, isFetching: false, failureCount: 0, refetch: vi.fn() }) }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: () => ({ recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn() }) }));
vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: () => ({
    isListening: false, isReady: true,
    metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready', message: 'Ready' }, modelLoadingProgress: null, mode: 'private', setMode: vi.fn(),
    elapsedTime: 0, handleStartStop: vi.fn(), showAnalyticsPrompt: false, setShowAnalyticsPrompt: vi.fn(), settleReviewLatency: vi.fn(),
    sessionFeedbackMessage: null, pauseMetrics: { totalPauses: 0, averagePauseDuration: 0, longPauses: 0, pauseRate: 0 },
    transcriptContent: '', fillerData: {}, isProUser: true, isButtonDisabled: false, sunsetModal: { type: 'daily', open: false },
}) }));
const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };
vi.mock('@/components/session/ObjectiveSetupForm', () => ({
    ObjectiveSetupForm: ({ onReady }: { onReady: (brief: typeof BRIEF) => void }) => <button data-testid="save-points" onClick={() => onReady(BRIEF)}>Head to session</button>,
}));

let worker: FakeMeaningWorker;
/** Every value a person could see for the meaning model after each change to the page; null when nothing showed it. */
let seen: Array<number | null>;
let watching: MutationObserver;
const bars = () => screen.queryAllByRole('progressbar', { name: 'Meaning-based detection download', hidden: true });
const shown = (): number | null => {
    const bar = bars()[0];
    if (bar) return Number(bar.getAttribute('aria-valuenow'));
    const line = /meaning-based detection… (\d+)%/.exec(document.body.textContent ?? '');
    return line ? Number(line[1]) : null;
};
const progress = (pct: number) => act(async () => { worker.emit({ id: worker.last('load').id, type: 'progress', pct, downloading: true }); });
const finish = () => act(async () => { worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 3 }); });
const openForm = async () => {
    // The router with main.tsx's settings: a page whose code is still loading keeps the old page up, with its form closed.
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/practice']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><App /></MemoryRouter>
    </QueryClientProvider>);
    fireEvent.click(await screen.findByTestId('practice-card-objective', {}, { timeout: 10_000 }));
    await screen.findByTestId('save-points');
    await waitFor(() => expect(worker.sent.some((m) => m.type === 'load')).toBe(true));
};
const watch = () => { seen = []; watching = new MutationObserver(() => { seen.push(shown()); }); watching.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true }); };

beforeEach(() => {
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    useSessionStore.getState().resetSession();
    worker = createFakeMeaningWorker();
    resetMeaningMatcherForTests(new MeaningMatcher({ createWorker: () => worker, store: memoryStore(), origin: 'https://app.test' }));
});
afterEach(() => { watching?.disconnect(); vi.unstubAllEnvs(); resetMeaningMatcherForTests(null); useSessionStore.getState().resetSession(); });

describe('the meaning model download is on screen from its start to 100%', () => {
    it('RED: with the points form open, one bar follows the download to 100%, with no size, and is not hidden from screen readers', async () => {
        await openForm();
        await progress(8);
        for (const pct of [8, 37, 81]) {
            await progress(pct);
            expect(bars()).toHaveLength(1);
            expect(screen.getByTestId('objective-setup-dialog'), 'inside the open form').toContainElement(bars()[0]);
            expect(shown()).toBe(pct);
            expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent(`Downloading meaning-based detection… ${pct}%`);
        }
        expect(bars()[0].closest('[aria-hidden="true"]')).toBeNull();
        // The page behind the form states the setup size; the form and its bar show progress only.
        expect(screen.getByTestId('objective-setup-dialog').textContent).not.toMatch(/\d\s?(KB|MB|GB)/i);
        await progress(100);
        expect(screen.getByTestId('focus-meaning-progress')).toHaveTextContent('Downloaded 100%.');
        await finish();
        expect(bars(), 'gone once the model is ready').toHaveLength(0);
    });

    it('RED: leaving before the session page arrives ends it, and coming back does not bring it back', async () => {
        await openForm();
        await progress(20);
        fireEvent.click(screen.getByTestId('save-points'));
        await progress(45);
        expect(shown()).toBe(45);
        await act(async () => { nav.go('/pricing'); });
        await screen.findByTestId('pricing-page');
        await progress(50);
        expect(shown()).toBeNull();
        await act(async () => { nav.go('/practice'); });
        await screen.findByTestId('practice-card-objective');
        await progress(55);
        expect(useSessionStore.getState().activeObjectiveBrief, 'control: the points are still chosen').not.toBeNull();
        expect(shown()).toBeNull();
    });

    it('RED: it never leaves the screen on the way to the session page, and that page then shows the only bar', async () => {
        await openForm();
        await progress(20);
        watch();
        fireEvent.click(screen.getByTestId('save-points'));
        await waitFor(() => expect(screen.queryByTestId('objective-setup-dialog')).not.toBeInTheDocument());
        await progress(45);
        expect(shown(), 'the form is gone and the session page has not arrived').toBe(45);
        expect(screen.queryByTestId('session-page')).not.toBeInTheDocument();
        await act(async () => { session.open(); });
        const card = await screen.findByTestId('focus-meaning-opt-in', {}, { timeout: 20_000 });
        await progress(70);
        await waitFor(() => expect(bars()).toHaveLength(1));
        expect(card).toContainElement(bars()[0]);
        await progress(100);
        await act(async () => {});
        expect(seen.length).toBeGreaterThan(3);
        expect(seen, 'a bar after every change to the page').not.toContain(null);
        expect(seen, 'and it never goes back').toEqual([...seen].sort((a, b) => a! - b!));
        expect(seen[seen.length - 1]).toBe(100);
        await finish();
        expect(bars()).toHaveLength(0);
    }, 40_000);

    it('RED: on the session page the bar stays visible while the card is below the fold, and there is never a second one', async () => {
        let report: IntersectionObserverCallback = () => {};
        let watched: Element | null = null;
        vi.stubGlobal('IntersectionObserver', class { constructor(cb: IntersectionObserverCallback) { report = cb; } observe(el: Element) { watched = el; } unobserve() {} disconnect() {} takeRecords() { return []; } });
        const place = (isIntersecting: boolean) => act(async () => { report([{ target: watched!, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver); });
        const below = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5001, left: 0, right: 0, width: 0, height: 1, x: 0, y: 5000, toJSON: () => ({}) });
        try {
            await openForm();
            await progress(20);
            watch();
            fireEvent.click(screen.getByTestId('save-points'));
            await act(async () => { session.open(); });
            const card = await screen.findByTestId('focus-meaning-opt-in', {}, { timeout: 20_000 });
            const oneBar = (pct: number, inCard: boolean) => {
                expect(bars()).toHaveLength(1);
                expect(card.contains(bars()[0]), 'in the card, not in the app shell').toBe(inCard);
                expect(shown()).toBe(pct);
            };
            await progress(40);
            oneBar(40, false); // before the observer has said anything
            await place(false);
            await progress(60);
            oneBar(60, false);
            await place(true);
            oneBar(60, true);
            await place(false);
            await progress(100);
            oneBar(100, false);
            expect(seen, 'never a moment without it').not.toContain(null);
            // Editing the points mid-download: the form shows it, and nothing behind or above it does.
            fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
            const form = await screen.findByTestId('objective-setup-dialog');
            expect(bars()).toHaveLength(1);
            expect(form).toContainElement(bars()[0]);
            await finish();
            expect(bars()).toHaveLength(0);
        } finally { below.mockRestore(); vi.unstubAllGlobals(); }
    }, 40_000);

    const cancel = async () => {
        fireEvent.keyDown(screen.getByTestId('objective-setup-dialog'), { key: 'Escape' });
        await waitFor(() => expect(screen.queryByTestId('objective-setup-dialog')).not.toBeInTheDocument());
    };

    it('a form closed without saving takes its bar with it', async () => {
        await openForm();
        await progress(20);
        await cancel();
        await progress(30);
        expect(shown()).toBeNull();
    });

    it('RED: nor does it leave one behind when older points were already chosen', async () => {
        useSessionStore.getState().setActiveObjectiveBrief({ ...BRIEF, briefId: 'older-brief' });
        await openForm();
        await progress(20);
        await cancel();
        await progress(30);
        expect(useSessionStore.getState().activeObjectiveBrief?.briefId, 'control: the older points stay chosen').toBe('older-brief');
        expect(shown()).toBeNull();
    });

    it('RED: a cancelled form and then Open Mic: no bar at any moment, on the way or on the session page', async () => {
        useSessionStore.getState().setActiveObjectiveBrief({ ...BRIEF, briefId: 'older-brief' });
        await openForm();
        await progress(20);
        await cancel();
        watch();
        await progress(30);
        fireEvent.click(screen.getByTestId('practice-card-freeform'));
        await progress(40);
        await act(async () => { session.open(); });
        await screen.findByTestId('session-page', {}, { timeout: 20_000 });
        await progress(60);
        await progress(100);
        await finish();
        expect(useSessionStore.getState().activeObjectiveBrief).toBeNull();
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.filter((pct) => pct !== null)).toEqual([]);
        expect(shown()).toBeNull();
    }, 40_000);

    it('points saved and then Open Mic instead: the bar goes with the points', async () => {
        await openForm();
        await progress(20);
        fireEvent.click(screen.getByTestId('save-points'));
        await act(async () => { useSessionStore.getState().setActiveObjectiveBrief(null); });
        await progress(45);
        expect(shown()).toBeNull();
    });
});
