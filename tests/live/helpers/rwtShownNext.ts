import type { Locator } from '@playwright/test';
import type { CoachingPair, RenderedCoaching } from './rwtCoachingEvidence';

/**
 * #2187 (Sam's call on review P2: "Keep What went well; omit the independent AI action when a saved action exists").
 *
 * A review shows ONE next step: the take's saved, measured action ("Try this next run", `review-next-action`) when it has
 * one, and otherwise the AI's own next step (`review-try-next`). Never both. Every check that compares the shown next step
 * with the saved coaching reads it through this classification, so the two cases are told apart and neither is waved
 * through: a saved action must be the ONLY next step and must be bound to this take; without one, the AI's step must be
 * shown and equal the saved coaching word for word.
 */
export type ShownNext =
    | { kind: 'ai'; text: string }
    | { kind: 'saved_action'; sessionId: string; title: string }
    | { kind: 'none' }
    /** Both kinds shown, several actions, an unbound or empty action, or several AI steps: never a pass. */
    | { kind: 'conflict' };

/** What the page shows, collected raw (visible nodes only); classified in Node. */
export interface ShownNextRaw {
    aiSteps: readonly string[];
    actions: ReadonlyArray<{ sessionId: string | null; title: string }>;
}

export function classifyShownNext(raw: ShownNextRaw): ShownNext {
    const ai = raw.aiSteps.map((t) => t.trim());
    if (raw.actions.length === 0) {
        if (ai.length === 0) return { kind: 'none' };
        return ai.length === 1 && ai[0] !== '' ? { kind: 'ai', text: ai[0] } : { kind: 'conflict' };
    }
    const [action] = raw.actions;
    if (raw.actions.length !== 1 || ai.length !== 0 || !action.sessionId || action.title.trim() === '') return { kind: 'conflict' };
    return { kind: 'saved_action', sessionId: action.sessionId, title: action.title.trim() };
}

/**
 * The shown next step agrees with the saved coaching: the AI's step equals `savedNext` (normalised), or the take's own
 * saved action stands in its place. A saved action bound to another take, or with no take to bind it to, never agrees.
 */
export function shownNextAgrees(shown: ShownNext, sessionId: string | null, savedNext: string,
    normalise: (t: string) => string): boolean {
    if (shown.kind === 'ai') return savedNext.trim() !== '' && normalise(shown.text) === normalise(savedNext);
    if (shown.kind === 'saved_action') return sessionId !== null && shown.sessionId === sessionId;
    return false;
}

/** The AI's own visible step, or '' when a saved action (or nothing) is shown in its place. */
export const shownAiStep = (shown: ShownNext): string => (shown.kind === 'ai' ? shown.text : '');

/** True when the take's own saved action is the shown next step. */
export const savedActionShownFor = (shown: ShownNext, sessionId: string | null): boolean =>
    shown.kind === 'saved_action' && sessionId !== null && shown.sessionId === sessionId;

/**
 * The rendered coaching record of one take: the AI's pair when its step is shown, or "What went well" with the take its
 * saved action is bound to. Null when "What went well" is missing, nothing (or both) is shown as the next step, or the
 * action belongs to another take.
 */
export function renderedCoachingOf(version: CoachingPair['version'], well: string, shown: ShownNext, sessionId: string): RenderedCoaching | null {
    const worked = well.trim();
    if (worked === '') return null;
    if (shown.kind === 'ai') return { version, what_worked: worked, what_to_try_next: shown.text };
    return savedActionShownFor(shown, sessionId) ? { version, what_worked: worked, next_action_session_id: sessionId } : null;
}

/** In-page collector (serialisable: no imports). Visible nodes only, scoped to `root`. */
export function collectShownNextInPage(root: Element): ShownNextRaw {
    const shown = (el: Element): boolean => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
    const aiSteps = [...root.querySelectorAll<HTMLElement>('[data-testid="review-try-next"]')].filter(shown).map((el) => el.innerText);
    const actions = [...root.querySelectorAll<HTMLElement>('[data-testid="review-next-action"]')].filter(shown).map((el) => ({
        sessionId: el.getAttribute('data-next-action-session'),
        title: el.querySelector<HTMLElement>('[data-testid="review-next-action-title"]')?.innerText ?? '',
    }));
    return { aiSteps, actions };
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
