/**
 * Focus Points meaning matcher — the decision logic (pure, model-agnostic).
 *
 * Ported from the on-device prototypes v2 (`nliCoverage.ts`) and v3 (`v3Coverage.ts`) in the private
 * focus-points-semantics evidence folder. The model is INJECTED as `nli(premise, hypothesis)`, so these rules
 * are unit-testable with a fake and the worker only has to answer one question per pair.
 *
 * Rules (fixed before the held-out runs; do not tune them against a held-out set):
 *   - The transcript is split into CLAUSES on `; but while whereas however`, so a contrast is judged on its own.
 *   - Each point splits into claims (`splitClaims`). Each claim becomes a hypothesis; an imperative claim is
 *     read as "We will <claim>".
 *   - Windows = each clause, plus an adjacent clause PAIR only where neither clause alone entails the claim
 *     (a claim spread over two clauses).
 *   - A claim is SUPPORTED when P(entailment) >= ENTAIL_THRESHOLD in its EARLIEST such window; WEAK when its
 *     best P(entailment) >= WEAK_THRESHOLD (a claim given the shared verb also needs a word specific to it).
 *   - Deterministic guard: a number/month CONTRADICTION found by the rules vetoes the model's support.
 *   - A claim whose ACTION is entailed on its own, but whose closing duration or date was not said, is WEAK (2026-12-24).
 *     The action must pass the same threshold and guards.
 *   - A window that gives the claim's duration or date a DIFFERENT value is never evidence for it, at any model score.
 *     One that names only times of another kind ("in June" for "for two weeks") can show the action, never the whole claim.
 *   - A claim TAKEN BACK in the same sentence ("... for two weeks, but we rejected that") is not support: when "but" or "however"
 *     follows the supporting clause, the whole sentence must not contradict the claim (2026-12-27). The same goes for a correction in
 *     a later sentence: a refusal of what was just said ("Scratch that", "We decided not to do it"), or a sentence that opens as a
 *     correction ("Actually, ...") and contradicts the claim. A plain later negative is NOT one: "With the board, updates won't get
 *     lost" is how a speaker answers "Updates get lost". Said again properly afterwards, the claim counts from there.
 *   - While recording, the last clause heard is usually cut off mid-sentence, so it needs LIVE_TAIL_THRESHOLD to turn a point green;
 *     the next words, or the saved check, judge it as usual (2026-12-27).
 *   - Point COVERED when every claim is supported — it landed at the moment the LAST claim is first supported;
 *     PARTIAL when any claim is supported or weak; else MISSING.
 *   - Subject / attribution guards on the supporting clause (v3):
 *       first-person or imperative claim + a third party leading the clause      → no credit (missing);
 *       a claim that names nobody + an outside party leading the clause (colleagues are not one) → no credit (missing);
 *       group claim (customers / managers) + a different group leading the clause → no credit (missing);
 *       a bare "they / them / it" leading the clause                             → at most partial;
 *       a reported view ("X claims / says / asked …")                            → no credit (missing).
 *     One narrow exception (2026-12-24): in a clause pair, a party that is the OBJECT of the speaker's own sentence, cut
 *     off after its verb ("we will pilot. The board with one team…"), is not a third party (`continuesOwnObject`).
 *
 * NOT IN THIS VERSION — "couldn't verify". The prototype's v3 also gated every point on transcript reliability
 * (two local STT models agreeing) and showed "couldn't verify" instead of red. That gate, its UI state and its
 * persistence are out of scope here: an unreliable transcript is matched like any other. Partial ("yellow")
 * persistence also waits on a separate migration; this module only produces the existing coverage shape.
 *
 * Contract kept from the keyword matcher: NO coverage result without a local transcript quote. Every covered or
 * partial result carries `evidence` = verbatim transcript segment text + that segment's start time; a point whose
 * evidence cannot be attributed is reported missing rather than guessed.
 */
import type { TalkingPointCoverage, TranscriptSegment } from '@/services/rehearsal/outcomeScorecard';
import { claimsOf, claimWithoutTime, continuesOwnObject, contradictsTime, namesOnlyOtherTimes, numberOrMonthVeto,
    sameTimeSaid, saysOnlySomeTimes, sharesSpecificWord, timeFragment } from './meaningClaims';

export interface NliScores {
    /** P(entailment) for premise ⇒ hypothesis, 0..1. */
    entail: number;
    /** P(contradiction), 0..1. Reported for transparency; the decision rules use entailment only (as measured). */
    contradict: number;
}

/** One model question. Must reject (not resolve) when it cannot answer, so the caller can fall back. */
export type NliFn = (premise: string, hypothesis: string) => Promise<NliScores>;

export const ENTAIL_THRESHOLD = 0.7;
export const WEAK_THRESHOLD = 0.3;
/** Measured on cut-off sentences: 0.73-0.85 before the point's last detail is said, 0.97-0.99 once it is. */
export const LIVE_TAIL_THRESHOLD = 0.9;
/** Measured on "X, but ...": 0.92-0.998 when X is taken back, up to 0.71 for a harmless "but". */
export const TAKEN_BACK_THRESHOLD = 0.9;

type ClaimStateKind = 'supported' | 'weak' | 'absent' | 'contradicted';

/** A clause of the transcript, remembering which original segment(s) it came from. */
interface Window {
    text: string;
    startSec: number;
    /** Indexes into the sorted, non-empty segment list. One for a clause, one or two for a clause pair. */
    sources: number[];
    /** A clause pair's own clauses, so each keeps its guard verdict (a bare-pronoun clause caps the point at partial). */
    parts?: string[];
    /** The whole sentence, when "but" or "however" follows this clause: it may take the clause back. */
    contrast?: string;
    /** The next clause plainly refuses this one ("Scratch that."). */
    refused?: boolean;
    /** Later clauses that open as a correction, without the opening words. */
    corrections?: string[];
    /** What this clause itself says, when it opens as a correction. */
    said?: string;
    /** The last clause heard so far in a recording that is still going. */
    tail?: boolean;
}

interface ClaimState {
    claim: string;
    state: ClaimStateKind;
    atSec: number | null;
    entail: number;
    /** The supporting window (clause or clause pair) — the text the subject guards read. */
    window?: Window;
    /** Entailed only by windows the subject/attribution guards reject (another party, a reported view). */
    guardRejected?: boolean;
    /** Something that supported the claim was taken back later. */
    takenBack?: boolean;
}

// Sentence boundaries split too (Codex P2 on #1995): the Private post-Stop path hands over ONE whole-take segment, so
// "Jordan says X. X." must be two candidates — a decimal ("3.5") has no space after the point and never splits.
const CLAUSE_SPLIT = /(?<=[.!?])\s+(?=\S)|\s*;\s*|,?\s+but\s+|,?\s+while\s+|,?\s+whereas\s+|,?\s+however,?\s+/i;

const TAKES_BACK = /\b(but|however)\b/i;
/** Plain refusals of what was just said, which the model often reads as no contradiction at all. */
const RETRACTION = /^(we|i|they)('ve| have)? (rejected|dropped|cancell?ed|abandoned|scrapped) (it|that|this)\b|\bdecided (not to do|against) (it|that|this)\b|^(we|i) (will not|won't)[.]?$|^(it|that|this) (will not|won't|is not going to|isn't going to) happen\b/i;
/** Words that cancel the clause before them, whatever follows. */
const CANCEL = /\b(scratch|strike|forget) that\b|\bnever ?mind\b|\bi take that back\b/i;
const CORRECTION = /^((no|sorry|wait|ok|okay|well)[,.]\s*|(actually|sorry|correction|on second thought|scratch that|strike that|forget that|never ?mind|i take that back)\b[\s,.:;-]*)+/i;
/** Whether the latest words may take back something said before, so a live check should look at confirmed points again. */
export const mayTakeBack = (text: string): boolean => text.slice(-200).split(CLAUSE_SPLIT)
    .some((t) => CORRECTION.test(t.trim()) || CANCEL.test(t) || RETRACTION.test(t.trim())) || TAKES_BACK.test(text.slice(-200));

/** Tie each correction to the clauses it can take back: a refusal to the one before it, an "Actually, ..." to all before it. */
function markCorrections(wins: Window[]): Window[] {
    wins.forEach((win, i) => {
        const opening = CORRECTION.exec(win.text)?.[0] ?? '';
        const said = win.text.slice(opening.length).trim();
        if (i > 0 && (CANCEL.test(opening) || RETRACTION.test(said))) wins[i - 1].refused = true;
        if (opening && said) win.said = said;
        if (opening && said) for (const earlier of wins.slice(0, i)) (earlier.corrections ??= []).push(said);
    });
    return wins;
}

/** Split every segment into clauses; each clause keeps its segment's start time and index. */
function toClauses(segments: TranscriptSegment[]): Window[] {
    return segments.flatMap((s, index) => {
        const out: Window[] = [];
        const separators = new RegExp(CLAUSE_SPLIT.source, 'gi');
        let from = 0;
        let joined: string | null = null;
        const add = (to: number, separator: string) => {
            const text = s.text.slice(from, to).trim();
            if (!text) return;
            if (joined !== null && out.length > 0) out[out.length - 1].contrast = `${out[out.length - 1].text}${joined}${text}`;
            out.push({ text, startSec: s.startSec, sources: [index] });
            joined = TAKES_BACK.test(separator) ? separator : null;
        };
        for (let m = separators.exec(s.text); m; m = separators.exec(s.text)) {
            add(m.index, m[0]);
            from = m.index + m[0].length;
        }
        add(s.text.length, '');
        return out;
    });
}

const usableSegments = (segments: TranscriptSegment[]): TranscriptSegment[] => segments
    .filter((s) => typeof s?.text === 'string' && s.text.trim().length > 0 && Number.isFinite(s.startSec))
    .sort((a, b) => a.startSec - b.startSec);

/** Exactly what a check of these segments reads, in order. Two texts with the same list get the same questions. */
export const judgedClauses = (segments: TranscriptSegment[]): string[] => toClauses(usableSegments(segments)).map((c) => c.text);

const IMPERATIVE = new Set(['keep', 'launch', 'hire', 'cut', 'reduce', 'grow', 'move', 'train', 'measure', 'pilot', 'raise', 'add',
    'build', 'ship', 'answer', 'review', 'increase', 'decrease', 'improve', 'start', 'stop', 'test', 'use', 'make', 'create', 'deliver',
    'invite', 'share', 'focus', 'hold', 'run', 'track', 'set', 'cap', 'limit', 'expand', 'fix', 'replace', 'remove', 'switch']);

/** A claim as an NLI hypothesis. An imperative claim ("Hire two engineers") is read as "We will hire two engineers." */
export function toHypothesis(claim: string): string {
    const c = claim.trim().replace(/[.]+$/, '');
    const first = c.split(/\s+/)[0].toLowerCase();
    return (IMPERATIVE.has(first) ? 'We will ' + c[0].toLowerCase() + c.slice(1) : c) + '.';
}

/**
 * Whether a point may have been made across a cut in the speech, read by the model from up to two sentences on each side together. This only
 * decides that the audio is worth hearing again: it never marks a point, and what is heard then passes every rule below.
 */
export async function mayCrossCut(points: string[], before: string, after: string, nli: NliFn): Promise<boolean> {
    const near = judgedClauses([{ text: before, startSec: 0 }]).slice(-2).reverse();
    const next = judgedClauses([{ text: after, startSec: 0 }]).slice(0, 2);
    const across = near.flatMap((_, i) => next.map((__, k) => [...near.slice(0, i + 1).reverse(), ...next.slice(0, k + 1)].join(' ')));
    for (const text of across) for (const point of points) if ((await nli(text, toHypothesis(point))).entail >= WEAK_THRESHOLD) return true;
    return false;
}

interface ClaimSearch {
    /** The best allowed window that entails the hypothesis, if any. */
    hit?: { win: Window; e: number };
    singles: { win: Window; e: number }[];
    maxE: number;
    guardRejected: boolean;
    takenBack: boolean;
}

/**
 * Where one hypothesis is entailed. `verdict` is the subject/attribution guard for ONE candidate window: a window it
 * rejects (a reported view, another party) never supports the claim, so a later valid window is still considered (Codex P2
 * on #1995). `guardRejected` records that the claim WAS entailed, but only by rejected windows.
 */
async function searchWindows(claim: string, hypothesis: string, wins: Window[], nli: NliFn,
    verdict: (text: string) => 'missing' | 'partial' | null): Promise<ClaimSearch> {
    const allowed = (text: string) => verdict(text) !== 'missing';
    // Fully attributed: neither the window nor any clause of a pair reads as a bare pronoun (which caps a point at partial).
    const full = (win: Window) => [win.text, ...(win.parts ?? [])].every((text) => verdict(text) === null);
    const singles: { win: Window; e: number }[] = [];
    const bar = (win: Window) => (win.tail ? LIVE_TAIL_THRESHOLD : ENTAIL_THRESHOLD);
    // Asked only about a clause that would otherwise count, so an ordinary take costs no extra question.
    let dropped = false;
    const contrasted = async (win: Window) => win.contrast !== undefined && (RETRACTION.test(win.contrast.slice(win.text.length).replace(/^\W*(but|however)\W*/i, ''))
        || (await nli(win.contrast, hypothesis)).contradict >= TAKEN_BACK_THRESHOLD);
    const corrected = async (win: Window) => {
        for (const said of [...(win.corrections ?? []), ...(win.said ? [win.said] : [])]) if ((await nli(said, hypothesis)).contradict >= TAKEN_BACK_THRESHOLD) return true;
        return false;
    };
    const takenBack = async (win: Window) => {
        const back = win.refused === true || await contrasted(win) || await corrected(win);
        dropped ||= back;
        return back;
    };
    for (const win of wins) {
        const e = (await nli(win.text, hypothesis)).entail;
        singles.push({ win, e: e >= bar(win) && await takenBack(win) ? 0 : e });
    }
    const entailedSingles = singles.filter((x) => x.e >= bar(x.win));
    const allowedSingles = entailedSingles.filter((x) => allowed(x.win.text));
    const fullSingle = allowedSingles.find((x) => full(x.win));
    let guardRejected = entailedSingles.length > 0 && allowedSingles.length === 0;
    const pairHits: { win: Window; e: number }[] = [];
    // Earliest evidence (deferred Codex P2 on #1995): a pair completing the claim before a later single repeats it is the
    // first coverage. Pairs after the earliest FULLY attributed single cannot beat it, so the search stops there.
    for (let i = 1; i < wins.length && wins[i].startSec < (fullSingle?.win.startSec ?? Infinity); i++) {
        if (singles[i - 1].e >= bar(wins[i - 1]) || singles[i].e >= bar(wins[i]) || wins[i - 1].refused || await contrasted(wins[i - 1])) continue;
        const [first, second] = [wins[i - 1].text, wins[i].text];
        const text = first + ' ' + second;
        const e = (await nli(text, hypothesis)).entail;
        // Both clauses must pass the attribution guards on their own (Codex P2 on #1995): the guard reads a clause's leading
        // words, so a later "Competitors do that in March" would otherwise ride on the speaker's first clause.
        const party = OTHER_PARTIES.exec(leadOf(second))?.[0];
        const ownObject = !allowed(second) && party !== undefined && continuesOwnObject(claim, party, first, second);
        if (e >= bar(wins[i]) && !(allowed(text) && allowed(first) && (allowed(second) || ownObject))) {
            guardRejected = true;
            continue;
        }
        if (e >= bar(wins[i]) && !await takenBack(wins[i])) {
            const sources = Array.from(new Set([...wins[i - 1].sources, ...wins[i].sources]));
            // Stamped at the start of the clause that completes the claim (prototype v2).
            const win = { text, startSec: wins[i].startSec, sources, parts: ownObject ? [first] : [first, second] };
            pairHits.push({ win, e });
            if (full(win)) break;
        }
    }
    // Review of #2006: fully attributed support beats a bare-pronoun window at any time (a later explicit statement must not
    // be capped by an earlier "They do that…"); within the same level the earliest window wins.
    const candidates = [...allowedSingles, ...pairHits].sort((a, b) => a.win.startSec - b.win.startSec);
    const hit = candidates.find((x) => full(x.win)) ?? candidates[0];
    return { hit, singles, maxE: Math.max(0, ...singles.map((x) => x.e), pairHits[0]?.e ?? 0), guardRejected, takenBack: dropped };
}

/** The same search over several runs of neighbouring clauses, read as one: the best fully attributed window, else the earliest. */
async function searchRuns(claim: string, runs: Window[][], nli: NliFn, verdict: (text: string) => 'missing' | 'partial' | null): Promise<ClaimSearch> {
    const found: ClaimSearch[] = [];
    for (const run of runs) found.push(await searchWindows(claim, toHypothesis(claim), run, nli, verdict));
    const hits = found.flatMap((x) => x.hit ?? []);
    const full = (win: Window) => [win.text, ...(win.parts ?? [])].every((text) => verdict(text) === null);
    return { hit: hits.find((x) => full(x.win)) ?? hits[0], singles: found.flatMap((x) => x.singles),
        maxE: Math.max(0, ...found.map((x) => x.maxE)), guardRejected: found.some((x) => x.guardRejected), takenBack: found.some((x) => x.takenBack) };
}

async function judgeClaim({ text: claim, verbAdded }: ReturnType<typeof claimsOf>[number], wins: Window[], nli: NliFn,
    verdict: (text: string) => 'missing' | 'partial' | null): Promise<ClaimState> {
    const allowed = (text: string) => verdict(text) !== 'missing';
    // A window (or a fragment right after it) that gives the claim another duration or date is a wrong detail, so it is left out
    // before the model's score is read. Leaving one out must never make its neighbours look adjacent, so the rest are searched in runs.
    const wrongTime = (i: number) => contradictsTime(claim, wins[i].text)
        || (!sameTimeSaid(claim, wins[i].text) && contradictsTime(claim, timeFragment(wins[i + 1]?.text)));
    const runs: Window[][] = [[]];
    wins.forEach((win, i) => { if (wrongTime(i)) runs.push([]); else runs[runs.length - 1].push(win); });
    // A window that names only times of another kind can't prove the whole claim; its action is judged on its own below (Sam 2026-12-24).
    // Nor can one that gives one of the claim's two times ("to three days" of "from ten days to three days"): that is part of it.
    const NOTHING = { entail: 0, contradict: 0 };
    const wholeClaim: NliFn = async (premise, hypothesis) =>
        (namesOnlyOtherTimes(claim, premise) || saysOnlySomeTimes(claim, premise) ? NOTHING : nli(premise, hypothesis));
    const { hit, singles, maxE, guardRejected, takenBack } = await searchRuns(claim, runs, wholeClaim, verdict);
    if (numberOrMonthVeto(claim, wins)) return { claim, state: 'contradicted', atSec: null, entail: maxE };
    if (hit) return { claim, state: 'supported', atSec: hit.win.startSec, entail: hit.e, window: hit.win };
    if (guardRejected) return { claim, state: 'absent', atSec: null, entail: maxE, guardRejected: true, takenBack };
    // Weak evidence passes the same attribution guards (Codex P2 on #1995): someone else's tentative view is never
    // partial coverage of the speaker's point, because any evidence is persisted as detected.
    // A claim that was given the shared verb must also share a word specific to it (2026-12-24). Below the support threshold the
    // model gives such a claim 0.3-0.4 on unrelated sentences, which marked a point nobody had started on. Full support, and
    // every other claim, needs no shared word.
    const weakCandidates = singles.filter((x) => allowed(x.win.text) && (!verbAdded || sharesSpecificWord(claim, x.win.text)));
    const maxAllowed = Math.max(0, ...weakCandidates.map((x) => x.e));
    if (maxAllowed >= WEAK_THRESHOLD) {
        const best = weakCandidates.find((x) => x.e === maxAllowed);
        return { claim, state: 'weak', atSec: best?.win.startSec ?? null, entail: maxAllowed, window: best?.win, takenBack };
    }
    // The action without its closing duration or date. With one of the claim's two times said, this is what the model can confirm:
    // it never accepts the whole claim from half of it.
    const core = claimWithoutTime(claim);
    const action = core === null ? null : (await searchRuns(core, runs, nli, verdict)).hit;
    if (action) return { claim, state: 'weak', atSec: action.win.startSec, entail: action.e, window: action.win, takenBack };
    return { claim, state: 'absent', atSec: null, entail: maxE, takenBack };
}

// ── Subject / attribution guards (prototype v3) ─────────────────────────────────────────────────────────────
// customers and users are one audience in rehearsal speech ("users" vs "customers" is not a wrong group)
const GROUPS: Record<string, RegExp> = {
    audience: /\b(customers?|clients?|buyers?|shoppers?|users?|people who buy|those who buy|people using|people who use|those who use)\b/i,
    manager: /\b(managers?)\b/i,
};
const OTHER_PARTIES = /\b(competitors?|rivals?|other (companies|teams|firms|vendors)|many (companies|teams|firms)|some (companies|teams|firms)|someone|somebody|others|investors?|staff|employees|engineers?|designers?|developers?|executives?|vendors?|partners?|analysts?|sales (staff|team|people|reps?)|(?<!our )the [a-z]+ team|the board)\b/i;
/** People who may be the speaker's own colleagues. For a point that names nobody ("People are burning out") they are who it is about, so the
 *  model judges the sentence. Any other point ("We…", a named group or party) still reads them as somebody else. */
const COLLEAGUES = /\b(staff|employees|engineers?|designers?|developers?|sales (staff|team|people|reps?))\b/gi;
// Singular first person is the speaker too (deferred Codex P2 on #1995: "I need two engineers in March").
const FIRST_PERSON_CLAIM = /^(we|our|us|i|my|me)\b/i;
const IMPERATIVE_START = /^(keep|launch|hire|cut|reduce|grow|move|train|measure|pilot|raise|add|build|ship|answer|review|increase|decrease|improve|start|stop|test|use|make|create|deliver|invite|share|focus|hold|run|track|set|cap|limit|expand|fix|replace|remove|switch)\b/i;
// A clause that REPORTS someone else's view ("a competitor claims…", "someone asked…") never credits the speaker.
const REPORTED = /^(?!we\b|i\b)(a |an |the |our |some |many )?[a-z ]{0,30}?\b(claims?|says?|said|thinks?|believes?|suggests?|suggested|asked|argues?|argued)\b/i;
const BARE_PRONOUN = /^(they|them|it)\b/i;

type ClaimSubject = { kind: 'first' } | { kind: 'group'; group: string } | { kind: 'party'; party: string } | { kind: 'other' };

/** Boards of directors aside, a board can be the subject a point is about ("A shared board assigns an owner"). For that claim
 *  "On the board, every task has an owner" is the same subject, not another party. A first-person or imperative claim ("Pilot the
 *  board") keeps the guard: the board acting is not the speaker doing it. */
const boardIsOwnSubject = (point: string, claim: string, subj: ClaimSubject): boolean => subj.kind === 'other'
    && [claim, point].some((text) => /\bboard\b/i.test(text.trim().split(/\s+/).slice(0, 3).join(' ')));

/** "Engineers" and "engineer" are the same actor. */
const partyKey = (text: string): string => text.toLowerCase().split(/\s+/).map((w) => w.replace(/s$/, '')).join(' ');

function claimSubject(point: string): ClaimSubject {
    const p = point.trim();
    if (FIRST_PERSON_CLAIM.test(p) || IMPERATIVE_START.test(p)) return { kind: 'first' };
    const leadWords = p.split(/\s+/).slice(0, 3).join(' ');
    for (const [g, re] of Object.entries(GROUPS)) if (re.test(leadWords)) return { kind: 'group', group: g };
    // An explicitly named third party ("Engineers need faster builds") is that actor, not the speaker's own team.
    const party = OTHER_PARTIES.exec(leadWords);
    if (party) return { kind: 'party', party: partyKey(party[0]) };
    return { kind: 'other' };
}

/** Leading subject of a clause: its first five words (before most verbs in rehearsal speech). */
const leadOf = (text: string): string => text.trim().split(/\s+/).slice(0, 5).join(' ');

/**
 * v3 guards for ONE candidate window of ONE claim: `missing` rejects the window, `partial` caps the point, null passes.
 *
 * Each claim is judged against ITS OWN subject ("Customers want X and managers need Y" has two), falling back to the
 * point's subject only when the claim names none. A reported view ("a competitor claims…") never substitutes for a
 * direct claim, but a claim that itself asks for a report ("Users report that…") is credited by that report, from the same
 * group (the group guard still applies). A named third party ("Engineers…") is credited only by that same party.
 */
function windowVerdict(point: string, claim: string, text: string): 'missing' | 'partial' | null {
    const own = claimSubject(claim);
    const subj = own.kind === 'other' ? claimSubject(point) : own;
    const quote = text.trim();
    const lead = boardIsOwnSubject(point, claim, subj) ? leadOf(quote).replace(/\bthe board\b/gi, 'it') : leadOf(quote);
    if (BARE_PRONOUN.test(quote)) return 'partial';
    if (REPORTED.test(quote) && !REPORTED.test(claim.trim())) return 'missing';
    // An imperative clause ("Hire two engineers…") is the speaker's own plan, as `toHypothesis` reads it: a third party
    // there is its OBJECT, not its subject (Codex P2 on #1995).
    const ownTeam = /\b(our|we|us|i|my|me)\b/i.test(lead) || IMPERATIVE_START.test(quote);
    // a claim without an explicit group is about the speaker's own team/process (e.g. "Security review happens…")
    if (subj.kind === 'first' && OTHER_PARTIES.test(lead) && !ownTeam) return 'missing';
    // "Engineers at a competitor…" still names another party once the colleague word is set aside.
    if (subj.kind === 'other' && OTHER_PARTIES.test(lead.replace(COLLEAGUES, '')) && !ownTeam) return 'missing';
    if (subj.kind === 'group') {
        const otherGroup = Object.entries(GROUPS).some(([g, re]) => g !== subj.group && re.test(lead));
        if (otherGroup || (OTHER_PARTIES.test(lead) && !GROUPS[subj.group].test(lead))) return 'missing';
    }
    if (subj.kind === 'party') {
        const named = OTHER_PARTIES.exec(lead);
        const sameParty = named !== null && partyKey(named[0]) === subj.party;
        const anyGroup = Object.values(GROUPS).some((re) => re.test(lead));
        if (!sameParty && (named !== null || anyGroup || ownTeam)) return 'missing';
    }
    return null;
}

/** Verbatim transcript text for a window: the full original segment(s) it came from. */
function quoteFor(win: Window, segments: TranscriptSegment[]): string {
    return win.sources.map((i) => segments[i]?.text.trim() ?? '').filter(Boolean).join(' ');
}

/** While recording, a point that is not (or no longer) made because the speaker took it back says so. */
export type LiveCoverage = TalkingPointCoverage & { takenBack?: boolean };

/** Score ONE point. `segments` must already be sorted and non-empty-text. */
async function scorePoint(point: string, segments: TranscriptSegment[], wins: Window[], nli: NliFn, live: boolean): Promise<LiveCoverage> {
    const claims: ClaimState[] = [];
    // Only a live check says so: the saved result keeps its exact shape.
    const missing = (): LiveCoverage => ({ point, status: 'missing', matchRatio: 0, ...(live && claims.some((c) => c.takenBack) ? { takenBack: true } : {}) });
    const claimTexts = claimsOf(point);
    if (claimTexts.length === 0 || wins.length === 0) return missing();

    for (const claim of claimTexts) {
        claims.push(await judgeClaim(claim, wins, nli, (text) => windowVerdict(point, claim.text, text)));
    }
    // A claim entailed only by rejected windows (another party, a reported view) still rejects the point, as before.
    if (claims.some((c) => c.guardRejected)) return missing();
    const supportedCount = claims.filter((c) => c.state === 'supported').length;
    // Internal transparency value for the meaning engine: the fraction of the point's claims supported.
    const matchRatio = supportedCount / claims.length;

    let status: 'covered' | 'partial' | 'missing';
    let anchor: ClaimState | undefined;
    if (supportedCount === claims.length) {
        status = 'covered';
        // landed = the moment the LAST claim is first supported
        anchor = claims.reduce((a, b) => ((b.atSec ?? 0) > (a.atSec ?? 0) ? b : a));
    } else if (claims.some((c) => c.state === 'supported' || c.state === 'weak')) {
        status = 'partial';
        const timed = claims.filter((c) => c.atSec !== null);
        anchor = timed.length ? timed.reduce((a, b) => ((b.atSec ?? 0) < (a.atSec ?? 0) ? b : a)) : undefined;
    } else {
        return { ...missing(), matchRatio };
    }

    // A chosen window that only passes with a bare pronoun ("They want…") caps the point at partial.
    // A pair keeps each clause's own verdict (deferred Codex P2 on #1995): "We will hire two engineers. They do that in March."
    // reads as covered only on the concatenation, so the bare-pronoun clause must still cap it.
    const pronounOnly = claims.some((c) => c.state === 'supported' && c.window
        && [c.window.text, ...(c.window.parts ?? [])].some((text) => windowVerdict(point, c.claim, text) === 'partial'));
    if (pronounOnly && status === 'covered') status = 'partial';

    if (!anchor?.window || anchor.atSec === null) return { ...missing(), matchRatio };
    const quote = quoteFor(anchor.window, segments);
    if (!quote) return { ...missing(), matchRatio };
    return { point, status, matchRatio, evidence: { quote, timestampSec: anchor.atSec },
        ...(live && status !== 'covered' && claims.some((c) => c.takenBack) ? { takenBack: true } : {}) };
}

/**
 * Meaning-based coverage for every point, in point order (same shape as `mapTalkingPointCoverage`).
 * Rejects if `nli` rejects — the caller owns the fallback to the keyword matcher.
 */
export async function computeMeaningCoverage(
    points: string[],
    segments: TranscriptSegment[],
    nli: NliFn,
    { live = false }: { live?: boolean } = {},
): Promise<LiveCoverage[]> {
    const segs = usableSegments(segments);
    const wins = markCorrections(toClauses(segs));
    if (live && wins.length > 0) wins[wins.length - 1].tail = true;
    const cache = new Map<string, Promise<NliScores>>();
    const memo: NliFn = (premise, hypothesis) => {
        const key = premise + '\u0000' + hypothesis;
        let hit = cache.get(key);
        if (!hit) { hit = nli(premise, hypothesis); cache.set(key, hit); }
        return hit;
    };
    const out: LiveCoverage[] = [];
    for (const point of points) out.push(await scorePoint(point, segs, wins, memo, live));
    return out;
}
