/**
 * AHT-04 `deliberate-recovery-saved` (catalog: minimumTakes 1, minimumStarts 2). After a cold Start was abandoned and the person
 * returned to Open Mic, ONE deliberate take must start from the control the settled return offers and save exactly one completed
 * session, bound by the page, with its transcript kept (the harness's `ownSaved`, mirrored by `savedTakeReadbackVerdict`).
 *
 * Pure decisions only; the spec drives the page. Case-only helper: nothing AHT-01 loads imports it.
 */
import type { ConsentMode } from './rwtPracticeConsent';
import { savedTakeReadbackVerdict, type SessionRowFacts, type Verdict } from './rwtSaveRetry';

/**
 * J5.a (#1835, Sam Nov 20): the recovery take must keep its transcript, so this run's own fresh account opts in to saving through
 * the Practice prompt (Save: Yes, Coaching: No; the coaching budget is a ceiling, so zero requests passes). Fixed, never read
 * from the environment: the app's default stays off and only this test account opts in.
 */
export const PENDING_START_CONSENT_MODE: ConsentMode = 'save_on';

/** The control the settled return offered: `returnControlSample(...).expectedControl` (a test id), or null when unreadable. */
export type ReturnedControl = string | null;

/**
 * Whether the recovery take may be driven from this return, and how. Only a settled `mic-start` (warm model) or `mic-download` (model
 * retired on unmount, the one press consents, downloads AND records) is a deliberate recovery a person would make. A return that
 * settled on Retry is a model failure, and pressing Retry is not the catalog's recovery take: HOLD, never a pass by another route.
 */
export function recoveryTakePlan(returnSettled: boolean, control: ReturnedControl):
    { drive: true; control: 'mic-start' | 'mic-download' } | { drive: false; verdict: Verdict } {
    if (!returnSettled || control === null) {
        return { drive: false, verdict: { status: 'HOLD', detail: 'the return never settled on a usable Start, so no recovery take was attempted' } };
    }
    if (control === 'mic-start' || control === 'mic-download') return { drive: true, control };
    if (control === 'mic-retry') {
        return { drive: false, verdict: { status: 'HOLD', detail: 'the return settled on Retry (a model failure), so the deliberate recovery take was not attempted' } };
    }
    return { drive: false, verdict: { status: 'HOLD', detail: 'the return settled on an unrecognised control, so no recovery take was attempted' } };
}

/**
 * The recovery take's verdict over the account's session rows after it. The account is fresh and the abandoned Start saved
 * nothing, so the rows must be exactly the one take the page bound. `priorIds` are the identities read before the take: any
 * session that existed before it (a survivor of the abandonment) is a FAIL here, not a second row quietly tolerated.
 */
export function recoveryTakeVerdict(priorIds: readonly string[], rows: readonly SessionRowFacts[], savedId: string | null): Verdict {
    if (priorIds.length !== 0) {
        return { status: 'FAIL', detail: `${priorIds.length} session(s) existed before the recovery take on a fresh account` };
    }
    if (savedId === null) return { status: 'FAIL', detail: 'the page did not bind a saved session for the recovery take' };
    const verdict = savedTakeReadbackVerdict(rows, savedId);
    return verdict.status === 'PASS'
        ? { status: 'PASS', detail: 'the deliberate take after the abandoned Start saved one completed session, bound by the page, with its transcript kept' }
        : verdict;
}

/**
 * Sam, 2026-11-15 (#1869 on 26896492): the recovery press, as one bounded driver the unit tests exercise with a fake page. The
 * generic Start helper re-resolves the control (it could press Retry if the model flipped to error) and returns without pressing
 * when a recorder already runs, so neither may earn recovery credit. Here:
 *  - a recorder already running before the press (or an unreadable check) is no deliberate recovery: FAIL, nothing pressed;
 *  - the planned control must still be the one offered (a flip to Retry or anything else presses nothing): HOLD;
 *  - exactly ONE activation of that planned control must be observed (an unobserved or failed press): HOLD;
 *  - a recording must follow that activation (a proven press that never records): the named FAIL, never a harness timeout.
 */
export type RecoveryControl = 'mic-start' | 'mic-download';
export interface RecoveryPressIo {
    /** Whether the recorder (`recorder-stop`) is present right now. */
    recorderPresent(): Promise<boolean>;
    /** The control the page offers right now (from its model status), or null. */
    offeredControl(): Promise<string | null>;
    /**
     * One guarded activation of exactly this control; `activated` only when the click was observed reaching it. The press calls
     * `beforeClick` after ALL of its setup (finding the control, the human reflex, arming the guard), as the statement directly
     * before the click; if it throws, nothing is clicked and the press reports `consentUnproven` with the reason.
     */
    pressOnce(control: RecoveryControl, beforeClick: () => Promise<void>):
        Promise<{ activated: boolean; reason?: string; staleRecorder?: boolean; consentUnproven?: string }>;
    /** Whether the take is recording within the control's bound after that press. */
    recordingAfterPress(control: RecoveryControl): Promise<boolean>;
    /** #1835: the owner's fresh consent readback; throws unless it is exactly the run's fixed choice. Passed to the press as `beforeClick`. */
    confirmConsent(): Promise<void>;
}
export type RecoveryPressOutcome =
    | { kind: 'recorded'; control: RecoveryControl }
    | { kind: 'stale-recorder' }
    | { kind: 'control-changed'; planned: RecoveryControl; offered: string | null }
    | { kind: 'press-unobserved'; control: RecoveryControl; reason: string }
    | { kind: 'pressed-no-recording'; control: RecoveryControl }
    | { kind: 'consent-unproven'; control: RecoveryControl; reason: string };

export async function driveRecoveryPress(io: RecoveryPressIo, planned: RecoveryControl): Promise<RecoveryPressOutcome> {
    if (await io.recorderPresent().catch(() => true)) return { kind: 'stale-recorder' };
    const offered = await io.offeredControl().catch(() => null);
    if (offered !== planned) return { kind: 'control-changed', planned, offered };
    // #1835 (Sam, Nov 20): the owner's choice is read back inside the press, after its setup and immediately before the click. A
    // choice changed or unreadable since the first press, even during that setup, means zero recovery clicks.
    let press: { activated: boolean; reason?: string; staleRecorder?: boolean; consentUnproven?: string };
    try {
        press = await io.pressOnce(planned, () => io.confirmConsent());
    } catch (error) {
        press = { activated: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (press.consentUnproven !== undefined) return { kind: 'consent-unproven', control: planned, reason: press.consentUnproven };
    // A recorder that started between discovery and activation is caught by the click guard: still no deliberate recovery.
    if (press.staleRecorder === true) return { kind: 'stale-recorder' };
    if (!press.activated) return { kind: 'press-unobserved', control: planned, reason: press.reason ?? 'the activation was not observed' };
    return (await io.recordingAfterPress(planned).catch(() => false))
        ? { kind: 'recorded', control: planned }
        : { kind: 'pressed-no-recording', control: planned };
}

/** The `deliberate recovery take saved` row when the press itself decides it, or null when a recording followed the press. */
export function recoveryPressVerdict(o: RecoveryPressOutcome): Verdict | null {
    switch (o.kind) {
        case 'recorded': return null;
        case 'stale-recorder':
            return { status: 'FAIL', detail: 'a recorder was already running before the recovery press, so it is not a deliberate recovery; nothing was pressed' };
        case 'control-changed':
            return { status: 'HOLD', detail: `the planned ${o.planned} changed to ${o.offered ?? 'no control'} before the press; nothing was pressed and no recovery credit is given` };
        case 'press-unobserved':
            return { status: 'HOLD', detail: `the ${o.control} activation was not observed (${o.reason}); no recovery credit is given` };
        case 'pressed-no-recording':
            return { status: 'FAIL', detail: `a proven press of ${o.control} for the recovery take did not start recording` };
        case 'consent-unproven':
            return { status: 'HOLD', detail: `the owner's consent was not proven right before the recovery press (${o.reason}); nothing was pressed` };
    }
}

/**
 * Sam, 2026-11-15 (#1869 on c0c085ac): the in-page click guard for the ONE recovery press, self-contained so it runs in the page
 * (`target.evaluate(armRecoveryClickGuard, …)`) and in the DOM-level unit test. Everything is re-checked AT ACTIVATION, in the
 * capture handler: no recorder present, exactly one element with the planned test id, that element is this target, still enabled
 * and the event's own target. Anything else stops the event before the product sees it and records why (a recorder that started
 * after discovery is `recorder`). The listener belongs to ONE attempt (`token`) and removes itself on its first click; the caller
 * ALWAYS calls `disarmRecoveryClickGuard(token)` in `finally`, so a click that times out before dispatch never leaves it armed.
 */
export function armRecoveryClickGuard(node: Element, args: { id: string; recorderStopId: string; token: string }): boolean {
    type GuardState = { accepted: boolean; rejected: boolean; reason: string };
    const w = window as unknown as { __rwtRecoveryGuards?: Record<string, { state: GuardState; disarm: () => void }> };
    const state: GuardState = { accepted: false, rejected: false, reason: '' };
    const guard = (event: Event): void => {
        document.removeEventListener('click', guard, true);
        const recorder = document.querySelector(`[data-testid="${args.recorderStopId}"]`) !== null;
        const matches = document.querySelectorAll(`[data-testid="${args.id}"]`);
        const ok = !recorder && matches.length === 1 && matches.item(0) === node && node.isConnected
            && node.getAttribute('data-testid') === args.id && !(node as HTMLButtonElement).disabled
            && event.target instanceof Node && node.contains(event.target);
        if (ok) {
            state.accepted = true;
            return;
        }
        state.rejected = true;
        state.reason = recorder ? 'recorder' : 'control';
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    document.addEventListener('click', guard, true);
    w.__rwtRecoveryGuards = w.__rwtRecoveryGuards ?? {};
    w.__rwtRecoveryGuards[args.token] = { state, disarm: () => document.removeEventListener('click', guard, true) };
    return true;
}

/** Removes the attempt's guard (idempotent) and returns what it observed, or null when no guard was armed for `token`. */
export function disarmRecoveryClickGuard(token: string): { accepted: boolean; rejected: boolean; reason: string } | null {
    const w = window as unknown as { __rwtRecoveryGuards?: Record<string, { state: { accepted: boolean; rejected: boolean; reason: string }; disarm: () => void }> };
    const g = w.__rwtRecoveryGuards?.[token];
    if (!g) return null;
    g.disarm();
    delete w.__rwtRecoveryGuards![token];
    return { ...g.state };
}

/** The content-free reason a consent readback refused (`HOLD practice consent: <reason>`), or `not_proven`. */
export function consentRefusalReason(error: unknown): string {
    return /^HOLD practice consent: ([a-z0-9_]+)/.exec(error instanceof Error ? error.message : '')?.[1] ?? 'not_proven';
}

/**
 * #1835 (Sam, #1916): a self-contained page check (`handle.evaluate(stillTheOneEnabledControl, id)`) run on a pinned node AFTER the
 * consent readback and before its click, because the readback is a server read and can outlast the control: the node is still
 * connected, still carries `id`, is enabled, and is the only element with that id. Anything else means nothing is pressed.
 */
export function stillTheOneEnabledControl(node: Element, id: string): boolean {
    const disabled = (node as HTMLButtonElement).disabled === true || node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true';
    return node.isConnected && node.getAttribute('data-testid') === id && !disabled
        && node.ownerDocument.querySelectorAll(`[data-testid="${id}"]`).length === 1;
}

/** The cold Start press (the abandoned Start): its readiness, the person's think-time, the consent readback, then the click. */
export interface ColdStartPressIo {
    /** The one enabled `mic-download` control is resolved and ready to press. */
    ready(): Promise<boolean>;
    /** The human-reflex think-time a person takes before pressing. */
    reflex(): Promise<void>;
    /** #1835: the owner's fresh consent readback; throws unless it is exactly the run's fixed choice. */
    confirmConsent(): Promise<void>;
    /** The click itself, after re-checking that the pinned control is still the one enabled control; true when it completed. */
    click(): Promise<boolean>;
}
export type ColdStartPressOutcome = { kind: 'pressed' } | { kind: 'not-ready' } | { kind: 'consent-unproven'; reason: string } | { kind: 'click-failed' };

/**
 * #1835 (Sam, Nov 20): the readback is the LAST step before the click. Readiness and the human-reflex pause come first, so a choice
 * that changes while the person "thinks" is still caught; a refusal dispatches no click.
 */
export async function coldStartPress(io: ColdStartPressIo): Promise<ColdStartPressOutcome> {
    if (!(await io.ready().catch(() => false))) return { kind: 'not-ready' };
    await io.reflex();
    try {
        await io.confirmConsent();
    } catch (error) {
        return { kind: 'consent-unproven', reason: consentRefusalReason(error) };
    }
    return (await io.click().catch(() => false)) ? { kind: 'pressed' } : { kind: 'click-failed' };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Nightly audit Dec 23 (#11): the cold and loading states never offer a false Start or a false "ready".
// ---------------------------------------------------------------------------------------------------------------------------

/** One control's state in a single page read. */
export type ControlState = 'absent' | 'disabled' | 'enabled';
/**
 * ONE atomic page read (`micControlsInPage`): the root `data-model-status`, the two capture controls and the mic card's status
 * line. null: the read failed. `micStatus` is '' when the card shows no status line (no claim at all).
 */
export type MicControlsRead = { status: string | null; start: ControlState; download: ControlState; micStatus: string; sttReady?: string | null } | null;
/** The status line's ready claim (MicCard.tsx: "Mic ready on this device"; no other state's line contains "ready"). */
const READY_CLAIM = /ready/i;

/**
 * Runs IN THE PAGE (passed as is to `page.evaluate` / `waitForFunction`; it uses nothing outside itself): the model status, both
 * capture controls and the status line, read in one task so a control is never paired with another moment's status.
 */
export function micControlsInPage(): { status: string | null; start: ControlState; download: ControlState; micStatus: string; sttReady: string | null } {
    const state = (id: string): ControlState => {
        const el = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
        if (!el) return 'absent';
        return el.disabled || el.getAttribute('aria-disabled') === 'true' ? 'disabled' : 'enabled';
    };
    return {
        status: document.documentElement.getAttribute('data-model-status'),
        start: state('mic-start'), download: state('mic-download'),
        micStatus: (document.querySelector('[data-testid="mic-status"]')?.textContent ?? '').trim(),
        sttReady: document.documentElement.getAttribute('data-stt-ready'),
    };
}

/**
 * J5.a "cold Start is pending" (was a hard-coded PASS): on the cold, model-not-on-device page the person's ONE action is the
 * enabled `mic-download`; `mic-start` is absent or disabled; and the status line does not claim the mic is ready. Anything else
 * FAILs (#11 false ready); an unreadable page HOLDs.
 */
export function coldPendingVerdict(r: MicControlsRead): Verdict {
    if (r === null) return { status: 'HOLD', detail: 'the cold page could not be read, so its controls are unproven' };
    if (r.status !== 'download-required') return { status: 'FAIL', detail: `the cold page's model status is ${r.status ?? 'unpublished'}, not download-required` };
    if (r.start === 'enabled') return { status: 'FAIL', detail: 'Start is enabled before the model is on this device' };
    if (r.download !== 'enabled') return { status: 'FAIL', detail: `the one-time download is ${r.download}, so the cold page offers the person no action` };
    if (READY_CLAIM.test(r.micStatus)) return { status: 'FAIL', detail: 'the status line claims the mic is ready before the model is on this device' };
    return { status: 'PASS', detail: 'the cold private model waits for the person\'s Download & start, Start is not offered, and nothing claims the mic is ready' };
}

/**
 * J5.a "Start transition observed": at the moment `loading` is seen (read in the same page task), no capture control is enabled and
 * the status line does not claim ready. An enabled control while loading or a ready claim FAILs; a loading state that was never
 * observed HOLDs (cancellation unqualified, as before); an unreadable read HOLDs.
 */
export function loadingControlsVerdict(observed: boolean, r: MicControlsRead): Verdict {
    if (!observed) return { status: 'HOLD', detail: 'the pending Start transition was too brief or could not be observed; cancellation is not qualified' };
    if (r === null || r.status !== 'loading') return { status: 'HOLD', detail: 'the controls were not read in the loading state' };
    if (r.start === 'enabled' || r.download === 'enabled') {
        return { status: 'FAIL', detail: `${r.start === 'enabled' ? 'Start' : 'Download & start'} stayed enabled while the model was loading (a second press could start a take on an unready engine)` };
    }
    if (READY_CLAIM.test(r.micStatus)) return { status: 'FAIL', detail: 'the status line claimed the mic was ready while the model was loading' };
    return { status: 'PASS', detail: 'the user-triggered Start left the cold waiting state before navigation; while loading, no capture control was enabled and nothing claimed ready' };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Nightly audit Dec 23, round 2 (PM: "J5.a 'ready' after leave is not cancellation proof: old intent/lease retired, no active
// mic/recording or save; cache ready can be legitimate").
// ---------------------------------------------------------------------------------------------------------------------------

/** The runtime FSM states (SpeechRuntimeController RuntimeState, published as the root `data-runtime-state`) in which a Start is
 * still pending, recording or finishing: the abandoned Start's intent is still alive. Every other published state is at rest. */
const START_INTENT_ALIVE = new Set(['INITIATING', 'ENGINE_INITIALIZING', 'RECORDING', 'STOPPING']);
const RUNTIME_AT_REST = new Set(['IDLE', 'DOWNLOAD_REQUIRED', 'READY', 'FAILED', 'FAILED_VISIBLE', 'TERMINATED']);

/**
 * Runs IN THE PAGE (passed as is to `page.evaluate`; it uses nothing outside itself): the root's runtime state and saved-take
 * identity after the leave, in one task. No wait.
 */
export function leaveStateInPage(): { runtimeState: string | null; persistedId: string | null } {
    const root = document.documentElement;
    return { runtimeState: root.getAttribute('data-runtime-state'), persistedId: root.getAttribute('data-session-persisted-id') };
}

/**
 * Everything the leg already read after the leave, taken together. Null fields are reads that failed or never happened.
 * - `settledStatus`: the root model status the abandoned Start settled on (any value but `loading`; null = never settled);
 * - `leave`: `leaveStateInPage` (null = unreadable); `persistedIdBefore`: the root saved-take identity read before the cold Start;
 * - `recorderVisible`, `liveTracks`, `lateAcquisition`: the existing microphone evidence (`readMicEvidence`, recorder-stop count);
 * - `sessionsUnchanged`: the account's session ids after the leave equal those before the cold Start (service-role read);
 * - `leases`: the owner's recording-lease rows read once by the service role (`lease_id` only, in memory; null = unreadable);
 *   `abandonedLeaseIds`: the lease ids the abandoned Start sent to `acquire_recording_lease` before the leave (HarnessParityTap).
 */
export interface CancellationEvidence {
    settledStatus: string | null;
    leave: { runtimeState: string | null; persistedId: string | null } | null;
    persistedIdBefore: string | null;
    recorderVisible: boolean;
    liveTracks: number;
    lateAcquisition: boolean;
    sessionsUnchanged: boolean | null;
    leases: ReadonlyArray<{ lease_id?: unknown }> | null;
    abandonedLeaseIds: readonly string[];
}

/**
 * J5.a "abandoned Start settles after leaving" (was: PASS on any status but `loading`, `ready` included). A settled status is no
 * longer the proof; the abandoned attempt is cancelled only when ALL hold, each from a read the leg already makes:
 *   1. its Start intent and lease are retired: the runtime is at rest (not pending, recording or finishing) and the owner holds
 *      no recording lease (above all not the one the abandoned Start acquired);
 *   2. no microphone track is live and none was acquired after the leave;
 *   3. nothing records: no recorder control, runtime not RECORDING;
 *   4. nothing was saved for it: the account's session ids are unchanged and the page bound no new saved-take identity (a
 *      cleared identity, the start-of-take `removeAttribute`, is not a save).
 * A `ready` model status after the leave is allowed (a cached model can legitimately finish loading) and proves nothing by itself.
 * Any live intent, lease, track, recording or save FAILs; a read that failed or a status that never settled HOLDs.
 */
export function abandonedStartCancelledVerdict(e: CancellationEvidence): Verdict {
    if (e.settledStatus === null) return { status: 'HOLD', detail: 'the operation did not reach a readable terminal state; delayed Start remains unproven' };
    const abandoned = new Set(e.abandonedLeaseIds.map((id) => id.toLowerCase()));
    const abandonedHeld = (e.leases ?? []).some((r) => typeof r?.lease_id === 'string' && abandoned.has(r.lease_id.toLowerCase()));
    const runtime = e.leave?.runtimeState ?? null;
    if (e.liveTracks > 0 || e.lateAcquisition) return { status: 'FAIL', detail: 'a microphone track stayed live or was acquired after leaving the pending Start' };
    if (e.recorderVisible || runtime === 'RECORDING') return { status: 'FAIL', detail: 'the abandoned Start is recording after the leave' };
    if (runtime !== null && START_INTENT_ALIVE.has(runtime)) return { status: 'FAIL', detail: `the abandoned Start's intent is still alive after the leave (runtime ${runtime})` };
    if (e.sessionsUnchanged === false || (e.leave !== null && e.leave.persistedId !== null && e.leave.persistedId !== e.persistedIdBefore)) {
        return { status: 'FAIL', detail: 'a session was saved or bound for the abandoned Start' };
    }
    if (e.leases !== null && (abandonedHeld || e.leases.length > 0)) {
        return { status: 'FAIL', detail: abandonedHeld ? 'the abandoned Start\'s recording lease is still held after the leave'
            : 'a recording lease is held after the leave with no Start pressed' };
    }
    if (e.leave === null || runtime === null || !RUNTIME_AT_REST.has(runtime)) {
        return { status: 'HOLD', detail: 'the runtime state after the leave was unreadable or unknown, so the Start intent is unproven' };
    }
    if (e.leases === null) return { status: 'HOLD', detail: 'the owner\'s recording lease could not be read, so the abandoned Start\'s lease is unproven' };
    if (e.sessionsUnchanged === null) return { status: 'HOLD', detail: 'the account\'s sessions could not be read after the leave' };
    return { status: 'PASS', detail: `the abandoned Start is cancelled: runtime at rest, no lease held, no live track or recording, nothing saved (model status ${e.settledStatus}${e.settledStatus === 'ready' ? ', a cached model; not proof by itself' : ''})` };
}
