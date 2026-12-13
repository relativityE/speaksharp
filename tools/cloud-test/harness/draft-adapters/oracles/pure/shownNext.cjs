'use strict';
// Port of tests/live/helpers/rwtShownNext.ts (#2187, Sam's call on review P2: "Keep What went well; omit the independent
// AI action when a saved action exists"). A review shows ONE next step: the take's saved action (`review-next-action`)
// when it has one, otherwise the AI's own step (`review-try-next`). Never both. A saved action must be the only next step
// and bound to this take; without one, the AI's step must be shown. Anything else is a conflict and never a pass.
function classifyShownNext(raw) {
    const ai = raw.aiSteps.map((t) => t.trim());
    if (raw.actions.length === 0) {
        if (ai.length === 0) return { kind: 'none' };
        return ai.length === 1 && ai[0] !== '' ? { kind: 'ai', text: ai[0] } : { kind: 'conflict' };
    }
    const [action] = raw.actions;
    if (raw.actions.length !== 1 || ai.length !== 0 || !action.sessionId || action.title.trim() === '') return { kind: 'conflict' };
    return { kind: 'saved_action', sessionId: action.sessionId, title: action.title.trim() };
}
function shownNextAgrees(shown, sessionId, savedNext, normalise) {
    if (shown.kind === 'ai') return savedNext.trim() !== '' && normalise(shown.text) === normalise(savedNext);
    if (shown.kind === 'saved_action') return sessionId !== null && shown.sessionId === sessionId;
    return false;
}
const savedActionShownFor = (shown, sessionId) => shown.kind === 'saved_action' && sessionId !== null && shown.sessionId === sessionId;
function renderedCoachingOf(version, well, shown, sessionId) {
    const worked = well.trim();
    if (worked === '') return null;
    if (shown.kind === 'ai') return { version, what_worked: worked, what_to_try_next: shown.text };
    return savedActionShownFor(shown, sessionId) ? { version, what_worked: worked, next_action_session_id: sessionId } : null;
}
/** In-page collector (serialisable: no imports). Visible nodes only, scoped to `root`. */
function collectShownNextInPage(root) {
    const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
    const aiSteps = [...root.querySelectorAll('[data-testid="review-try-next"]')].filter(shown).map((el) => el.innerText);
    const actions = [...root.querySelectorAll('[data-testid="review-next-action"]')].filter(shown).map((el) => ({
        sessionId: el.getAttribute('data-next-action-session'),
        title: el.querySelector('[data-testid="review-next-action-title"]')?.innerText ?? '',
    }));
    return { aiSteps, actions };
}
const SHOWN_NEXT_READ_MS = 5000;
/** The next step shown inside `scope`, bounded; any failed read is a conflict, never a pass. */
async function readShownNext(scope) {
    try {
        return classifyShownNext(await scope.first().evaluate(collectShownNextInPage, undefined, { timeout: SHOWN_NEXT_READ_MS }));
    } catch {
        return { kind: 'conflict' };
    }
}
module.exports = { classifyShownNext, shownNextAgrees, savedActionShownFor, renderedCoachingOf, collectShownNextInPage, readShownNext, SHOWN_NEXT_READ_MS };
