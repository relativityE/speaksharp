import { render, screen } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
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

    it('#1818: says the "uh" and "ah" counts are estimates whenever either is listed, and never states a zero for the other', () => {
        const { rerender } = render(<FillerBreakdown fillerData={fillers({ um: 2, uh: 4 })} evidence="observed" />);
        expect(screen.getByTestId('filler-estimate-note')).toHaveTextContent('“Uh” and “ah” counts are estimates. One can be counted as the other.');
        expect(screen.getAllByTestId('filler-breakdown-word').map((el) => el.getAttribute('data-word'))).toEqual(['uh', 'um']);
        rerender(<FillerBreakdown fillerData={fillers({ ah: 1 })} evidence="observed" />);
        expect(screen.getByTestId('filler-estimate-note')).toBeInTheDocument();
        rerender(<FillerBreakdown fillerData={fillers({ um: 2, you_know: 1 })} evidence="observed" />);
        expect(screen.queryByTestId('filler-estimate-note')).toBeNull();
    });

    it('a saved "you_know" key reads as words, never as a storage key', () => {
        render(<FillerBreakdown fillerData={fillers({ um: 2, you_know: 1 })} evidence="observed" />);
        const words = screen.getAllByTestId('filler-breakdown-word');
        expect(words.map((el) => el.getAttribute('data-word'))).toEqual(['um', 'you know']);
        expect(words[1]).toHaveTextContent('you know×1');
        expect(screen.getByTestId('filler-breakdown')).not.toHaveTextContent('you_know');
    });

    it('the person\'s own tracked words are listed apart from the fillers, and say they are not in the count', () => {
        render(<FillerBreakdown fillerData={fillers({ um: 2 })} evidence="observed" ownWords={{ basically_ours: 1, detectiontest: 3 }} />);
        const own = screen.getByTestId('filler-breakdown-own-words');
        expect(own).toHaveTextContent('Your own words (not in the filler count)');
        const chips = [...own.querySelectorAll('[data-testid="filler-breakdown-word"]')].map((el) => [el.getAttribute('data-word'), el.textContent]);
        expect(chips).toEqual([['detectiontest', 'detectiontest×3'], ['basically_ours', 'basically_ours×1']]);
        expect(screen.getByTestId('filler-breakdown-list')).not.toHaveTextContent('detectiontest');
    });

    it('own words never turn an unconfirmed zero into a filler claim, and no own words shows no section', () => {
        const { unmount } = render(<FillerBreakdown fillerData={fillers({})} evidence="unobservable" ownWords={{ detectiontest: 1 }} />);
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveTextContent(/couldn’t be confirmed for this take/i);
        expect(screen.getByTestId('filler-breakdown-own-words')).toHaveTextContent('detectiontest×1');
        unmount();
        const none: Array<Record<string, number> | null | undefined> = [undefined, null, {}, { detectiontest: 0 }];
        for (const ownWords of none) {
            const view = render(<FillerBreakdown fillerData={fillers({ um: 1 })} evidence="observed" ownWords={ownWords} />);
            expect(screen.queryByTestId('filler-breakdown-own-words')).toBeNull();
            view.unmount();
        }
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

    it('a count that ran and found none says 0 detected (best effort), never "no fillers"', () => {
        render(<FillerBreakdown fillerData={fillers({})} evidence="zero_detected" />);
        expect(screen.getByTestId('filler-breakdown-empty')).toHaveTextContent('Filler words: 0 detected (best effort).');
        expect(screen.getByTestId('filler-breakdown-empty')).not.toHaveTextContent(/No filler words|clean/i);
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
