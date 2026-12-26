import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { PracticeLoopReviewPair } from '../PracticeLoopReviewPair';
import type { SavedNextAction } from '@/services/review/savedNextAction';

const PACE: SavedNextAction = { kind: 'pace', reasonCode: 'PACE_TOO_FAST', measuredWpm: 172, targetWpm: 150, copy: 'Slow toward 150 words per minute' };
const FOCUS: SavedNextAction = { kind: 'focus_coverage', missed: [{ number: 2, label: 'Our price', tip: 'Say it right after “The need”.' }, { number: 4, label: 'The ask', tip: 'Say it before you close.' }], detected: 1, total: 4 };

describe('PracticeLoopReviewPair (#1258 G20 — one component, both places)', () => {
    it('R3 #2176 / #2187: the saved action heads the next run, with its measured fact, evidence and the action inside it, and no second AI action', () => {
        render(<PracticeLoopReviewPair whatWorked="Clear opening." whatToTryNext="Pause instead of um." evidence={['6.2 filler words a minute, above your target.']} action={<button type="button">Go</button>} nextAction={{ sessionId: 'take-1', action: PACE }} testId="pair" />);
        expect(screen.getByRole('heading', { name: 'What went well' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { name: 'What to improve' })).toHaveLength(1);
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
        expect(screen.getByTestId('review-next-action-title')).toHaveTextContent('Make these points next run: “Our price” and “The ask”.');
        expect(screen.getByTestId('review-next-action-measure')).toHaveTextContent('This take: 1 of 4 points detected.');
        // Item 7c: one short tip per missed point, inside the ONE action.
        expect(screen.getAllByTestId('review-next-action-tip').map((el) => el.textContent)).toEqual([
            '“Our price”: Say it right after “The need”.', '“The ask”: Say it before you close.',
        ]);
        expect(screen.getAllByTestId('review-next-action')).toHaveLength(1);
        expect(screen.getByTestId('review-next-action')).not.toHaveTextContent(/words per minute/);
    });
    it('#40/#43: no saved action → both feedback headings, no AI tip; one honest no-step state, evidence, the action and "What went well" stay', () => {
        render(<PracticeLoopReviewPair whatWorked="Clear opening." whatToTryNext="Pause instead of um." evidence={['6.2 filler words a minute.']} action={<button type="button">Go</button>} nextAction={null} />);
        expect(screen.queryByTestId('review-next-action')).not.toBeInTheDocument();
        // PO 2026-12-24 (#43): the two feedback headings are the same in every settled state; the reason below stays honest.
        expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['What to improve', 'What went well']);
        // PO 2026-12-23 (#40): no saved measurable action → the AI's unverified tip is hidden; one honest state.
        expect(screen.queryByTestId('review-try-next')).toBeNull();
        expect(screen.queryByText('Pause instead of um.')).toBeNull();
        expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent('No measured next step for this take.');
        expect(screen.getByTestId('review-evidence')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument();
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent('Clear opening.');
    });
    it('PO 2026-12-26: a long recording says coaching used only its first part; any other take says nothing', () => {
        const { rerender } = render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="b" nextAction={{ sessionId: 'take-1', action: PACE }} firstPartOnly />);
        expect(screen.getByTestId('review-first-part-only')).toHaveTextContent('AI coaching read only the first part of your transcript. Your delivery measurements use the full recording.');
        rerender(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="b" nextAction={{ sessionId: 'take-1', action: PACE }} />);
        expect(screen.queryByTestId('review-first-part-only')).toBeNull();
    });
    it('item 7a: a known reason replaces the ordinary no-step line', () => {
        render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="b" nextAction={null} noActionReason="Checked by keywords only." />);
        expect(screen.getByTestId('review-no-measured-step')).toHaveTextContent(/^Checked by keywords only\.$/);
    });
    it('#1474 (Sam 6242062148): the prescription, its evidence and its action come BEFORE "What went well" in DOM order', () => {
        render(<PracticeLoopReviewPair whatWorked="Clear opening." whatToTryNext="Pause instead of um." evidence={['6.2 filler words a minute.']} action={<button type="button">Go</button>} nextAction={{ sessionId: 'take-1', action: PACE }} />);
        const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        const wentWell = screen.getByRole('heading', { name: 'What went well' });
        // Reading order (headings as a screen reader lists them) and focus order (the one action) both put the next run first.
        expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['What to improve', 'What went well']);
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

describe('PO 2026-12-23 (A9): "What went well" is a blue AI-coaching card', () => {
    it('renders the blue card, the lighter-blue heading and the "AI coaching" label, with its text unchanged', () => {
        render(<PracticeLoopReviewPair whatWorked="You named the price early." whatToTryNext="Pause before the number." nextAction={null} whatWorkedSource="ai" />);
        const card = screen.getByTestId('review-what-went-well-card');
        expect(card.className).toContain('bg-[var(--brand-coach-ground)]');
        expect(within(card).getByRole('heading', { name: 'What went well' }).className).toContain('text-[var(--brand-coach-heading)]');
        expect(screen.getByTestId('review-what-went-well-source')).toHaveTextContent('AI coaching');
        expect(screen.getByTestId('review-what-went-well')).toHaveTextContent(/^You named the price early\.$/);
        // NEGATIVE CONTROL: never green (green means a detected point) and not the old grey card.
        expect(card.className).not.toMatch(/success|green|bg-ink-raised/);
    });

    it('NEGATIVE CONTROL: without an AI source, no "AI coaching" label is shown', () => {
        render(<PracticeLoopReviewPair whatWorked="You named the price early." whatToTryNext="Pause before the number." nextAction={null} />);
        expect(screen.getByTestId('review-what-went-well')).toBeInTheDocument();
        expect(screen.queryByTestId('review-what-went-well-source')).toBeNull();
        expect(screen.queryByText('AI coaching')).toBeNull();
    });
});

describe('PO 2026-12-23 (#40): exactly one action per take', () => {
    const actionCount = () => screen.queryAllByTestId('review-next-action').length + screen.queryAllByTestId('review-try-next').length;

    it('a verified same-target AI tip IS the one action, attributed, with the saved measure kept', () => {
        render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="Slow down a little next run." nextAction={{ sessionId: 'take-1', action: PACE }} />);
        expect(screen.getByTestId('review-next-action-title')).toHaveTextContent('Slow down a little next run.');
        expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-source', 'ai');
        expect(screen.getByTestId('review-next-action-source')).toHaveTextContent('AI coaching');
        expect(screen.getByTestId('review-next-action-measure')).toHaveTextContent('This take: 172 words per minute.');
        expect(actionCount()).toBe(1);
    });

    it.each(['Speed up a little next run.', "Don't slow down.", 'Slow down and add more pauses.'])(
        'a contradictory, negated or multi-target tip (%s) falls back to the saved action and is not shown', (tip) => {
            render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext={tip} nextAction={{ sessionId: 'take-1', action: PACE }} />);
            expect(screen.getByTestId('review-next-action-title')).toHaveTextContent('Slow toward 150 words per minute.');
            expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-source', 'app');
            expect(screen.queryByTestId('review-next-action-source')).toBeNull();
            expect(screen.queryByText(tip)).toBeNull();
            expect(actionCount()).toBe(1);
        });

    it('a Focus tip is never the action, even when it names a missed point', () => {
        render(<PracticeLoopReviewPair whatWorked="a" whatToTryNext="Cover point 2 next run." nextAction={{ sessionId: 'take-2', action: FOCUS }} />);
        expect(screen.getByTestId('review-next-action')).toHaveAttribute('data-next-action-source', 'app');
        expect(actionCount()).toBe(1);
    });
});
