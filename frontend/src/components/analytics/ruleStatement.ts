/** #1258 D5 (Rev 2 §5.5 + C9) — the rule card's one data statement, per driver. The pause count is every meaningful pause (transition + extended), never "long" (C9). */
import { ANALYTICS_THRESHOLDS } from '@/utils/sessionAnalysis';
import { fillerRatePhrase } from '@/utils/coachingNarrative';

export interface RuleSignals {
    /** `getNarrativeSummary(...).driver` for the window; null = every signal on target. */
    driver: string | null;
    wpm: number | null;
    fillersPerSession: number | null;
    /** How many sessions that average covers. One session is not an average. */
    fillerMeasuredSessions?: number;
    /** The window's pooled true-filler rate — the value the filler driver was chosen on. */
    fillersPerMin: number | null;
    clarity: number | null;
    pausesPerMin: number | null;
}

const MIN = ANALYTICS_THRESHOLDS.TARGET_WPM_MIN;
const MAX = ANALYTICS_THRESHOLDS.TARGET_WPM_MAX;

/** The sentence and chip for a driver, or null when the window can't support a true statement. */
export function ruleStatement({ driver, wpm, fillersPerSession, fillerMeasuredSessions, fillersPerMin, pausesPerMin }: RuleSignals):
    { sentence: string; metric: string | null } | null {
    switch (driver) {
        case null:
            // `getTryThisNext` returns driver null BOTH when every signal is on target AND when none was measurable
            // (CLI PM 6048239789). The sentence names pace and fillers, so it is said only when both were measured in the
            // window; otherwise there is no true statement and the card is withheld. PO 2026-12-23: Clear delivery is not a
            // recommendation signal, so it is neither named nor required here.
            if (wpm === null || fillersPerSession === null) return null;
            return { sentence: 'Pace and fillers are on target.', metric: null };
        case 'pace': {
            if (wpm === null) return null;
            const n = Math.round(wpm);
            if (n < MIN) return { sentence: `Your pace averaged ${n} words a minute, under the ${MIN}–${MAX} target.`, metric: 'pace' };
            if (n > MAX) return { sentence: `Your pace averaged ${n} words a minute, over the ${MIN}–${MAX} target.`, metric: 'pace' };
            return null;
        }
        case 'filler words':
            // PO 2026-10-09: the count the user relates to, then the per-minute rate the focus was chosen on.
            return fillersPerSession === null || fillersPerMin === null ? null
                : fillerMeasuredSessions === 1
                    ? { sentence: `You used ${fillersPerSession} filler ${fillersPerSession === 1 ? 'word' : 'words'} in your one measured session, ${fillerRatePhrase(fillersPerMin)}.`, metric: 'fillers' }
                : { sentence: `You averaged ${fillersPerSession.toFixed(1)} filler words per session, ${fillerRatePhrase(fillersPerMin)}.`, metric: 'fillers' };
        case 'pause rhythm':
            return pausesPerMin === null ? null : { sentence: `You averaged ${pausesPerMin.toFixed(1)} pauses a minute.`, metric: 'pauses' };
        default:
            return null;
    }
}
