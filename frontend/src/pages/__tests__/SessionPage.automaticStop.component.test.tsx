/**
 * A take the app stopped by itself (length limit, disconnected microphone, silence) says WHY on the saved screen, in the REAL status bar.
 * The reason used to be set and never shown: the runtime reset the status line after the stop, and the saved line covered it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../../../tests/support/test-utils';
import SessionPage from '../SessionPage';
import { useSessionStore } from '@/stores/useSessionStore';
import { reconcileFinalizedFillers } from '@/utils/finalizedSessionAnalysis';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import * as RecoveryHook from '@/hooks/useUnresolvedRecovery';
import { getSupabaseClient } from '@/lib/supabaseClient';

vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: vi.fn() }));
vi.mock('@/lib/supabaseClient');
vi.mock('@/lib/storage', async (orig) => ({ ...await orig<typeof import('@/lib/storage')>(), getSessionById: vi.fn().mockResolvedValue(null) }));
vi.mock('@/components/session/MobileActionBar', () => ({ MobileActionBar: () => <div /> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), id: vi.fn() } }));
vi.mock('@/contexts/AuthProvider', async (orig) => {
    const user = { id: 'owner-1' };
    return { ...await orig<typeof import('@/contexts/AuthProvider')>(), useAuthProvider: () => ({ session: { user }, user }) };
});

const REASON = 'Your microphone disconnected, so we stopped. Everything you said before that was saved.';

const renderSavedTake = (automaticStopReason: string | null) => {
    vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockReturnValue({
        isListening: false, isReady: true,
        metrics: { formattedTime: '00:42', wpm: 120, wpmLabel: 'Optimal', clarityScore: 80, clarityLabel: 'Good', fillerCount: 0, fillerData: {} },
        // What the runtime leaves behind once a stop has finished, whatever the reason was.
        sttStatus: { type: 'idle', message: 'Ready to record' }, modelLoadingProgress: null, privateModelStatus: 'ready', mode: 'private', setMode: vi.fn(), elapsedTime: 0,
        handleStartStop: vi.fn(), showAnalyticsPrompt: true, setShowAnalyticsPrompt: vi.fn(), settleReviewLatency: vi.fn(),
        sessionFeedbackMessage: null, micLevel: 0, transcriptContent: '', interimTranscript: '', canUsePrivateStt: true,
        isButtonDisabled: false, sunsetModal: { type: 'daily', open: false },
    } as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);
    useSessionStore.getState().setFinalizedAnalysis({
        sessionId: 'session-A', mode: 'private', reconciliation: reconcileFinalizedFillers('A saved take', {}), persistedTotal: 0,
    });
    useSessionStore.getState().setAutomaticStopReason(automaticStopReason);
    return render(<SessionPage />);
};

beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setProgressGate(null);
    useSessionStore.getState().setProgressGateResolvedFor('owner-1');
    vi.mocked(RecoveryHook.useUnresolvedRecovery).mockReturnValue({
        recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn(),
    } as unknown as ReturnType<typeof RecoveryHook.useUnresolvedRecovery>);
    vi.mocked(getSupabaseClient).mockReturnValue({ functions: { invoke: vi.fn() } } as unknown as ReturnType<typeof getSupabaseClient>);
});

describe('a take the app stopped by itself', () => {
    it('says it is saved and why it stopped', () => {
        renderSavedTake(REASON);
        expect(screen.getByTestId('session-status-indicator')).toHaveTextContent('Session saved.');
        expect(screen.getByTestId('session-status-indicator')).toHaveTextContent(REASON);
    });

    it('CONTROL: a take the person stopped shows the saved line alone', () => {
        renderSavedTake(null);
        expect(screen.getByTestId('status-message-text')).toHaveTextContent(/^Session saved\.$/);
        expect(screen.getByTestId('session-status-indicator')).toHaveTextContent(/^Session saved\.$/);
    });
});
