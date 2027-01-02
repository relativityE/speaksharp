import { pauseDenominatorSeconds, pausesComparable, samePauseMethod } from '@/contracts/pauseMethod';

/** What a saved take says about its pauses: its measurements and its own length. */
export interface TakePauses { pause_metrics?: unknown; duration?: unknown }

const readable = (take: TakePauses): boolean => pauseDenominatorSeconds(take.pause_metrics, take.duration) !== null;

/** Two whole scores may be set side by side: pauses were measured over the same part of each take, and over a part that take can have. */
export const scoresSharePauseMethod = (a: TakePauses, b: TakePauses): boolean =>
    samePauseMethod(a.pause_metrics, b.pause_metrics) && readable(a) && readable(b);

/** Two takes' pauses may be set side by side: both really measured them, the same way. A take against itself says its own are usable. */
export const pausesShareMethod = (a: TakePauses, b: TakePauses): boolean =>
    pausesComparable(a.pause_metrics, b.pause_metrics) && readable(a) && readable(b);

export const PAUSE_METHOD_DIFFERS_COPY = 'Pauses were measured in a different way in these two sessions, so they aren\u2019t compared.';
export const SCORE_PAUSE_METHOD_DIFFERS_COPY = 'Score: not compared, because pauses were measured in a different way in the two takes.';
