/**
 * #1259 — journey events for the recording lifecycle (F01, F16).
 *
 * WHAT PRODUCTION ALREADY PROVES, AND WHAT IT CANNOT. PostHog holds the PO's session: the model
 * reported ready at 12:33:39 and `session_started` arrived at 12:35:32 — 113 seconds later, and 126
 * seconds on the second run. So the GAP is already observable. What is not observable is the user:
 * `session_started` is pushed only after `startRecording()` RESOLVES, so a click that was refused
 * emits nothing at all, and a click that was never made looks identical to one that was swallowed.
 *
 * `handleStartStop` has four paths that return before recording begins, and today every one of them
 * is silent to analytics:
 *
 *   - `isProcessingRef.current` — a second click while the first is in flight. Returns with no log.
 *   - `isTranscriptFinalizing`  — the anti-stray-recording gate. Logs a warning, emits nothing.
 *   - `usageLimit.can_start`    — trial exhausted.
 *   - `isLockHeldByOther`       — another tab owns the session.
 *
 * F01 asks us to separate four outcomes, and each needs the intent, not the success:
 *
 *   one click -> preparation -> recording     : one intent, accepted, long ms_to_recording
 *   one click -> readiness -> silent wait     : one intent, accepted, no RECORDING transition follows
 *   two clicks required                       : two intents, the first NOT accepted, with its reason
 *   two clicks -> two starts                  : two intents accepted, attempt_seq 1 and 2
 *
 * The envelope supplies `journey_id`, `attempt_id` and `attempt_seq`, so these events carry no
 * identity of their own.
 */
import { safeEmit } from './safeEmit';

/** Why an intent did not become a recording. `accepted` is the only outcome that starts one. */
export type IntentOutcome =
    | 'accepted'
    | 'suppressed_in_flight'
    | 'suppressed_finalizing'
    | 'blocked_usage_limit'
    | 'blocked_stale_client'
    | 'blocked_lock_held'
    | 'blocked_privacy_unread'
    | 'blocked_focus_models'
    | 'failed';

export type IntentKind = 'start' | 'stop';

/** The completion stages, emitted as separate rows. F16 is unanswerable from one total. */
export type LatencyStage =
    // Pre-recording: how long the user waited, and where.
    | 'model_acquisition'
    | 'ready_to_intent'
    | 'intent_to_recording'
    | 'recording_to_stop_intent'
    // #1259 F16 — the completion chain. Production gives ONE number for everything after Stop (about
    // 11 and 14 seconds), and the PO saw a banner for roughly seventeen. Eleven seconds of decode is a
    // model problem, eleven seconds of save is a database problem, and eleven seconds before the
    // review renders is a front-end problem. Each stage reports the interval since the previous one.
    | 'stop_intent'
    | 'recording_terminated'
    | 'final_transcript'
    | 'evaluation_complete'
    | 'session_saved'
    | 'practice_loop_ready'
    | 'review_rendered'
    // Inside `recording_terminated`: where the Stop-to-terminated wait goes on Private Whisper. Emitted
    // beside the chain, never part of it, so the chain's intervals stay a strict sequence.
    | 'stop_finalize_wait'
    | 'stop_finalize_prep'
    | 'stop_finalize_decode';

let readyAt: number | null = null;
let lastIntentAt: number | null = null;

/** Record when the runtime became READY, so an intent can say how long the user waited. */
export function markRuntimeReady(): void { readyAt = Date.now(); }

/** Clear readiness — a torn-down engine's old readiness must not date the next intent. */
export function clearRuntimeReady(): void { readyAt = null; }

function since(mark: number | null): number | null {
    if (mark === null) return null;
    const delta = Date.now() - mark;
    // A negative or absurd delta means the mark is stale, not that the user waited a day. Null is the
    // honest answer; a fabricated duration would be indistinguishable from a real measurement.
    return delta >= 0 && delta <= 86_400_000 ? delta : null;
}

export function emitRecordingIntent(input: {
    kind: IntentKind;
    outcome: IntentOutcome;
    runtimeState: string | null;
    modelReady: boolean;
}): void {
    // #1421 P1 `3979074328` — ONLY THE ACCEPTED START ANCHORS INTENT LATENCY. A suppressed or refused click is
    // still reported below, but it started nothing. Letting it move the mark measured `intent_to_recording`
    // from the second click of a double-click instead of the click that actually began the recording.
    if (input.kind === 'start' && input.outcome === 'accepted') lastIntentAt = Date.now();
    safeEmit('recording_intent', {
        intent_kind: input.kind,
        intent_outcome: input.outcome,
        runtime_state_at_intent: input.runtimeState,
        model_ready: input.modelReady,
        // THE NUMBER THAT MAKES F01 A MEASUREMENT. Production already shows 113s between readiness and
        // the start event; this attaches that wait to the CLICK, so a silent wait and a second click
        // stop looking the same.
        ms_since_ready: since(readyAt),
    }, 'HIGH');
}

/**
 * A runtime state transition. Transitions only — never a poll of unchanged state.
 * #1258 (PO 2026-10-12): a transition into FAILED also names WHICH failure as a closed code (`recordingFailureCode`);
 * `transition_cause` alone was "Error" for every save failure.
 */
export function emitRecordingState(from: string, to: string, cause: string | null, failureCode: string | null = null): void {
    safeEmit('recording_state', {
        from_state: from,
        to_state: to,
        transition_cause: cause,
        ms_since_intent: since(lastIntentAt),
        ...(failureCode ? { failure_code: failureCode } : {}),
    }, 'LOW');
}

/** Milliseconds since the last START intent, or null when there is none or the mark is stale. */
export function msSinceIntent(): number | null { return since(lastIntentAt); }

/** Milliseconds since the runtime last reported READY. */
export function msSinceReady(): number | null { return since(readyAt); }

/** One stage, one row. Never a collapsed total — see LatencyStage. */
export function emitStageLatency(stage: LatencyStage, durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    safeEmit('stage_latency', {
        stage,
        duration_ms: Math.round(durationMs),
    }, 'LOW');
}

/** Test seam. */
export function __resetJourneyEventsForTests(): void {
    readyAt = null;
    lastIntentAt = null;
}
