// The same pace band, target and copy drive the coaching cue and its repeat comparison.
export const PACE_MIN_WPM = 130;
export const PACE_MAX_WPM = 150;
/** 128 and 130 words a minute sound the same, and one word either way moves a short take by more: this close to the band is on track. */
export const PACE_NEAR_WPM = 5;
export const paceOnTrack = (wpm: number): boolean => wpm >= PACE_MIN_WPM - PACE_NEAR_WPM && wpm <= PACE_MAX_WPM + PACE_NEAR_WPM;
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
    if (paceOnTrack(wpm)) return null;
    return wpm > PACE_MAX_WPM ? PACE_PRACTICE.fast : PACE_PRACTICE.slow;
}
