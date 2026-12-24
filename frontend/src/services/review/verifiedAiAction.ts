/**
 * PO 2026-12-23 (#40): ONE action per take. The AI's free-text tip may BE that action only when it is, as a whole,
 * one instruction for the same verified measurable target as the take's saved action. Matching is conservative and
 * whole-instruction: negation, multiple clauses or targets, extra sentences or any other subject reject, and a rejected
 * tip is hidden (the saved action stays the one action). Focus tips are never verified: there is no bound point text or
 * semantic provenance in the response, so the rule's coverage action is always used. Pure; no content leaves here.
 */
import type { SavedNextAction } from './savedNextAction';

const REJECT = /\b(not|never|no|avoid|instead|rather|worse|less|unless|and|or|but|filler|fillers|pause|pauses|pausing|point|points|volume|louder|quieter)\b|n't|[;?!,]/i;
const LEAD = String.raw`(?:try (?:to )?|aim to |remember to |next (?:time|run|take),? )?`;
const DEGREE = String.raw`(?: (?:a (?:little|bit)|slightly))?`;
const WHEN = String.raw`(?: (?:on your |in your |for your |)next (?:run|take|session|time|recording))?`;

const SLOW_DOWN = new RegExp(String.raw`^${LEAD}(?:slow down${DEGREE}|speak(?:ing)?(?: a (?:little|bit))?(?: more)? slow(?:ly|er))${WHEN}\.?$`, 'i');
const SPEED_UP = new RegExp(String.raw`^${LEAD}(?:speed up${DEGREE}|pick up the pace${DEGREE}|speak(?:ing)?(?: a (?:little|bit))? faster)${WHEN}\.?$`, 'i');

/** The AI tip as the take's one action title, or null when it is not a verified match (the caller then uses the rule's). */
export function verifiedAiActionTitle(tip: string | null | undefined, action: SavedNextAction | null | undefined): string | null {
    if (!action || action.kind !== 'pace' || typeof tip !== 'string') return null;
    const text = tip.trim().replace(/\s+/g, ' ');
    if (text === '' || text.length > 80) return null;
    // One sentence only: a terminal period is allowed, any other sentence break is not.
    if (/\.\s*\S/.test(text)) return null;
    if (REJECT.test(text)) return null;
    const pattern = action.reasonCode === 'PACE_TOO_FAST' ? SLOW_DOWN : SPEED_UP;
    return pattern.test(text) ? (/\.$/.test(text) ? text : `${text}.`) : null;
}
