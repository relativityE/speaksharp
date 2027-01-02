import React, { useState, useMemo, useCallback } from 'react';
import { getSessionById, getSessionHistory, resolveTranscriptView } from '@/lib/storage';
import { DASHBOARD_PAGINATION_LIMIT } from '@/config/env';
import { coachingReadsFirstPartOnly } from '@/services/review/coachingReach';
import { isValidMetric, formatDurationMinutes, NOT_ENOUGH_DATA } from '@/utils/metricValidity';
import { validateNextActionSignal } from '@/contracts/nextActionSignal';
import { NavLink } from 'react-router-dom';
import { TrendingUp, Clock, Layers, Download, Target, Gauge, BarChart, Settings, Activity, Mic, ChevronDown, AudioLines } from 'lucide-react';
import logger from '../lib/logger';
import { toast } from '@/lib/toast';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ProgressPanel } from '@/components/progress/ProgressPanel';
import { ScoreBreakdown } from '@/components/progress/ScoreBreakdown';
import type { GoalTake } from '@/services/progress/goalProgress';
import { countedFillerEvidence } from '@/contracts/fillerEvidence';
import { RepeatOriginSection } from '@/components/progress/RepeatOriginSection';
import { DropdownMenu, DropdownMenuContent, DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ErrorDisplay } from './ErrorDisplay';
import { generateSessionPdf } from '../lib/pdfGenerator';
import { authEpoch, currentOwnerId } from '@/services/loginSessionLog';
import { GoalsSection } from './analytics/GoalsSection';
import { InterruptedTakesSection, type InterruptedTakesReadFailed } from './analytics/InterruptedTakes';
import { SessionComparisonDialog } from './analytics/SessionComparisonDialog';
import { TrendsCard } from './analytics/TrendsCard';
import { pauseDenominatorSeconds } from '@/contracts/pauseMethod';
import { PACE_PAUSE_LEFT_OUT_COPY, pacesShareMethod, pausesShareMethod } from '@/services/progress/pauseComparison';
import { RemoveTranscript } from './analytics/RemoveTranscript';
import { LEGACY_CLEAR_DELIVERY_LABEL } from './progress/repeatOutcomeCopy';
import type { TrendDataPoint } from './analytics/trendMetrics';
import { FILLERS_MIXED_METHODS_COPY, sameFillerMethod } from '@/contracts/fillerMethod';
import { SavedFocusPointsCoverage } from './analytics/SavedFocusPointsCoverage';
import { loadSavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';
import { SavedPracticeLoopReview } from './analytics/SavedPracticeLoopReview';
import { ProgressHeader } from './analytics/ProgressHeader';
import { RuleCard } from './analytics/RuleCard';
import { metricConfig, type TrendMetric } from './analytics/trendMetrics';
import { trackSessionPdfDownloaded, type PdfSurface } from '@/services/reviewSurfaceTelemetry';
import { formatSessionRecordingMode } from '@/utils/engineLabels';
import { getSessionAnalysisMetrics, calculateRatePerMinute, ANALYTICS_THRESHOLDS } from '@/utils/sessionAnalysis';
import { calculateOverallStats, getSessionPauseCount } from '@/lib/analyticsUtils';
import { hasCompletePauseSnapshot, hasValidPauseEvidence } from '@/utils/metricValidity';
import { PRODUCT_LABEL, mmss, plural, shortDate, shortTime } from '@/lib/displayFormat';
import {
    decodePace,
    decodePauseRhythm,
    decodeFillers,
    decodeClarity,
    FILLER_NOTICEABLE_PER_MIN,
    getNarrativeSummary,
    type CoachingMetric,
} from '@/utils/coachingNarrative';

import type { PracticeSession, SessionProduct } from '@/types/session';
import type { InterruptedTake } from '@/lib/storage';
import type { UserProfile } from '@/types/user';
import type { AllTimeAggregate, OverallStats } from '@/types/analytics';
import { EmptyState } from '@/components/ui/EmptyState';
import { TEST_IDS } from '@/constants/testIds';
import { isPro as checkIsPro } from '@/constants/subscriptionTiers';
import { arePaymentsEnabled } from '@/config/appRuntimeConfig';
import { useQuery } from '@tanstack/react-query';
import { loadAssessmentTrend, loadLatestImprovement, TREND_SESSIONS, type SessionImprovement } from '@/services/progress/sessionImprovement';
import { DEFAULT_CUSTOM_PICKS, readCustomPicks, writeCustomPicks, type CustomAnalysisSlideId, type CustomPicks, type CustomStatCardId } from '@/lib/progressCustomPicks';
import { readProgressFocus, writeProgressFocus, type ProgressFocusId } from '@/lib/progressFocusPreference';
import { latestScoredNote, sessionImprovementChangeLabel, sessionImprovementReason, sessionImprovementWindowDetail } from '@/services/progress/sessionImprovementCopy';

// --- Prop Interfaces ---

/**
 * AnalyticsDashboard is a PRESENTATIONAL component.
 * 
 * ARCHITECTURE NOTE (Gap Analysis 2025-12-22):
 * This component follows the Container/Presentational pattern:
 * - It receives ALL data via props (no internal data fetching)
 * - AnalyticsPage.tsx is the CONTAINER that fetches data via useAnalytics()
 * - This separation enables easier testing and clear data flow
 * 
 * @see AnalyticsPage.tsx - Container component that fetches and passes data
 */
/**
 * #1258 (PM RETURN, #1535): the success-named `session_pdf_downloaded` is sent only after the PDF was actually handed
 * to the browser to save. A failed generation (already shown as a toast) or a rejection sends nothing.
 *
 * #1258 (RWT run 36955422629): a history-list row is the metrics-only LIST select (#1306 Step 3) and never carries
 * `transcript`, so a PDF built from it could never include the transcript page. A list download therefore reads THIS
 * one session's detail row first — the same single-session read as opening it — and builds the PDF from that. If the
 * detail read fails, report it rather than silently exporting a different, incomplete report. The detail surface
 * already holds the detail row.
 */
const downloadSessionPdf = (
    surface: PdfSurface, session: PracticeSession, username: string, isPro: boolean, sessionsForDay: PracticeSession[],
): void => {
    // #1573 Codex P1 (review 5460913397; 4223017340): bound to the signed-in owner AND the auth epoch that started it. A
    // sign-out or account switch while the detail/progress reads are in flight moves the epoch and discards the work — no
    // previous-account PDF, no success event — even when the sign-in time is unknown.
    // No owner at the start fails closed. Nothing is aborted at the wire (#1422); the late answer is simply not used.
    const startedOwner = currentOwnerId();
    const startedEpoch = authEpoch();
    const stillCurrent = () => startedOwner !== null && authEpoch() === startedEpoch && currentOwnerId() === startedOwner;
    if (!stillCurrent()) return;
    const source = surface === 'session_detail'
        ? Promise.resolve(session)
        : getSessionById(session.id);
    const reportUnavailable = () => {
        if (stillCurrent()) toast.error('Unable to load this session report. Please try again.');
        return false;
    };
    void source.then(async (pdfSession) => {
        if (!stillCurrent()) return false;
        if (!pdfSession || pdfSession.id !== session.id) return reportUnavailable();
        const foreignRow = pdfSession.user_id !== startedOwner;
        if (foreignRow) return false;
        if (pdfSession.product === 'focus_points') {
            const coverage = await loadSavedFocusPointsCoverage(pdfSession.id).catch(() => ({ kind: 'error' } as const));
            if (!stillCurrent()) return false;
            if (coverage.kind === 'error') return reportUnavailable();
            return generateSessionPdf(pdfSession, username, isPro, sessionsForDay, stillCurrent, coverage);
        }
        return generateSessionPdf(pdfSession, username, isPro, sessionsForDay, stillCurrent);
    }, reportUnavailable).then(
        (saved) => { if (saved) trackSessionPdfDownloaded(surface); },
        () => undefined,
    );
};

interface AnalyticsDashboardProps {
    profile: UserProfile | null;
    isProUser?: boolean;
    sessionHistory: PracticeSession[];
    /** #1472: the all-time aggregate, `complete` only when it is actually all-time (see useAnalytics). */
    allTime: AllTimeAggregate;
    /** #1258 D5: the oldest counted session's `created_at` (null while unknown) — the header's "since {date}". */
    firstSessionAt?: string | null;
    loading: boolean;
    error: Error | null;
    onUpgrade: () => void;
    sessionId?: string;
    /** J5.c: takes recovered, as interrupted, after their tab closed mid-recording. History only, never Progress. */
    interruptedTakes?: InterruptedTake[];
    /** J5.c (Sam, Dec 13): set only when the interrupted list could not be read. History says so and offers Retry. */
    interruptedTakesReadFailed?: InterruptedTakesReadFailed | null;
}

interface StatCardProps {
    icon: React.ReactNode;
    label: string;
    value: string | number | null;
    unit?: string;
    description?: string;
    interpretation?: CoachingMetric;
    /** Overrides the card's one sentence (see StatCardConfig.getDetail). */
    detail?: string | null;
    /** PO 2026-12-23: when the value is missing, the reason it is missing ("—" is never shown without one). */
    missingReason?: string | null;
    /** #1258 D5 (Rev 2 §5.6): the metric's colour dot (from TrendChart's palette) and, for pace, the target. */
    metric?: TrendMetric;
    className?: string;
    testId?: string;
    /** Wraps the shown value, for a card whose number opens its own explanation. */
    wrapValue?: (shown: React.ReactNode) => React.ReactNode;
}


interface SessionHistoryItemProps {
    session: PracticeSession;
    sessionHistory: PracticeSession[];
    isPro: boolean;
    profileName: string;
}

// --- Stat Card Configuration ---
// Exhaustive list of all available stat cards for user customization
// Add new stat cards here for future analytics features


/**
 * #1258 D5 (PO 2026-10-07): the newest-sessions window some cards read — the newest 4 sessions, valid measurements
 * only. `stats` is that window's `calculateOverallStats`, `fillersPerSession` the mean measured filler count in it.
 */
type RecentWindow = {
    sessions: number; stats: OverallStats | null; fillersPerSession: number | null; fillersPerMin: number | null;
    /** How many of the window's sessions had their fillers measured (the only ones Clear delivery may use). */
    fillerMeasuredSessions?: number;
    /** #1818: those sessions' fillers were not all counted the same way, so an average over them says so. */
    fillerMethodsMixed?: boolean;
    /** How many of the window's sessions carry valid pause evidence (the only ones the pause rate may use). */
    pauseMeasuredSessions?: number;
    /** PO 2026-12-24: the newest session's score against its earlier matching sessions (undefined while it loads). */
    improvement?: SessionImprovement;
    /** Set when that score is not the newest session's: whose it is, and why the newest has none. */
    improvementNote?: string | null;
};
const RECENT_WINDOW_SESSIONS = 4;
const mixedMethodsNote = (recent: RecentWindow): string => recent.fillerMethodsMixed ? ` \u00b7 ${FILLERS_MIXED_METHODS_COPY}` : '';
/** #1472: the empty recent window used when the recent history itself failed to load. */
const NO_RECENT: RecentWindow = { sessions: 0, stats: null, fillersPerSession: null, fillersPerMin: null };
/** #1472: cards whose value is an ALL-TIME aggregate (they read `stats`, not the recent window). */
// PO 2026-12-23: Clear delivery reads the newest sessions with measured fillers, never the all-time server average.
const ALL_TIME_CARD_IDS = new Set(['total_sessions', 'speaking_pace', 'total_practice_time', 'avg_session_length']);
/** Totals that did not load are not "not enough sessions yet": practising more would not bring them back. */
const allTimeMissingReason = (cardId: string, status: AllTimeAggregate['status']): string | null =>
    !ALL_TIME_CARD_IDS.has(cardId) || status === 'complete' ? null
        : status === 'loading' ? 'Loading your all-time numbers\u2026'
            : 'Your all-time numbers can\u2019t load right now. Reload the page to try again.';
/** OverallStats averages are `string | number | null` (rates arrive via `toFixed`); a non-finite or absent value is null. */
const numberOrNull = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : null;
};

type StatCardConfig = {
    id: string;
    /** The name in the Custom picker; the card shows `getLabel` when present. */
    label: string;
    getLabel?: (recent: RecentWindow, stats: OverallStats | null) => string;
    icon: React.ReactNode;
    /** #1472: `stats` is null unless the all-time aggregate is complete; an all-time card then shows no value. */
    getValue: (stats: OverallStats | null, recent: RecentWindow) => string | number | null;
    unit?: string;
    /** A unit that depends on what was measured: a score is out of 100, or 80 without transcript points. */
    getUnit?: (recent: RecentWindow) => string | undefined;
    description?: string;
    /** #1258 D5: the metric's colour dot on the card (TrendChart's palette). */
    metric?: TrendMetric;
    // Narrative-first: decode the raw value into a plain label (Fast / Choppy / Strong …).
    getInterpretation?: (stats: OverallStats | null, recent: RecentWindow) => CoachingMetric;
    /** The card's one sentence when the grade must name the value it judged (fillers: the per-minute rate). */
    getDetail?: (stats: OverallStats | null, recent: RecentWindow) => string | null;
    /** The reason shown beside "—" when this card has no value. */
    getMissingReason?: (stats: OverallStats | null, recent: RecentWindow) => string | null;
};


const STAT_CARD_OPTIONS: Array<StatCardConfig & { id: CustomStatCardId }> = [
    {
        id: 'total_sessions',
        label: 'Total Sessions',
        icon: <Layers size={24} className="text-foreground/70" />,
        getValue: (stats) => stats?.totalSessions ?? null,
        description: 'Number of practice sessions completed'
    },
    {
        id: 'speaking_pace',
        label: 'Speaking Pace',
        // PO human test 2026-12-27: the cards beside it cover the last few sessions, so this one says it covers them all.
        // Criterion 6: a session without a pace, or with one measured another way than the newest, is left out, and the card says how many count.
        getLabel: (_recent, stats) => stats?.paceSessionCount && stats.paceSessionCount < Number(stats.totalSessions)
            ? `Speaking pace \u00b7 all sessions \u00b7 ${stats.paceSessionCount} with comparable pace` : 'Speaking pace \u00b7 all sessions',
        icon: <Gauge size={24} className="text-foreground/70" />,
        getValue: (stats) => stats?.averageWPM ?? null,
        unit: 'WPM',
        description: 'Average words per minute',
        metric: 'wpm',
        getInterpretation: (stats) => decodePace(stats?.averageWPM ?? null),
    },
    {
        id: 'filler_words_per_min',
        // PO 2026-12-23: a true per-minute rate over the newest sessions, pooled over the measured duration of takes whose
        // fillers were measured. An unmeasured take is left out, never counted as zero (supersedes the #1258 D5 per-session count).
        label: 'Fillers per minute',
        getLabel: (recent) => `Fillers per minute \u00b7 last ${plural(recent.sessions, 'session', 'sessions')} \u00b7 ${recent.fillerMeasuredSessions ?? 0} with measured fillers`,
        icon: <TrendingUp size={24} className="text-foreground/70" />,
        getValue: (_stats, recent) => recent.fillersPerMin === null ? null : recent.fillersPerMin.toFixed(1),
        unit: '/min',
        description: 'Detected filler words per minute, over your newest sessions where fillers were measured',
        metric: 'fillers',
        getInterpretation: (_stats, recent) => decodeFillers(recent.fillersPerMin),
        getDetail: (_stats, recent) => recent.fillersPerMin === null ? null
            : `${decodeFillers(recent.fillersPerMin).label} \u00b7 target under ${FILLER_NOTICEABLE_PER_MIN}${mixedMethodsNote(recent)}`,
        getMissingReason: () => 'Filler counts aren\u2019t verified for your newest sessions, so there is no rate yet.',
    },
    {
        id: 'total_practice_time',
        label: 'Total Practice Time',
        icon: <Clock size={24} className="text-foreground/70" />,
        // #1045: formatted from exact seconds so a real but short total reads "<1 min", never "0 mins".
        getValue: (stats) => (stats ? formatDurationMinutes(stats.totalPracticeTimeSeconds) : null),
        description: 'Total time spent practicing'
    },
    {
        id: 'clarity_score',
        // PO 2026-12-23 (option a, no migration): a limited legacy score over the newest sessions whose fillers were
        // measured. A take with unmeasured fillers scores as if it had none, so it is left out; with none left, "—" and why.
        label: LEGACY_CLEAR_DELIVERY_LABEL,
        getLabel: (recent) => `${LEGACY_CLEAR_DELIVERY_LABEL} \u00b7 last ${plural(recent.sessions, 'session', 'sessions')} \u00b7 ${recent.fillerMeasuredSessions ?? 0} with measured fillers`,
        icon: <Target size={24} className="text-foreground/70" />,
        metric: 'clarity',
        getValue: (_stats, recent) => (recent.fillerMeasuredSessions ?? 0) > 0 ? (recent.stats?.avgClarity ?? null) : null,
        unit: '%',
        description: 'A limited legacy score from pace and detected fillers. Not a fluency assessment.',
        getInterpretation: (_stats, recent) => decodeClarity((recent.fillerMeasuredSessions ?? 0) > 0 ? (recent.stats?.avgClarity ?? null) : null),
        getDetail: (_stats, recent) => `Limited legacy score, not a fluency assessment.${mixedMethodsNote(recent)}${recent.stats?.clarityPaceLeftOut ? ` ${PACE_PAUSE_LEFT_OUT_COPY}` : ''}`,
        getMissingReason: () => 'Filler counts aren\u2019t verified for these sessions, so Clear delivery can\u2019t be scored.',
    },
    {
        id: 'pause_rhythm',
        // PO 2026-12-23: the newest-sessions window on EVERY history size. The all-time RPC (>20 sessions) has no
        // pause rhythm and returned a blank card on long histories; the window pools only takes whose pauses were
        // measured, over their own measured time (calculateOverallStats). None measured: "—" with the reason.
        label: 'Pauses per minute',
        getLabel: (recent) => `Pauses per minute \u00b7 last ${plural(recent.sessions, 'session', 'sessions')} \u00b7 ${recent.pauseMeasuredSessions ?? 0} with measured pauses`,
        icon: <AudioLines size={24} className="text-foreground/70" />,
        getValue: (_stats, recent) => (recent.pauseMeasuredSessions ?? 0) > 0 ? (recent.stats?.avgPausesPerMin ?? null) : null,
        unit: '/min',
        description: 'Pauses per minute over your newest sessions where pauses were measured. Healthy pauses make key ideas easier to follow.',
        metric: 'pauses',
        getInterpretation: (_stats, recent) => decodePauseRhythm((recent.pauseMeasuredSessions ?? 0) > 0 ? (recent.stats?.avgPausesPerMin ?? null) : null),
        getMissingReason: () => 'Pauses weren\u2019t measured in your newest sessions, so there is no rate yet.',
    },
    // Future stat cards can be added here
    {
        id: 'avg_session_length',
        label: 'Avg. Session Length',
        icon: <Activity size={24} className="text-foreground/70" />,
        // #1045: Math.round turned every sub-30s average into the flatly false "0 mins".
        getValue: (stats) => (stats ? formatDurationMinutes(stats.averageSessionLengthSeconds) : null),
        description: 'Average duration per session'
    },
    {
        // PO 2026-12-24: the newest session's score (pace, pauses, detected fillers) and its points against the average of up to
        // four earlier matching sessions. Without a score the card says why instead of a number.
        id: 'session_improvement',
        label: 'Session improvement',
        icon: <TrendingUp size={24} className="text-foreground/70" />,
        getValue: (_stats, recent) => recent.improvement?.status === 'comparison' || recent.improvement?.status === 'baseline'
            ? recent.improvement.score : null,
        getUnit: (recent) => recent.improvement && 'outOf' in recent.improvement ? `/ ${recent.improvement.outOf}` : undefined,
        description: 'Your newest session\u2019s score compared with your earlier matching sessions',
        getInterpretation: (_stats, recent) => recent.improvement?.status === 'comparison' || recent.improvement?.status === 'baseline'
            ? { label: sessionImprovementChangeLabel(recent.improvement) ?? '', tone: recent.improvement.status === 'comparison' && recent.improvement.points < 0 ? 'watch' : 'good' }
            : { label: recent.improvement?.status === 'failed' ? 'Couldn’t load' : NOT_ENOUGH_DATA, tone: 'watch', isEvidenceMissing: true },
        getDetail: (_stats, recent) => [[sessionImprovementChangeLabel(recent.improvement), sessionImprovementWindowDetail(recent.improvement)].filter(Boolean).join('. '), recent.improvementNote]
            .filter(Boolean).join(' \u00b7 ') || null,
        getMissingReason: (_stats, recent) => sessionImprovementReason(recent.improvement),
    },
];

// #G4 chunk 3: getEngineBadge removed with the per-row engine/PRIVATE badge (the section footer carries
// the privacy promise; current Private versus neutral historical recording provenance remains visible).

// --- Analysis Slide Configuration ---
// Available analysis visualization tools for the main carousel
// Add new charts/tools here

type AnalysisSlideConfig = {
    id: string;
    label: string;
    description: string;
};

const ANALYSIS_SLIDE_OPTIONS: Array<AnalysisSlideConfig & { id: CustomAnalysisSlideId }> = [
    {
        id: 'pace_trend',
        label: 'Speaking Pace Trend',
        description: 'Track your words per minute over time'
    },
    {
        id: 'clarity_trend',
        label: LEGACY_CLEAR_DELIVERY_LABEL,
        description: 'Monitor your speech clarity percentage'
    },
    {
        id: 'pause_trend',
        label: 'Pause Rhythm Trend',
        description: 'Pauses per minute across your sessions'
    },
    {
        id: 'weekly_activity',
        label: 'Weekly Activity',
        description: 'Your practice frequency this week'
    },
    {
        id: 'filler_words',
        label: 'Filler Words',
        description: 'Trend and breakdown of filler word usage'
    },
    // #1306: the "STT Engine Quality" / by-engine comparison card is REMOVED. Every customer session uses
    // Private STT (Native is test-only; Browser/Cloud are not entitlements), so there are no customer engines to
    // compare. Engine/model/version provenance is retained for operations + #1304 benchmarking only.
];

type AnalyticsToolGroupId = 'speak_clearly' | 'track_progress';
type AnalyticsFocusId = ProgressFocusId;

type AnalyticsToolGroup = {
    id: AnalyticsToolGroupId;
    label: string;
    purpose: string;
    outcome: string;
    statCardIds: string[];
    analysisSlideIds: string[];
};

const ANALYTICS_TOOL_GROUPS: AnalyticsToolGroup[] = [
    {
        // PO 2026-12-23: the default focus, measured delivery only. Each description states only what the focus shows.
        id: 'speak_clearly',
        label: 'Speak Clearly',
        purpose: 'Shows your speaking pace, pauses per minute, fillers per minute and session improvement.',
        outcome: 'Trends: pace, pauses and fillers over your sessions.',
        statCardIds: ['speaking_pace', 'pause_rhythm', 'filler_words_per_min', 'session_improvement'],
        analysisSlideIds: ['pace_trend', 'pause_trend', 'filler_words'],
    },
    {
        id: 'track_progress',
        label: 'Track Progress',
        purpose: 'Shows how much you practice: total sessions, total practice time, average session length and session improvement.',
        outcome: 'Trends: weekly activity, pace and fillers over your sessions.',
        statCardIds: ['total_sessions', 'total_practice_time', 'avg_session_length', 'session_improvement'],
        analysisSlideIds: ['weekly_activity', 'pace_trend', 'filler_words'],
    },
];

// PO 2026-12-23: Speak Clearly is the default; Sound Confident is retired (it showed the same measured cards) and a
// saved Sound Confident choice resolves to Speak Clearly. Unknown/corrupt stored values resolve here too.
const DEFAULT_ANALYTICS_TOOL_GROUP: AnalyticsToolGroupId = 'speak_clearly';
const FOCUS_CONTROL_HINT = "Focus changes which cards and trends you see. It doesn't change your goals.";

/** The account's saved focus, or the default: no owner, nothing saved, or an invalid saved value all fall back. */
const readSavedAnalyticsFocus = (ownerId: string | null): AnalyticsFocusId =>
    (ownerId ? readProgressFocus(ownerId) : null) ?? DEFAULT_ANALYTICS_TOOL_GROUP;

/** The account's saved Custom cards and trends (PO 2026-12-26: kept per account, across sign-out), or the usual ones. */
const readSavedCustomPicks = (ownerId: string | null): CustomPicks => (ownerId ? readCustomPicks(ownerId) : null) ?? DEFAULT_CUSTOM_PICKS;

// --- Sub-components ---

const StatCard: React.FC<StatCardProps> = ({ icon, label, value, unit, description, interpretation, detail, missingReason, metric, className = '', testId, wrapValue = (v) => v }) => {
    const resolvedTestId = testId || `stat-card-${label.toLowerCase().replace(/\s+/g, '-')}`;

    // #1045: a card may only show a number, a unit, or a judgment when the evidence supports it.
    // `Not enough data` is itself a valid rendered value, so it must not be re-suppressed.
    const evidenceMissing = interpretation?.isEvidenceMissing === true
        || (value !== NOT_ENOUGH_DATA && !isValidMetric(value));
    const displayValue = evidenceMissing ? NOT_ENOUGH_DATA : value;
    // The unit goes with the number. A lone "%" or "/min" beside "Not enough data" is the same false
    // precision in smaller type.
    const displayUnit = evidenceMissing ? undefined : unit;

    // Narrative-first: when the value is decoded into a coaching label, the LABEL is the anchor and
    // the raw number drops to small supporting detail (action first, reason second, metrics third).
    if (interpretation) {
        // #G4 §2: every signal card is the SAME four parts in the same order — name, status chip, coloured
        // number+unit, one sentence. `nodata` states its unlock path instead of a dead "Not enough data".
        // #1258 D5 (Rev 2 §5.6): no status chip and no coloured number — the value is plain, the one sentence names the
        // read ("Slow · target 130–150" for pace, the label alone otherwise), and a dot carries the metric's colour.
        const unitText = displayUnit ? (displayUnit === 'WPM' ? ' wpm' : displayUnit) : '';
        const sentence = evidenceMissing
            ? (missingReason ?? 'A couple more sessions and we can read this.')
            : detail
                ?? (metric === 'wpm'
                    ? `${interpretation.label} · target ${ANALYTICS_THRESHOLDS.TARGET_WPM_MIN}–${ANALYTICS_THRESHOLDS.TARGET_WPM_MAX}`
                    : interpretation.label);
        return (
            <Card className={`rounded-xl p-5 ${className}`} data-testid={resolvedTestId} data-status={evidenceMissing ? 'nodata' : interpretation.tone}>
                <div className="flex items-start gap-2">
                    {metric && <span aria-hidden className="mt-[3px] h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: metricConfig[metric].color }} data-testid={`${resolvedTestId}-dot`} />}
                    <p className="text-[12px] font-extrabold uppercase tracking-wide text-neutral-secondary">{label}</p>
                </div>
                <p className="mt-3 text-[34px] font-extrabold leading-none text-neutral-heading" data-testid={`${resolvedTestId}-interpretation`}>
                    {wrapValue(evidenceMissing ? '—' : <>{displayValue}<span className="ml-1 text-[14px] font-bold text-neutral-secondary">{unitText}</span></>)}
                </p>
                <p className="mt-2 text-[13px] leading-snug text-neutral-secondary" data-testid={`${resolvedTestId}-detail`}>{sentence}</p>
            </Card>
        );
    }

    return (
    <Card className={`rounded-xl p-6 ${className}`} data-testid={resolvedTestId}>
        <div className="flex items-center justify-between mb-4">
            <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${label.includes('Filler') ? 'bg-signature-ground text-signature-text' : 'bg-primary/10 text-signature-text'}`}>
                {/* Clone icon to enforce size and styling if needed, but usually props are fine. Wrapper handles color. */}
                {React.cloneElement(icon as React.ReactElement, { size: 24, className: "stroke-current" })}
            </div>
        </div>
        <div>
            <div className="flex items-baseline gap-1">
                <span
                    className={evidenceMissing
                        ? 'text-lg font-semibold text-foreground/55 tracking-tight'
                        : 'text-3xl font-bold text-foreground tracking-tight'}
                    data-evidence={evidenceMissing ? 'missing' : 'present'}
                >
                    {displayValue}
                </span>
                {displayUnit && <span className="ml-1 text-sm font-semibold text-foreground/70">{displayUnit}</span>}
            </div>
            <p className="mt-1 text-sm font-semibold text-foreground/75">{label}</p>
            {description && (
                <p className="mt-3 text-xs font-medium leading-snug text-foreground/70" data-testid={`${resolvedTestId}-explanation`}>
                    {description}
                </p>
            )}
        </div>
    </Card>
    );
};

/** #1258 D9 (Rev 2 §5.9): the product pill on a Recent sessions row. Only the persisted product is shown — never inferred. */
const ProductTag: React.FC<{ product: SessionProduct }> = ({ product }) => (
    <span
        className={`rounded-full border px-[9px] py-[3px] text-[11px] font-extrabold uppercase tracking-[0.06em] ${product === 'focus_points'
            ? 'border-focus-points-border bg-focus-points-ground text-focus-points'
            : 'border-signature-border bg-signature-ground text-ink'}`}
        data-testid="session-product-tag"
    >
        {PRODUCT_LABEL[product]}
    </span>
);

/** Label left, value right in one fixed column so the same metric lines up row to row (Rev 2 §0.2b/§0.2c). */
/** One take's measure. The value, or why there is none, is also on the element, so a check reads what the person sees. */
const RowMetric: React.FC<{ k: string; id: string; value: number | string | null; reason: string }> = ({ k, id, value, reason }) => (
    <span
        className="flex justify-between gap-2.5 whitespace-nowrap"
        data-testid={id}
        data-state={value === null ? 'unavailable' : 'measured'}
        data-value={value ?? undefined}
        data-reason={value === null ? reason : undefined}
    >
        <span>{k}</span>
        <strong className="text-right font-extrabold text-neutral-heading">{value ?? <NotMeasured reason={reason} />}</strong>
    </span>
);

/** A row value that was not measured for this take: the dash, with its reason in the accessible name (and hover). The row
 *  also states the reason in visible text below (hover alone fails on touch). A MEASURED zero shows "0.0", never "—". */
const NotMeasured: React.FC<{ reason: string }> = ({ reason }) => (
    <span title={reason} aria-label={reason} data-testid="row-metric-not-measured">—</span>
);

/** One take's pace, pauses/min and fillers/min, each only from that measure's own evidence. Shared by the Recent sessions row
 *  and the Compare window, so the two can never disagree (#45). */
const takeRates = (session: PracticeSession) => {
    const metrics = getSessionAnalysisMetrics(session);
    const seconds = session.duration ?? 0;
    return {
        // #1306 metrics-only: a metric shows iff its value is persisted (metric-presence provenance).
        wpm: typeof session.wpm === 'number' ? metrics.wpm : null,
        // Criterion 6: divided by the part of the take its pauses were measured over.
        pausesPerMin: pausesShareMethod(session, session)
            ? calculateRatePerMinute(getSessionPauseCount(session), pauseDenominatorSeconds(session.pause_metrics, seconds) ?? 0, 1) : null,
        fillersPerMin: seconds > 0 && metrics.fillerCount !== null
            ? calculateRatePerMinute(metrics.fillerCount, seconds, 1) : null,
    };
};

/** A count ran over this take's words and found no filler. Its 0.0 is shown with "best effort", because a count can miss some. */
const noneDetected = (s: PracticeSession) => countedFillerEvidence({ filler_counts: s.filler_counts, total_words: s.total_words }).kind === 'zero_detected';

const comparedPauses = (s: React.ComponentProps<typeof SessionComparisonDialog>['sessions'][number]) => ({ pause_metrics: s.measurements, duration: s.duration_seconds });

/** PO 2026-12-27: Compare was a small tick box nobody would find. It is now the first thing under Recent sessions, with its answer started. */
const CompareBand: React.FC<{ sessions: React.ComponentProps<typeof SessionComparisonDialog>['sessions']; onCompare: () => void }> = ({ sessions: [before, after], onCompare }) => {
    const change = (name: string, a: number | null, b: number | null, decimals: number, unit = '') =>
        a === null || b === null ? null : `${name} ${a.toFixed(decimals)} \u2192 ${b.toFixed(decimals)}${unit}`;
    const changes = [
        pacesShareMethod(comparedPauses(before), comparedPauses(after)) ? change('Pace', before.wpm, after.wpm, 0) : null,
        pausesShareMethod(comparedPauses(before), comparedPauses(after)) ? change('Pauses', before.pauses_per_min, after.pauses_per_min, 1, ' a minute') : null,
        sameFillerMethod(before.measurements, after.measurements) ? change('Fillers', before.fillers_per_min, after.fillers_per_min, 1, ' a minute') : null,
    ].filter(Boolean);
    return (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border-2 border-signature bg-signature-ground px-5 py-4" data-testid="compare-sessions">
            <div>
                <p className="text-[15px] font-extrabold text-neutral-heading">How did your last session compare?</p>
                <p className="text-[13px] font-semibold text-neutral-secondary">{changes.length ? changes.join(' \u00b7 ') : `${before.when} and ${after.when}`}</p>
            </div>
            <Button onClick={onCompare} className="shrink-0 bg-signature font-extrabold text-ink hover:brightness-95">Compare sessions</Button>
        </div>
    );
};

const SessionHistoryItem: React.FC<SessionHistoryItemProps> = ({ session, sessionHistory, isPro: _isPro, profileName }) => {
    // PO 2026-12-23 (Progress): each row shows the take's rates — pace, pauses/min and fillers/min — each only from that
    // measure's own evidence for this take (valid pause snapshot; observed true-filler count). Otherwise "—" with why.
    const hasLength = (session.duration ?? 0) > 0;
    const { wpm, pausesPerMin, fillersPerMin } = takeRates(session);
    // Why a value is missing: no recorded length (no rate is possible) is a different reason from an unmeasured signal.
    const missingReason = (what: string, verb: 'was' | 'were') => hasLength
        ? `${what} ${verb === 'was' ? 'wasn\u2019t' : 'weren\u2019t'} measured for this take`
        : `No recorded length for this take, so no ${({ Pace: "pace", Pauses: "pause", Fillers: "filler" } as Record<string, string>)[what]} rate`;
    // A6: saved zeros can't tell "no pauses" from "not measured", so neither is claimed.
    const pauseReason = hasLength && hasCompletePauseSnapshot(session.pause_metrics)
        ? 'No pauses were saved for this take, so its pause rate isn\u2019t known' : missingReason('Pauses', 'were');
    const missing = [
        wpm === null ? missingReason('Pace', 'was') : null,
        pausesPerMin === null ? pauseReason : null,
        // PO 2026-12-27: a saved count that found none says that, and that it can miss some; a missing count claims neither.
        fillersPerMin === null ? (!hasLength ? missingReason('Fillers', 'were') : 'Filler count not verified for this take')
            : noneDetected(session) ? '0 fillers detected, best effort' : null,
    ].filter((r): r is string => r !== null);
    const product = session.product ?? null;
    const when = `${shortDate(session.created_at)}, ${shortTime(session.created_at)}`;

    return (
        <div className="flex flex-col gap-1.5 px-5 py-4 hover:bg-neutral-band" data-testid={`${TEST_IDS.SESSION_HISTORY_ITEM}-${session.id}`}>
            <div className="flex flex-wrap items-center gap-3">
                {product && <ProductTag product={product} />}
                <NavLink
                    to={`/progress/${session.id}`}
                    data-testid={`session-detail-link-${session.id}`}
                    className="rounded-sm text-[15px] font-extrabold text-neutral-heading underline decoration-neutral-border-strong underline-offset-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                    {when}
                </NavLink>
                <span className="ml-auto text-[14px] font-bold tabular-nums text-neutral-secondary">{mmss(session.duration)}</span>
                <div className="flex items-center gap-3" data-testid={`download-pdf-container-${session.id}`}>
                    <NavLink
                        to={`/progress/${session.id}`}
                        data-testid={`open-session-detail-${session.id}`}
                        aria-label={`Open ${product ? PRODUCT_LABEL[product] : 'session'}, ${when}`}
                        className="inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[14px] font-extrabold text-white hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signature focus-visible:ring-offset-2"
                    >
                        Open
                    </NavLink>
                    <button
                        type="button"
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            downloadSessionPdf('history_list', session, profileName, _isPro, sessionHistory);
                        }}
                        title="Download Session PDF"
                        data-testid={`download-pdf-btn-${session.id}`}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-signature px-3.5 text-[14px] font-extrabold text-ink hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                        <Download className="h-4 w-4" aria-hidden="true" />PDF
                    </button>
                </div>
            </div>
            <div className="grid grid-cols-1 gap-x-7 text-[14px] font-semibold tabular-nums text-neutral-secondary min-[480px]:grid-cols-[repeat(3,minmax(0,190px))]">
                <RowMetric k="Pace (wpm)" id={`session-row-pace-${session.id}`} value={wpm} reason={missingReason('Pace', 'was')} />
                <RowMetric k="Pauses (/min)" id={`session-row-pauses-${session.id}`} value={pausesPerMin} reason={pauseReason} />
                <RowMetric k="Fillers (/min)" id={`session-row-fillers-${session.id}`} value={fillersPerMin} reason={missingReason('Fillers', 'were')} />
            </div>
            {missing.length > 0 && (
                <p className="text-[13px] font-semibold text-neutral-secondary" data-testid={`session-row-missing-${session.id}`} aria-hidden="true">
                    {missing.join('. ')}.
                </p>
            )}
        </div>
    );
};

/** The recent two remain the dashboard default; older saved takes are discoverable on demand.
 * Page reads are bounded and owner-keyed, and never change the Progress calculation window. */
const OlderSessionHistory: React.FC<{
    ownerId: string;
    history: PracticeSession[];
    total: number | null;
    isPro: boolean;
    profileName: string;
}> = ({ ownerId, history, total, isPro, profileName }) => {
    const [expanded, setExpanded] = useState(false);
    const [page, setPage] = useState(0);
    const offset = history.length + Math.max(0, page - 1) * DASHBOARD_PAGINATION_LIMIT;
    const older = useQuery({
        queryKey: ['olderSessionHistory', ownerId, history[0]?.id ?? null, offset],
        queryFn: async () => {
            const rows = await getSessionHistory(ownerId, { limit: DASHBOARD_PAGINATION_LIMIT, offset });
            if (rows.some(row => row.user_id !== ownerId)) throw new Error('Unable to load older sessions.');
            return rows;
        },
        enabled: expanded && page > 0,
    });
    const rows = page === 0 ? history.slice(2) : older.data ?? [];
    const possiblyMore = page === 0
        ? (total !== null ? total > history.length : history.length >= DASHBOARD_PAGINATION_LIMIT)
        : rows.length === DASHBOARD_PAGINATION_LIMIT && (total === null || offset + rows.length < total);
    if (history.length < 2 || (history.length === 2 && total !== null && total <= 2)) return null;
    return (
        <div className="mt-3">
            <Button variant="outline" data-testid="show-older-sessions" aria-expanded={expanded} aria-controls="older-sessions-panel"
                onClick={() => { setExpanded(!expanded); setPage(0); }}>
                {expanded ? 'Hide older sessions' : 'Show older sessions'}
            </Button>
            {expanded && <section id="older-sessions-panel" aria-label="Older saved sessions" className="mt-3 space-y-3">
                {page > 0 && older.isPending ? <p role="status">Loading older sessions…</p>
                    : page > 0 && older.isError ? <div role="alert">Unable to load older sessions. <Button variant="outline" onClick={() => void older.refetch()}>Retry</Button></div>
                    : <div className="divide-y divide-neutral-border-soft overflow-hidden rounded-[14px] border border-neutral-border-strong bg-white" data-testid="older-session-history-list">
                        {rows.length ? rows.map(session => <SessionHistoryItem key={session.id} session={session} sessionHistory={page === 0 ? history : rows}
                            isPro={isPro} profileName={profileName} />) : <p className="p-4 text-neutral-secondary">No older sessions on this page.</p>}
                    </div>}
                <div className="flex flex-wrap gap-2">
                    {page > 0 && <Button variant="outline" onClick={() => setPage(value => value - 1)}>Newer sessions</Button>}
                    {possiblyMore && <Button variant="outline" disabled={page > 0 && (older.isPending || older.isError)} onClick={() => setPage(value => value + 1)}>More older sessions</Button>}
                </div>
            </section>}
        </div>
    );
};

export const AnalyticsDashboardSkeleton: React.FC = () => (
    <div className="space-y-8 animate-pulse" data-testid={TEST_IDS.ANALYTICS_SKELETON}>
        <div className="grid gap-6 md:grid-cols-3">
            <Card><CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0"><Skeleton className="h-5 w-2/5" /></CardHeader><CardContent><Skeleton className="h-8 w-1/3" /></CardContent></Card>
            <Card><CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0"><Skeleton className="h-5 w-4/5" /></CardHeader><CardContent><Skeleton className="h-8 w-1/3" /></CardContent></Card>
            <Card><CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0"><Skeleton className="h-5 w-3/5" /></CardHeader><CardContent><Skeleton className="h-8 w-1/3" /></CardContent></Card>
        </div>
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-5">
            <Card className="col-span-1 lg:col-span-3"><CardHeader><Skeleton className="h-6 w-1/3" /></CardHeader><CardContent><Skeleton className="h-[240px] w-full" /></CardContent></Card>
            <Card className="col-span-1 lg:col-span-2"><CardHeader><Skeleton className="h-6 w-1/2" /></CardHeader><CardContent><Skeleton className="h-[240px] w-full" /></CardContent></Card>
        </div>
        <Card><CardHeader><Skeleton className="h-6 w-1/4" /></CardHeader><CardContent className="space-y-4"><div className="flex justify-between items-center"><div className="space-y-2"><Skeleton className="h-5 w-48" /><Skeleton className="h-4 w-32" /></div><div className="space-y-2 text-right"><Skeleton className="h-5 w-24" /><Skeleton className="h-4 w-20" /></div></div><div className="flex justify-between items-center"><div className="space-y-2"><Skeleton className="h-5 w-48" /><Skeleton className="h-4 w-32" /></div><div className="space-y-2 text-right"><Skeleton className="h-5 w-24" /><Skeleton className="h-4 w-20" /></div></div></CardContent></Card>
    </div>
);

// --- Main Component ---

const NO_INTERRUPTED_TAKES: InterruptedTake[] = [];

export const AnalyticsDashboard: React.FC<AnalyticsDashboardProps> = ({
    profile,
    isProUser: effectiveIsProUser,
    sessionHistory,
    allTime,
    firstSessionAt = null,
    loading,
    error,
    onUpgrade,
    sessionId,
    interruptedTakes = NO_INTERRUPTED_TAKES,
    interruptedTakesReadFailed = null,
}) => {
    const [showComparison, setShowComparison] = useState(false);

    // PO 2026-12-23 (A7): the saved focus is kept PER ACCOUNT. The key carries the signed-in owner, so a second account in
    // the same browser never inherits the first one's choice; the legacy unowned key cannot be attributed to an account and
    // is ignored. A saved choice is read when the owner is known and written only when that person changes it.
    const focusOwnerId = profile?.id ?? null;
    const [focusState, setFocusState] = useState<{ ownerId: string | null; id: AnalyticsFocusId }>(() => ({
        ownerId: focusOwnerId,
        id: readSavedAnalyticsFocus(focusOwnerId),
    }));
    if (focusState.ownerId !== focusOwnerId) {
        // React's derived-state pattern: on an account change the next render shows THIS account's saved focus.
        setFocusState({ ownerId: focusOwnerId, id: readSavedAnalyticsFocus(focusOwnerId) });
    }
    const selectedFocusId = focusState.ownerId === focusOwnerId ? focusState.id : readSavedAnalyticsFocus(focusOwnerId);
    const chooseFocus = useCallback((id: AnalyticsFocusId) => {
        setFocusState({ ownerId: focusOwnerId, id });
        if (!focusOwnerId) return;
        if (!writeProgressFocus(focusOwnerId, id)) logger.warn('Failed to save analytics focus preference');
    }, [focusOwnerId]);

    const isProUser = effectiveIsProUser ?? checkIsPro(profile?.subscription_status);
    const [customState, setCustomState] = useState(() => ({ ownerId: focusOwnerId, picks: readSavedCustomPicks(focusOwnerId) }));
    if (customState.ownerId !== focusOwnerId) setCustomState({ ownerId: focusOwnerId, picks: readSavedCustomPicks(focusOwnerId) });
    const customPicks = customState.ownerId === focusOwnerId ? customState.picks : readSavedCustomPicks(focusOwnerId);
    const { stats: customStatCards, slides: customAnalysisSlides } = customPicks;
    /** Picks or drops one card (1 to 4 stay picked) and saves the result for this account only. */
    const toggleCustomPick = (list: keyof CustomPicks, id: string) => {
        const now = customPicks[list];
        const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
        if (next.length < 1 || next.length > 4) return;
        const picks = { ...customPicks, [list]: next };
        setCustomState({ ownerId: focusOwnerId, picks });
        if (focusOwnerId && !writeCustomPicks(focusOwnerId, picks)) logger.warn('Failed to save custom card preferences');
    };
    const selectedToolGroup = useMemo(
        () => ANALYTICS_TOOL_GROUPS.find(group => group.id === selectedFocusId) ?? ANALYTICS_TOOL_GROUPS[0],
        [selectedFocusId]
    );
    const isCustomFocus = selectedFocusId === 'custom';
    const showLegacyClearDelivery = isCustomFocus && customStatCards.includes('clarity_score');

    // Optimization: Memoize filtered stat cards for O(1) lookup in render path
    const displayedStatCards = useMemo(() => {
        const selectedSet = new Set(isCustomFocus ? customStatCards : selectedToolGroup.statCardIds);
        return STAT_CARD_OPTIONS.filter(option => selectedSet.has(option.id));
    }, [customStatCards, isCustomFocus, selectedToolGroup]);

    // #G4 §3: the analysis carousel is retired in favor of a stacked layout — every selected tool is
    // rendered in order (no embla API, no active-slide gating, no indicator dots).

    // Optimization: Memoize filtered analysis slides for O(1) lookup in render path
    const displayedAnalysisSlides = useMemo(() => {
        const optionsById = new Map<string, AnalysisSlideConfig>(ANALYSIS_SLIDE_OPTIONS.map(option => [option.id, option]));
        return (isCustomFocus ? customAnalysisSlides : selectedToolGroup.analysisSlideIds)
            .map(id => optionsById.get(id))
            .filter((option): option is AnalysisSlideConfig => Boolean(option));
    }, [customAnalysisSlides, isCustomFocus, selectedToolGroup]);

    const focusLabel = isCustomFocus ? 'Custom' : selectedToolGroup.label;

    const goalTakes = useMemo(() => (sessionHistory ?? []).map((s): GoalTake => {
        const { wpm, pausesPerMin, fillersPerMin } = takeRates(s);
        return {
            product: s.product ?? null, wpm, measurements: s.pause_metrics,
            pausesPerMin: pausesPerMin === null ? null : Number(pausesPerMin),
            silencePercent: pausesShareMethod(s, s) ? s.pause_metrics?.silencePercentage ?? null : null,
            fillersPerMin: fillersPerMin === null ? null : Number(fillersPerMin),
        };
    }), [sessionHistory]);
    /** PO 2026-12-27: the newest session against the one before it in the same product, or simply the one before it. Older first. */
    const comparedSessions = useMemo(() => {
        const [newest, ...earlier] = sessionHistory ?? [];
        const before = earlier.find(s => s.product === newest?.product) ?? earlier[0];
        if (!newest || !before) return null;
        return [before, newest].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map(s => {
            // #45: the same measures, evidence and rounding as the Recent sessions row; unmeasured stays null.
            const { wpm, pausesPerMin, fillersPerMin } = takeRates(s);
            return {
                id: s.id,
                title: s.product ? PRODUCT_LABEL[s.product] : 'Session',
                when: `${shortDate(s.created_at)}, ${shortTime(s.created_at)}`,
                wpm,
                pauses_per_min: pausesPerMin === null ? null : Number(pausesPerMin),
                fillers_per_min: fillersPerMin === null ? null : Number(fillersPerMin),
                fillers_none_detected: noneDetected(s),
                measurements: s.pause_metrics,
                duration_seconds: s.duration,
            };
        }) as React.ComponentProps<typeof SessionComparisonDialog>['sessions'];
    }, [sessionHistory]);

    const trendData = useMemo((): TrendDataPoint[] => {
        if (!sessionHistory || sessionHistory.length === 0) return [];
        let previousDay = '';
        const scorable = (s: PracticeSession, metrics: ReturnType<typeof getSessionAnalysisMetrics>) =>
            metrics.isClarityScorable && typeof s.clarity_score === 'number' && metrics.fillerCount !== null;
        const charted = sessionHistory.slice(0, TREND_SESSIONS);
        // #1818, criterion 6: this score is built from the filler count and the pace, so it is drawn only for takes whose fillers were
        // counted, and whose pace was measured, the way the newest scored one's were.
        const newestScored = charted.find((s) => pacesShareMethod(s, s) && scorable(s, getSessionAnalysisMetrics(s)));
        const newestPauses = charted.find((s) => pausesShareMethod(s, s));
        const newestPace = charted.find((s) => typeof s.wpm === 'number' && pacesShareMethod(s, s));
        return charted.reverse().map((s, i) => {
            const metrics = getSessionAnalysisMetrics(s);
            // #1047: gate EVERY transcript-derived trend point on transcript-state provenance, not numeric
            // presence — a not_captured/expired session's sentinel 0/{} must never chart as a real point.
            // null = omitted point (Recharts renders a gap).
            // Criterion 6: and only when its pace was measured the way the newest measured one was.
            const wpmShowable = typeof s.wpm === 'number' && newestPace !== undefined && pacesShareMethod(newestPace, s);
            const fillerShowable = metrics.fillerCount !== null;
            // PO 2026-12-23: the Clear delivery trend leaves out takes whose fillers weren't measured.
            const clarityMeasured = scorable(s, metrics);
            const clarityCountedAlike = newestScored !== undefined && sameFillerMethod(newestScored.pause_metrics, s.pause_metrics);
            const clarityPacedAlike = newestScored !== undefined && pacesShareMethod(newestScored, s);
            const clarityShowable = clarityMeasured && clarityCountedAlike && clarityPacedAlike;
            // #1258 D8: one date label per calendar day (the first session of that day).
            const day = shortDate(s.created_at);
            const dayLabel = day !== previousDay ? day : '';
            previousDay = day;
            return {
                i,
                dayLabel,
                createdAt: s.created_at,
                product: s.product ?? null,
                wpm: wpmShowable ? metrics.wpm : null,
                ...(newestPace && (typeof s.wpm === 'number' || hasValidPauseEvidence(s.pause_metrics)) && !pacesShareMethod(newestPace, s) ? { pacePausesMeasuredDifferently: true as const } : {}),
                clarity: clarityShowable ? metrics.clarityScore : null,
                ...(clarityMeasured && !clarityCountedAlike ? { clarityCountedDifferently: true as const } : {}),
                ...(clarityMeasured && !clarityPacedAlike ? { clarityPacedDifferently: true as const } : {}),
                fillers: fillerShowable ? metrics.fillerCount : null,
                // #1258 D8: a session without valid pause evidence is LEFT OUT (null), never plotted as 0 — the
                // cause of the flat 0/min line. Same validator the Pause rhythm aggregate uses.
                // Criterion 6: and so is one whose pauses were measured another way than the newest measured session's.
                pauses: newestPauses && pausesShareMethod(newestPauses, s) ? Number(takeRates(s).pausesPerMin) : null,
            };
        });
    }, [sessionHistory]);

    // #1258 D5 (PO 2026-10-07): the rule card and the filler card read the NEWEST 4 sessions, equally weighted.
    // `calculateOverallStats` already counts each metric only over sessions that measured it (a measured zero counts,
    // missing data doesn't); the filler average is the mean of the window's measured filler counts.
    const recent = useMemo((): RecentWindow => {
        const windowed = (sessionHistory ?? []).slice(0, RECENT_WINDOW_SESSIONS);
        if (windowed.length === 0) return { sessions: 0, stats: null, fillersPerSession: null, fillersPerMin: null };
        const newestPauses = windowed.find((s) => pausesShareMethod(s, s));
        const measured = windowed
            .map((s) => ({ count: getSessionAnalysisMetrics(s).fillerCount, seconds: s.duration ?? 0, measurements: s.pause_metrics }))
            .filter((m): m is typeof m & { count: number } => m.count !== null);
        const counts = measured.map((m) => m.count);
        // #1573 Codex P1 4230859591: the per-minute rate behind the filler judgment and the rule-card driver is pooled over
        // the same measured true-filler counts the card averages (same rate basis as calculateOverallStats).
        const fillerSeconds = measured.reduce((a, m) => a + (m.seconds > 0 ? m.seconds : 0), 0);
        const fillerTotal = measured.reduce((a, m) => a + (m.seconds > 0 ? m.count : 0), 0);
        return {
            sessions: windowed.length,
            stats: calculateOverallStats(windowed) as OverallStats,
            fillersPerSession: counts.length > 0 ? counts.reduce((a, b) => a + b, 0) / counts.length : null,
            fillerMeasuredSessions: counts.length,
            fillerMethodsMixed: measured.some((m) => !sameFillerMethod(measured[0].measurements, m.measurements)),
            pauseMeasuredSessions: newestPauses ? windowed.filter((s) => pausesShareMethod(newestPauses, s)).length : 0,
            fillersPerMin: fillerSeconds > 0 ? Number(calculateRatePerMinute(fillerTotal, fillerSeconds, 1)) : null,
        };
    }, [sessionHistory]);
    // PO 2026-12-27: the newest session that has a score, read the way its saved review reads it. A short newest take says why it has none.
    /** Counts removals, so the saved review is read again and never keeps showing text written from a removed transcript. */
    const [transcriptsRemoved, setTranscriptsRemoved] = useState(0);
    const newestSessionId = sessionHistory?.[0]?.id ?? null;
    const improvementOwnerId = profile?.id ?? null;
    const improvementQuery = useQuery({
        queryKey: ['sessionImprovementV3', improvementOwnerId, newestSessionId, 'latest-scored'],
        queryFn: () => loadLatestImprovement(sessionHistory ?? [], improvementOwnerId ?? ''),
        enabled: Boolean(improvementOwnerId && newestSessionId),
        staleTime: 60_000,
        retry: false,
    });
    const assessmentTrendQuery = useQuery({
        queryKey: ['assessmentTrend', improvementOwnerId, newestSessionId],
        queryFn: () => loadAssessmentTrend(sessionHistory ?? [], improvementOwnerId ?? ''),
        enabled: Boolean(!sessionId && improvementOwnerId && newestSessionId),
        staleTime: 60_000,
        retry: false,
    });
    const scoredSession = sessionHistory?.find(s => s.id === improvementQuery.data?.sessionId);
    const scoredWhen = scoredSession ? `${shortDate(scoredSession.created_at)}, ${shortTime(scoredSession.created_at)}` : null;
    const cardWindow = useMemo((): RecentWindow => ({
        ...recent,
        // A failed read says it failed: never an endless "Checking", and never "needs two takes".
        improvement: !improvementOwnerId || !newestSessionId ? { status: 'unavailable' }
            : improvementQuery.isError ? { status: 'failed' } : improvementQuery.data?.improvement,
        improvementNote: scoredWhen && improvementQuery.data?.newest ? latestScoredNote(scoredWhen, improvementQuery.data.newest) : null,
    }), [recent, improvementOwnerId, newestSessionId, improvementQuery.isError, improvementQuery.data, scoredWhen]);
    const recentSummary = useMemo(() => recent.stats ? getNarrativeSummary({
        avgWpm: recent.stats.averageWPM,
        avgPausesPerMin: recent.stats.avgPausesPerMin,
        avgFillerWordsPerMin: recent.fillersPerMin,
        avgClarity: recent.stats.avgClarity,
    }) : null, [recent]);

    logger.debug({ loading, error, sessions: sessionHistory?.length }, '[AnalyticsDashboard] Rendering');

    const targetSession = useMemo(() => {
        if (!sessionId || !sessionHistory) return null;
        const sessionsById = new Map(sessionHistory.map(session => [session.id, session]));
        return sessionsById.get(sessionId) ?? null;
    }, [sessionId, sessionHistory]);
    const targetSessionMetrics = useMemo(
        () => targetSession ? getSessionAnalysisMetrics(targetSession) : null,
        [targetSession]
    );
    // #1306: a COMPLETED session must carry exactly one valid next-action signal. The saved review now owns the
    // page's next action (#1258 G20), so the signal's generic copy is no longer shown; a missing or invalid signal on a
    // completed session stays a visible data-integrity error (PM 2026-09-25).
    const targetMissingNextAction = useMemo(() => {
        if (!targetSession || targetSession.status !== 'completed') return false;
        return !validateNextActionSignal(targetSession.next_action_signal).ok;
    }, [targetSession]);
    // #1258 G20: the saved session's date ("24 Sep"; the product is appended by the review header). NO ordinal on the
    // detail route (#1535 Codex P2 r4112111970): `useAnalytics` passes only the opened session there, so a position in
    // "this account's history" cannot be known — every detail would read "Session 1". Nothing shown beats a wrong number.
    const targetSessionLabel = useMemo(() => {
        if (!targetSession) return null;
        const created = new Date(targetSession.created_at);
        // G20's short date ("24 Sep"): the header must fit a 320px phone beside its eyebrow.
        return Number.isNaN(created.getTime()) ? null : created.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    }, [targetSession]);

    // PO 2026-12-23 (A7): a raised, filled control that names the current focus, with a plain hint and "Reset to default".
    const selectedFocusLabel = isCustomFocus ? 'Custom' : selectedToolGroup.label;
    const focusControl = (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    title={FOCUS_CONTROL_HINT}
                    aria-describedby="analytics-focus-hint"
                    className="inline-flex h-10 items-center gap-2 self-start rounded-lg bg-white px-3.5 text-[14px] font-bold text-ink shadow-md hover:bg-white/90 hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signature focus-visible:ring-offset-2"
                    data-testid={TEST_IDS.ANALYTICS_FOCUS_TRIGGER}
                    data-selected={selectedFocusId}
                >
                    Focus: {selectedFocusLabel}
                    <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    <span id="analytics-focus-hint" className="sr-only">{FOCUS_CONTROL_HINT}</span>
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
                <DropdownMenuLabel>Choose what you want to improve</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup
                    value={selectedFocusId}
                    onValueChange={(value) => chooseFocus(value as AnalyticsFocusId)}
                >
                    {ANALYTICS_TOOL_GROUPS.map(group => (
                        <DropdownMenuRadioItem key={group.id} value={group.id} className="items-start">
                            <span className="flex flex-col gap-0.5">
                                <span className="font-semibold">{group.label}</span>
                                {/* PO 2026-12-24 (#32): each choice names the cards it shows, then its trends. */}
                                <span className="text-xs leading-snug text-muted-foreground">{group.purpose}</span>
                                <span className="text-xs leading-snug text-muted-foreground">{group.outcome}</span>
                            </span>
                        </DropdownMenuRadioItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuRadioItem value="custom" className="items-start">
                        <span className="flex flex-col gap-0.5">
                            <span className="font-semibold">Custom</span>
                            <span className="text-xs leading-snug text-muted-foreground">Advanced: choose specific metrics when you already know what to inspect.</span>
                        </span>
                    </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    onSelect={() => chooseFocus(DEFAULT_ANALYTICS_TOOL_GROUP)}
                    disabled={selectedFocusId === DEFAULT_ANALYTICS_TOOL_GROUP}
                    data-testid="analytics-focus-reset"
                >
                    Reset to default
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
    const newestSession = !sessionId && sessionHistory && sessionHistory.length > 0 ? sessionHistory[0] : null;
    // #1472: all-time numbers exist only for a complete aggregate; otherwise the all-time cards and header count stay empty.
    const overallStats = allTime.status === 'complete' ? allTime.stats : null;

    return (
        <div className="space-y-6" data-testid={TEST_IDS.ANALYTICS_DASHBOARD}>
            {/* #1258 D5: on the overview the ink header leads every state and owns the page h1. */}
            {!sessionId && (
                <ProgressHeader
                    sessionCount={overallStats ? Number(overallStats.totalSessions) || 0 : 0}
                    firstSessionAt={firstSessionAt}
                    latest={newestSession ? { product: newestSession.product ?? null, createdAt: newestSession.created_at } : null}
                    focusLabel={focusLabel}
                    focusControl={newestSession ? focusControl : null}
                />
            )}
            {/* #1472: when the all-time aggregate is unavailable, say so instead of presenting the latest page as all-time. */}
            {!sessionId && allTime.status === 'unavailable' && (
                <p className="text-sm text-muted-foreground" data-testid="progress-alltime-unavailable">
                    Your all-time totals can&rsquo;t load right now &mdash; showing your latest sessions.
                </p>
            )}
            {loading ? (
                <AnalyticsDashboardSkeleton />
            ) : error && overallStats === null ? (
                <ErrorDisplay error={error} />
            ) : error && !sessionId ? (
                /* #1472: the recent history failed but the all-time aggregate is complete (server summary): keep the totals and
                   say the recent list can't load — never the "no sessions yet" empty state, never a hidden summary. */
                <div className="space-y-4" data-testid="analytics-recent-history-unavailable">
                    <p className="text-sm text-muted-foreground">Your recent sessions can&rsquo;t load right now &mdash; your all-time totals are below.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {STAT_CARD_OPTIONS.filter((option) => ALL_TIME_CARD_IDS.has(option.id)).map((option) => (
                            <StatCard
                                key={option.id}
                                icon={option.icon}
                                label={option.label}
                                value={option.getValue(overallStats, NO_RECENT)}
                                unit={option.unit}
                                interpretation={option.getInterpretation?.(overallStats, NO_RECENT)}
                                detail={option.getDetail?.(overallStats, NO_RECENT)}
                                metric={option.metric}
                                testId={`stat-card-${option.id}`}
                            />
                        ))}
                    </div>
                </div>
            ) : error ? (
                <ErrorDisplay error={error} />
            ) : targetSession && targetSessionMetrics ? (
                /* Session Detail View */
                <div className="space-y-6">
                    {/* #1258 G20 (Where A): the session's saved review is the FIRST block, and owns the ONE next action. */}
                    <SavedPracticeLoopReview key={`${targetSession.id}:${transcriptsRemoved}`} sessionId={targetSession.id} sessionLabel={targetSessionLabel}
                        firstPartOnly={coachingReadsFirstPartOnly(resolveTranscriptView(targetSession))} />
                    {/* #1045: the Progress loop keeps its metrics and evidence; its competing "Practice this next"
                        sentence and button give way to the review's single action (PM 2026-09-25). */}
                    <ProgressPanel session={targetSession} nextActionOwnedByReview />
                    {/* Outcome 4: when this session is a linked repeat, name the session it repeated and the stored result. */}
                    <RepeatOriginSection sessionId={targetSession.id} />

                    {/* #1306 metrics-only: no transcript is stored, so there is no transcript-quality caveat. */}

                    {/* Session Metrics Summary */}
                    <div className={`grid grid-cols-1 ${showLegacyClearDelivery ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-4`}>
                        {/* #1047 PR-U1: transcript-derived tiles show only when transcript-state provenance
                            allows it; a not_captured session's sentinel 0/{} renders as Not enough data, an
                            expired session still shows its genuinely persisted measurements. */}
                        <StatCard
                            icon={<Gauge />}
                            label="Speaking Pace"
                            value={typeof targetSession.wpm === 'number' ? targetSessionMetrics.wpm : NOT_ENOUGH_DATA}
                            unit="WPM"
                            // #1131 round-4 (#1): for an EXPIRED row the transcript is gone but measurements
                            // persist, so the recomputed *Explanation (word/error/filler counts, errorCount=0
                            // from absent text) is potentially FALSE while the persisted value still shows —
                            // withhold it. (not_captured keeps its honest evidence-free "cannot be scored"
                            // explanation; available keeps its transcript-backed narrative.)
                            description={targetSessionMetrics.wpmExplanation}
                            testId={TEST_IDS.STAT_CARD_SPEAKING_PACE}
                        />
                        {/* PO/Sam 2026-12-24: a legacy diagnostic, only for someone who chose Custom and its card. */}
                        {/* #1045: one vocabulary for absent evidence. A bare "--" reads as a rendering
                            glitch; "Not enough data" states what is actually true about this session. */}
                        {showLegacyClearDelivery && <StatCard
                            icon={<Target />}
                            label={LEGACY_CLEAR_DELIVERY_LABEL}
                            value={(targetSessionMetrics.isClarityScorable && typeof targetSession.clarity_score === 'number') ? targetSessionMetrics.clarityScore : NOT_ENOUGH_DATA}
                            unit={(targetSessionMetrics.isClarityScorable && typeof targetSession.clarity_score === 'number') ? '%' : undefined}
                            // #1131 round-4 (#1): withhold the recomputed clarity narrative ONLY for an EXPIRED
                            // row — the persisted clarity SCORE may still show, but the explanation (recomputed
                            // with errorCount=0 from absent text) would be a false statement. not_captured keeps
                            // its honest "cannot be scored" copy.
                            description={targetSessionMetrics.clarityExplanation}
                            testId={TEST_IDS.CLARITY_SCORE_VALUE}
                        />}
                        <StatCard
                            icon={<TrendingUp />}
                            label="Detected filler words"
                            value={targetSessionMetrics.fillerCount === null ? NOT_ENOUGH_DATA : targetSessionMetrics.fillerCount}
                            // #1131 round-4 (#1): same rule for the filler narrative — withhold only for an
                            // EXPIRED row rather than recompute from absent text.
                            description={targetSessionMetrics.fillerExplanation}
                            testId={TEST_IDS.FILLER_COUNT_VALUE}
                        />
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                        {/* Transcript Panel */}
                        <Card className="lg:col-span-2">
                            <CardHeader className="flex flex-row items-center justify-between">
                                <CardTitle className="flex items-center gap-2">
                                    <Mic className="h-5 w-5 text-signature-text" />
                                    Transcript
                                </CardTitle>
                                <div className="flex flex-wrap items-center justify-end gap-2">
                                    {resolveTranscriptView(targetSession).kind === 'available' && targetSession.status === 'completed' && (
                                        <RemoveTranscript sessionId={targetSession.id} onRemoved={() => setTranscriptsRemoved((n) => n + 1)} />
                                    )}
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => { downloadSessionPdf('session_detail', targetSession, profile?.email || 'User', isProUser, sessionHistory); }}
                                        className="gap-2"
                                    >
                                        <Download className="h-4 w-4" />
                                        Export PDF
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent className="space-y-4">
                                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground/70">
                                    <span className="uppercase tracking-wider">Recording provenance</span>
                                    <span
                                        className="rounded-md border border-[hsl(var(--border))] bg-muted px-2 py-1 text-foreground"
                                        data-testid="session-engine-metadata"
                                        data-model={targetSession.model_name ?? ''}
                                        data-engine-version={targetSession.engine_version ?? ''}
                                        data-device-type={targetSession.device_type ?? ''}
                                    >
                                        {formatSessionRecordingMode(targetSession)}
                                    </span>
                                </div>
                                {targetMissingNextAction && (
                                    // #1306: never a friendly empty state — a completed session without its next action is a
                                    // data-integrity failure, and it stays visible beside the saved review.
                                    <div className="p-4 rounded-lg border border-[hsl(var(--border))] text-destructive font-medium text-sm" data-testid="session-next-action-integrity-error" role="alert">
                                        Data integrity error: this completed session is missing its next action.
                                    </div>
                                )}
                                {/* #1306 Step 3: the retained transcript. Rendering is gated on the SERVER's
                                    transcript_state via resolveTranscriptView — never on whether text happens
                                    to be present, which would make "expired" and "failed to load" identical
                                    and would render stale text carried by a malformed response. */}
                                {(() => {
                                    const view = resolveTranscriptView(targetSession);
                                    if (view.kind === 'available') {
                                        return (
                                            <div className="mt-4 p-4 bg-muted rounded-lg border border-[hsl(var(--border))] text-sm leading-relaxed whitespace-pre-wrap"
                                                 data-testid="session-detail-transcript">
                                                {view.text}
                                            </div>
                                        );
                                    }
                                    const COPY: Record<'expired' | 'not_captured' | 'unavailable', string> = {
                                        // Position-neutral wording: the metrics are not necessarily "below" this
                                        // panel on every viewport or in every future layout.
                                        expired: 'This transcript is no longer available; session metrics are unaffected.',
                                        not_captured: 'No transcript was captured for this session. Session metrics are unaffected.',
                                        unavailable: 'This transcript could not be loaded. Session metrics are unaffected.',
                                    };
                                    const copy = COPY[view.kind];
                                    return (
                                        <div className="mt-4 p-4 bg-muted/50 rounded-lg border border-dashed border-[hsl(var(--border))] text-sm text-muted-foreground"
                                             data-testid={`session-detail-transcript-${view.kind}`}>
                                            {copy}
                                        </div>
                                    );
                                })()}
                                {/* #1258 / #1407: the saved Focus Points result, read-only; nothing for Open Mic. */}
                                <SavedFocusPointsCoverage sessionId={targetSession.id} />
                            </CardContent>
                        </Card>
                    </div>

                    <div className="flex justify-center pt-2">
                        <Button asChild variant="ghost" className="gap-2">
                            <NavLink to="/progress">
                                <BarChart className="h-4 w-4" />
                                Back to Dashboard
                            </NavLink>
                        </Button>
                    </div>
                </div>
            ) : !sessionHistory || sessionHistory.length === 0 ? (
                <>
                <EmptyState
                    title="Your trends start after one saved session"
                    description="Save a practice session to see pace, pauses, fillers, PDF reports, and progress history here."
                    action={{
                        label: "Start Practice Session",
                        href: "/session"
                    }}
                    icon={<BarChart className="w-10 h-10 text-signature-text" />}
                    compact
                    className="mx-auto max-w-3xl border border-border surface-shadow"
                    testId={TEST_IDS.ANALYTICS_EMPTY_STATE}
                    // Subtle upgrade option for Free users — only when payments are live (no dead button)
                    secondaryAction={!isProUser && arePaymentsEnabled() ? {
                        prefix: "Need more recording time?",
                        label: "Subscribe",
                        onClick: onUpgrade,
                        testId: TEST_IDS.ANALYTICS_UPGRADE_BUTTON
                    } : undefined}
                />
                {/* J5.c: an interrupted take is in History but is not a saved session, so trends still wait. */}
                <InterruptedTakesSection takes={interruptedTakes} readFailed={interruptedTakesReadFailed} />
                </>
            ) : (
                <>


                    {/* #1258 D5: Your latest review — the newest session's SAVED pair, read-only; nothing when none was saved. */}
                    {newestSession && (
                        <SavedPracticeLoopReview
                            sessionId={newestSession.id}
                            sessionLabel={`${shortDate(newestSession.created_at)}, ${shortTime(newestSession.created_at)}`}
                            eyebrow="Your latest review"
                            footerLink={{ to: `/progress/${newestSession.id}`, label: 'Open this session' }}
                            onlyWhenSaved
                        />
                    )}

                    {/* The Custom focus keeps its stat-card picker (the "What that's based on" heading is retired). */}
                    <div className="flex justify-end empty:hidden">
                        {isCustomFocus && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    {/* PO 2026-12-23 (A8): a raised, labelled control so the picker is not missed. */}
                                    <Button variant="outline" size="sm" className="gap-2 shadow-md" data-testid="choose-stat-cards-button">
                                        <Settings className="h-4 w-4" />
                                        Choose Stat Cards
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-64">
                                    <DropdownMenuLabel>Display Stats ({customStatCards.length}/4)</DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    {STAT_CARD_OPTIONS.map(option => {
                                        const checked = customStatCards.includes(option.id);
                                        return (
                                            <DropdownMenuCheckboxItem
                                                key={option.id}
                                                checked={checked}
                                                onCheckedChange={() => toggleCustomPick('stats', option.id)}
                                                disabled={
                                                    (!checked && customStatCards.length >= 4) ||
                                                    (checked && customStatCards.length <= 1)
                                                }
                                            >
                                                {option.label}
                                            </DropdownMenuCheckboxItem>
                                        );
                                    })}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                    </div>

                    {/* #1258 D5 (Rev 2 §5.5): the rule card — one data statement from the newest 4 sessions (PO 2026-10-07)
                        and one practice action; it replaces the "Do this next" hero. Not rendered below 2 sessions. */}
                    <RuleCard
                        sessionsUsed={recent.sessions}
                        driver={recentSummary?.driver ?? null}
                        wpm={numberOrNull(recent.stats?.averageWPM)}
                        fillersPerSession={recent.fillersPerSession}
                        fillerMeasuredSessions={recent.fillerMeasuredSessions}
                        fillersPerMin={recent.fillersPerMin}
                        clarity={numberOrNull(recent.stats?.avgClarity)}
                        pausesPerMin={numberOrNull(recent.stats?.avgPausesPerMin)}
                    />

                    {/* Dynamic Stat Cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {displayedStatCards.map(option => (
                            <StatCard
                                key={option.id}
                                icon={option.icon}
                                label={option.getLabel?.(cardWindow, overallStats) ?? option.label}
                                value={option.getValue(overallStats, cardWindow)}
                                unit={option.getUnit?.(cardWindow) ?? option.unit}
                                interpretation={option.getInterpretation?.(overallStats, cardWindow)}
                                detail={option.getDetail?.(overallStats, cardWindow)}
                                wrapValue={option.id === 'session_improvement' ? (shown) => <span data-testid="session-improvement-scored-take" data-session-id={scoredSession?.id}><ScoreBreakdown improvement={cardWindow.improvement}>{shown}</ScoreBreakdown></span> : undefined}
                                missingReason={allTimeMissingReason(option.id, allTime.status) ?? option.getMissingReason?.(overallStats, cardWindow)}
                                metric={option.metric}
                                testId={`stat-card-${option.id}`}
                            />
                        ))}
                    </div>

                    {/* #1258 D7: Trends — one card, every row collapsed on mount; the selected focus picks the rows. The custom
                        focus keeps its analysis-tool picker beside the heading. */}
                    <div className="space-y-6">
                        <TrendsCard
                            slideIds={displayedAnalysisSlides.map(option => option.id)}
                            trendData={trendData}
                            sessions={sessionHistory ?? []}
                            assessment={!improvementOwnerId ? undefined : assessmentTrendQuery.data ? { status: 'ready', trend: assessmentTrendQuery.data }
                                : { status: assessmentTrendQuery.isError ? 'failed' : 'loading' }}
                            headerAction={isCustomFocus ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        {/* PO 2026-12-23 (#41): raised and labelled, the same style as "Choose Stat Cards". */}
                                        <Button variant="outline" size="sm" className="gap-2 shadow-md" data-testid="choose-analysis-tools-button">
                                            <Settings className="h-4 w-4" aria-hidden="true" />
                                            Choose Analysis Tools
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-64">
                                        <DropdownMenuLabel>Display Analysis ({customAnalysisSlides.length}/4)</DropdownMenuLabel>
                                        <DropdownMenuSeparator />
                                        {ANALYSIS_SLIDE_OPTIONS.map(option => {
                                            const checked = customAnalysisSlides.includes(option.id);
                                            return (
                                                <DropdownMenuCheckboxItem
                                                    key={option.id}
                                                    checked={checked}
                                                    onCheckedChange={() => toggleCustomPick('slides', option.id)}
                                                    disabled={
                                                        (!checked && customAnalysisSlides.length >= 4) ||
                                                        (checked && customAnalysisSlides.length <= 1)
                                                    }
                                                >
                                                    {option.label}
                                                </DropdownMenuCheckboxItem>
                                            );
                                        })}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : undefined}
                        />

                        {/* Session History Section - Moved below carousel */}
                        <div id="session-history-section">
                            {/* #G4 §5: "Recent sessions" — exactly the 2 most recent (the default recent window; older sessions are available below). #1258 D9: one white card, rows divided by a hairline. */}
                            <div className="mb-3 flex items-start justify-between gap-3">
                                <h2 className="text-[20px] font-extrabold text-neutral-heading">Recent sessions</h2>
                            </div>
                            {comparedSessions && <CompareBand sessions={comparedSessions} onCompare={() => setShowComparison(true)} />}
                            <div className="divide-y divide-neutral-border-soft overflow-hidden rounded-[14px] border border-neutral-border-strong bg-white" data-testid={TEST_IDS.SESSION_HISTORY_LIST}>
                                {sessionHistory && sessionHistory.length > 0 ? (
                                    sessionHistory.slice(0, 2).map((session) => (
                                        <SessionHistoryItem
                                            key={session.id}
                                            session={session}
                                            sessionHistory={sessionHistory}
                                            isPro={isProUser}
                                            profileName={profile?.email || 'User'}
                                        />
                                    ))
                                ) : (
                                    <div className="py-12 text-center font-semibold text-neutral-secondary">
                                        <p>No sessions recorded yet.</p>
                                    </div>
                                )}
                            </div>
                            {improvementOwnerId && <OlderSessionHistory key={`${improvementOwnerId}:${sessionHistory[0]?.id ?? ''}`}
                                ownerId={improvementOwnerId} history={sessionHistory} total={allTime.status === 'complete' ? allTime.stats.totalSessions : null}
                                isPro={isProUser} profileName={profile?.email || 'User'} />}
                            <InterruptedTakesSection takes={interruptedTakes} readFailed={interruptedTakesReadFailed} />
                        </div>

                        {/* #1258 D5 (Rev 2 §5.3): goals follow Recent sessions, unchanged. */}
                        {improvementOwnerId && <GoalsSection key={improvementOwnerId} ownerId={improvementOwnerId} takes={goalTakes} improvement={cardWindow.improvement} />}
                    </div>

                    {
                        comparedSessions && (
                            <SessionComparisonDialog
                                open={showComparison}
                                onOpenChange={setShowComparison}
                                sessions={comparedSessions}
                            />
                        )
                    }
                </>
            )}
        </div>
    );
};
