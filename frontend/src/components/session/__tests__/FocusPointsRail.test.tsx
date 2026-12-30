import { render, screen } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { FocusPointsRail } from '../FocusPointsRail';
import type { FocusCoverageRow } from '@/utils/focusCoverage';

const rows: FocusCoverageRow[] = [
    { label: 'a', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
    { label: 'b', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
    { label: 'c', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
];

// #1046 G6/G7 — the topic is a header above the points (never a point), and the card is "Points to cover".
describe('FocusPointsRail — topic line + rename (#1046 G6/G7)', () => {
    it('F-5: the eyebrow sits above the topic, the topic is the largest text, and no caption follows it', () => {
        render(<FocusPointsRail rows={rows} topic="Micro-Decisions" sessionState="before" />);
        const topic = screen.getByTestId('focus-points-topic');
        expect(topic).toHaveTextContent(/^Micro-Decisions$/);
        // The old `Your topic` caption rendered BENEATH its value, so the topic read as the first list item.
        expect(screen.queryByText(/your topic/i)).toBeNull();
        const eyebrow = screen.getByText('Points to cover');
        expect(eyebrow.compareDocumentPosition(topic) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(topic.querySelector('div')!.className).toContain('text-[20px]');
        // The topic is NOT one of the numbered points — the list still has exactly the 3 real points.
        expect(screen.getAllByTestId(/^focus-point-\d+$/)).toHaveLength(3);
        expect(screen.getByText('a')).toBeInTheDocument();
        expect(screen.getByText('c')).toBeInTheDocument();
    });

    // #1254: the after-state title is now "What we detected". The old wording asserted what the SPEAKER
    // covered; the engine is a conservative keyword matcher and can only report what it detected.
    it('names the task, not ownership: "Points to cover" (before/during), "What we detected" (after)', () => {
        const { rerender } = render(<FocusPointsRail rows={rows} topic="T" sessionState="before" />);
        expect(screen.getByText('Points to cover')).toBeInTheDocument();
        expect(screen.queryByText('Your points')).not.toBeInTheDocument();
        rerender(<FocusPointsRail rows={rows} topic="T" sessionState="during" nextIndex={0} detection={{ engine: 'nli' }} />);
        expect(screen.getByText('Points to cover')).toBeInTheDocument();
        rerender(<FocusPointsRail rows={rows} topic="T" sessionState="after" detection={{ engine: 'nli' }} />);
        expect(screen.getByText('What we detected')).toBeInTheDocument();
    });

    it('after: a missed point states the real cause (last-covered timestamp) then the forward move — no fabricated waste', () => {
        const afterRows: FocusCoverageRow[] = [
            { label: 'What is it?', status: 'covered', covered: true, meaningVerified: true, coveredAtSec: 21, quote: 'the small calls' },
            { label: 'Effects', status: 'covered', covered: true, meaningVerified: true, coveredAtSec: 64, quote: 'ten boring ones' },
            { label: 'One habit', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
        ];
        render(<FocusPointsRail rows={afterRows} topic="Micro-Decisions" sessionState="after" detection={{ engine: 'nli' }} />);
        const missed = screen.getByTestId('focus-point-2-not-detected');
        expect(missed).toHaveTextContent(/^Not detected in the transcript$/);
        // Honest: no "waste"/"behind"/"seconds off-point" phrasing.
        for (const b of ['wasted', 'behind', 'off-point', 'seconds off']) expect(missed.textContent!.toLowerCase()).not.toContain(b);
    });

    it('omits the topic block entirely when no topic is set (blank or null)', () => {
        const { rerender } = render(<FocusPointsRail rows={rows} topic={null} sessionState="before" />);
        expect(screen.queryByTestId('focus-points-topic')).not.toBeInTheDocument();
        rerender(<FocusPointsRail rows={rows} topic="   " sessionState="before" />);
        expect(screen.queryByTestId('focus-points-topic')).not.toBeInTheDocument();
        // The points still render — a missing topic never hides the list.
        expect(screen.getAllByTestId(/^focus-point-\d+$/)).toHaveLength(3);
    });

    it('offers an honest retry without claiming every point was undetected', () => {
        const mixed: FocusCoverageRow[] = [
            { label: 'Detected', status: 'covered', covered: true, meaningVerified: true, coveredAtSec: 10, quote: null },
            { label: 'Not detected', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
        ];
        render(<FocusPointsRail rows={mixed} sessionState="after" onRetry={() => {}} />);
        expect(screen.getByTestId('focus-points-retry')).toHaveTextContent('Retry this set');
        expect(screen.getByTestId('focus-points-retry')).toHaveAccessibleDescription('Starts another recording with the same points when ready.');
        expect(screen.getByTestId('focus-points-retry')).not.toHaveTextContent('2 points');
    });

    it('renders a terminal partial match as partly detected while keeping it in the detected count', () => {
        const partial: FocusCoverageRow[] = [
            { label: 'State the guarantee', status: 'partial', covered: true, meaningVerified: true, coveredAtSec: null, quote: null },
        ];
        render(<FocusPointsRail rows={partial} sessionState="after" detection={{ engine: 'nli' }} />);

        const row = screen.getByTestId('focus-point-0');
        expect(row).toHaveAttribute('data-status', 'partial');
        expect(row).toHaveTextContent('Partly detected');
        expect(row.querySelector('p')).not.toHaveClass('line-through');
        expect(screen.queryByTestId('focus-point-0-not-detected')).toBeNull();
    });

    it('renders timestamped partial evidence as partial rather than a green full detection', () => {
        render(<FocusPointsRail rows={[
            { label: 'State the guarantee', status: 'partial', covered: true, meaningVerified: true, coveredAtSec: 12, quote: 'guarantee' },
        ]} sessionState="during" detection={{ engine: 'nli' }} />);

        const evidence = screen.getByTestId('focus-point-0-covered-at');
        // Pre-enable gate (PM review): a partial point's time is when SOME evidence was heard, not when the point landed,
        // and the saved evidence cannot tell a reliable anchor from a weak match, so no time is shown for partial.
        expect(evidence).toHaveTextContent('Partly detected');
        expect(evidence).not.toHaveTextContent(/0:12/);
        expect(evidence).toHaveClass('text-signature-text');
        expect(evidence).not.toHaveTextContent(/^Detected at/);
    });
});

/**
 * #1429 E — the rail is what the user reads back. Every point they entered must be there, in the
 * order they entered it, with its own coverage. Rendering a subset, or reordering covered points
 * ahead of undetected ones, tells the user a different story than the one they set up.
 */
describe('FocusPointsRail — every configured point renders in the configured order', () => {
    const SEVEN: FocusCoverageRow[] = [
        'Name the price',
        'State the guarantee',
        'Cover the timeline',
        'Explain the onboarding',
        'Mention the support team',
        'Describe the migration plan',
        'Confirm the renewal terms',
    ].map((label, index) => ({
        label,
        status: index % 2 === 0 ? 'covered' : 'missing',
        covered: index % 2 === 0,
        meaningVerified: true, coveredAtSec: index % 2 === 0 ? index * 10 : null,
        quote: index % 2 === 0 ? `quote for ${label}` : null,
    }));

    const renderedLabels = (): string[] =>
        screen.getAllByTestId(/^focus-point-\d+$/).map((row) => row.textContent ?? '');

    it.each(['before', 'during', 'after'] as const)('renders all seven, in order, in the %s state', (sessionState) => {
        render(<FocusPointsRail rows={SEVEN} topic="Sales or product pitch" sessionState={sessionState} />);

        expect(screen.getAllByTestId(/^focus-point-\d+$/)).toHaveLength(7);
        SEVEN.forEach((row, index) => {
            expect(renderedLabels()[index]).toContain(row.label);
        });
    });

    it('CASUALTY: a covered point is not promoted above an undetected one', () => {
        render(<FocusPointsRail rows={SEVEN} topic={null} sessionState="after" detection={{ engine: 'nli' }} />);

        const statuses = screen.getAllByTestId(/^focus-point-\d+$/).map((row) => row.getAttribute('data-status'));
        expect(statuses).toEqual(['covered', 'missing', 'covered', 'missing', 'covered', 'missing', 'covered']);
    });

    it('the completed snapshot keeps each point WITH its own coverage, not a shared verdict', () => {
        render(<FocusPointsRail rows={SEVEN} topic={null} sessionState="after" detection={{ engine: 'nli' }} />);

        // Detected rows carry their own timestamp; undetected rows carry none and claim none.
        expect(screen.getByTestId('focus-point-0-covered-at')).toBeInTheDocument();
        expect(screen.queryByTestId('focus-point-1-covered-at')).toBeNull();
        expect(screen.getByTestId('focus-point-1-not-detected')).toBeInTheDocument();
        expect(screen.queryByTestId('focus-point-0-not-detected')).toBeNull();
    });
});

/**
 * #1467 — the detector's limit is stated to the USER, not only to engineers.
 *
 * The conservative-keyword-matcher caveat is documented four times in the codebase, every one of them a
 * code comment. A speaker who covered a point in different words saw "Not detected" with nothing to tell
 * them the limitation was the matcher's rather than their delivery. This casualty fails if that sentence
 * disappears, and if it ever appears before a verdict exists.
 */
describe('FocusPointsRail — the matcher limit is explained on the completed verdict (#1467)', () => {
    const NOTE = 'focus-points-detection-note';

    it('CASUALTY: states the limit when a verdict is presented, and never before one exists', () => {
        const { rerender } = render(<FocusPointsRail rows={rows} topic="T" sessionState="before" />);
        expect(screen.queryByTestId(NOTE), 'no verdict yet, so nothing to qualify').not.toBeInTheDocument();

        rerender(<FocusPointsRail rows={rows} topic="T" sessionState="during" nextIndex={0} detection={{ engine: 'nli' }} />);
        expect(screen.queryByTestId(NOTE), 'mid-take is not a verdict either').not.toBeInTheDocument();

        rerender(<FocusPointsRail rows={rows} topic="T" sessionState="after" detection={{ engine: 'keyword' }} />);
        const note = screen.getByTestId(NOTE);
        // The claim is about the DETECTOR, never about the speaker: it says we may not spot it, not that
        // they failed to say it. That distinction is the whole point of the sentence.
        expect(note).toHaveTextContent('We look for your point’s words in what you said.');
        expect(note).toHaveTextContent('If you covered it differently, we may not spot it.');
    });

    it('CASUALTY: a pending verdict is not a verdict — the note stays hidden', () => {
        // `coveragePending` means the coverage result has not settled. Explaining a verdict that is not yet
        // presented would attach the caveat to a result the user cannot see.
        render(<FocusPointsRail rows={rows} topic="T" sessionState="after" coveragePending />);
        expect(screen.queryByTestId(NOTE)).not.toBeInTheDocument();
    });
});

// #1258 RWT (PO/PM 2026-09-25): yellow = partly detected, green = detected during speech, red = a FINAL "Not detected"
// after Stop, grey = not heard yet — each explained by a visible legend and a visible word, never colour alone.
describe('FocusPointsRail — state colours, legend and pending label (#1258 RWT)', () => {
    const during: FocusCoverageRow[] = [
        { label: 'one', status: 'covered', covered: true, meaningVerified: true, coveredAtSec: 5, quote: null },
        { label: 'two', status: 'partial', covered: true, meaningVerified: true, coveredAtSec: 14, quote: null },
        { label: 'three', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
        { label: 'four', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
    ];

    it('shows a visible legend for all four states, naming "Not detected" as an after-Stop verdict', () => {
        render(<FocusPointsRail rows={during} sessionState="during" detection={{ engine: 'nli' }} />);
        const legend = screen.getByTestId('focus-points-legend');
        expect([...legend.querySelectorAll('li')].map((li) => li.getAttribute('data-state'))).toEqual(['pending', 'covered', 'partial', 'missed']);
        expect(legend).toHaveTextContent('Not heard yet');
        expect(legend).toHaveTextContent('Partly detected');
        expect(legend).toHaveTextContent('Detected');
        expect(legend).toHaveTextContent('Not detected (after you stop)');
    });

    it('#47: after Stop the key names only final states, never "Not heard yet"', () => {
        const states = () => [...screen.getByTestId('focus-points-legend').querySelectorAll('li')].map((li) => li.textContent!.replace(/[✓≈]/g, ''));
        const { rerender } = render(<FocusPointsRail rows={during} sessionState="after" detection={{ engine: 'nli' }} />);
        expect(states()).toEqual(['Detected', 'Partly detected', 'Not detected']);
        rerender(<FocusPointsRail rows={during.map((r, i) => (i === 3 ? { ...r, meaningVerified: false } : r))} sessionState="after" detection={{ engine: 'nli' }} />);
        expect(states()).toEqual(['Detected', 'Partly detected', 'Not detected', 'Meaning unverified']);
        rerender(<FocusPointsRail rows={during} sessionState="after" detection={{ engine: 'keyword', fallback: true }} />);
        expect(states()).toEqual(['Meaning unverified']);
        expect(screen.getByTestId('focus-points-rail')).not.toHaveTextContent('Not heard yet');
    });

    it('during: green detected, yellow partial, and not-yet-heard points say so visibly — never red before Stop', () => {
        render(<FocusPointsRail rows={during} sessionState="during" nextIndex={2} detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-point-0-marker')).toHaveClass('bg-progress-bar');
        expect(screen.getByTestId('focus-point-1-marker')).toHaveClass('bg-signature');
        expect(screen.getByTestId('focus-point-2-marker')).toHaveAttribute('data-marker', 'next');
        expect(screen.getByTestId('focus-point-3-marker')).toHaveAttribute('data-marker', 'pending');
        expect(screen.getByTestId('focus-point-3-pending')).toHaveTextContent('Not heard yet');
        const rail = screen.getByTestId('focus-points-rail-list');
        expect(rail.querySelector('[data-marker="missed"]')).toBeNull();
        expect(rail.querySelector('.text-state-error, .border-state-error')).toBeNull();
    });

    it('after Stop: an undetected point is a red numbered ring with a VISIBLE "Not detected"; the paraphrase caveat is stated ONCE, below the list (G20)', () => {
        render(<FocusPointsRail rows={during} sessionState="after" detection={{ engine: 'nli' }} />);
        const marker = screen.getByTestId('focus-point-3-marker');
        expect(marker).toHaveAttribute('data-marker', 'missed');
        expect(marker).toHaveClass('border-state-error', 'text-state-error');
        // The point's number, not a "wrong answer" ✕.
        expect(marker).toHaveTextContent(/^4$/);
        const status = screen.getByTestId('focus-point-3-status');
        // #48: one line per missed point, never the same verdict twice.
        expect(status).toHaveTextContent(/^Not detected in the transcript$/);
        expect(screen.getByTestId('focus-point-3').textContent!.match(/detect/gi)).toHaveLength(1);
        expect(status).toBeVisible();
        expect(status).not.toHaveClass('sr-only');
        expect(screen.getByTestId('focus-point-3')).toHaveClass('bg-state-error-ground');
        expect(screen.getByTestId('focus-point-3-not-detected')).toHaveTextContent(/^Not detected in the transcript$/);
        // PM RETURN (G20): no row repeats the paraphrase caveat; the limitation note appears exactly once, after the list.
        expect(screen.queryAllByText(/different words|covered it differently/i)).toHaveLength(1);
        const notes = screen.getAllByTestId('focus-points-detection-note');
        expect(notes).toHaveLength(1);
        const list = screen.getByTestId('focus-points-rail-list');
        expect(list.compareDocumentPosition(notes[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(list).not.toContainElement(notes[0]);
        expect(screen.queryByTestId('focus-point-3-pending')).not.toBeInTheDocument();
    });

    it('after Stop, while the verdict is still being computed, points read "Checking…", not a verdict', () => {
        render(<FocusPointsRail rows={during} sessionState="after" coveragePending />);
        expect(screen.getByTestId('focus-point-3-pending')).toHaveTextContent('Checking…');
        expect(screen.getByTestId('focus-points-rail-list').querySelector('[data-marker="missed"]')).toBeNull();
    });

    it('every row carries a visible status word in each state (not screen-reader-only)', () => {
        const { unmount } = render(<FocusPointsRail rows={during} sessionState="during" nextIndex={2} detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-point-0')).toHaveTextContent('Detected at');
        expect(screen.getByTestId('focus-point-1')).toHaveTextContent('Partly detected');
        expect(screen.getByTestId('focus-point-1')).not.toHaveTextContent('Partly detected at');
        expect(screen.getByTestId('focus-point-2')).toHaveTextContent('Still to cover');
        expect(screen.getByTestId('focus-point-3')).toHaveTextContent('Not heard yet');
        unmount();
        render(<FocusPointsRail rows={during} sessionState="after" detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-point-2-status')).toHaveTextContent('Not detected');
        expect(screen.getByTestId('focus-point-3-status')).toHaveTextContent('Not detected');
        expect(document.querySelectorAll('[data-testid="focus-points-rail-list"] .sr-only')).toHaveLength(0);
    });

    it('G20 B2 — while the after-Stop verdict is computed: "Checking your points", dashed grey rings, no legend, no note', () => {
        render(<FocusPointsRail rows={during.map((r) => ({ ...r, status: 'missing' as const, covered: false, meaningVerified: true, coveredAtSec: null }))} sessionState="after" coveragePending />);
        expect(screen.getByText('Checking your points')).toBeInTheDocument();
        const marker = screen.getByTestId('focus-point-0-marker');
        expect(marker).toHaveAttribute('data-marker', 'checking');
        expect(marker).toHaveClass('border-dashed');
        expect(marker).toHaveTextContent(/^1$/);
        expect(screen.getByTestId('focus-point-0-pending')).toHaveTextContent('Checking…');
        expect(screen.queryByTestId('focus-points-legend')).not.toBeInTheDocument();
        expect(screen.queryByTestId('focus-points-detection-note')).not.toBeInTheDocument();
    });

    it('G20 B3 — a check that can no longer happen says so, never "Checking…" forever and never a verdict', () => {
        const pending = during.map((r) => ({ ...r, status: 'missing' as const, covered: false, meaningVerified: true, coveredAtSec: null }));
        render(<FocusPointsRail rows={pending} sessionState="after" coveragePending checkUnavailable />);
        expect(screen.getByTestId('focus-points-check-unavailable')).toHaveTextContent('We couldn’t check your points this time. Your session is saved.');
        expect(screen.getByText('Points to cover')).toBeInTheDocument();
        expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
        expect(screen.queryByText('Not detected')).not.toBeInTheDocument();
        expect(screen.getByTestId('focus-point-0-marker')).toHaveAttribute('data-marker', 'pending');
        expect(screen.queryByTestId('focus-points-legend')).not.toBeInTheDocument();
    });

    it('G20 — the detector-uncertainty note appears once, BELOW the list, only with a verdict', () => {
        render(<FocusPointsRail rows={during} sessionState="after" detection={{ engine: 'nli' }} />);
        const list = screen.getByTestId('focus-points-rail-list');
        const note = screen.getByTestId('focus-points-detection-note');
        expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getAllByTestId('focus-points-detection-note')).toHaveLength(1);
    });

    it('PM review: a FINAL detected or partly detected point with NO timestamp still shows its status visibly', () => {
        const finalAuthority: FocusCoverageRow[] = [
            { label: 'one', status: 'covered', covered: true, meaningVerified: true, coveredAtSec: null, quote: null },
            { label: 'two', status: 'partial', covered: true, meaningVerified: true, coveredAtSec: null, quote: null },
            { label: 'three', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
        ];
        render(<FocusPointsRail rows={finalAuthority} sessionState="after" detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-point-0-status')).toHaveTextContent(/^Detected$/);
        expect(screen.getByTestId('focus-point-0-status')).toBeVisible();
        expect(screen.getByTestId('focus-point-1-status')).toHaveTextContent(/^Partly detected$/);
        expect(screen.getByTestId('focus-point-2-status')).toHaveTextContent(/^Not detected in the transcript$/);
        expect(document.querySelectorAll('[data-testid="focus-points-rail-list"] .sr-only')).toHaveLength(0);
    });
});

// #1258 C10 (Codex r4291014872) — the Focus Points repeat-start entry point follows the same honest start state.
describe('FocusPointsRail — Retry this set while a Start is in progress', () => {
    it('reads Starting… and is disabled; otherwise Retry this set', () => {
        const onRetry = vi.fn();
        const { rerender } = render(<FocusPointsRail rows={rows} topic="T" sessionState="after" onRetry={onRetry} retryStarting detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-points-retry')).toHaveTextContent('Starting…');
        expect(screen.getByTestId('focus-points-retry')).toBeDisabled();
        rerender(<FocusPointsRail rows={rows} topic="T" sessionState="after" onRetry={onRetry} detection={{ engine: 'nli' }} />);
        expect(screen.getByTestId('focus-points-retry')).toHaveTextContent('Retry this set');
        expect(screen.getByTestId('focus-points-retry')).toBeEnabled();
    });
});

describe('FocusPointsRail — meaning provenance, no false marks', () => {
    const findings: FocusCoverageRow[] = [
        { label: 'A point', status: 'covered', covered: true, meaningVerified: true, coveredAtSec: 5, quote: null },
        { label: 'Another point', status: 'partial', covered: true, meaningVerified: true, coveredAtSec: null, quote: null },
        { label: 'Absent point', status: 'missing', covered: false, meaningVerified: true, coveredAtSec: null, quote: null },
    ];
    it.each([undefined, { engine: 'keyword' as const }, { engine: 'keyword' as const, fallback: true },
        { engine: 'nli' as const, fallback: true }, { engine: 'nli' as const, unavailableReason: 'Model not ready' }])('does not promote unverified rows or colour the legend (%j)', (detection) => {
        render(<FocusPointsRail rows={findings} sessionState="after" detection={detection} />);
        const rail = screen.getByTestId('focus-points-rail');
        expect(rail.querySelector('[data-marker="missed"], [data-marker="covered"], [data-marker="partial"], .text-state-error, .bg-progress-bar')).toBeNull();
        for (let i=0;i<findings.length;i++) expect(screen.getByTestId(`focus-point-${i}-status`)).toHaveTextContent('Meaning unverified');
        expect(rail).not.toHaveTextContent('Still to cover');
    });
    it('zero keyword matches on fallback are not semantic misses', () => {
        render(<FocusPointsRail rows={rows} sessionState="after" detection={{ engine: 'keyword', fallback: true }} />);
        expect(screen.getByTestId('focus-points-rail').querySelector('[data-marker="missed"], .text-state-error')).toBeNull();
        for (let i = 0; i < rows.length; i++) expect(screen.getByTestId(`focus-point-${i}-status`)).toHaveTextContent('Meaning unverified');
    });
    it('live keyword hits remain neutral; a verified semantic hit can light green', () => {
        const { rerender } = render(<FocusPointsRail rows={findings} sessionState="during" detection={{ engine: 'keyword' }} nextIndex={2} />);
        expect(screen.getByTestId('focus-point-0-marker')).toHaveAttribute('data-marker', 'pending');
        expect(screen.getByTestId('focus-point-0-status')).toHaveTextContent('Meaning unverified');
        expect(screen.queryByText('Still to cover')).not.toBeInTheDocument();
        rerender(<FocusPointsRail rows={findings} sessionState="during" detection={{ engine: 'nli' }} nextIndex={2} />);
        expect(screen.getByTestId('focus-point-0-marker')).toHaveAttribute('data-marker', 'covered');
        expect(screen.getByTestId('focus-point-2-marker')).toHaveAttribute('data-marker', 'next');
    });
});
