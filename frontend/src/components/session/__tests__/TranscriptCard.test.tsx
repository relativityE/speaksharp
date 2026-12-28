import { render, screen, fireEvent, act } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
import { TranscriptCard, type TranscriptCardProps } from '../TranscriptCard';

vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

// #1222 S3 — the transcript card's before-state: offer overlay, dismissal, recovery link, prompt-in-place.
describe('TranscriptCard (#1222 S3)', () => {
    const base: TranscriptCardProps = {
        offerDismissed: false,
        onDismissOffer: vi.fn(),
        onRestoreOffer: vi.fn(),
        onTakePrompt: vi.fn(),
        onReadSample: vi.fn(),
    };

    it('shows the prompt offer as an overlay inside the empty frame (not its own card)', () => {
        render(<TranscriptCard {...base} />);
        // The offer lives INSIDE the transcript card's dashed empty frame.
        const frame = screen.getByTestId('transcript-empty-frame');
        expect(frame).toContainElement(screen.getByTestId('prompt-offer'));
        expect(screen.getByTestId('transcript-card')).toHaveAttribute('data-transcript-state', 'offer');
        // Matched pair, both buttons.
        expect(screen.getByTestId('prompt-offer-give')).toBeInTheDocument();
        expect(screen.getByTestId('prompt-offer-sample')).toBeInTheDocument();
    });

    it('offer buttons invoke their handlers', () => {
        const onTakePrompt = vi.fn();
        const onReadSample = vi.fn();
        render(<TranscriptCard {...base} onTakePrompt={onTakePrompt} onReadSample={onReadSample} />);
        fireEvent.click(screen.getByTestId('prompt-offer-give'));
        fireEvent.click(screen.getByTestId('prompt-offer-sample'));
        expect(onTakePrompt).toHaveBeenCalledOnce();
        expect(onReadSample).toHaveBeenCalledOnce();
    });

    it('CASUALTY S-4: the transcript is not dismissible — no ✕ renders, even with a dismiss handler', () => {
        const onDismissOffer = vi.fn();
        render(<TranscriptCard {...base} onDismissOffer={onDismissOffer} />);
        expect(screen.queryByTestId('transcript-dismiss-offer')).toBeNull();
        expect(screen.getByTestId('transcript-card')).not.toHaveTextContent('✕');
        expect(screen.getByTestId('prompt-offer')).toBeInTheDocument();
    });

    it('a persisted earlier dismissal shows the plain empty state and keeps the recovery link', () => {
        render(<TranscriptCard {...base} offerDismissed />);
        expect(screen.queryByTestId('prompt-offer')).toBeNull();
        expect(screen.getByTestId('transcript-plain-empty')).toBeInTheDocument();
        expect(screen.getByTestId('transcript-card')).toHaveAttribute('data-transcript-state', 'empty');
        expect(screen.getByTestId('transcript-need-prompt')).toBeInTheDocument();
    });

    it('the recovery link restores the offer', () => {
        const onRestoreOffer = vi.fn();
        render(<TranscriptCard {...base} offerDismissed onRestoreOffer={onRestoreOffer} />);
        fireEvent.click(screen.getByTestId('transcript-need-prompt'));
        expect(onRestoreOffer).toHaveBeenCalledOnce();
    });

    it('a chosen prompt replaces the offer IN PLACE (same frame) and can be re-rolled', () => {
        const onRerollPrompt = vi.fn();
        render(<TranscriptCard {...base} chosenPrompt="Describe a place you love." onRerollPrompt={onRerollPrompt} />);
        const frame = screen.getByTestId('transcript-empty-frame'); // still the same frame — card did not move
        expect(frame).toContainElement(screen.getByTestId('transcript-chosen-prompt'));
        expect(screen.queryByTestId('prompt-offer')).toBeNull();
        expect(screen.getByText('Describe a place you love.')).toBeInTheDocument();
        expect(screen.getByTestId('transcript-card')).toHaveAttribute('data-transcript-state', 'prompt');
        fireEvent.click(screen.getByTestId('transcript-reroll-prompt'));
        expect(onRerollPrompt).toHaveBeenCalledOnce();
    });

    // #1116 — a read-aloud SAMPLE shows its title (as the label) + attribution (credit); a generated prompt
    // has neither and stays the generic "Your prompt" with no attribution line.
    it('a chosen SAMPLE shows its title as the label and its attribution as credit', () => {
        render(
            <TranscriptCard
                {...base}
                chosenPrompt="It is not the critic who counts…"
                chosenPromptTitle="The Man in the Arena"
                chosenPromptAttribution="Theodore Roosevelt, 1910 · public domain"
            />,
        );
        expect(screen.getByTestId('chosen-prompt-title')).toHaveTextContent('The Man in the Arena');
        expect(screen.getByTestId('chosen-prompt-attribution')).toHaveTextContent('Theodore Roosevelt, 1910');
    });

    it('a generated prompt (no title/attribution) stays "Your prompt" with no credit line', () => {
        render(<TranscriptCard {...base} chosenPrompt="Describe a place you love." />);
        expect(screen.getByTestId('chosen-prompt-title')).toHaveTextContent('Your prompt');
        expect(screen.queryByTestId('chosen-prompt-attribution')).toBeNull();
    });

    // #1231 R1 — live + finalizing feedback.
    it('shows a "● Live" indicator in the header while recording', () => {
        render(<TranscriptCard {...base} offerDismissed live><p>words</p></TranscriptCard>);
        expect(screen.getByTestId('transcript-live-indicator')).toBeInTheDocument();
    });

    // PO 2026-08-10: the live-draft banner states plainly it is a rough draft finalized on Stop.
    it('the live banner reads "Draft text in progress"', () => {
        render(<TranscriptCard {...base} offerDismissed live><p>words</p></TranscriptCard>);
        expect(screen.getByTestId('transcript-live-indicator')).toHaveTextContent(/Draft text in progress/i);
    });

    // PO 2026-12-27: a running counter beside "Finalizing…", so the wait never looks stuck.
    it('the finalizing counter keeps running, says the estimate beside it, and passes it honestly', () => {
        vi.useFakeTimers();
        try {
            render(<TranscriptCard {...base} offerDismissed finalizing isPrivate finalizeEstimateSeconds={8}><p>words</p></TranscriptCard>);
            const timer = screen.getByTestId('transcript-finalizing-timer');
            expect(timer).toHaveTextContent('00:00 (about 00:08)');
            act(() => { vi.advanceTimersByTime(5_000); });
            expect(timer).toHaveTextContent('00:05 (about 00:08)');
            act(() => { vi.advanceTimersByTime(7_000); });
            expect(timer.textContent?.trim()).toBe('00:12');
        } finally { vi.useRealTimers(); }
    });

    it('counts even when there is no estimate', () => {
        render(<TranscriptCard {...base} offerDismissed finalizing isPrivate><p>words</p></TranscriptCard>);
        expect(screen.getByTestId('transcript-finalizing-timer').textContent?.trim()).toBe('00:00');
    });

    it('shows a distinct finalizing banner (private wording) during the post-stop decode', () => {
        render(<TranscriptCard {...base} offerDismissed finalizing isPrivate><p>words</p></TranscriptCard>);
        const banner = screen.getByTestId('transcript-finalizing-banner');
        expect(banner).toHaveTextContent(/Finalizing your transcript locally/i);
        expect(banner).toHaveAttribute('role', 'status');
    });

    it('no finalizing banner when not finalizing', () => {
        render(<TranscriptCard {...base} offerDismissed><p>words</p></TranscriptCard>);
        expect(screen.queryByTestId('transcript-finalizing-banner')).toBeNull();
    });

    it('transcript content wins over the offer (later live/after states)', () => {
        render(
            <TranscriptCard {...base}>
                <p>live words appear here</p>
            </TranscriptCard>,
        );
        expect(screen.getByTestId('transcript-content')).toBeInTheDocument();
        expect(screen.queryByTestId('prompt-offer')).toBeNull();
        expect(screen.getByTestId('transcript-card')).toHaveAttribute('data-transcript-state', 'content');
    });
});
