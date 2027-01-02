import { FILLER_METHOD_DIFFERS_COPY } from '@/contracts/fillerMethod';
import { PACE_PAUSE_METHOD_DIFFERS_COPY } from '@/services/progress/pauseComparison';
import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuthProvider } from '@/contexts/AuthProvider';
import type { RepeatOriginView } from '@/services/progress/loadRepeatOrigin';
import { useRepeatOrigin } from './useRepeatOrigin';
import { COUNTED_FILLERS_LABEL, formatOriginalSessionLabel, formatRepeatValues, LEGACY_FILLER_TARGET_COPY, practiceTargetSentence, reviewOwnedOutcome, TARGET_METRIC_LABELS } from './repeatOutcomeCopy';
import { repeatPaceSentence } from './repeatPaceCopy';
import { RepeatTakeComparison } from './RepeatTakeComparison';
import { SILENCE_IDEAL } from '@/contracts/pausePractice';
import { repeatGoalCopy, repeatGoalVerdict, repeatPauseGoalCopy } from '@/services/progress/repeatGoalVerdict';

/**
 * Outcome 4, first increment: on a repeat's Progress page, say which session it repeated (linked) and what the stored
 * comparison found, in the same words Progress uses on the original session. It states stored values and the server's
 * derived outcome only — never that the tip was followed, a target reached, or that anything improved because of it.
 *
 * Renders nothing while loading and for any session that is not a linked repeat (including a repeat whose attempt is
 * still resolving; it appears once resolution clears the handoff). A failed read is never presented as "not a repeat":
 * it says the link could not be checked and offers a retry.
 */
/** Outcome 4 D2 (proposed with the retention rule in 20261119120000): the tip is quoted, never measured. */
const TIP_RETENTION_COPY = 'This tip is kept with this repeat until you save another session.';
const NO_TIP_COPY = 'No coaching tip is kept for this repeat.';
const NOT_MEASURED_COPY = 'Not measured in both takes.';

type RepeatView = Extract<RepeatOriginView, { status: 'repeat' }>;
/** `comparisons` exists only for a pair the loader proved comparable. */
const comparesDelivery = (view: RepeatView): boolean => Boolean(view.comparisons) && !view.comparisons?.fillerMethodDiffers;

const RepeatOriginError: React.FC<{ onRetry: () => void }> = ({ onRetry }) => (
    <div data-testid="repeat-origin-error" role="alert" className="flex flex-wrap items-center gap-2 text-sm text-foreground/80">
        <span>Whether this session repeats an earlier one could not be checked.</span>
        <Button type="button" variant="outline" size="sm" data-testid="repeat-origin-retry" onClick={onRetry}>Retry</Button>
    </div>
);

const RepeatOriginLink: React.FC<{ view: RepeatView }> = ({ view }) => {
    const label = formatOriginalSessionLabel(view.originalCreatedAt);
    return (
        <p className="text-sm font-semibold text-foreground">
            <Link data-testid="repeat-origin-link" to={`/progress/${encodeURIComponent(view.originalSessionId)}`} className="rounded-sm text-foreground underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground">
                {label ? `Repeat of your ${label} session` : 'Repeat of your earlier session'}
            </Link>
        </p>
    );
};

/**
 * PO 2027-01-01: the same comparison on the screen right after recording, for a take the server linked to the one it repeats.
 * Nothing for any other take, or until that link is stored. The saved session page holds the rest of the repeat's detail.
 */
export const AfterTakeRepeat: React.FC<{ sessionId: string; ownerId: string }> = ({ sessionId, ownerId }) => {
    const query = useRepeatOrigin(sessionId, ownerId, { justRecorded: true });
    if (query.isPending) return null;
    const view = query.data;
    const failed = query.isError || !view || view.status === 'error';
    if (!failed && view.status !== 'repeat') return null;
    return (
        <section data-testid="after-take-repeat" aria-label="Repeat of an earlier session" aria-live="polite" className="mt-3.5 space-y-1 rounded-[14px] border border-neutral-border-strong bg-white px-5 py-[18px]">
            {failed || view.status !== 'repeat' ? <RepeatOriginError onRetry={() => { void query.refetch(); }} /> : <>
                <RepeatOriginLink view={view} />
                {!query.pairing && <RepeatTakeComparison sessionId={sessionId} originalSessionId={view.originalSessionId} ownerId={ownerId}
                    compareDelivery={comparesDelivery(view)} justRecorded />}
            </>}
        </section>
    );
};

export const RepeatOriginSection: React.FC<{ sessionId: string }> = ({ sessionId }) => {
    const { user } = useAuthProvider();
    const userId = user?.id ?? null;
    const query = useRepeatOrigin(sessionId, userId);

    if (!userId || query.isPending) return null;
    const view = query.data;
    if (query.isError || !view || view.status === 'error') return <RepeatOriginError onRetry={() => { void query.refetch(); }} />;
    if (view.status !== 'repeat') return null;

    const metric = TARGET_METRIC_LABELS[view.target.metric];
    const result = view.repeatResult;
    // PO/Sam 2026-12-24: an old clarity target is named, but its score, outcome and movement are not shown.
    const legacyTarget = view.target.metric === 'clear_delivery';
    const shownAbove = !legacyTarget && view.lifecycle === 'completed' && result?.status === 'available';
    // #1265: the repeat judged against the goal the cue gave (achieved / not yet); no line when there is no valid claim.
    const goalLine = repeatGoalCopy(repeatGoalVerdict(view)) ?? repeatPauseGoalCopy(view);
    // Present only when the pace-comparison flag is on (the loader adds it). When the stored target is pace and its
    // values are already shown above, the pace line keeps only the variation sentence so the numbers are not repeated.
    const paceSentence = view.pace ? repeatPaceSentence(view.pace, {
        valuesShownAbove: view.target.metric === 'pace' && shownAbove,
    }) : null;
    return (
        <section data-testid="repeat-origin" aria-label="Repeat of an earlier session" className="rounded-xl border border-primary/20 bg-background p-4 space-y-1">
            <RepeatOriginLink view={view} />
            <RepeatTakeComparison sessionId={sessionId} originalSessionId={view.originalSessionId} ownerId={userId}
                compareDelivery={comparesDelivery(view)} />
            {view.tip.status === 'saved' && (
                <>
                    <p data-testid="repeat-origin-tip" className="text-sm text-foreground/80">
                        Coaching tip from the original session: “{view.tip.text}”
                    </p>
                    <p data-testid="repeat-origin-tip-retention" className="text-xs text-foreground/60">
                        {TIP_RETENTION_COPY}
                    </p>
                </>
            )}
            {view.tip.status === 'not_saved' && (
                <p data-testid="repeat-origin-tip" className="text-sm text-foreground/70">
                    {NO_TIP_COPY}
                </p>
            )}
            {/* An older filler target counted other words too, so it is not shown beside today's counted values. */}
            {!result?.legacyConflict && (
                <p data-testid="repeat-origin-target" className="text-sm text-foreground/80">{view.pauseGoal
                    ? `Practice target: Pauses, ${SILENCE_IDEAL[0]}\u2013${SILENCE_IDEAL[1]}% silence.` : practiceTargetSentence(view.target)}</p>
            )}
            {view.lifecycle === 'not_comparable' && !legacyTarget && (
                <p data-testid="repeat-origin-outcome" className="text-sm text-foreground/80">
                    {reviewOwnedOutcome(view.target, view.lifecycle, view.outcome)}
                </p>
            )}
            {view.lifecycle === 'completed' && !legacyTarget && result?.status !== 'available' && (
                <p data-testid="repeat-origin-values" className="text-sm text-foreground/80">
                    {result?.fillerMethodDiffers ? FILLER_METHOD_DIFFERS_COPY : result?.paceMethodDiffers ? PACE_PAUSE_METHOD_DIFFERS_COPY : 'The original and repeat values for this comparison are not available.'}
                </p>
            )}
            {shownAbove && result?.status === 'available' && (() => {
                const { before, after, belowPrecision } = formatRepeatValues(result.metric, result.before, result.after);
                return <>
                    <p data-testid="repeat-origin-values" className="text-sm text-foreground/80">
                        {result.measurement === 'counted_fillers' ? COUNTED_FILLERS_LABEL : metric}: {before} → {after} {result.units} (original session → this repeat).
                        {belowPrecision && ' The stored values differ by less than the displayed precision.'}
                    </p>
                    <p data-testid="repeat-origin-outcome" className="text-sm text-foreground/80">
                        {result.legacyConflict ? LEGACY_FILLER_TARGET_COPY : reviewOwnedOutcome(view.target, view.lifecycle, view.outcome)}
                    </p>
                    <p data-testid="repeat-origin-scope" className="text-xs text-foreground/70">
                        This comparison measures delivery, not whether the coaching tip was followed.
                    </p>
                </>;
            })()}
            {goalLine && (
                <p data-testid="repeat-origin-goal" className="text-sm text-foreground/80">{goalLine}</p>
            )}
            {view.comparisons && (
                <dl className="space-y-1 text-sm text-foreground/80" data-testid="repeat-delivery-comparisons">
                    {/* A measure whose values are already stated above (the target, or the pace sentence) is not repeated. */}
                    {!(shownAbove && view.target.metric === 'pace') && !paceSentence && (
                        <div data-testid="repeat-pace-comparison">
                            <dt className="inline font-medium">Pace: </dt>
                            <dd className="inline">{view.comparisons.pace
                                ? `${Math.round(view.comparisons.pace.before)} → ${Math.round(view.comparisons.pace.after)} words per minute`
                                : view.comparisons.paceMethodDiffers ? PACE_PAUSE_METHOD_DIFFERS_COPY : NOT_MEASURED_COPY}</dd>
                        </div>
                    )}
                    {!(shownAbove && view.target.metric === 'filler_rate') && (
                        <div data-testid="repeat-filler-comparison">
                            <dt className="inline font-medium">{COUNTED_FILLERS_LABEL}: </dt>
                            <dd className="inline">{view.comparisons.countedFillers
                                ? `${view.comparisons.countedFillers.before.toFixed(1)} → ${view.comparisons.countedFillers.after.toFixed(1)} percent of words`
                                : view.comparisons.fillerMethodDiffers ? FILLER_METHOD_DIFFERS_COPY : NOT_MEASURED_COPY}</dd>
                        </div>
                    )}
                    <div data-testid="repeat-pause-comparison">
                        <dt className="inline font-medium">Long pauses: </dt>
                        <dd className="inline">{view.comparisons.extendedPausesPerMinute
                            ? `${view.comparisons.extendedPausesPerMinute.before.toFixed(1)} → ${view.comparisons.extendedPausesPerMinute.after.toFixed(1)} per minute`
                            : 'Not enough measured pause data to compare.'}</dd>
                    </div>
                </dl>
            )}
            {paceSentence && (
                <p data-testid="repeat-origin-pace" className="text-sm text-foreground/80">{paceSentence}</p>
            )}
        </section>
    );
};

export default RepeatOriginSection;
