import type { SessionImprovement } from './sessionImprovement';

export const SESSION_IMPROVEMENT_FAILED_COPY = 'Session improvement couldn’t load. Refresh to try again.';

/**
 * PO 2026-12-23: why Session improvement has no number. Undefined = still loading. Shared by the Progress stat card,
 * the goals card, the saved session and the after-recording screen so all say the same thing about the same session.
 */
export const sessionImprovementReason = (improvement: SessionImprovement | undefined): string | null => {
    if (improvement === undefined) return 'Checking your newest session\u2026';
    switch (improvement.status) {
        case 'comparison':
        case 'baseline': return null;
        case 'failed': return SESSION_IMPROVEMENT_FAILED_COPY;
        case 'partial': return 'Not every signal was measured in this session, so it has no overall score.';
        default: return 'Needs a saved session with pace, pauses and fillers measured (at least 30 seconds and 75 words).';
    }
};

/** PO 2026-12-24: "55 / 100" once this session has a score; null otherwise. */
export const sessionImprovementScoreLabel = (improvement: SessionImprovement | undefined): string | null =>
    improvement?.status === 'comparison' || improvement?.status === 'baseline' ? `${improvement.score} / 100` : null;

const points = (n: number) => `${n > 0 ? '+' : n < 0 ? '\u2212' : ''}${Math.abs(n)} ${Math.abs(n) === 1 ? 'pt' : 'pts'}`;

/** What the score is set against: "+15 pts vs. your first session (40)", "+2 pts vs. your recent average (48)", or the baseline line. */
export const sessionImprovementChangeLabel = (improvement: SessionImprovement | undefined): string | null => {
    if (improvement?.status === 'baseline') return improvement.firstSession ? 'First session sets your baseline' : 'This session sets your new baseline';
    if (improvement?.status !== 'comparison') return null;
    const against = improvement.firstSession ? 'first session' : improvement.earlierTakes === 1 ? 'earlier session' : 'recent average';
    return `${points(improvement.points)} vs. your ${against} (${improvement.average})`;
};

const sessions = (n: number) => `${n} earlier matching ${n === 1 ? 'session' : 'sessions'}`;

/** Which earlier sessions the average uses, for a comparison; null otherwise. */
export const sessionImprovementWindowDetail = (improvement: SessionImprovement | undefined): string | null => {
    if (improvement?.status !== 'comparison') return null;
    const { earlierTakes, skipped } = improvement;
    const used = earlierTakes === 1 ? `Compared with your ${sessions(1)}.` : `Your recent average uses your ${sessions(earlierTakes)}.`;
    return skipped ? `${used} Left out: ${skipped} ${skipped === 1 ? 'session' : 'sessions'} that ${skipped === 1 ? 'wasn' : 'weren'}\u2019t fully measured or counted fillers another way.` : used;
};
