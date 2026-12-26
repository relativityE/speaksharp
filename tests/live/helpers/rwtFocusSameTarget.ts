/**
 * AHT-02 / AHT-03, catalog row `same-target-repeat`. PO 2026-12-23 (item 7): only a finished meaning check may name a missed
 * point. Since #2316 a saved row records what judged it (`decided_by`). So for Focus Points there are two different repeats:
 *
 *  A. from the saved take (Analytics): when meaning decided EVERY saved point and one was missed, the repeat shows and stores exactly
 *     that saved action, bound to this take and this set (R3 #2176; Sam, nightly 51863138126). Otherwise (keywords, an older or
 *     partly judged take, every point found) nothing names a point, so it shows and stores NO practice target;
 *  B. from the live review: the one recording it starts repeats, word for word, the step that review showed, labelled as an
 *     on-device suggestion. Nothing about it is stored: no practice target, no open attempt.
 *
 * What the row proves, in order (first failing step decides):
 *  1. the first take is this owner's saved Focus take, with its Focus set and one saved result per point readable;
 *  2. repeat A showed and stored the target those saved results call for, derived here and never from the product's own read; or,
 *     when they call for none, showed and stored none (an invented one is FAIL) and the page settled on that;
 *  3. the first take's set and saved results are unchanged, and repeat A saved under the same ordered set;
 *  4. repeat B showed exactly the review's step, or none when the review showed none, and stored no target. A fixture that leaves
 *     a point out (J3.b) must have shown a step; one that speaks every point (J3.a) must have shown none.
 * That no comparison is stored or shown is the separate row `no repeat comparison is shown or stored without a target`.
 *
 * Fail closed: anything unread or unsettled is HOLD. Evidence is closed codes and booleans: no sentence, label, topic or id.
 */
import { createHash } from 'node:crypto';
import type { FocusRowResult } from './rwtFocusPresentation';

/** The row's recorded name, pinned across receipts. */
export const FOCUS_SAME_TARGET_ROW = 'Practice again keeps the saved target';
export const OPEN_ATTEMPT_KEY = 'ss_progress_open_attempt_v1';
export const PENDING_TARGET_TEXT = 'Checking this review’s practice target…';
export const CUE_LABEL = 'From your last take';
export const CUE_DISCLOSURE = 'Suggested by the check on this device. It isn’t saved or measured.';

/** frontend/src/services/progress/openAttempt.ts `REPEAT_TARGET_CRITERION`: the take's saved action. */
export const SAVED_ACTION_CRITERION = 'repeat_saved_action_v1';

const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const pointHash = (labels: readonly string[]): string => sha256(labels);
/** frontend/src/services/progress/repeatPracticeTarget.ts `hash([REPEAT_TARGET_CRITERION, action.kind, instruction])`. */
export const instructionHash = (instruction: string): string => sha256([SAVED_ACTION_CRITERION, 'focus_coverage', instruction]);
/** Same file: `hash(['focus_set_v1', projectId, briefId, topic, points])`. */
export const focusSetHash = (set: Pick<FocusSet, 'projectId' | 'briefId' | 'topic' | 'labels'>): string =>
    sha256(['focus_set_v1', set.projectId, set.briefId, set.topic, set.labels]);

/**
 * The action the saved results call for, in the product's words (savedNextAction.ts), derived here. Null: no action, because meaning
 * did not decide every saved point or because none was missed.
 */
export function expectedSavedAction(set: FocusSet): string | null {
    if (set.byMeaning !== true || set.verdicts.some((v) => v !== 'detected' && v !== 'not_detected')) return null;
    const missed = set.labels.filter((_, i) => set.verdicts[i] === 'not_detected').map((label) => `“${label}”`);
    if (missed.length === 0) return null;
    const named = missed.length === 1 ? missed[0] : `${missed.slice(0, -1).join(', ')} and ${missed[missed.length - 1]}`;
    return `Make ${missed.length === 1 ? 'this point' : 'these points'} next run: ${named}.`;
}
const SAVED_VERDICTS: ReadonlySet<string> = new Set(['detected', 'not_detected', 'unavailable']);

/** One page read while the Practice-again take records (`data-session-state="during"` on /session). */
export interface TargetRead {
    kind: 'ready' | 'pending' | 'unavailable' | 'absent';
    /** The rendered instruction, only for `ready`. */
    instruction: string | null;
    /** `localStorage[ss_progress_open_attempt_v1]`, parsed; null when absent or unparseable. */
    openAttempt: unknown;
    /** The page was still recording (`data-runtime-state`): after Stop the product may close the target. Absent = recording. */
    recording?: boolean;
}

/** The review's own label for a finished on-device check (`focusMeaningReview.ts`; a unit test pins the two equal). */
export const LOCAL_MEANING_LABEL = 'Meaning checked on this device for this take';

/** Repeat B: the step the live review showed just before the press, and what its recording showed. */
export interface CueRead {
    /** The review's one Focus step; null = it said there is none; 'unsettled' = neither was shown in time. */
    reviewStep: string | null | 'unsettled';
    /** The review said this take's points were checked by meaning on this device; null = its evidence could not be read. */
    checkedOnDevice: boolean | null;
    /** Read once that recording was running; null = it could not be read. */
    recording: { cue: string | null; label: string | null; disclosure: string | null; target: TargetRead } | null;
}

export interface SessionRow { id: string; user_id: string; product: string | null; status?: string; transcript_state?: string }
export interface FocusSet {
    briefId: string; projectId: string; topic: string; labels: readonly string[];
    /** The take's saved per-point verdicts (`objective_evidence.verdict`), in point order; null = no evidence row. */
    verdicts: readonly (string | null)[];
    /** The saved rows say the meaning check decided every point (`decided_by`); absent = not proven, so no point is named. */
    byMeaning?: boolean;
}

export interface FocusSameTargetInput {
    ownerId: string;
    /** The first take's sessions row, read before the Practice-again take (harness phase `begin`); 'error' = read failed. */
    source: SessionRow | null | 'error';
    /** The first take's Focus set and saved results; 'error' = a read failed. */
    sourceFocus: FocusSet | null | 'error';
    /** Reads taken while repeat A recorded. */
    reads: readonly TargetRead[];
    /** Repeat B; null = it never ran. */
    cue: CueRead | null;
    /** The first take's Focus set and saved results re-read after the repeat; 'error' = a read failed. */
    sourceFocusAfter: FocusSet | null | 'error';
    repeatSessionId: string | null;
    /** The repeat take's whole saved set; 'error' = a read failed; null = no objective session. */
    repeatFocus: Pick<FocusSet, 'projectId' | 'briefId' | 'topic' | 'labels'> | null | 'error';
    /** The fixture speaks every point (J3.a), so its live review has no point to work on. False: it leaves one out (J3.b). */
    everyPointSpoken: boolean;
}

interface StoredAttempt {
    attemptId?: unknown; userId?: unknown; sourceSessionId?: unknown; resolutionSessionId?: unknown;
    repeatTarget?: { version?: unknown; criterion?: unknown; product?: unknown; instructionHash?: unknown; focus?: { briefId?: unknown; projectId?: unknown; setHash?: unknown } };
}
const storedAttempt = (read: TargetRead): StoredAttempt | null => read.openAttempt as StoredAttempt | null;
const showsOrStoresTarget = (read: TargetRead): boolean => read.kind === 'ready' || storedAttempt(read)?.repeatTarget !== undefined;

/** The stored attempt binds this owner, this source take, this exact action and this exact set. */
function storesSavedAction(read: TargetRead, ownerId: string, sourceId: string, set: FocusSet, action: string): boolean {
    const a = storedAttempt(read);
    const t = a?.repeatTarget;
    return a?.userId === ownerId && a.sourceSessionId === sourceId && t?.version === 1 && t.criterion === SAVED_ACTION_CRITERION
        && t.product === 'focus_points' && t.instructionHash === instructionHash(action)
        && t.focus?.briefId === set.briefId && t.focus.projectId === set.projectId && t.focus.setHash === focusSetHash(set);
}
/** Repeat A's own attempt, already closed on repeat A's take: the product keeps it only until its result is stored, and shows nothing. */
const isRepeatAsOwnClosedAttempt = (read: TargetRead, repeatA: readonly TargetRead[], repeatSessionId: string): boolean => {
    const a = storedAttempt(read);
    return read.kind === 'absent' && typeof a?.attemptId === 'string' && a.resolutionSessionId === repeatSessionId
        && repeatA.some((r) => storedAttempt(r)?.attemptId === a.attemptId);
};

export function focusSameTargetVerdict(input: FocusSameTargetInput): FocusRowResult {
    const last = input.reads[input.reads.length - 1] ?? null;
    // The target may still be loading when recording starts; once shown it must stay until Stop.
    const during = input.reads.filter((r) => r.recording !== false);
    const firstShown = during.findIndex((r) => r.kind === 'ready');
    const settled = during[during.length - 1] ?? null;
    const evidence: Record<string, string | number | boolean | null> = {
        reads: input.reads.length, shown: (settled ?? last)?.kind ?? 'not-observed', savedAction: null, targetMatches: null, resultsKept: null, sameSet: null, reviewStep: null, checkedOnDevice: null, cueShown: null, cueMatches: null,
    };
    const out = (verdict: FocusRowResult['verdict'], detail: string, reason: string): FocusRowResult => ({ verdict, detail, evidence: { ...evidence, reason } });
    const { source, sourceFocus, sourceFocusAfter: after, repeatFocus, cue } = input;
    if (source === 'error' || sourceFocus === 'error') return out('HOLD', 'the first take\'s saved results or Focus set could not be read', 'source-unread');
    if (!source || source.user_id !== input.ownerId || source.product !== 'focus_points') {
        return out('HOLD', 'the first take is not this account\'s saved Focus Points take', 'saved-take-missing');
    }
    if (!sourceFocus || sourceFocus.labels.length === 0) return out('HOLD', 'the first take has no saved Focus set', 'source-set-missing');
    if (sourceFocus.verdicts.length !== sourceFocus.labels.length || sourceFocus.verdicts.some((v) => v === null || !SAVED_VERDICTS.has(v))) {
        return out('HOLD', 'the first take\'s saved point results could not be read as one result per point', 'saved-results-invalid');
    }
    if (!input.repeatSessionId || input.repeatSessionId === source.id) return out('HOLD', 'the Practice-again take is not a distinct saved take', 'no-distinct-repeat');
    if (!last) return out('HOLD', 'the page was not read while the Practice-again take recorded', 'not-observed');
    const action = expectedSavedAction(sourceFocus);
    evidence.savedAction = action !== null;
    if (action === null) {
        if (input.reads.some(showsOrStoresTarget)) {
            return out('FAIL', 'a practice target was shown or stored although these saved results name none', 'invented-target');
        }
        if (last.kind !== 'absent' || input.reads.some((r) => r.kind === 'unavailable')) {
            return out('HOLD', 'the page did not settle on showing no practice target while the repeat recorded', 'no-target-unsettled');
        }
    } else {
        // Every read counts, so one wrong target is never hidden by a later right one.
        const wrong = input.reads.some((r) => (r.kind === 'ready' && r.instruction !== action)
            || (showsOrStoresTarget(r) && !storesSavedAction(r, input.ownerId, source.id, sourceFocus, action)));
        const lost = firstShown >= 0 && during.slice(firstShown).some((r) => r.kind !== 'ready');
        evidence.targetMatches = !wrong && firstShown >= 0 && !lost;
        if (wrong) return out('FAIL', 'the shown target or its stored link is not the saved missed point of this take and set', 'saved-target-mismatch');
        if (during.some((r) => r.kind === 'unavailable')) return out('FAIL', 'the page said the saved target could not be matched', 'saved-target-unavailable');
        if (lost) return out('FAIL', 'the saved target was shown, then went away while the repeat was still recording', 'saved-target-lost');
        if (firstShown < 0) return out('HOLD', 'the saved missed point was not shown as the target while the repeat recorded', 'saved-target-not-shown');
    }
    if (after === 'error' || !after) return out('HOLD', 'the first take\'s saved results could not be re-read after the repeat', 'source-after-unread');
    evidence.resultsKept = focusSetHash(after) === focusSetHash(sourceFocus)
        && JSON.stringify(after.verdicts) === JSON.stringify(sourceFocus.verdicts) && (after.byMeaning === true) === (sourceFocus.byMeaning === true);
    if (!evidence.resultsKept) return out('FAIL', 'the first take\'s saved results changed after the repeat', 'saved-results-changed');
    if (repeatFocus === 'error') return out('HOLD', 'the repeat take\'s Focus set could not be read', 'repeat-set-unread');
    evidence.sameSet = !!repeatFocus && focusSetHash(repeatFocus) === focusSetHash(sourceFocus);
    if (!evidence.sameSet) return out('FAIL', 'the repeat take was not saved under the same Focus set', 'set-changed');
    // Repeat B, from the live review.
    if (!cue || cue.reviewStep === 'unsettled') return out('HOLD', 'the live review did not settle on a step or on none before Practice again', 'review-unsettled');
    evidence.reviewStep = cue.reviewStep !== null;
    evidence.checkedOnDevice = cue.checkedOnDevice;
    // "No step" is honest only from a finished meaning check; keywords alone also show no step.
    if (cue.checkedOnDevice === null) return out('HOLD', 'the live review\'s evidence could not be read before Practice again', 'device-check-unread');
    if (!cue.checkedOnDevice) return out('FAIL', 'the live review did not say this take\'s points were checked by meaning on this device', 'not-checked-on-device');
    if (!cue.recording) return out('HOLD', 'the recording that Practice again started was not read', 'cue-unread');
    evidence.cueShown = cue.recording.cue !== null;
    if (showsOrStoresTarget(cue.recording.target) && !isRepeatAsOwnClosedAttempt(cue.recording.target, input.reads, input.repeatSessionId)) return out('FAIL', 'the live review\'s suggestion was shown or stored as a practice target', 'cue-stored');
    evidence.cueMatches = cue.recording.cue === cue.reviewStep;
    if (!evidence.cueMatches) return out('FAIL', 'the recording did not show exactly the step its review showed', 'cue-mismatch');
    if (input.everyPointSpoken && cue.reviewStep !== null) return out('FAIL', 'the review named a point to work on although the recording speaks every point', 'invented-step');
    if (!input.everyPointSpoken && cue.reviewStep === null) return out('HOLD', 'the review named no point although the recording leaves one out', 'no-step-shown');
    if (cue.reviewStep !== null && (cue.recording.label !== CUE_LABEL || cue.recording.disclosure !== CUE_DISCLOSURE)) {
        return out('FAIL', 'the suggestion was not labelled as unsaved and from this device', 'cue-unlabelled');
    }
    if (action !== null) {
        return out('PASS', 'the saved take\'s missed point was shown and stored as the target, bound to that take and set; the live suggestion stayed unsaved', 'saved-target-correct');
    }
    return out('PASS', cue.reviewStep === null
        ? 'neither repeat showed or stored a target, and the review had no point to suggest'
        : 'the saved take gave no target, and Practice again showed exactly the review\'s suggestion without storing it', 'no-target-correct');
}

/**
 * Page-side read, passed to `page.evaluate`. Self-contained: no closure over module values.
 * Returns null when the page is not recording on /session.
 */
export function readTargetInPage(): { kind: 'ready' | 'pending' | 'unavailable' | 'absent'; instruction: string | null; openAttempt: unknown; recording: boolean } | null {
    const shell = document.querySelector('[data-testid="session-shell"]');
    if (location.pathname !== '/session' || shell?.getAttribute('data-session-state') !== 'during') return null;
    let openAttempt: unknown = null;
    try { openAttempt = JSON.parse(localStorage.getItem('ss_progress_open_attempt_v1') ?? 'null'); } catch { openAttempt = null; }
    const recording = document.documentElement.getAttribute('data-runtime-state') === 'RECORDING';
    const target = document.querySelector('[data-testid="repeat-practice-target"]');
    if (!target) return { kind: 'absent', instruction: null, openAttempt, recording };
    if (target.querySelector('button')) return { kind: 'unavailable', instruction: null, openAttempt, recording };
    // CoachingCard's first paragraph is a labelled eyebrow, not the target.
    // Only one direct non-eyebrow paragraph is an unambiguous instruction/status.
    const paragraphs = target.querySelectorAll(':scope > p:not([data-testid="coaching-eyebrow"])');
    const text = (paragraphs.length === 1 ? paragraphs[0].textContent ?? '' : '').trim();
    if (text === '' || text === 'Checking this review’s practice target…') return { kind: 'pending', instruction: null, openAttempt, recording };
    return { kind: 'ready', instruction: text, openAttempt, recording };
}

/** Page-side: the live review's one Focus step, null when it says there is none, 'unsettled' until it shows either. */
export function readReviewStepInPage(): string | null | 'unsettled' {
    const shell = document.querySelector('[data-testid="session-shell"][data-session-state="after"]');
    if (!shell) return 'unsettled';
    const steps = shell.querySelectorAll('[data-testid="review-next-action"]');
    const none = shell.querySelectorAll('[data-testid="review-no-measured-step"]').length;
    const title = steps[0]?.querySelector('[data-testid="review-next-action-title"]')?.textContent?.trim() ?? '';
    if (steps.length === 1 && none === 0) return steps[0].getAttribute('data-next-action-kind') === 'focus_coverage' && title !== '' ? title : 'unsettled';
    return steps.length === 0 && none === 1 ? null : 'unsettled';
}

/** Page-side: does the live review say its points were checked on this device? null unless it shows exactly one evidence block. */
export function readDeviceCheckInPage(label: string): boolean | null {
    const blocks = document.querySelectorAll('[data-testid="session-shell"][data-session-state="after"] [data-testid="review-evidence"]');
    return blocks.length === 1 ? (blocks[0].textContent ?? '').includes(label) : null;
}

/** Page-side: the cue as the recording shows it. More than one is never read as the single expected one. */
export function readCueInPage(): { cue: string | null; label: string | null; disclosure: string | null } | null {
    const shell = document.querySelector('[data-testid="session-shell"]');
    if (location.pathname !== '/session' || shell?.getAttribute('data-session-state') !== 'during') return null;
    const cues = shell.querySelectorAll('[data-testid="practice-cue"]');
    if (cues.length > 1) return null;
    const text = (selector: string): string | null => cues[0]?.querySelector(selector)?.textContent?.trim() ?? null;
    return { cue: text('[data-testid="practice-cue-text"]'), label: text('[data-testid="coaching-eyebrow"]'), disclosure: text('[data-testid="practice-cue-note"]') };
}
