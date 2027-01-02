import { FILLER_RATE_ZERO_QUALITY, PACE_IDEAL, PACE_TOLERANCE, SILENCE_IDEAL, SILENCE_TOLERANCE } from '@/utils/aggregateProgress';
import { PROGRESS_ELIGIBILITY } from './buildProgressEvaluation';
import { transcriptPartPoints, type TranscriptPart } from '@/contracts/transcriptPoints';
import { type Measured, type ScoreMetric, type SessionImprovement } from './sessionImprovement';

export const SESSION_IMPROVEMENT_FAILED_COPY = 'Session improvement couldn’t load. Refresh to try again.';

const { MIN_DURATION_SECONDS, MIN_WORD_COUNT } = PROGRESS_ELIGIBILITY;
const FIRST_SCORE_COPY = 'Your first scored session sets your baseline.';
export const BASELINE_ASSESSMENT_COPY = 'This is a delivery assessment, not a change from an earlier session.';

/** PO 2026-12-27: each part's name and what earns its full points, from the scorer's own targets. */
export const SCORE_PART_COPY: Readonly<Record<ScoreMetric, { name: string; rule: string }>> = {
    filler: { name: 'Filler words', rule: `Full points for 0 detected (best effort), 0 points at ${FILLER_RATE_ZERO_QUALITY} or more a minute.` },
    pause: { name: 'Pauses', rule: `Full points when ${SILENCE_IDEAL[0]}\u2013${SILENCE_IDEAL[1]}% of the recording is silence, 0 points at ${SILENCE_IDEAL[1] + SILENCE_TOLERANCE}% or more.` },
    pace: { name: 'Pace', rule: `Full points at ${PACE_IDEAL[0]}\u2013${PACE_IDEAL[1]} words a minute, 0 points at ${PACE_IDEAL[0] - PACE_TOLERANCE} or ${PACE_IDEAL[1] + PACE_TOLERANCE}.` },
    content: { name: 'Transcript', rule: 'Focus Points: your points made, half for a point partly made. Open Mic: main idea 8, support 8, ending 4, judged by AI feedback.' },
};
/** The take's own number beside each part; null where the part has none of its own. */
export const measuredCopy = (metric: ScoreMetric, m: Measured): string | null => {
    switch (metric) {
        case 'filler': return m.fillers === 0 ? '0 detected, best effort' : `${m.fillers} detected, ${m.fillersPerMin.toFixed(1)} a minute`;
        case 'pause': return `${Math.round(m.silencePercent)}% silence, ${m.pausesPerMin.toFixed(1)} pauses a minute`;
        case 'pace': return `${Math.round(m.wpm)} words a minute`;
        default: return null;
    }
};
const TRANSCRIPT_PART_COPY: Readonly<Record<TranscriptPart, { name: string; clear: string; partly: string; missing: string }>> = {
    main_idea: { name: 'Main idea', clear: 'easy to find', partly: 'hinted at, not stated clearly', missing: 'not found' },
    support: { name: 'Support', clear: 'reasons or examples back it up', partly: 'only a little backs it up', missing: 'no reasons or examples found' },
    ending: { name: 'Ending', clear: 'closes with a conclusion or next step', partly: 'closes without a clear conclusion', missing: 'stops without one' },
};
/** One line per transcript part of an Open Mic score: "Main idea 8 / 8: easy to find". */
export const transcriptPartLines = (m: Measured): string[] => m.transcript
    ? transcriptPartPoints(m.transcript).map(({ part, earned, max }) => `${TRANSCRIPT_PART_COPY[part].name} ${earned} / ${max}: ${TRANSCRIPT_PART_COPY[part][m.transcript![part]]}`) : [];
/** Why an Open Mic score is out of 80. */
export const TRANSCRIPT_NOT_SCORED_COPY = 'Transcript: not scored, so this session is out of 80. AI feedback scores the other 20 when it is on and can read the whole take.';

/** Beside a score out of 80, on the card itself; null for any other. `coachingUnavailable`: coaching was on, but the service gave no answer. */
export const partialTotalNote = (improvement: SessionImprovement | undefined, coachingUnavailable = false): string | null =>
    (improvement?.status === 'comparison' || improvement?.status === 'baseline') && improvement.current.content === undefined
        ? coachingUnavailable ? 'Out of 80: AI coaching unavailable.'
            : 'Out of 80: AI feedback has not scored this transcript.' : null;

/** What kept a short session from having a score: "62 words, needs 75". */
const tooShortCopy = ({ words, seconds }: { words: number; seconds: number }): string => [
    words < MIN_WORD_COUNT ? `${words} ${words === 1 ? 'word' : 'words'}, needs ${MIN_WORD_COUNT}` : null,
    seconds < MIN_DURATION_SECONDS ? `${Math.floor(seconds)} seconds, needs ${MIN_DURATION_SECONDS}` : null,
].filter(Boolean).join(' and ');

/** A Focus Points take whose points were not decided by the meaning check: said instead of blaming its length or its other measures. */
export const POINTS_UNVERIFIED_NO_SCORE_COPY = 'No score for this session: the meaning of your points could not be verified.';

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
        case 'partial': return improvement.pointsUnverified ? POINTS_UNVERIFIED_NO_SCORE_COPY : 'Not every signal was measured in this session, so it has no overall score.';
        default: return improvement.pointsUnverified ? POINTS_UNVERIFIED_NO_SCORE_COPY : improvement.tooShort
            ? `No score for this session: ${tooShortCopy(improvement.tooShort)}. ${FIRST_SCORE_COPY}`
            : `No score for this session. A score needs at least ${MIN_DURATION_SECONDS} seconds and ${MIN_WORD_COUNT} words, with pace, pauses and fillers measured. ${FIRST_SCORE_COPY}`;
    }
};

/** PO 2026-12-24: "55 / 100" (or "48 / 80" without transcript points) once this session has a score; null otherwise. */
export const sessionImprovementScoreLabel = (improvement: SessionImprovement | undefined): string | null =>
    improvement?.status === 'comparison' || improvement?.status === 'baseline' ? `${improvement.score} / ${improvement.outOf}` : null;

/** "+25 pts", "−1 pt". */
export const signedPoints = (n: number) => `${n > 0 ? '+' : n < 0 ? '\u2212' : ''}${Math.abs(n)} ${Math.abs(n) === 1 ? 'pt' : 'pts'}`;

/** What the score is set against: "+15 pts vs. your first session (40)", "+2 pts vs. your recent average (48)", or the baseline line. */
export const sessionImprovementChangeLabel = (improvement: SessionImprovement | undefined): string | null => {
    if (improvement?.status === 'baseline') return improvement.firstSession ? 'First session sets your baseline' : 'This session sets your new baseline';
    if (improvement?.status !== 'comparison') return null;
    const against = improvement.firstSession ? 'first session' : improvement.earlierTakes === 1 ? 'earlier session' : 'recent average';
    return `${signedPoints(improvement.points)} vs. your ${against} (${improvement.average})`;
};

const sessions = (n: number) => `${n} earlier matching ${n === 1 ? 'session' : 'sessions'}`;

/** Which earlier sessions the average uses, for a comparison; null otherwise. */
export const sessionImprovementWindowDetail = (improvement: SessionImprovement | undefined): string | null => {
    if (improvement?.status === 'baseline') return BASELINE_ASSESSMENT_COPY;
    if (improvement?.status !== 'comparison') return null;
    const { earlierTakes, skipped } = improvement;
    const used = earlierTakes === 1 ? `Compared with your ${sessions(1)}.` : `Your recent average uses your ${sessions(earlierTakes)}.`;
    return skipped ? `${used} Left out: ${skipped} ${skipped === 1 ? 'session' : 'sessions'} that ${skipped === 1 ? 'wasn' : 'weren'}\u2019t fully measured, counted fillers another way or had a different total.` : used;
};

/** PO 2026-12-27: beside a score that is not the newest session's: whose it is, and why the newest one has none. */
export const latestScoredNote = (when: string, newest: SessionImprovement): string =>
    `Score from ${when}. Your newest session has no score${newest.status === 'unavailable' && newest.tooShort ? `: ${tooShortCopy(newest.tooShort)}` : ''}.`;
