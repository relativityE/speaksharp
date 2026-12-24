import * as React from 'react';
import { render, screen, fireEvent, cleanup } from '../../../../tests/support/test-utils';
import { describe, it, expect, afterEach, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { ThisRunCard } from '../ThisRunCard';

/**
 * S-13's rail companion — `THIS RUN`, final, on white, because slot B's ink is the one dark surface per
 * screen. Each metric keeps the colour it carries everywhere else, and an absent measurement is OMITTED:
 * a fabricated `0 fillers` is indistinguishable from a genuinely clean run, which is the flattering lie
 * this page must never tell (G4).
 */
describe('ThisRunCard (S-13 rail)', () => {
    afterEach(cleanup);

    it('#1258 R2-2/R2-3: units live in the labels and every value is a bare, right-aligned number', () => {
        render(<ThisRunCard fillers={6} fillersPerMinute={2.9} wordsPerMinute={122} words={147} />);
        expect(screen.getByText('Pace (wpm)')).toBeInTheDocument();
        const fillers = screen.getByTestId('this-run-card-fillers');
        expect(fillers.textContent).toBe('6');
        expect(fillers).toHaveClass('text-signature-text', 'text-right');
        expect(screen.getByTestId('this-run-card-pace').textContent).toBe('122');
        expect(screen.getByTestId('this-run-card-pace')).toHaveClass('text-neutral-heading', 'text-right');
        expect(screen.getByTestId('this-run-card-words').textContent).toBe('147');
        expect(screen.getByTestId('this-run-card').textContent ?? '').not.toMatch(/\d\s*(?:wpm|\/min)/);
        expect(screen.getByTestId('this-run-card').textContent).toContain('Counted on device from the transcript.');
    });

    it('CASUALTY: an absent measurement is omitted — never a zero and never an em-dash', () => {
        render(<ThisRunCard fillers={null} fillersPerMinute={null} wordsPerMinute={null} words={147} />);
        expect(screen.queryByTestId('this-run-card-fillers')).toBeNull();
        expect(screen.queryByTestId('this-run-card-pace')).toBeNull();
        const text = screen.getByTestId('this-run-card').textContent ?? '';
        expect(text).not.toContain('—');
        expect(text).not.toMatch(/\b0\b/);
        // The row that IS measured still renders.
        expect(screen.getByTestId('this-run-card-words')).toHaveTextContent('147');
    });

    it('a genuine zero is shown, because a measured zero is a real reading', () => {
        render(<ThisRunCard fillers={0} fillersPerMinute={0} wordsPerMinute={118} words={90} />);
        expect(screen.getByTestId('this-run-card-fillers')).toHaveTextContent('0');
    });

    it('the correction path fires when an opener exists, and is absent otherwise', () => {
        const onCountLookWrong = vi.fn();
        render(<ThisRunCard fillers={6} fillersPerMinute={2.9} wordsPerMinute={122} words={147} onCountLookWrong={onCountLookWrong} />);
        fireEvent.click(screen.getByTestId('this-run-card-count-wrong'));
        expect(onCountLookWrong).toHaveBeenCalledOnce();
        cleanup();
        // A link that opens nothing is worse than an absent one.
        render(<ThisRunCard fillers={6} fillersPerMinute={2.9} wordsPerMinute={122} words={147} />);
        expect(screen.queryByTestId('this-run-card-count-wrong')).toBeNull();
    });

    it('R7: the filler count is labelled a lower bound and the limit is disclosed in one line', () => {
        render(<ThisRunCard fillers={6} fillersPerMinute={2.9} wordsPerMinute={122} words={147} />);
        expect(screen.getByText('Fillers (at least)')).toBeInTheDocument();
        expect(screen.queryByText('Fillers')).toBeNull();
        // The value stays a bare number (#1258 R2-3); the qualifier lives in the label.
        expect(screen.getByTestId('this-run-card-fillers').textContent).toBe('6');
        expect(screen.getByTestId('this-run-card-filler-limit')).toHaveTextContent(
            'Quick fillers like "uh" can be missed, so this is a minimum.',
        );
    });

    it('R7: with no filler measurement there is no lower-bound note to make', () => {
        render(<ThisRunCard fillers={null} fillersPerMinute={null} wordsPerMinute={120} words={147} />);
        expect(screen.queryByTestId('this-run-card-filler-limit')).toBeNull();
    });

    it('is white — the ink band in slot B is the one dark surface per screen', () => {
        render(<ThisRunCard fillers={1} fillersPerMinute={0.5} wordsPerMinute={100} words={120} />);
        const card = screen.getByTestId('this-run-card');
        expect(card.className).toContain('bg-white');
        expect(card.className).not.toMatch(/\bbg-ink\b/);
    });

    it('PO 2026-12-23: shows filler rate and pauses per minute; a measured zero pause rate is 0.0', () => {
        render(<ThisRunCard fillers={6} fillersPerMinute={2.94} wordsPerMinute={122} words={250} pausesPerMinute="0.0" />);
        expect(screen.getByTestId('this-run-card-filler-rate')).toHaveTextContent('2.9');
        expect(screen.getByTestId('this-run-card-pauses')).toHaveTextContent('0.0');
        expect(screen.getByTestId('this-run-card-pauses')).toHaveAttribute('data-state', 'measured');
    });

    it('CASUALTY: unmeasured pauses show "—" and why, never 0', () => {
        render(<ThisRunCard fillers={null} fillersPerMinute={null} wordsPerMinute={122} words={250} pausesUnavailableReason="Pauses weren’t measured for this take." />);
        expect(screen.getByTestId('this-run-card-pauses-unavailable')).toHaveTextContent('—');
        expect(screen.getByTestId('this-run-card-pauses-reason')).toHaveTextContent('Pauses weren’t measured for this take.');
        expect(screen.queryByTestId('this-run-card-pauses')).toBeNull();
        expect(screen.queryByTestId('this-run-card-filler-rate')).toBeNull();
    });
});
