import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { MobileActionBar } from '../MobileActionBar';
import { isPrivateModelBlockingStart } from '@/services/transcription/privateModelStartBlock';
import { TEST_IDS } from '@/constants/testIds';

const MOBILE_BTN = `${TEST_IDS.SESSION_START_STOP_BUTTON}-mobile`;

// J5.b — the phone bar mirrors the card: no Start before Private availability is known, and the fallback when the
// availability check ends without an answer is the same one-activation Download & start. `isButtonDisabled` comes
// from the same predicate the lifecycle uses.
describe('MobileActionBar (J5.b Private availability)', () => {
    it('checking: a disabled, honest "Checking" control that never reads Start and starts nothing', () => {
        const onStartStop = vi.fn();
        render(<MobileActionBar isListening={false} isButtonDisabled={isPrivateModelBlockingStart('private', 'checking')}
            modelLoadingProgress={null} onStartStop={onStartStop} mode="private" privateModelStatus="checking" />);
        const btn = screen.getByTestId(MOBILE_BTN);
        expect(btn).toBeDisabled();
        expect(btn).toHaveTextContent('Checking private transcription…');
        expect(btn).not.toHaveTextContent('Start Recording');
        fireEvent.click(btn);
        expect(onStartStop).not.toHaveBeenCalled();
    });

    it('availability-unknown: the enabled Download & start, one press that starts the take', () => {
        const onStartStop = vi.fn();
        render(<MobileActionBar isListening={false} isButtonDisabled={isPrivateModelBlockingStart('private', 'availability-unknown')}
            modelLoadingProgress={null} onStartStop={onStartStop} mode="private" privateModelStatus="availability-unknown" />);
        const btn = screen.getByTestId(MOBILE_BTN);
        expect(btn).toBeEnabled();
        expect(btn).toHaveTextContent('Download & start recording');
        fireEvent.click(btn);
        expect(onStartStop).toHaveBeenCalledOnce();
    });
});
