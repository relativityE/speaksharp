// #1472 — ONE filler-evidence truth for every surface: the live Session review, the saved/reloaded review, analysis
// copy, PDF, Analytics, client Progress and the session score. An empty filler map alone never proves a zero (PM 5682359616).
//
// The inputs are facts every completed session already carries: the validated filler counts and the word count
// (`filler_counts`, `total_words` — persisted by `complete_session_v2`). A completed count writes every counted word, zeros
// included (`countFillerWords`); a count that never ran leaves them out. That is what separates "0 detected" from "not
// measured", with no extra saved field. This module is the only place that turns them into what a surface may say. It never
// recounts a transcript.
import { COUNTED_FILLER_KEYS, readPersistedFillerCounts, type PersistedFillerCounts } from './fillerCounts';

/**
 * What a surface may claim about fillers.
 *
 *   observed      — at least one filler was counted. Truthful even when the word count says no speech (a live detector
 *                   snapshot is observed evidence; inconsistent inputs never erase a positive count).
 *   zero_detected — the count ran over transcribed words and found none: an explicit 0 for every counted word. It is a
 *                   best-effort zero (the recognizer can drop an "um"), so it is worded "0 detected (best effort)", never
 *                   "no fillers" or "clean delivery". It is a real value: the score, the review and Progress all use 0.
 *   unobservable  — nothing shows the count ran over these words. Never a zero and never scored.
 *   no_speech     — nothing was transcribed. Distinct from unobservable.
 *   unavailable   — no valid filler map, or (for a zero) no valid word count. Withheld; never a zero.
 */
export type FillerEvidence =
    | { kind: 'observed'; total: number; counts: PersistedFillerCounts }
    | { kind: 'zero_detected'; counts: PersistedFillerCounts }
    | { kind: 'unobservable' }
    | { kind: 'no_speech' }
    | { kind: 'unavailable' };

export type FillerEvidenceKind = FillerEvidence['kind'];

/** A word count is authority only as a finite, non-negative integer. */
export function validWordCount(input: unknown): number | null {
    return typeof input === 'number' && Number.isInteger(input) && input >= 0 ? input : null;
}

/**
 * Did a filler count really run? True only when every counted word (um, uh, ah, "you know") carries its own valid number.
 * Reads the saved flat map (`{ um: 0 }`) and the live nested one (`{ 'You Know': { count: 0 } }`).
 */
export function fillerCountRan(counts: unknown): boolean {
    if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) return false;
    const counted = new Set(Object.entries(counts as Record<string, unknown>).filter(([, entry]) => {
        const value = typeof entry === 'number' ? entry : (entry as { count?: unknown } | null)?.count;
        return typeof value === 'number' && Number.isInteger(value) && value >= 0;
    }).map(([key]) => key.toLowerCase().replace(/\s+/g, '_')));
    return COUNTED_FILLER_KEYS.every((key) => counted.has(key));
}

/** The one wording for a best-effort zero. */
export const ZERO_FILLERS_COPY = '0 detected (best effort)';

/**
 * THE RULE, shared by the in-memory review and every persisted surface (a test pins their parity).
 * `available` = the filler map is valid; `total` = its validated sum; `words` = the word count, or null when unknown;
 * `countRan` = `fillerCountRan` of the same map.
 */
export function fillerEvidenceKind(input: { available: boolean; total: number; words: number | null; countRan: boolean }): FillerEvidenceKind {
    if (!input.available) return 'unavailable';
    if (input.total > 0) return 'observed';
    const words = validWordCount(input.words);
    if (words === null) return 'unavailable';
    if (words === 0) return 'no_speech';
    return input.countRan ? 'zero_detected' : 'unobservable';
}

/**
 * #38 (PO 2026-12-23) — a saved session's filler evidence for every RATE: only the counted words (um, uh, ah, you know),
 * so Progress, Session improvement and a repeat comparison agree with the review. The whole map is validated first (one
 * unknown key or malformed count refuses it), then only `COUNTED_FILLER_KEYS` are summed. A take with only discourse
 * markers ("so", "like") is a zero when the counted words carry their own zeros, and unobservable when they are absent.
 */
export function countedFillerEvidence(session: { filler_counts?: unknown; total_words?: unknown }): FillerEvidence {
    const counts = readPersistedFillerCounts(session.filler_counts);
    const total = counts === null ? 0 : COUNTED_FILLER_KEYS.reduce<number>((sum, key) => sum + (counts[key] ?? 0), 0);
    const kind = fillerEvidenceKind({ available: counts !== null, total, words: validWordCount(session.total_words), countRan: fillerCountRan(counts) });
    if (kind === 'observed') return { kind, total, counts: counts as PersistedFillerCounts };
    return kind === 'zero_detected' ? { kind, counts: counts as PersistedFillerCounts } : { kind };
}

/** Whether a surface may show a filler COUNT for this evidence: observed, or a best-effort zero. */
export function fillerCountClaimable(kind: FillerEvidenceKind): boolean {
    return kind === 'observed' || kind === 'zero_detected';
}

/**
 * The filler total a metric may use: a number ONLY for observed evidence or a best-effort zero. Unobservable,
 * no-speech and unavailable sessions contribute nothing — never a fabricated, flattering 0.
 */
export function measuredFillerTotal(evidence: FillerEvidence): number | null {
    if (evidence.kind === 'observed') return evidence.total;
    if (evidence.kind === 'zero_detected') return 0;
    return null;
}
