/** #12 / #18 — the Focus Points page during a take: marks, count, pace and highlights all come from the meaning model's result. */
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { render, screen } from '../../../../tests/support/test-utils';
import { SessionOverhaulView, type SessionOverhaulViewProps } from '../SessionOverhaulView';
import { useSessionStore } from '@/stores/useSessionStore';
import type { SttStatus } from '@/types/transcription';
import { resetMeaningMatcherForTests } from '@/services/objective/meaning/MeaningMatcher';
import { answeringMatcher } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

vi.mock('@/config/focusMeaningMatcher', () => ({ isFocusMeaningMatcherEnabled: () => true }));
vi.mock('../FocusMeaningOptIn', () => ({ default: () => null }));

const POINTS = ['Pricing stays the same', 'Launch in June'];
/** Shares no word with its point: keywords alone find nothing here. */
const SAME_PRICE = 'Nobody will pay more next year.';
const entails = (premise: string, hypothesis: string) => premise.includes('Nobody will pay more') && /pricing/i.test(hypothesis);

const base: SessionOverhaulViewProps = {
    authUserId: 'user-1', isListening: true, sttStatus: { type: 'recording' } as unknown as SttStatus, elapsedTime: 20, micLevel: 0,
    transcriptContent: '', showAnalyticsPrompt: false, metricsFillerCount: 0, onStartStop: vi.fn(), history: [],
    objectivePoints: POINTS, objectivePaceGuideSecPerPoint: 60,
};
const during = (over: Partial<SessionOverhaulViewProps> = {}) => <SessionOverhaulView {...base} {...over} />;
const marks = () => [0, 1].map((i) => screen.getByTestId(`focus-point-${i}`).getAttribute('data-status'));
const covered = () => screen.getByTestId('coverage-pace-covered').textContent;
const highlighted = () => screen.queryAllByTestId('coverage-span').map((m) => m.textContent).join(' ');

/** The providers finish signing in after the first render, which clears live-capture state; the take begins once that settles. */
async function startTake(over: Partial<SessionOverhaulViewProps> = {}) {
    const view = render(during(over));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    act(() => { useSessionStore.setState({ captureLive: true }); });
    expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
    return view;
}

async function modelReady() {
    const made = answeringMatcher(entails);
    resetMeaningMatcherForTests(made.matcher);
    await made.finishLoading();
    return made;
}

describe('Focus Points during a take', () => {
    beforeEach(() => { useSessionStore.setState({ captureLive: true, focusDetectionTexts: [] }); });
    afterEach(() => { resetMeaningMatcherForTests(null); });

    it('a point made in other words lights up before Stop, and only that point', async () => {
        await modelReady();
        const { rerender } = await startTake();
        // Nothing has been said, so nothing is checked yet, and the page must not say the ready model isn't ready.
        await waitFor(() => expect(screen.getByTestId('focus-points-unavailable-reason')).toHaveTextContent('Points are checked by meaning as you speak.'));
        expect(marks()).toEqual(['unverified', 'unverified']);
        expect(covered()).toBe('—');
        rerender(during({ transcriptContent: SAME_PRICE, elapsedTime: 24 }));
        await waitFor(() => expect(marks()).toEqual(['covered', 'pending']));
        expect(screen.getByTestId('focus-point-1')).toHaveTextContent('Still to cover');
        expect(covered()).toBe('1');
        expect(screen.getByTestId('coverage-pace-perpoint')).toHaveTextContent('/point');
        expect(highlighted()).toMatch(/Nobody will pay more/);
    });

    it('NC: while the model is not ready, exact keywords light nothing, and the page says why', async () => {
        await startTake({ transcriptContent: 'Pricing stays the same. Launch in June.' });
        expect(marks()).toEqual(['unverified', 'unverified']);
        expect(covered()).toBe('—');
        expect(screen.getByTestId('focus-points-unavailable-reason')).toHaveTextContent(/keyword-based/i);
        expect(highlighted()).toBe('');
    });

    it('a model that finishes loading mid-take stops the page calling the points keyword-based', async () => {
        const made = answeringMatcher(entails);
        resetMeaningMatcherForTests(made.matcher);
        await startTake();
        expect(screen.getByTestId('focus-points-unavailable-reason')).toHaveTextContent(/keyword-based/i);
        await act(async () => { await made.finishLoading(); });
        await waitFor(() => expect(screen.getByTestId('focus-points-unavailable-reason')).toHaveTextContent('Points are checked by meaning as you speak.'));
    });

    it('#1429: a lit point stays lit for the rest of its take', async () => {
        await modelReady();
        const { rerender } = await startTake({ transcriptContent: SAME_PRICE });
        await waitFor(() => expect(covered()).toBe('1'));
        rerender(during({ transcriptContent: 'and moving on to something else entirely now', elapsedTime: 40 }));
        await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
        expect(marks()).toEqual(['covered', 'pending']);
        expect(covered()).toBe('1');
    });

    it('#1429: Retry straight from the review starts with nothing covered', async () => {
        await modelReady();
        const { rerender } = await startTake({ transcriptContent: SAME_PRICE });
        await waitFor(() => expect(covered()).toBe('1'));
        rerender(during({ isListening: false, showAnalyticsPrompt: true, completedObjectivePoints: POINTS, transcriptContent: '' }));
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        rerender(during({ transcriptContent: '', elapsedTime: 0 }));
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
        expect(marks()).toEqual(['unverified', 'unverified']);
        expect(covered()).toBe('—');
        rerender(during({ transcriptContent: 'Hello everyone.', elapsedTime: 3 }));
        await waitFor(() => expect(marks()).toEqual(['pending', 'pending']));
        expect(covered()).toBe('0');
    });
});
