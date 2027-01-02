import type { Locator } from '@playwright/test';
import { focusNextAction, OPEN_MIC_ACTION_COLUMNS, openMicNextAction, openMicOnTrack, savedNextActionCopy, type SavedNextAction, type SavedOpenMicTake } from '../../../frontend/src/services/review/savedNextAction';
import {
    KEYWORDS_ONLY_NOTE, RECHECK_PENDING_NOTE, focusMeaningReview, isPointsFoundNote, strengthFor,
} from '../../../frontend/src/services/review/focusMeaningReview';
import { AI_TIP_NOT_MEASURED_COPY, OPEN_MIC_ON_TRACK_COPY, openMicAiTip } from '../../../frontend/src/services/review/openMicAiTip';
import { verifiedAiActionTitle } from '../../../frontend/src/services/review/verifiedAiAction';
import type { CoachingPair, RenderedCoaching, RenderedNextStep, RenderedView } from './rwtCoachingEvidence';
import { savedVerdictsByPosition, type SavedPointRow } from './rwtFocusDecidedEvent';

/**
 * PO 2026-12-23 (#40): a review shows ONE next step.
 *
 *  - The take has a saved measurable action: exactly one "What to improve" block (`review-next-action`) for THIS take. Its
 *    title is the rule's own copy, or the AI's saved tip only when that tip verifiably names the same saved target.
 *  - It has none: exactly the "no measured next step" sentence. PO 2027-01-02, Open Mic only: the AI's saved tip instead, labelled
 *    and called not measured, unless it touches fillers, pace or pauses; with no such tip, the "on track" sentence when this take's
 *    saved pace and silence are both on target.
 *  - A Focus take just recorded (item 7): its action names the points its own meaning check missed; with none missed, the "all
 *    found" sentence. The same take reopened later has no action, because saved results don't say what decided them.
 *
 * The AI's own free-standing step (`review-try-next`) is never shown; seeing it is a contradiction. The page's own markers are
 * not proof: what is visible is compared with the action derived HERE from the take's saved row and with the saved AI tip. The
 * raw tip stays saved as evidence and is judged from the row, never required on screen.
 */
export type ShownNext =
    | { kind: 'saved_action'; sessionId: string; actionKind: string; source: 'ai' | 'app'; title: string; measure: string }
    | { kind: 'no_measured_step' }
    /** Open Mic: no measured step, no tip it may show, and both measurements on target. */
    | { kind: 'on_track' }
    /** Focus, just recorded: the meaning check found every point. */
    | { kind: 'all_points_found' }
    /** Focus: only keywords were checked, so there is no step to suggest. Honest, but never the result a verified take needs. */
    | { kind: 'keywords_only' }
    | { kind: 'none' }
    /** An AI step on its own, several steps, an unbound or empty action, or a label that contradicts its marker: never a pass. */
    | { kind: 'conflict' };

/** The sentence shown when the take has no measurable action (pinned to the component by a unit test). */
export const NO_MEASURED_STEP_TEXT = 'No measured next step for this take.';
/** The kind of the block that shows the AI's own tip (pinned to the component by a unit test). */
export const AI_TIP_KIND = 'ai_tip';
/** The label on an action whose title is the AI's own tip (pinned to the component by a unit test). */
export const AI_ACTION_LABEL = 'AI coaching';

/** The heading over the one next step (pinned to the component by a unit test). */
export const NEXT_ACTION_HEADING = 'What to improve';

export interface ShownActionRaw {
    sessionId: string | null; kind: string | null; source: string | null; label: string; title: string; measure: string;
    /** #43: the block's own visible heading. Absent only where a caller does not read it. */
    heading?: string;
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
        const sentence = raw.noStep.length === 1 ? raw.noStep[0].trim() : '';
        if (sentence === NO_MEASURED_STEP_TEXT) return { kind: 'no_measured_step' };
        if (sentence === OPEN_MIC_ON_TRACK_COPY) return { kind: 'on_track' };
        if (isPointsFoundNote(sentence)) return { kind: 'all_points_found' };
        if (sentence === KEYWORDS_ONLY_NOTE || sentence === `${KEYWORDS_ONLY_NOTE} ${RECHECK_PENDING_NOTE}`) return { kind: 'keywords_only' };
        return { kind: 'conflict' };
    }
    const [a] = raw.actions;
    const [title, measure, label] = [a.title.trim(), a.measure.trim(), a.label.trim()];
    if (raw.actions.length !== 1 || raw.noStep.length !== 0 || !a.sessionId || !a.kind || title === '' || measure === '') return { kind: 'conflict' };
    // #43: the step is titled exactly "What to improve" on every review that shows one (innerText carries the CSS uppercase).
    if (a.heading !== undefined && a.heading.trim().toLowerCase() !== NEXT_ACTION_HEADING.toLowerCase()) return { kind: 'conflict' };
    // The attribution a person sees must agree with the marker: an AI title is labelled, a rule's title is not.
    if (!(a.source === 'ai' ? label === AI_ACTION_LABEL : a.source === 'app' && label === '')) return { kind: 'conflict' };
    // The AI's own tip says it is not measured, and nothing else says that.
    if ((a.kind === AI_TIP_KIND) !== (measure === AI_TIP_NOT_MEASURED_COPY) || (a.kind === AI_TIP_KIND && a.source !== 'ai')) return { kind: 'conflict' };
    return { kind: 'saved_action', sessionId: a.sessionId, actionKind: a.kind, source: a.source as 'ai' | 'app', title, measure };
}

/** What this take must show: its action, null when it has none, or 'unread' when its results could not be read. */
/** An Open Mic take with no measured step: its saved tip if it may show, else the sentence its own measurements allow. */
export interface OpenMicNoStep { kind: 'open_mic_no_step'; onTrack: boolean }
export type ExpectedNext = SavedNextAction | OpenMicNoStep | null | 'all_points_found' | 'unread';

/** Every column the app reads it from must have been read; a missing one is never "no step". */
export const expectedOpenMicNext = (row: SavedOpenMicTake | null | undefined): ExpectedNext =>
    row && OPEN_MIC_ACTION_COLUMNS.every(column => column in row)
        ? openMicNextAction(row) ?? { kind: 'open_mic_no_step', onTrack: openMicOnTrack(row) } : 'unread';

const SAVED_RESULTS: ReadonlySet<string> = new Set(['detected', 'partial', 'not_detected', 'unavailable']);
/** A REOPENED Focus take whose points were not all decided by meaning: readable saved results, and no action from them. A point with no saved result is 'unavailable'. */
export function expectedFocusNext(verdicts: readonly (string | null)[] | null | undefined): ExpectedNext {
    if (!verdicts || verdicts.length === 0 || verdicts.some((v) => v !== null && !SAVED_RESULTS.has(v))) return 'unread';
    return focusNextAction(verdicts.map((v) => ({ label: '', status: v === null ? 'unavailable' as const : v === 'not_detected' ? v : 'detected' as const, meaningVerified: false })));
}

/** A coaching comparison must use the durable coverage, not verdict alone (detected can mean partial).
 * Reuse the existing position-bound saved-evidence decoder, with exact expected labels and no invented result.
 */
export function savedFocusCoachingVerdicts(points: readonly { id: string; label: string; sort_order: number }[],
    rows: readonly SavedPointRow[], expectedLabels: readonly string[]): (string | null)[] | null {
    const ordered = [...points].sort((a, b) => a.sort_order - b.sort_order);
    if (ordered.length !== expectedLabels.length || !ordered.every((p, i) => p.label === expectedLabels[i])
        || new Set(ordered.map(p => p.id)).size !== ordered.length || new Set(ordered.map(p => p.sort_order)).size !== ordered.length) return null;
    return savedVerdictsByPosition(ordered, rows)?.map(v => v === 'covered' ? 'detected' : v === 'missing' ? 'not_detected' : v) ?? null;
}

export interface LiveFocusPoint { label: string; verdict: string | null }
/** The review of one Focus take from its own per-point results, or null when any point has no usable result. */
function liveFocusReview(points: readonly LiveFocusPoint[] | null | undefined) {
    const status = { detected: 'covered', partial: 'partial', not_detected: 'missing' } as const;
    if (!points || points.length === 0 || points.some((p) => p.label.trim() === '' || p.verdict === null || !Object.prototype.hasOwnProperty.call(status, p.verdict))) return null;
    return focusMeaningReview({ points: points.map((p, i) => ({ id: String(i), label: p.label, status: status[p.verdict as keyof typeof status] })) });
}
/** A Focus take JUST RECORDED with meaning: the points its check missed, by name, or 'all_points_found'. */
export function expectedLiveFocusNext(points: readonly LiveFocusPoint[] | null | undefined): ExpectedNext {
    const review = liveFocusReview(points);
    return review ? review.action ?? 'all_points_found' : 'unread';
}
/** "What went well" beside it: the coach's saved sentence only when every point was fully made, else the results. Null = unread. */
export function expectedLiveFocusWell(points: readonly LiveFocusPoint[] | null | undefined, savedWell: string): string | null {
    const review = liveFocusReview(points);
    return review && savedWell.trim() !== '' ? strengthFor(review, savedWell.trim()).text : null;
}
/** "What went well" on a take REOPENED without a meaning result for every point: none is credited. Null = no saved sentence. */
export const expectedReopenedFocusWell = (savedWell: string): string | null => savedWell.trim() !== '' ? strengthFor(null, savedWell.trim()).text : null;

/**
 * The same take REOPENED: what it showed right after Stop when its saved rows say the meaning check decided every point, else the
 * neutral review. `meaningDecided` null = those rows were not read, so nothing agrees.
 */
export function expectedReopenedFocus(points: readonly LiveFocusPoint[] | null | undefined, meaningDecided: boolean | null,
    savedWell: string): { well: string | null; next: ExpectedNext } {
    if (meaningDecided === null) return { well: null, next: 'unread' };
    return meaningDecided ? { well: expectedLiveFocusWell(points, savedWell), next: expectedLiveFocusNext(points) }
        : { well: expectedReopenedFocusWell(savedWell), next: expectedFocusNext(points?.map((p) => p.verdict)) };
}

/** Exactly what one saved action must show: the AI's saved tip when it verifiably names the same target, else the rule's copy. */
export function expectedShownAction(action: SavedNextAction, savedTip: string): { actionKind: string; source: 'ai' | 'app'; title: string; measure: string } {
    const copy = savedNextActionCopy(action);
    const aiTitle = verifiedAiActionTitle(savedTip, action);
    return { actionKind: action.kind, source: aiTitle ? 'ai' : 'app', title: aiTitle ?? copy.title, measure: copy.measure };
}

/**
 * The shown next step is the one the saved row requires. With a saved action: that action, for this take, word for word. With
 * none: the "no measured next step" sentence, or for Open Mic its saved tip or "on track" sentence. An unread row, another take's action, a missing or an extra step never agrees.
 */
export function shownNextAgrees(shown: ShownNext, sessionId: string | null, savedTip: string, expected: ExpectedNext): boolean {
    if (expected === 'unread' || sessionId === null) return false;
    if (expected === null) return shown.kind === 'no_measured_step';
    if (expected === 'all_points_found') return shown.kind === 'all_points_found';
    if (expected.kind === 'open_mic_no_step') {
        const tip = openMicAiTip(savedTip);
        if (tip === null) return shown.kind === (expected.onTrack ? 'on_track' : 'no_measured_step');
        return shown.kind === 'saved_action' && shown.sessionId === sessionId && shown.actionKind === AI_TIP_KIND && shown.source === 'ai'
            && shown.title === tip && shown.measure === AI_TIP_NOT_MEASURED_COPY;
    }
    if (shown.kind !== 'saved_action' || shown.sessionId !== sessionId) return false;
    const want = expectedShownAction(expected, savedTip);
    return shown.actionKind === want.actionKind && shown.source === want.source && shown.title === want.title && shown.measure === want.measure;
}

/** One honest next step is on screen for this take (its own action, or one of the exact "no step" sentences). */
export const nextStepShownFor = (shown: ShownNext, sessionId: string | null): boolean =>
    sessionId !== null && (shown.kind === 'saved_action' ? shown.sessionId === sessionId
        : shown.kind === 'no_measured_step' || shown.kind === 'on_track' || shown.kind === 'all_points_found' || shown.kind === 'keywords_only');

/**
 * The rendered coaching record of one take: "What went well" with the one next step shown for it. Null when "What went well" is
 * missing, no single next step is shown, or the action belongs to another take. Whether it is the RIGHT step is judged against
 * the saved row (`shownNextAgrees`), never here.
 */
export function renderedCoachingOf(version: CoachingPair['version'], well: string, shown: ShownNext, sessionId: string, view: RenderedView): RenderedCoaching | null {
    const worked = well.trim();
    if (worked === '' || !nextStepShownFor(shown, sessionId)) return null;
    return { version, what_worked: worked, next_step: shown as RenderedNextStep, view };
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
            heading: [...el.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].filter(shown).map((h) => h.innerText.trim()).join('\n'),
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
