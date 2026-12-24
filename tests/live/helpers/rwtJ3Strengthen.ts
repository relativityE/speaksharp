/**
 * Nightly audit Dec 23 (patch set 1, works on main): three J3 checks that were missing or only counted elements. Each is a pure
 * verdict so its bad/good fixtures run offline (tests/unit/rwtJ3Strengthen.test.ts). Nothing here is live proof.
 *
 *  - #13 `focusDetectionEngineVerdict`: after Stop, the rail's detection note names the engine it shows (`data-engine` on
 *    `focus-points-detection-note`, FocusPointsRail.tsx) and its words agree with it; the keyword fallback label is never shown
 *    beside a meaning claim. Saved per-point engine (the PR-B half) is not read here.
 *  - #9 moved to modelReuseWitness.ts, which judges speech, meaning and runtime files.
 *  - #16 `undetectedPraiseVerdict`: "What went well" never praises a point the take saved as not detected (rail `missing`,
 *    saved `not_detected`), using the same labels and statuses the coaching judge is given.
 *  - J3.b `notDetectedExplainedVerdict`: every not-detected point carries the rail's own cause text, not just an element.
 *
 * Fail closed: unread or missing evidence is HOLD, a contradiction is FAIL, PASS only when every part is proved.
 */
export type J3sVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

export const FOCUS_DETECTION_ENGINE_ROW = 'Focus detection note names its engine';
export const FOCUS_UNDETECTED_PRAISE_ROW = 'Focus coaching praises no undetected point';

// ── #13 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** FocusPointsRail.tsx KEYWORD_DETECTION_NOTE / MEANING_DETECTION_NOTE / MEANING_FALLBACK_NOTE, pinned equal by the unit test. */
export const KEYWORD_NOTE = 'We look for your point\u2019s words in what you said. If you covered it differently, we may not spot it.';
export const MEANING_NOTE = 'We checked the meaning of what you said against each point, on this device. It can still miss a point made in very different words.';
export const FALLBACK_NOTE = 'Meaning-based detection wasn\u2019t available for this take, so these results are keyword-based.';
/**
 * #2302 (FocusPointsRail.tsx:67 MEANING_UNVERIFIED_NOTE): shown when neither meaning (verified rows) nor keywords decided what is
 * on screen, e.g. the meaning feature off or no verified row; the note then carries no `data-engine` (FocusPointsRail.tsx:278).
 */
export const UNVERIFIED_NOTE = 'Meaning-based detection could not be verified for this take.';

export interface DetectionRead {
    /** The note element is in the DOM and visible. */
    noteVisible: boolean;
    /** `data-engine` on the note; null when the attribute is absent (no engine reported: flag off). */
    engine: string | null;
    noteText: string;
    fallbackVisible: boolean;
    fallbackText: string;
}

/** Runs IN the page (serialized by `page.evaluate`): self-contained. */
export function readFocusDetectionInPage(): DetectionRead {
    const seen = (el: HTMLElement | null) => Boolean(el && el.getClientRects().length > 0
        && !['hidden', 'collapse'].includes(getComputedStyle(el).visibility));
    const note = document.querySelector<HTMLElement>('[data-testid="focus-points-detection-note"]');
    const fallback = document.querySelector<HTMLElement>('[data-testid="focus-points-detection-fallback"]');
    return {
        noteVisible: seen(note), engine: note?.getAttribute('data-engine') ?? null, noteText: (note?.textContent ?? '').trim(),
        fallbackVisible: seen(fallback), fallbackText: (fallback?.textContent ?? '').trim(),
    };
}

export function focusDetectionEngineVerdict(r: DetectionRead | null): J3sVerdict {
    if (r === null || !r.noteVisible) return { status: 'HOLD', reason: 'note_absent' };
    if (r.engine !== null && r.engine !== 'keyword' && r.engine !== 'nli') return { status: 'FAIL', reason: 'engine_unknown' };
    const claimsMeaning = r.noteText === MEANING_NOTE;
    if (!claimsMeaning && r.noteText !== KEYWORD_NOTE && r.noteText !== UNVERIFIED_NOTE) return { status: 'FAIL', reason: 'note_text_unknown' };
    // The two contradictions #13 is about: a meaning claim on a keyword (or unreported) verdict, and a meaning claim beside the
    // keyword-fallback label.
    if (claimsMeaning && r.engine !== 'nli') return { status: 'FAIL', reason: 'keyword_labelled_meaning' };
    if (r.fallbackVisible && (claimsMeaning || r.engine === 'nli')) return { status: 'FAIL', reason: 'meaning_beside_fallback' };
    if (r.engine === 'nli' && !claimsMeaning) return { status: 'FAIL', reason: 'meaning_labelled_keyword' };
    // #2302 (FocusPointsRail.tsx:276-281): each note goes with exactly one engine attribute. The keyword note names the keyword
    // engine; the unverified note names none. A keyword note with no engine, or an unverified note that names one, is a note
    // the rail can no longer show, so it is a contradiction, not an unreported engine.
    if (r.noteText === KEYWORD_NOTE && r.engine !== 'keyword') return { status: 'FAIL', reason: 'keyword_unreported' };
    if (r.noteText === UNVERIFIED_NOTE && r.engine !== null) return { status: 'FAIL', reason: 'unverified_names_engine' };
    if (r.fallbackVisible && r.engine !== 'keyword') return { status: 'FAIL', reason: 'fallback_without_keyword_engine' };
    if (r.fallbackVisible && r.fallbackText !== FALLBACK_NOTE) return { status: 'FAIL', reason: 'fallback_text_unknown' };
    if (r.engine === 'nli') return { status: 'PASS', reason: 'meaning' };
    if (r.fallbackVisible) return { status: 'PASS', reason: 'keyword_fallback' };
    return { status: 'PASS', reason: r.engine === 'keyword' ? 'keyword' : 'meaning_unverified' };
}

// ── J3.b not-detected explained ───────────────────────────────────────────────────────────────────────────────────────────────
/** The rail's cause sentence for a not-detected point (FocusPointsRail.tsx; FocusPointsRail.test.tsx "states the real cause"). */
export const NOT_DETECTED_CAUSE = 'We couldn\u2019t detect this point in the transcript.';

/** `explanations[i]`: the trimmed text of `focus-point-<i>-not-detected`, or null when that element is absent or unread. */
export function notDetectedExplainedVerdict(o: { statuses: readonly (string | null)[]; explanations: readonly (string | null)[] }): J3sVerdict {
    if (o.statuses.length === 0 || o.explanations.length !== o.statuses.length) return { status: 'HOLD', reason: 'rail_unread' };
    if (o.statuses.some((s) => s !== 'covered' && s !== 'partial' && s !== 'missing')) return { status: 'HOLD', reason: 'rail_unsettled' };
    let missing = 0;
    for (let i = 0; i < o.statuses.length; i += 1) {
        if (o.statuses[i] !== 'missing') continue;
        missing += 1;
        const text = o.explanations[i];
        if (text === null || text === '') return { status: 'FAIL', reason: 'explanation_missing' };
        if (text !== NOT_DETECTED_CAUSE) return { status: 'FAIL', reason: 'cause_text_differs' };
    }
    return { status: 'PASS', reason: missing === 0 ? 'no_missing_point' : 'cause_shown' };
}

// ── M3 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The binding row M3 merges into, required on J3.a and J3.b (rwtAcceptance FOCUS_PRODUCT_ROWS, allowlist FOCUS_COMMON). */
export const FIRST_TAKE_SAVED_BINDING_ROW = 'Focus first take saved row is this take';
/**
 * M3 (nightly audit Dec 23, PM: "ACCEPT exact own saved-row proof"): 'session saved' no longer PASSes on any persisted id. It is
 * the first take's own binding (`takeEvidenceRows` → `savedTakeBinding`): the saved marker set after THIS take's Stop, for the id the
 * journey read. `binding` is null when the take monitor was never read (missing capture: HOLD, never PASS).
 */
export function firstTakeSessionSavedVerdict(o: { persistedId: string | null; binding: { verdict: string; persistedId: string | null } | null }): J3sVerdict {
    if (!o.persistedId) return { status: 'FAIL', reason: 'no_persisted_id' };
    if (o.binding === null) return { status: 'HOLD', reason: 'take_capture_unread' };
    if (o.binding.verdict !== 'PASS') return { status: 'FAIL', reason: 'saved_row_not_this_take' };
    if (o.binding.persistedId !== o.persistedId) return { status: 'FAIL', reason: 'journey_read_other_row' };
    return { status: 'PASS', reason: 'this_take_saved' };
}

/**
 * R5 (PM: "ACCEPT J3.b true-miss/unknown negative"): the row is written only where the fixture has a true miss (J3.b). J3.a's
 * copy (no missing point, so it always passed with `no_missing_point`) is retired. `explanations[i]` is the trimmed text of
 * `focus-point-<i>-not-detected` for EVERY point: null when the element is absent, undefined when its read failed.
 *  - true-miss negative: the fixture's expected-missing point must show as missing, with the rail's cause text;
 *  - a detected (covered or partial) point carrying a not-detected explanation FAILs;
 *  - unknown: an unsettled rail, an unread explanation, or a fixture with no expected miss HOLDs, never PASS.
 */
export function notDetectedTrueMissVerdict(o: { expectedFinal: readonly string[]; statuses: readonly (string | null)[]; explanations: readonly (string | null | undefined)[] }): J3sVerdict {
    if (o.statuses.length === 0 || o.explanations.length !== o.statuses.length || o.expectedFinal.length !== o.statuses.length) return { status: 'HOLD', reason: 'rail_unread' };
    if (o.statuses.some((s) => s !== 'covered' && s !== 'partial' && s !== 'missing')) return { status: 'HOLD', reason: 'rail_unsettled' };
    const expectedMissing = o.expectedFinal.map((e, i) => (e === 'missing' ? i : -1)).filter((i) => i >= 0);
    if (expectedMissing.length === 0) return { status: 'HOLD', reason: 'no_true_miss_expected' };
    if (expectedMissing.some((i) => o.statuses[i] !== 'missing')) return { status: 'FAIL', reason: 'true_miss_not_shown' };
    let unread = false;
    for (let i = 0; i < o.statuses.length; i += 1) {
        const text = o.explanations[i];
        if (text === undefined) { unread = true; continue; }
        if (o.statuses[i] === 'missing') {
            if (text === null || text === '') return { status: 'FAIL', reason: 'explanation_missing' };
            if (text !== NOT_DETECTED_CAUSE) return { status: 'FAIL', reason: 'cause_text_differs' };
        } else if (text !== null) return { status: 'FAIL', reason: 'explanation_on_detected_point' };
    }
    return unread ? { status: 'HOLD', reason: 'explanation_unread' } : { status: 'PASS', reason: 'true_miss_explained' };
}

// ── #16 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Words too general to name a point (rwtCoachingConsistency.ts STOPWORDS, plus coaching's own vocabulary). */
const GENERIC = new Set(['your', 'with', 'that', 'this', 'from', 'have', 'what', 'when', 'will', 'about', 'they', 'them', 'into', 'than',
    'point', 'points', 'time', 'make', 'made', 'more', 'next', 'each', 'take', 'well', 'good', 'great', 'clear', 'clearly', 'spent', 'team']);
const normWords = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").split(/[^a-z0-9']+/).filter((w) => w.length >= 4 && !GENERIC.has(w));

/**
 * `labels` / `statuses` are the judge input's own (`request.openPoints`): the rail's final statuses, which "persisted verdicts"
 * proves equal to the saved verdicts point by point (`missing` ⇔ saved `not_detected`; `partial` is saved as detected).
 * A word names an undetected point only when no detected point's label shares it (or its stem), so praise of a covered point
 * that shares a word is never read as praise of the missing one.
 */
export function undetectedPraiseVerdict(o: { well: string; labels: readonly string[]; statuses: readonly (string | null)[] }): J3sVerdict & { praisedPoints: number[] } {
    const out = (status: J3sVerdict['status'], reason: string, praisedPoints: number[] = []) => ({ status, reason, praisedPoints });
    if (o.labels.length === 0 || o.statuses.length !== o.labels.length || o.labels.some((l) => l.trim() === '')) return out('HOLD', 'rail_unread');
    if (o.statuses.some((s) => s !== 'covered' && s !== 'partial' && s !== 'missing')) return out('HOLD', 'rail_unsettled');
    const undetected = o.statuses.map((s, i) => (s === 'missing' ? i : -1)).filter((i) => i >= 0);
    if (undetected.length === 0) return out('PASS', 'no_undetected_point');
    if (o.well.trim() === '') return out('HOLD', 'no_phrase');
    const detectedWords = o.labels.filter((_, i) => o.statuses[i] !== 'missing').flatMap(normWords);
    const shared = (w: string) => detectedWords.some((d) => d.startsWith(w) || w.startsWith(d));
    const text = o.well.toLowerCase().replace(/[\u2018\u2019]/g, "'");
    const praised = undetected.filter((i) => normWords(o.labels[i]).filter((w) => !shared(w))
        .some((w) => new RegExp(`\\b${w.replace(/'/g, "'?")}`).test(text)));
    return praised.length > 0 ? out('FAIL', 'praises_undetected_point', praised.map((i) => i + 1)) : out('PASS', 'no_undetected_point_praised');
}
