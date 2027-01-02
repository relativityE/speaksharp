import { render, screen, fireEvent } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { SessionOverhaulView, type SessionOverhaulViewProps } from '../SessionOverhaulView';
import type { SttStatus } from '@/types/transcription';
import type { FillerCounts } from '@/utils/fillerWordUtils';

// #1472 (PO Production takes on 576c4712, #1399 D5) — a zero the product cannot verify must never be presented as a
// verified clean result.
//
// The saved v2 take reported `filler_measurement.completeness = unobservable` (a substantive finalized transcript with
// NO filler tokens: a fluent speaker and a decoder that dropped disfluencies look identical), yet the completed page
// said "No filler words detected this session." and the Focus Points delivery strip says "clean delivery" for any
// zero. The v4 take showed the other half: live recognition caught one filler that the final decode omitted, and the
// observed count must stay truthful (#1417 directive).
//
// Ported from the #1472 branch (b74dbf948) for the bounded increment (Browser PM 6101465442): completeness is derived
// in memory from the retained word count + validated snapshot. These tests assert OUTCOMES on the real after-state view, not a component API, so they hold for whichever contract
// shape is accepted. Content-free: synthetic transcripts only.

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

/** A substantive, filler-free finalized transcript (no um/uh/ah and no discourse markers). */
const FLUENT = Array.from({ length: 6 }, () =>
    'The quarterly plan names three priorities and every owner agreed to report progress each Tuesday morning.',
).join(' ');
const FLUENT_WORDS = FLUENT.split(/\s+/).filter(Boolean).length;
const POINTS = ['Name the price', 'State the guarantee'];

const openMicAfter = (overrides: Partial<SessionOverhaulViewProps>) => render(
    <SessionOverhaulView
        {...base}
        showAnalyticsPrompt
        reviewTranscript={{ kind: 'available', text: FLUENT }}
        finalizedWordCount={FLUENT_WORDS}
        {...overrides}
    />,
);

const focusAfter = (overrides: Partial<SessionOverhaulViewProps>) => render(
    <SessionOverhaulView
        {...base}
        objectivePoints={POINTS}
        showAnalyticsPrompt
        reviewTranscript={{ kind: 'available', text: `I will name the price now. ${FLUENT}` }}
        finalizedWordCount={FLUENT_WORDS + 6}
        elapsedTime={84}
        {...overrides}
    />,
);

// A4 (PO 2026-12-23): the unmeasured-filler reason reads "couldn't be confirmed"; either wording states non-verification.
const NOT_VERIFIED = /(could ?n[o'\u2019]?t|can ?n[o'\u2019]?t|unable to|not able to) (be )?(verif|confirm)/i;

describe('#1472 — unverifiable filler evidence is never shown as a clean result', () => {
    it('U1 CASUALTY: Open Mic — a substantive fluent transcript with a zero snapshot does not claim "no filler words detected"', () => {
        openMicAfter({ finalizedFillerData: {} as unknown as FillerCounts });
        expect(screen.getByTestId('session-shell')).toHaveAttribute('data-session-state', 'after');
        expect(screen.queryByText(/no filler words detected/i)).toBeNull();
        expect(screen.getByText(NOT_VERIFIED)).toBeInTheDocument();
    });

    it('U2 CASUALTY: Focus Points — a zero snapshot over a fluent transcript does not claim "clean delivery"', () => {
        focusAfter({ finalizedFillerData: {} as unknown as FillerCounts });
        expect(screen.getByTestId('focus-delivery-strip')).toBeInTheDocument();
        expect(screen.queryByText(/clean delivery/i)).toBeNull();
        expect(screen.getByTestId('focus-delivery-strip')).toHaveTextContent(NOT_VERIFIED);
    });

    it('U3 CASUALTY: Focus Points — an UNAVAILABLE filler snapshot is not turned into "no fillers — clean delivery"', () => {
        focusAfter({ finalizedFillerData: null });
        expect(screen.getByTestId('focus-delivery-strip')).toBeInTheDocument();
        expect(screen.queryByText(/clean delivery/i)).toBeNull();
        expect(screen.queryByText(/no fillers this run/i)).toBeNull();
    });

    it('U4 CASUALTY: the Focus Points delivery detail does not reintroduce "no filler words detected" for the same zero', () => {
        focusAfter({ finalizedFillerData: {} as unknown as FillerCounts });
        fireEvent.click(screen.getByTestId('focus-delivery-detail-toggle'));
        expect(screen.queryByText(/no filler words detected/i)).toBeNull();
    });

    it('U5 CASUALTY (Browser PM 6101465442): no transcribed words is NO SPEECH, distinct from an unverifiable zero', () => {
        openMicAfter({ finalizedFillerData: {} as unknown as FillerCounts, finalizedWordCount: 0, reviewTranscript: { kind: 'available', text: '' } });
        expect(screen.queryByText(/no filler words detected/i)).toBeNull();
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveAttribute('data-evidence', 'no_speech');
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveTextContent(/no speech was transcribed/i);
    });

    it('U6 CASUALTY: the Open Mic THIS RUN card and stats line make no "0 fillers" claim for an unverifiable zero', () => {
        openMicAfter({ finalizedFillerData: {} as unknown as FillerCounts });
        expect(screen.queryByTestId('this-run-card-fillers')).toBeNull();
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveAttribute('data-evidence', 'unobservable');
        expect(screen.queryByText(/\b0 fillers\b/)).toBeNull();
    });

    it('U7 CASUALTY: an unknown word count with a zero snapshot is withheld, never a zero claim', () => {
        openMicAfter({ finalizedFillerData: {} as unknown as FillerCounts, finalizedWordCount: null, reviewTranscript: { kind: 'loading' } as never });
        expect(screen.queryByText(/no filler words detected/i)).toBeNull();
        expect(screen.queryByText(/\b0 fillers\b/)).toBeNull();
    });

    it('CONTROL (inconsistent inputs, Browser PM 6102096434): a positive count with zero words stays OBSERVED, not no-speech', () => {
        openMicAfter({ finalizedFillerData: { um: { count: 2 }, total: { count: 2 } } as unknown as FillerCounts, finalizedWordCount: 0, reviewTranscript: { kind: 'available', text: '' } });
        expect(screen.queryByTestId('filler-breakdown-empty')).toBeNull();
        expect(screen.getByTestId('filler-breakdown-count')).toHaveTextContent('×2');
    });

    it('PARITY (Browser PM 6102458581): the LIVE review of a discourse-only take withholds the zero, as the saved review does', () => {
        openMicAfter({ finalizedFillerData: { like: { count: 2 }, total: { count: 2 } } as unknown as FillerCounts });
        expect(screen.queryByText(/no filler words detected/i)).toBeNull();
        expect(screen.queryByTestId('this-run-card-fillers')).toBeNull();
    });

    it('CONTROL (#1417 v4 shape): a filler observed live but absent from the final transcript keeps its truthful count', () => {
        openMicAfter({ finalizedFillerData: { um: { count: 1 }, total: { count: 1 } } as unknown as FillerCounts });
        const words = screen.getAllByTestId('filler-breakdown-word').map((w) => w.getAttribute('data-word'));
        expect(words).toEqual(['um']);
        expect(screen.getByTestId('filler-breakdown-count')).toHaveTextContent('×1');
        expect(screen.getByTestId('after-stats')).toHaveTextContent(/^1 filler\b(?!s)/);
    });

    it('CONTROL: observed nonzero counts in Focus Points keep the existing count line', () => {
        focusAfter({ finalizedFillerData: { uh: { count: 3 }, total: { count: 3 } } as unknown as FillerCounts });
        expect(screen.getByTestId('focus-delivery-strip')).toHaveTextContent(/3 fillers/);
        expect(screen.queryByText(/clean delivery/i)).toBeNull();
    });

    it('U15: only a finished meaning check lets the line say a point may have slipped', () => {
        const fillers = { finalizedFillerData: { uh: { count: 3 }, total: { count: 3 } } as unknown as FillerCounts };
        const result = (meaningVerified: boolean) => POINTS.map((label, i) => ({ id: `p${i}`, label, status: i === 0 ? 'covered' as const : 'missing' as const, meaningVerified }));
        const { unmount } = focusAfter({ ...fillers, objectiveCoverage: result(false), objectiveCoverageDetection: { engine: 'keyword', fallback: true } });
        expect(screen.getByTestId('focus-delivery-strip')).toHaveTextContent('Also worth noting: 3 fillers.');
        expect(screen.getByTestId('focus-delivery-strip')).not.toHaveTextContent(/slipped/);
        unmount();
        focusAfter({ ...fillers, objectiveCoverage: result(true), objectiveCoverageDetection: { engine: 'nli', fallback: false } });
        expect(screen.getByTestId('focus-delivery-strip')).toHaveTextContent('3 fillers — some may mark where a point slipped.');
    });
});

describe('between Stop and the finished count (local walk, 2026-12-25)', () => {
    const settling = { kind: 'unavailable' } as unknown as NonNullable<SessionOverhaulViewProps['reviewTranscript']>;
    it.each([
        ['the transcript is still being finished', { isFinalizing: true, showAnalyticsPrompt: false }],
        ['the saved transcript is still loading', { reviewTranscript: settling, reviewStillSettling: true }],
    ])('says it is counting while %s, never that fillers could not be measured', (_name, during) => {
        openMicAfter({ finalizedWordCount: null, ...during });
        expect(screen.getByTestId('run-shape-legend')).toHaveTextContent('Counting fillers\u2026');
        expect(document.body).not.toHaveTextContent(/could not be measured|Filler detection unavailable/);
    });
    const view = (over: Partial<SessionOverhaulViewProps>) => <SessionOverhaulView {...base} showAnalyticsPrompt finalizedWordCount={null} reviewTranscript={settling} {...over} />;
    it.each([
        ['the count, when it arrives', { reviewTranscript: { kind: 'available', text: 'um one two three four' }, finalizedWordCount: 5, finalizedFillerData: { um: { count: 1 }, total: { count: 1 } } }, /1 filler/, /could not be measured|Filler detection unavailable/],
        ['"unavailable", when it fails', {}, /could not be measured|Filler detection unavailable/, /\d fillers?\b/],
    ])('goes from counting to %s', (_name, after, shown, notShown) => {
        const { rerender } = render(view({ reviewStillSettling: true }));
        expect(document.body).toHaveTextContent('Counting fillers');
        rerender(view({ reviewStillSettling: false, ...after } as Partial<SessionOverhaulViewProps>));
        expect(document.body).toHaveTextContent(shown);
        expect(document.body).not.toHaveTextContent(notShown);
        expect(document.body).not.toHaveTextContent('Counting fillers');
    });
    it('still says so once the take has settled without a count', () => {
        openMicAfter({ reviewTranscript: settling, finalizedWordCount: null, reviewStillSettling: false });
        expect(document.body).toHaveTextContent(/could not be measured|Filler detection unavailable/);
        expect(document.body).not.toHaveTextContent('Counting fillers');
    });
});
