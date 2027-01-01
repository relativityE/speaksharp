/**
 * Nightly audit Dec 24, M6 (#4/#38/#25/#40; R3 + R6 + R11): a linked repeat's saved page states the practice target that was
 * saved, the original take's own tip, and only evidence-based pace, pauses and fillers. Sam's ruling (Dec 24, Slack): show the
 * actual saved practice target and evidence-based pace, pauses and fillers; no clarity progress, and "like" is not a counted
 * filler. Pure verdict, a self-contained in-page reader, and a self-contained owner-scoped read of the saved attempt. No
 * Playwright import.
 *
 * Product today (v5, frontend/src/components/progress/RepeatOriginSection.tsx:72-150), `repeat-origin`:
 *   `repeat-origin-tip` "Coaching tip from the original session: “<attempt.practised_tip>”" (or "No coaching tip is kept for this
 *   repeat."); `repeat-origin-values` "<target label>: a → b <units> (original session → this repeat)." for a completed attempt;
 *   `repeat-clarity-comparison` "Progress clarity: 70% → 76%" + "This repeat estimate includes detected words like “like.” …"
 *   (legacy clarity as progress, and a discourse word as a detected filler) whenever comparisons exist and the target is not
 *   clear delivery; `repeat-pause-comparison` "Long pauses: x → y per minute"; `repeat-origin-pace` the pace sentence.
 * The saved target and tip are the owner's `progress_recommendation_attempts` row whose `practice_session_id` is this take
 * (resolved lifecycles) and its `progress_recommendations` row (services/progress/loadRepeatOrigin.ts:136-200).
 *
 * Elon's v6b2 (RepeatOriginSection.tsx:82-166): no clarity block; `repeat-origin-target` "Practice target: <label>, …" (:105-107,
 * repeatOutcomeCopy.ts practiceTargetSentence; a legacy clarity target is named with LEGACY_CLEAR_DELIVERY_LABEL and not compared);
 * `repeat-origin-values` (:113-117 "not available", :121-124 "a → b"); and, whenever the comparison is available
 * (loadRepeatOrigin.ts completedRepeatResult), `repeat-delivery-comparisons` (:136-162) with `repeat-pace-comparison` (:140, hidden
 * when pace is the target shown above or a pace sentence shows), `repeat-filler-comparison` (:148, COUNTED_FILLERS_LABEL, hidden
 * when fillers are the target) and `repeat-pause-comparison` (:155); each reads "Not measured in both takes." (or the pause
 * sentence) when either take lacks it. `repeat-origin-pace` (:163-165) is the pace sentence.
 *
 * Wiring: J1.d, on each known take it already reopens after the return; every take that renders `repeat-origin` (J1.b's repeat)
 * is judged. The saved attempt is read from the page with the page's own session (RLS, two or three GETs, no write). 0 s of waiting.
 * Deterministic (HOLDS-BARS.md §3): J1.b's own row requires the available repeat result, and exactly then v5 renders its clarity
 * block and v6b2 its measured comparisons; a run where no shown repeat reached that form HOLDs `no_stored_comparison`.
 */
import { COUNTED_FILLERS_LABEL, LEGACY_CLEAR_DELIVERY_LABEL, TARGET_METRIC_LABELS } from '../../../frontend/src/components/progress/repeatOutcomeCopy';
import { SILENCE_IDEAL } from '../../../frontend/src/contracts/pausePractice';
import { pauseInstruction, type SavedOpenMicTake } from '../../../frontend/src/services/review/savedNextAction';
import type { SavedSignal } from './rwtDeliveryMarkers';

export const REPEAT_ORIGIN_ROW = 'repeat-page-shows-saved-target-no-clarity';

/** Where the repeat page states each part, matched to v6b2's RepeatOriginSection.tsx (lines above). */
export const REPEAT_SIGNAL_TESTIDS = Object.freeze({
    pace: Object.freeze(['repeat-origin-pace', 'repeat-pace-comparison']),
    pauses: Object.freeze(['repeat-pause-comparison']),
    fillers: Object.freeze(['repeat-filler-comparison']),
    target: 'repeat-origin-target',
    values: 'repeat-origin-values',
    tip: 'repeat-origin-tip',
});
export type RepeatSignalIds = { pace: readonly string[]; pauses: readonly string[]; fillers: readonly string[]; target: string; values: string; tip: string };
/** v5's clarity block (v5 RepeatOriginSection.tsx:130-137), read only so its return FAILs; v6b2 renders it nowhere. Written as a
 * literal inside the in-page reader too (page.evaluate serialises the function alone); the unit test pins the two together. */
export const RETIRED_CLARITY_TESTID = 'repeat-clarity-comparison';

export interface RepeatOriginRead {
    /** `repeat-origin` sections on the page (0: this take is not a shown repeat). */
    sections: number;
    /** The one section's text without its quoted coaching tip, whitespace-collapsed (a tip may say "like"; it is not a count). */
    text: string | null;
    clarityBlock: boolean;
    tip: string | null;
    /** The saved practice target sentence (v6b2), null when absent. */
    target: string | null;
    values: string | null;
    /** Each signal's shown lines joined with " | " (null: none shown); "(several)" when one id shows twice. */
    pauses: string | null;
    pace: string | null;
    /** `repeat-pace-comparison` alone, never joined with the separate `repeat-origin-pace` sentence. */
    paceComparison: string | null;
    fillers: string | null;
}

/** Self-contained (page.evaluate serialises it); pass REPEAT_SIGNAL_TESTIDS as `ids`. */
export function repeatOriginInPage(ids: RepeatSignalIds, doc?: Pick<Document, 'querySelectorAll'>): RepeatOriginRead {
    const d = doc ?? document;
    const sections = Array.from(d.querySelectorAll('[data-testid="repeat-origin"]'));
    const s = sections.length === 1 ? sections[0] : null;
    const norm = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
    const one = (id: string) => { const els = s ? Array.from(s.querySelectorAll(`[data-testid="${id}"]`)) : []; return els.length === 1 ? norm(els[0].textContent) : els.length > 1 ? '(several)' : null; };
    const all = (list: readonly string[]) => { const shown = list.map(one).filter((t): t is string => t !== null); return shown.length === 0 ? null : shown.join(' | '); };
    const tip = one(ids.tip);
    const whole = s ? norm(s.textContent) : null;
    return { sections: sections.length, text: whole === null ? null : tip && tip !== '(several)' ? norm(whole.replace(tip, ' ')) : whole,
        clarityBlock: s ? s.querySelectorAll('[data-testid="repeat-clarity-comparison"]').length > 0 : false,
        tip, target: one(ids.target), values: one(ids.values), pauses: all(ids.pauses), pace: all(ids.pace), paceComparison: one('repeat-pace-comparison'), fillers: all(ids.fillers) };
}

/** A take's saved filler map exists (a measured zero counts): v6b2's counted-filler comparison has something to compare. */
export function fillerMapSaved(signal: SavedSignal | null | undefined): boolean {
    if (!signal) return false;
    if (signal.state === 'measured') return true;
    if (signal.state !== 'unavailable') return false;
    return !['no_filler_map', 'malformed_filler_map', 'total_only'].includes(signal.reason);
}

/** What the owner saved for this repeat: how its attempt resolved, the practised tip (null: none kept), its target metric and the original take. */
export interface RepeatSaved {
    tip: string | null; targetMetric: string; originalId: string; lifecycle: 'completed' | 'not_comparable';
    /** Read only for an original already at a good pace (no pace goal): its saved measures, which say whether its one step was its pauses. */
    original?: SavedOpenMicTake & { product?: unknown };
    /** The instruction stored when the original was saved: the only proof that its pause step was given. Read with `original`. */
    shownText?: string;
}

/**
 * Self-contained (page.evaluate): the owner's saved attempt for `id` and its recommendation, with the page's own stored session
 * (anon key alone when none). 'none' when no resolved attempt names this take; null on any failed or ambiguous read.
 */
export async function readRepeatSavedInPage(a: { origin: string; anon: string; id: string; tokenKey: string;
    f?: typeof fetch; storage?: Pick<Storage, 'length' | 'key' | 'getItem'> }): Promise<RepeatSaved | 'none' | null> {
    const st = a.storage ?? localStorage;
    const get = a.f ?? fetch;
    let bearer = a.anon;
    for (let i = 0; i < st.length; i += 1) {
        const k = st.key(i);
        if (k && new RegExp(a.tokenKey).test(k)) { try { const t = JSON.parse(st.getItem(k) ?? 'null')?.access_token; if (typeof t === 'string' && t) bearer = t; } catch { /* anon */ } }
    }
    const read = async (path: string): Promise<unknown[] | null> => {
        try {
            const r = await get(`${a.origin}/rest/v1/${path}`, { headers: { apikey: a.anon, authorization: `Bearer ${bearer}` } });
            if (!r.ok) return null;
            const body: unknown = await r.json();
            return Array.isArray(body) ? body : null;
        } catch { return null; }
    };
    const attempts = await read(`progress_recommendation_attempts?select=recommendation_id,practised_tip,practice_session_id,lifecycle&practice_session_id=eq.${encodeURIComponent(a.id)}&lifecycle=in.(completed,not_comparable)`);
    if (attempts === null) return null;
    if (attempts.length === 0) return 'none';
    if (attempts.length > 1) return null;
    const at = attempts[0] as { recommendation_id?: unknown; practised_tip?: unknown; practice_session_id?: unknown; lifecycle?: unknown };
    if (at.practice_session_id !== a.id || typeof at.recommendation_id !== 'string' || (at.lifecycle !== 'completed' && at.lifecycle !== 'not_comparable')) return null;
    const recs = await read(`progress_recommendations?select=id,source_session_id,target_metric,shown_text&id=eq.${encodeURIComponent(at.recommendation_id)}`);
    if (!recs || recs.length !== 1) return null;
    const rec = recs[0] as { id?: unknown; source_session_id?: unknown; target_metric?: unknown; shown_text?: unknown };
    if (rec.id !== at.recommendation_id || typeof rec.source_session_id !== 'string' || typeof rec.target_metric !== 'string') return null;
    const tip = typeof at.practised_tip === 'string' && at.practised_tip.trim() !== '' ? at.practised_tip.trim() : null;
    const saved = { tip, targetMetric: rec.target_metric, originalId: rec.source_session_id, lifecycle: at.lifecycle as RepeatSaved['lifecycle'] };
    if (rec.target_metric !== 'clear_delivery') return saved;
    if (typeof rec.shown_text !== 'string') return null;
    const originals = await read(`sessions?select=product,next_action_signal,wpm,duration,pause_metrics&id=eq.${encodeURIComponent(rec.source_session_id)}`);
    return originals?.length === 1 ? { ...saved, shownText: rec.shown_text, original: originals[0] as NonNullable<RepeatSaved['original']> } : null;
}

/** One reopened take: what the page showed, what was saved (undefined: unread), and whether each take measured pace and pauses. */
export interface RepeatObservation {
    read: RepeatOriginRead | null;
    saved: RepeatSaved | 'none' | null | undefined;
    /** Pace, pauses and a filler map saved on BOTH the repeat and its original take (savedDeliverySignals); null when either is unread. */
    measured: { pace: boolean; pauses: boolean; fillers: boolean } | null;
    /** The journey's linked repeat take (J1.d: B): a saved repeat is expected, so an unresolved attempt is never skipped. */
    expectedRepeat?: boolean;
    /** With `expectedRepeat`: the original the journey selected (J1.d: A). The saved attempt must name exactly it. */
    expectedOriginalId?: string | null;
}

export type RepeatOriginVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };
const norm = (t: unknown) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : '');
const shownNumber = (t: string | null) => t !== null && /\d/.test(t);
/** RepeatOriginSection.tsx `repeat-origin-target` for a repeat of a take whose step was its pauses. */
const PAUSE_TARGET = `Practice target: Pauses, ${SILENCE_IDEAL[0]}\u2013${SILENCE_IDEAL[1]}% silence.`;
/** RepeatOriginSection.tsx `repeat-pace-comparison`: both takes' measured pace. */
const ON_PACE_COMPARISON = /^Pace: \d+ → \d+ words per minute$/;
const changeShown = (t: string | null) => t !== null && /\d\s*→\s*\d/.test(t);

/** One shown repeat page against its saved attempt. */
function oneRepeat(o: RepeatObservation): RepeatOriginVerdict | null {
    const r = o.read!;
    // Sam, Dec 24 (M6): a take the owner saved as a repeat must render its block; its absence is never a skip. The leg already
    // waited (bounded) for the block before this read, but the read does not witness that the detail itself finished rendering,
    // so the missing block HOLDs rather than FAILs. A take with no saved attempt ('none') or an unread one is not a known repeat.
    if (r.sections === 0) {
        // The journey's own repeat with no resolved attempt after the bounded re-read: the comparison the user would see is
        // missing. Never skipped as "not a repeat", and never a PASS.
        if (o.expectedRepeat && o.saved === 'none') {
            return { status: 'HOLD', reason: 'repeat_attempt_unresolved', detail: 'the journey\'s own repeat take has no resolved repeat attempt, so its repeat page shows no comparison' };
        }
        if (o.expectedRepeat && (o.saved === null || o.saved === undefined)) {
            return { status: 'HOLD', reason: 'own_repeat_attempt_unread', detail: 'the journey\'s own repeat take showed no repeat block and its saved attempt was not read' };
        }
        return o.saved && o.saved !== 'none'
            ? { status: 'HOLD', reason: 'saved_repeat_block_missing', detail: 'a take saved as a repeat showed no repeat block' }
            : null;
    }
    if (r.sections > 1) return { status: 'FAIL', reason: 'repeat_block_twice', detail: 'the repeat block shows more than once' };
    const text = r.text ?? '';
    if (r.clarityBlock || /clarity[^.]*\d\s*%/i.test(text)) return { status: 'FAIL', reason: 'clarity_shown_as_progress', detail: 'the repeat page shows the legacy clarity score as progress' };
    if (/(detected|counted|filler)[^.]*\blike\b/i.test(text)) return { status: 'FAIL', reason: 'discourse_counted_as_filler', detail: 'the repeat page counts "like" as a filler' };
    if (o.saved === undefined || o.saved === null) return { status: 'HOLD', reason: 'saved_attempt_unread', detail: 'the saved repeat attempt was not read' };
    if (o.saved === 'none') return { status: 'FAIL', reason: 'repeat_without_saved_attempt', detail: 'the page shows a repeat block for a take with no saved repeat attempt' };
    const tip = r.tip === null ? null : /^Coaching tip from the original session: “(.*)”$/.exec(r.tip)?.[1] ?? '';
    if (o.saved.tip !== null ? norm(tip) !== norm(o.saved.tip) : tip !== null && tip !== '') {
        return { status: 'FAIL', reason: 'tip_not_original', detail: 'the tip shown is not the original take\'s saved tip' };
    }
    if (r.target !== null) {
        const original = o.saved.original;
        // PO 2027-01-01: an on-pace original whose step was its pauses names that goal instead of the retired clarity one.
        const pauseStep = o.saved.targetMetric === 'clear_delivery' && original !== undefined
            && o.saved.shownText !== undefined && o.saved.shownText === pauseInstruction(original);
        const want = pauseStep ? PAUSE_TARGET : o.saved.targetMetric === 'clear_delivery' ? `Practice target: ${LEGACY_CLEAR_DELIVERY_LABEL}.`
            : TARGET_METRIC_LABELS[o.saved.targetMetric as keyof typeof TARGET_METRIC_LABELS] ? `Practice target: ${TARGET_METRIC_LABELS[o.saved.targetMetric as keyof typeof TARGET_METRIC_LABELS]}, ` : null;
        if (want === null || !r.target.startsWith(want)) {
            return { status: 'FAIL', reason: 'target_not_saved', detail: 'the practice target shown is not the saved practice target' };
        }
    }
    // Only the "a → b" form states values; "The original and repeat values … are not available." names no target.
    const valuesShown = r.values !== null && changeShown(r.values);
    // An original already at a good pace gives no pace goal, so its saved target is the retired clarity one (progressPresentation.ts
    // buildTakeaways): the app names it, never scores it, and compares the measured pace, fillers and pauses instead. Only a
    // `completed` attempt has that comparison; a `not_comparable` one may still show a separate pace sentence, never credited (Sam, 19bf5f84).
    const onPace = o.saved.targetMetric === 'clear_delivery';
    if (onPace && valuesShown) return { status: 'FAIL', reason: 'clarity_shown_as_progress', detail: 'the repeat page scores the retired clarity target' };
    if (valuesShown) {
        const label = o.saved.targetMetric === 'filler_rate' ? [TARGET_METRIC_LABELS.filler_rate, COUNTED_FILLERS_LABEL]
            : [TARGET_METRIC_LABELS[o.saved.targetMetric as keyof typeof TARGET_METRIC_LABELS]].filter(Boolean);
        if (label.length === 0 || !label.some((l) => r.values!.startsWith(`${l}:`))) {
            return { status: 'FAIL', reason: 'target_not_saved', detail: 'the repeat values name a target other than the saved practice target' };
        }
    }
    const compared = valuesShown || (onPace && o.saved.lifecycle === 'completed' && r.target !== null && ON_PACE_COMPARISON.test(r.paceComparison ?? ''));
    if (o.measured === null) return { status: 'HOLD', reason: 'evidence_unread', detail: 'the saved pace, pauses and fillers of the repeat or its original were not read' };
    if ((changeShown(r.pauses) && !o.measured.pauses) || (shownNumber(r.pace) && !o.measured.pace) || (changeShown(r.fillers) && !o.measured.fillers)) {
        return { status: 'FAIL', reason: 'signal_without_evidence', detail: 'the repeat page shows a pace, pause or filler change one of the takes did not measure' };
    }
    return { status: 'PASS', reason: compared ? 'saved_target_and_evidence' : 'not_compared', detail: 'the repeat page states the saved target, the original tip and only measured signals, with no clarity' };
}

/**
 * Every shown repeat must pass; at least one known take must be a shown repeat (J1.b saves one). Unread evidence is HOLD.
 * `ownRepeat` (J1.d on its own account): the journey made exactly one linked repeat (take B, `expectedRepeat`), and the row rests on
 * THAT take's own stored comparison. No observed own repeat, an unread or unresolved one, or one shown without its stored
 * comparison HOLDs, whatever another take shows.
 */
export function repeatOriginVerdict(observations: ReadonlyArray<RepeatObservation> | null | undefined,
    { ownRepeat = false }: { ownRepeat?: boolean } = {}): RepeatOriginVerdict {
    if (!observations || observations.length === 0 || observations.some((o) => !o.read)) return { status: 'HOLD', reason: 'repeat_unread', detail: 'a reopened take was not read' };
    let seen = 0;
    let compared = 0;
    let hold: RepeatOriginVerdict | null = null;
    const own: Array<RepeatOriginVerdict | null> = [];
    let ownObservation: RepeatObservation | null = null;
    for (const o of observations) {
        const v = oneRepeat(o);
        if (o.expectedRepeat) { own.push(v); ownObservation = o; }
        if (!v) continue;
        seen += 1;
        if (v.status === 'FAIL') return v;
        if (v.status === 'HOLD') hold ??= v;
        if (v.reason === 'saved_target_and_evidence') compared += 1;
    }
    if (ownRepeat) {
        if (own.length !== 1) return { status: 'HOLD', reason: 'own_repeat_unobserved', detail: 'the journey\'s own repeat take was not observed exactly once' };
        const saved = ownObservation?.saved;
        const original = ownObservation?.expectedOriginalId;
        if (saved && saved !== 'none') {
            if (!original) return { status: 'HOLD', reason: 'repeat_original_unknown', detail: 'the original take the journey selected was not named, so its repeat\'s link was not judged' };
            if (saved.originalId !== original) return { status: 'FAIL', reason: 'repeat_original_differs', detail: 'the journey\'s own repeat is saved against a take other than the original it selected' };
        }
        const mine = own[0];
        if (!mine) return { status: 'HOLD', reason: 'own_repeat_attempt_unread', detail: 'the journey\'s own repeat take was not judged as a repeat' };
        if (mine.status === 'HOLD') return mine;
        // Named apart, so a receipt says whether the two takes could not be compared or the page left the comparison out.
        if (saved && saved !== 'none' && saved.lifecycle === 'not_comparable') {
            return { status: 'HOLD', reason: 'own_repeat_not_comparable', detail: 'the app stored the journey\'s own repeat as not comparable with its original' };
        }
        if (mine.reason !== 'saved_target_and_evidence') {
            return { status: 'HOLD', reason: 'own_repeat_not_compared', detail: 'the journey\'s own repeat take showed no stored comparison, whatever another take shows' };
        }
    }
    if (seen === 0) return { status: 'HOLD', reason: 'no_repeat_shown', detail: 'no reopened take showed a repeat block, so the repeat page was not seen' };
    if (hold) return hold;
    // HOLDS-BARS.md §3: the faulty clarity block (v5) and the measured comparisons (v6b2) render only with a stored comparison.
    if (compared === 0) return { status: 'HOLD', reason: 'no_stored_comparison', detail: 'no shown repeat had its stored comparison, so the compared signals were not seen' };
    return { status: 'PASS', reason: 'saved_target_and_evidence', detail: `${compared} repeat page(s) state the saved target, the original tip and only measured signals, with no clarity` };
}
