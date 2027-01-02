/**
 * R3 #2176 — the Session page after Stop shows the SAME one saved, measurable next action as the reopened review, through
 * the shared `PracticeLoopReviewPair`, bound to the take it was read from. A take with no saved action shows none, a later
 * take never inherits an earlier take's action, and a read whose row is not provably this take's shows none.
 * All rows are SYNTHETIC CONTROLS; the saved-review reader is stubbed so only the Session page wiring is under test.
 */
import React from 'react';
import { act, render, screen, waitFor, cleanup } from '../../../../tests/support/test-utils';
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

/** Item 7: a meaning check that finished on this device for take F; point 2 was not found. */
const checked = (sessionId = F) => ({ keywordsOnly: false, recheckPending: false, evaluation: {
    sessionId, ownerId: 'o', epoch: 1, transcriptKey: 'k',
    points: [{ id: 'p1', label: 'Costs fell', status: 'covered' as const }, { id: 'p2', label: 'Hiring plan', status: 'missing' as const }],
} });

beforeEach(() => {
    cleanup();
    grantPracticePrivacy();
    for (const k of Object.keys(reads)) delete reads[k];
    reads[A] = { loadedSessionId: A, nextAction: { kind: 'pace', reasonCode: 'PACE_TOO_SLOW', measuredWpm: 112, targetWpm: 130, copy: 'Lift pace toward 130 words per minute' } };
    reads[B] = { loadedSessionId: B };
    reads[F] = { loadedSessionId: F, nextAction: { kind: 'focus_coverage', missed: [{ number: 2, label: 'Two', tip: 'x' }], detected: 1, total: 2 },
        evidence: ['Meaning unverified for this take’s points.', 'Recorded for 1:00.'] };
    invoke.mockClear();
});

describe('R3 #2176: the Session page shows the take\'s one saved next action through the shared component', () => {
    it('shows the take\'s own action with its measured fact, and not the AI\'s own next step (#2187)', async () => {
        render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/Lift pace toward 130 words per minute[\s\S]*This take: 112 words per minute/);
        expect(screen.getAllByRole('heading', { name: 'What to improve' })).toHaveLength(1);
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Synthetic worked.');
    });

    it('PO 2026-12-26: right after Stop, a long take says coaching used only its first part; the next take never inherits that', async () => {
        const { rerender } = render(<AISuggestions sessionId={A} canReview firstPartOnly product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-first-part-only')).toBeInTheDocument());
        rerender(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-no-next-action')).toBeInTheDocument());
        expect(screen.queryByTestId('review-first-part-only')).toBeNull();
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

    describe('PO 2027-01-02: an Open Mic take with no measured step', () => {
        const tipFor = (what_to_try_next: string) => ({ ...PAIR, what_to_try_next });
        const SENTENCE = 'Pace and pauses are on track. Practice again and compare the two takes.';
        beforeEach(() => { reads[B] = { loadedSessionId: B, openMic: { onTrack: true } }; });

        it('shows its own AI tip, labelled and called not measured, bound to this take', async () => {
            render(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={tipFor('Name the price first.')} />);
            await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', B));
            expect(screen.getByTestId('review-next-action')).toHaveTextContent(/^What to improveAI coachingName the price first\.AI suggestion, not measured\./);
            expect(screen.queryByTestId('review-no-measured-step')).toBeNull();
        });
        it('a pause tip is hidden and the on-target sentence shows', async () => {
            render(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={tipFor('Pause before the price.')} />);
            await waitFor(() => expect(screen.getByTestId('review-no-measured-step').textContent).toBe(SENTENCE));
            expect(screen.queryByText('Pause before the price.')).toBeNull();
        });
        it('a measured step wins, and the tip is not shown beside it', async () => {
            reads[A] = { ...reads[A], openMic: { onTrack: false } };
            render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={tipFor('Name the price first.')} />);
            await waitFor(() => expect(screen.getByTestId('review-next-action-title')).toHaveTextContent('Lift pace toward 130 words per minute'));
            expect(screen.queryByText('Name the price first.')).toBeNull();
        });
        it('a read that is not provably this take\'s, or a Focus take, shows no tip', async () => {
            reads[B] = { openMic: { onTrack: true } };
            const { rerender } = render(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={tipFor('Name the price first.')} />);
            await waitFor(() => expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent('No measured next step for this take.'));
            expect(screen.queryByText('Name the price first.')).toBeNull();
            reads[F] = { ...reads[F], openMic: { onTrack: true } };
            rerender(<AISuggestions sessionId={F} canReview product="focus_points" initialSuggestions={{ ...tipFor('Name the price first.'), version: 'gemini_coaching_focus_v1' }} takeMeaning={checked()} />);
            await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveTextContent('Hiring plan'));
            expect(screen.queryByText('Name the price first.')).toBeNull();
        });
        it('while the saved read is out nothing shows; the next take never gets the last take\'s tip', async () => {
            let release!: () => void;
            loadSavedSessionReview.mockImplementationOnce((id: string) => new Promise((resolve) => { release = () => resolve({ evidence: [], ...reads[id] } as SavedSessionReview); }));
            const { rerender } = render(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={tipFor('Name the price first.')} />);
            await waitFor(() => expect(screen.getByTestId('review-what-went-well')).toBeInTheDocument());
            expect(screen.queryByTestId('review-next-action')).toBeNull();
            expect(screen.queryByTestId('review-no-measured-step')).toBeNull();
            rerender(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
            await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A));
            await act(async () => release());
            expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', A);
            expect(screen.queryByText('Name the price first.')).toBeNull();
        });
    });

    it('a later take with no saved action never inherits the earlier take\'s action', async () => {
        const { rerender } = render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toBeInTheDocument());
        rerender(<AISuggestions sessionId={B} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(B));
        await waitFor(() => expect(screen.getByTestId('review-no-next-action')).toBeInTheDocument());
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(screen.getAllByRole('heading', { name: 'What to improve' })).toHaveLength(1);
    });

    it('FAULT: a read whose row is not provably this take\'s shows no action, even when it carries one', async () => {
        reads[A] = { ...reads[A], loadedSessionId: undefined };
        render(<AISuggestions sessionId={A} canReview product="open_mic" initialSuggestions={PAIR} />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(A));
        await waitFor(() => expect(screen.getByTestId('review-no-next-action')).toBeInTheDocument());
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
    });
});

describe('PO 2026-12-23 (item 7): the Focus action, its evidence and "What went well" read one result', () => {
    const CREDITS_MISSED = { ...PAIR, version: 'gemini_coaching_focus_v1' as const, what_worked: 'You laid out the hiring plan well.' };

    it('names the missed point, labels the check, and never credits that same point under "What went well"', async () => {
        render(<AISuggestions sessionId={F} canReview product="focus_points" initialSuggestions={CREDITS_MISSED} takeMeaning={checked()} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveTextContent('Make this point next run: “Hiring plan”.'));
        expect(screen.getByTestId('review-next-action-tips')).toHaveTextContent('Say it before you close.');
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('You made “Costs fell”.');
        expect(screen.queryByTestId('review-what-went-well-source')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('review-evidence')).toHaveTextContent(/Meaning checked on this device for this take\.\s*Recorded for 1:00\./));
        expect(screen.getByTestId('review-evidence')).not.toHaveTextContent('unverified');
    });

    it.each([['with its own check', checked(), /^From this sessionMeaning checked on this device for this take\.Recorded for 1:00\.$/],
        ['while it has no check of the words shown', { evaluation: null, keywordsOnly: false, recheckPending: false }, /^From this sessionMeaning unverified for this take’s points\.Recorded for 1:00\.$/],
    ])('right after Stop, %s, the page never takes findings, credit or an action from the saved results', async (_label, takeMeaning, evidence) => {
        reads[F] = { ...reads[F],
            evidence: ['Detected: “Hiring plan” at 0:09.', 'Recorded for 1:00.'], neutralEvidence: ['Meaning unverified for this take’s points.', 'Recorded for 1:00.'],
            focusReview: { action: null, evidence: [], strength: 'You made all 2 of your points.', allMade: true, partly: [] } };
        render(<AISuggestions sessionId={F} canReview product="focus_points" initialSuggestions={CREDITS_MISSED} takeMeaning={takeMeaning} />);
        await waitFor(() => expect(screen.getByTestId('review-evidence').textContent).toMatch(evidence));
        expect(screen.queryByText('You made all 2 of your points.')).toBeNull();
        expect(screen.queryByText(CREDITS_MISSED.what_worked)).toBeNull();
    });

    it('keywords only: no action, and a plain note says why and that it will be checked again', async () => {
        render(<AISuggestions sessionId={F} canReview product="focus_points" initialSuggestions={CREDITS_MISSED}
            takeMeaning={{ evaluation: null, keywordsOnly: true, recheckPending: true }} />);
        await waitFor(() => expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent(/checked by keywords only[\s\S]*check this take again/));
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(screen.getByTestId('review-evidence')).toHaveTextContent('Meaning unverified for this take’s points.');
        // Sam's review of 3eb1fd52 (#16): with no finished check, the coach's sentence may credit a point nobody confirmed.
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('none are credited here');
        expect(screen.queryByText(CREDITS_MISSED.what_worked)).toBeNull();
        expect(screen.queryByTestId('review-what-went-well-source')).toBeNull();
    });

    it('NC (#16): praise that paraphrases the missed point, sharing no word with it, is never shown', async () => {
        const paraphrase = 'You showed who joins the team and when.';
        render(<AISuggestions sessionId={F} canReview product="focus_points" initialSuggestions={{ ...CREDITS_MISSED, what_worked: paraphrase }} takeMeaning={checked()} />);
        await waitFor(() => expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('You made “Costs fell”.'));
        expect(screen.queryByText(paraphrase)).toBeNull();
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
        render(<AISuggestions sessionId={F} canReview product="focus_points" takeMeaning={checked()} />);
        await waitFor(() => expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-session', F));
        expect(screen.getByTestId('review-next-action')).toHaveTextContent(/Hiring plan[\s\S]*1 of 2 points/);
        expect(screen.getByTestId('review-next-action')).not.toHaveTextContent(/words per minute/);
        expect(invoke).not.toHaveBeenCalled();
    });

    it.each([
        ['no meaning result for this take (keywords, a fallback, a reload)', undefined],
        ['a meaning result for another take', checked('another-take')],
    ])('NC (item 7): %s gives no Focus action, even when a saved row offers one', async (_label, takeMeaning) => {
        render(<AISuggestions sessionId={F} canReview product="focus_points" takeMeaning={takeMeaning} />);
        await waitFor(() => expect(loadSavedSessionReview).toHaveBeenCalledWith(F));
        await waitFor(() => expect(screen.getByTestId('ai-suggestions-coaching-off')).toBeInTheDocument());
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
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
