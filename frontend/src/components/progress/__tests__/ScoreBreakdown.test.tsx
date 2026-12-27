import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ScoreBreakdown } from '../ScoreBreakdown';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';

const measured = { fillers: 8, fillersPerMin: 7.2, wpm: 118, silencePercent: 18.4, pausesPerMin: 13.3 };
const openMic = { status: 'baseline', score: 53, outOf: 80, firstSession: true, current: { filler: 28, pace: 80, pause: 100 }, measured } satisfies SessionImprovement;
const show = (improvement: SessionImprovement | undefined) => { render(<ScoreBreakdown improvement={improvement}>my score</ScoreBreakdown>); return screen.getByRole('button', { name: 'my score' }); };

describe('what makes up the 100 points (PO 2026-12-27)', () => {
    it('hovering the score shows each part, its own number and a sum equal to the score', () => {
        const score = show(openMic);
        expect(screen.queryByTestId('score-breakdown')).toBeNull();
        fireEvent.pointerEnter(score, { pointerType: 'mouse' });
        expect(screen.getByTestId('score-part-filler')).toHaveTextContent('8 / 308 detected, 7.2 a minute');
        expect(screen.getByTestId('score-part-pause')).toHaveTextContent('25 / 2518% silence, 13.3 pauses a minute');
        expect(screen.getByTestId('score-part-pace')).toHaveTextContent('20 / 25118 words a minute');
        expect(screen.getByTestId('score-sum')).toHaveTextContent('8 + 25 + 20 = 53 / 80');
        expect(screen.getByTestId('score-breakdown')).toHaveTextContent('What makes up the 80 points');
        expect(screen.getByTestId('score-breakdown')).toHaveTextContent('Transcript: not scored, so this session is out of 80. AI feedback scores the other 20 when it is on');
        fireEvent.pointerLeave(score, { pointerType: 'mouse' });
        expect(screen.queryByTestId('score-breakdown')).toBeNull();
    });
    it('a tap opens it too; a Focus Points take also shows its transcript points; zero fillers is best effort', () => {
        fireEvent.click(show({ ...openMic, score: 88, outOf: 100, current: { filler: 100, pace: 80, pause: 100, content: 62.5 }, measured: { ...measured, fillers: 0, fillersPerMin: 0 } }));
        expect(screen.getByTestId('score-part-filler')).toHaveTextContent('30 / 300 detected, best effort');
        expect(screen.getByTestId('score-part-content')).toHaveTextContent('Transcript13 / 20');
        expect(screen.getByTestId('score-breakdown')).not.toHaveTextContent('not scored');
        expect(screen.queryAllByTestId('score-transcript-line')).toEqual([]);
    });
    it('an Open Mic take AI feedback judged shows what its transcript earned and why', () => {
        fireEvent.click(show({ ...openMic, score: 67, outOf: 100, current: { ...openMic.current, content: 70 }, measured: { ...measured, transcript: { main_idea: 'clear', support: 'partly', ending: 'partly' } } }));
        expect(screen.getByTestId('score-part-content')).toHaveTextContent('Transcript14 / 20');
        expect(screen.getAllByTestId('score-transcript-line').map(line => line.textContent)).toEqual([
            'Main idea 8 / 8: easy to find', 'Support 4 / 8: only a little backs it up', 'Ending 2 / 4: closes without a clear conclusion']);
        expect(screen.getByTestId('score-sum')).toHaveTextContent('8 + 25 + 20 + 14 = 67 / 100');
    });
    it('without a score it shows what each part is worth and no earned points', () => {
        fireEvent.click(show({ status: 'unavailable' }));
        expect(screen.getByTestId('score-breakdown')).toHaveTextContent('Filler words 30 + Pauses 25 + Pace 25 + Transcript 20 = 100');
        expect(screen.queryByTestId('score-sum')).toBeNull();
    });
});
