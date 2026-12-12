/**
 * R3 #2176 — the Session page after Stop shows the SAME one saved, measurable next action as the reopened review, through
 * the shared `PracticeLoopReviewPair`, bound to the take it was read from. A take with no saved action shows none, a later
 * take never inherits an earlier take's action, and a read whose row is not provably this take's shows none.
 * All rows are SYNTHETIC CONTROLS; the saved-review reader is stubbed so only the Session page wiring is under test.
 */
import React from 'react';
import { render, screen, waitFor, cleanup } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SavedSessionReview } from '@/services/review/savedSessionReview';
import { grantPracticePrivacy } from '../../../../tests/test-utils/practicePrivacy';

const A = 'session-a';
const B = 'session-b';
const PAIR = { version: 'gemini_coaching_v1' as const, what_worked: 'Synthetic worked.', what_to_try_next: 'Synthetic try-next.' };
const reads: Record<string, Partial<SavedSessionReview>> = {};
const loadSavedSessionReview = vi.fn((id: string) => Promise.resolve({ evidence: [], ...reads[id] } as SavedSessionReview));
vi.mock('@/services/review/savedSessionReview', () => ({ loadSavedSessionReview: (id: string) => loadSavedSessionReview(id) }));
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: () => ({ functions: { invoke: vi.fn(() => Promise.reject(new Error('no coaching call'))) } }),
}));

const { default: AISuggestions } = await import('../AISuggestions');

beforeEach(() => {
    cleanup();
    grantPracticePrivacy();
    for (const k of Object.keys(reads)) delete reads[k];
    reads[A] = { loadedSessionId: A, nextAction: { kind: 'pace', reasonCode: 'PACE_TOO_SLOW', measuredWpm: 112, targetWpm: 130, copy: 'Lift pace toward 130 words per minute' } };
    reads[B] = { loadedSessionId: B };
});

describe('R3 #2176: the Session page shows the take\'s one saved next action through the shared component', () => {
    it('shows the take\'s own action with its measured fact, and the AI sentence only as the coach\'s note', async () => {
        render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/Lift pace toward 130 words per minute[\s\S]*This take: 112 words per minute/);
        expect(screen.getAllByRole('heading', { name: /next run/i })).toHaveLength(1);
        expect(screen.getByTestId('review-next-action')).toContainElement(screen.getByTestId('review-try-next'));
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Synthetic worked.');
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
