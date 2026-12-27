import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { SavedFocusPointsCoverage as Coverage } from '@/services/objective/savedFocusPointsCoverage';

const load = vi.fn<(id: string) => Promise<Coverage>>();
const readProduct = vi.fn<(id: string) => Promise<'open_mic' | 'focus_points' | 'unknown' | 'error'>>();
vi.mock('@/services/objective/savedFocusPointsCoverage', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/services/objective/savedFocusPointsCoverage')>(),
    loadSavedFocusPointsCoverage: (id: string) => load(id),
    readSavedSessionProduct: (id: string) => readProduct(id),
}));

const { SavedFocusPointsCoverage } = await import('../SavedFocusPointsCoverage');

beforeEach(() => { load.mockReset(); readProduct.mockReset(); });

describe('SavedFocusPointsCoverage (Analytics session detail)', () => {
    it('a partly-made point reopens as partial (yellow) with its time, never as Detected', async () => {
        load.mockResolvedValue({
            kind: 'coverage', detected: 2, total: 3, brief: null,
            points: [
                { label: 'Budget and launch', status: 'detected', detectedAtSeconds: 9, partial: true, meaningVerified: true },
                { label: 'Shared board', status: 'detected', detectedAtSeconds: 74, partial: false, meaningVerified: true },
                { label: 'Pilot', status: 'not_detected', detectedAtSeconds: null, partial: false, meaningVerified: true },
            ],
        });
        render(<SavedFocusPointsCoverage sessionId="s1" />);
        await waitFor(() => expect(screen.getByTestId('saved-focus-points')).toBeInTheDocument());
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'partial');
        // On reopen a partial stays partial (never a definite miss) and shows no time: saved rows cannot tell a reliable
        // anchor from a weak match, so the time is omitted rather than inferred (pre-enable gate, PM review).
        expect(screen.getByTestId('focus-point-0-verdict')).toHaveTextContent(/^Partly detected$/);
        expect(screen.getByTestId('focus-point-0')).not.toHaveTextContent('Detected at');
        expect(screen.getByTestId('focus-point-1')).toHaveAttribute('data-status', 'covered');
        expect(screen.getByTestId('focus-point-2')).toHaveAttribute('data-status', 'missing');
    });

    it('shows every saved point with its verdict in words and the detected total', async () => {
        load.mockResolvedValue({
            kind: 'coverage', detected: 2, total: 4, brief: null,
            points: [
                { label: 'Updates get lost', status: 'detected', detectedAtSeconds: 5, partial: false, meaningVerified: true },
                { label: 'Shared board', status: 'detected', detectedAtSeconds: 74, partial: false, meaningVerified: true },
                { label: 'Pilot', status: 'not_detected', detectedAtSeconds: null, partial: false, meaningVerified: true },
                { label: 'Measure', status: 'not_detected', detectedAtSeconds: null, partial: false, meaningVerified: true },
            ],
        });
        render(<SavedFocusPointsCoverage sessionId="s1" />);
        await waitFor(() => expect(screen.getByTestId('saved-focus-points')).toBeInTheDocument());
        expect(load).toHaveBeenCalledWith('s1');
        expect(screen.getByTestId('saved-coverage-total')).toHaveTextContent('2/4 points made');
        expect(screen.getByTestId('focus-point-0')).toHaveAttribute('data-status', 'covered');
        // PO human test 2026-12-27: the saved offset is the take's end, not when the point was said, so no time is shown.
        expect(screen.getByTestId('focus-point-0-verdict').textContent).toBe('Detected');
        expect(screen.getByTestId('focus-point-1-verdict').textContent).toBe('Detected');
        expect(screen.getByTestId('focus-point-2')).toHaveAttribute('data-status', 'missing');
        expect(screen.getByTestId('focus-point-2')).toHaveTextContent('Not detected');
        expect(screen.getByTestId('focus-point-2-not-detected')).toHaveTextContent(/^We couldn’t detect this point in the transcript\.$/);
        // G20: the limitation is stated once, below the list; no row repeats it.
        expect(screen.getAllByTestId('saved-focus-points-note')).toHaveLength(1);
        expect(screen.queryAllByText(/different words/i)).toHaveLength(1);
        const list = screen.getByTestId('focus-point-0').closest('ol')!;
        expect(list).not.toContainElement(screen.getByTestId('saved-focus-points-note'));
        expect(list.compareDocumentPosition(screen.getByTestId('saved-focus-points-note')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByTestId('focus-point-3')).toHaveAttribute('data-status', 'missing');
        expect(screen.getByTestId('focus-point-3')).toHaveTextContent('Not detected');
        // No point is shown as detected unless it was saved as detected.
        expect(screen.getAllByText(/^Detected/)).toHaveLength(2);
    });

    it('CASUALTY #18: unknown saved detected, partial and missed results remain neutral, never red or green', async () => {
        load.mockResolvedValue({ kind: 'coverage', detected: 2, total: 3, brief: null, points: [
            { label: 'a', status: 'detected', detectedAtSeconds: 12, partial: false },
            { label: 'b', status: 'detected', detectedAtSeconds: 8, partial: true, meaningVerified: false },
            { label: 'c', status: 'not_detected', detectedAtSeconds: null, meaningVerified: false },
        ] });
        render(<SavedFocusPointsCoverage sessionId="s1" />);
        await waitFor(() => expect(screen.getByTestId('saved-focus-points')).toBeInTheDocument());
        expect(screen.getByTestId('saved-coverage-total')).toHaveTextContent('Meaning unverified');
        for (let i = 0; i < 3; i++) {
            expect(screen.getByTestId(`focus-point-${i}`)).toHaveAttribute('data-status', 'unverified');
            expect(screen.getByTestId(`focus-point-${i}-verdict`)).toHaveTextContent(/^Meaning unverified$/);
            expect(screen.getByTestId(`focus-point-${i}-verdict`)).not.toHaveClass('text-status','text-state-error');
        }
        expect(screen.queryByTestId('focus-point-2-not-detected')).not.toBeInTheDocument();
        expect(screen.queryByText(/\/3 points made/)).not.toBeInTheDocument();
    });

    it('renders nothing for an Open Mic session', async () => {
        load.mockResolvedValue({ kind: 'none' });
        const { container } = render(<SavedFocusPointsCoverage sessionId="s2" />);
        await waitFor(() => expect(load).toHaveBeenCalledWith('s2'));
        expect(container).toBeEmptyDOMElement();
    });

    it('says the result could not be loaded instead of showing nothing', async () => {
        load.mockResolvedValue({ kind: 'error' });
        render(<SavedFocusPointsCoverage sessionId="s3" />);
        await waitFor(() => expect(screen.getByTestId('saved-focus-points-error')).toHaveTextContent('couldn’t be loaded'));
    });
});

describe('SavedFocusPointsCoverage colours match the live rail (#1258 RWT)', () => {
    // #1535 Codex P2 r4116741461 (PM RETURN 5859371590): a Focus read failure is not shown under a KNOWN Open Mic take.
    it('CASUALTY: a Focus read failure on a durable Open Mic session shows NO Focus Points error', async () => {
        load.mockResolvedValue({ kind: 'error' });
        readProduct.mockResolvedValue('open_mic');
        const { container } = render(<SavedFocusPointsCoverage sessionId="s1" />);
        await waitFor(() => expect(readProduct).toHaveBeenCalledWith('s1'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(screen.queryByTestId('saved-focus-points-error')).not.toBeInTheDocument();
        expect(container).toBeEmptyDOMElement();
    });

    it.each([
        ['a Focus Points session', 'focus_points'],
        ['an unknown (legacy NULL) product', 'unknown'],
        ['a failed product read', 'error'],
    ] as const)('CONTROL: a Focus read failure on %s still shows the error', async (_label, product) => {
        load.mockResolvedValue({ kind: 'error' });
        readProduct.mockResolvedValue(product);
        render(<SavedFocusPointsCoverage sessionId="s1" />);
        await waitFor(() => expect(screen.getByTestId('saved-focus-points-error')).toBeInTheDocument());
    });

    it('CONTROL: the product is read ONLY when the Focus read failed', async () => {
        load.mockResolvedValue({ kind: 'none' });
        render(<SavedFocusPointsCoverage sessionId="s1" />);
        await waitFor(() => expect(load).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(readProduct).not.toHaveBeenCalled();
    });

    it('green Detected and red Not detected only with verified provenance; unverified grey', async () => {
        load.mockResolvedValue({
            kind: 'coverage', detected: 1, total: 3, brief: null,
            points: [
                { label: 'a', status: 'detected', detectedAtSeconds: 5, partial: false, meaningVerified: true },
                { label: 'b', status: 'not_detected', detectedAtSeconds: null, partial: false, meaningVerified: true },
                { label: 'c', status: 'unavailable', detectedAtSeconds: null, partial: false },
            ],
        });
        render(<SavedFocusPointsCoverage sessionId="s4" />);
        await waitFor(() => expect(screen.getByTestId('saved-focus-points')).toBeInTheDocument());
        expect(screen.getByTestId('focus-point-0-verdict')).toHaveClass('text-status');
        expect(screen.getByTestId('focus-point-1-verdict')).toHaveClass('text-state-error');
        expect(screen.getByTestId('focus-point-2-verdict')).toHaveClass('text-neutral-muted');
    });
});
