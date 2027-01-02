import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { OpenMicOnTrackBlock, PracticeLoopReviewPair, SavedNextActionBlock } from '@/components/review/PracticeLoopReviewPair';
import { loadSavedSessionReview, type SavedSessionReview } from '@/services/review/savedSessionReview';
import { savedNextActionCopy } from '@/services/review/savedNextAction';
import { useLinkedRepeat } from '@/hooks/useLinkedRepeat';
import { chooseFocusPoints, chooseOpenMic } from '@/services/practiceProductSelection';
import { PRODUCT_NAMES } from '@/constants/productNames';
import { noFocusActionReason, strengthFor } from '@/services/review/focusMeaningReview';
import { authEpoch } from '@/services/loginSessionLog';
import type { DisplayedRepeatTarget } from '@/services/progress/repeatPracticeTarget';
import {
    trackSavedReviewPracticeAction, trackSavedReviewPracticeSelected, trackSavedReviewPracticeState, trackSavedReviewRevisited,
    type PracticeActionTaken, type PracticeBlockedReason, type PracticeIntendedRoute, type PracticeProgressStatus, type PracticeReviewState,
} from '@/services/reviewSurfaceTelemetry';

const PRACTICE_AGAIN = 'Practice again?';
/** A MARKED Focus Points take whose saved results couldn't be read; its practice action retries the read. */
const FOCUS_RESULTS_READ_FAILED = 'This take’s Focus Points couldn’t be loaded, so practice wasn’t started. Try again.';

/**
 * #1258 G20 — the saved Practice Loop review, first on the Analytics session detail (Where A).
 *
 * Shows the pair the Session page generated after Stop, word for word, from the saved row — never a new review
 * (`loadSavedSessionReview` never calls the coaching function). It owns the page's ONE next action:
 *   - Focus Points: rebinds THIS session's saved point set, so the next take practises the same points; never a
 *     different set. Without the saved set it opens Focus Points setup instead of guessing.
 *   - Open Mic: opens Open Mic with no Focus Points brief left bound.
 *   - When Progress has a valid linked recommendation, the same linked repeat runs first (`useLinkedRepeat`).
 * With no saved review (A3) it says so, with no stand-in lesson and no generate button. (A completed session missing
 * its next-action signal keeps its data-integrity error on the detail page — PM 2026-09-25.)
 */
interface SavedPracticeLoopReviewProps {
    sessionId: string;
    sessionLabel?: string | null;
    /** #1258 D5 (Rev 2 §5.4): the band's eyebrow; defaults to "Practice Loop review". */
    eyebrow?: string;
    /** #1258 D5: a link rendered inside the band, below the pair (the overview's "Open this session"). */
    footerLink?: { to: string; label: string };
    /**
     * #1258 D5: render — and report a revisit — ONLY when this session has a saved review. The Progress overview shows
     * its latest review this way: no loading line, no "No coaching was saved…", and never an older session instead.
     */
    onlyWhenSaved?: boolean;
    /** PO 2026-12-26: this take is longer than coaching reads. Only a page that already shows its transcript can say so. */
    firstPartOnly?: boolean;
    /**
     * #1258 (Rev 2 §4.2): rendered INSTEAD of the band when this session has no saved coaching (`none`). The reopened
     * session passes its explicit Try again here; every other caller keeps the "No coaching was saved…" copy.
     * #1577 Codex P2 4235188535 / 4235188543: it receives this review's own practice action (so the reopened session keeps
     * its "Practice again?" path) and the RESOLVED product (a legacy row with no marker can be Focus Points by its rows).
     */
    noneFallback?: (ctx: { action: React.ReactNode; product: 'open_mic' | 'focus_points' | null; retryReady: boolean }) => React.ReactNode;
}

export const SavedPracticeLoopReview: React.FC<SavedPracticeLoopReviewProps> = ({ sessionId, sessionLabel, eyebrow = 'Practice Loop review', footerLink, onlyWhenSaved = false, firstPartOnly = false, noneFallback }) => {
    const navigate = useNavigate();
    const [saved, setSaved] = useState<{ sessionId: string; ownerId: string | null; epoch: number; value: SavedSessionReview } | null>(null);
    const [readAttempt, setReadAttempt] = useState(0);
    const repeat = useLinkedRepeat(sessionId);
    const epoch = authEpoch();

    useEffect(() => {
        let active = true;
        if (repeat.userId === null || repeat.signedOutByUser) return () => { active = false; };
        const ownerId = repeat.userId;
        const readEpoch = epoch;
        void loadSavedSessionReview(sessionId).then((value) => {
            if (active && authEpoch() === readEpoch) setSaved({ sessionId, ownerId, epoch: readEpoch, value });
        });
        return () => { active = false; };
    }, [sessionId, readAttempt, repeat.userId, repeat.signedOutByUser, epoch]);

    const review = saved && saved.sessionId === sessionId && saved.ownerId === repeat.userId && saved.epoch === epoch && !repeat.signedOutByUser ? saved.value : null;
    const displayed = useRef(review);
    displayed.current = review;

    // #1258 (PM 2026-09-25): showing the SAVED review is a revisit, once per session per page view — its own event,
    // never a generation. Content-free: product, which state showed, and whether an evidence line showed.
    const revisitSentFor = useRef<string | null>(null);
    useEffect(() => {
        if (!review || revisitSentFor.current === sessionId) return;
        // A hidden band is not an impression: with `onlyWhenSaved` nothing renders unless the saved pair is shown.
        if (onlyWhenSaved && review.coaching.kind !== 'review') return;
        revisitSentFor.current = sessionId;
        // #1538: an unverified (generic v1) Focus pair is not shown, so it is never a qualifying review impression — it is
        // reported as `none` (the closed `review_state` enum is unchanged).
        trackSavedReviewRevisited(review.product, review.coaching.kind === 'unverified' ? 'none' : review.coaching.kind, review.coaching.kind === 'review' && review.evidence.length > 0);
    }, [review, sessionId, onlyWhenSaved]);
    const productName = review?.product === 'focus_points' ? PRODUCT_NAMES.objective
        : review?.product === 'open_mic' ? PRODUCT_NAMES.freeform : null;
    const label = [sessionLabel, productName].filter(Boolean).join(' · ');
    const savedStrength = review?.coaching.kind === 'review' ? review.coaching.review.whatWorked : '';
    const strength = review?.product === 'focus_points' ? strengthFor(review.focusReview ?? null, savedStrength) : { text: savedStrength, source: 'ai' as const };

    const routeClass = (t: 'open_session' | 'open_focus_setup' | 'open_practice'): PracticeIntendedRoute =>
        t === 'open_session' ? 'session' : t === 'open_focus_setup' ? 'focus_setup' : 'practice';
    /** Where `openProduct` goes for this review — computed once, so the recorded action and the navigation agree. */
    const productTarget = (): Extract<PracticeActionTaken, 'open_session' | 'open_focus_setup' | 'open_practice'> => {
        if (review?.product === 'focus_points') return review.focusBrief && review.focusPoints.length > 0 ? 'open_session' : 'open_focus_setup';
        return review?.product === 'open_mic' ? 'open_session' : 'open_practice';
    };
    // #1258 (Codex r4191751371): the press's `action_seq` travels in router state (memory only, never the URL), so the
    // destination can emit `saved_review_practice_arrived` proving THIS press caused THIS arrival.
    const openProduct = (actionSeq: number) => {
        const go = (to: string) => navigate(to, { state: { practiceActionSeq: actionSeq } });
        // PO 2026-11-30 — a product choice like any other: it goes through the shared selection so the LAST explicit
        // choice wins over one queued earlier, and a take still in flight is never relabelled.
        if (review?.product === 'focus_points') {
            if (review.focusBrief && review.focusPoints.length > 0) {
                chooseFocusPoints({
                    projectId: review.focusBrief.projectId,
                    briefId: review.focusBrief.briefId,
                    points: review.focusPoints,
                    topic: review.focusBrief.topic,
                    // The pace guide is not saved with the session; the next take runs without one.
                    paceGuideSecPerPoint: null,
                });
                void go('/session');
            } else {
                void go('/practice?product=focus-points');
            }
            return;
        }
        if (review?.product === 'open_mic') {
            chooseOpenMic();
            void go('/session');
            return;
        }
        void go('/practice');
    };
    // #1258 (PM RETURN, #1535 cycle 1): act only on a KNOWN progress answer. While it is loading nothing navigates (a
    // fast click must not skip a valid linked repeat); a failed read stays here with its error and a retry; an eligible
    // recommendation runs its one linked attempt first; only a terminal "nothing to link" opens the product directly.
    // #1258: every press is recorded with the branch it took (`saved_review_practice_action`); `action_seq` links a
    // press to the linked attempt it started. Closed enums only: no session id, review text or route.
    const actionSeqRef = useRef(0);
    const practise = () => {
        const actionSeq = Math.min(100, ++actionSeqRef.current);
        const reviewState: PracticeReviewState = !review ? 'loading'
            : review.reviewReadFailed ? 'read_failed' : review.focusReadFailed ? 'focus_read_failed' : 'loaded';
        // Query state FIRST (Codex r4195165663): a failed refetch keeps the old data and sets isError, and the page then
        // shows "Try again" — recording the stale cached status would misstate what it currently knows.
        const progressStatus: PracticeProgressStatus = repeat.query.isPending ? 'loading'
            : repeat.query.isError ? 'read_error' : (repeat.view?.status ?? 'unknown');
        const record = (action: PracticeActionTaken) => trackSavedReviewPracticeAction({
            product: review?.product ?? 'unknown', linkState: repeat.linkState, reviewState, progressStatus, action, actionSeq,
            intendedRoute: action === 'accept_linked' ? routeClass(productTarget())
                : action === 'open_session' || action === 'open_focus_setup' || action === 'open_practice' ? routeClass(action) : 'none',
        });
        if (!review || repeat.linkState === 'pending' || repeat.linkState === 'blocked' || repeat.accepting) { record('ignored'); return; }
        // PM RETURN 5849471237: a marked Focus take whose point set couldn't be read never opens a generic or unlinked
        // practice; the action re-reads the saved review, and the repeat runs only once the set is back.
        // #1535 (Codex P2 r4116859975): a failed read of the review ITSELF is retried the same way — never the generic
        // product chooser a genuinely unmarked legacy session opens.
        if (review.focusReadFailed || review.reviewReadFailed) {
            record('reread_review');
            setSaved(null);
            setReadAttempt((n) => n + 1);
            return;
        }
        if (repeat.linkState === 'error') {
            record('refetch_progress');
            void repeat.query.refetch();
            return;
        }
        trackSavedReviewPracticeSelected(review.product, repeat.linkState === 'linked');
        if (repeat.linkState === 'linked') {
            record('accept_linked');
            const source = review;
            // A Focus review opts into target validation only with an exact saved point set; without one (results not
            // saved) the press keeps the linked-then-Focus-setup flow rather than failing verification.
            const exactFocusSet = source.product === 'focus_points' && source.focusBrief && source.focusPoints.length > 0;
            // R3 #2176 (Sam, #2187): the repeat practises the take-bound action this review displays (its saved pace cue or
            // missed points), never the AI sentence, so contrary advice or coaching off cannot change it. No valid saved
            // action, no target: the linked repeat still runs (with the Focus brief bound) but nothing is invented.
            const shownAction = source.nextAction && source.loadedSessionId === sessionId ? source.nextAction : null;
            const target: DisplayedRepeatTarget | undefined = shownAction
                && repeat.userId && (source.product === 'open_mic' || (source.product === 'focus_points' && exactFocusSet)) ? {
                    ownerId: repeat.userId, epoch, sessionId, product: source.product,
                    instruction: savedNextActionCopy(shownAction).title,
                    focus: exactFocusSet && source.focusBrief ? {
                        ...source.focusBrief, points: [...source.focusPoints],
                    } : null,
                    isCurrent: () => displayed.current === source,
                } : undefined;
            if (target) void repeat.accept(() => openProduct(actionSeq), actionSeq, routeClass(productTarget()), target);
            else void repeat.accept(() => openProduct(actionSeq), actionSeq, routeClass(productTarget()));
        } else {
            record(productTarget());
            openProduct(actionSeq);
        }
    };
    const progressReadFailed = repeat.linkState === 'error' && !repeat.query.isFetching;

    // #1258: the action's availability, recorded when it CHANGES (a disabled action emits no press, so it would
    // otherwise be a silent gap). Same predicate as the button's `disabled`, named by its first unmet condition.
    const blockedReason: PracticeBlockedReason = !review ? 'review_loading'
        : repeat.accepting ? 'linking'
            : repeat.retryBlocked ? 'retry_blocked'
                : repeat.linkState === 'pending' ? 'progress_pending'
                    : repeat.linkState === 'blocked' ? 'previous_attempt_pending'
                        : repeat.linkState === 'error' && repeat.query.isFetching ? 'progress_refetching' : 'none';
    const stateReviewState: PracticeReviewState = !review ? 'loading'
        : review.reviewReadFailed ? 'read_failed' : review.focusReadFailed ? 'focus_read_failed' : 'loaded';
    const stateSignature = useRef<string | null>(null);
    useEffect(() => {
        const state = { product: review?.product ?? 'unknown', linkState: repeat.linkState, reviewState: stateReviewState,
            enabled: blockedReason === 'none', blockedReason } as const;
        const signature = JSON.stringify(state);
        if (signature === stateSignature.current) return;
        stateSignature.current = signature;
        trackSavedReviewPracticeState(state);
    }, [review?.product, repeat.linkState, stateReviewState, blockedReason]);

    const action = (
        <div>
            <button
                type="button"
                onClick={practise}
                disabled={blockedReason !== 'none'}
                data-testid="saved-review-practice"
                data-link-state={repeat.linkState}
                className="rounded-lg bg-ink px-5 py-3 text-[15px] font-bold text-ink-text hover:brightness-110 disabled:opacity-60"
            >
                {review?.focusReadFailed || review?.reviewReadFailed ? 'Try again'
                    : repeat.accepting ? 'Linking repeat…'
                    : repeat.linkState === 'pending' || (repeat.linkState === 'error' && repeat.query.isFetching) ? 'Checking your next practice…'
                        : progressReadFailed ? 'Try again'
                            : PRACTICE_AGAIN}
            </button>
            {repeat.linkState === 'blocked' && (
                <p role="alert" className="mt-2 text-[13px] font-semibold text-ink" data-testid="saved-review-pending-attempt">
                    A previous repeat is still pending. Close it in Progress below before starting another.
                </p>
            )}
            {review?.focusReadFailed && (
                <p role="alert" className="mt-2 text-[13px] font-semibold text-ink" data-testid="saved-review-focus-error">
                    {FOCUS_RESULTS_READ_FAILED}
                </p>
            )}
            {!review?.focusReadFailed && !review?.reviewReadFailed && progressReadFailed && (
                <p role="alert" className="mt-2 text-[13px] font-semibold text-ink" data-testid="saved-review-progress-error">
                    Your next practice couldn’t be checked, so it wasn’t started. Try again.
                </p>
            )}
            {repeat.actionError && (
                <p role="alert" className="mt-2 text-[13px] font-semibold text-ink" data-testid="saved-review-practice-error">{repeat.actionError}</p>
            )}
        </div>
    );

    const coaching = review?.coaching;
    // R3 #2176: the take's one saved action, present only when the loader proved the row is this take's (`loadedSessionId`).
    // It never depends on a saved AI review (#2187 review: coaching off, no saved coaching), so every state shows it.
    const boundAction = review?.nextAction && review.loadedSessionId === sessionId ? { sessionId, action: review.nextAction } : null;
    // PO 2027-01-02: the same proof for the AI's own tip, and for the on-target sentence when no review was saved.
    const openMic = review?.openMic && review.loadedSessionId === sessionId ? { sessionId, ...review.openMic } : null;
    const withoutReview = boundAction ? <SavedNextActionBlock nextAction={boundAction} /> : openMic?.onTrack ? <OpenMicOnTrackBlock /> : null;
    const STATE_COPY: Record<'none' | 'expired' | 'error' | 'unverified', string> = {
        unverified: 'This session’s coaching was saved before Focus Points coaching was available, so it isn’t shown here.',
        none: 'No coaching was saved for this session.',
        expired: 'This session’s coaching is no longer available; it is removed with the transcript.',
        error: 'This session’s coaching couldn’t be loaded. Reload to try again.',
    };

    if (onlyWhenSaved && coaching?.kind !== 'review') return null;
    if (noneFallback && coaching?.kind === 'none') {
        return <>{withoutReview && <div className="mb-4">{withoutReview}</div>}{noneFallback({
            action: <div className="mt-4 [&_button]:bg-signature [&_button]:text-ink">{action}</div>,
            product: review?.product === 'open_mic' || review?.product === 'focus_points' ? review.product : null,
            // #1577 Codex P2 4236200867 / 4236239714: the coaching function refuses a Focus take (425) until it has points AND
            // at least one persisted evidence row, so only that VERIFIED readiness may offer a retry (Open Mic always may).
            retryReady: review?.product === 'open_mic'
                || (review?.product === 'focus_points' && review.focusPoints.length > 0 && review.focusEvidenceSaved === true
                    && !review.focusReadFailed && !review.reviewReadFailed),
        })}</>;
    }

    return (
        <section
            className="rounded-2xl bg-ink p-6"
            data-testid="saved-review"
            // The session this card's review was actually read from — present only with positive proof (AHT-01 identity).
            data-session-id={review?.loadedSessionId}
            data-review-state={coaching?.kind ?? 'loading'}
            data-product={review?.product ?? 'loading'}
            aria-label={eyebrow}
        >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1">
                <h2 className="inline-flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-[0.09em] text-signature">
                    <Sparkles className="h-[15px] w-[15px]" aria-hidden="true" />
                    {eyebrow}
                </h2>
                {label && <span className="min-w-0 text-[12px] font-bold text-ink-muted" data-testid="saved-review-label">{label}</span>}
            </div>

            {!review && <p className="text-[15px] font-semibold text-ink-muted" data-testid="saved-review-loading">Loading this session’s review…</p>}

            {coaching?.kind === 'review' && (
                <PracticeLoopReviewPair
                    testId="saved-review-pair"
                    // The model's retained response for this take. A Focus take's points are credited only from saved meaning results.
                    whatWorked={strength.text}
                    whatWorkedSource={strength.source}
                    whatToTryNext={coaching.review.whatToTryNext}
                    evidence={review?.evidence}
                    action={action}
                    // R3 #2176: present only when the loader proved the row is this take's (`loadedSessionId`).
                    nextAction={boundAction}
                    openMic={openMic}
                    noActionReason={review?.focusReview ? noFocusActionReason(review.focusReview, undefined) : null}
                    firstPartOnly={firstPartOnly}
                />
            )}

            {coaching && coaching.kind !== 'review' && (
                <div>
                    {withoutReview && <div className="mb-4">{withoutReview}</div>}
                    <p className="text-[20px] font-extrabold leading-snug text-ink-text" data-testid={`saved-review-${coaching.kind}`} role="status">
                        {STATE_COPY[coaching.kind]}
                    </p>
                    <div className="mt-4 [&_button]:bg-signature [&_button]:text-ink">{action}</div>
                </div>
            )}

            {footerLink && (
                <Link to={footerLink.to} className="mt-3.5 inline-block text-[14px] font-bold text-white underline underline-offset-[3px]" data-testid="saved-review-footer-link">
                    {footerLink.label}
                </Link>
            )}
        </section>
    );
};

export default SavedPracticeLoopReview;
