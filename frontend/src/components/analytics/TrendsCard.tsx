/**
 * #1258 D7 — Trends on Progress: one card, one row per selected analysis tool, EVERY row collapsed on mount (not
 * persisted). A row shows its colour, title and a one-line summary; its chart is mounted only while the row is open,
 * so closed charts cost nothing.
 */
import React, { useMemo, useState } from 'react';
import { useAnalytics } from '@/hooks/useAnalytics';
import { plural, shortDate } from '@/lib/displayFormat';
import type { PracticeSession } from '@/types/session';
import { TrendChart } from './TrendChart';
import { metricConfig, type TrendDataPoint } from './trendMetrics';
import { fromToSummary, trendSummary } from './trendSummary';
import type { AssessmentTrend } from '@/services/progress/sessionImprovement';
import { FillerWordsBreakdown } from './FillerWordsBreakdown';
import { fillerBreakdownModel, fillerSummary } from './fillerBreakdown';
import { WeeklyActivityChart } from './WeeklyActivityChart';
import { LEGACY_CLEAR_DELIVERY_LABEL } from '@/components/progress/repeatOutcomeCopy';
import { CLARITY_METHOD_LEFT_OUT_COPY } from '@/contracts/fillerMethod';
import { PACE_PAUSE_LEFT_OUT_COPY } from '@/services/progress/pauseComparison';

interface TrendRow { id: string; title: string; color: string; summary: React.ReactNode; body: React.ReactNode }

const WeeklySummary: React.FC = () => {
    const { weekly } = useAnalytics();
    // #1472: a count only when it covers the week; never one derived from a partial page.
    if (weekly.status === 'loading') return <>Loading this week…</>;
    if (weekly.status === 'unavailable') return <>This week's count can't load right now</>;
    const n = weekly.activity.reduce((sum, d) => sum + (d.sessions || 0), 0);
    return <>{plural(n, 'session', 'sessions')} this week</>;
};

/** `loading` and `failed` are said as such: neither ever reads as too few sessions. */
export type AssessmentTrendView = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; trend: AssessmentTrend };

/** The listed sessions as chart points, oldest first, with one date label per day. */
function assessmentPoints(metric: 'score' | 'points', values: { sessionId: string; value: number }[], sessions: PracticeSession[]): TrendDataPoint[] {
    let previousDay = '';
    return values.flatMap(({ sessionId, value }) => {
        const session = sessions.find((s) => s.id === sessionId);
        return session ? [{ session, value }] : [];
    }).map(({ session, value }, i) => {
        const day = shortDate(session.created_at);
        const dayLabel = day !== previousDay ? day : '';
        previousDay = day;
        return { i, dayLabel, createdAt: session.created_at, product: session.product ?? null, wpm: null, clarity: null, fillers: null, pauses: null, [metric]: value };
    });
}

/** The two rows every focus shows first: the score, and the points made once there is a Focus Points take. */
function assessmentRows(view: AssessmentTrendView, sessions: PracticeSession[]): TrendRow[] {
    const score = { id: 'score_trend', title: 'Overall score', color: metricConfig.score.color };
    if (view.status !== 'ready') {
        const copy = view.status === 'loading' ? 'Loading…' : 'Can’t load right now';
        return [{ ...score, summary: copy, body: <p className="text-[14px] font-semibold text-neutral-secondary">{view.status === 'loading' ? copy : 'Your scores can’t load right now. Reload to try again.'}</p> }];
    }
    const { scores, outOf, scoresLeftOut, points, hasFocusPoints } = view.trend;
    const scoreData = assessmentPoints('score', scores.map((s) => ({ sessionId: s.sessionId, value: s.score })), sessions);
    const pointsData = assessmentPoints('points', points.map((p) => ({ sessionId: p.sessionId, value: p.share })), sessions);
    return [
        { ...score, summary: fromToSummary('score', scoreData, outOf === null ? '' : ` / ${outOf}`), body: (
            <>
                <TrendChart metric="score" data={scoreData} bare outOf={outOf ?? undefined} />
                {scoresLeftOut > 0 && (
                    <p data-testid="score-left-out-note" className="mt-2 text-[14px] font-semibold text-neutral-secondary">
                        Left out: {plural(scoresLeftOut, 'session', 'sessions')} scored a different way from your newest one.
                    </p>
                )}
            </>
        ) },
        ...(hasFocusPoints ? [{ id: 'points_trend', title: 'Focus Points made', color: metricConfig.points.color, summary: fromToSummary('points', pointsData, '%'), body: (
            <>
                <TrendChart metric="points" data={pointsData} bare />
                <p data-testid="points-trend-note" className="mt-2 text-[14px] font-semibold text-neutral-secondary">
                    Each take is measured against its own points. A point partly made counts half.
                </p>
            </>
        ) }] : []),
    ];
}

/** Pace and pauses share one rule: sessions measured another way than the newest one are left out, and the row says so. */
const PacePauseChart: React.FC<{ metric: 'wpm' | 'pauses'; data: TrendDataPoint[] }> = ({ metric, data }) => (
    <>
        <TrendChart metric={metric} data={data} bare />
        {data.some((p) => p.pacePausesMeasuredDifferently) && (
            <p data-testid={`${metric}-method-note`} className="mt-2 text-[14px] font-semibold text-neutral-secondary">{PACE_PAUSE_LEFT_OUT_COPY}</p>
        )}
    </>
);

interface TrendsCardProps {
    /** The selected focus's analysis tools, in order (`displayedAnalysisSlides`). */
    slideIds: string[];
    trendData: TrendDataPoint[];
    /** Newest first. */
    sessions: PracticeSession[];
    /** The score and points made across sessions; absent = not shown. */
    assessment?: AssessmentTrendView;
    /** Custom focus only: the existing analysis-tool picker, kept beside the heading. */
    headerAction?: React.ReactNode;
}

export const TrendsCard: React.FC<TrendsCardProps> = ({ slideIds, trendData, sessions, assessment, headerAction }) => {
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const toggle = (id: string) => setOpen((prev) => ({ ...prev, [id]: !prev[id] }));
    // The counting tier's default (true fillers), the same reading the session page shows.
    const fillerModel = useMemo(() => fillerBreakdownModel(sessions), [sessions]);

    const rows = [...(assessment ? assessmentRows(assessment, sessions) : []), ...slideIds.flatMap((id): TrendRow[] => {
        switch (id) {
            case 'pace_trend':
                return [{ id, title: 'Speaking pace', color: metricConfig.wpm.color, summary: trendSummary('wpm', trendData), body: <PacePauseChart metric="wpm" data={trendData} /> }];
            case 'pause_trend':
                return [{ id, title: 'Pause rhythm', color: metricConfig.pauses.color, summary: trendSummary('pauses', trendData), body: <PacePauseChart metric="pauses" data={trendData} /> }];
            case 'clarity_trend':
                return [{ id, title: LEGACY_CLEAR_DELIVERY_LABEL, color: metricConfig.clarity.color, summary: trendSummary('clarity', trendData), body: (
                    <>
                        <TrendChart metric="clarity" data={trendData} bare />
                        {trendData.some((p) => p.clarityCountedDifferently) && (
                            <p data-testid="clarity-method-note" className="mt-2 text-[14px] font-semibold text-neutral-secondary">{CLARITY_METHOD_LEFT_OUT_COPY}</p>
                        )}
                        {trendData.some((p) => p.clarityPacedDifferently) && (
                            <p data-testid="clarity-pace-method-note" className="mt-2 text-[14px] font-semibold text-neutral-secondary">{PACE_PAUSE_LEFT_OUT_COPY}</p>
                        )}
                    </>
                ) }];
            case 'filler_words':
                return [{ id, title: 'Filler words', color: metricConfig.fillers.color, summary: fillerSummary(fillerModel), body: <FillerWordsBreakdown model={fillerModel} /> }];
            case 'weekly_activity':
                return [{ id, title: 'Weekly activity', color: 'var(--brand-neutral-muted)', summary: <WeeklySummary />, body: <WeeklyActivityChart /> }];
            default:
                return [];
        }
    })];

    return (
        <section aria-labelledby="trends-h" className="space-y-3" data-testid="trends-card">
            <div className="flex items-center justify-between gap-3">
                <h2 id="trends-h" className="text-[20px] font-extrabold text-neutral-heading">Trends</h2>
                {headerAction}
            </div>
            <div className="overflow-hidden rounded-[14px] border border-neutral-border-strong bg-white">
                {rows.map((row, i) => {
                    const isOpen = Boolean(open[row.id]);
                    return (
                        <div key={row.id} className={i ? 'border-t border-neutral-border-soft' : ''}>
                            <button
                                type="button"
                                aria-expanded={isOpen}
                                aria-controls={`trend-${row.id}`}
                                onClick={() => toggle(row.id)}
                                data-testid={`trend-row-${row.id}`}
                                className="flex min-h-14 w-full items-center gap-3 px-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                                <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: row.color }} />
                                <span className="text-[16px] font-extrabold text-neutral-heading">{row.title}</span>
                                <span className="ml-auto text-right text-[14px] font-bold text-neutral-secondary">{row.summary}</span>
                                <span aria-hidden className="w-6 shrink-0 text-center text-[20px] font-bold text-neutral-secondary">{isOpen ? '−' : '+'}</span>
                            </button>
                            <div id={`trend-${row.id}`} hidden={!isOpen} className="px-5 pb-5 pt-1">{isOpen && row.body}</div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
};
