import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PracticeLoopReviewPair } from '../PracticeLoopReviewPair';
import type { SavedNextAction } from '@/services/review/savedNextAction';

const PACE: SavedNextAction = { kind: 'pace', reasonCode: 'PACE_TOO_FAST', measuredWpm: 172, targetWpm: 150, copy: 'Slow toward 150 words per minute' };
const FOCUS: SavedNextAction = { kind: 'focus_coverage', missedPoints: [2, 4], detected: 1, total: 4 };

describe('PracticeLoopReviewPair (#1258 G20 — one component, both places)', () => {
    it('R3 #2176 / #2187: the saved action heads the next run, with its measured fact, evidence and the action inside it, and no second AI action', () => {
        render(<PracticeLoopReviewPair whatWorked="Clear opening." whatToTryNext="Pause instead of um." evidence={['6.2 filler words a minute, above your target.']} action={<button type="button">Go</button>} nextAction={{ sessionId: 'take-1', action: PACE }} testId="pair" />);
        expect(screen.getByRole('heading', { name: 'What went well' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { name: 'Try this next run' })).toHaveLength(1);
        const block = screen.getByTestId('review-next-action');
        expect(block).toHaveClass('bg-signature');
        expect(block).toHaveAttribute('data-next-action-session', 'take-1');
        expect(screen.getByTestId('review-next-action-title')).toHaveTextContent('Slow toward 150 words per minute.');
        expect(screen.getByTestId('review-next-action-measure')).toHaveTextContent('This take: 172 words per minute.');
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Clear opening.');
        // #2187 (Sam): the coaching prompt still asks the AI for its own next step, so beside a saved action it is not shown
        // at all, under any heading; "What went well" stays.
        expect(screen.queryByTestId('review-try-next')).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Coach’s note' })).not.toBeInTheDocument();
        expect(screen.getByTestId('pair')).not.toHaveTextContent('Pause instead of um.');
        expect(screen.getByTestId('review-evidence')).toHaveTextContent('From this session6.2 filler words a minute, above your target.');
        expect(block).toContainElement(screen.getByRole('button', { name: 'Go' }));
    });
    it('R3 #2176: a Focus Points action names the missed points against the whole set', () => {
        render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="b" nextAction={{ sessionId: 'take-2', action: FOCUS }} />);
        expect(screen.getByTestId('review-next-action-title')).toHaveTextContent('Cover point 2 and point 4 next run.');
        expect(screen.getByTestId('review-next-action-measure')).toHaveTextContent('This take: 1 of 4 points detected.');
        expect(screen.getByTestId('review-next-action')).not.toHaveTextContent(/words per minute/);
    });
    it('R3 #2176: no saved action, no next-run heading; the coach\'s note, evidence, the action and "What went well" stay', () => {
        render(<PracticeLoopReviewPair whatWorked="Clear opening." whatToTryNext="Pause instead of um." evidence={['6.2 filler words a minute.']} action={<button type="button">Go</button>} nextAction={null} />);
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        expect(screen.queryAllByRole('heading', { name: /next run/i })).toHaveLength(0);
        expect(screen.getByTestId('review-try-next')).toHaveTextContent('Pause instead of um.');
        expect(screen.getByTestId('review-evidence')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument();
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Clear opening.');
    });
    it('#1474 (Sam 6242062148): the prescription, its evidence and its action come BEFORE "What went well" in DOM order', () => {
        render(<PracticeLoopReviewPair whatWorked="Clear opening." whatToTryNext="Pause instead of um." evidence={['6.2 filler words a minute.']} action={<button type="button">Go</button>} nextAction={{ sessionId: 'take-1', action: PACE }} />);
        const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        const wentWell = screen.getByRole('heading', { name: 'What went well' });
        // Reading order (headings as a screen reader lists them) and focus order (the one action) both put the next run first.
        expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Try this next run', 'What went well']);
        expect(follows(screen.getByTestId('review-next-action-title'), wentWell)).toBe(true);
        expect(follows(screen.getByTestId('review-evidence'), wentWell)).toBe(true);
        expect(follows(screen.getByRole('button', { name: 'Go' }), wentWell)).toBe(true);
    });
    it('no evidence and no action render neither', () => {
        render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="b" />);
        expect(screen.queryByTestId('review-evidence')).not.toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
});
