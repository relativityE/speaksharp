/**
 * #14 (PO 2026-12-23): whether the meaning model loaded, and what decided a Focus Points take. Content-free.
 *
 * A take was checked by keywords only and nothing recorded why: loading the model reported nothing, `coverage_evaluation`
 * names the keyword matcher whatever decided the saved result, and one of three per-point rows never arrived.
 * `focus_points_decided` therefore carries every point in ONE event, in order, so a point cannot go missing on its own, and
 * comes from the saved result itself rather than from a render.
 */
import { safeEmit } from './safeEmit';
import { MEANING_SETUP_FAILURES } from '../telemetryAllowlist';
import type { CoverageStatus } from '@/services/rehearsal/outcomeScorecard';
import type { CoverageEngine, MeaningFallbackReason } from '@/services/objective/objectiveCoverage';

export function emitMeaningSetup(input: {
    stage: 'started' | 'ready' | 'not_cached' | 'failed';
    source: 'cache' | 'download';
    /** The matcher's own code. Anything outside the closed list is reported as `OTHER`, never as raw error text. */
    failureCode?: string;
    elapsedMs?: number;
}): void {
    safeEmit('focus_meaning_setup', {
        setup_stage: input.stage,
        setup_source: input.source,
        ...(input.failureCode === undefined ? {} : {
            failure_code: (MEANING_SETUP_FAILURES as readonly string[]).includes(input.failureCode) ? input.failureCode : 'OTHER',
        }),
        ...(input.elapsedMs === undefined ? {} : { elapsed_ms: Math.min(3_600_000, Math.max(0, Math.round(input.elapsedMs))) }),
    }, 'HIGH');
}

/** The saved result of one take. `engine` is absent when the meaning feature is off, which is itself the reason for keywords. */
export function emitFocusPointsDecided(input: {
    engine: CoverageEngine | undefined;
    fallbackReason: MeaningFallbackReason | undefined;
    verdicts: readonly CoverageStatus[];
    /** The take had no words. The rules call every point missing without asking the model, which is not a check. */
    nothingToJudge?: boolean;
}): void {
    if (input.nothingToJudge) {
        safeEmit('focus_points_decided', { decided_by: 'none', fallback_reason: 'no_words', points_decided: 0, point_verdicts: [] }, 'HIGH');
        return;
    }
    const engine = input.engine ?? 'keyword';
    safeEmit('focus_points_decided', {
        decided_by: engine === 'nli' ? 'meaning' : 'keyword',
        fallback_reason: engine === 'nli' ? 'none' : input.engine === undefined ? 'feature_off' : input.fallbackReason ?? 'unknown',
        points_decided: input.verdicts.length,
        point_verdicts: [...input.verdicts],
    }, 'HIGH');
}
