import { render, screen, fireEvent, within } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { FaqMenu } from '../FaqMenu';

// #1200 / #1222 — the FAQ is an inline dropdown opened from the global nav. It is never a
// page and never navigates away: the "FAQ" trigger drops the content open, as an accordion,
// on whatever page the user is currently on.
describe('FaqMenu', () => {
    const openPanel = () => {
        fireEvent.click(screen.getByTestId('faq-trigger'));
        return screen.getByTestId('faq-panel');
    };

    it('opens the inline panel when the FAQ trigger is clicked', () => {
        render(<FaqMenu />);
        // Panel is closed to start.
        expect(screen.queryByTestId('faq-panel')).not.toBeInTheDocument();
        const panel = openPanel();
        expect(panel).toBeInTheDocument();
        // A known question is present (progress explanation).
        expect(within(panel).getByText(/why doesn.t my first session show a comparison/i)).toBeInTheDocument();
        expect(within(panel).getByText(/what is session improvement, and how is it calculated/i)).toBeInTheDocument();
    });

    it('expands a question to reveal its answer when clicked', () => {
        render(<FaqMenu />);
        const panel = openPanel();
        // Answers are collapsed by default.
        expect(within(panel).queryByTestId('faq-answer')).not.toBeInTheDocument();

        const question = within(panel).getByRole('button', {
            name: /why doesn.t my first session show a comparison/i,
        });
        expect(question).toHaveAttribute('data-testid', 'faq-question');
        expect(question).toHaveAttribute('aria-expanded', 'false');

        fireEvent.click(question);

        expect(question).toHaveAttribute('aria-expanded', 'true');
        const answer = within(panel).getByTestId('faq-answer');
        expect(answer).toBeInTheDocument();
        expect(answer).toHaveTextContent(/First session sets your baseline/);
    });

    it('closes the panel on Escape', () => {
        render(<FaqMenu />);
        openPanel();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByTestId('faq-panel')).not.toBeInTheDocument();
    });
});
