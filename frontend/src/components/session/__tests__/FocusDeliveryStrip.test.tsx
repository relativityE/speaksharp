/**
 * PO 2026-12-23 option A — the Focus Points delivery strip states WHY a zero cannot be confirmed, and never makes a clean
 * claim (#1472: only `zero_detected` may show a 0, as best effort). A counted filler is still stated as a count.
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FocusDeliveryStrip } from '../FocusDeliveryStrip';

describe('FocusDeliveryStrip — honest zero-filler line (PO 2026-12-23 option A)', () => {
    it('a Private zero names the recognizer limit', () => {
        render(<FocusDeliveryStrip fillerCount={0} evidence="unobservable" engine="private" hasMissedPoint={false} />);
        expect(screen.getByTestId('focus-delivery-strip')).toHaveTextContent(
            'Also worth noting: Fillers couldn\u2019t be confirmed for this take: Private mode often misses \u201cum\u201d and \u201cuh\u201d.',
        );
    });

    it('an unknown engine stays generic', () => {
        render(<FocusDeliveryStrip fillerCount={0} evidence="unobservable" engine={null} hasMissedPoint={false} />);
        const strip = screen.getByTestId('focus-delivery-strip');
        expect(strip).toHaveTextContent('Also worth noting: Fillers couldn\u2019t be confirmed for this take.');
        expect(strip).not.toHaveTextContent(/Private mode/);
    });

    it('NEGATIVE CONTROL: no zero, on any engine, renders a clean or "no fillers" claim', () => {
        for (const engine of ['private', null, 'mock']) {
            const { unmount } = render(<FocusDeliveryStrip fillerCount={0} evidence="unobservable" engine={engine} hasMissedPoint />);
            expect(screen.getByTestId('focus-delivery-strip')).not.toHaveTextContent(/clean delivery|no fillers/i);
            unmount();
        }
    });

    it('a counted filler is stated as a count, with no zero reason', () => {
        render(<FocusDeliveryStrip fillerCount={2} evidence="observed" engine="private" hasMissedPoint={false} />);
        const strip = screen.getByTestId('focus-delivery-strip');
        expect(strip).toHaveTextContent('Also worth noting: 2 fillers.');
        expect(strip).not.toHaveTextContent(/couldn\u2019t be confirmed/);
    });

    it('PO 2026-12-23: after recording, shows pace, pauses and filler rate; an unmeasured one is "—" with its reason, never 0', () => {
        render(<FocusDeliveryStrip fillerCount={2} evidence="observed" engine="private" hasMissedPoint={false}
            signals={{ pace: '127', pauses: null, fillers: '1.3', reason: 'Pauses weren’t measured for this take.' }} />);
        expect(screen.getByTestId('focus-delivery-pace')).toHaveAttribute('data-value', '127');
        expect(screen.getByTestId('focus-delivery-fillers')).toHaveTextContent('Fillers (/min): 1.3');
        const pauses = screen.getByTestId('focus-delivery-pauses');
        expect(pauses).toHaveTextContent('Pauses (/min): —');
        expect(pauses).toHaveAttribute('data-state', 'unavailable');
        expect(pauses).not.toHaveAttribute('data-value');
        expect(screen.getByTestId('focus-delivery-signals-reason')).toHaveTextContent('Pauses weren’t measured for this take.');
    });

    it('CONTROL: a measured zero pause rate is shown as 0.0, and no signals means no row', () => {
        const { rerender } = render(<FocusDeliveryStrip fillerCount={0} hasMissedPoint={false} signals={{ pace: '127', pauses: '0.0', fillers: null, reason: null }} />);
        expect(screen.getByTestId('focus-delivery-pauses')).toHaveAttribute('data-value', '0.0');
        rerender(<FocusDeliveryStrip fillerCount={0} hasMissedPoint={false} />);
        expect(screen.queryByTestId('focus-delivery-signals')).toBeNull();
    });
});
