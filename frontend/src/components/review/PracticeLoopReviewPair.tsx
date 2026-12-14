import React from 'react';
import { savedNextActionCopy, type SavedNextAction } from '@/services/review/savedNextAction';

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
 * action in Focus; AI may explain it but not add a second action; no valid signal means no action." The "Try this next run"
 * block is the take's ONE saved action and its measured "This take" fact, bound to the take it was read from. The coaching
 * prompt still asks the AI for its own next step, so when a saved action exists that sentence is NOT shown (#2187 review P2,
 * Sam's call: "Keep What went well; omit the independent AI action when a saved action exists"). With no saved action there
 * is no next-run block at all: the coach's note, the evidence and the surface's normal action stay, under neutral labels.
 */
/**
 * R3 #2176 — the take's ONE saved next action as its own block, so a surface can show it with or without an AI review
 * (coaching off, no saved coaching, a failed request). Bound to the take it was read from; anything passed as children
 * (the coach's note, evidence, the surface's one action) sits inside it, after the measured fact.
 */
export const SavedNextActionBlock: React.FC<{
    nextAction: { sessionId: string; action: SavedNextAction };
    children?: React.ReactNode;
}> = ({ nextAction, children }) => {
    const copy = savedNextActionCopy(nextAction.action);
    return (
        <div
            className="rounded-xl bg-signature px-5 py-[18px]"
            data-testid="review-next-action"
            data-next-action-session={nextAction.sessionId}
            data-next-action-kind={nextAction.action.kind}
        >
            {/* #1480 theme matrix: signature-text on the signature fill is 3.53:1, below AA for 11px; ink is the tile's text colour. */}
            <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-ink">Try this next run</h4>
            <p className="mt-1.5 text-[16px] font-extrabold leading-[1.48] text-ink" data-testid="review-next-action-title">{copy.title}</p>
            <p className="mt-1 text-[14px] font-bold leading-snug text-ink" data-testid="review-next-action-measure">{copy.measure}</p>
            {children}
        </div>
    );
};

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
    testId?: string;
}> = ({ whatWorked, whatToTryNext, evidence = [], action, nextAction, nextActionPending = false, testId }) => {
    const note = (first: boolean) => (
        <div className={first ? '' : 'mt-4 border-t border-ink/15 pt-3'}>
            <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-signature-text">Coach’s note</h4>
            <p className="mt-1 text-[14px] font-semibold leading-snug text-ink" data-testid="review-try-next">{whatToTryNext}</p>
        </div>
    );
    const evidenceBlock = evidence.length > 0 && (
        <div className="mt-4 border-t border-ink/15 pt-3" data-testid="review-evidence">
            <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-signature-text">From this session</p>
            {evidence.map((line) => (
                <p key={line} className="mt-1 text-[14px] font-bold leading-snug text-ink">{line}</p>
            ))}
        </div>
    );
    return (
        <div className="flex flex-col gap-3" data-testid={testId}>
            {/* #1474 (Sam 6242062148): the next action FIRST, in DOM order (reading and focus order match what is seen), with
                its evidence and its one action. On a phone it is the only way the full prescription reaches eye level on every
                font; "What went well" follows it. */}
            {nextAction ? (
                <SavedNextActionBlock nextAction={nextAction}>
                    {evidenceBlock}
                    {action && <div className="mt-4">{action}</div>}
                </SavedNextActionBlock>
            ) : nextActionPending ? (
                action ? <div>{action}</div> : null
            ) : (
                <div className="rounded-xl bg-signature px-5 py-[18px]" data-testid="review-no-next-action">
                    {note(true)}
                    {evidenceBlock}
                    {action && <div className="mt-4">{action}</div>}
                </div>
            )}
            <div className="rounded-xl bg-ink-raised px-[15px] py-3">
                <h4 className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-ink-muted">What went well</h4>
                <p className="mt-1.5 text-[15px] font-semibold leading-snug text-ink-text" data-testid="review-what-went-well">{whatWorked}</p>
            </div>
        </div>
    );
};

export default PracticeLoopReviewPair;
