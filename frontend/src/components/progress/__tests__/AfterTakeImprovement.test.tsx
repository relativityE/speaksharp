import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AfterTakeImprovement } from '../AfterTakeImprovement';
import { ScoreBreakdown } from '../ScoreBreakdown';
import type { SessionImprovement as Improvement } from '@/services/progress/sessionImprovement';
import { SessionImprovement } from '../SessionImprovement';
import { breakdownProblem, openBreakdownInPage, readBreakdownInPage } from '../../../../../tests/live/helpers/rwtSessionImprovementShown';

const load = vi.hoisted(() => vi.fn());
vi.mock('@/services/progress/sessionImprovement', async (original) => ({
    ...await original<typeof import('@/services/progress/sessionImprovement')>(), loadSessionImprovement: load,
}));

const noteScoreShown = vi.hoisted(() => vi.fn());
vi.mock('@/services/conversionOutcome', () => ({ noteScoreShown }));

const COMPARISON = {
    status: 'comparison', score: 52, outOf: 100, average: 50, points: 2, earlierTakes: 2, skipped: 0, firstSession: false,
    reference: { filler: 50, pace: 50, pause: 50 }, current: { filler: 52, pace: 52, pause: 52 },
};
let client: QueryClient;
const show = (sessionId = 'take-1', ownerId = 'owner-1', reviewed = false) => (
    <QueryClientProvider client={client}><AfterTakeImprovement sessionId={sessionId} ownerId={ownerId} reviewed={reviewed} /></QueryClientProvider>
);
const value = () => screen.getByTestId('after-take-improvement-value');
const detail = () => screen.getByTestId('after-take-improvement-detail');

describe('#51 — Session improvement right after recording', () => {
    beforeEach(() => { vi.useFakeTimers(); load.mockReset(); client = new QueryClient(); });
    afterEach(() => { client.clear(); vi.useRealTimers(); });

    it('shows the score and its points for exactly this take and owner', async () => {
        load.mockResolvedValue(COMPARISON);
        render(show());
        expect(value()).toHaveTextContent('—');
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('52 / 100');
        expect(detail()).toHaveTextContent(/^\+2 pts vs\. your recent average \(50\)$/);
        expect(load.mock.calls).toEqual([['take-1', 'owner-1']]);
    });

    describe('the conversion count hears a score only once it is on screen', () => {
        type Seen = { element: Element; scroll: (isIntersecting: boolean) => void; live: boolean };
        let watched: Seen[];
        const original = globalThis.IntersectionObserver;
        beforeEach(() => {
            noteScoreShown.mockReset(); watched = [];
            globalThis.IntersectionObserver = class {
                own: Seen[] = [];
                constructor(readonly callback: IntersectionObserverCallback) {}
                observe(element: Element) {
                    // Deliberately still callable after disconnect: a callback the browser had already queued.
                    const seen: Seen = { element, live: true, scroll: (isIntersecting) => this.callback([{ target: element, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver) };
                    this.own.push(seen); watched.push(seen);
                }
                disconnect() { for (const seen of this.own) seen.live = false; }
                unobserve() {} takeRecords() { return []; }
            } as unknown as typeof IntersectionObserver;
        });
        afterEach(() => { globalThis.IntersectionObserver = original; });
        const loaded = async (view: Parameters<typeof render>[0]) => { const shown = render(view); await act(async () => { await vi.advanceTimersByTimeAsync(10); }); return shown; };

        it('below the fold it says nothing; scrolled to, it says this take and this result, once', async () => {
            load.mockResolvedValue(COMPARISON);
            await loaded(show());
            expect(value()).toHaveTextContent('52 / 100');
            expect(watched.map(({ element }) => element)).toEqual([value()]);
            watched[0].scroll(false);
            expect(noteScoreShown).not.toHaveBeenCalled();
            watched[0].scroll(true); watched[0].scroll(true);
            expect(noteScoreShown.mock.calls).toEqual([['take-1', COMPARISON]]);
            expect(watched[0].live).toBe(false);
        });

        it('NEGATIVE CONTROL: without a score there is nothing to see, on screen or not', async () => {
            load.mockResolvedValue({ status: 'unavailable', tooShort: true });
            await loaded(show());
            expect(watched).toEqual([]);
            expect(noteScoreShown).not.toHaveBeenCalled();
        });

        it('a score that changes while on screen is said again, so 80 becoming 100 after coaching still counts', async () => {
            const partial = { ...COMPARISON, outOf: 80 };
            load.mockResolvedValueOnce(partial).mockResolvedValue(COMPARISON);
            const { rerender } = await loaded(show());
            watched[0].scroll(true);
            rerender(show('take-1', 'owner-1', true));
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
            watched[watched.length - 1].scroll(true);
            expect(noteScoreShown.mock.calls).toEqual([['take-1', partial], ['take-1', COMPARISON]]);
        });

        it('NEGATIVE CONTROL: after the card leaves, or shows the next take, the old score can no longer be counted', async () => {
            load.mockImplementation(async (sessionId: string) => ({ ...COMPARISON, score: sessionId === 'take-1' ? 52 : 61 }));
            const { rerender, unmount } = await loaded(show());
            rerender(show('take-2'));
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
            watched[0].scroll(true);
            expect(noteScoreShown).not.toHaveBeenCalled();
            watched[watched.length - 1].scroll(true);
            expect(noteScoreShown.mock.calls.map(([take, result]) => [take, result.score])).toEqual([['take-2', 61]]);
            noteScoreShown.mockClear(); watched = [];
            rerender(show('take-3'));
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
            unmount();
            for (const seen of watched) seen.scroll(true);
            expect([watched.length > 0, noteScoreShown.mock.calls]).toEqual([true, []]);
        });

        it('a browser without the observer goes by where the number is', async () => {
            load.mockResolvedValue(COMPARISON);
            globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
            const at = (top: number) => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 20 } as DOMRect);
            const below = at(window.innerHeight + 10);
            (await loaded(show())).unmount();
            expect(noteScoreShown).not.toHaveBeenCalled();
            below.mockRestore();
            const inside = at(10);
            await loaded(show('take-2'));
            inside.mockRestore();
            expect(noteScoreShown.mock.calls).toEqual([['take-2', COMPARISON]]);
        });
    });

    it('stays neutral while the evaluation is still being written, then shows the number', async () => {
        load.mockResolvedValueOnce({ status: 'unavailable' }).mockResolvedValue(COMPARISON);
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(screen.getByTestId('after-take-improvement')).toHaveAttribute('data-state', 'checking');
        expect(detail()).toHaveTextContent('Checking your newest session…');
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(value()).toHaveTextContent('52 / 100');
    });

    it('CR-6: one failed read while the page settles is read again, not reported', async () => {
        load.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(COMPARISON);
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(value()).toHaveTextContent('52 / 100');
    });

    it('NEGATIVE CONTROL: without comparable evidence it gives the reason, never a number, and stops reading', async () => {
        load.mockResolvedValue({ status: 'unavailable' });
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(value()).toHaveTextContent(/^—$/);
        expect(detail()).toHaveTextContent('No score for this session. A score needs at least 30 seconds and 75 words, with pace, pauses and fillers measured. Your first scored session sets your baseline.');
        expect(load).toHaveBeenCalledTimes(6);
    });

    it('a first take says its baseline is set; a failed read says so', async () => {
        load.mockResolvedValueOnce({ status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } });
        const { unmount } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('40 / 100');
        expect(detail()).toHaveTextContent(/^First session sets your baseline$/);
        expect(screen.getByTestId('baseline-assessment-explainer')).toHaveTextContent('This is a delivery assessment, not a change from an earlier session.');
        unmount();
        load.mockReset().mockRejectedValue(new Error('offline'));
        render(show('take-2'));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(load).toHaveBeenCalledTimes(6);
        expect(value()).toHaveTextContent(/^—$/);
        expect(detail()).toHaveTextContent('Session improvement couldn’t load. You can see it in Progress.');
    });

    it.each([['take', 'take-2', 'owner-1'], ['owner', 'take-1', 'owner-2']])('NEGATIVE CONTROL: a change of %s stops the earlier re-reading', async (_n, sessionId, ownerId) => {
        load.mockResolvedValue({ status: 'unavailable' });
        const { rerender } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        rerender(show(sessionId, ownerId));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(load.mock.calls.filter(([s, o]) => s === 'take-1' && o === 'owner-1')).toHaveLength(1);
    });

    it.each([COMPARISON, { status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } }])('agrees with the reopened take on Progress: the same score and the same line (%j)', async (result) => {
        load.mockResolvedValue(result);
        const { unmount } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        const now = `${value().textContent} · ${detail().textContent}`;
        unmount();
        render(<QueryClientProvider client={client}><SessionImprovement sessionId="take-1" ownerId="owner-1" history="previous" historyPending={false} /></QueryClientProvider>);
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        const reopened = screen.getByTestId('session-improvement').textContent!;
        expect(reopened).toContain(now);
    });

    it('NEGATIVE CONTROL: the next take never shows the previous take\'s score', async () => {
        load.mockResolvedValueOnce(COMPARISON).mockReturnValue(new Promise(() => {}));
        const { rerender } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('52 / 100');
        rerender(show('take-2'));
        expect(value()).toHaveTextContent(/^—$/);
    });

    describe('PO 2026-12-27: Open Mic transcript points arrive with the AI feedback', () => {
        const delivery = { filler: 100, pace: 100, pause: 100 };
        const measured = { fillers: 0, fillersPerMin: 0, wpm: 140, silencePercent: 12, pausesPerMin: 9, pauseMethod: 'whole_recording' as const };
        const OF_80 = { status: 'baseline', score: 80, outOf: 80, firstSession: true, current: delivery, measured };
        const OF_100 = { ...OF_80, score: 96, outOf: 100, current: { ...delivery, content: 80 } };
        const settle = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        const note = () => screen.queryByTestId('score-partial-total');

        it('U17: says so when coaching was on but unavailable, and only beside a score out of 80', async () => {
            const card = (sessionId: string) => (
                <QueryClientProvider client={client}><AfterTakeImprovement sessionId={sessionId} ownerId="owner-1" coachingUnavailable /></QueryClientProvider>
            );
            load.mockResolvedValueOnce(OF_80).mockResolvedValue(OF_100);
            const { rerender } = render(card('take-1'));
            await settle();
            expect(value()).toHaveTextContent('80 / 80');
            expect(note()?.textContent).toBe('Out of 80: AI coaching unavailable.');
            expect(note()?.querySelector('svg.lucide-cloud-off[aria-hidden="true"]')).not.toBeNull();
            rerender(card('take-2'));
            await settle();
            expect(value()).toHaveTextContent('96 / 100');
            expect(note()).toBeNull();
        });

        it('is out of 80 and says why, then out of 100 once the feedback is shown', async () => {
            load.mockResolvedValueOnce(OF_80).mockResolvedValue(OF_100);
            const { rerender } = render(show());
            await settle();
            expect(value()).toHaveTextContent('80 / 80');
            expect(note()).toHaveTextContent('Out of 80: AI feedback has not scored this transcript.');
            expect(note()?.querySelector('svg'), 'nothing is down, so no fault icon').toBeNull();
            rerender(show('take-1', 'owner-1', true));
            await settle();
            expect(value()).toHaveTextContent('96 / 100');
            expect(note()).toBeNull();
            await settle(60_000);
            expect(load).toHaveBeenCalledTimes(2);
        });

        it.each([['80 / 80', OF_80], ['96 / 100', OF_100]])('the nightly reads the points behind %s from the real card, and they add up', async (label, result) => {
            load.mockResolvedValue(result);
            render(show());
            await settle();
            let pressed = false;
            await act(async () => { pressed = openBreakdownInPage('[data-testid="after-take-improvement"]'); await vi.advanceTimersByTimeAsync(10); });
            expect(pressed).toBe(true);
            expect(value()).toHaveTextContent(label);
            const read = readBreakdownInPage();
            expect(breakdownProblem(label, read)).toBeNull();
            expect(breakdownProblem('95 / 100', read)).not.toBeNull();
        });

        it('a read already on its way when the feedback arrives cannot leave the old total on screen', async () => {
            let answerOld: (r: unknown) => void = () => {};
            load.mockReturnValueOnce(new Promise((r) => { answerOld = r; })).mockResolvedValue(OF_100);
            const { rerender } = render(show());
            await settle();
            rerender(show('take-1', 'owner-1', true));
            answerOld(OF_80);
            await settle();
            expect(value()).toHaveTextContent('96 / 100');
        });

        it.each([['the feedback did not score the transcript', () => load.mockResolvedValue(OF_80)], ['the second read fails', () => load.mockRejectedValue(new Error('offline'))]])(
            'NEGATIVE CONTROL: when %s it stays out of 80, with the reason', async (_n, second) => {
                load.mockResolvedValueOnce(OF_80);
                const { rerender } = render(show());
                await settle();
                second();
                rerender(show('take-1', 'owner-1', true));
                await settle(60_000);
                expect(value()).toHaveTextContent('80 / 80');
                expect(note()).toBeVisible();
                expect(detail()).toHaveTextContent('First session sets your baseline');
            });

        it('NEGATIVE CONTROL: a take already reviewed when it appears is read once, and the next take waits for its own feedback', async () => {
            load.mockResolvedValue(OF_100);
            const { rerender } = render(show('take-1', 'owner-1', true));
            await settle();
            rerender(show('take-2', 'owner-1', false));
            await settle();
            expect(load.mock.calls.map(([s]) => s)).toEqual(['take-1', 'take-2']);
        });
    });
});

describe('what makes up the 100 points (PO 2026-12-27)', () => {
    const measured = { fillers: 8, fillersPerMin: 7.2, wpm: 118, silencePercent: 18.4, pausesPerMin: 13.3, pauseMethod: 'whole_recording' as const };
    const openMic = { status: 'baseline', score: 53, outOf: 80, firstSession: true, current: { filler: 28, pace: 80, pause: 100 }, measured } satisfies Improvement;
    const show = (improvement: Improvement | undefined) => { render(<ScoreBreakdown improvement={improvement}>my score</ScoreBreakdown>); return screen.getByRole('button', { name: 'my score' }); };
    it('hovering the score shows each part, its own number and a sum equal to the score', async () => {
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
        await waitFor(() => expect(screen.queryByTestId('score-breakdown')).toBeNull());
    });
    it('the mouse can move onto the breakdown to scroll it; it closes once the mouse leaves both', async () => {
        const score = show(openMic);
        fireEvent.pointerEnter(score, { pointerType: 'mouse' });
        const breakdown = screen.getByTestId('score-breakdown');
        // It never grows past the room on screen, and what does not fit can be reached by mouse, touch or keyboard.
        expect(breakdown).toHaveClass('max-h-[var(--radix-popover-content-available-height)]', 'overflow-y-auto');
        expect(breakdown).toHaveAttribute('tabindex', '0');
        fireEvent.pointerLeave(score, { pointerType: 'mouse' });
        fireEvent.pointerEnter(breakdown, { pointerType: 'mouse' });
        await new Promise(done => setTimeout(done, 300));
        expect(screen.getByTestId('score-breakdown')).toBeInTheDocument();
        fireEvent.pointerLeave(breakdown, { pointerType: 'mouse' });
        await waitFor(() => expect(screen.queryByTestId('score-breakdown')).toBeNull());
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
