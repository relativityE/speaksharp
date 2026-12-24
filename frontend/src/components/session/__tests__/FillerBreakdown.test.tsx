import { render, screen } from '../../../../tests/support/test-utils';
import { describe, it, expect } from 'vitest';
import { FillerBreakdown } from '../FillerBreakdown';
import type { FillerCounts } from '@/utils/fillerWordUtils';

const fillers = (o: Record<string, number>): FillerCounts =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { count: v }])) as unknown as FillerCounts;

// #1231 R2 — per-word breakdown (which words to target). Review-only: adding custom words happens in the
// before-state MicCard, never here (a word must be tracked BEFORE a session to be counted in it).
describe('FillerBreakdown (#1231 R2)', () => {
    it('ranks filler words by count, descending', () => {
        render(<FillerBreakdown fillerData={fillers({ like: 2, um: 5, 'you know': 1, total: 8 })} />);
        const words = screen.getAllByTestId('filler-breakdown-word').map((el) => el.getAttribute('data-word'));
        expect(words).toEqual(['um', 'like', 'you know']); // desc; 'total' excluded
        expect(screen.getAllByTestId('filler-breakdown-count')[0]).toHaveTextContent('×5');
    });

    // #1472 (PM 5682359616): an empty map alone never proves a clean zero. Only a verified zero may say so.
    it('an empty breakdown with NO stated evidence does not claim "no filler words" — it says the zero is unverified', () => {
        render(<FillerBreakdown fillerData={fillers({})} />);
        const empty = screen.getByTestId('filler-breakdown-empty');
        expect(empty).not.toHaveTextContent(/No filler words detected/i);
        expect(empty).toHaveTextContent(/couldn’t be confirmed for this take/i);
    });

    it('an unobservable zero says the zero is unconfirmed', () => {
        render(<FillerBreakdown fillerData={fillers({})} evidence="unobservable" />);
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveTextContent(/couldn’t be confirmed for this take/i);
    });

    // PO 2026-12-23 option A: a zero states WHY it cannot be confirmed. A Private take names the recognizer's limit; any
    // other (or unknown) engine stays generic. Neither may ever say "no filler words" or "clean" (#1472 stands).
    it('a Private zero names the reason (Private mode often misses um/uh)', () => {
        render(<FillerBreakdown fillerData={fillers({})} evidence="unobservable" engine="private" />);
        const empty = screen.getByTestId('filler-breakdown-empty');
        expect(empty).toHaveTextContent('Fillers couldn’t be confirmed for this take: Private mode often misses “um” and “uh”.');
        expect(empty).not.toHaveTextContent(/No filler words|clean/i);
    });

    it('NEGATIVE CONTROL: the Private reason is never attributed to a take that was not Private', () => {
        for (const engine of [null, undefined, 'mock', 'cloud', 'native']) {
            const { unmount } = render(<FillerBreakdown fillerData={fillers({})} evidence="unobservable" engine={engine} />);
            expect(screen.getByTestId('filler-breakdown-empty')).not.toHaveTextContent(/Private mode/);
            unmount();
        }
    });

    it('an unavailable map says fillers could not be measured, never a zero', () => {
        render(<FillerBreakdown fillerData={null} evidence="unavailable" engine="private" />);
        const empty = screen.getByTestId('filler-breakdown-empty');
        expect(empty).toHaveTextContent('Filler words could not be measured for this take.');
        expect(empty).not.toHaveTextContent(/No filler words|Private mode/);
    });

    it('a verified zero states there were no filler words', () => {
        render(<FillerBreakdown fillerData={fillers({})} evidence="verified_zero" />);
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveTextContent(/No filler words detected this session/i);
    });

    it('no speech is its own state, distinct from an unverified zero', () => {
        render(<FillerBreakdown fillerData={fillers({})} evidence="no_speech" />);
        const empty = screen.getByTestId('filler-breakdown-empty');
        expect(empty).toHaveTextContent(/No speech was transcribed/i);
        expect(empty).not.toHaveTextContent(/No filler words detected/i);
    });

    it('caps the list and shows "+N more"', () => {
        render(<FillerBreakdown fillerData={fillers({ a: 8, b: 7, c: 6, d: 5, e: 4, f: 3, g: 2, h: 1 })} maxWords={3} />);
        expect(screen.getAllByTestId('filler-breakdown-word')).toHaveLength(3);
        expect(screen.getByText('+5 more')).toBeInTheDocument();
    });

    it('is review-only — it does NOT offer the custom-word manager (that lives before recording)', () => {
        render(<FillerBreakdown fillerData={fillers({ um: 1 })} />);
        expect(screen.queryByTestId('add-custom-word-button')).toBeNull();
    });
});
