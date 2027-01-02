/**
 * #1258 D6/D7/D8 (Rev 2 §5.7–5.8) — Progress Trends: collapsed rows whose summaries come from the same points the chart
 * draws, and Filler words as COUNTS for the two newest measured sessions.
 */
import { render, screen, fireEvent, within } from '../../../../tests/support/test-utils';
import { describe, it, expect, beforeAll, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import type { PracticeSession } from '@/types/session';
import { getSessionAnalysisMetrics } from '@/utils/sessionAnalysis';
import type { TrendDataPoint } from '../trendMetrics';
import { trendSummary } from '../trendSummary';
import { FillerWordsBreakdown } from '../FillerWordsBreakdown';
import { fillerBreakdownModel, fillerSummary } from '../fillerBreakdown';
import { TrendsCard } from '../TrendsCard';

// #1472: `weekly` is per-test so the loading/unavailable summaries can be asserted; the default is the complete week.
const COMPLETE_WEEK = { status: 'complete', count: 3, activity: [{ day: 'Mon', sessions: 2 }, { day: 'Tue', sessions: 1 }] };
const weeklyState = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/hooks/useAnalytics', () => ({
    useAnalytics: () => ({ weekly: weeklyState.value, loading: false, error: null }),
}));

weeklyState.value = COMPLETE_WEEK;

global.ResizeObserver = class ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
};
beforeAll(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        width: 600, height: 240, top: 0, left: 0, bottom: 240, right: 600, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
});

const point = (i: number, values: Partial<Pick<TrendDataPoint, 'wpm' | 'clarity' | 'pauses'>>): TrendDataPoint => ({
    i, dayLabel: '', createdAt: new Date(2026, 9, i + 1, 12).toISOString(), product: 'open_mic',
    wpm: null, clarity: null, fillers: null, pauses: null, ...values,
});

const PAUSES = { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 1.2 };
let seq = 0;
const session = (day: number, filler_counts: unknown): PracticeSession => ({
    id: `s${++seq}`, user_id: 'u', created_at: new Date(2026, 9, day, 18, 12).toISOString(), duration: 60,
    wpm: 120, clarity_score: 95, pause_metrics: PAUSES, product: 'open_mic',
    filler_counts: filler_counts as PracticeSession['filler_counts'],
});

describe('#1258 D7/D8 trendSummary reads the points the chart draws', () => {
    it('fewer than three measured points: "After k more sessions" (k counts only measured points)', () => {
        expect(trendSummary('pauses', [point(0, { pauses: 2 }), point(1, {}), point(2, { pauses: 1 }), point(3, {})])).toBe('After 1 more session');
        expect(trendSummary('wpm', [])).toBe('After 3 more sessions');
    });
    it('pace, pauses and clarity summaries', () => {
        const pts = [point(0, { wpm: 99, pauses: 1, clarity: 98 }), point(1, { wpm: 100, pauses: 2, clarity: 100 }), point(2, { wpm: 102, pauses: 2.5, clarity: 99 })];
        expect(trendSummary('wpm', pts)).toBe('Avg 100 wpm');
        expect(trendSummary('pauses', pts)).toBe('Avg 1.8 / min');
        expect(trendSummary('clarity', pts)).toBe('Steady at 98–100%');
        expect(trendSummary('clarity', [point(0, { clarity: 70 }), point(1, { clarity: 90 }), point(2, { clarity: 80 })])).toBe('Avg 80%');
    });
});

describe('#1258 D6 Filler words: counts for the two newest measured sessions', () => {
    it('CASUALTY: a not-measured session (null / absent / invalid) is never latest or previous', () => {
        const newest = session(7, null);
        const invalid = session(6, { not_a_key: 3 });
        const measured = session(5, { um: 2 });
        const emptyMap = session(3, {}); // #1472: an empty map alone is not a measured zero
        const older = session(2, { uh: 1 });
        const model = fillerBreakdownModel([newest, invalid, measured, emptyMap, older]);
        expect(model.latest?.id).toBe(measured.id);
        expect(model.previous?.id).toBe(older.id);
        // The count is not from the newest take, so neither place may call it "your latest session".
        expect(fillerSummary(model)).toBe('2 in your latest measured session');
        render(<FillerWordsBreakdown model={model} />);
        expect(screen.getByText('2 in your latest measured session')).toBeInTheDocument();
        expect(screen.getByRole('columnheader', { name: /\(latest measured\)/ })).toBeInTheDocument();
        // control: a skipped OLDER take changes nothing about which one is latest.
        expect(fillerSummary(fillerBreakdownModel([measured, emptyMap, older]))).toBe('2 in your latest session');
    });

    it('#1818: the session before is not set beside the latest when its fillers were counted in a different way', () => {
        const latest = { ...session(7, { um: 12 }), pause_metrics: { fillerPass: 1 } };
        const plain = session(5, { um: 4 });
        const model = fillerBreakdownModel([latest, plain, { ...session(3, { um: 6 }), pause_metrics: { fillerPass: 1 } }]);
        expect(model.latest?.count, 'its own count is kept').toBe(12);
        expect(model.previous, 'and no older take stands in for it').toBeNull();
        expect(model.previousCountedDifferently).toBe(true);
        render(<FillerWordsBreakdown model={model} />);
        expect(screen.getByTestId('filler-method-differs')).toHaveTextContent('so they aren’t compared');
        const same = fillerBreakdownModel([latest, { ...plain, pause_metrics: { fillerPass: 1 } }]);
        expect(same.previous?.count, 'control: counted the same way').toBe(4);
        expect(same.previousCountedDifferently).toBeUndefined();
    });

    it('the headline is the session page count, and the rows add up to it (true fillers by default; you know counts — PO 2026-12-23)', () => {
        const latest = session(7, { um: 2, uh: 1, so: 3, you_know: 1 });
        const previous = session(1, { um: 1 });
        const model = fillerBreakdownModel([latest, previous]);
        expect(model.latest?.count).toBe(getSessionAnalysisMetrics(latest).fillerCount);
        expect(model.latest?.count).toBe(4);
        expect(model.rows.map((r) => [r.label, r.latest, r.previous])).toEqual([['Um', 2, 1], ['Uh', 1, 0], ['You know', 1, 0]]);
        expect(model.rows.reduce((sum, r) => sum + r.latest, 0)).toBe(model.latest?.count);
        expect(fillerSummary(model)).toBe('4 in your latest session');
    });

    it('with discourse markers opted in, the guide example renders: So 2 times / 1 time, You know 1 time / —', () => {
        const model = fillerBreakdownModel([session(7, { so: 2, you_know: 1 }), session(1, { so: 1 })], { includeDiscourseMarkers: true });
        render(<FillerWordsBreakdown model={model} />);
        const so = screen.getByTestId('filler-breakdown-row-so');
        expect(so.textContent?.replace(/\s+/g, ' ')).toBe('So2 times1 time');
        const youKnow = screen.getByTestId('filler-breakdown-row-you_know');
        expect(within(youKnow).getByRole('rowheader').textContent).toBe('You know');
        expect(youKnow.textContent).toContain('—');
        expect(screen.getAllByRole('row')).toHaveLength(3); // header + 2 rows; no all-dash row
        expect(screen.getByText('Times each word was said')).toBeInTheDocument();
        expect(screen.getByText('· counted, not per minute')).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/_|per min(?!ute)|\d\.\d/);
    });

    it('CASUALTY #1472 (Browser PM 6102458581): discourse-only sessions are NOT a true-filler zero — never "No filler words detected"', () => {
        // Observing a discourse marker the default tier excludes never authorizes a clean claim (the live review withholds it).
        const model = fillerBreakdownModel([session(7, { like: 2 }), session(1, { so: 4 })]);
        expect([model.latest, model.previous]).toEqual([null, null]);
        render(<FillerWordsBreakdown model={model} />);
        expect(screen.queryByText(/No filler words detected/)).toBeNull();
        expect(fillerSummary(model)).toBe('');
    });

    it('CONTROL (opt-in): with discourse markers counted, the same sessions are observed positive counts', () => {
        const model = fillerBreakdownModel([session(7, { like: 2 }), session(1, { so: 4 })], { includeDiscourseMarkers: true });
        expect([model.latest?.count, model.previous?.count]).toEqual([2, 4]);
    });

    it('CONTROL (mixed): a positive true-filler count is measured; a discourse-only neighbour is skipped by default', () => {
        const model = fillerBreakdownModel([session(7, { um: 1, like: 2 }), session(5, { like: 3 }), session(1, { uh: 2 })]);
        expect([model.latest?.count, model.previous?.count]).toEqual([1, 2]);
    });

    it('#1254: a two-zero breakdown names its scope as the last two MEASURED sessions (unmeasured ones are skipped)', () => {
        // Not producible by fillerBreakdownModel today (measured means observed > 0); this pins the copy for a future
        // verified zero, built directly as a model.
        const zero = (id: string, createdAt: string) => ({ id, createdAt, count: 0, perWord: {} });
        render(<FillerWordsBreakdown model={{ latest: zero('a', '2026-10-07T18:12:00.000Z'), previous: zero('b', '2026-10-01T18:12:00.000Z'), rows: [] }} />);
        expect(screen.getByTestId('filler-breakdown-none')).toHaveTextContent('No filler words detected in your last two measured sessions.');
    });

    it('U22: a zero in the collapsed row names the one session it is about, and a skipped newer take changes that name', () => {
        const zero = { id: 'a', createdAt: '2026-10-07T18:12:00.000Z', count: 0, perWord: {} };
        expect(fillerSummary({ latest: zero, previous: null, rows: [] })).toBe('No filler words detected in your latest session');
        expect(fillerSummary({ latest: zero, previous: null, rows: [], newerUnmeasured: true })).toBe('No filler words detected in your latest measured session');
    });

    it('only one measured session: no comparison line and no second column', () => {
        render(<FillerWordsBreakdown model={fillerBreakdownModel([session(7, { um: 1 }), session(1, null)])} />);
        expect(screen.getByText('1 in your latest session')).toBeInTheDocument();
        expect(screen.queryByText(/in the one before/)).toBeNull();
        expect(screen.getAllByRole('columnheader')).toHaveLength(2);
        expect(screen.getByTestId('filler-breakdown-row-um').textContent).toBe('Um1 time');
    });
});

describe('#1258 D7 TrendsCard', () => {
    const data = [point(0, { wpm: 100, clarity: 99, pauses: null }), point(1, { wpm: 100, clarity: 100, pauses: null }), point(2, { wpm: 100, clarity: 98, pauses: null })];
    const sessions = [session(7, { um: 2 }), session(1, { um: 1 })];

    it('every row starts collapsed with a summary, and no chart is mounted until a row opens', () => {
        const { container } = render(<TrendsCard slideIds={['pace_trend', 'pause_trend', 'filler_words', 'clarity_trend']} trendData={data} sessions={sessions} />);
        const ids = ['pace_trend', 'pause_trend', 'filler_words', 'clarity_trend'];
        for (const id of ids) expect(screen.getByTestId(`trend-row-${id}`)).toHaveAttribute('aria-expanded', 'false');
        expect(container.querySelector('.recharts-wrapper')).toBeNull();
        expect(screen.getByTestId('trend-row-pace_trend').textContent).toContain('Avg 100 wpm');
        expect(screen.getByTestId('trend-row-pause_trend').textContent).toContain('After 3 more sessions');
        expect(screen.getByTestId('trend-row-clarity_trend').textContent).toContain('Clear Delivery (legacy diagnostic)');
        expect(screen.getByTestId('trend-row-filler_words').textContent).toContain('2 in your latest session');

        fireEvent.click(screen.getByTestId('trend-row-pace_trend'));
        expect(screen.getByTestId('trend-row-pace_trend')).toHaveAttribute('aria-expanded', 'true');
        expect(container.querySelector('.recharts-wrapper')).toBeTruthy();
    });

    it('opening Filler words shows the counted table', () => {
        render(<TrendsCard slideIds={['filler_words']} trendData={data} sessions={sessions} />);
        fireEvent.click(screen.getByTestId('trend-row-filler_words'));
        expect(screen.getByText('Times each word was said')).toBeInTheDocument();
        expect(screen.getByTestId('filler-breakdown-row-um').textContent).toBe('Um2 times1 time');
    });

    it('#1818: the filler table says the "uh" and "ah" counts are estimates only when it lists one of them', () => {
        const row = (key: string) => ({ key, label: key, latest: 1, previous: 0 });
        const latest = { id: 'a', createdAt: '2026-12-24T00:00:00.000Z', count: 1, perWord: {} };
        const { rerender } = render(<FillerWordsBreakdown model={{ latest, previous: null, rows: [row('um')] }} />);
        expect(screen.queryByTestId('filler-estimate-note')).toBeNull();
        rerender(<FillerWordsBreakdown model={{ latest, previous: null, rows: [row('um'), row('uh')] }} />);
        expect(screen.getByTestId('filler-estimate-note')).toHaveTextContent('counts are estimates');
    });

    it('weekly activity summarises this week\'s sessions', () => {
        weeklyState.value = COMPLETE_WEEK;
        render(<TrendsCard slideIds={['weekly_activity']} trendData={data} sessions={sessions} />);
        expect(screen.getByTestId('trend-row-weekly_activity').textContent).toContain('3 sessions this week');
    });

    it('#1472: a week still loading or unavailable states that, never a count from a partial page', () => {
        weeklyState.value = { status: 'loading' };
        const { unmount } = render(<TrendsCard slideIds={['weekly_activity']} trendData={data} sessions={sessions} />);
        expect(screen.getByTestId('trend-row-weekly_activity').textContent).toContain('Loading this week…');
        expect(screen.getByTestId('trend-row-weekly_activity').textContent).not.toMatch(/\d+ sessions? this week/);
        unmount();
        weeklyState.value = { status: 'unavailable' };
        render(<TrendsCard slideIds={['weekly_activity']} trendData={data} sessions={sessions} />);
        expect(screen.getByTestId('trend-row-weekly_activity').textContent).toContain('This week\'s count can\'t load right now');
        expect(screen.getByTestId('trend-row-weekly_activity').textContent).not.toMatch(/\d+ sessions? this week/);
        weeklyState.value = COMPLETE_WEEK;
    });
});

describe('overall score and Focus Points rows (acceptance criterion 27)', () => {
    const takes = [session(3, { um: 1 }), session(2, { um: 1 }), session(1, { um: 1 })];
    const ids = [...takes].reverse().map((s) => s.id);
    const ready = (patch: object = {}) => ({ status: 'ready' as const, trend: {
        scores: ids.map((sessionId, i) => ({ sessionId, score: [61, 70, 78][i] })), outOf: 100, scoresLeftOut: 0,
        points: ids.map((sessionId, i) => ({ sessionId, share: [25, 50, 100][i] })), hasFocusPoints: true, ...patch } });
    const show = (assessment: React.ComponentProps<typeof TrendsCard>['assessment']) =>
        render(<TrendsCard slideIds={['pace_trend']} trendData={[]} sessions={takes} assessment={assessment} />);

    it('come first, and say where each started and is now', () => {
        show(ready());
        const rows = screen.getAllByRole('button');
        expect(rows[0]).toHaveTextContent('Overall score');
        expect(rows[0]).toHaveTextContent('From 61 to 78 / 100');
        expect(rows[1]).toHaveTextContent('Focus Points made');
        expect(rows[1]).toHaveTextContent('From 25 to 100%');
        fireEvent.click(rows[0]);
        expect(screen.getByTestId('score-trend-chart')).toBeInTheDocument();
        fireEvent.click(rows[1]);
        expect(screen.getByTestId('points-trend-note')).toBeInTheDocument();
    });
    it('say a drop plainly, and name sessions left out', () => {
        show(ready({ scores: ids.map((sessionId, i) => ({ sessionId, score: [70, 66, 52][i] })), outOf: 80, scoresLeftOut: 2, hasFocusPoints: false, points: [] }));
        expect(screen.getByTestId('trend-row-score_trend')).toHaveTextContent('From 70 to 52 / 80');
        expect(screen.queryByTestId('trend-row-points_trend')).toBeNull();
        fireEvent.click(screen.getByTestId('trend-row-score_trend'));
        expect(screen.getByTestId('score-left-out-note')).toHaveTextContent('Left out: 2 sessions scored a different way');
    });
    it('too few, loading and failed are three different answers', () => {
        const { unmount } = show(ready({ scores: [{ sessionId: ids[0], score: 61 }] }));
        expect(screen.getByTestId('trend-row-score_trend')).toHaveTextContent('After 2 more sessions');
        unmount();
        const loading = show({ status: 'loading' });
        expect(screen.getByTestId('trend-row-score_trend')).toHaveTextContent('Loading');
        loading.unmount();
        show({ status: 'failed' });
        expect(screen.getByTestId('trend-row-score_trend')).toHaveTextContent('load right now');
    });
});
