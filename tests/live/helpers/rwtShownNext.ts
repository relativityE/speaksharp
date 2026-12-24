import type { Locator } from '@playwright/test';
import { focusNextAction, openMicNextAction, savedNextActionCopy, type SavedNextAction } from '../../../frontend/src/services/review/savedNextAction';
import { verifiedAiActionTitle } from '../../../frontend/src/services/review/verifiedAiAction';
import type { CoachingPair, RenderedCoaching, RenderedNextStep } from './rwtCoachingEvidence';

/**
 * PO 2026-12-23 (#40): a review shows ONE next step.
 *
 *  - The take has a saved measurable action: exactly one "Try this next run" block (`review-next-action`) for THIS take. Its
 *    title is the rule's own copy, or the AI's saved tip only when that tip verifiably names the same saved target.
 *  - It has none: exactly the "no measured next step" sentence.
 *
 * The AI's own free-standing step (`review-try-next`) is never shown; seeing it is a contradiction. The page's own markers are
 * not proof: what is visible is compared with the action derived HERE from the take's saved row and with the saved AI tip. The
 * raw tip stays saved as evidence and is judged from the row, never required on screen.
 */
export type ShownNext =
    | { kind: 'saved_action'; sessionId: string; actionKind: string; source: 'ai' | 'app'; title: string; measure: string }
    | { kind: 'no_measured_step' }
    | { kind: 'none' }
    /** An AI step on its own, several steps, an unbound or empty action, or a label that contradicts its marker: never a pass. */
    | { kind: 'conflict' };

/** The sentence shown when the take has no measurable action (pinned to the component by a unit test). */
export const NO_MEASURED_STEP_TEXT = 'No measured next step for this take.';
/** The label on an action whose title is the AI's own tip (pinned to the component by a unit test). */
export const AI_ACTION_LABEL = 'AI coaching';

export interface ShownActionRaw {
    sessionId: string | null; kind: string | null; source: string | null; label: string; title: string; measure: string;
}
/** What the page shows, collected raw (visible nodes only); classified in Node. */
export interface ShownNextRaw {
    aiSteps: readonly string[];
    actions: readonly ShownActionRaw[];
    noStep: readonly string[];
}

export function classifyShownNext(raw: ShownNextRaw): ShownNext {
    if (raw.aiSteps.length > 0) return { kind: 'conflict' };
    if (raw.actions.length === 0) {
        if (raw.noStep.length === 0) return { kind: 'none' };
        return raw.noStep.length === 1 && raw.noStep[0].trim() === NO_MEASURED_STEP_TEXT ? { kind: 'no_measured_step' } : { kind: 'conflict' };
    }
    const [a] = raw.actions;
    const [title, measure, label] = [a.title.trim(), a.measure.trim(), a.label.trim()];
    if (raw.actions.length !== 1 || raw.noStep.length !== 0 || !a.sessionId || !a.kind || title === '' || measure === '') return { kind: 'conflict' };
    // The attribution a person sees must agree with the marker: an AI title is labelled, a rule's title is not.
    if (!(a.source === 'ai' ? label === AI_ACTION_LABEL : a.source === 'app' && label === '')) return { kind: 'conflict' };
    return { kind: 'saved_action', sessionId: a.sessionId, actionKind: a.kind, source: a.source as 'ai' | 'app', title, measure };
}

/** The action the take's SAVED ROW gives: the action, null when it has none, or 'unread' when the row could not be read. */
export type ExpectedNext = SavedNextAction | null | 'unread';

export const expectedOpenMicNext = (row: { next_action_signal?: unknown } | null | undefined): ExpectedNext =>
    row && 'next_action_signal' in row ? openMicNextAction(row.next_action_signal) : 'unread';

/** From the saved per-point results in brief order; a point with no saved result is 'unavailable', never "not detected". */
export function expectedFocusNext(verdicts: readonly (string | null)[] | null | undefined): ExpectedNext {
    if (!verdicts || verdicts.length === 0) return 'unread';
    const statuses = verdicts.map((v) => (v === null ? 'unavailable' : v === 'partial' ? 'detected' : v));
    if (statuses.some((s) => !['detected', 'not_detected', 'unavailable'].includes(s))) return 'unread';
    return focusNextAction(statuses.map((status) => ({ label: '', status, detectedAtSeconds: null })) as unknown as Parameters<typeof focusNextAction>[0]);
}

/** Exactly what one saved action must show: the AI's saved tip when it verifiably names the same target, else the rule's copy. */
export function expectedShownAction(action: SavedNextAction, savedTip: string): { actionKind: string; source: 'ai' | 'app'; title: string; measure: string } {
    const copy = savedNextActionCopy(action);
    const aiTitle = verifiedAiActionTitle(savedTip, action);
    return { actionKind: action.kind, source: aiTitle ? 'ai' : 'app', title: aiTitle ?? copy.title, measure: copy.measure };
}

/**
 * The shown next step is the one the saved row requires. With a saved action: that action, for this take, word for word. With
 * none: the "no measured next step" sentence. An unread row, another take's action, a missing or an extra step never agrees.
 */
export function shownNextAgrees(shown: ShownNext, sessionId: string | null, savedTip: string, expected: ExpectedNext): boolean {
    if (expected === 'unread' || sessionId === null) return false;
    if (expected === null) return shown.kind === 'no_measured_step';
    if (shown.kind !== 'saved_action' || shown.sessionId !== sessionId) return false;
    const want = expectedShownAction(expected, savedTip);
    return shown.actionKind === want.actionKind && shown.source === want.source && shown.title === want.title && shown.measure === want.measure;
}

/** One honest next step is on screen for this take (its own action, or the "no measured next step" sentence). */
export const nextStepShownFor = (shown: ShownNext, sessionId: string | null): boolean =>
    sessionId !== null && (shown.kind === 'no_measured_step' || (shown.kind === 'saved_action' && shown.sessionId === sessionId));

/**
 * The rendered coaching record of one take: "What went well" with the one next step shown for it. Null when "What went well" is
 * missing, no single next step is shown, or the action belongs to another take. Whether it is the RIGHT step is judged against
 * the saved row (`shownNextAgrees`), never here.
 */
export function renderedCoachingOf(version: CoachingPair['version'], well: string, shown: ShownNext, sessionId: string): RenderedCoaching | null {
    const worked = well.trim();
    if (worked === '' || !nextStepShownFor(shown, sessionId)) return null;
    return { version, what_worked: worked, next_step: shown as RenderedNextStep };
}

/** In-page collector (serialisable: no imports). Visible nodes only, scoped to `root`. */
export function collectShownNextInPage(root: Element): ShownNextRaw {
    const shown = (el: HTMLElement): boolean => {
        const style = getComputedStyle(el);
        return el.getClientRects().length > 0 && style.visibility === 'visible';
    };
    const all = (from: Element, id: string) => [...from.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(shown);
    // Every visible node with the id counts, so a duplicated title or label can never read as the single expected one.
    const text = (from: Element, id: string): string => all(from, id).map((el) => el.innerText.trim()).join('\n');
    return {
        aiSteps: all(root, 'review-try-next').map((el) => el.innerText),
        actions: all(root, 'review-next-action').map((el) => ({
            sessionId: el.getAttribute('data-next-action-session'), kind: el.getAttribute('data-next-action-kind'),
            source: el.getAttribute('data-next-action-source'), label: text(el, 'review-next-action-source'),
            title: text(el, 'review-next-action-title'), measure: text(el, 'review-next-action-measure'),
        })),
        noStep: all(root, 'review-no-measured-step').map((el) => el.innerText),
    };
}

export const SHOWN_NEXT_READ_MS = 5_000;

/** The next step shown inside `scope`, bounded; an unreadable scope (or a failed read of any kind) is a conflict, never a pass. */
export async function readShownNext(scope: Locator): Promise<ShownNext> {
    try {
        return classifyShownNext(await scope.first().evaluate(collectShownNextInPage, undefined, { timeout: SHOWN_NEXT_READ_MS }));
    } catch {
        return { kind: 'conflict' };
    }
}
