import { render, screen } from '../../../../tests/support/test-utils';
import { SessionComparisonDialog } from '../SessionComparisonDialog';
import { describe, it, expect, vi } from 'vitest';

// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

// Mock Radix UI Dialog to avoid portal issues in tests
vi.mock('@/components/ui/dialog', () => ({
    Dialog: ({ children, open }: { children: React.ReactNode, open: boolean }) => open ? <div>{children}</div> : null,
    DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
    DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

interface SessionMetrics {
    id: string;
    title: string;
    when: string;
    wpm: number | null;
    pauses_per_min: number | null;
    fillers_per_min: number | null;
    duration_seconds: number;
    measurements?: unknown;
}

// Both takes' pauses were measured, over the whole recording.
const MEASURED = { transitionPauses: 6, extendedPauses: 2, longestPause: 2, silencePercentage: 20 };
const mockSessions: [SessionMetrics, SessionMetrics] = [
    {
        id: '1',
        title: 'Open Mic', when: '1 Jan, 10:00 am',
        wpm: 120,
        pauses_per_min: 8.5,
        fillers_per_min: 10,
        duration_seconds: 60,
        measurements: MEASURED,
    },
    {
        id: '2',
        title: 'Open Mic', when: '2 Jan, 10:00 am',
        wpm: 140,
        pauses_per_min: 9.5,
        fillers_per_min: 5,
        duration_seconds: 60,
        measurements: MEASURED,
    },
];

describe('SessionComparisonDialog', () => {
    it('renders nothing when closed', () => {
        render(
            <SessionComparisonDialog
                open={false}
                onOpenChange={() => { }}
                sessions={mockSessions}
            />
        );
        expect(screen.queryByText('Session Comparison')).not.toBeInTheDocument();
    });

    it('renders comparison data when open', () => {
        render(
            <SessionComparisonDialog
                open={true}
                onOpenChange={() => { }}
                sessions={mockSessions}
            />
        );

        expect(screen.getByText('Session Comparison')).toBeInTheDocument();
        expect(screen.getByText('Session 1')).toBeInTheDocument();
        expect(screen.getByText('Session 2')).toBeInTheDocument();

        // Check WPM values
        expect(screen.getAllByText('120').length).toBeGreaterThan(0);
        expect(screen.getAllByText('140').length).toBeGreaterThan(0);

        // Check progress labels
        // #45: the same three measures as a Recent sessions row, twice as values and once as a change; no Clarity.
        for (const label of [/^Pace \(wpm\):/, /^Pauses \(\/min\):/, /^Fillers \(\/min\):/]) expect(screen.getAllByText(label)).toHaveLength(3);
        expect(screen.queryByText(/clarity|clear delivery/i)).toBeNull();
        // Only fillers have a better direction: pace and pauses change without a good/bad colour.
        const [pace, pauses, fillers] = screen.getAllByTestId('improvement-indicator');
        for (const el of [pace, pauses]) { expect(el).toHaveClass('text-muted-foreground'); expect(el).not.toHaveClass('text-status'); }
        expect(fillers).toHaveClass('text-status');
    });

    it.each([['missing', undefined], ['incomplete', { silencePercentage: 10 }], ['an unheard take’s', { transitionPauses: 0, extendedPauses: 0, longestPause: 0, silencePercentage: 0 }]])(
        'criterion 6: a pause rate beside %s pause measurements shows no pause change, and pace still compares', (_name, measurements) => {
            const valid = { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 };
            render(<SessionComparisonDialog open onOpenChange={() => { }} sessions={[{ ...mockSessions[0], measurements: valid }, { ...mockSessions[1], measurements }]} />);
            const [pace, pauses] = screen.getAllByTestId('improvement-indicator');
            expect(pauses).toHaveTextContent('Not measured');
            expect(pace).not.toHaveTextContent('Not measured');
            expect(screen.queryByTestId('pause-method-differs')).toBeNull();
        });

    it('criterion 6: pace and pauses measured another way show both values and no change', () => {
        const pauses = { transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 };
        const show = (before: object, after: object) => render(<SessionComparisonDialog open onOpenChange={() => { }}
            sessions={[{ ...mockSessions[0], measurements: before }, { ...mockSessions[1], measurements: after }]} />);
        const mixed = show(pauses, { ...pauses, speechSpanSeconds: 50 });
        expect(screen.getByTestId('pause-method-differs')).toHaveTextContent('aren\u2019t compared');
        // Only fillers still compare; both sessions' own values stay.
        expect(screen.getAllByTestId('improvement-indicator')).toHaveLength(1);
        for (const own of ['120', '140', '8.5']) expect(screen.getByText(own)).toBeInTheDocument();
        mixed.unmount();
        show({ ...pauses, speechSpanSeconds: 40 }, { ...pauses, speechSpanSeconds: 50 });
        expect(screen.queryByTestId('pause-method-differs')).toBeNull();
        expect(screen.getAllByTestId('improvement-indicator')).toHaveLength(3);
    });

    it('#1818: fillers counted in different ways keep both values and show no change between them', () => {
        const mixed: React.ComponentProps<typeof SessionComparisonDialog>['sessions'] = [{ ...mockSessions[0], measurements: null }, { ...mockSessions[1], measurements: { fillerPass: 1 } }];
        render(<SessionComparisonDialog open={true} onOpenChange={() => { }} sessions={mixed} />);
        expect(screen.getAllByText(/^Fillers \(\/min\):/), 'one value per session, no change row').toHaveLength(2);
        expect(screen.getByTestId('filler-method-differs')).toHaveTextContent('so they aren’t compared');
        expect(screen.getAllByTestId('improvement-indicator'), 'pace and pauses still change').toHaveLength(2);
    });

    it('a change from zero shows the direction and no percentage; "0.0%" would say nothing changed', () => {
        const fromZero: [SessionMetrics, SessionMetrics] = [{ ...mockSessions[0], fillers_per_min: 0 }, { ...mockSessions[1], fillers_per_min: 4 }];
        render(<SessionComparisonDialog open={true} onOpenChange={() => { }} sessions={fromZero} />);
        const [pace, , fillers] = screen.getAllByTestId('improvement-indicator');
        expect(fillers).toHaveTextContent('up from 0');
        expect(fillers.textContent).not.toContain('%');
        expect(fillers, 'more fillers is worse').toHaveClass('text-regression');
        // CONTROLS: a change from a non-zero value keeps its percentage, and no change at zero is a true 0.0%.
        expect(pace).toHaveTextContent('16.7%');
    });

    it('CONTROL: zero in both sessions is no change', () => {
        const zeros: [SessionMetrics, SessionMetrics] = [{ ...mockSessions[0], fillers_per_min: 0 }, { ...mockSessions[1], fillers_per_min: 0 }];
        render(<SessionComparisonDialog open={true} onOpenChange={() => { }} sessions={zeros} />);
        expect(screen.getAllByTestId('improvement-indicator')[2]).toHaveTextContent('0.0%');
    });

    it('#1047: an unmeasured (null) transcript-derived metric renders "Not measured", never a sentinel 0', () => {
        const withNulls: [SessionMetrics, SessionMetrics] = [
            { ...mockSessions[0], wpm: null, pauses_per_min: null, fillers_per_min: null },
            mockSessions[1],
        ];
        render(
            <SessionComparisonDialog open={true} onOpenChange={() => { }} sessions={withNulls} />
        );
        // Session 1's unmeasured metrics say "Not measured" (not 0), and so do its delta rows.
        expect(screen.getAllByText('Not measured').length).toBeGreaterThanOrEqual(3);
        // The zero that a sentinel would have produced must NOT appear for the nulled metrics.
        expect(screen.queryByText('0%')).not.toBeInTheDocument();
    });
});
