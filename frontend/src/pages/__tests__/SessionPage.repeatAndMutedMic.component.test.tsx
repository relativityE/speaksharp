/**
 * The after-recording review's own buttons, through the real page chain (SessionPage → view → rail / verdict card):
 *  - both link the next take to the one on screen before it starts, as the saved review does;
 *  - a microphone that sends no sound is said, instead of "Getting your mic ready…" for ever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
import { act } from '@testing-library/react';
import { render, screen, waitFor } from '../../../tests/support/test-utils';
import userEvent from '@testing-library/user-event';
import SessionPage from '../SessionPage';
import { useSessionStore } from '@/stores/useSessionStore';
import * as SessionLifecycleHook from '@/hooks/useSessionLifecycle';
import { reconcileFinalizedFillers } from '@/utils/finalizedSessionAnalysis';
import { clearOpenAttempt, getOpenAttemptForUser } from '@/services/progress/openAttempt';
import { clearPracticeAgainIntent, getPracticeAgainIntent } from '@/services/progress/practiceAgainIntent';
import { REPEAT_NOT_LINKED } from '@/hooks/useInPageRepeat';
import { MIC_NO_SOUND_YET, MIC_NO_SOUND_YET_DETAIL } from '@/utils/micSilence';

const USER = 'user-1';
const progress = vi.hoisted(() => ({ view: {} as Record<string, unknown>, create: vi.fn() }));
vi.mock('@/hooks/useSessionLifecycle', () => ({ useSessionLifecycle: vi.fn() }));
vi.mock('@/hooks/useUnresolvedRecovery', () => ({ useUnresolvedRecovery: () => ({ recoveryDraft: null, acknowledgeRecoveryDraft: vi.fn(), dismissRecoveryDraft: vi.fn() }) }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ data: { transcript_state: 'available', transcript: 'Opening hook. The ask.' }, isFetching: false, failureCount: 0, refetch: vi.fn() }) }));
vi.mock('@/contexts/AuthProvider', async (orig) => ({ ...await orig<typeof import('@/contexts/AuthProvider')>(), useAuthProvider: () => ({ user: { id: 'user-1' }, session: { user: { id: 'user-1' } } }) }));
vi.mock('@/services/progress/loadSessionProgress', () => ({ loadSessionProgress: async () => progress.view }));
vi.mock('@/services/progress/recordProgress', async (orig) => ({
    ...await orig<typeof import('@/services/progress/recordProgress')>(),
    readPendingRecommendationAttempt: async () => ({ status: 'none' }),
    recordRecommendationAttempt: () => progress.create(),
    abandonRecommendationAttempt: async () => true,
}));
vi.mock('@/services/progress/practiceAgainIntent', async (orig) => ({ ...await orig<typeof import('@/services/progress/practiceAgainIntent')>(), declarePracticeAgainRegistration: async () => 'declared' }));

const BRIEF = { projectId: 'proj-1', briefId: 'brief-1', points: ['Opening hook', 'The ask'], topic: 'Sales pitch', paceGuideSecPerPoint: 60 };
const linkAtStart: unknown[] = [];
const handleStartStop = vi.fn(async (_options?: { startOnly?: boolean }) => { linkAtStart.push(getOpenAttemptForUser(USER)?.sourceSessionId ?? null, getPracticeAgainIntent(USER)?.attemptId ?? null); });
const page = (over: Record<string, unknown> = {}) => vi.mocked(SessionLifecycleHook.useSessionLifecycle).mockReturnValue({
    isListening: false, isReady: true, metrics: { formattedTime: '00:00', wpm: 0, wpmLabel: 'Optimal', clarityScore: 0, clarityLabel: 'Good', fillerCount: 0 },
    sttStatus: { type: 'ready', message: 'Ready' }, modelLoadingProgress: null, mode: 'private', setMode: vi.fn(), elapsedTime: 0, handleStartStop,
    showAnalyticsPrompt: true, setShowAnalyticsPrompt: vi.fn(), settleReviewLatency: vi.fn(), sessionFeedbackMessage: null,
    pauseMetrics: { totalPauses: 0, averagePauseDuration: 0, longPauses: 0, pauseRate: 0 }, transcriptContent: '', fillerData: {}, isProUser: true,
    isButtonDisabled: false, sunsetModal: { type: 'daily', open: false }, ...over,
} as unknown as ReturnType<typeof SessionLifecycleHook.useSessionLifecycle>);

const review = (product: 'focus' | 'open mic') => {
    const s = useSessionStore.getState();
    const reconciliation = reconcileFinalizedFillers('Opening hook. The ask.', {});
    s.setFinalizedAnalysis({ sessionId: 'session-1', mode: 'private', reconciliation, persistedTotal: reconciliation.persistedTotal });
    if (product === 'focus') {
        s.setCompletedObjectiveBrief(BRIEF);
        s.setObjectiveCoverageResult(BRIEF.points.map((label, i) => ({ id: `p${i}`, label, status: i ? 'missing' : 'covered' })) as never);
    }
    useSessionStore.setState({ progressGate: null, progressGateResolvedFor: USER });
    render(<SessionPage />);
};
const BUTTON = { focus: 'focus-points-retry', 'open mic': 'verdict-practice-again' } as const;
const ERROR = { focus: 'focus-points-retry-error', 'open mic': 'verdict-practice-again-error' } as const;

beforeEach(() => {
    useSessionStore.getState().resetSession();
    linkAtStart.length = 0;
    handleStartStop.mockClear();
    progress.view = { status: 'eligible', recommendationId: 'rec-1', latestAttempt: null };
    progress.create.mockReset().mockResolvedValue('attempt-1');
    page();
});
afterEach(() => { clearPracticeAgainIntent(); clearOpenAttempt(); act(() => { useSessionStore.getState().resetSession(); }); });

describe.each(['focus', 'open mic'] as const)('%s: the button under the review', (product) => {
    it('starts a take that is already linked to the one on screen', async () => {
        review(product);
        await userEvent.click(screen.getByTestId(BUTTON[product]));
        await waitFor(() => expect(handleStartStop).toHaveBeenCalledOnce());
        expect(linkAtStart).toEqual(['session-1', 'attempt-1']);
        expect(handleStartStop.mock.calls[0][0]).toMatchObject({ startOnly: true });
    });

    it('a take that can’t be compared starts with no link', async () => {
        progress.view = { status: 'ineligible', reasons: ['too_short'] };
        review(product);
        await userEvent.click(screen.getByTestId(BUTTON[product]));
        await waitFor(() => expect(handleStartStop).toHaveBeenCalledOnce());
        expect(linkAtStart).toEqual([null, null]);
    });

    it('a failed link is said beside the button, records nothing, and can be tried again', async () => {
        progress.create.mockResolvedValueOnce(null);
        review(product);
        await userEvent.click(screen.getByTestId(BUTTON[product]));
        expect(await screen.findByTestId(ERROR[product])).toHaveTextContent(REPEAT_NOT_LINKED);
        expect(handleStartStop).not.toHaveBeenCalled();
        await userEvent.click(screen.getByTestId(BUTTON[product]));
        await waitFor(() => expect(handleStartStop).toHaveBeenCalledOnce());
        expect(linkAtStart).toEqual(['session-1', 'attempt-1']);
        expect(screen.queryByTestId(ERROR[product])).toBeNull();
    });
});

describe('waiting for the microphone', () => {
    const wait = (micNoSound: boolean) => {
        page({ showAnalyticsPrompt: false });
        useSessionStore.setState({ startupWaitStartedAt: Date.now(), captureLive: false, micNoSound });
        render(<SessionPage />);
        return screen.getByTestId('live-session-header');
    };
    it('no sound: says what to check and that recording starts by itself', () => {
        const bar = wait(true);
        expect(bar).toHaveTextContent(MIC_NO_SOUND_YET);
        expect(bar).toHaveTextContent(MIC_NO_SOUND_YET_DETAIL);
        expect(bar).not.toHaveTextContent('Getting your mic ready');
        act(() => { useSessionStore.setState({ micNoSound: false }); });
        expect(bar).not.toHaveTextContent(MIC_NO_SOUND_YET);
    });
    it('an ordinary start still says it is getting ready', () => {
        expect(wait(false)).toHaveTextContent('Getting your mic ready…');
    });
});
