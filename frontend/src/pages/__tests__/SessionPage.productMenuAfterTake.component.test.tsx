/**
 * PO human test 2026-12-27 — after a Focus Points take, Products → Open Mic did nothing: the choice was made, but the page put the
 * finished take's review straight back. The real header menu, product selection, store and session page run together here; only
 * the recording lifecycle is stubbed, with a real after-state flag.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { act, render, screen, waitFor } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import Navigation from '@/components/Navigation';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';
import { getSupabaseClient } from '@/lib/supabaseClient';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
vi.mock('@/lib/supabaseClient');
const { getSessionById } = vi.hoisted(() => ({ getSessionById: vi.fn() }));
vi.mock('@/lib/storage', async (orig) => ({ ...await orig<typeof import('@/lib/storage')>(), getSessionById: (...a: unknown[]) => getSessionById(...a) }));
vi.mock('@/components/analytics/SavedPracticeLoopReview', () => ({ SavedPracticeLoopReview: () => null }));
vi.mock('@/components/analytics/SavedFocusPointsCoverage', () => ({ SavedFocusPointsCoverage: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), id: vi.fn() } }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const user = { id: 'owner-1' };
    return { ...await orig<typeof import('@/contexts/AuthProvider')>(), useAuthProvider: () => ({ session: { user, access_token: 't' }, user, signOut: vi.fn() }) };
});

const TAKE = 'session-a1';
const BRIEF = { projectId: 'p', briefId: 'b', topic: 'Weekly handoff', points: ['Updates get lost', 'Pilot the board'], paceGuideSecPerPoint: null };
const store = () => useSessionStore.getState();
let endTake: () => void;
let back: () => void;
/** Hands the page the take's words straight from Stop, as the controller does when they are not saved. */
let giveLocalText: () => void;
let entryState: unknown;
let url = '';

const useLifecycle = ({ beginLocalTranscriptReview }: { beginLocalTranscriptReview: () => ((r: object) => void) | undefined }) => {
    const [showAnalyticsPrompt, setShowAnalyticsPrompt] = React.useState(false);
    endTake = () => setShowAnalyticsPrompt(true);
    giveLocalText = () => beginLocalTranscriptReview()?.({ recordingId: 'rec-1', sessionId: TAKE, ownerId: 'owner-1', text: 'Words kept on this page only' });
    return {
        startedATakeHere: true, isListening: false, isReady: true,
        metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: '', clarityScore: 0, clarityLabel: '', fillerCount: 0, fillerData: {} },
        sttStatus: { type: 'ready', message: 'Ready' }, modelLoadingProgress: null, privateModelStatus: 'ready', mode: 'private', setMode: () => {},
        elapsedTime: 0, handleStartStop: () => {}, showAnalyticsPrompt, setShowAnalyticsPrompt, settleReviewLatency: () => {},
        sessionFeedbackMessage: null, micLevel: 0, transcriptContent: '', interimTranscript: '', fillerData: {}, canUsePrivateStt: true,
        isButtonDisabled: false, sunsetModal: { type: 'daily', open: false },
    };
};
const Address = () => {
    const l = useLocation(); const navigate = useNavigate();
    url = l.pathname + l.search; entryState = l.state; back = () => { void navigate(-1); };
    return null;
};
const finishTake = async (id: string, product: 'open_mic' | 'focus_points', localText = false) => {
    await act(async () => {
        if (localText) giveLocalText();
        store().setCompletedSessionId(id);
        store().setReviewedTakeProduct(product);
        if (product === 'focus_points') store().setCompletedObjectiveBrief(BRIEF);
        endTake();
    });
    await waitFor(() => expect(url, 'precondition: the review is named in the URL').toBe(`/session?review=${id}`));
    expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
};
const openMicInMenu = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByTestId('nav-products-button'));
    await user.click(await screen.findByTestId('nav-products-open-mic'));
};
const state = () => screen.getByTestId('session-shell').getAttribute('data-session-state');

beforeEach(async () => {
    vi.clearAllMocks();
    store().resetSession();
    useSessionStore.setState({ pendingProductSelection: null, runtimeState: 'READY', engineSelectionLocked: false });
    vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockImplementation(useLifecycle as never);
    vi.mocked(RecoveryHook.useUnresolvedRecovery).mockReturnValue({ recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn() } as never);
    vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke: vi.fn() } } as never);
    getSessionById.mockResolvedValue({ id: TAKE, user_id: 'owner-1', transcript: 'Saved words', transcript_state: 'available', total_words: 2, duration: 42, wpm: 120, filler_counts: {}, created_at: new Date().toISOString(), status: 'completed' });
    render(<><Navigation /><Address /><SessionPage /></>, { route: '/session' });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    useSessionStore.setState({ runtimeState: 'READY', engineSelectionLocked: false });
});

describe('Products → Open Mic after a finished take', () => {
    it.each(['focus_points', 'open_mic'] as const)('leaves a finished %s review for a fresh Open Mic start', async (product) => {
        await finishTake(TAKE, product);
        await openMicInMenu();
        await waitFor(() => expect(state()).toBe('before'));
        expect(url).toBe('/session');
        expect(store().activeObjectiveBrief).toBeNull();
        expect(store().completedObjectiveBrief).toBeNull();
        expect(document.body).not.toHaveTextContent('Pilot the board');
    });

    it('the next take gets its own review, and leaving again works again', async () => {
        await finishTake(TAKE, 'focus_points');
        await openMicInMenu();
        await waitFor(() => expect(state()).toBe('before'));
        await finishTake('session-b2', 'open_mic');
        await openMicInMenu();
        await waitFor(() => expect(state()).toBe('before'));
        expect(url).toBe('/session');
    });

    it('the first save naming its own review, with the one-use local text marker, is not mistaken for leaving', async () => {
        await finishTake(TAKE, 'focus_points', true);
        expect(entryState, 'precondition: the marked replacement was used').toHaveProperty('practiceLocalReviewReplace');
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(state()).toBe('after');
        expect(url).toBe(`/session?review=${TAKE}`);
        expect(store().completedSessionId).toBe(TAKE);
        await openMicInMenu();
        await waitFor(() => expect(state()).toBe('before'));
        expect(document.body).not.toHaveTextContent('Words kept on this page only');
    });

    it('Back reopens the saved session', async () => {
        await finishTake(TAKE, 'focus_points');
        await openMicInMenu();
        await waitFor(() => expect(state()).toBe('before'));
        await act(async () => { back(); });
        expect(await screen.findByTestId('saved-session-return')).toHaveAttribute('data-session-id', TAKE);
    });

    it('while the finished take is still settling, its review stays and the choice waits', async () => {
        await finishTake(TAKE, 'focus_points');
        await act(async () => { store().setActiveObjectiveBrief(BRIEF); useSessionStore.setState({ engineSelectionLocked: true }); });
        await openMicInMenu();
        await waitFor(() => expect(url).toBe(`/session?review=${TAKE}`));
        expect(state()).toBe('after');
        expect(store().pendingProductSelection).toEqual({ product: 'open_mic' });
    });
});
