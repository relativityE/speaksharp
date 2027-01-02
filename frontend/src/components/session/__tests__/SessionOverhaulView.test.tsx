import { render, screen } from '../../../../tests/support/test-utils';
import { act, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { FILLER_RATE_UNAVAILABLE_REASON, RATE_LENGTH_UNAVAILABLE_REASON, SessionOverhaulView, type SessionOverhaulViewProps } from '../SessionOverhaulView';
import type { SttStatus } from '@/types/transcription';
import { useSessionStore } from '@/stores/useSessionStore';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import { deriveFocusCoverage } from '@/utils/focusCoverage';
import * as coverageTelemetry from '@/services/telemetry/coverageTelemetry';

// #1258 C10 — these cases model a LIVE take ("listening"), which under the one-live definition also means capture is live on
// real microphone frames. The C10 suite covers the RECORDING-without-frames start state separately.
beforeEach(() => { useSessionStore.setState({ captureLive: true }); });

const base: SessionOverhaulViewProps = {
    authUserId: 'user-1',
    isListening: false,
    sttStatus: { type: 'idle' } as SttStatus,
    elapsedTime: 0,
    micLevel: 0,
    transcriptContent: '',
    showAnalyticsPrompt: false,
    metricsFillerCount: 0,
    onStartStop: vi.fn(),
    history: [],
};

// #1222 S11 — the view maps the live runtime onto the correct state through the shared shell.
/** The speech the running take's own detector measured. */
const spoke = (speechSpanSeconds: number, speechStartSeconds = 0) => useSessionStore.setState((s) => ({
    pauseMeasuredTake: s.pauseTake, pauseMetrics: { ...s.pauseMetrics, speechSpanSeconds, speechStartSeconds } }));
afterEach(() => useSessionStore.setState({ pauseMeasuredTake: null }));

describe('SessionOverhaulView (#1222 S11)', () => {
    it('idle runtime → before state (mic + prompt offer) through the shell', () => {
        render(<SessionOverhaulView {...base} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.getByTestId('mic-card')).toBeInTheDocument();
        expect(screen.getByTestId('prompt-offer')).toBeInTheDocument();
    });

    // PO/Sam 2026-12-24: legacy clarity left the Open Mic start surface, and no other score took its place.
    it('CASUALTY: before a take the rail holds only the filler words, with no clarity or progress score', () => {
        render(<SessionOverhaulView {...base} />);
        const slotD = screen.getByTestId('session-slot-d');
        expect(slotD).toContainElement(screen.getByTestId('tracked-filler-words-card'));
        expect(screen.queryByTestId('clarity-vs-last-session')).toBeNull();
        expect(slotD.textContent ?? '').not.toMatch(/clarity|progress|baseline|%|→/i);
    });

    it('CASUALTY G16 D3: the filler-word control is its own rail card — the transcript header carries no link or tick', () => {
        render(<SessionOverhaulView {...base} />);
        expect(screen.queryByTestId('custom-words-bar')).toBeNull();
        const edit = screen.getByTestId('add-custom-word-button');
        expect(screen.getByTestId('tracked-filler-words-card')).toContainElement(edit);
        expect(screen.getByTestId('transcript-card')).not.toContainElement(edit);
        const header = screen.getByTestId('transcript-before-header');
        expect(header).toHaveTextContent(/live transcript/i);
        expect(header).toHaveTextContent('0 words');
        expect(header.querySelector('svg')).toBeNull();
    });

    it('G16 D3: the only signature-yellow fill in the before row is "Give me a prompt"', () => {
        const { container } = render(<SessionOverhaulView {...base} />);
        const row = container.querySelector('[data-testid="session-shell-row"]') as HTMLElement;
        const yellowFills = [...row.querySelectorAll<HTMLElement>('*')].filter((el) => /(^|\s)bg-signature(\s|$)/.test(el.className));
        expect(yellowFills).toHaveLength(1);
        expect(yellowFills[0]).toHaveTextContent('Give me a prompt');
        expect(row.innerHTML).not.toMatch(/text-signature(-text)?\b/);
    });

    it('G16 D2: the before row stretches both columns; during/after keep items-start', () => {
        const { container, rerender } = render(<SessionOverhaulView {...base} />);
        expect(container.querySelector('[data-testid="session-shell-row"]')!.className).toContain('md:items-stretch');
        rerender(<SessionOverhaulView {...base} isListening transcriptContent="so um" elapsedTime={30} />);
        expect(container.querySelector('[data-testid="session-shell-row"]')!.className).toContain('md:items-start');
    });

    it('a muted microphone is said on screen, in a mounted live region, and clears as soon as sound returns', () => {
        const at = (elapsedTime: number, hasSpeechActivity = false) =>
            <SessionOverhaulView {...base} isListening elapsedTime={elapsedTime} hasSpeechActivity={hasSpeechActivity} />;
        const { rerender } = render(at(0));
        rerender(at(9));
        expect(screen.getByTestId('mic-silent-region')).toHaveAttribute('role', 'status');
        expect(screen.queryByTestId('mic-silent-notice')).toBeNull();
        rerender(at(10));
        expect(screen.getByTestId('mic-silent-region')).toHaveTextContent('Check that your microphone is on and not muted');
        rerender(at(11, true));
        expect(screen.queryByTestId('mic-silent-notice')).toBeNull();
        rerender(at(30)); // a 19-second pause after speaking is just a pause
        expect(screen.queryByTestId('mic-silent-notice')).toBeNull();
    });

    it('sound with no words on screen is said in the same live region, and clears when words arrive', () => {
        const at = (elapsedTime: number, transcriptContent = '') =>
            <SessionOverhaulView {...base} isListening elapsedTime={elapsedTime} hasSpeechActivity transcriptContent={transcriptContent} />;
        const { rerender } = render(at(0));
        rerender(at(19));
        expect(screen.queryByTestId('no-words-yet-notice')).toBeNull();
        rerender(at(20));
        expect(screen.getByTestId('mic-silent-region')).toHaveTextContent('No words have appeared yet');
        expect(screen.queryByTestId('mic-silent-notice')).toBeNull();
        rerender(at(21, 'good morning'));
        expect(screen.queryByTestId('no-words-yet-notice')).toBeNull();
    });

    it('live pace divides by the audio the words were heard in, not the clock, so a normal speaker is never told to speed up', () => {
        const words = Array.from({ length: 34 }, (_, i) => `word${i}`).join(' ');
        spoke(28);
        useSessionStore.setState({ liveHeardSeconds: 16 });
        const view = render(<SessionOverhaulView {...base} isListening transcriptContent={words} elapsedTime={28} />);
        expect(screen.getByTestId('this-run-pace')).toHaveTextContent('128');
        expect(screen.queryByText(/pick it up|Ease off/)).toBeNull();
        view.unmount();
        // Control: a genuinely slow speaker is still told.
        useSessionStore.setState({ liveHeardSeconds: 28 });
        render(<SessionOverhaulView {...base} isListening transcriptContent={words} elapsedTime={28} />);
        expect(screen.getByTestId('this-run-pace')).toHaveTextContent('73');
        expect(screen.getByTestId('this-run-tip')).toHaveTextContent('You can pick it up a little.');
        cleanup();
        // Criterion 6: 12 quiet seconds before the first word are not slow speaking.
        spoke(16, 12);
        render(<SessionOverhaulView {...base} isListening transcriptContent={words} elapsedTime={28} />);
        expect(screen.getByTestId('this-run-pace')).toHaveTextContent('128');
        cleanup();
        // No speech measured in this take, or only in an earlier one: no pace, never one from the clock.
        useSessionStore.setState((s) => ({ pauseMeasuredTake: s.pauseTake - 1 }));
        render(<SessionOverhaulView {...base} isListening transcriptContent={words} elapsedTime={28} />);
        expect(screen.queryByTestId('this-run-pace')).toBeNull();
        useSessionStore.setState({ liveHeardSeconds: null, pauseMeasuredTake: null });
    });

    it('once live words are known to be missing, no live pace is shown and nobody is told to speed up', () => {
        spoke(41);
        const words = Array.from({ length: 34 }, (_, i) => `word${i}`).join(' ');
        const at = (elapsedTime: number) => <SessionOverhaulView {...base} isListening transcriptContent={words} elapsedTime={elapsedTime} />;
        useSessionStore.setState({ liveHeardSeconds: 40, liveTextIncomplete: true });
        const view = render(at(41));
        expect(screen.getByTestId('live-transcript')).toBeInTheDocument();
        expect(screen.queryByTestId('this-run-pace')).toBeNull();
        expect(screen.queryByText(/pick it up/)).toBeNull();
        // Control: the same words and seconds, with nothing missing, are a slow pace.
        view.unmount();
        useSessionStore.setState({ liveTextIncomplete: false });
        render(at(41));
        expect(screen.getByTestId('this-run-pace')).toHaveTextContent('51');
        expect(screen.getByTestId('this-run-tip')).toHaveTextContent('You can pick it up a little.');
        // Words go missing part-way through the take: the tip already on screen goes as well.
        act(() => useSessionStore.setState({ liveTextIncomplete: true }));
        expect(screen.queryByTestId('this-run-pace')).toBeNull();
        expect(screen.queryByText(/pick it up/)).toBeNull();
        useSessionStore.setState({ liveHeardSeconds: null, liveTextIncomplete: false });
    });

    it('listening runtime → during state (recorder bar + live transcript)', () => {
        render(<SessionOverhaulView {...base} isListening transcriptContent="so um hello" elapsedTime={30} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
        expect(screen.getByTestId('recorder-bar')).toBeInTheDocument();
        expect(screen.getByTestId('live-transcript')).toBeInTheDocument();
        expect(screen.getAllByTestId('live-filler').length).toBeGreaterThan(0); // "um" highlighted
    });

    it('stopped runtime → after state, transcript-only (no audio play/time)', () => {
        // #1416 F-05 — the after-state transcript now comes from the RETAINED authority, because
        // finalization purges working memory by contract. Passing `transcriptContent` alone described
        // a parent that no longer exists; a real one supplies what the server retained.
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent="so um hello"
                reviewTranscript={{ kind: 'available', text: 'so um hello' }}
            />,
        );
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        // S-11: slot A is the run's static shape with the mic returned — never a transport.
        expect(screen.getByTestId('run-shape')).toBeInTheDocument();
        expect(screen.queryByTestId('playback-scrubber')).toBeNull();
        // Transcript-only: no audio playback affordances, and the final duration alone (no elapsed/total).
        expect(screen.queryByRole('button', { name: /play|pause|seek/i })).toBeNull();
        expect(screen.getByTestId('run-shape').textContent ?? '').not.toMatch(/\d{1,2}:\d{2}\s*\/\s*\d{1,2}:\d{2}/);
        // Open Mic keeps the filler legend.
        expect(screen.getByTestId('run-shape-legend')).toBeInTheDocument();
    });

    // PO 2026-08-10: the post-Stop FINALIZING window must resolve to `after`, never `before` — otherwise the
    // "Not sure what to say?" prompt offer flashed back AND the captured mic envelope got wiped (flat waveform).
    it('finalizing (stopped, decode running, analytics not yet shown) resolves to AFTER, not the offer', () => {
        render(<SessionOverhaulView {...base} isFinalizing showAnalyticsPrompt={false} transcriptContent="so um hello" />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        // The captured envelope is kept for the run shape, not wiped.
        expect(screen.getByTestId('run-shape')).toBeInTheDocument();
        // The before-state prompt offer must NOT appear during finalizing.
        expect(screen.queryByTestId('prompt-offer')).toBeNull();
    });

    /*
     * #1258 RWT round 2 C (Codex P1 r4300891532, Sam 6228507737) — a recovered save keeps its review over an error that
     * belongs to no start (a queued engine-policy rejection applied when the recovery unlocked). CONTROL: once a newer
     * Start retires the licence, that start's denied microphone shows the truthful failed start.
     */
    it('#1258 C: a recovered save keeps its review and Practice again over a later non-start error', () => {
        useSessionStore.setState({ recoveredSaveSessionId: 'session-A' });
        try {
            render(<SessionOverhaulView {...base} showAnalyticsPrompt
                sttStatus={{ type: 'error', message: 'Could not update your transcription settings.' } as SttStatus} />);
            expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
            expect(screen.getByTestId('verdict-practice-again')).toBeInTheDocument();
        } finally {
            useSessionStore.setState({ recoveredSaveSessionId: null });
        }
    });

    it('#1258 C CONTROL: after a newer Start retired the licence, its denied microphone shows the failed start, not the old review', () => {
        useSessionStore.setState({ recoveredSaveSessionId: null }); // retired by B's admitted Start
        render(<SessionOverhaulView {...base} showAnalyticsPrompt sttStatus={{ type: 'error', message: 'Mic blocked' } as SttStatus} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.getByTestId('mic-error')).toHaveTextContent('Mic blocked');
        expect(screen.queryByTestId('verdict-practice-again')).toBeNull();
    });

    it('a mic-permission error keeps the before state and surfaces the error in the mic card', () => {
        render(<SessionOverhaulView {...base} sttStatus={{ type: 'error', message: 'Mic blocked' } as SttStatus} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.getByTestId('mic-error')).toHaveTextContent('Mic blocked');
    });

    // #1306 Option A: at the terminal review the transcript/chunks are purged and the live fillerData is zeroed
    // by the useFillerWords sync. The review MUST render the FINAL snapshot (breakdown + counts + words) instead
    // of recounting the (empty) transcript — proving the metrics-only review needs no retained transcript.
    it('renders the FINALIZED filler/word snapshot in the after-state with the transcript purged', () => {
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent=""                    /* transcript purged at terminal */
                metricsFillerCount={0}                    /* live headline zeroed after purge */
                fillerData={{} as unknown as FillerCounts} /* live fillerData zeroed by the useFillerWords sync */
                finalizedWordCount={14}
                finalizedFillerData={{ um: { count: 3 }, like: { count: 2 }, total: { count: 5 } } as unknown as FillerCounts}
            />,
        );
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        // Breakdown renders from the snapshot (NOT the empty live data / purged transcript).
        expect(screen.getByTestId('filler-breakdown-list')).toBeInTheDocument();
        expect(screen.queryByTestId('filler-breakdown-empty')).toBeNull();
        const words = screen.getAllByTestId('filler-breakdown-word').map((w) => w.getAttribute('data-word'));
        // #1314 C3 (PM ruling): true fillers are preserved and discourse markers ("like") are EXCLUDED from
        // the chips AND the total, so both come from one map and agree: um×3 = 3, and "like" is not a chip.
        expect(words).toEqual(['um']);
        expect(screen.getByTestId('after-stats')).toHaveTextContent('3 fillers · 14 words');
    });

    // First-visit probe 2026-12-14: a short first take printed "1 fillers". One of a thing is singular; two is plural.
    it('the stats line is singular for exactly one filler and one word, plural otherwise', () => {
        const view = (fillers: number, words: number) => render(
            <SessionOverhaulView {...base} showAnalyticsPrompt transcriptContent="" metricsFillerCount={0}
                fillerData={{} as unknown as FillerCounts} finalizedWordCount={words}
                finalizedFillerData={{ um: { count: fillers }, total: { count: fillers } } as unknown as FillerCounts} />,
        );
        const one = view(1, 1);
        expect(screen.getByTestId('after-stats').textContent).toBe('1 filler · 1 word');
        one.unmount();
        view(2, 11);
        expect(screen.getByTestId('after-stats').textContent).toBe('2 fillers · 11 words');
    });
});

// #1314 C3 — the filler total and the per-word chips must never contradict: both derive from ONE
// validated snapshot, and the displayed total is the sum of the rendered chips. Reproduces the actual
// defect sequence (independent sources feed the count vs the breakdown).
describe('SessionOverhaulView filler consistency (#1314 C3)', () => {
    const afterProps = {
        showAnalyticsPrompt: true,
        transcriptContent: '',
        metricsFillerCount: 0,
        fillerData: {} as unknown as FillerCounts,
        finalizedWordCount: 20,
    };
    function renderedTotal(): number {
        const stats = screen.getByTestId('after-stats').textContent || '';
        const m = stats.match(/(\d+)\s+fillers/);
        return m ? Number(m[1]) : NaN;
    }
    function renderedChipSum(): number {
        return screen.queryAllByTestId('filler-breakdown-count')
            .reduce((sum, el) => sum + Number((el.textContent || '').replace(/[^0-9]/g, '')), 0);
    }

    it('displayed total equals the sum of the rendered chips (measured nonzero)', () => {
        render(
            <SessionOverhaulView
                {...base}
                {...afterProps}
                finalizedFillerData={{ um: { count: 2 }, like: { count: 1 }, total: { count: 9 } } as unknown as FillerCounts}
            />,
        );
        expect(renderedChipSum()).toBe(2); // um(2) only; discourse "like" excluded from chips and total
        expect(renderedTotal()).toBe(renderedChipSum());
    });

    // #1472 (PM 5682359616 / 6101465442 / 6102096434): an empty map alone never proves a clean zero. A zero over
    // transcribed words is unverifiable, so it makes no numeric claim and says so. No evidence source can prove a
    // complete zero, so no surface — live or persisted — renders one.
    it('a zero snapshot over transcribed words makes no numeric claim and says the zero is unconfirmed', () => {
        render(
            <SessionOverhaulView
                {...base}
                {...afterProps}
                finalizedFillerData={{} as unknown as FillerCounts}
            />,
        );
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveTextContent(/couldn’t be confirmed for this take/i);
        expect(screen.getByTestId('after-stats').textContent || '').not.toMatch(/\d+\s+fillers/);
    });

    it('unavailable snapshot makes no numeric filler claim', () => {
        render(
            <SessionOverhaulView
                {...base}
                {...afterProps}
                finalizedFillerData={null}
            />,
        );
        expect(screen.getByTestId('after-stats').textContent || '').not.toMatch(/\d+\s+fillers/);
    });
});

// #1046 Focus Points — a distinct product on the shared shell (spec: "slots are shared; semantics are
// not"). A bound brief (objectivePoints) turns slot C into live coverage, slot D into the points, strips
// the prompt offer + filler chrome, and highlights coverage in the transcript. Coverage is derived from
// the transcript by the local keyword matcher, so these tests drive it with real covering text.
describe('SessionOverhaulView Focus Points (#1046)', () => {
    // #1533 P2 #3: after-session actions share the mic's live gate — resolve it for this owner, nothing owed.
    beforeEach(() => { useSessionStore.setState({ progressGate: null, progressGateResolvedFor: 'user-1' }); });
    const POINTS = ['Name the price', 'State the guarantee'];

    // F-1 / F-2: the rail (slot D) states the plan above the points, and scores nothing before the run.
    it('objective before (no guide) → the rail states the plan above the points; no 0/N, no pace half', () => {
        render(<SessionOverhaulView {...base} objectivePoints={POINTS} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        const rail = screen.getByTestId('session-slot-d');
        expect(rail).toContainElement(screen.getByTestId('coverage-pace'));
        expect(rail).toContainElement(screen.getByTestId('focus-points-rail'));
        const children = Array.from(rail.children).map((el) => el.getAttribute('data-testid'));
        expect(children).toEqual(['coverage-pace', 'focus-points-rail']);
        expect(screen.getByTestId('coverage-pace-plan')).toHaveTextContent(/^2 points$/);
        for (const id of ['coverage-pace-count', 'coverage-pace-covered', 'coverage-pace-guide', 'coverage-pace-planned', 'coverage-pace-perpoint', 'coverage-pace-projection', 'coverage-pace-bar', 'coverage-pace-nudge']) {
            expect(screen.queryByTestId(id)).toBeNull();
        }
        // F-1: the coaching band exists for Focus Points too, in slot B.
        expect(screen.getByTestId('session-slot-b')).toHaveTextContent('Tips appear as you speak.');
        expect(screen.queryByText(/current pace|at this pace/i)).toBeNull();
        expect(screen.getByTestId('focus-points-rail')).toBeInTheDocument();
        expect(screen.getByTestId('focus-point-0')).toHaveTextContent('Name the price');
        expect(screen.queryByTestId('prompt-offer')).toBeNull();
        // Slot D owns the ordered list; it must NOT repeat the aggregate fraction.
        expect(screen.queryByText(/of 2 points covered/i)).toBeNull();
    });

    it('objective before WITH a pace guide → the guide is stated once, in the plan; Edit pace reopens the editor', () => {
        const onEditPoints = vi.fn();
        render(<SessionOverhaulView {...base} objectivePoints={POINTS} objectivePaceGuideSecPerPoint={60} onEditPoints={onEditPoints} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.getByTestId('coverage-pace-plan')).toHaveTextContent('2 points · about 2:00 at 1:00 per point');
        fireEvent.click(screen.getByTestId('coverage-pace-edit'));
        expect(onEditPoints).toHaveBeenCalledTimes(1);
        // No count, measured pace, projection, progress bar, countdown, over-guide, or nudge before recording.
        for (const id of ['coverage-pace-count', 'coverage-pace-guide', 'coverage-pace-planned', 'coverage-pace-perpoint', 'coverage-pace-projection', 'coverage-pace-bar', 'coverage-pace-nudge']) {
            expect(screen.queryByTestId(id)).toBeNull();
        }
        expect(screen.queryByText(/current pace|at this pace|actual|remaining|left\b/i)).toBeNull();
    });

    it('objective during → Coverage & pace claims no count or tick from keywords alone (#18)', () => {
        render(<SessionOverhaulView {...base} objectivePoints={POINTS} isListening transcriptContent="I will name the price now." elapsedTime={20} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('—/2');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
        expect(screen.queryByTestId('comparable-progress-notice')).toBeNull();
    });

    it('J3.b (Codex review on #2039): a keyword marker neither lights a point nor highlights the transcript (#18)', () => {
        const point = ['Pilot the board with one team for two weeks'];
        const transcript = 'After that we will pilot the board with one team.';
        useSessionStore.setState({ focusDetectionTexts: [] });
        const view = (
            <SessionOverhaulView {...base} objectivePoints={point} isListening transcriptContent={transcript} elapsedTime={20} />
        );
        const { rerender } = render(view);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
        const highlighted = () => screen.queryAllByTestId('coverage-span').map((m) => m.textContent).join(' ');
        const before = highlighted();
        expect(before).toBe('');

        // The overlap marker pass hears the whole point, but by keywords. SessionOverhaulView.liveMeaning covers the
        // same marker judged by meaning.
        useSessionStore.setState({ focusDetectionTexts: ['pilot the board with one team for two weeks'] });
        rerender(view);
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
        expect(highlighted()).toBe(before);
        useSessionStore.setState({ focusDetectionTexts: [] });
    });

    it('P1 CASUALTY: Open Mic after-state keeps Practice this again, and it starts a new take', () => {
        // `practiceLoopReview` is always an element once a session completes, and passing it as
        // `slotDContent` REPLACED the default verdict instead of adding to it — taking `Practice this
        // again` with it. That is the only desktop control wired to `onStartStop`, and `MobileActionBar`
        // is hidden at `md`, so a desktop user finishing a session had no way to start another take.
        const onStartStop = vi.fn();
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                onStartStop={onStartStop}
                practiceLoopReview={<div data-testid="review-slot">the review</div>}
            />,
        );
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');

        // Both are present: the review did not evict the verdict.
        const practiceAgain = screen.getByTestId('verdict-practice-again');
        expect(practiceAgain).toBeInTheDocument();
        expect(screen.getByTestId('review-slot')).toBeInTheDocument();
        expect(screen.getByTestId('open-mic-practice-loop-review')).toBeInTheDocument();

        // And it actually starts a take rather than merely rendering.
        fireEvent.click(practiceAgain);
        expect(onStartStop).toHaveBeenCalledTimes(1);
    });

    it('objective after → no count or miss is claimed without a meaning result; retry + delivery strip stay (#18)', () => {
        // Production shape after #1423: finalization PURGES working memory, and the retained transcript
        // arrives from the server as the review authority. A fixture that leaves words in the buffer models
        // a state the app can no longer be in, and would let coverage pass by reading the wrong source.
        render(<SessionOverhaulView {...base} objectivePoints={POINTS} showAnalyticsPrompt transcriptContent="" reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }} elapsedTime={84} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('—/2');
        // §Duplication acceptance check: the coverage fraction appears EXACTLY ONCE (Slot C). The transcript
        // header must NOT repeat it as a second "n of m points covered" scoreboard.
        expect(screen.queryByText(/of 2 points covered/i)).toBeNull();
        // Nothing judged this take by meaning, so the point that was not matched is unverified, not missed.
        expect(screen.queryByTestId('focus-point-1-not-detected')).toBeNull();
        expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'unverified');
        expect(screen.getByTestId('focus-points-retry')).toBeInTheDocument();
        expect(screen.getByTestId('focus-delivery-strip')).toBeInTheDocument();
        expect(screen.queryByTestId('scrubber-legend')).toBeNull();
        expect(screen.queryByRole('button', { name: /seek/i })).toBeNull();
        expect(screen.queryByTestId('comparable-progress-notice')).toBeNull();
    });

    it('terminal coverage uses the stop-seam authority, not a weaker transcript re-score', () => {
        const reported = vi.spyOn(coverageTelemetry, 'emitCoverageEvaluation');
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={[
                    { id: 'point-1', label: POINTS[0], status: 'missing', meaningVerified: true },
                    { id: 'point-2', label: POINTS[1], status: 'covered', meaningVerified: true },
                ]}
                objectiveCoverageDetection={{ engine: 'nli', fallback: false }}
                showAnalyticsPrompt
                transcriptContent=""
                // The flattened label matcher cannot match "guarantee" here; the stop seam matched the
                // configured cue against timestamped segments and is the terminal authority.
                reviewTranscript={{ kind: 'available', text: 'I discussed the warranty terms.' }}
            />,
        );
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('1/2');
        expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'covered');
        expect(screen.queryByTestId('focus-point-1-not-detected')).toBeNull();
        // What is reported is what is shown, not the weaker word match.
        expect(reported.mock.calls.map(([input]) => input.observations.map((o) => [o.verdict, o.meaningVerified])))
            .toEqual(reported.mock.calls.map(() => [['missing', true], ['covered', true]]));
        expect(reported).toHaveBeenCalled();
        reported.mockRestore();
    });

    it('withholds terminal claims when SessionPage supplies no stop-seam result', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={null}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
            />,
        );
        expect(screen.getAllByTestId(/focus-point-\d+$/).map((row) => row.getAttribute('data-status')))
            .toEqual(['pending', 'pending']);
        expect(screen.queryByTestId('coverage-pace-count')).toBeNull();
        expect(screen.queryByText(/not detected/i)).toBeNull();
        // #1258 (PM review of c1fb43379): a null result with an available transcript is the normal window while
        // the point results are still saving — "Checking", never "unavailable" or "couldn't check".
        expect(screen.getByTestId('coverage-checking')).toHaveTextContent('Checking your points…');
        expect(screen.queryByTestId('coverage-unavailable')).toBeNull();
        expect(screen.queryByTestId('focus-points-check-unavailable')).toBeNull();
        expect(screen.getAllByText('Checking…')).toHaveLength(2);
        expect(screen.queryByTestId('clarity-vs-last-session')).toBeNull();
    });

    it('#1258: a check that ENDED without results says so — detection unavailable, and the rail says it could not check', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={null}
                objectiveCoverageFailed
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
            />,
        );
        expect(screen.getByTestId('coverage-unavailable')).toHaveTextContent(/unavailable for this take/i);
        expect(screen.queryByTestId('coverage-checking')).toBeNull();
        expect(screen.getByTestId('focus-points-check-unavailable')).toHaveTextContent('We couldn’t check your points this time.');
        expect(screen.queryByText('Checking…')).toBeNull();
        expect(screen.queryByText(/not detected/i)).toBeNull();
    });

    // Codex P2 r4111548230 (PM: VALID, CURRENT_PR) — the ENDED check is terminal even when the saved transcript cannot be
    // read (still pending, malformed, or its bounded attempts exhausted all surface as `unavailable`). Before the fix the
    // page promised "Coverage will appear…" and the rail said "Checking…" for as long as the page stayed open.
    it('CASUALTY: a check that ENDED is terminal even while the transcript read is unavailable — no promise, no endless Checking', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={null}
                objectiveCoverageFailed
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'unavailable' }}
            />,
        );
        expect(screen.getByTestId('coverage-unavailable')).toHaveTextContent(/unavailable for this take/i);
        expect(screen.queryByTestId('coverage-awaiting-transcript')).toBeNull();
        expect(screen.queryByTestId('coverage-checking')).toBeNull();
        expect(screen.getByTestId('focus-points-check-unavailable')).toHaveTextContent('We couldn’t check your points this time.');
        expect(screen.queryByText('Checking…')).toBeNull();
        expect(screen.queryByText(/not detected/i)).toBeNull();
    });

    it('CONTROL: a check that has NOT ended keeps its honest waiting states (transcript unavailable → coverage will appear; available → Checking)', () => {
        const { unmount } = render(
            <SessionOverhaulView {...base} objectivePoints={POINTS} objectiveCoverage={null} showAnalyticsPrompt transcriptContent=""
                reviewTranscript={{ kind: 'unavailable' }} />,
        );
        expect(screen.getByTestId('coverage-awaiting-transcript')).toHaveTextContent(/when your transcript is available/i);
        expect(screen.queryByTestId('coverage-unavailable')).toBeNull();
        expect(screen.queryByTestId('focus-points-check-unavailable')).toBeNull();
        unmount();
        render(
            <SessionOverhaulView {...base} objectivePoints={POINTS} objectiveCoverage={null} showAnalyticsPrompt transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }} />,
        );
        expect(screen.getByTestId('coverage-checking')).toHaveTextContent('Checking your points…');
        expect(screen.queryByTestId('coverage-unavailable')).toBeNull();
    });

    it.each(['expired', 'not_captured'] as const)(
        'CASUALTY: a terminally %s transcript renders coverage-unavailable, never the Open Mic card',
        (kind) => {
            /**
             * #1427 P1 — SHIPPED, and this is the casualty that pins it.
             *
             * `coverageTerminallyUnavailable` required `kind === 'available'`, and
             * `coverageMayBecomeAvailable` requires `kind === 'unavailable'`. For these two terminal
             * kinds BOTH were false, so slot C fell through to `undefined` and `SessionAfterState`
             * rendered the generic Open Mic progress card — a different product's summary
             * presented as this Focus Points take's result.
             *
             * The existing `available` test above could not catch it: that kind satisfied the old
             * predicate, so the one state that worked was the only one covered. Parameterised over
             * both terminal kinds because fixing one and not the other is the likeliest partial fix.
             */
            render(
                <SessionOverhaulView
                    {...base}
                    objectivePoints={POINTS}
                    /**
                     * STALE COVERAGE, NOT NULL. A save can publish `objectiveCoverageResult` and THEN
                     * fail transcript retention, so the array outlives the transcript it described.
                     * My first version passed `null` here, which is the easy half: the predicate also
                     * required `objectiveCoverage === null`, so a surviving array sent slot C to the
                     * generic Open Mic card with a fabricated "+0% fewer fillers".
                     */
                    objectiveCoverage={[
                        { briefPointId: 'fp-0', point: POINTS[0], status: 'covered' },
                        { briefPointId: 'fp-1', point: POINTS[1], status: 'missing' },
                    ] as never}
                    showAnalyticsPrompt
                    transcriptContent=""
                    reviewTranscript={{ kind }}
                />,
            );
            expect(screen.getByTestId('coverage-unavailable')).toHaveTextContent(/unavailable for this take/i);
            // #1258 G20 B3: here the check truly cannot happen, and the rail says so.
            expect(screen.getByTestId('focus-points-check-unavailable')).toHaveTextContent('We couldn’t check your points this time.');
            // The specific wrong outcome, asserted directly: the Open Mic summary must not stand in.
            expect(screen.queryByTestId('clarity-vs-last-session')).toBeNull();
            // And it must not claim coverage is still coming — this transcript is never coming back.
            expect(screen.queryByTestId('coverage-awaiting-transcript')).toBeNull();
        },
    );

    it.each(['not_captured', 'unavailable'] as const)(
        'shows the completed page its finalized Focus verdicts without a saved transcript (%s)',
        (kind) => {
            render(
                <SessionOverhaulView
                    {...base} objectivePoints={POINTS} showAnalyticsPrompt transcriptContent=""
                    reviewTranscript={{ kind }}
                    localReviewText="I will state the guarantee. This is only local."
                    objectiveCoverage={[
                        { id: 'point-1', label: POINTS[0], status: 'covered', meaningVerified: true },
                        { id: 'point-2', label: POINTS[1], status: 'missing', meaningVerified: true },
                    ]}
                    objectiveCoverageDetection={{ engine: 'nli', fallback: false }}
                />,
            );
            expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('1/2');
            expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'covered');
            expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'missing');
            expect(screen.getByTestId('local-review-transcript')).toHaveTextContent(/isn’t saved/);
            expect(screen.queryByTestId('coverage-footer')).not.toBeInTheDocument();
        },
    );

    it.each(['unsettled', 'failed', 'misaligned', 'expired'] as const)(
        'withholds the local Focus verdict when the authority is %s',
        (state) => {
            render(
                <SessionOverhaulView
                    {...base} objectivePoints={POINTS} showAnalyticsPrompt transcriptContent=""
                    reviewTranscript={{ kind: state === 'expired' ? 'expired' : 'not_captured' }}
                    localReviewText="I will name the price. This is only local."
                    objectiveCoverageFailed={state === 'failed'}
                    objectiveCoverage={state === 'unsettled' || state === 'failed' ? null : [
                        { id: 'point-1', label: state === 'misaligned' ? 'Another brief' : POINTS[0], status: 'covered' },
                        { id: 'point-2', label: POINTS[1], status: 'missing' },
                    ]}
                />,
            );
            expect(screen.queryByTestId('coverage-pace-count')).not.toBeInTheDocument();
            expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
            expect(screen.queryByText(/not detected/i)).not.toBeInTheDocument();
        },
    );

    it('keeps partial stop-seam evidence distinct from a full detection in the terminal rail', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={[
                    { id: 'point-1', label: POINTS[0], status: 'partial', meaningVerified: true },
                    { id: 'point-2', label: POINTS[1], status: 'covered', meaningVerified: true },
                ]}
                objectiveCoverageDetection={{ engine: 'nli', fallback: false }}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I mentioned price and guarantee.' }}
            />,
        );

        expect(screen.getByTestId('coverage-pace-covered')).toHaveTextContent('1');
        expect(screen.getByTestId('coverage-pace-partly')).toHaveTextContent('1 partly made');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'partial');
        expect(screen.queryByTestId('coverage-footer')).not.toBeInTheDocument();
        expect(screen.queryByText(/green marks where each point landed/i)).not.toBeInTheDocument();
        expect(screen.getByTestId('focus-point-0')).toHaveTextContent('Partly detected');
        expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'covered');
    });

    it('no keyword match, partial or full, ever claims a live status (#18)', () => {
        const partialText = ['name price', 'price', 'name the amount']
            .find((text) => deriveFocusCoverage(POINTS, text, 20).rows[0]?.status === 'partial');
        expect(partialText, 'fixture must exercise point 1 as partial').toBeDefined();

        const { rerender } = render(
            <SessionOverhaulView {...base} objectivePoints={POINTS} isListening transcriptContent={partialText!} elapsedTime={20} />,
        );
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('—/2');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');

        rerender(<SessionOverhaulView {...base} objectivePoints={POINTS} isListening transcriptContent="Unrelated rewrite" elapsedTime={21} />);
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('—/2');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');

        rerender(<SessionOverhaulView {...base} objectivePoints={POINTS} isListening transcriptContent="I will name the price now." elapsedTime={22} />);
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');

        rerender(<SessionOverhaulView {...base} objectivePoints={POINTS} isListening transcriptContent={partialText!} elapsedTime={23} />);
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
    });

    it('a direct after→during retry claims nothing yet instead of inheriting the prior take count', () => {
        const { rerender } = render(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={[
                    { id: 'point-1', label: POINTS[0], status: 'covered', meaningVerified: true },
                    { id: 'point-2', label: POINTS[1], status: 'missing', meaningVerified: true },
                ]}
                objectiveCoverageDetection={{ engine: 'nli', fallback: false }}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
            />,
        );
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('1/2');

        // Model the batched retry path: no intermediate before render.
        rerender(
            <SessionOverhaulView
                {...base}
                objectivePoints={POINTS}
                objectiveCoverage={null}
                isListening
                showAnalyticsPrompt={false}
                transcriptContent="Unrelated opening words"
                elapsedTime={2}
            />,
        );
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('—/2');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'unverified');
    });

    it('no brief (Open Mic) → no coverage/pace card / points rail; the prompt offer is present', () => {
        render(<SessionOverhaulView {...base} objectivePoints={null} />);
        expect(screen.queryByTestId('coverage-pace')).toBeNull();
        expect(screen.queryByTestId('focus-points-rail')).toBeNull();
        expect(screen.getByTestId('prompt-offer')).toBeInTheDocument();
    });

    // #1046 G6/G7 — on save the LIVE brief is cleared (isolation invariant), so the after-state must fall
    // back to the finished-brief SNAPSHOT or the whole FP review screen (coverage card, delivery strip,
    // highlights) silently reverts to the generic Open-Mic screen. This is the bug the width-regression
    // e2e caught in the real save→render flow.
    // J3 row 11: a saved Focus take whose script has no fillers showed "Fillers (/min): —" and never said why.
    it.each([
        ['no filler was written down', 84, {}, FILLER_RATE_UNAVAILABLE_REASON],
        ['the take has no saved length', null, { um: { count: 2 }, total: { count: 2 } }, RATE_LENGTH_UNAVAILABLE_REASON],
    ])('a saved Focus take says why its filler rate is missing: %s', (_name, durationSeconds, fillerCounts, reason) => {
        render(<SessionOverhaulView {...base} objectivePoints={null} completedObjectivePoints={POINTS} showAnalyticsPrompt transcriptContent=""
            reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }} elapsedTime={84}
            reviewPace={{ kind: 'saved', wpm: 127 }} reviewPauses={{ kind: 'measured', count: 3 }}
            reviewTotals={{ kind: 'saved', durationSeconds, words: 6, fillerCounts, ownWordCounts: null } as never} />);
        expect(screen.getByTestId('focus-delivery-fillers')).toHaveAttribute('data-state', 'unavailable');
        expect(screen.getByTestId('focus-delivery-signals-reason')).toHaveTextContent(reason);
    });

    it('CONTROL: a saved Focus take with every rate measured states no reason', () => {
        render(<SessionOverhaulView {...base} objectivePoints={null} completedObjectivePoints={POINTS} showAnalyticsPrompt transcriptContent=""
            reviewTranscript={{ kind: 'available', text: 'I will um name the um price now.' }} elapsedTime={84}
            reviewPace={{ kind: 'saved', wpm: 127 }} reviewPauses={{ kind: 'measured', count: 3 }}
            reviewTotals={{ kind: 'saved', durationSeconds: 60, words: 8, fillerCounts: { um: { count: 2 }, total: { count: 2 } }, ownWordCounts: null } as never} />);
        expect(screen.getByTestId('focus-delivery-fillers')).toHaveAttribute('data-value', '2.0');
        expect(screen.queryByTestId('focus-delivery-signals-reason')).toBeNull();
    });

    it('objective after via the completed SNAPSHOT (live brief cleared on save) → FP review still renders', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={null}
                completedObjectivePoints={POINTS}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
                elapsedTime={84}
            />,
        );
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        expect(screen.getByTestId('coverage-pace-count')).toHaveTextContent('—/2');
        expect(screen.getByTestId('focus-delivery-strip')).toBeInTheDocument();
        expect(screen.getByTestId('focus-points-rail')).toBeInTheDocument();
    });

    // Isolation: the snapshot must NEVER make a fresh before/during session look like Focus Points — only
    // the after-state consults it. A new Open Mic session with a lingering snapshot stays Open Mic.
    it('completed snapshot is IGNORED in before/during (fresh Open Mic stays Open Mic)', () => {
        render(<SessionOverhaulView {...base} objectivePoints={null} completedObjectivePoints={POINTS} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.queryByTestId('coverage-pace')).toBeNull();
        expect(screen.queryByTestId('focus-points-rail')).toBeNull();
        expect(screen.getByTestId('prompt-offer')).toBeInTheDocument();
    });

    // S-11 — found in a real browser: Stop can drop `isListening` one render BEFORE `isFinalizing` rises, so
    // that single render resolves to `before`. A reset there erased the take, and the after shape was either
    // empty or (previously) padded to a fake flat line.
    it('CASUALTY: the take survives the one-render `before` flash between Stop and finalizing', () => {
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
            () => ({ width: 400, height: 34, top: 0, left: 0, right: 400, bottom: 34, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
        );
        try {
            const { rerender } = render(<SessionOverhaulView {...base} isListening micLevel={0.2} elapsedTime={1} />);
            for (const [i, level] of [0.6, 0.9, 0.3, 0.7].entries()) {
                rerender(<SessionOverhaulView {...base} isListening micLevel={level} elapsedTime={2 + i} />);
            }
            // The race: not listening, not yet finalizing → resolves to `before` for exactly one render.
            rerender(<SessionOverhaulView {...base} isListening={false} micLevel={0} elapsedTime={0} />);
            rerender(<SessionOverhaulView {...base} isListening={false} isFinalizing micLevel={0} elapsedTime={0} transcriptContent="so um hello" />);
            expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
            const lines = screen.getAllByTestId('run-shape-waveform-line');
            expect(lines.length).toBeGreaterThanOrEqual(5);
            // Real levels, not a padded flat line: the loud 0.9 sample is visibly taller than the floor.
            expect(Math.max(...lines.map((l) => parseInt(l.style.height, 10)))).toBeGreaterThan(20);
        } finally {
            rect.mockRestore();
        }
    });

    // PM ruling on #1498 (S-10): the held live tip has ONE home — the THIS RUN rail. It was rendered in slot B
    // as well, so the user read identical advice twice.
    it('CASUALTY: during Open Mic the live tip appears exactly once, in the THIS RUN rail, never in slot B', () => {
        const fillerData = { um: { count: 4 }, total: { count: 4 } } as unknown as FillerCounts;
        render(
            <SessionOverhaulView
                {...base}
                isListening
                elapsedTime={30}
                transcriptContent="um so um we um think um the plan works"
                fillerData={fillerData}
                metricsFillerCount={4}
            />,
        );
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
        const railTip = screen.getByTestId('this-run-tip');
        expect(railTip.textContent?.trim().length).toBeGreaterThan(0);
        expect(screen.getByTestId('session-slot-b').textContent).not.toContain(railTip.textContent!.trim());
        expect(screen.queryByTestId('live-tip')).toBeNull();
    });

    // #1498 P2 — during post-Stop finalization a new start is gated. The returned mic took the press anyway:
    // it looked actionable, emitted a choice, and was then silently swallowed by the lifecycle gate.
    it('CASUALTY: the returned mic is disabled exactly when the start gate blocks a new recording', () => {
        const onStartStop = vi.fn();
        render(
            <SessionOverhaulView
                {...base}
                onStartStop={onStartStop}
                isFinalizing
                isButtonDisabled
                showAnalyticsPrompt={false}
                transcriptContent=""
                elapsedTime={0}
                scoringElapsedSeconds={60}
            />,
        );
        const mic = screen.getByTestId('run-shape-mic');
        expect(mic).toBeDisabled();
        fireEvent.click(mic);
        expect(onStartStop).not.toHaveBeenCalled();
    });

    // #1256 P1 — the snapshot-only after-state scores the FINISHED take, whose duration lives in
    // `scoringElapsedSeconds`. The live `elapsedTime` normalizes to 0 once idle, so without this the
    // "<duration> actual" pace line (and per-point timing) rendered 0:00.
    it('after-state shows the recorded duration from scoringElapsedSeconds (not the reset live timer)', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={null}
                completedObjectivePoints={POINTS}
                completedObjectivePaceGuideSecPerPoint={60}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
                elapsedTime={0}
                scoringElapsedSeconds={84}
            />,
        );
        // The after-state pace card reports "<duration> actual" — must reflect the finished 1:24 take.
        expect(screen.getByTestId('coverage-pace-projection')).toHaveTextContent('1:24 actual');
    });

    // Contrast/regression guard: with no scoring duration it falls back to the live timer, and a reset
    // live timer (0) is exactly the 0:00 defect — proving `scoringElapsedSeconds` is the fix lever.
    it('after-state duration falls back to the live timer without scoringElapsedSeconds (0:00 guard)', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={null}
                completedObjectivePoints={POINTS}
                completedObjectivePaceGuideSecPerPoint={60}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
                elapsedTime={0}
            />,
        );
        expect(screen.getByTestId('coverage-pace-projection')).toHaveTextContent('0:00 actual');
    });

    it('NC (2026-12-23): a confirmed Focus Points save with no saved duration states no actual time or pace', () => {
        render(
            <SessionOverhaulView
                {...base}
                objectivePoints={null}
                completedObjectivePoints={POINTS}
                completedObjectivePaceGuideSecPerPoint={60}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
                elapsedTime={0}
                scoringElapsedSeconds={90}
                reviewTotals={{ kind: 'unavailable' }}
            />,
        );
        expect(screen.getByTestId('coverage-pace-projection')).toHaveTextContent('— actual');
        expect(screen.getByTestId('coverage-pace')).not.toHaveTextContent('1:30');
    });

    // S-11/S-13 P1 — the Open Mic after-state reads the FINISHED take's duration too. The live `elapsedTime`
    // is 0 by now, so deriving from it showed `00:00` and silently omitted pace and fillers/min.
    it('CASUALTY: Open Mic after-state duration, pace and fillers/min come from the finished take', () => {
        spoke(120);
        const words = Array.from({ length: 240 }, (_, i) => (i % 40 === 0 ? 'um' : 'word')).join(' ');
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent={words}
                reviewTranscript={{ kind: 'available', text: words }}
                finalizedFillerData={{ um: { count: 6 }, total: { count: 6 } } as unknown as FillerCounts}
                elapsedTime={0}
                scoringElapsedSeconds={120}
            />,
        );
        expect(screen.getByTestId('run-shape-duration')).toHaveTextContent('02:00');
        // 240 words over two minutes: a stated rate, not an omitted row.
        expect(screen.getByTestId('this-run-card-pace')).toHaveTextContent('120');
        // #1258 R2-2: the value is the bare count; the per-minute rate is no longer printed beside it.
        expect(screen.getByTestId('this-run-card-fillers').textContent).toBe('6');
    });

    it('after Stop, shows a repeated number exactly as it was saved', () => {
        const saved = 'My code is 7, 7, 7, 7, 7, 7, 7, 7.';
        render(
            <SessionOverhaulView {...base} showAnalyticsPrompt transcriptContent={saved}
                reviewTranscript={{ kind: 'available', text: saved }} elapsedTime={0} scoringElapsedSeconds={20} />,
        );
        expect(screen.getByTestId('session-shell')).toHaveTextContent(saved);
    });

    it('CASUALTY: during finalizing (no snapshot, no retained transcript) words and pace are withheld, never "0"', () => {
        render(
            <SessionOverhaulView
                {...base}
                isFinalizing
                showAnalyticsPrompt={false}
                transcriptContent=""
                elapsedTime={0}
                scoringElapsedSeconds={90}
            />,
        );
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        expect(screen.queryByTestId('this-run-card-words')).toBeNull();
        expect(screen.queryByTestId('this-run-card-pace')).toBeNull();
        // No surface — card, header meta, stats strip or filler breakdown — prints a count derived from nothing.
        expect(document.body.textContent ?? '').not.toMatch(/\b0 words\b/);
    });

    it('CONTROL: once the finalized snapshot lands, the real word count shows', () => {
        spoke(90);
        render(
            <SessionOverhaulView
                {...base}
                isFinalizing
                showAnalyticsPrompt={false}
                transcriptContent=""
                finalizedWordCount={180}
                elapsedTime={0}
                scoringElapsedSeconds={90}
            />,
        );
        expect(screen.getByTestId('this-run-card-words')).toHaveTextContent('180');
        expect(screen.getByTestId('this-run-card-pace')).toHaveTextContent('120');
    });

    // PO real-voice take 2026-12-23 (#8, A6): one take showed 66 wpm in the evidence block and 67 in This run, because
    // This run recomputed pace from the page timer. 40 words over 35.8 s recomputes to 67; the saved value is 66.4.
    it('CASUALTY (#8): after a confirmed save, This run shows the SAVED pace, not a timer recomputation', () => {
        const words = Array.from({ length: 40 }, () => 'word').join(' ');
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent={words}
                reviewTranscript={{ kind: 'available', text: words }}
                finalizedWordCount={40}
                elapsedTime={0}
                scoringElapsedSeconds={35.8}
                reviewPace={{ kind: 'saved', wpm: 66 }}
            />,
        );
        expect(screen.getByTestId('this-run-card-pace')).toHaveTextContent('66');
        expect(screen.getByTestId('this-run-card-pace')).not.toHaveTextContent('67');
    });

    // PO real-voice take 2026-12-23 (#2, #17): the review said 135 words while the saved take said 121.
    it('CASUALTY (#2/#17): a confirmed take shows its SAVED words and SAVED duration', () => {
        const words = Array.from({ length: 135 }, () => 'word').join(' ');
        const shared = {
            ...base, showAnalyticsPrompt: true, transcriptContent: words, reviewTranscript: { kind: 'available' as const, text: words },
            finalizedWordCount: 135, finalizedFillerData: { um: { count: 3, color: '' }, total: { count: 3, color: '' } },
            elapsedTime: 0, scoringElapsedSeconds: 90,
        };
        const { unmount } = render(<SessionOverhaulView {...shared} reviewTotals={{ kind: 'saved', words: 121, durationSeconds: 60, fillerCounts: { um: { count: 2, color: '' }, total: { count: 2, color: '' } } }} />);
        expect(screen.getByTestId('this-run-card-words')).toHaveTextContent('121');
        expect(screen.queryByText(/135 words/)).toBeNull();
        expect(screen.getByTestId('this-run-card-fillers').textContent).toBe('2');
        expect(screen.getAllByText(/01:00/).length).toBeGreaterThan(0);
        unmount();
        // CONTROL: a live/unsaved take keeps its own finalized count and duration.
        render(<SessionOverhaulView {...shared} reviewTotals={{ kind: 'live' }} />);
        expect(screen.getByTestId('this-run-card-words')).toHaveTextContent('135');
        expect(screen.getAllByText(/01:30/).length).toBeGreaterThan(0);
    });

    it('NC (2026-12-23): a confirmed save with no saved numbers says so, and shows none of the page values', () => {
        const words = Array.from({ length: 135 }, () => 'word').join(' ');
        const { container } = render(
            <SessionOverhaulView
                {...base} showAnalyticsPrompt transcriptContent={words} reviewTranscript={{ kind: 'available', text: words }}
                finalizedWordCount={135} finalizedFillerData={{ um: { count: 3, color: '' }, total: { count: 3, color: '' } }}
                elapsedTime={0} scoringElapsedSeconds={90} reviewPace={{ kind: 'unavailable' }} reviewTotals={{ kind: 'unavailable' }}
            />,
        );
        for (const id of ['fillers', 'pace', 'words']) {
            expect(screen.queryByTestId(`this-run-card-${id}`)).toBeNull();
            expect(screen.getByTestId(`this-run-card-${id}-unavailable`).textContent).toBe('—');
        }
        expect(screen.getByTestId('this-run-card-numbers-reason')).toHaveTextContent("This take's saved numbers aren't available, so they aren't shown.");
        expect(screen.queryByTestId('this-run-card-pace-reason')).toBeNull(); // one reason, not two
        expect(screen.getByTestId('run-shape-duration').textContent).toBe('—');
        expect(container.textContent).not.toMatch(/135 words|3 fillers|01:30/);
    });

    it('CONTROL (#8): a genuinely live/unsaved take still computes pace, from the speech in it', () => {
        spoke(35.8);
        const words = Array.from({ length: 40 }, () => 'word').join(' ');
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent={words}
                reviewTranscript={{ kind: 'available', text: words }}
                finalizedWordCount={40}
                elapsedTime={0}
                scoringElapsedSeconds={35.8}
                reviewPace={{ kind: 'live' }}
            />,
        );
        expect(screen.getByTestId('this-run-card-pace')).toHaveTextContent('67');
        expect(screen.queryByTestId('this-run-card-pace-reason')).toBeNull();
    });

    it('NC (#8): a confirmed save with no owned snapshot or same-take row shows no pace, never the timer value', () => {
        const words = Array.from({ length: 40 }, () => 'word').join(' ');
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent={words}
                reviewTranscript={{ kind: 'available', text: words }}
                finalizedWordCount={40}
                elapsedTime={0}
                scoringElapsedSeconds={35.8}
                reviewPace={{ kind: 'unavailable' }}
            />,
        );
        expect(screen.queryByTestId('this-run-card-pace')).toBeNull();
        // A5: not silently omitted — a visible "—" with its reason, and never the timer's 67.
        expect(screen.getByTestId('this-run-card-pace-unavailable')).toHaveTextContent('—');
        expect(screen.getByTestId('this-run-card-pace-reason')).toHaveTextContent("Pace wasn't saved with this take");
        expect(screen.getByTestId('this-run-card').textContent).not.toMatch(/\b67\b/);
        expect(screen.getByTestId('this-run-card-words')).toHaveTextContent('40');
    });

    it('CONTROL: with no finished duration the rates are omitted, never shown as a fabricated zero', () => {
        render(
            <SessionOverhaulView
                {...base}
                showAnalyticsPrompt
                transcriptContent="so um hello"
                reviewTranscript={{ kind: 'available', text: 'so um hello' }}
                finalizedFillerData={{ um: { count: 1 }, total: { count: 1 } } as unknown as FillerCounts}
                elapsedTime={0}
            />,
        );
        expect(screen.queryByTestId('this-run-card-pace')).toBeNull();
        expect(screen.getByTestId('this-run-card-fillers')).not.toHaveTextContent('/min');
    });

    // #1256 P1 — "Retry these points" must route to the rebinding onRetryPoints handler, never the generic
    // onStartStop (which starts an Open Mic take because the live brief was cleared on save).
    it('Retry these points invokes onRetryPoints (rebind), not onStartStop', () => {
        const onRetryPoints = vi.fn();
        const onStartStop = vi.fn();
        render(
            <SessionOverhaulView
                {...base}
                onStartStop={onStartStop}
                onRetryPoints={onRetryPoints}
                objectivePoints={null}
                completedObjectivePoints={POINTS}
                showAnalyticsPrompt
                transcriptContent=""
                reviewTranscript={{ kind: 'available', text: 'I will name the price now.' }}
                elapsedTime={0}
                scoringElapsedSeconds={84}
            />,
        );
        fireEvent.click(screen.getByTestId('focus-points-retry'));
        expect(onRetryPoints).toHaveBeenCalledTimes(1);
        expect(onStartStop).not.toHaveBeenCalled();
    });
});

// #1264 — optional Open Mic Practice Focus. The chooser lives in the before-state coaching slot (Open Mic
// only), the chosen intention shows as a non-scoring reminder while recording, and it never appears on a
// Focus Points session (which owns slot D with its rail).
describe('SessionOverhaulView — practice-focus chips removed (S-4)', () => {
    it('CASUALTY: Open Mic before offers no focus chooser, even when a handler is wired', () => {
        render(<SessionOverhaulView {...base} onSelectFocus={vi.fn()} practiceFocus={null} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.queryByTestId('practice-focus-chooser')).toBeNull();
        expect(screen.queryByText(/practice focus/i)).toBeNull();
    });

    it('CASUALTY: Open Mic during shows no focus reminder, even when a focus is set', () => {
        render(<SessionOverhaulView {...base} isListening transcriptContent="so hello there" elapsedTime={30} practiceFocus="steady_pace" />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'during');
        expect(screen.queryByTestId('practice-focus-reminder')).toBeNull();
    });

    it('Focus Points before → no focus chooser either', () => {
        render(<SessionOverhaulView {...base} objectivePoints={['Name the price']} onSelectFocus={vi.fn()} />);
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'before');
        expect(screen.queryByTestId('practice-focus-chooser')).toBeNull();
        expect(screen.getByTestId('focus-points-rail')).toBeInTheDocument();
    });

    // The page's transcript already ends with the live draft. Adding the draft again showed the first sentence twice.
    it.each<[string, { objectivePoints?: string[] }]>([['Open Mic', {}], ['Focus Points', { objectivePoints: ['Name the price'] }]])('%s: the live draft shows once, as a draft', (_name, extra) => {
        const { rerender } = render(<SessionOverhaulView {...base} {...extra} isListening elapsedTime={5} transcriptContent="Good morning everyone." interimTranscript="Good morning everyone." />);
        expect(screen.getByTestId('live-transcript').textContent?.trim()).toBe('Good morning everyone.');
        expect(screen.getAllByTestId('live-interim').map((el) => el.textContent).join(' ')).toBe('Good morning everyone.');
        rerender(<SessionOverhaulView {...base} {...extra} isListening elapsedTime={9} transcriptContent="Good morning everyone. Our main goal" interimTranscript="Our main goal" />);
        expect(screen.getByTestId('live-transcript').textContent?.trim()).toBe('Good morning everyone. Our main goal');
        expect(screen.getAllByTestId('live-interim').map((el) => el.textContent).join(' ')).toBe('Our main goal');
    });

    // #1429 (Retry starts fresh; a lit tick never regresses) moved to SessionOverhaulView.liveMeaning.test.tsx: since #18 only the
    // meaning model lights a point, so that is where a lit point can be carried over or lost.
});
