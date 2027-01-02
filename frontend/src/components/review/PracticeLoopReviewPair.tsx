import React from 'react';
import { savedNextActionCopy, type SavedNextAction } from '@/services/review/savedNextAction';
import { verifiedAiActionTitle } from '@/services/review/verifiedAiAction';
import { AI_TIP_NOT_MEASURED_COPY, OPEN_MIC_ON_TRACK_COPY, openMicAiTip } from '@/services/review/openMicAiTip';

/**
 * #1258 G20 — THE saved review pair, one component for both places and both products.
 *
 * The Session page after Stop and the Analytics session detail render the same saved pair through this component,
 * so the same session reads word for word the same in both. Only the evidence source differs by product (see
 * `sessionEvidence.ts`). It sits on the ink review card.
 *
 * Headings, not styled paragraphs: the pair is labelled sections, and the live journeys locate each by its heading role
 * before reading the sentence beneath it.
 *
 * R3 #2176 (PO, Dec 12): "one saved, measurable next action per take — pace when relevant in Open Mic, a point/coverage
 * action in Focus; AI may explain it but not add a second action; no valid signal means no action." The "What to improve"
 * block is the take's ONE saved action and its measured "This take" fact, bound to the take it was read from. The coaching
 * prompt still asks the AI for its own next step, so when a saved action exists that sentence is NOT shown (#2187 review P2,
 * The call: "Keep What went well; omit the independent AI action when a saved action exists").
 *
 * PO 2026-12-23 (#40, narrowed): the AI tip IS the one action only when `verifiedAiActionTitle` matches it, as a whole
 * instruction, to the same saved target (attributed "AI coaching"). Otherwise the saved action's own copy stays. With no
 * saved action there is no verified target, so the AI's prescriptive tip is hidden and "No measured next step" shows; the
 * exact response stays saved as evidence and the attributed "What went well" is unchanged.
 *
 * PO 2027-01-02, Open Mic only: with no saved action, the AI's own tip shows, labelled and called not measured, unless it touches
 * fillers, pace or pauses; with no such tip, a take measured on target says so (`openMicAiTip.ts`).
 */
/**
 * R3 #2176 — the take's ONE saved next action as its own block, so a surface can show it with or without an AI review
 * (coaching off, no saved coaching, a failed request). Bound to the take it was read from; anything passed as children
 * (the coach's note, evidence, the surface's one action) sits inside it, after the measured fact.
 */
export const SavedNextActionBlock: React.FC<{
    nextAction: { sessionId: string; action: SavedNextAction };
    /** PO 2026-12-23 (#40): the AI tip, ONLY when `verifiedAiActionTitle` matched it to this same saved target. */
    aiTitle?: string | null;
    children?: React.ReactNode;
}> = ({ nextAction, aiTitle = null, children }) => {
    const copy = savedNextActionCopy(nextAction.action);
    return (
        <div
            className="rounded-xl bg-signature px-5 py-[18px]"
            data-testid="review-next-action"
            data-next-action-session={nextAction.sessionId}
            data-next-action-kind={nextAction.action.kind}
            data-next-action-source={aiTitle ? 'ai' : 'app'}
        >
            {/* #1480 theme matrix: signature-text on the signature fill is 3.53:1, below AA for 11px; ink is the tile's text colour. */}
            <div className="flex items-center justify-between gap-2">
                <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-ink">What to improve</h4>
                {aiTitle && <span className="text-[11px] font-bold text-ink" data-testid="review-next-action-source">AI coaching</span>}
            </div>
            <p className="mt-1.5 text-[16px] font-extrabold leading-[1.48] text-ink" data-testid="review-next-action-title">{aiTitle ?? copy.title}</p>
            {/* PO 2026-12-23 (item 7c): one short tip per missed point, inside the take's ONE action. */}
            {copy.tips && (
                <ul className="mt-2 flex flex-col gap-1" data-testid="review-next-action-tips">
                    {copy.tips.map(({ label, tip }, i) => (
                        <li key={i} className="text-[14px] font-semibold leading-snug text-ink" data-testid="review-next-action-tip">
                            {(copy.tips?.length ?? 0) > 1 ? `“${label}”: ${tip}` : tip}
                        </li>
                    ))}
                </ul>
            )}
            <p className="mt-1 text-[14px] font-bold leading-snug text-ink" data-testid="review-next-action-measure">{copy.measure}</p>
            {children}
        </div>
    );
};

/**
 * PO 2027-01-02: the AI's own tip for an Open Mic take with no measured step. Same card and label as any AI-worded step, and its
 * measure line says plainly that nothing was measured.
 */
const AiTipBlock: React.FC<{ sessionId: string; tip: string; children?: React.ReactNode }> = ({ sessionId, tip, children }) => (
    <div className="rounded-xl bg-signature px-5 py-[18px]" data-testid="review-next-action" data-next-action-session={sessionId}
        data-next-action-kind="ai_tip" data-next-action-source="ai">
        <div className="flex items-center justify-between gap-2">
            <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-ink">What to improve</h4>
            <span className="text-[11px] font-bold text-ink" data-testid="review-next-action-source">AI coaching</span>
        </div>
        <p className="mt-1.5 text-[16px] font-extrabold leading-[1.48] text-ink" data-testid="review-next-action-title">{tip}</p>
        <p className="mt-1 text-[14px] font-bold leading-snug text-ink" data-testid="review-next-action-measure">{AI_TIP_NOT_MEASURED_COPY}</p>
        {children}
    </div>
);

/** The take has no step of its own: one honest sentence under the same heading. */
const NoStepBlock: React.FC<{ sentence: string; children?: React.ReactNode }> = ({ sentence, children }) => (
    <div className="rounded-xl bg-signature px-5 py-[18px]" data-testid="review-no-next-action">
        <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-ink">What to improve</h4>
        <p className="mt-1.5 text-[14px] font-semibold leading-snug text-ink" data-testid="review-no-measured-step">{sentence}</p>
        {children}
    </div>
);

/** PO 2027-01-02: the same sentence for an on-target Open Mic take that has no AI review at all (coaching off, none saved, failed). */
export const OpenMicOnTrackBlock: React.FC = () => <NoStepBlock sentence={OPEN_MIC_ON_TRACK_COPY} />;

/** PO 2026-12-23 (#40): shown when the take has no saved measurable action and no tip it may show. */
export const NO_MEASURED_STEP_COPY = 'No measured next step for this take.';

/** PO 2026-12-26: shown under the feedback of a take too long for coaching to read whole. */
export const FIRST_PART_ONLY_COPY = 'AI coaching read only the first part of your transcript. Your delivery measurements use the full recording.';

export const PracticeLoopReviewPair: React.FC<{
    whatWorked: string;
    whatToTryNext: string;
    /** "From this session" lines — measurements beside the advice, never the reason the AI gave it. */
    evidence?: readonly string[];
    /** The ONE practice action (e.g. "Practice again?"), when this surface owns it. */
    action?: React.ReactNode;
    /** R3: the take's saved next action, with the take it was read from. Absent or null: no next action is shown. */
    nextAction?: { sessionId: string; action: SavedNextAction } | null;
    /**
     * #2187: the take's saved read has not settled yet, so whether it has a saved action is unknown. Neither the AI's own step
     * nor an action is shown until it settles, so the AI's step never flashes up beside (then under) the take's action.
     */
    nextActionPending?: boolean;
    /** PO 2027-01-02: set only when the saved row proves this is this Open Mic take. Absent: the AI's own tip is never shown. */
    openMic?: { sessionId: string; onTrack: boolean } | null;
    /** PO 2026-12-23 (item 7a): why there is no next step, when the reason is known. Default: `NO_MEASURED_STEP_COPY`. */
    noActionReason?: string | null;
    /**
     * PO 2026-12-23 (A9): who wrote "What went well". The "AI coaching" label shows ONLY for 'ai' — a validated
     * model response. Absent (or any deterministic fallback) shows no AI attribution.
     */
    whatWorkedSource?: 'ai';
    /** PO 2026-12-26: the take is longer than coaching reads, so its coaching used only the first part. */
    firstPartOnly?: boolean;
    testId?: string;
}> = ({ whatWorked, whatToTryNext, evidence = [], action, nextAction, nextActionPending = false, openMic = null, noActionReason = null, whatWorkedSource, firstPartOnly = false, testId }) => {
    const evidenceBlock = evidence.length > 0 && (
        <div className="mt-4 border-t border-ink/15 pt-3" data-testid="review-evidence">
            <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-signature-text">From this session</p>
            {evidence.map((line) => (
                <p key={line} className="mt-1 text-[14px] font-bold leading-snug text-ink">{line}</p>
            ))}
        </div>
    );
    const aiTip = openMic && !nextAction && !nextActionPending ? openMicAiTip(whatToTryNext) : null;
    return (
        <div className="flex flex-col gap-3" data-testid={testId}>
            {/* #1474 (Sam 6242062148): the next action FIRST, in DOM order (reading and focus order match what is seen), with
                its evidence and its one action. On a phone it is the only way the full prescription reaches eye level on every
                font; "What went well" follows it. */}
            {nextAction ? (
                <SavedNextActionBlock nextAction={nextAction} aiTitle={verifiedAiActionTitle(whatToTryNext, nextAction.action)}>
                    {evidenceBlock}
                    {action && <div className="mt-4">{action}</div>}
                </SavedNextActionBlock>
            ) : nextActionPending ? (
                action ? <div>{action}</div> : null
            ) : openMic && aiTip ? (
                <AiTipBlock sessionId={openMic.sessionId} tip={aiTip}>
                    {evidenceBlock}
                    {action && <div className="mt-4">{action}</div>}
                </AiTipBlock>
            ) : (
                // No saved action and no tip this take may show (its exact response stays saved as evidence): one honest sentence.
                <NoStepBlock sentence={openMic?.onTrack ? OPEN_MIC_ON_TRACK_COPY : noActionReason ?? NO_MEASURED_STEP_COPY}>
                    {evidenceBlock}
                    {action && <div className="mt-4">{action}</div>}
                </NoStepBlock>
            )}
            {/* PO 2026-12-23 (A9): a blue card with a lighter-blue heading and an "AI coaching" label, identical right after
                recording and on a reopened take (both render this pair). Its text is unchanged. */}
            <div className="rounded-xl bg-[var(--brand-coach-ground)] px-[15px] py-3" data-testid="review-what-went-well-card">
                <div className="flex items-center justify-between gap-2">
                    <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[var(--brand-coach-heading)]">What went well</h4>
                    {whatWorkedSource === 'ai' && (
                        <span className="text-[11px] font-bold text-[var(--brand-coach-heading)]" data-testid="review-what-went-well-source">AI coaching</span>
                    )}
                </div>
                <p className="mt-1.5 text-[15px] font-semibold leading-snug text-white" data-testid="review-what-went-well">{whatWorked}</p>
            </div>
            {firstPartOnly && <p className="text-[13px] font-semibold leading-snug text-ink-muted" data-testid="review-first-part-only">{FIRST_PART_ONLY_COPY}</p>}
        </div>
    );
};

export default PracticeLoopReviewPair;
