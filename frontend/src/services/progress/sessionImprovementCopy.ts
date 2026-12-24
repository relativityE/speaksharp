import type { SessionImprovement } from './sessionImprovement';

/**
 * PO 2026-12-23: why Session improvement has no number. Undefined = still loading. Shared by the Progress stat card,
 * the goals card, the saved session and the after-recording screen so all say the same thing about the same comparison.
 */
export const sessionImprovementReason = (improvement: SessionImprovement | undefined): string | null => {
    if (improvement === undefined) return 'Checking your newest session\u2026';
    switch (improvement.status) {
        case 'comparison': return null;
        case 'baseline': return 'Baseline established. Record another comparable take to see a change.';
        case 'partial': return improvement.fillerMethodDiffers
            ? 'Fillers were counted in a different way in some of these takes, so there is no overall comparison.'
            : 'Not every signal was measured in these takes, so there is no overall comparison.';
        default: return 'Needs two comparable saved takes with pace, pauses and fillers measured.';
    }
};

/**
 * Verified in calculateSessionImprovement: the percent compares the rolling average of the latest up-to-4
 * comparable sessions with the up-to-4 window ending one session earlier — not the newest take against one previous
 * take. Card and goals read-out both use these words, so they describe the same computation.
 */
export const SESSION_IMPROVEMENT_COMPARISON_LABEL = 'Recent comparable sessions vs the preceding rolling window';

const sessions = (n: number) => `${n} comparable ${n === 1 ? 'session' : 'sessions'}`;

/** The window sizes actually averaged, for a comparison; null otherwise. */
export const sessionImprovementWindowDetail = (improvement: SessionImprovement | undefined): string | null =>
    improvement?.status === 'comparison'
        ? `Average of your latest ${sessions(improvement.latestTakes)} vs the ${sessions(improvement.priorTakes)} ending one session earlier (up to 4 each).`
        : null;

/** "+4.2%" / "−1.5%" for a comparison; null otherwise. */
export const sessionImprovementPercentLabel = (improvement: SessionImprovement | undefined): string | null =>
    improvement?.status === 'comparison'
        ? `${improvement.percent >= 0 ? '+' : '\u2212'}${Math.abs(improvement.percent).toFixed(1)}%`
        : null;
