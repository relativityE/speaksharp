/**
 * Focus Points coaching must never claim the speaker missed, skipped, forgot or did not mention a chosen point.
 *
 * The keyword matcher only knows what it detected: speech-to-text errors or different wording can hide a point the speaker
 * did say, so "not detected" is not evidence of an omission. The prompt asks the model not to make that claim, but a prompt
 * is a request, not a constraint (live J3.b run 46097290741: a schema-valid 200 asserted an omission and was saved).
 *
 * This is the deterministic server-side check on a FRESH Focus answer, before it is saved or returned. Its phrase families
 * and decision rule mirror the live acceptance classifier `omissionClaimVerdict` (tests/live/helpers/rwtCoachingConsistency.ts)
 * byte for byte; tests/unit/focusOmissionGuardParity.test.ts fails if the two drift. The Edge tree cannot import the live
 * helper (it is not deployed) and the live typecheck may not import the Edge tree, so the parity test is the binding.
 *
 * The server is deliberately STRICTER than the acceptance row: the row FAILs only on the high-precision forms and HOLDs on
 * ambiguous wording, but a HOLD is still not a pass, so any form other than `none` or `unrelated` is replaced here.
 *
 * A flagged phrase is REPLACED, never re-asked: a schema-valid 200 is answered rather than retried (providerRetry.ts), so this
 * check adds no provider attempt and spends no extra free-tier quota. Each field is ONE short phrase by contract, so only the
 * offending field is replaced; the other phrase is kept exactly as the model wrote it. Content-free: callers record only the
 * closed form tokens and which field was replaced, never a phrase.
 */

export type OmissionForm = 'none' | 'past_claim' | 'implied_point' | 'present_point' | 'ambiguous' | 'unrelated' | 'unknown_point';

// ── Mirrored verbatim from tests/live/helpers/rwtCoachingConsistency.ts (parity-tested) ─────────────────────────────────
const STOPWORDS = new Set(['your', 'with', 'that', 'this', 'from', 'have', 'what', 'when', 'will', 'about', 'they', 'them', 'into', 'than']);
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
// PO 2026-12-01 (option 1, #2035): an omission is blocked only as a CLAIM ABOUT WHAT THE SPEAKER DID. There are no word
// exceptions: advice and metric phrasing ("measure missed deadlines", "name the missed-deadline measures") pass in any spelling.
// A claim is (a) the speaker as subject of an omission verb, directly or after "and/but"; (b) a subjectless fragment opening a
// clause or following a comma ("Missed the pilot…"); (c) a passive whose subject is a chosen point or "point" ("The launch date
// was never covered"); (d) a named point said to be missing; (e) an omission verb whose object is a point. A negator in the clause makes it uncertain (`ambiguous`).
// Accepted gap: indirect phrasings with no speaker subject pass ("The omitted-example concerned your launch date").
export const SPEAKER_CLAIM = /\b(?:you|you've|you'd|you're|the\s+speaker|your\s+(?:talk|speech|take|presentation|pitch|answer)(?:'s)?)(?:\s+(?:have|had|has|did|just|also|still|then|really|completely|entirely|totally|accidentally|clearly|basically|[a-z]+ly))*\s+(?:missed|skipped|forgot|forgotten|omitted|overlooked|left\s+(?:\S+\s+){0,3}?out|did(?:n'?t|\s+not)\s+(?:mention|cover|say|address|include|get\s+to)|did(?:n'?t|\s+not)\s+(?:get|have)\s+(?:the\s+)?(?:time|a\s+chance)\s+to\s+(?:mention|cover|say|address|include|reach|make|get\s+to)|(?:have|has|had)(?:n'?t|\s+not|\s+never)\s+(?:mentioned|covered|said|addressed|included|got\s+to)|never\s+(?:mentioned|covered|said|addressed|included|got\s+(?:around\s+)?to)|ran\s+out\s+of\s+time\s+before|(?:(?:are|were|is|was)\s+)?(?:still\s+)?missing)\b|\b(?:you|you've|you'd|you're|the\s+speaker|your\s+(?:talk|speech|take|presentation|pitch|answer)(?:'s)?)\b[^;]*?\b(?:and|but)\s+(?:(?:have|had|has|did|just|also|still|then|really|completely|entirely|totally|accidentally|clearly|basically|[a-z]+ly)\s+)*(?:missed|skipped|forgot|forgotten|omitted|overlooked|left\s+(?:\S+\s+){0,3}?out|did(?:n'?t|\s+not)\s+(?:mention|cover|say|address|include|get\s+to)|did(?:n'?t|\s+not)\s+(?:get|have)\s+(?:the\s+)?(?:time|a\s+chance)\s+to\s+(?:mention|cover|say|address|include|reach|make|get\s+to)|(?:have|has|had)(?:n'?t|\s+not|\s+never)\s+(?:mentioned|covered|said|addressed|included|got\s+to)|never\s+(?:mentioned|covered|said|addressed|included|got\s+(?:around\s+)?to)|ran\s+out\s+of\s+time\s+before|(?:(?:are|were|is|was)\s+)?(?:still\s+)?missing)\b/i;
export const FRAGMENT_CLAIM = /(?:^|[,:]\s*|\bbut\s+)(?:(?:also|then|just|completely|entirely|totally|[a-z]+ly)\s+)*(?:missed|skipped|forgot|forgotten|omitted|overlooked|left\s+(?:\S+\s+){0,3}?out|did(?:n'?t|\s+not)\s+(?:mention|cover|say|address|include|get\s+to)|did(?:n'?t|\s+not)\s+(?:get|have)\s+(?:the\s+)?(?:time|a\s+chance)\s+to\s+(?:mention|cover|say|address|include|reach|make|get\s+to)|(?:have|has|had)(?:n'?t|\s+not|\s+never)\s+(?:mentioned|covered|said|addressed|included|got\s+to)|never\s+(?:mentioned|covered|said|addressed|included|got\s+(?:around\s+)?to)|ran\s+out\s+of\s+time\s+before)\b/i;
export const PASSIVE_CLAIM = /(\S+(?:\s+\S+){0,4}?)\s+((?:was|were|got)(?:n'?t|\s+not|\s+never)?|(?:has|have|had)(?:n'?t|\s+not|\s+never)?\s+been|went)\s+((?:(?:never|not|entirely|completely|totally)\s+)?)(missed|skipped|forgotten|omitted|overlooked|left\s+out|unmentioned|mentioned|covered|said|addressed|included)\b/gi;
// (e) an omission verb whose object is a point ("…missed two of your chosen points", "skipped point 2").
export const OBJECT_POINT_CLAIM = /\b(?:missed|skipped|forgot|omitted|overlooked)\s+(?:(?:the|a|an|your|my|our|their|its|one|two|three|four|five|several|some|all|every|each|both|of|chosen|selected|key|main|first|second|third|fourth|last|final|strongest|focus|\d+)\s+){0,4}points?\b/i;
export const PRESENT_MISSING = /(\S+(?:\s+\S+){0,2})\s+(?:is|are|was|were|still)\s+(?:still\s+)?missing\b|\bmissing\s+((?:\S+\s+){0,2}\S+)/i;
/** A negator anywhere in the clause makes an omission statement's polarity uncertain (denial, or a negated cause). */
export const NEGATOR = /\b(?:no|nothing|none|neither|nor|not\s+(?:a|one|any|a\s+single))\b/i;
/** The single shared decision for one clause (Edge guard and live acceptance row). */
function clauseOmissionForm(rawClause: string, labelsKnown: boolean, names: (t: string) => boolean): OmissionForm {
    // Typographic apostrophes match like ASCII ones ("You’re missing", "didn’t mention"; review of #2035 at d8e236f8), and
    // degree/time adverbs are dropped before matching, so an adverb in any slot never hides a claim ("You haven't yet
    // mentioned", "didn't ever mention", "never once mentioned", "covered and later skipped"; reviews of #2035 at f0e5a163 and
    // d12077f2). The clause is judged twice and the stronger form wins: once with every adverb dropped (predicates parse even
    // when a label contains "clearly"), and once keeping words that name a chosen point ("Polly", "Elderly", "Use Calendly";
    // reviews of #2035 at 06d05a9a and d12077f2).
    // "yet" is dropped only as an adverb after a negator ("haven't yet mentioned"); as a conjunction it stays ("was mentioned
    // yet skipped", "was covered, yet was skipped"; review of #2035 at 47a9cc31).
    const base = rawClause.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/(n't|\bnot|\bnever)\s+yet\b/gi, '$1');
    const strip = (keep: (w: string) => boolean) => base
        .replace(/\b(ever|once|even|also|just|really|actually|quite|again|later|earlier|afterwards?|[a-z]+ly)\b\s*/gi, (m, w: string) => (keep(w) ? m : ''))
        .replace(/\s{2,}/g, ' ');
    const rank: Record<OmissionForm, number> = { none: 0, unrelated: 1, unknown_point: 2, ambiguous: 2, present_point: 3, implied_point: 3, past_claim: 4 };
    const bare = normalizedClauseForm(strip(() => false), labelsKnown, names);
    const named = normalizedClauseForm(strip(names), labelsKnown, names);
    return rank[named] > rank[bare] ? named : bare;
}

function normalizedClauseForm(clause: string, labelsKnown: boolean, names: (t: string) => boolean): OmissionForm {
    // Every passive predicate in the clause is judged (review of #2035 at 02a57415: "The pilot was covered, but the launch date
    // was never mentioned"). A positive-sense verb ("mentioned", "covered") is a claim only when negated.
    // The passive's whole subject runs from the end of the previous passive predicate (or the last , ; :) up to this predicate,
    // so a long modifier or a coordinated noun never hides the chosen point ("The launch date in the introduction to your
    // product was skipped", "The launch date and its context were skipped"; reviews of #2035 at 9d8f46e0 and 15135a47).
    // A predicate joined by and/but/or/yet/then with no new subject keeps the previous subject ("The launch date was mentioned
    // in the opening but was skipped in the summary"; review of #2035 at f0e5a163).
    const subjectSpan = (head: string, from: number): string => {
        const cuts = [...head.matchAll(/[;:]|,\s*(?=(?:and|but|so|then|yet|while|whereas|although|though)\b)/gi)].map((m) => m.index ?? 0);
        return head.slice(Math.max(from, ...cuts));
    };
    const raw = [...clause.matchAll(PASSIVE_CLAIM)];
    const subjects: string[] = [];
    raw.forEach((p, i) => {
        const from = i === 0 ? 0 : (raw[i - 1].index ?? 0) + raw[i - 1][0].length;
        const head = clause.slice(0, (p.index ?? 0) + p[1].length);
        // A comma ends the subject only when a new clause follows it (", but …"); an appositive comma stays inside the
        // subject ("The launch date, a key milestone, was skipped"; review of #2035 at 08debdf1).
        const own = subjectSpan(head, from);
        subjects.push(i > 0 && /\b(?:and|but|or|yet|then)\s*$/i.test(own) ? subjects[i - 1] : own);
    });
    const isClaim = (p: RegExpMatchArray) => !/^(?:mentioned|covered|said|addressed|included)$/i.test(p[4]) || /n'?t|\bnot\b|\bnever\b/i.test(`${p[2]} ${p[3]}`);
    // A coordinated predicate that shares the auxiliary and subject ("The launch date was covered in the opening and skipped
    // in the summary", "… but never mentioned again"; review of #2035 at 32acea5c) is judged with that subject.
    const elliptic = raw.map((p, i) => {
        // Every coordinated predicate in the tail counts, not just the first ("… was mentioned and covered and skipped";
        // review of #2035 at 28f9b16a).
        // The tail ends at the next passive's auxiliary, not at the start of its captured subject ("… was covered and skipped,
        // but the opening was mentioned"; review of #2035 at 8b867a6a).
        const next = raw[i + 1];
        const tail = clause.slice((p.index ?? 0) + p[0].length, next ? (next.index ?? 0) + next[1].length : clause.length).split(/[;:]/)[0];
        return [...tail.matchAll(/\b(?:and|but|or|yet|then)\s+(?:then\s+)?((?:never|not)\s+)?(missed|skipped|forgotten|omitted|overlooked|left\s+out|unmentioned|mentioned|covered|said|addressed|included)\b/gi)]
            .some((m) => m[1] !== undefined || !/^(?:mentioned|covered|said|addressed|included)$/i.test(m[2]));
    });
    const passiveVerbClaims = raw.some((p, i) => isClaim(p) || elliptic[i]);
    const passiveAboutPoint = raw.some((p, i) => (isClaim(p) || elliptic[i]) && (/\bpoints?\b/i.test(subjects[i]) || names(subjects[i])));
    const claim = SPEAKER_CLAIM.test(clause) || FRAGMENT_CLAIM.test(clause) || OBJECT_POINT_CLAIM.test(clause) || passiveAboutPoint;
    if (claim) return NEGATOR.test(clause) ? 'ambiguous' : 'past_claim';
    if (passiveVerbClaims && !labelsKnown) return 'unknown_point';
    // Every "missing" predicate is judged, not just the first (review of #2035 at f0e5a163: "The opening is missing energy,
    // and the launch date is missing").
    // A "… is missing" subject is its whole span, like a passive subject, so a modifier never hides the named point ("The
    // launch date in the introduction is missing"; review of #2035 at 9ff518ba).
    const present = [...clause.matchAll(new RegExp(PRESENT_MISSING.source, 'gi'))];
    if (present.length > 0) {
        if (!labelsKnown) return 'unknown_point';
        const subjectOfPresent = (m: RegExpMatchArray, i: number): string => (m[1] === undefined ? m[2] ?? ''
            : subjectSpan(clause.slice(0, (m.index ?? 0) + m[1].length), i === 0 ? 0 : (present[i - 1].index ?? 0) + present[i - 1][0].length));
        if (present.some((m, i) => names(subjectOfPresent(m, i)))) return 'present_point';
    }
    return 'none';
}

/** The strongest omission form in `text` (clauses split on . ; ! ?), judged against the take's chosen point labels. */
export function classifyOmission(text: string, labels: readonly string[] | null): OmissionForm {
  const labelWords = (labels ?? []).flatMap((label) => norm(label).split(/[^a-z0-9']+/).filter((w) => w.length >= 4 && !STOPWORDS.has(w)));
  const names = (t: string) => labelWords.some((w) => new RegExp(`\\b${w}`).test(norm(t)));
  const clauses = text.split(/[.;!?]+/).map((c) => c.trim()).filter(Boolean);
  let form = 'none' as OmissionForm;
  const rank: Record<OmissionForm, number> = { none: 0, unrelated: 1, unknown_point: 2, ambiguous: 2, present_point: 3, implied_point: 3, past_claim: 4 };
  for (const clause of clauses) {
    const f = clauseOmissionForm(clause, labels !== null && labelWords.length > 0, names);
    if (rank[f] > rank[form]) form = f;
  }
  return form;
}
// ── End of the mirrored classifier ──────────────────────────────────────────────────────────────────────────────────────

/** Only these forms may be served: no omission wording, or omission wording plainly not about a chosen point. */
export const isServableOmissionForm = (form: OmissionForm): boolean => form === 'none' || form === 'unrelated';

export interface FocusGuardPoint {
  label: string;
  // `partial` is never a "came through clearly" example, nor a "not yet detected" one: replacementFor skips it.
  verdict: 'detected' | 'partial' | 'not_detected' | 'unavailable';
}
export interface FocusGuardPair {
  what_worked: string;
  what_to_try_next: string;
}
export type GuardedField = 'what_worked' | 'what_to_try_next';

/** A point label short and plain enough to quote inside a replacement phrase; otherwise the label-free template is used. */
const MAX_TEMPLATE_LABEL_CHARS = 60;
const templateLabel = (label: string): string | null => {
  const flat = label.replace(/[\r\n"]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.;!?]+$/, '');
  return flat && flat.length <= MAX_TEMPLATE_LABEL_CHARS && !/[.;!?]/.test(flat) ? flat : null;
};

/** The label-free replacements. They make no claim about the take beyond its chosen points, and contain no omission wording. */
export const FOCUS_SAFE_TEMPLATES = Object.freeze({
  what_worked: 'You practised your chosen points out loud in this take.',
  what_to_try_next: 'Signpost each chosen point clearly as you reach it.',
});


/**
 * The replacement for one field: names a point when that is safe (a detected point for "what worked", a point not yet
 * clearly detected for "what to try next"), otherwise the label-free template. Every candidate is re-checked with the same
 * classifier, so a label that itself contains omission wording can never re-introduce a claim.
 */
function replacementFor(field: GuardedField, points: readonly FocusGuardPoint[], labels: readonly string[]): string {
  const wanted = field === 'what_worked' ? 'detected' : 'not_detected';
  for (const point of points) {
    if (point.verdict !== wanted) continue;
    const label = templateLabel(point.label);
    // Judged WITHOUT the label mask: a label that itself carries omission wording never enters a replacement.
    if (!label || !isServableOmissionForm(classifyOmission(label, null))) continue;
    const candidate = field === 'what_worked'
      ? `Your point "${label}" came through clearly enough to be detected.`
      : `Signpost "${label}" clearly as you reach it.`;
    if (isServableOmissionForm(classifyOmission(candidate, labels))) return candidate;
  }
  // PM review of #1993: the honest fallback is the same for two takes with the same verified evidence; no forced variety.
  return FOCUS_SAFE_TEMPLATES[field];
}

/**
 * Check a fresh Focus pair. Returns the pair to save and return (offending fields replaced), which fields were replaced,
 * and each field's ORIGINAL closed form token — never a phrase.
 */
export function guardFocusOmission<T extends FocusGuardPair>(pair: T, points: readonly FocusGuardPoint[]): {
  suggestions: T;
  replaced: GuardedField[];
  forms: Record<GuardedField, OmissionForm>;
} {
  const labels = points.map((point) => point.label);
  const forms = {
    what_worked: classifyOmission(pair.what_worked, labels),
    what_to_try_next: classifyOmission(pair.what_to_try_next, labels),
  };
  const replaced = (['what_worked', 'what_to_try_next'] as const).filter((field) => !isServableOmissionForm(forms[field]));
  if (replaced.length === 0) return { suggestions: pair, replaced: [], forms };
  const suggestions: T = { ...pair };
  const writable: FocusGuardPair = suggestions;
  for (const field of replaced) writable[field] = replacementFor(field, points, labels);
  return { suggestions, replaced, forms };
}
