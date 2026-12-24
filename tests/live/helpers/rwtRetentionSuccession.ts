/**
 * J1.b (PO 2026-12-20, D2 with conditions; Sam's gate review): the test VALIDATES the newest-only retention design.
 *
 * Retention is newest-one per account and converges at a completed save: the repeat take C's save retires the save
 * take B's transcript. The required row `retention expired the earlier take as designed` proves exactly that order:
 *   - B is present on an owner-bound read taken after B's own save and BEFORE C's save request began;
 *   - C's save is acknowledged by its own successful `complete_session_v2` response, whose session id independently
 *     equals the id the page persisted for C;
 *   - B is expired (transcript NULL, state `expired`) on the FIRST owner-bound read after that acknowledgement.
 * Deletion observed before C's save began is FAIL (it would lose a take the user still has); B still retained after the
 * acknowledged successor save is FAIL. Anything unreadable, unconfirmed, mismatched or out of order is HOLD. The test never
 * claims continuous presence between sampled reads, and never infers server order from the page clock alone.
 *
 * Also here: the `coaching differs between takes` precondition that the repeat really changed the coached behaviour
 * (scripted filler-free repeat audio), judged on saved counts and booleans only. Pure: no Playwright in the verdicts.
 */
import type { Page, Request, Response } from '@playwright/test';
import { classifySavedCoaching } from './coachingExternal';
import { classifyTarget, type SavedRead } from './rwtLateCoaching';

export const RETENTION_ROW = 'retention expired the earlier take as designed';
export const COMPLETION_RPC_PATH = '/rest/v1/rpc/complete_session_v2';

/**
 * One owner-bound read of B, reduced to its retention class and a test-clock time chosen conservatively by the caller: the
 * time the read RESOLVED for a `before` read (it surely happened by then), the time it STARTED for an `after` read.
 */
export type RetentionObservation =
    | { at: number; kind: 'present' | 'expired' | 'inconsistent' | 'identity-contradiction' }
    /** Sam's D2 review: marked expired, yet the owner can still read its transcript (inputs) and/or its saved coaching. */
    | { at: number; kind: 'expired-with-residue'; residue: 'inputs' | 'coaching' | 'inputs-and-coaching' }
    | { at: number; kind: 'unreadable' };

export function observeRetention(read: SavedRead, expected: { sessionId: string; uid: string }, at: number): RetentionObservation {
    if (!read.ok) return { at, kind: 'unreadable' };
    const r = read.row;
    if (r.id === expected.sessionId && r.user_id === expected.uid && r.transcript_state === 'expired') {
        const inputs = typeof r.transcript === 'string' ? r.transcript.trim() !== '' : r.transcript !== null && r.transcript !== undefined;
        const coaching = classifySavedCoaching(r.ai_suggestions ?? null).state !== 'absent';
        if (inputs || coaching) return { at, kind: 'expired-with-residue', residue: inputs && coaching ? 'inputs-and-coaching' : inputs ? 'inputs' : 'coaching' };
    }
    const c = classifyTarget(read.row, expected);
    if (c.kind === 'available') return { at, kind: 'present' };
    if (c.kind === 'expired') return { at, kind: 'expired' };
    if (c.kind === 'identity-contradiction') return { at, kind: 'identity-contradiction' };
    return { at, kind: 'inconsistent' };
}

/** A completion POST the page sent, with its own response. Content-free: the session id the BODY named, status and times. */
export interface CompletionExchange { sessionId: string | null; requestedAt: number; respondedAt: number | null; httpStatus: number | null }

export interface RetentionSuccessionInput {
    predecessorId: string | null;
    /** The successor's id as the page persisted it (`data-session-persisted-id` after C's save). */
    persistedSuccessorId: string | null;
    /** B's read inside C's recording window; null when none resolved in the window. */
    before: RetentionObservation | null;
    /** Every completion POST observed from B's save onward (B's own included; it is excluded by id). */
    completions: readonly CompletionExchange[];
    /** The first B read that STARTED after the acknowledgement was observed; null when none. */
    after: RetentionObservation | null;
}

export type RetentionVerdict = { verdict: 'PASS' | 'FAIL' | 'HOLD'; reason: string; evidence: Record<string, string | number | boolean | null> };

const ok2xx = (s: number | null): boolean => s !== null && s >= 200 && s < 300;

export function retentionSuccessionVerdict(i: RetentionSuccessionInput): RetentionVerdict {
    const successor = i.persistedSuccessorId;
    const own = i.completions.filter((c) => successor !== null && c.sessionId === successor);
    const firstRequest = own.length ? Math.min(...own.map((c) => c.requestedAt)) : null;
    const acked = own.filter((c) => ok2xx(c.httpStatus) && c.respondedAt !== null).sort((a, b) => a.respondedAt! - b.respondedAt!)[0] ?? null;
    const evidence = {
        before: i.before?.kind ?? null, after: i.after?.kind ?? null, successorSavePosts: own.length,
        residue: i.after?.kind === 'expired-with-residue' ? i.after.residue : i.before?.kind === 'expired-with-residue' ? i.before.residue : null,
        successorAcknowledged: acked !== null, beforePrecedesSuccessorSave: i.before && firstRequest !== null ? i.before.at < firstRequest : null,
        afterFollowsAck: i.after && acked ? i.after.at > acked.respondedAt! : null,
        // Sam (6cd2a664): these are THIS witness's own bound reads. Other readers (the passive coaching collector) may read the
        // same row in between, so no claim is made that `after` is the first server read of all.
        readOrder: 'retention-witness-own-reads' as const,
    };
    const v = (verdict: RetentionVerdict['verdict'], reason: string): RetentionVerdict => ({ verdict, reason, evidence });
    if (!i.predecessorId || !successor) return v('HOLD', 'takes-not-identified');
    if (successor === i.predecessorId) return v('HOLD', 'successor-is-predecessor');
    // Before: bound, and resolved before C's save request began. Only then can an observed absence be called early.
    if (!i.before || i.before.kind === 'unreadable') return v('HOLD', 'before-unreadable');
    if (i.before.kind === 'identity-contradiction') return v('HOLD', 'before-identity-mismatch');
    if (firstRequest !== null && !(i.before.at < firstRequest)) return v('HOLD', 'before-not-before-successor-save');
    // Sam (6cd2a664): early deletion is a FAIL only on COMPLETE known save order: C's own save request observed, and the
    // before read resolved ahead of it. With no observed save request the order is unknown, so an expired read HOLDs.
    if (i.before.kind === 'expired' || i.before.kind === 'expired-with-residue') {
        return firstRequest === null ? v('HOLD', 'save-order-unknown') : v('FAIL', 'deleted-before-successor-save');
    }
    if (i.before.kind !== 'present') return v('HOLD', 'before-inconsistent');
    // Acknowledgement: C's own successful completion response, the same id the page persisted.
    if (!acked) return v('HOLD', own.length ? 'successor-save-unconfirmed' : 'successor-save-not-observed');
    // After: the first bound read started after the acknowledgement.
    if (!i.after || i.after.kind === 'unreadable') return v('HOLD', 'after-unreadable');
    if (i.after.kind === 'identity-contradiction') return v('HOLD', 'after-identity-mismatch');
    if (!(i.after.at > acked.respondedAt!)) return v('HOLD', 'after-not-after-ack');
    if (i.after.kind === 'present') return v('FAIL', 'retained-after-successor-save');
    if (i.after.kind === 'expired-with-residue') return v('FAIL', 'residue-after-expiry');
    if (i.after.kind === 'expired') return v('PASS', 'retained-then-expired-at-successor-save');
    return v('HOLD', 'after-inconsistent');
}

/** Observe completion POSTs and their responses on one page, from arm() on. Bodies stay in memory only for the id. */
export function observeCompletions(page: Pick<Page, 'on' | 'off'>, now: () => number = Date.now): {
    exchanges: () => CompletionExchange[]; dispose: () => void;
} {
    const log = new Map<Request, CompletionExchange>();
    const isCompletion = (r: Request) => r.method() === 'POST' && new URL(r.url()).pathname === COMPLETION_RPC_PATH;
    const onRequest = (r: Request) => {
        if (!isCompletion(r)) return;
        let sessionId: string | null = null;
        try {
            const body: unknown = JSON.parse(r.postData() ?? '');
            const id = body && typeof body === 'object' ? (body as { p_session_id?: unknown }).p_session_id : undefined;
            sessionId = typeof id === 'string' ? id : null;
        } catch { sessionId = null; }
        log.set(r, { sessionId, requestedAt: now(), respondedAt: null, httpStatus: null });
    };
    const onResponse = (res: Response) => {
        const entry = log.get(res.request());
        if (entry && entry.respondedAt === null) { entry.respondedAt = now(); entry.httpStatus = res.status(); }
    };
    page.on('request', onRequest);
    page.on('response', onResponse);
    return {
        exchanges: () => [...log.values()].map((e) => ({ ...e })),
        dispose: () => { page.off('request', onRequest); page.off('response', onResponse); },
    };
}

// The product's coachable tier (fillerWordUtils.isCoachableFillerKey; the J1 spec's COACHABLE_KEYS): um + uh + ah + "you know" (PO 2026-12-23).
const COACHABLE = ['um', 'uh', 'ah', 'you_know'] as const;
/** The saved coachable filler total from a session's saved `filler_counts` ({ key: count }); null when unreadable. */
export function coachableFillerTotal(fillerCounts: unknown): number | null {
    if (!fillerCounts || typeof fillerCounts !== 'object' || Array.isArray(fillerCounts)) return null;
    const counts = fillerCounts as Record<string, unknown>;
    let total = 0;
    for (const key of COACHABLE) {
        const value = counts[key] ?? 0;
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
        total += value;
    }
    return total;
}

/** Whether a coaching pair names filler words: a boolean, the text never leaves memory. */
export function coachingNamesFillers(pair: { well: string; next: string } | null): boolean | null {
    if (!pair) return null;
    return /\b(filler|fillers|um+s?|uhs?|ahs?|you know)\b/i.test(`${pair.well}\n${pair.next}`);
}

/**
 * The repeat really changed the coached behaviour (PO condition 2; Sam): the repeat's audio is proven to be the pinned
 * filler-free fixture, the first take's own coaching names fillers, and the saved coachable filler total DROPPED.
 * Anything unproven is HOLD, never PASS: different pairs over unchanged behaviour prove nothing.
 */
export function scriptedChangeVerdict(i: {
    repeatAudio: 'fixture' | 'device' | 'mixed' | 'none' | 'unknown';
    firstNamesFillers: boolean | null; firstCoachable: number | null; repeatCoachable: number | null;
}): { verdict: 'PASS' | 'HOLD'; reason: string } {
    // Literal codes, one per non-fixture source (the nightly hold-code reader publishes only reviewed literals).
    const NOT_FIXTURE = { device: 'repeat-audio-device', mixed: 'repeat-audio-mixed', none: 'repeat-audio-none', unknown: 'repeat-audio-unknown' } as const;
    if (i.repeatAudio !== 'fixture') return { verdict: 'HOLD', reason: NOT_FIXTURE[i.repeatAudio] };
    if (i.firstCoachable === null || i.repeatCoachable === null) return { verdict: 'HOLD', reason: 'filler-totals-unread' };
    if (!(i.repeatCoachable < i.firstCoachable)) return { verdict: 'HOLD', reason: 'behaviour-not-changed' };
    if (i.firstNamesFillers !== true) return { verdict: 'HOLD', reason: 'first-coaching-not-on-fillers' };
    return { verdict: 'PASS', reason: 'scripted-change-proven' };
}

/** One saved take's pace evidence, read owner-bound by id and user: the saved wpm and the saved next action's code. */
export interface SavedPace { id: string; wpm: number | null; actionCode: string | null }
type AudioSource = 'fixture' | 'device' | 'mixed' | 'none' | 'unknown';

/**
 * J1.b pace proof (PO 2026-12-22, replaces the scripted filler change): the user acted on pace coaching and improved.
 * B (the save take) heard the pinned fast fixture and saved a pace above 150 wpm with SLOW_DOWN; C (the repeat) heard the
 * pinned slower fixture and saved 130–150 wpm with MAINTAIN; both coaching pairs are bound to their own takes and differ.
 * Direction matters: an in-band baseline followed by a fast repeat (the user got worse) never PASSes (`baseline-not-fast`).
 * A saved action that contradicts its own saved pace is a product FAIL; anything unproven is HOLD, never PASS.
 */
export function paceChangeVerdict(i: {
    baselineAudio: AudioSource; repeatAudio: AudioSource;
    baseline: SavedPace | null; repeat: SavedPace | null;
    baselinePair: { well: string; next: string } | null; repeatPair: { well: string; next: string } | null;
    /** PO 2026-12-22: C's saved transcript ends with its clip's own last words (the whole clip was heard); null = unread. */
    repeatEndingSaved: boolean | null;
}): { verdict: 'PASS' | 'FAIL' | 'HOLD'; reason: string } {
    const hold = (reason: string) => ({ verdict: 'HOLD' as const, reason });
    const fail = (reason: string) => ({ verdict: 'FAIL' as const, reason });
    // Literal codes only (one per source and side), so a reviewed reader can publish them.
    const BASELINE_AUDIO = { device: 'baseline-audio-device', mixed: 'baseline-audio-mixed', none: 'baseline-audio-none', unknown: 'baseline-audio-unknown' } as const;
    const REPEAT_AUDIO = { device: 'repeat-audio-device', mixed: 'repeat-audio-mixed', none: 'repeat-audio-none', unknown: 'repeat-audio-unknown' } as const;
    if (!i.baseline || !i.repeat) return hold(!i.baseline ? 'baseline-unread' : 'repeat-unread');
    if (i.baseline.id === i.repeat.id) return hold('takes-not-distinct');
    if (i.baselineAudio !== 'fixture') return hold(BASELINE_AUDIO[i.baselineAudio]);
    if (i.repeatAudio !== 'fixture') return hold(REPEAT_AUDIO[i.repeatAudio]);
    const measured = (w: number | null): w is number => typeof w === 'number' && Number.isFinite(w) && w > 0;
    if (!measured(i.baseline.wpm) || !measured(i.repeat.wpm)) return hold('pace-unread');
    const actionFor = (wpm: number) => (wpm > 150 ? 'SLOW_DOWN' : wpm < 130 ? 'SPEED_UP' : 'MAINTAIN');
    // The product's own rule (pacePracticeFor): a saved action other than the one its saved pace calls for is a defect.
    // RECORD_BASELINE (too little reliable speech) and an unread action are not contradictions: HOLD.
    for (const [side, take] of [['baseline', i.baseline], ['repeat', i.repeat]] as const) {
        if (take.actionCode === null || take.actionCode === 'RECORD_BASELINE') return hold(`${side}-action-not-pace-scored`);
        if (take.actionCode !== actionFor(take.wpm as number)) return fail(`${side}-action-contradicts-pace`);
    }
    if (i.repeatEndingSaved !== true) return hold(i.repeatEndingSaved === null ? 'repeat-ending-unread' : 'repeat-ending-not-saved');
    if (!(i.baseline.wpm > 150)) return hold('baseline-not-fast');
    if (i.repeat.wpm < 130 || i.repeat.wpm > 150) return hold('repeat-not-in-band');
    if (!i.baselinePair || !i.repeatPair) return hold('pairs-unbound');
    const same = (a: string, b: string) => a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');
    if (same(i.baselinePair.well, i.repeatPair.well) && same(i.baselinePair.next, i.repeatPair.next)) return hold('pairs-identical');
    return { verdict: 'PASS', reason: 'pace-change-proven' };
}

/**
 * PO 2026-12-22: whether a saved transcript ends with the clip's own last words, i.e. the whole pinned clip was heard and saved.
 * Words only (case and punctuation ignored); the last `n` fixture words must be the last words saved, allowing up to `slack`
 * trailing recognised words after them. A boolean only: the transcript text never leaves memory.
 */
export function savedEndingHeard(transcript: string | null, spokenText: string, n = 3, slack = 2): boolean | null {
    if (typeof transcript !== 'string') return null;
    const words = (t: string) => t.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const end = words(spokenText).slice(-n);
    const saved = words(transcript);
    if (end.length < n) return null;
    for (let at = Math.max(0, saved.length - n - slack); at + n <= saved.length; at += 1) {
        if (end.every((w, k) => saved[at + k] === w)) return true;
    }
    return false;
}
