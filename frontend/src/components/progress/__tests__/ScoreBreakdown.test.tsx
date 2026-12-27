import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ScoreBreakdown } from '../ScoreBreakdown';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';

const measured = { fillers: 8, fillersPerMin: 7.2, wpm: 118, silencePercent: 18.4, pausesPerMin: 13.3 };
const openMic: SessionImprovement = { status: 'baseline', score: 65, firstSession: true, current: { filler: 28, pace: 80, pause: 100 }, measured };
const show = (improvement: SessionImprovement | undefined) => { render(<ScoreBreakdown improvement={improvement}>65 / 100</ScoreBreakdown>); return screen.getByRole('button', { name: '65 / 100' }); };

describe('what makes up the 100 points (PO 2026-12-27)', () => {
    it('hovering the score shows each part, its own number and a sum equal to the score', () => {
        const score = show(openMic);
        expect(screen.queryByTestId('score-breakdown')).toBeNull();
        fireEvent.pointerEnter(score, { pointerType: 'mouse' });
        expect(screen.getByTestId('score-part-filler')).toHaveTextContent('11 / 408 detected, 7.2 a minute');
        expect(screen.getByTestId('score-part-pause')).toHaveTextContent('30 / 3018% silence, 13.3 pauses a minute');
        expect(screen.getByTestId('score-part-pace')).toHaveTextContent('24 / 30118 words a minute');
        expect(screen.getByTestId('score-sum')).toHaveTextContent('11 + 30 + 24 = 65 / 100');
        expect(screen.getByTestId('score-breakdown')).toHaveTextContent('not scored in Open Mic');
        fireEvent.pointerLeave(score, { pointerType: 'mouse' });
        expect(screen.queryByTestId('score-breakdown')).toBeNull();
    });
    it('a tap opens it too; a Focus Points take also shows its transcript points; zero fillers is best effort', () => {
        fireEvent.click(show({ ...openMic, current: { filler: 100, pace: 80, pause: 100, content: 62.5 }, measured: { ...measured, fillers: 0, fillersPerMin: 0 } }));
        expect(screen.getByTestId('score-part-filler')).toHaveTextContent('30 / 300 detected, best effort');
        expect(screen.getByTestId('score-part-content')).toHaveTextContent('Transcript13 / 20');
        expect(screen.getByTestId('score-breakdown')).not.toHaveTextContent('not scored in Open Mic');
    });
    it('without a score it shows what each part is worth and no earned points', () => {
        fireEvent.click(show({ status: 'unavailable' }));
        expect(screen.getByTestId('score-breakdown')).toHaveTextContent('Open Mic: Filler words 40 + Pauses 30 + Pace 30 = 100');
        expect(screen.getByTestId('score-breakdown')).toHaveTextContent('Focus Points: Filler words 30 + Pauses 25 + Pace 25 + Transcript 20 = 100');
        expect(screen.queryByTestId('score-sum')).toBeNull();
    });
});
