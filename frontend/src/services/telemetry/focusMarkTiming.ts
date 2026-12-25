/**
 * Why a Focus Point turned green when it did, or did not (PO 2026-12-25). Content-free: a point's position, counts and milliseconds,
 * never its text, the speaker's words, or an id. `focus_mark_timing`: one event per point that turned green while recording.
 * `focus_take_timing`: one event per take, when recording ends or the page leaves it, also when nothing turned green, so slow takes are not missing from the
 * data. Both go through the same consent and allowlist as every other event; the marks also stay on the page for the nightly to read.
 *
 * What the times mean: `textAtMs` is the last change of the text the check read, NOT the moment the point's own last word arrived.
 * `committedAtMs` is when React put the mark on the page, NOT when the screen painted it.
 */
import { safeEmit } from './safeEmit';

export interface FocusMark { point: number; textAtMs: number; askedAtMs: number; answeredAtMs: number; committedAtMs: number }
declare global { interface Window { __FOCUS_MARK_TIMING__?: FocusMark[] } }

const HOUR_MS = 3_600_000;
const span = (from: number, to: number): number => Math.min(HOUR_MS, Math.max(0, Math.round(to - from)));
/** How long something still running has run; 0 when nothing is. */
const running = (since: number | null | undefined): number => (since ? span(since, Date.now()) : 0);
const count = (n: number | undefined): number => Math.min(100_000, Math.max(0, Math.round(n ?? 0)));

/** The take's completed live speech passes so far: a mark waits for the pass that brings its words. */
function speechNumbers() {
    const speech = window.__PRIVATE_FOCUS_DETECT__;
    return {
        speech_passes: count(speech?.mainPasses),
        speech_pass_last_ms: span(0, speech?.mainLastMs ?? 0),
        speech_pass_max_ms: span(0, speech?.mainMaxMs ?? 0),
        extra_passes: count(speech?.runs),
        extra_pass_max_ms: span(0, speech?.extraMaxMs ?? 0),
    };
}

/** A new take starts with no marks. */
export function resetFocusMarks(): void { window.__FOCUS_MARK_TIMING__ = []; }

export function recordFocusMark(mark: FocusMark): void {
    (window.__FOCUS_MARK_TIMING__ ??= []).push(mark);
    safeEmit('focus_mark_timing', {
        point_position: mark.point,
        text_to_ask_ms: span(mark.textAtMs, mark.askedAtMs),
        ask_to_answer_ms: span(mark.askedAtMs, mark.answeredAtMs),
        answer_to_commit_ms: span(mark.answeredAtMs, mark.committedAtMs),
        ...speechNumbers(),
    }, 'HIGH');
}

/** `stopped`: the recording ended. `abandoned`: the page went away, or its live checks stopped, while still recording. */
export type FocusTakeEnd = 'stopped' | 'abandoned';

/** Reads every number now and returns the send, so a send that has to wait still reports the take as it was at its end. */
export function measureFocusTake(take: { ended: FocusTakeEnd; points: number; green: number; checks: { done: number; maxMs: number; startedAtMs: number | null } }): () => void {
    const numbers = {
        ended: take.ended,
        points_total: Math.min(100, count(take.points)),
        points_green: Math.min(100, count(take.green)),
        meaning_checks: count(take.checks.done),
        meaning_check_max_ms: span(0, take.checks.maxMs),
        meaning_check_unfinished_ms: running(take.checks.startedAtMs),
        ...speechNumbers(),
        speech_pass_unfinished_ms: running(window.__PRIVATE_FOCUS_DETECT__?.mainRunningSinceMs),
    };
    return () => { safeEmit('focus_take_timing', numbers, 'HIGH'); };
}
