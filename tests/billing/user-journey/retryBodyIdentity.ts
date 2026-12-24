/**
 * J5.c C1 (nightly audit Dec 23, #8/#36): the late Retry Save sends the SAME completion the lost save carried, and the saved row
 * keeps exactly those metrics. The lost bodies are the ones the route aborted; the accepted body is the one the server answered.
 * Compared fields are the immutable metrics of the take (storage.ts complete_session_v2: p_total_words, p_wpm, p_final_duration,
 * p_filler_counts) plus the transcript. Nothing here is recorded: the result names fields only.
 */
export type CompletionBody = Record<string, unknown>;
export interface SavedMetrics { total_words: unknown; wpm: unknown; duration: unknown; filler_counts: unknown; transcript: unknown }

export const RETRY_BODY_FIELDS = Object.freeze(['p_total_words', 'p_wpm', 'p_final_duration', 'p_filler_counts', 'p_final_transcript'] as const);

/** Key-order-free equality for the JSON values a completion body carries. */
export function sameJson(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a as object).sort(), kb = Object.keys(b as object).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * `unread`: a body or the row could not be read (the caller holds, never passes). `differs`: the fields that changed, either
 * between a lost body and the accepted one, or between the accepted body and the saved row. The saved duration may be the
 * body's duration rounded to whole seconds (the column's own rounding); every other field must be identical.
 */
export function retryBodyIdentity(o: { lost: readonly CompletionBody[]; accepted: CompletionBody | null; saved: SavedMetrics | null }):
    { result: 'identical' } | { result: 'unread' } | { result: 'differs'; fields: string[] } {
    if (o.lost.length === 0 || o.accepted === null || o.saved === null) return { result: 'unread' };
    const differs = new Set<string>();
    for (const body of o.lost) for (const f of RETRY_BODY_FIELDS) if (!sameJson(body[f] ?? null, o.accepted[f] ?? null)) differs.add(f);
    const a = o.accepted;
    if (!sameJson(o.saved.total_words, a.p_total_words ?? null)) differs.add('saved.total_words');
    if (!sameJson(o.saved.wpm, a.p_wpm ?? null)) differs.add('saved.wpm');
    const d = a.p_final_duration;
    if (!(o.saved.duration === d || (typeof d === 'number' && o.saved.duration === Math.round(d)))) differs.add('saved.duration');
    if (!sameJson(o.saved.filler_counts, a.p_filler_counts ?? null)) differs.add('saved.filler_counts');
    if (!sameJson(o.saved.transcript, a.p_final_transcript ?? null)) differs.add('saved.transcript');
    return differs.size === 0 ? { result: 'identical' } : { result: 'differs', fields: [...differs].sort() };
}
