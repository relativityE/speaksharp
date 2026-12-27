/**
 * RWT R4 (row 5) — automated coaching checks against the take's own saved evidence. The phrases are compared in Node
 * only and never enter a receipt; each verdict returns content-free details. Whether the advice is USEFUL stays the
 * PO's human judgement (`open_mic_coaching_relevant`, `focus_coaching_covers_points`); these rows only catch what text
 * can prove: a broken ceiling, advice that contradicts the saved counts, and an identical pair for different takes.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Verdict } from './rwtAbandonTakeover';

type Contract = { generationConfig: { responseSchema: { properties: Record<'what_worked' | 'what_to_try_next', { maxLength: number }> } } };
const contract = JSON.parse(readFileSync(
    // The DEPLOYED backend's contract, not this checkout's: this run branch is the served frontend tree (5a7bf6a1) while the backend
    // was released from fbc984fa (gemini-3.6-flash). deployedCoachingContract.json is that release's exact contract.json bytes, pinned.
    resolve(dirname(fileURLToPath(import.meta.url)), './deployedCoachingContract.json'), 'utf8',
)) as Contract;
/** The provider schema's own ceiling, the same number the Edge function enforces (COACHING_CHARACTER_CEILING). */
export const COACHING_CHARACTER_CEILING = Object.freeze({
    what_worked: contract.generationConfig.responseSchema.properties.what_worked.maxLength,
    what_to_try_next: contract.generationConfig.responseSchema.properties.what_to_try_next.maxLength,
});

/** Advice to cut fillers: names fillers, or the "um"/"uh" sounds themselves. */
export const FILLER_ADVICE = /\b(filler(s| words?)?|ums?|uhs?|u+m+|u+h+)\b/i;
const STOPWORDS = new Set(['your', 'with', 'that', 'this', 'from', 'have', 'what', 'when', 'will', 'about', 'they', 'them', 'into', 'than']);
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * PO 2026-12-27: "the test passes on receiving a response. The quality is a different threshold". Once this take's own response is received,
 * nothing it says fails or holds a test: what a check found stays in the row's detail, for the quality review. Without a response the
 * check keeps its own verdict, so a missing answer is never a PASS. What the app itself does wrong is never passed through here.
 */
export function passOnResponse<R extends { verdict: string; detail: string }>(received: boolean, finding: R): R {
    if (!received || (finding.verdict !== 'FAIL' && finding.verdict !== 'HOLD')) return finding;
    return { ...finding, verdict: 'PASS', detail: `a coaching response was received; for the quality review, not a result: ${finding.detail}` };
}

export function characterCeilingVerdict(well: string, next: string): Verdict {
    if (well === '' && next === '') return { status: 'HOLD', detail: 'no phrases to measure' };
    const over = [
        well.length > COACHING_CHARACTER_CEILING.what_worked ? 'What worked' : null,
        next.length > COACHING_CHARACTER_CEILING.what_to_try_next ? 'What to try next' : null,
    ].filter(Boolean);
    return over.length === 0
        ? { status: 'PASS', detail: 'both phrases are within the character ceiling' }
        : { status: 'FAIL', detail: `${over.join(' and ')} exceeds the character ceiling` };
}

/** No advice to cut fillers when the saved take has none. */
export function fillerAdviceVerdict(o: { next: string; savedFillerTotal: number | null }): Verdict {
    if (o.next === '') return { status: 'HOLD', detail: 'no What to try next phrase to check' };
    if (o.savedFillerTotal === null) return { status: 'HOLD', detail: 'the saved filler count is unreadable' };
    if (o.savedFillerTotal === 0 && FILLER_ADVICE.test(o.next)) {
        return { status: 'FAIL', detail: 'the advice is to cut fillers, but the saved take has none' };
    }
    return { status: 'PASS', detail: o.savedFillerTotal === 0 ? 'no filler advice for a take with no fillers' : 'filler advice is consistent with the saved count' };
}

/** Two takes whose saved evidence differs must not receive the identical pair. */
export function takesDifferVerdict(
    first: { well: string; next: string } | null, second: { well: string; next: string } | null, evidenceDiffers: boolean | null,
): Verdict {
    if (!first || !second) return { status: 'HOLD', detail: 'two saved coaching pairs are needed to compare' };
    if (evidenceDiffers !== true) return { status: 'HOLD', detail: 'the two takes\' saved evidence did not differ, so identical advice proves nothing' };
    const identical = norm(first.well) === norm(second.well) && norm(first.next) === norm(second.next);
    return identical
        ? { status: 'FAIL', detail: 'two takes with different saved evidence received the identical coaching pair' }
        : { status: 'PASS', detail: 'the two takes received different coaching' };
}

/**
 * Focus: when a point is still open (partial or not detected), PASS when the advice evidently refers to one of those
 * points by its own words. It never FAILs on wording: the advice must not claim a point was missed (the matcher cannot
 * know), so an advice that names no open point is HOLD and the human check decides.
 */
export function openPointReferenceVerdict(o: { well: string; next: string; labels: readonly string[]; statuses: readonly (string | null)[] }): Verdict {
    // PM 6207105255: missing evidence never invents "all covered". The rail must be readable, complete and terminal.
    if (o.labels.length === 0 || o.statuses.length !== o.labels.length || o.labels.some((l) => l.trim() === '')) {
        return { status: 'HOLD', detail: 'the rail evidence is missing or does not match the set, so open points are unknown' };
    }
    if (o.statuses.some((s) => s !== 'covered' && s !== 'partial' && s !== 'missing')) {
        return { status: 'HOLD', detail: 'a point\'s final status is unreadable or not yet settled, so open points are unknown' };
    }
    const open = o.labels.filter((_, i) => o.statuses[i] === 'partial' || o.statuses[i] === 'missing');
    if (open.length === 0) return { status: 'PASS', detail: 'every point was explicitly covered; there is no open point to name' };
    if (o.well === '' && o.next === '') return { status: 'HOLD', detail: 'no phrases to check' };
    const text = norm(`${o.well} ${o.next}`);
    const words = (label: string) => norm(label).split(/[^a-z0-9']+/).filter((w) => w.length >= 4 && !STOPWORDS.has(w));
    const referenced = open.some((label) => words(label).some((w) => new RegExp(`\\b${w}`).test(text)));
    return referenced
        ? { status: 'PASS', detail: 'the advice refers to a point that is still open' }
        : { status: 'HOLD', detail: 'the advice names no open point by its words; the human check decides' };
}

/**
 * J3 (Focus coaching) — "never say a point was missed, skipped or not mentioned" (the deployed prompt's own rule). The matcher only
 * knows what it detected, so advice must not assert an omission. Live run 44941790511 failed the old word match, which also flags
 * harmless advice ("skip the filler words"), and kept no phrase, so the receipt could not say which it was.
 *
 * Wording about omissions is often ambiguous, so this verdict FAILs only on high-precision forms, and answers an explicit HOLD
 * whenever the claim's target or polarity is uncertain; it never turns an uncertain case into PASS. This is a required
 * AUTOMATED row: nothing settles its HOLD today (no worksheet item binds to it; Sam on 0b6390a8), so an ambiguous phrase leaves
 * the row HOLD. A human resolution path would need its own reviewed design.
 *  - `past_claim` → FAIL: a past-tense statement that something was omitted ("you missed…", "…was never covered", "you left it
 *    out"), with no negator in the clause;
 *  - `implied_point` → FAIL: an imperative whose object, within three words, is a chosen point ("don't skip the guarantee");
 *  - `present_point` → FAIL: a chosen point directly said to be missing ("the pricing tiers are still missing", "missing the
 *    guarantee");
 *  - `ambiguous` → HOLD: omission wording with a negator in the clause ("nothing was omitted", "no signposting meant you skipped…"),
 *    a collective reference to the chosen points ("one of your points"), or a chosen point mentioned elsewhere in the clause
 *    ("omit filler words when introducing the launch date");
 *  - `unknown_point` → HOLD: omission wording, but the take's point labels are unknown;
 *  - `unrelated` → PASS: omission wording about something that is plainly not a chosen point ("skip the filler words");
 *  - `none` → PASS: no omission wording.
 * Only these closed tokens are recorded, never the phrase.
 */
export type OmissionForm = 'none' | 'past_claim' | 'implied_point' | 'present_point' | 'ambiguous' | 'unrelated' | 'unknown_point';
// PO 2026-12-01 (option 1, #2035): an omission is blocked only as a CLAIM ABOUT WHAT THE SPEAKER DID. There are no word
// exceptions: advice and metric phrasing ("measure missed deadlines", "name the missed-deadline measures") pass in any spelling.
// A claim is (a) the speaker as subject of an omission verb, directly or after "and/but"; (b) a subjectless fragment opening a
// clause or following a comma ("Missed the pilot…"); (c) a passive whose subject is a chosen point or "point" ("The launch date
// was never covered"); (d) a named point said to be missing; (e) an omission verb whose object is a point. A negator in the clause makes it uncertain (`ambiguous`).
// Accepted gap: indirect phrasings with no speaker subject pass ("The omitted-example concerned your launch date").
const SPEAKER_CLAIM = /\b(?:you|you've|you'd|you're|the\s+speaker|your\s+(?:talk|speech|take|presentation|pitch|answer)(?:'s)?)(?:\s+(?:have|had|has|did|just|also|still|then|really|completely|entirely|totally|accidentally|clearly|basically|[a-z]+ly))*\s+(?:missed|skipped|forgot|forgotten|omitted|overlooked|left\s+(?:\S+\s+){0,3}?out|did(?:n'?t|\s+not)\s+(?:mention|cover|say|address|include|get\s+to)|did(?:n'?t|\s+not)\s+(?:get|have)\s+(?:the\s+)?(?:time|a\s+chance)\s+to\s+(?:mention|cover|say|address|include|reach|make|get\s+to)|(?:have|has|had)(?:n'?t|\s+not|\s+never)\s+(?:mentioned|covered|said|addressed|included|got\s+to)|never\s+(?:mentioned|covered|said|addressed|included|got\s+(?:around\s+)?to)|ran\s+out\s+of\s+time\s+before|(?:(?:are|were|is|was)\s+)?(?:still\s+)?missing)\b|\b(?:you|you've|you'd|you're|the\s+speaker|your\s+(?:talk|speech|take|presentation|pitch|answer)(?:'s)?)\b[^;]*?\b(?:and|but)\s+(?:(?:have|had|has|did|just|also|still|then|really|completely|entirely|totally|accidentally|clearly|basically|[a-z]+ly)\s+)*(?:missed|skipped|forgot|forgotten|omitted|overlooked|left\s+(?:\S+\s+){0,3}?out|did(?:n'?t|\s+not)\s+(?:mention|cover|say|address|include|get\s+to)|did(?:n'?t|\s+not)\s+(?:get|have)\s+(?:the\s+)?(?:time|a\s+chance)\s+to\s+(?:mention|cover|say|address|include|reach|make|get\s+to)|(?:have|has|had)(?:n'?t|\s+not|\s+never)\s+(?:mentioned|covered|said|addressed|included|got\s+to)|never\s+(?:mentioned|covered|said|addressed|included|got\s+(?:around\s+)?to)|ran\s+out\s+of\s+time\s+before|(?:(?:are|were|is|was)\s+)?(?:still\s+)?missing)\b/i;
const FRAGMENT_CLAIM = /(?:^|[,:]\s*|\bbut\s+)(?:(?:also|then|just|completely|entirely|totally|[a-z]+ly)\s+)*(?:missed|skipped|forgot|forgotten|omitted|overlooked|left\s+(?:\S+\s+){0,3}?out|did(?:n'?t|\s+not)\s+(?:mention|cover|say|address|include|get\s+to)|did(?:n'?t|\s+not)\s+(?:get|have)\s+(?:the\s+)?(?:time|a\s+chance)\s+to\s+(?:mention|cover|say|address|include|reach|make|get\s+to)|(?:have|has|had)(?:n'?t|\s+not|\s+never)\s+(?:mentioned|covered|said|addressed|included|got\s+to)|never\s+(?:mentioned|covered|said|addressed|included|got\s+(?:around\s+)?to)|ran\s+out\s+of\s+time\s+before)\b/i;
const PASSIVE_CLAIM = /(\S+(?:\s+\S+){0,4}?)\s+((?:was|were|got)(?:n'?t|\s+not|\s+never)?|(?:has|have|had)(?:n'?t|\s+not|\s+never)?\s+been|went)\s+((?:(?:never|not|entirely|completely|totally)\s+)?)(missed|skipped|forgotten|omitted|overlooked|left\s+out|unmentioned|mentioned|covered|said|addressed|included)\b/gi;
// (e) an omission verb whose object is a point ("…missed two of your chosen points", "skipped point 2").
const OBJECT_POINT_CLAIM = /\b(?:missed|skipped|forgot|omitted|overlooked)\s+(?:(?:the|a|an|your|my|our|their|its|one|two|three|four|five|several|some|all|every|each|both|of|chosen|selected|key|main|first|second|third|fourth|last|final|strongest|focus|\d+)\s+){0,4}points?\b/i;
const PRESENT_MISSING = /(\S+(?:\s+\S+){0,2})\s+(?:is|are|was|were|still)\s+(?:still\s+)?missing\b|\bmissing\s+((?:\S+\s+){0,2}\S+)/i;
/** A negator anywhere in the clause makes an omission statement's polarity uncertain (denial, or a negated cause). */
const NEGATOR = /\b(?:no|nothing|none|neither|nor|not\s+(?:a|one|any|a\s+single))\b/i;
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
export function omissionClaimVerdict(o: { well: string; next: string; labels: readonly string[] | null }): Verdict & { form: OmissionForm } {
    const labelWords = (o.labels ?? []).flatMap((label) => norm(label).split(/[^a-z0-9']+/).filter((w) => w.length >= 4 && !STOPWORDS.has(w)));
    const names = (text: string) => labelWords.some((w) => new RegExp(`\\b${w}`).test(norm(text)));
    const clauses = `${o.well}. ${o.next}`.split(/[.;!?]+/).map((c) => c.trim()).filter(Boolean);
    let form = 'none' as OmissionForm;
    const rank: Record<OmissionForm, number> = { none: 0, unrelated: 1, unknown_point: 2, ambiguous: 2, present_point: 3, implied_point: 3, past_claim: 4 };
    const take = (f: OmissionForm) => { if (rank[f] > rank[form]) form = f; };
    for (const clause of clauses) take(clauseOmissionForm(clause, o.labels !== null && labelWords.length > 0, names));
    if (form === 'past_claim' || form === 'implied_point' || form === 'present_point') {
        return { status: 'FAIL', form, detail: `the advice asserts an omission (${form}); the matcher cannot know a point was missed` };
    }
    if (form === 'unknown_point') return { status: 'HOLD', form, detail: 'omission wording, but no point labels to tell whether it concerns a chosen point' };
    if (form === 'ambiguous') return { status: 'HOLD', form, detail: 'omission wording whose target or polarity is uncertain; held, not judged' };
    return { status: 'PASS', form, detail: form === 'unrelated' ? 'omission wording, but not about any chosen point' : 'no omission wording' };
}

type SessionsClient = {
    from(table: 'sessions'): {
        select(cols: string): { eq(c: string, v: string): { in(c: string, v: string[]): PromiseLike<{ data: unknown[] | null; error: { code?: string } | null }> } };
    };
};

/**
 * Both takes' saved pairs and word counts, read after the second take's coaching has had time to save (bounded). A pair
 * that never saved reads null, so the comparison HOLDs rather than passing on absence.
 */
export async function readTwoTakesCoaching(admin: SessionsClient, uid: string, firstId: string, secondId: string, boundMs = 180_000): Promise<{
    first: { well: string; next: string } | null; second: { well: string; next: string } | null; evidenceDiffers: boolean | null;
}> {
    const pair = (raw: unknown) => {
        const v = raw as { what_worked?: unknown; what_to_try_next?: unknown } | null;
        return typeof v?.what_worked === 'string' && typeof v?.what_to_try_next === 'string' && v.what_worked.trim() && v.what_to_try_next.trim()
            ? { well: v.what_worked.trim(), next: v.what_to_try_next.trim() } : null;
    };
    const deadline = Date.now() + boundMs;
    for (;;) {
        const { data, error } = await admin.from('sessions').select('id,ai_suggestions,total_words').eq('user_id', uid).in('id', [firstId, secondId]);
        if (error) throw new Error(`saved coaching read failed (fail closed): ${error.code ?? 'unknown'}`);
        const rows = (data ?? []) as Array<{ id: string; ai_suggestions: unknown; total_words: unknown }>;
        const a = rows.find((r) => r.id === firstId);
        const b = rows.find((r) => r.id === secondId);
        const first = pair(a?.ai_suggestions ?? null);
        const second = pair(b?.ai_suggestions ?? null);
        if ((first && second) || Date.now() >= deadline) {
            const wa = typeof a?.total_words === 'number' ? a.total_words : null;
            const wb = typeof b?.total_words === 'number' ? b.total_words : null;
            return { first, second, evidenceDiffers: wa === null || wb === null ? null : wa !== wb };
        }
        await new Promise((r) => setTimeout(r, 5_000));
    }
}
