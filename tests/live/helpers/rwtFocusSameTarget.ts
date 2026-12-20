/**
 * AHT-02 / AHT-03, catalog row `same-target-repeat` (fix list item 4 of the 2026-11-10 front-run review). This is the harness's own
 * `sameTarget` oracle (draft-adapters/oracles/index.cjs, phases `begin` → `recording` → judge) for the Focus journey.
 *
 * R3 #2176 (Sam, #2187): the repeat practises the first take's ONE saved action, never the AI sentence. On Focus Points that is
 * the points the saved results did not detect ("Cover point 2 next run."), with AI coaching on or off. This oracle derives that
 * action itself, from the first take's saved per-point verdicts (`objective_evidence`, in point order), never from the product's
 * own read or from `ai_suggestions`.
 *
 * What the row proves, in order (first failing step decides):
 *  1. the first take is this owner's saved Focus take and its Focus set and per-point results are readable;
 *  2. the expected action follows from those results. With no missed point there is no action: the repeat must show and store
 *     no target (an invented one is FAIL). On the full fixture, which speaks every point, that is the designed outcome and the row
 *     PASSes as `no-target-correct` once every point is saved `detected`, the page settled on no target, those results are kept and
 *     the repeat saved under the same set. On any other fixture a saved action was expected, so the row stays HOLD;
 *  3. while the Practice-again take records, the page shows exactly that action as the practice target, and the stored open
 *     attempt binds this owner, this source session, product `focus_points`, criterion `repeat_saved_action_v1`, the hash of that
 *     action, and the same brief, project and set hash (`ss_progress_open_attempt_v1`). A target under the legacy AI-sentence
 *     criterion is its own FAIL;
 *  4. the first take's saved results still give the same action after the repeat;
 *  5. the repeat take saved under the same brief with the same ordered point labels.
 * The measured-metric wording is the separate shared row `repeat result names the measured metric` (repeatMetricWording.ts).
 *
 * Fail closed: a missing read, a target that never left "Checking…", or no target shown at all is HOLD (the harness throws →
 * NOT RUN). A target the page says it could not match, or any mismatch, is FAIL. Evidence is closed codes and booleans: no
 * instruction text, label, topic or id reaches the receipt.
 */
import { createHash } from 'node:crypto';
import type { FocusRowResult } from './rwtFocusPresentation';

export const FOCUS_SAME_TARGET_ROW = 'Practice again keeps the saved target';
export const OPEN_ATTEMPT_KEY = 'ss_progress_open_attempt_v1';
export const PENDING_TARGET_TEXT = 'Checking this review’s practice target…';
/** frontend/src/services/progress/openAttempt.ts `REPEAT_TARGET_CRITERION`: the take's saved action. */
export const SAVED_ACTION_CRITERION = 'repeat_saved_action_v1';
/** The criterion the repeat target used before R3, when it was the AI sentence. Never valid now. */
export const LEGACY_AI_CRITERION = 'repeat_cached_instruction_v1';

const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** frontend/src/services/progress/repeatPracticeTarget.ts `hash([REPEAT_TARGET_CRITERION, action.kind, instruction])`. */
export const instructionHash = (kind: 'pace' | 'focus_coverage', instruction: string): string => sha256([SAVED_ACTION_CRITERION, kind, instruction]);
/** Same file: `hash(['focus_set_v1', projectId, briefId, topic, points])`. */
export const focusSetHash = (projectId: string, briefId: string, topic: string, labels: readonly string[]): string =>
    sha256(['focus_set_v1', projectId, briefId, topic, labels]);
export const pointHash = (labels: readonly string[]): string => sha256(labels);

const SAVED_VERDICTS: ReadonlySet<string> = new Set(['detected', 'not_detected', 'unavailable']);
/**
 * The Focus action the first take's saved results call for, derived here from the saved per-point verdicts (point order, null =
 * no evidence row). The words are the product contract (savedNextAction.ts): "Cover point 2 next run.", "Cover point 1 and
 * point 3 next run.", "Cover point 1, point 2 and point 4 next run." Only `not_detected` is a missed point. Null: no missed
 * point, so no action. 'invalid': no points, or a verdict the product does not save.
 */
export function expectedFocusAction(verdicts: readonly (string | null)[]): string | null | 'invalid' {
    if (verdicts.length === 0 || verdicts.some((v) => v !== null && !SAVED_VERDICTS.has(v))) return 'invalid';
    const missed = verdicts.flatMap((v, i) => (v === 'not_detected' ? [`point ${i + 1}`] : []));
    if (missed.length === 0) return null;
    const named = missed.length === 1 ? missed[0] : `${missed.slice(0, -1).join(', ')} and ${missed[missed.length - 1]}`;
    return `Cover ${named} next run.`;
}

/** One page read while the Practice-again take records (`data-session-state="during"` on /session). */
export interface TargetRead {
    kind: 'ready' | 'pending' | 'unavailable' | 'absent';
    /** The rendered instruction, only for `ready`. */
    instruction: string | null;
    /** `localStorage[ss_progress_open_attempt_v1]`, parsed; null when absent or unparseable. */
    openAttempt: unknown;
}

/** The read that decides: the last `ready` read if any (the target can resolve after recording starts), else the last read. */
export function decidingRead(reads: readonly TargetRead[]): TargetRead | null {
    const ready = reads.filter((r) => r.kind === 'ready');
    return ready.length > 0 ? ready[ready.length - 1] : reads.length > 0 ? reads[reads.length - 1] : null;
}

export interface SessionRow { id: string; user_id: string; product: string | null; status?: string; transcript_state?: string }
export interface FocusSet {
    briefId: string; projectId: string; topic: string; labels: readonly string[];
    /** The take's saved per-point verdicts (`objective_evidence.verdict`), in point order; null = no evidence row. */
    verdicts: readonly (string | null)[];
}

export interface FocusSameTargetInput {
    ownerId: string;
    /** The first take's sessions row, read before the Practice-again take (harness phase `begin`); 'error' = read failed. */
    source: SessionRow | null | 'error';
    /** The first take's Focus set and saved results; 'error' = a read failed. */
    sourceFocus: FocusSet | null | 'error';
    /** Reads taken while the repeat recorded. */
    reads: readonly TargetRead[];
    /** The first take's Focus set and saved results re-read after the repeat; 'error' = a read failed. */
    sourceFocusAfter: FocusSet | null | 'error';
    repeatSessionId: string | null;
    /** The repeat take's brief id and ordered labels; 'error' = a read failed; null = no objective session. */
    repeatFocus: { briefId: string; labels: readonly string[] } | null | 'error';
    /** True only for the fixture that speaks every point (J3.a), where no saved action is the designed result. */
    everyPointSpoken?: boolean;
}

type StoredTarget = { version?: unknown; criterion?: unknown; product?: unknown; instructionHash?: unknown; focus?: { briefId?: unknown; projectId?: unknown; setHash?: unknown } };
const storedTarget = (read: TargetRead): StoredTarget | undefined =>
    (read.openAttempt as { repeatTarget?: StoredTarget } | null)?.repeatTarget;

/**
 * Harness phase `recording`: the shown instruction and the stored attempt both name `expected` (the action derived from the
 * saved results) and this Focus set, under the saved-action criterion.
 */
export function displayedTargetMatches(read: TargetRead, ownerId: string, source: SessionRow, focus: FocusSet, expected: string): boolean {
    if (read.kind !== 'ready') return false;
    const raw = read.openAttempt as { userId?: unknown; sourceSessionId?: unknown } | null;
    const t = storedTarget(read);
    return !!raw && raw.userId === ownerId && raw.sourceSessionId === source.id
        && t?.version === 1 && t.criterion === SAVED_ACTION_CRITERION && t.product === source.product
        && t.instructionHash === instructionHash('focus_coverage', expected)
        && read.instruction === expected
        && t.focus?.briefId === focus.briefId && t.focus?.projectId === focus.projectId
        && t.focus?.setHash === focusSetHash(focus.projectId, focus.briefId, focus.topic, focus.labels);
}

export function focusSameTargetVerdict(input: FocusSameTargetInput): FocusRowResult {
    const deciding = decidingRead(input.reads);
    const evidence: Record<string, string | number | boolean | null> = {
        reads: input.reads.length, shown: deciding?.kind ?? 'not-observed', savedAction: null, targetMatches: null, actionKept: null, sameSet: null,
    };
    const out = (verdict: FocusRowResult['verdict'], detail: string, reason: string): FocusRowResult => ({ verdict, detail, evidence: { ...evidence, reason } });
    const { source, sourceFocus } = input;
    if (source === 'error' || sourceFocus === 'error') return out('HOLD', 'the first take\'s saved results or Focus set could not be read', 'source-unread');
    if (!source || source.user_id !== input.ownerId || source.product !== 'focus_points') {
        return out('HOLD', 'the first take is not this account\'s saved Focus Points take', 'saved-take-missing');
    }
    if (!sourceFocus || sourceFocus.labels.length === 0) return out('HOLD', 'the first take has no saved Focus set', 'source-set-missing');
    const expected = sourceFocus.verdicts.length === sourceFocus.labels.length ? expectedFocusAction(sourceFocus.verdicts) : 'invalid';
    if (expected === 'invalid') return out('HOLD', 'the first take\'s saved point results could not be read as one result per point', 'saved-results-invalid');
    evidence.savedAction = expected !== null;
    if (!input.repeatSessionId || input.repeatSessionId === source.id) return out('HOLD', 'the Practice-again take is not a distinct saved take', 'no-distinct-repeat');
    if (!deciding) return out('HOLD', 'the page was not read while the Practice-again take recorded', 'not-observed');
    if (expected === null) {
        // No missed point, no action: the repeat must not invent one, and there is no target for this row to keep.
        if (input.reads.some((r) => r.kind === 'ready' || storedTarget(r) !== undefined)) {
            evidence.targetMatches = false;
            return out('FAIL', 'a practice target was shown or stored although the first take\'s saved results call for no action', 'invented-target');
        }
        if (!input.everyPointSpoken) return out('HOLD', 'every point was detected in the first take, so it has no saved action to practise', 'no-saved-action');
        if (sourceFocus.verdicts.some((v) => v !== 'detected')) return out('HOLD', 'not every point of the first take has a saved detected result', 'not-all-detected');
        if (deciding.kind !== 'absent' || input.reads.some((r) => r.kind === 'unavailable')) {
            return out('HOLD', 'the page did not settle on showing no practice target while the repeat recorded', 'no-target-unsettled');
        }
        const later = input.sourceFocusAfter;
        if (later === 'error' || !later) return out('HOLD', 'the first take\'s saved results could not be re-read after the repeat', 'source-after-unread');
        const unchanged = later.briefId === sourceFocus.briefId && pointHash(later.labels) === pointHash(sourceFocus.labels)
            && later.verdicts.length === later.labels.length && later.verdicts.every((v) => v === 'detected');
        evidence.actionKept = unchanged;
        if (!unchanged) return out('FAIL', 'the first take\'s saved results changed after the repeat', 'saved-action-changed');
        if (input.repeatFocus === 'error') return out('HOLD', 'the repeat take\'s Focus set could not be read', 'repeat-set-unread');
        const sameFocus = !!input.repeatFocus && input.repeatFocus.briefId === sourceFocus.briefId && pointHash(input.repeatFocus.labels) === pointHash(sourceFocus.labels);
        evidence.sameSet = sameFocus;
        if (!sameFocus) return out('FAIL', 'the repeat take was not saved under the same Focus set', 'set-changed');
        return out('PASS', 'every point was detected, so the repeat correctly showed and stored no target and saved under the same Focus set', 'no-target-correct');
    }
    if (deciding.kind === 'absent') return out('HOLD', 'no practice target was shown while the Practice-again take recorded', 'no-target-shown');
    if (deciding.kind === 'pending') return out('HOLD', 'the practice target was still being checked for the whole take', 'target-pending');
    if (deciding.kind === 'unavailable') {
        evidence.targetMatches = false;
        return out('FAIL', 'the page said the review\'s target or Focus set could not be matched', 'target-unavailable');
    }
    if (storedTarget(deciding)?.criterion === LEGACY_AI_CRITERION) {
        evidence.targetMatches = false;
        return out('FAIL', 'the repeat target is the legacy AI-sentence target, not the saved action', 'legacy-ai-target');
    }
    const matches = displayedTargetMatches(deciding, input.ownerId, source, sourceFocus, expected);
    evidence.targetMatches = matches;
    if (!matches) return out('FAIL', 'the shown target or its stored link is not the saved action of this Focus set', 'displayed-target-mismatch');
    const after = input.sourceFocusAfter;
    if (after === 'error' || !after) return out('HOLD', 'the first take\'s saved results could not be re-read after the repeat', 'source-after-unread');
    const kept = after.briefId === sourceFocus.briefId && pointHash(after.labels) === pointHash(sourceFocus.labels)
        && after.verdicts.length === after.labels.length && expectedFocusAction(after.verdicts) === expected;
    evidence.actionKept = kept;
    if (!kept) return out('FAIL', 'the first take\'s saved results no longer give the same action after the repeat', 'saved-action-changed');
    if (input.repeatFocus === 'error') return out('HOLD', 'the repeat take\'s Focus set could not be read', 'repeat-set-unread');
    const same = !!input.repeatFocus && input.repeatFocus.briefId === sourceFocus.briefId && pointHash(input.repeatFocus.labels) === pointHash(sourceFocus.labels);
    evidence.sameSet = same;
    if (!same) return out('FAIL', 'the repeat take was not saved under the same Focus set', 'set-changed');
    return out('PASS', 'the repeat showed and kept the first take\'s saved action and saved under the same Focus set', 'ok');
}

/**
 * Page-side read, passed to `page.evaluate`. Self-contained: no closure over module values.
 * Returns null when the page is not recording on /session.
 */
export function readTargetInPage(): { kind: 'ready' | 'pending' | 'unavailable' | 'absent'; instruction: string | null; openAttempt: unknown } | null {
    const shell = document.querySelector('[data-testid="session-shell"]');
    if (location.pathname !== '/session' || shell?.getAttribute('data-session-state') !== 'during') return null;
    let openAttempt: unknown = null;
    try { openAttempt = JSON.parse(localStorage.getItem('ss_progress_open_attempt_v1') ?? 'null'); } catch { openAttempt = null; }
    const target = document.querySelector('[data-testid="repeat-practice-target"]');
    if (!target) return { kind: 'absent', instruction: null, openAttempt };
    if (target.querySelector('button')) return { kind: 'unavailable', instruction: null, openAttempt };
    // CoachingCard's first paragraph is a labelled eyebrow, not the target.
    // Only one direct non-eyebrow paragraph is an unambiguous instruction/status.
    const paragraphs = target.querySelectorAll(':scope > p:not([data-testid="coaching-eyebrow"])');
    const text = (paragraphs.length === 1 ? paragraphs[0].textContent ?? '' : '').trim();
    if (text === '' || text === 'Checking this review’s practice target…') return { kind: 'pending', instruction: null, openAttempt };
    return { kind: 'ready', instruction: text, openAttempt };
}
