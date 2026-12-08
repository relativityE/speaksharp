// The same pace band, target and copy drive the coaching cue and its repeat comparison.
export const PACE_MIN_WPM = 130;
export const PACE_MAX_WPM = 150;
const units = 'words per minute';

export const PACE_PRACTICE = {
    fast: {
        reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', comparator: 'above_target',
        target: { metric: 'pace', direction: 'decrease', targetValue: PACE_MAX_WPM, units },
        copy: `Slow toward ${PACE_MAX_WPM} ${units}`,
    },
    slow: {
        reasonCode: 'PACE_TOO_SLOW', actionCode: 'SPEED_UP', comparator: 'below_target',
        target: { metric: 'pace', direction: 'increase', targetValue: PACE_MIN_WPM, units },
        copy: `Lift pace toward ${PACE_MIN_WPM} ${units}`,
    },
} as const;

export function pacePracticeFor(wpm: number | null | undefined) {
    if (typeof wpm !== 'number' || !Number.isFinite(wpm) || wpm <= 0) return null;
    if (wpm > PACE_MAX_WPM) return PACE_PRACTICE.fast;
    if (wpm < PACE_MIN_WPM) return PACE_PRACTICE.slow;
    return null;
}
