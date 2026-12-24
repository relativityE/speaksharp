/**
 * R3 #2176 — the Session page after Stop shows the SAME one saved, measurable next action as the reopened review, through
 * the shared `PracticeLoopReviewPair`, bound to the take it was read from. A take with no saved action shows none, a later
 * take never inherits an earlier take's action, and a read whose row is not provably this take's shows none.
 * All rows are SYNTHETIC CONTROLS; the saved-review reader is stubbed so only the Session page wiring is under test.
 */
import React from 'react';
import { render, screen, waitFor, cleanup } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import type { SavedSessionReview } from '@/services/review/savedSessionReview';
import { grantPracticePrivacy } from '../../../../tests/test-utils/practicePrivacy';

const A = 'session-a';
const B = 'session-b';
const F = 'session-f';
const PAIR = { version: 'gemini_coaching_v1' as const, what_worked: 'Synthetic worked.', what_to_try_next: 'Synthetic try-next.' };
const reads: Record<string, Partial<SavedSessionReview>> = {};
const loadSavedSessionReview = vi.fn((id: string) => Promise.resolve({ evidence: [], ...reads[id] } as SavedSessionReview));
vi.mock('@/services/review/savedSessionReview', () => ({ loadSavedSessionReview: (id: string) => loadSavedSessionReview(id) }));
const invoke = vi.fn(() => Promise.reject(new Error('no coaching call')));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ functions: { invoke } }) }));

const { default: AISuggestions } = await import('../AISuggestions');

beforeEach(() => {
    cleanup();
    grantPracticePrivacy();
    for (const k of Object.keys(reads)) delete reads[k];
    reads[A] = { loadedSessionId: A, nextAction: { kind: 'pace', reasonCode: 'PACE_TOO_SLOW', measuredWpm: 112, targetWpm: 130, copy: 'Lift pace toward 130 words per minute' } };
    reads[B] = { loadedSessionId: B };
    reads[F] = { loadedSessionId: F, nextAction: { kind: 'focus_coverage', missedPoints: [2], detected: 1, total: 2 } };
    invoke.mockClear();
});

describe('R3 #2176: the Session page shows the take\'s one saved next action through the shared component', () => {
    it('shows the take\'s own action with its measured fact, and not the AI\'s own next step (#2187)', async () => {
        render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/Lift pace toward 130 words per minute[\s\S]*This take: 112 words per minute/);
        expect(screen.getAllByRole('heading', { name: /next run/i })).toHaveLength(1);
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Synthetic worked.');
    });

    it('never shows the AI\'s own next step while this take\'s saved action is still being read (#2187)', async () => {
        let release!: () => void;
        loadSavedSessionReview.mockImplementationOnce((id: string) => new Promise((resolve) => {
            release = () => resolve({ evidence: [], ...reads[id] } as SavedSessionReview);
        }));
        render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Synthetic worked.'));
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(A));
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
        expect(screen.queryByText('Synthetic try-next.')).not.toBeInTheDocument();
        release();
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
    });

    it('CONTROL (#40): with no saved action, the honest no-step state shows once the read settles and the AI tip stays hidden', async () => {
        render(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent('No measured next step for this take.'));
        expect(screen.queryByText('Synthetic try-next.')).toBeNull();
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
    });

    it('a later take with no saved action never inherits the earlier take\'s action', async () => {
        const { rerender } = render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toBeInTheDocument());
        rerender(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(B));
        await waitFor(() => expect(screen.getByTestId('review-no-next-action')).toBeInTheDocument());
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(screen.queryAllByRole('heading', { name: /next run/i })).toHaveLength(0);
    });

    it('FAULT: a read whose row is not provably this take\'s shows no action, even when it carries one', async () => {
        reads[A] = { ...reads[A], loadedSessionId: undefined };
        render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(A));
        await waitFor(() => expect(screen.getByTestId('review-no-next-action')).toBeInTheDocument());
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
    });
});

/**
 * #2187 review (Sam): the saved action must not depend on an AI answer. With AI coaching OFF the Session page after Stop
 * still shows the take's one saved action, makes zero coaching calls, and shows none for a take with no signal or a read
 * that is not provably this take's.
 */
describe('R3 #2176: with AI coaching off, the Session page still shows the take\'s one saved action', () => {
    beforeEach(() => { grantPracticePrivacy({ aiCoaching: false }); });

    it('Open Mic out-of-range pace: one action bound to the take, the coaching-off band, zero coaching calls', async () => {
        render(<AISuggestions sessionId={A} canReview product="open_mic" />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
        expect(screen.getAllByTestId('review-next-action')).toHaveLength(1);
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/Lift pace toward 130 words per minute[\s\S]*This take: 112 words per minute/);
        expect(screen.getByTestId('ai-suggestions-coaching-off')).toBeInTheDocument();
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });

    it('Focus Points missed point: one action naming it against the set, never pace, zero coaching calls', async () => {
        render(<AISuggestions sessionId={F} canReview product="focus_points" />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', F));
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/point 2[\s\S]*1 of 2 points/);
        expect(screen.getByTestId('review-next-action')).not.toHaveTextContent(/words per minute/);
        expect(invoke).not.toHaveBeenCalled();
    });

    it('CONTROL: a take with no saved signal shows no action', async () => {
        render(<AISuggestions sessionId={B} canReview product="open_mic" />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(B));
        await waitFor(() => expect(screen.getByTestId('ai-suggestions-coaching-off')).toBeInTheDocument());
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });

    it('FAULT: a read that is not provably this take\'s shows no action', async () => {
        reads[A] = { ...reads[A], loadedSessionId: undefined };
        render(<AISuggestions sessionId={A} canReview product="open_mic" />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(A));
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });
});

/**
 * #2187 Codex P2: a completed take whose transcript was not saved (transcript saving off) still saves its pace or Focus action,
 * so the saved read follows the completed save, not the AI review's transcript eligibility (`canReview`).
 */
describe('R3 #2176: a saved take without a saved transcript still shows its one saved action', () => {
    it('transcript not saved: the action shows bound to the take, and no coaching call is made', async () => {
        render(<AISuggestions sessionId={A} canReview={false} savedSessionReady product="open_mic" />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
        expect(screen.getAllByTestId('review-next-action')).toHaveLength(1);
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/Lift pace toward 130 words per minute[\s\S]*This take: 112 words per minute/);
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });

    it('CONTROL: before the save completes nothing is read and no action shows', async () => {
        render(<AISuggestions sessionId={A} canReview={false} savedSessionReady={false} product="open_mic" />);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(loadSavedSessionReview).not.toHaveBeenCalledWith(A);
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });
});
