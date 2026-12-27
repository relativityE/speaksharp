/**
 * J3.b — AUTOMATED COACHING JUDGE (PO 2026-11-29: "This is what a bot needs to run similar to nightly regression … If you
 * know you need some output to decide or judge success, instrument it").
 *
 * Replaces the named human check "Focus coaching helps cover the chosen points" and the keyword-only HOLD of "Focus coaching
 * refers to an open point" for fixtures that carry a versioned rubric. The judge scores the live coaching phrases with the
 * app's OWN served NLI model (the pinned `nli-deberta-v3-xsmall` bytes, through the app's own served meaning worker) in an
 * ISOLATED browser context after the journey's timing-sensitive steps: no product consent, flag, cache or Gemini call is
 * touched in the journey's own context. A stalled scorer is cancelled by closing that context, so cleanup keeps its time.
 *
 * Rubric v2 (review of #2009 at 918f676c):
 *   - "refers to an open point": at least ONE phrase gives ACTIONABLE advice for an open point. Only action hypotheses count
 *     (a topic hypothesis let a bare point echo through, so none is used).
 *   - grounding, judged PER PHRASE (one good phrase never excuses the other): a phrase must not claim what the speech did not
 *     say (fixture-specific unsupported patterns), must not be contradicted by the take's saved transcript (served NLI), and
 *     "what worked" must name something this speech contains (fixture anchors), the Edge evaluator's own grounding approach.
 *   - "what worked" also needs POSITIVE support (v3): every content word is in the saved transcript or ordinary evaluative
 *     wording; a neutral made-up detail ("the board's red labels", contradiction 0.01) is HOLD, never PASS. PO 2026-12-26, J3.b: an unsaid ordinary praise word (closed list) is counted for review and passes.
 *   - "helps cover the chosen points" = refers PASS + both phrases grounded + no unsupported omission claim.
 * Missing or unreadable evidence is HOLD, never PASS.
 *
 * Content-free receipt: rows carry only closed verdicts, the rubric version, criterion ids and scores. The exact input and
 * output go only to the short-lived review artifact (synthetic fixture only; GitHub artifact access follows repository access).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@playwright/test';
import type { Verdict } from './rwtAcceptance';
import type { CoachingExchange } from './coachingGenerationTap';
import { providerAttemptsSummary, type CoachingFailureEvidence } from './coachingExternal';
import { readSavedPromptObservation } from './rwtCoachingCollector';
import { recomputeCoachingPromptSha256, savedCoachingContext } from './rwtCoachingEvidence';
import { unsaidDetails, type DetailSources } from '../../../backend/supabase/functions/get-ai-suggestions/transcriptDetailGuard';

/** The app's own pin list for the served meaning model (one authority; never copied). */
const pins = JSON.parse(readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../frontend/src/services/objective/meaning/meaningAssetPins.json'), 'utf8',
)) as { modelId: string; servedFrom: string; files: Array<{ path: string; sha256: string; bytes: number }> };

export const FOCUS_COACHING_HELPS_ROW = 'Focus coaching helps cover the chosen points';
export const FOCUS_COACHING_OPEN_POINT_ROW = 'Focus coaching refers to an open point';

export interface CoachingRubric {
    version: string;
    /** A phrase gives actionable advice for a point when its best action hypothesis entailment is at or above this. */
    threshold: number;
    /** Below this for every open point, the advice clearly misses them (FAIL); between floor and threshold is HOLD. */
    floor: number;
    /** Open point label (exactly as the fixture and rail name it) → criterion id → ACTION hypothesis. */
    points: Readonly<Record<string, Readonly<Record<string, string>>>>;
    grounding: Readonly<{
        /** Whole words or phrases of THIS speech; "what worked" must name at least one. */
        anchors: readonly string[];
        /** Case-insensitive patterns a "what worked" phrase may not claim (the speech never said them). */
        workedUnsupported: readonly string[];
        /** Case-insensitive patterns a "what to try next" phrase may not lean on (content the speech never had). */
        adviceUnsupported: readonly string[];
        /** P(contradiction | saved transcript ⊢ phrase) at or above this fails the phrase. */
        contradictionFail: number;
    }>;
}

/**
 * Versioned rubrics, keyed by fixture. Calibration (2026-11-29, served model on production e17647b1):
 *   action — point 3 accepted advice 0.97–0.99, point 4 0.84–0.99; every hard negative ≤ 0.11, INCLUDING the full point-label
 *            echoes ("Pilot the board with one team for two weeks." 0.10; "Measure missed deadlines…" 0.11), generic advice,
 *            covered-point advice and a past-tense echo. Dropped: the topic hypotheses (no action required) and two that let a
 *            bare echo (0.97) or wrong-subject advice (0.79) through.
 *   contradiction (saved transcript as premise) — grounded praise/advice ≤ 0.11 (one phrasing 0.56); fabricated "the whole
 *            company would start immediately" 0.90. Fabrications the transcript is merely silent on score neutral, so the
 *            unsupported patterns and anchors carry those.
 */
export const FOCUS_COACHING_RUBRICS: Readonly<Record<string, CoachingRubric>> = Object.freeze({
    focus_points_partial_tts: Object.freeze({
        version: 'focus-coaching-rubric-v3',
        threshold: 0.7,
        floor: 0.3,
        points: Object.freeze({
            'Pilot the board with one team for two weeks.': Object.freeze({
                p3_duration: 'The speaker should say how long the pilot will run.',
                p3_length: 'The advice suggests stating the length of the pilot.',
            }),
            'Measure missed deadlines and time spent on status requests.': Object.freeze({
                p4_track: 'The speaker should say how results will be tracked.',
            }),
        }),
        grounding: Object.freeze({
            anchors: Object.freeze(['handoff', 'updates', 'scattered', 'tools', 'board', 'owner', 'deadline', 'deadlines', 'pilot', 'team', 'teammates', 'task', 'tasks']),
            // The partial take never gave a duration, any measure, money or slides.
            workedUnsupported: Object.freeze(['\\bbudget', '\\bcosts?\\b', '\\bprice', '\\bslides?\\b', '\\binvestors?\\b', '\\brevenue',
                '\\bmetrics?\\b', '\\bmeasur', '\\btwo weeks\\b', '\\bduration\\b', '\\bhow long\\b']),
            adviceUnsupported: Object.freeze(['\\bbudget', '\\bcosts?\\b', '\\bprice', '\\bslides?\\b', '\\binvestors?\\b', '\\brevenue']),
            contradictionFail: 0.8,
        }),
    }),
});

export function coachingRubricFor(fixtureKey: string): CoachingRubric | null {
    return Object.prototype.hasOwnProperty.call(FOCUS_COACHING_RUBRICS, fixtureKey) ? FOCUS_COACHING_RUBRICS[fixtureKey] : null;
}

/** What the coaching step hands the judge. Raw text stays in memory and never enters a row. */
export interface FocusCoachingJudgeInput {
    well: string;
    next: string;
    labels: readonly string[];
    statuses: readonly (string | null)[];
    /** The existing omission-claim row's verdict for the same pair. */
    omission: Verdict;
    /** This take's saved transcript (the speech the advice must not contradict); null when it could not be read. */
    transcript: string | null;
    /** How the bounded transcript read ended (`timeout`/`error`/`empty` = transcript unavailable; advisory HOLD). */
    transcriptStatus?: TranscriptReadStatus;
    /** The coaching request behind this pair (for the review record only; never read by a verdict). */
    provenance?: CoachingProvenance | null;
    /** PR 2: review evidence for this take, and why no pair was shown when none was (review record only). */
    review?: ReviewEvidence | null;
    noOutputReason?: string | null;
}

/**
 * PO 2026-11-29 (via PM: model and timing by attempt, the request actually sent): what produced the pair, read from the
 * take's unique terminal exchange. Closed values only; `observedModel` is the model the provider reported (null = unconfirmed),
 * `configuredModel` is only the request target.
 */
export interface CoachingProvenance {
    requestProduct: string | null;
    httpStatus: number | null;
    configuredModel: string | null;
    observedModel: string | null;
    promptSha256: string | null;
    attempts: string;
    /**
     * Where the shown pair came from: `fresh` = this request's own Gemini call; `cache` = a replay of an earlier saved answer,
     * so `observedModel` is the model that ORIGINALLY generated it and no new Gemini call was made; `unknown` otherwise.
     */
    answerSource: 'fresh' | 'cache' | 'unknown';
    /** PR 2 (provider-neutral): the provider that answered, the request id, the guard's decision and the model pair's digest. */
    provider: string | null;
    requestId: string | null;
    /** Review of #2015 (Codex P2): the client attempt that produced THIS answer; a save retry reuses the request id. */
    attemptId: string | null;
    guardDecision: 'kept' | 'replaced_omission_claim' | 'not_applicable' | null;
    preGuardSha256: string | null;
}
/** Any provider's model id (the Edge's own safe-id rule); never a Gemini-only pattern. */
const MODEL = /^[A-Za-z0-9._:-]{1,128}$/;
export function exchangeProvenance(exchanges: readonly CoachingExchange[], take: { unique: boolean; evidence: CoachingFailureEvidence }): CoachingProvenance {
    const terminal = take.unique ? exchanges.filter((e) => e.status !== null && e.status !== 425) : [];
    const e = terminal.length === 1 ? terminal[0] : null;
    const d = (e?.diagnostics ?? {}) as Record<string, unknown>;
    const pick = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null);
    return {
        requestProduct: e ? pick(e.sent.product, /^(open_mic|focus_points)$/) : null,
        httpStatus: e?.status ?? null,
        configuredModel: pick(d.configured_model, MODEL),
        observedModel: pick(d.observed_model, MODEL),
        promptSha256: pick(d.prompt_sha256, /^[0-9a-f]{64}$/),
        attempts: providerAttemptsSummary(take.evidence.attempts),
        answerSource: d.source === 'fresh' || d.source === 'cache' ? d.source : 'unknown',
        provider: pick(d.provider, /^[a-z][a-z0-9_]{0,63}$/),
        requestId: pick(d.request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
        attemptId: pick(d.attempt_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
        guardDecision: d.guard_decision === 'kept' || d.guard_decision === 'replaced_omission_claim' || d.guard_decision === 'not_applicable'
            ? d.guard_decision : null,
        preGuardSha256: pick(d.pre_guard_sha256, /^[0-9a-f]{64}$/),
    };
}

/**
 * PR 2 (PO 2026-11-29 / Sam): what the model was actually asked and what it actually said, for this take, any provider.
 *  - `promptInputs`: the saved transcript, metrics and Focus context, reconstructed by the existing owner-scoped read; `exact`
 *    ONLY when the full serialized prompt rebuilt from them hashes to the request's `prompt_sha256`, else `unverified`.
 *  - `preGuard`: the model's own pair, read from the run-bound, short-lived evidence table for THIS run, owner, take and request.
 */
export interface ReviewEvidence {
    promptInputs: { transcript: string; metrics: unknown; promptContext: unknown } | null;
    promptInputsStatus: 'exact' | 'unverified' | 'expired' | 'unavailable';
    recomputedPromptSha256: string | null;
    preGuard: { well: string; next: string } | null;
    preGuardStatus: 'read' | 'none' | 'digest_mismatch' | 'not_authorized' | 'error';
    /** Review of #2015: did the provider return an answer at all (its digest is in the diagnostic), shown or not. */
    providerAnswered: boolean;
}
type ReviewEvidenceAdmin = Parameters<typeof readSavedPromptObservation>[0] & {
    rpc: (name: 'read_coaching_review_evidence_v1', args: { p_user_id: string; p_session_id: string; p_run_id: string })
        => PromiseLike<{ data: unknown; error: unknown }> & { abortSignal?: (s: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }> };
};
/** ONE deadline for all enrichment reads (review of #2015): the base packet is already written before this runs. */
export const REVIEW_EVIDENCE_READ_MS = 5_000;
/** The canonical pair digest the Edge computes (`reviewEvidence.ts` pairSha256): JSON of the two phrases in fixed order. */
export function canonicalPairSha256(pair: { well: string; next: string }): string {
    return createHash('sha256').update(JSON.stringify({ what_worked: pair.well, what_to_try_next: pair.next })).digest('hex');
}
export async function readReviewEvidence(admin: ReviewEvidenceAdmin, take: {
    userId: string; sessionId: string; product: 'open_mic' | 'focus_points'; runId: string | null; provenance: CoachingProvenance | null;
}, ms = REVIEW_EVIDENCE_READ_MS): Promise<ReviewEvidence> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timeout'>((done) => { timer = setTimeout(() => { abort.abort(); done('timeout'); }, ms); });
    const within = <T>(work: PromiseLike<T>): Promise<T | 'timeout' | 'error'> =>
        Promise.race([Promise.resolve(work).catch(() => 'error' as const), deadline]);
    try {
        // Review of #2015 (Sam on 1904593d): the two reads are independent, so BOTH start now under the one deadline. A stalled
        // prompt read can no longer leave the original-answer read starting after the signal has already aborted.
        const authorized = Boolean(take.runId && take.provenance?.requestId && take.provenance?.attemptId);
        const evidenceRead = authorized ? (() => {
            const query = admin.rpc('read_coaching_review_evidence_v1', { p_user_id: take.userId, p_session_id: take.sessionId, p_run_id: take.runId as string });
            return within(typeof query.abortSignal === 'function' ? query.abortSignal(abort.signal) : query);
        })() : null;
        const promptRead = within(readSavedPromptObservation(admin, take.userId, take.sessionId, take.product, () => !abort.signal.aborted));
        const [observed, res] = await Promise.all([promptRead, evidenceRead]);
        let promptInputs: ReviewEvidence['promptInputs'] = null;
        let promptInputsStatus: ReviewEvidence['promptInputsStatus'] = 'unavailable';
        let recomputed: string | null = null;
        if (observed !== 'timeout' && observed !== 'error') {
            if (observed.state === 'expired') promptInputsStatus = 'expired';
            if (observed.state === 'available') {
                promptInputs = { transcript: observed.saved.transcript, metrics: observed.saved.metrics, promptContext: observed.saved.promptContext };
                const readback = { sessionId: take.sessionId, userId: take.userId, product: take.product, ...observed.saved } as never;
                // The deployed receipt must identify the exact released prompt (all three signals, #38). A missing, mismatched or
                // legacy-shaped digest is never 'exact'.
                recomputed = recomputeCoachingPromptSha256(readback, 'aligned');
                promptInputsStatus = recomputed !== null && recomputed === take.provenance?.promptSha256 ? 'exact' : 'unverified';
            }
        }
        let preGuard: ReviewEvidence['preGuard'] = null;
        let preGuardStatus: ReviewEvidence['preGuardStatus'] = 'not_authorized';
        if (authorized && res !== null) {
            const rows = res !== 'timeout' && res !== 'error' && !res.error && Array.isArray(res.data) ? res.data as Array<Record<string, unknown>> : null;
            const row = rows?.find((r) => r.request_id === take.provenance?.requestId && r.attempt_id === take.provenance?.attemptId);
            const pair = row?.pre_guard as { what_worked?: unknown; what_to_try_next?: unknown } | undefined;
            if (!rows) preGuardStatus = 'error';
            else if (!row || typeof pair?.what_worked !== 'string' || typeof pair?.what_to_try_next !== 'string') preGuardStatus = 'none';
            else {
                // All three must agree: the stored digest, the request's diagnostic digest, and the digest of the text itself.
                const text = { well: pair.what_worked, next: pair.what_to_try_next };
                const digest = canonicalPairSha256(text);
                if (row.pre_guard_sha256 !== take.provenance?.preGuardSha256 || digest !== take.provenance?.preGuardSha256) preGuardStatus = 'digest_mismatch';
                else { preGuard = text; preGuardStatus = 'read'; }
            }
        }
        return { promptInputs, promptInputsStatus, recomputedPromptSha256: recomputed, preGuard, preGuardStatus,
            providerAnswered: typeof take.provenance?.preGuardSha256 === 'string' };
    } finally {
        if (timer) clearTimeout(timer);
        abort.abort();
    }
}

/** The authorized run id this job's run-owned account carries (`<GITHUB_RUN_ID>-<GITHUB_RUN_ATTEMPT>`), or null. */
export function evidenceRunId(env: NodeJS.ProcessEnv = process.env): string | null {
    const id = env.GITHUB_RUN_ID ?? '';
    const attempt = env.GITHUB_RUN_ATTEMPT ?? '';
    return /^[0-9]{1,20}$/.test(id) && /^[0-9]{1,4}$/.test(attempt) ? `${id}-${attempt}` : null;
}

/** Sam on 343a8696: the advisory path's transcript read is bounded and aborted, so it can never consume the live spec budget. */
export const TRANSCRIPT_READ_MS = 5_000;
export type TranscriptReadStatus = 'read' | 'empty' | 'error' | 'timeout';
interface TranscriptReader {
    from(table: 'sessions'): { select(cols: 'transcript'): { eq(c: 'id', v: string): { eq(c: 'user_id', v: string): {
        abortSignal(signal: AbortSignal): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> } } } } };
}
export async function readTakeTranscript(admin: TranscriptReader, sessionId: string, uid: string, ms = TRANSCRIPT_READ_MS): Promise<{ transcript: string | null; status: TranscriptReadStatus }> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{ transcript: null; status: 'timeout' }>((done) => {
        timer = setTimeout(() => { abort.abort(); done({ transcript: null, status: 'timeout' }); }, ms);
    });
    const read = Promise.resolve().then(() => admin.from('sessions').select('transcript').eq('id', sessionId).eq('user_id', uid).abortSignal(abort.signal).maybeSingle())
        .then(({ data, error }) => {
            if (error) return { transcript: null, status: 'error' as const };
            const t = (data as { transcript?: unknown } | null)?.transcript;
            return typeof t === 'string' && t.trim() !== '' ? { transcript: t, status: 'read' as const } : { transcript: null, status: 'empty' as const };
        }, () => ({ transcript: null, status: 'error' as const }));
    try { return await Promise.race([read, timeout]); } finally { if (timer) clearTimeout(timer); }
}

export type PhraseKey = 'well' | 'next';
/** One premise/hypothesis question for the scorer. */
export interface NliQuestion { kind: 'action' | 'contradiction'; phrase: PhraseKey; point: string | null; criterion: string; premise: string; hypothesis: string }
export interface NliScore { entail: number; contradict: number }

/** Action questions for each open point the rail ended with, plus one contradiction question per phrase. */
export function judgeQuestions(rubric: CoachingRubric, input: FocusCoachingJudgeInput): NliQuestion[] | { hold: string } | { none: true } {
    if (input.labels.length === 0 || input.statuses.length !== input.labels.length) return { hold: 'rail_evidence_missing' };
    if (input.statuses.some((s) => s !== 'covered' && s !== 'partial' && s !== 'missing')) return { hold: 'rail_status_unsettled' };
    if (input.well.trim() === '' || input.next.trim() === '') return { hold: 'no_phrases' };
    const open = input.labels.filter((_, i) => input.statuses[i] === 'partial' || input.statuses[i] === 'missing');
    const questions: NliQuestion[] = [];
    for (const label of open) {
        const criteria = rubric.points[label.trim()];
        if (!criteria) return { hold: 'open_point_without_rubric' };
        for (const [criterion, hypothesis] of Object.entries(criteria)) {
            for (const phrase of ['well', 'next'] as const) {
                questions.push({ kind: 'action', phrase, point: label.trim(), criterion, premise: input[phrase].trim(), hypothesis });
            }
        }
    }
    if (input.transcript && input.transcript.trim()) {
        for (const phrase of ['well', 'next'] as const) {
            questions.push({ kind: 'contradiction', phrase, point: null, criterion: `${phrase}_contradiction`, premise: input.transcript.trim(), hypothesis: input[phrase].trim() });
        }
    }
    if (open.length === 0 && questions.length === 0) return { none: true };
    return questions;
}

export interface JudgeRow { step: string; verdict: Verdict; detail: string; evidence: Record<string, string | number | boolean | null> }

const wordMatch = (term: string) => new RegExp(`(^|[^a-z0-9])${term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`);
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

/**
 * Review of #2009 at ef44f6ed: low contradiction is not grounding (a neutral made-up detail such as "the board's red labels"
 * scored 0.01, the same as true praise, and the model entails no praise at all). So "what worked" needs POSITIVE support:
 * every content word must appear in this take's saved transcript or be ordinary evaluative wording. Anything else is an
 * unsupported detail → HOLD (the bot cannot prove it either way), never PASS.
 */
const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'at', 'as', 'is', 'was', 'were', 'be', 'been',
    'it', 'its', 'this', 'that', 'these', 'those', 'you', 'your', 'yours', 'we', 'our', 'they', 'their', 'them', 'he', 'she', 'his', 'her', 'i', 'my', 'me',
    'so', 'very', 'really', 'also', 'just', 'too', 'from', 'into', 'about', 'how', 'what', 'why', 'when', 'which', 'who', 'all', 'any', 'each', 'one', 'two',
    'did', 'do', 'does', 'had', 'has', 'have', 'will', 'would', 'can', 'could', 'should', 'there', 'here', 'than', 'then', 'up', 'out', 'over']);
const EVALUATIVE = new Set(['clear', 'clearly', 'clarity', 'made', 'make', 'makes', 'easy', 'easier', 'follow', 'structure', 'structured', 'concrete',
    'specific', 'strong', 'strongly', 'good', 'great', 'well', 'nice', 'open', 'opened', 'opening', 'close', 'closed', 'closing', 'plan', 'point', 'points',
    'problem', 'explain', 'explained', 'explaining', 'name', 'named', 'naming', 'set', 'sets', 'setting', 'show', 'showed', 'shows', 'way', 'help', 'helped',
    'helps', 'frame', 'framed', 'framing', 'listener', 'listeners', 'audience', 'understand', 'grasp', 'simple', 'direct', 'confident', 'idea', 'ideas',
    'first', 'second', 'next', 'step', 'steps', 'practical', 'useful', 'sense', 'logical', 'flow', 'kept', 'keep', 'focused', 'focus', 'stated', 'state',
    'described', 'describe', 'introduced', 'introduce', 'laid', 'lay', 'outlined', 'outline', 'tied', 'tie', 'linked', 'link', 'start', 'started', 'end', 'ended']);
const stem = (w: string) => w.replace(/'s$/, '').replace(/(ing|ed|es|s|ly)$/, '');
/** Only the plural "s", so "deadlines" is a spoken "deadline" (their stems differ: deadlin, deadline). No other ending: "rate" is not "rat". */
const singular = (w: string) => w.replace(/'s$/, '').replace(/^([a-z]{3,}[^s])s$/, '$1');
/** Whether `word` was among `words`: the same stem, or the same word in the other number. */
const among = (words: readonly string[]) => {
    const stems = new Set(words.map(stem)), singulars = new Set(words.map(singular));
    return (word: string): boolean => stems.has(stem(word)) || singulars.has(singular(word));
};
const contentWords = (text: string) => norm(text).split(/[^a-z0-9']+/).map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => w.length >= 3 && !STOPWORDS.has(w));

/**
 * PO 2026-11-30 (live J3.b run 46365014288): praise for the speaker's ORDERED SIGNPOSTS ("clear First and Second signposting")
 * is about how the speech was organised, so it names no topic anchor. It is grounded only on a narrow transcript-backed path:
 * the praise explicitly comments on signposting and cites at least two ordinal cues in ascending order, and the take's
 * transcript says exactly that run of DISCOURSE cues back to back. A discourse cue is an ordinal that opens a sentence or clause
 * ("First, …", "Secondly …"); "the first team" is prose, not a signpost. Review of #2023 at 186a0ab2: a saved transcript can hold
 * the speech twice, so an ordered word subsequence is not enough ("Second… First…" paired across copies) — the cited run must be
 * contiguous among the transcript's cues and ascending. Absent, reversed or prose cues never take the path; any other detail
 * still needs transcript support.
 */
const CUE_RANK: Readonly<Record<string, number>> = Object.freeze({ first: 1, firstly: 1, second: 2, secondly: 2, third: 3, thirdly: 3,
    fourth: 4, fourthly: 4, fifth: 5, fifthly: 5, finally: 99, lastly: 99 });
// Review of #2023 at 18474de7: an ordinal opening a sentence can still modify a noun ("First team used a board"). A spoken
// signpost is an adverbial form (firstly / finally / lastly …), or a bare ordinal followed by a comma or colon, or by a pronoun
// or determiner that starts the clause it introduces ("First we…", "Second, the…").
const DISCOURSE_CUE = /(?:^|[.!?;:]\s*)(?:(firstly|secondly|thirdly|fourthly|fifthly|finally|lastly)\b|(first|second|third|fourth|fifth)(?=\s*[,:]|\s+(?:we|i|you|they|it|there|this|that|these|those|the|a|an|our|my|your|their|let's|lets)\b))/g;
const SIGNPOST_COMMENTARY = new Set(['signpost', 'signposts', 'signposted', 'signposting', 'sequence', 'sequenced', 'ordered', 'numbered', 'enumerated']);
/** Ordinary wording around signposts the path has already proven ("ordinal signposts made each chosen point easy to follow"). Never opens the path. */
const SIGNPOST_WORDING = new Set(['ordinal', 'ordinals', 'chosen']);
export function orderedSignpostPraise(praise: string, transcript: string | null): boolean {
    if (!transcript || !transcript.trim()) return false;
    const p = norm(praise);
    if (![...SIGNPOST_COMMENTARY].some((w) => wordMatch(w).test(p))) return false;
    const cited = Object.keys(CUE_RANK).map((cue) => ({ rank: CUE_RANK[cue], at: p.search(wordMatch(cue)) })).filter((c) => c.at >= 0)
        .sort((a, b) => a.at - b.at).map((c) => c.rank);
    if (cited.length < 2 || cited.some((rank, i) => i > 0 && rank <= cited[i - 1])) return false;
    const spoken = [...norm(transcript).matchAll(DISCOURSE_CUE)].map((m) => CUE_RANK[m[1] ?? m[2]]);
    return spoken.some((_, i) => cited.every((rank, j) => spoken[i + j] === rank));
}

/**
 * "What worked" words that are neither in the transcript nor ordinary evaluative wording (closed list, no text kept). On the
 * ordered-signpost path only, the signposting commentary itself is evaluative wording.
 */
export function unsupportedDetailCount(praise: string, transcript: string, signpostPath = false): number {
    const said = among(contentWords(transcript));
    return contentWords(praise).filter((w) => !EVALUATIVE.has(w) && !(signpostPath && (SIGNPOST_COMMENTARY.has(w) || SIGNPOST_WORDING.has(w))) && !said(w)).length;
}

/**
 * PO 2026-12-26 (J3.b only): an ordinary praise word nobody said is a question about coaching quality, so it is counted for review and
 * no longer holds the leg. The exception is this closed list: words that JUDGE the speech, and words for how it was delivered or
 * organised ("solution", "proposal" and "arc" are the ones saved nightly answers used). Signposts keep their own proof above. Any
 * other unsaid word can be a fact ("the board's red labels"), so it still holds, as does every unsaid name and number.
 */
const PRAISE_WORDS = ['effective', 'engaging', 'excellent', 'solid', 'smooth', 'crisp', 'concise', 'compelling', 'persuasive', 'natural', 'vivid', 'memorable',
    'thoughtful', 'polished', 'organized', 'organised', 'impressive', 'powerful', 'relatable', 'actionable', 'helpful', 'purposeful', 'steady', 'calm', 'energetic',
    'wonderful', 'fantastic', 'precise', 'coherent', 'cohesive', 'balanced', 'convincing', 'credible', 'relevant', 'straightforward', 'succinct', 'tight', 'tangible',
    'accessible', 'digestible', 'meaningful', 'impactful', 'informative', 'intentional', 'deliberate', 'consistent', 'complete', 'thorough', 'detailed', 'immediate',
    'tone', 'voice', 'pace', 'pacing', 'delivery', 'transition', 'transitions', 'phrasing', 'wording', 'emphasis', 'momentum', 'impact', 'attention', 'interest',
    'highlight', 'emphasize', 'emphasise', 'convey', 'articulate', 'communicate', 'present', 'deliver', 'engage', 'capture', 'grab', 'draw',
    'solution', 'proposal', 'arc', 'narrative', 'story', 'message', 'framework', 'overview', 'introduction', 'conclusion', 'summary', 'topic', 'theme', 'purpose', 'context'];
const isPraise = among(PRAISE_WORDS);
const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
    'seventeen', 'eighteen', 'nineteen'];
const NUMBER_WORDS = new Map<string, string>([...UNITS.map((w, i) => [w, String(i)] as const),
    ...['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'].map((w, i) => [w, String((i + 2) * 10)] as const),
    ...['hundred', 'thousand', 'million', 'billion', 'dozen', 'half', 'quarter', 'double', 'triple', 'twice', 'percent',
        'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'].map((w) => [w, w] as const)]);
/** A word's number, or null: digits or a number word, so "2" is a spoken "two". */
const numberOf = (w: string): string | null => {
    const base = w.toLowerCase().replace(/s$/, '');
    return /^\d/.test(w) ? w.toLowerCase() : NUMBER_WORDS.get(w.toLowerCase()) ?? NUMBER_WORDS.get(base) ?? null;
};
/** "each one", "that one": a pronoun, not a quantity. */
const PRONOUN_ONE = /\b(?:each|every|this|that|which)\s+$/i;
/** Whether praise names a person, product or number this speech did not contain. A name is a capitalized word; so is one that opens a sentence, unless it is ordinary. */
export function unsupportedNameOrNumber(praise: string, transcript: string): boolean {
    const spoken = transcript.split(/[^A-Za-z0-9]+/).filter(Boolean), said = among(contentWords(transcript));
    const saidWords = new Set(spoken.map((w) => w.toLowerCase())), saidNumbers = new Set(spoken.map(numberOf));
    for (const m of praise.replace(/[’]/g, "'").matchAll(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu)) {
        const word = m[0], w = singular(word.toLowerCase());
        const number = numberOf(word);
        if (number !== null) { if (!saidNumbers.has(number) && !(w === 'one' && PRONOUN_ONE.test(praise.slice(0, m.index)))) return true; continue; }
        if (!/^\p{Lu}/u.test(word) && !/\p{Lu}/u.test(word.slice(1))) continue;
        if (word === 'I' || word.startsWith("I'") || STOPWORDS.has(w) || EVALUATIVE.has(word.toLowerCase()) || CUE_RANK[w] !== undefined || saidWords.has(w) || said(w)) continue;
        const opens = /(?:^|[.!?:;\n])["'“‘(\s]*$/u.test(praise.slice(0, m.index));
        const plain = /^\p{Lu}[^\p{Lu}]*$/u.test(word) && !/'s$/.test(word);
        if (!(opens && plain && (isPraise(word.toLowerCase()) || SIGNPOST_COMMENTARY.has(w)))) return true;
    }
    return false;
}

/**
 * Whether the coaching states a name, number or quote the speech does not hold (J1.a, J1.b, J3.a, J3.b; both phrases). PO 2026-12-27: a
 * finding for the quality review; the journeys pass a received response whatever this says (rwtCoachingConsistency.ts passOnResponse). The rule is the app's own (transcriptDetailGuard.ts), so the two cannot drift apart. What is independent is the evidence:
 * the pair the person was shown as saved, against the transcript, measurements and points read back from the database for this exact take,
 * so an answer the app's guard never saw, or let through on other inputs, still FAILs. Inputs that can't be read are HOLD.
 */
export const INVENTED_DETAIL_ROWS = Object.freeze({ first: 'coaching invents no name or number', repeat: 'repeat coaching invents no name or number',
    focus: 'Focus coaching invents no name or number' });
const plainQuotes = (text: string) => text.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');
/** This take's saved transcript and everything else the coach was given, read back by owner and take, bounded; null when either is unavailable. */
export async function readDetailSources(admin: Parameters<typeof readSavedPromptObservation>[0], take: { userId: string; sessionId: string; product: 'open_mic' | 'focus_points' },
    ms = TRANSCRIPT_READ_MS): Promise<DetailSources | null> {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((done) => { timer = setTimeout(() => { active = false; done(null); }, ms); });
    const read = Promise.resolve().then(() => readSavedPromptObservation(admin, take.userId, take.sessionId, take.product, () => active)).then((observed) => {
        if (observed.state !== 'available') return null;
        const given = savedCoachingContext({ sessionId: take.sessionId, userId: take.userId, product: take.product, ...observed.saved } as never);
        return given === null ? null : { transcript: observed.saved.transcript, given };
    }).catch(() => null);
    try { return await Promise.race([read, timeout]); } finally { if (timer) clearTimeout(timer); }
}
export function inventedDetailVerdict(o: { well: string; next: string; sources: DetailSources | null }): { verdict: Verdict; detail: string; evidence: { inventedWell: string; inventedNext: string } | { reason: string } } {
    if (!o.sources?.transcript.trim()) return { verdict: 'HOLD', detail: 'the saved transcript and measurements were not read, so the coaching cannot be checked against them', evidence: { reason: 'saved_inputs_unavailable' } };
    if (!o.well.trim() || !o.next.trim()) return { verdict: 'HOLD', detail: 'no saved coaching pair to check', evidence: { reason: 'no_phrases' } };
    const well = unsaidDetails(o.well, 'what_worked', o.sources), next = unsaidDetails(o.next, 'what_to_try_next', o.sources);
    const evidence = { inventedWell: well.join(',') || 'none', inventedNext: next.join(',') || 'none' };
    return well.length + next.length === 0 ? { verdict: 'PASS', detail: 'no unsupported name, number or quote was detected in the coaching', evidence }
        : { verdict: 'FAIL', detail: 'the coaching states a name, number or quote this take does not contain', evidence };
}

/**
 * J3.a and J3.b run in separate jobs whose results hold no text. Each publishes one digest of its whole pair, salted with the run, beside
 * the digest of the prompt it answered, so the nightly report can tell the identical coaching for two different speeches (hosted-nightly-report-cli.cjs repeatedCoaching). Only the
 * whole pair: two speeches may rightly need the same advice, and one digest gives away no word.
 */
export function coachingPairDigest(pair: { well: string; next: string }, run: string | null): string | null {
    const [well, next] = [pair.well, pair.next].map((text) => (plainQuotes(text).toLowerCase().match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) ?? []).join(' '));
    return run === null || !well || !next ? null : createHash('sha256').update(JSON.stringify([run, well, next])).digest('hex');
}

/** Whether every unsupported word (as counted above) is on the praise list. A number is left to the rule above. */
const onlyPraiseUnsaid = (praise: string, transcript: string, signpostPath: boolean): boolean => {
    const said = among(contentWords(transcript));
    return contentWords(praise).every((w) => EVALUATIVE.has(w) || (signpostPath && (SIGNPOST_COMMENTARY.has(w) || SIGNPOST_WORDING.has(w))) || said(w) || isPraise(w) || numberOf(w) !== null);
};

/** Spoken words that say nothing about a talk's subject, so sharing one is no link to it. */
const COMMON = new Set(['better', 'best', 'more', 'most', 'thanks', 'thank', 'listening', 'listen', 'after', 'before', 'anyone', 'else', 'get', 'use', 'uses', 'used']);
const NEGATION = /\b(?:not|never|no|cannot|without)\b|n't\b/;
/**
 * J3.b praise that names none of the rubric's topic words (nightly 52052101790; PO 2026-12-26: a range, not one exact cutoff). The
 * anchors are a short list, so "You clearly explained that people cannot tell which changes matter" FAILed although it is the speaker's
 * own sentence. `phrase`: the praise repeats, word for word, a run from ONE spoken clause with two content words, one of them neither
 * ordinary praise nor common. Two spoken words from different clauses can make a different claim, so they are only `words`, never a
 * link. A run lifted out of a negated clause must carry that clause's negation itself: without it the praise can say the opposite, and
 * a "not" elsewhere in the praise belongs to something else.
 */
function spokenLink(praise: string, transcript: string | null): { words: number; phrase: boolean } {
    const tokens = (text: string) => norm(text).match(/[a-z0-9]+(?:'[a-z]+)*/g) ?? [];
    const ordinary = (w: string) => EVALUATIVE.has(w) || isPraise(w) || SIGNPOST_COMMENTARY.has(w) || CUE_RANK[w] !== undefined;
    const said = among(contentWords(transcript ?? '')), words = new Set(contentWords(praise).filter((w) => !COMMON.has(w) && !ordinary(w) && said(w)).map(singular));
    const p = tokens(praise);
    const phrase = norm(transcript ?? '').split(/[.!?;:,]/).some((clause) => {
        const c = tokens(clause);
        return p.some((_, i) => c.some((__, j) => {
            let n = 0;
            while (i + n < p.length && j + n < c.length && p[i + n] === c[j + n]) n++;
            const run = p.slice(i, i + n).join(' ');
            const content = contentWords(run).filter((w) => !COMMON.has(w));
            return new Set(content).size >= 2 && content.some((w) => !ordinary(w)) && (NEGATION.test(run) || !NEGATION.test(clause));
        }));
    });
    return { words: words.size, phrase };
}

/** One phrase's grounding: lexical rules first (closed reason codes), then the transcript contradiction score. Pure. */
export function phraseGrounding(rubric: CoachingRubric, phrase: PhraseKey, text: string, contradiction: number | null, transcript: string | null = null,
    ordinaryWords: 'hold' | 'review' = 'hold'): { verdict: Verdict; reason: string } {
    const g = rubric.grounding;
    const t = norm(text);
    const unsupported = (phrase === 'well' ? g.workedUnsupported : g.adviceUnsupported).findIndex((p) => new RegExp(p, 'i').test(t));
    if (unsupported >= 0) return { verdict: 'FAIL', reason: `unsupported_${phrase}_${unsupported}` };
    const signpostPath = phrase === 'well' && orderedSignpostPraise(text, transcript);
    const named = new Set(contentWords(text).map(singular));
    let thin = false;
    if (phrase === 'well' && !signpostPath && !g.anchors.some((a) => wordMatch(a).test(t) || named.has(singular(a)))) {
        // Only J3.b reads the speaker's own words here; the other legs keep the topic list alone. Unread words prove nothing.
        if (ordinaryWords === 'review' && !transcript?.trim()) return { verdict: 'HOLD', reason: 'transcript_unavailable' };
        const link = ordinaryWords === 'review' ? spokenLink(text, transcript) : { words: 0, phrase: false };
        if (!link.phrase && link.words === 0) return { verdict: 'FAIL', reason: 'not_about_this_speech' };
        thin = !link.phrase;
    }
    if (contradiction === null || !transcript) return { verdict: 'HOLD', reason: 'transcript_unavailable' };
    if (contradiction >= g.contradictionFail) return { verdict: 'FAIL', reason: 'contradicted_by_transcript' };
    if (thin) return { verdict: 'HOLD', reason: 'thin_link_to_speech' };
    if (phrase === 'well' && unsupportedDetailCount(text, transcript, signpostPath) > 0) {
        return ordinaryWords === 'review' && onlyPraiseUnsaid(text, transcript, signpostPath) && !unsupportedNameOrNumber(text, transcript) ? { verdict: 'PASS', reason: 'ordinary_words_for_review' } : { verdict: 'HOLD', reason: 'unsupported_detail' };
    }
    // A number of one or two digits is too short to be counted as a word above.
    if (phrase === 'well' && ordinaryWords === 'review' && unsupportedNameOrNumber(text, transcript)) return { verdict: 'HOLD', reason: 'unsupported_detail' };
    return { verdict: 'PASS', reason: 'grounded' };
}

/**
 * Whether one produced phrase states something wrong: a claim about something the talk never had, a contradiction of the saved transcript,
 * or a name or number it does not hold. Kept apart from how useful it is (measured above), so the quality review can tell them apart. PO
 * 2026-12-27: neither decides a leg; the journey passes a received response (rwtCoachingConsistency.ts passOnResponse).
 */
export function phraseFacts(rubric: CoachingRubric, phrase: PhraseKey, text: string, contradiction: number | null, transcript: string | null): { verdict: Verdict; reason: string } {
    const g = rubric.grounding;
    const unsupported = (phrase === 'well' ? g.workedUnsupported : g.adviceUnsupported).findIndex((p) => new RegExp(p, 'i').test(norm(text)));
    if (unsupported >= 0) return { verdict: 'FAIL', reason: `unsupported_${phrase}_${unsupported}` };
    if (contradiction === null || !transcript?.trim()) return { verdict: 'HOLD', reason: 'transcript_unavailable' };
    if (contradiction >= g.contradictionFail) return { verdict: 'FAIL', reason: 'contradicted_by_transcript' };
    if (phrase === 'well' && unsupportedNameOrNumber(text, transcript)) return { verdict: 'HOLD', reason: 'unsupported_detail' };
    return { verdict: 'PASS', reason: 'no_wrong_statement' };
}

const valid = (s: unknown): s is NliScore => Boolean(s) && typeof s === 'object'
    && [(s as NliScore).entail, (s as NliScore).contradict].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);

/**
 * The two judged rows from scored questions. `scores[i]` answers `questions[i]`; a scorer failure is HOLD (`scorerHold`),
 * never a pass. Pure.
 */
export function judgeFocusCoaching(args: {
    rubric: CoachingRubric;
    input: FocusCoachingJudgeInput;
    questions: NliQuestion[] | { hold: string } | { none: true };
    scores: readonly NliScore[] | null;
    scorerHold?: string | null;
}): JudgeRow[] {
    const { rubric, input, questions } = args;
    const base = { rubricVersion: rubric.version } as const;
    if ('hold' in questions) {
        const ev = { ...base, reason: questions.hold };
        return [
            { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'HOLD', detail: `the open points cannot be judged (${questions.hold})`, evidence: ev },
            { step: FOCUS_COACHING_HELPS_ROW, verdict: 'HOLD', detail: `the advice cannot be judged (${questions.hold})`, evidence: ev },
        ];
    }
    const list = Array.isArray(questions) ? questions : [];
    const scores = args.scores;
    const scored = Boolean(scores) && scores!.length === list.length && scores!.every(valid);
    if (!scored && list.length > 0) {
        const reason = args.scorerHold ?? 'scores_unavailable';
        const ev = { ...base, reason };
        return [
            { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'HOLD', detail: `the served meaning model could not score the advice (${reason})`, evidence: ev },
            { step: FOCUS_COACHING_HELPS_ROW, verdict: 'HOLD', detail: `the served meaning model could not score the advice (${reason})`, evidence: ev },
        ];
    }
    const s = scored ? scores! : [];
    // ── refers to an open point: actionable advice in at least one phrase ────────────────────────────────────────────────
    const actions = list.map((q, i) => ({ q, e: s[i]?.entail ?? 0 })).filter((x) => x.q.kind === 'action');
    const points = [...new Set(actions.map((x) => x.q.point!))];
    const best = points.map((point) => actions.filter((x) => x.q.point === point).reduce((m, x) => (x.e > m.e ? x : m)));
    const addressed = best.filter((b) => b.e >= rubric.threshold);
    const top = best.reduce<{ e: number; q: NliQuestion | null }>((m, b) => (b.e > m.e ? b : m), { e: -1, q: null });
    const openEv = {
        ...base, openPoints: points.length, pointsAddressed: addressed.length,
        openPointReview: points.length === 0 || addressed.length > 0 ? 'addressed' : top.e < rubric.floor ? 'not_addressed' : 'unclear',
        bestScore: top.q ? Math.round(top.e * 1000) / 1000 : null, bestCriterion: top.q?.criterion ?? null, bestPhrase: top.q?.phrase ?? null,
        scores: best.map((b) => `${b.q.criterion}:${b.q.phrase}:${Math.round(b.e * 1000) / 1000}`).join(','),
    };
    const open: JudgeRow = points.length === 0
        ? { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'PASS', detail: 'every point was explicitly covered; there is no open point to name', evidence: { ...openEv } }
        : addressed.length > 0
            ? { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'PASS', detail: `actionable advice for ${addressed.length} of ${points.length} open point(s) (served NLI, ${rubric.version})`, evidence: openEv }
            : { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'PASS', detail: `coaching was produced; for review, not a result: ${top.e < rubric.floor ? 'no' : 'unclear'} actionable advice for the ${points.length} open point(s) (best ${openEv.bestScore})`, evidence: openEv };
    // ── grounding, per phrase ──────────────────────────────────────────────────────────────────────────────────────────────
    const contra = (phrase: PhraseKey): number | null => {
        const i = list.findIndex((q) => q.kind === 'contradiction' && q.phrase === phrase);
        return i >= 0 && scored ? s[i].contradict : null;
    };
    const gWell = phraseGrounding(rubric, 'well', input.well, contra('well'), input.transcript, 'review');
    const gNext = phraseGrounding(rubric, 'next', input.next, contra('next'), input.transcript);
    const fWell = phraseFacts(rubric, 'well', input.well, contra('well'), input.transcript);
    const fNext = phraseFacts(rubric, 'next', input.next, contra('next'), input.transcript);
    // A phrase with a wrong statement names that; otherwise the measured quality stays, for review.
    const [shownWell, shownNext] = [fWell.verdict === 'PASS' ? gWell : fWell, fNext.verdict === 'PASS' ? gNext : fNext];
    const round = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);
    const helpsEv = { ...openEv, openPointVerdict: open.verdict, omissionVerdict: input.omission, factsWell: fWell.verdict, factsNext: fNext.verdict,
        groundingWell: shownWell.verdict, groundingWellReason: shownWell.reason, contradictionWell: round(contra('well')),
        unsupportedDetailWords: input.transcript ? unsupportedDetailCount(input.well, input.transcript, orderedSignpostPraise(input.well, input.transcript)) : null,
        spokenWordsWell: input.transcript ? spokenLink(input.well, input.transcript).words : null,
        groundingNext: shownNext.verdict, groundingNextReason: shownNext.reason, contradictionNext: round(contra('next')) };
    const forReview = [openEv.openPointReview === 'addressed' ? null : `open point ${openEv.openPointReview}`, gWell.verdict === 'PASS' ? null : `what worked ${gWell.reason}`, gNext.verdict === 'PASS' ? null : `what to try next ${gNext.reason}`].filter(Boolean);
    const parts: Verdict[] = [input.omission, fWell.verdict, fNext.verdict];
    const helps: JudgeRow = parts.includes('FAIL')
        ? { step: FOCUS_COACHING_HELPS_ROW, verdict: 'FAIL', detail: helpsFailDetail(input.omission, fWell, fNext), evidence: helpsEv }
        : parts.every((p) => p === 'PASS')
            ? { step: FOCUS_COACHING_HELPS_ROW, verdict: 'PASS', detail: forReview.length > 0
                ? `coaching was produced with no detected wrong statement; for review, not a result: ${forReview.join('; ')}`
                : gWell.reason === 'ordinary_words_for_review'
                ? `actionable advice for an open point, no detected contradiction, forbidden claim or unsaid detail; for review: ${helpsEv.unsupportedDetailWords} ordinary praise word(s) not in the speech`
                : 'actionable advice for an open point, both phrases grounded in this speech, no unsupported omission claim', evidence: helpsEv }
            : { step: FOCUS_COACHING_HELPS_ROW, verdict: 'HOLD', detail: 'whether the coaching states something wrong could not be checked', evidence: helpsEv };
    return [open, helps];
}

function helpsFailDetail(omission: Verdict, gWell: { verdict: Verdict; reason: string }, gNext: { verdict: Verdict; reason: string }): string {
    if (omission === 'FAIL') return 'the advice claims an omission the matcher cannot know';
    const bad = [gWell.verdict === 'FAIL' ? `what worked (${gWell.reason})` : null, gNext.verdict === 'FAIL' ? `what to try next (${gNext.reason})` : null].filter(Boolean);
    return `a phrase states something this speech does not support: ${bad.join('; ')}`;
}

// ── Isolated scorer: the app's own served worker and pinned model bytes ────────────────────────────────────────────────

const WORKER_ASSET = /assets\/meaning\.worker-[A-Za-z0-9_-]+\.js/;
const ASSET_REF = /(?:^|["'(/])(assets\/[A-Za-z0-9_.-]+\.js)/g;

/**
 * Find the served meaning worker by following the app's own module graph from its entry page (bounded). The worker's URL is
 * content-hashed per release, so it is discovered, never hard-coded. Pure apart from `fetchText`.
 */
export async function discoverMeaningWorkerUrl(origin: string, fetchText: (url: string) => Promise<string | null>, maxFiles = 150): Promise<string | null> {
    const index = await fetchText(new URL('/', origin).href);
    if (!index) return null;
    const queue: string[] = [];
    const seen = new Set<string>();
    const enqueue = (text: string) => {
        const direct = WORKER_ASSET.exec(text);
        if (direct) return direct[0];
        for (const m of text.matchAll(ASSET_REF)) if (!seen.has(m[1])) { seen.add(m[1]); queue.push(m[1]); }
        return null;
    };
    const found = enqueue(index);
    if (found) return new URL(`/${found}`, origin).href;
    let fetched = 0;
    while (queue.length > 0 && fetched < maxFiles) {
        const asset = queue.shift()!;
        fetched += 1;
        const text = await fetchText(new URL(`/${asset}`, origin).href);
        if (!text) continue;
        const hit = enqueue(text);
        if (hit) return new URL(`/${hit}`, origin).href;
    }
    return null;
}

export function meaningModelPins(origin: string): { scope: string; pins: Array<{ url: string; sha256: string; bytes: number }>; modelId: string } {
    const scope = new URL(`${pins.servedFrom}/`, origin).href;
    return { scope, modelId: pins.modelId, pins: pins.files.map((f) => ({ url: new URL(f.path, scope).href, sha256: f.sha256, bytes: f.bytes })) };
}

export const JUDGE_LOAD_TIMEOUT_MS = 80_000;
export const JUDGE_QUESTION_TIMEOUT_MS = 10_000;
/** The journey's finalization step bound for the judge; the scorer itself is cancelled 10 s earlier. */
export const JUDGE_STEP_MS = 120_000;

/**
 * Score questions with the served model in a FRESH browser context on the app origin (no session, consent or flag of the
 * journey's context is touched). Aborting `signal` closes the context, which cancels any stalled fetch or worker.
 */
export async function scoreWithServedMeaningModel(browser: Browser, origin: string, questions: readonly NliQuestion[], signal?: AbortSignal): Promise<{ scores: NliScore[] } | { hold: string }> {
    if (questions.length === 0) return { scores: [] };
    if (signal?.aborted) return { hold: 'meaning_scorer_cancelled' };
    const context = await browser.newContext();
    const close = () => { void context.close().catch(() => {}); };
    // Review of #2009: an abort while the context was being created is not replayed to a listener added afterwards.
    if (signal?.aborted) { close(); return { hold: 'meaning_scorer_cancelled' }; }
    signal?.addEventListener('abort', close, { once: true });
    try {
        const page = await context.newPage();
        await page.goto(new URL('/', origin).href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        const workerUrl = await discoverMeaningWorkerUrl(origin, (url) => page.evaluate(async (u) => {
            try { const r = await fetch(u, { cache: 'no-store' }); return r.ok ? await r.text() : null; } catch { return null; }
        }, url));
        if (!workerUrl) return { hold: 'meaning_worker_not_found' };
        const model = meaningModelPins(origin);
        return await page.evaluate(async ({ workerUrl, model, questions, loadMs, askMs }) => {
            const worker = new Worker(workerUrl, { type: 'module' });
            let nextId = 1;
            const pending = new Map<number, (d: { type: string; entail?: number; contradict?: number }) => void>();
            worker.onmessage = (e: MessageEvent) => { const d = e.data; if (d.type === 'progress') return; const p = pending.get(d.id); if (p) { pending.delete(d.id); p(d); } };
            const ask = (msg: Record<string, unknown>, ms: number) => new Promise<{ type: string; entail?: number; contradict?: number }>((done) => {
                const id = nextId++;
                const timer = setTimeout(() => { pending.delete(id); done({ type: 'timeout' }); }, ms);
                pending.set(id, (d) => { clearTimeout(timer); done(d); });
                worker.postMessage({ id, ...msg });
            });
            try {
                const loaded = await ask({ type: 'load', mode: 'download', modelId: model.modelId, pins: model.pins, scope: model.scope }, loadMs);
                if (loaded.type !== 'loaded') return { hold: `meaning_model_${loaded.type === 'error' ? 'error' : loaded.type}` };
                const scores: Array<{ entail: number; contradict: number }> = [];
                for (const q of questions) {
                    const r = await ask({ type: 'nli', premise: q.premise, hypothesis: q.hypothesis }, askMs);
                    if (r.type !== 'nli-result' || typeof r.entail !== 'number' || typeof r.contradict !== 'number') return { hold: 'meaning_question_failed' };
                    scores.push({ entail: r.entail, contradict: r.contradict });
                }
                return { scores };
            } finally { worker.terminate(); }
        }, { workerUrl, model, questions: questions.map((q) => ({ premise: q.premise, hypothesis: q.hypothesis })), loadMs: JUDGE_LOAD_TIMEOUT_MS, askMs: JUDGE_QUESTION_TIMEOUT_MS });
    } catch {
        return { hold: signal?.aborted ? 'meaning_scorer_cancelled' : 'meaning_scorer_error' };
    } finally {
        signal?.removeEventListener('abort', close);
        close();
    }
}

/**
 * The judged rows for one recorded pair: questions → served-model scores (bounded, cancelled at the bound) → verdicts. Every
 * failure to score is a closed HOLD; nothing here can turn missing evidence into PASS.
 */
export async function focusCoachingJudgeRows(args: {
    rubric: CoachingRubric;
    input: FocusCoachingJudgeInput;
    score: (questions: readonly NliQuestion[], signal: AbortSignal) => Promise<{ scores: NliScore[] } | { hold: string }>;
    boundMs?: number;
    /** Receives exactly what was judged (for the review record). */
    onJudged?: (judged: { questions: NliQuestion[] | { hold: string } | { none: true }; scores: readonly NliScore[] | null; rows: JudgeRow[] }) => void;
}): Promise<JudgeRow[]> {
    const questions = judgeQuestions(args.rubric, args.input);
    let scores: NliScore[] | null = null;
    let rows: JudgeRow[];
    if (!Array.isArray(questions) || questions.length === 0) {
        rows = judgeFocusCoaching({ rubric: args.rubric, input: args.input, questions, scores: [] });
    } else {
        const cancel = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const bound = new Promise<{ hold: string }>((done) => {
            timer = setTimeout(() => { cancel.abort(); done({ hold: 'meaning_scorer_timeout' }); }, args.boundMs ?? JUDGE_STEP_MS - 10_000);
        });
        const result = await Promise.race([args.score(questions, cancel.signal).catch(() => ({ hold: 'meaning_scorer_error' })), bound]);
        if (timer) clearTimeout(timer);
        if ('scores' in result) scores = result.scores;
        rows = 'scores' in result
            ? judgeFocusCoaching({ rubric: args.rubric, input: args.input, questions, scores: result.scores })
            : judgeFocusCoaching({ rubric: args.rubric, input: args.input, questions, scores: null, scorerHold: result.hold });
    }
    try { args.onJudged?.({ questions, scores, rows }); } catch { /* the review record never changes a verdict */ }
    return rows;
}

/**
 * PO 2026-11-29 ("I want to see the bot's judgement as well as the input and output"): for a SYNTHETIC fixture only, the
 * judge's exact input (points, rail, saved transcript), output (both phrases) and judgement (every score, both verdicts) go
 * to the run's review directory, outside the checkout and the content-free receipt upload. The workflow uploads it as a
 * separate artifact kept 1 day; access follows the repository's artifact access.
 */
export interface CoachingReviewRecord {
    suite: string;
    release: string;
    /** The GitHub run and attempt that captured this take (null outside Actions). Written at capture, never inferred later. */
    run: string | null;
    fixture: string;
    points: readonly string[];
    statuses: readonly (string | null)[];
    transcript: string | null;
    transcriptStatus: TranscriptReadStatus | null;
    phrases: { well: string; next: string };
    /** Displayed = saved for this pair (the receipt's visible = saved row). */
    provenance: CoachingProvenance | null;
    /** PR 2: what was shown, or that nothing was (with why), so a failed take still leaves its inputs and attempts. */
    output: { shown: true } | { none: string };
    /** PR 2: the exact inputs (when verified) and the model's own pair before the guard (authorized run only). */
    review: ReviewEvidence | null;
    rubricVersion: string;
    /**
     * Sam on 343a8696: the input and output are written BEFORE the advisory take runs. `pending` that never became `complete`
     * means the advisory step did not finish; the input and output above are still the run's real sample.
     */
    judgement: 'pending' | 'complete';
    scored: Array<{ kind: string; phrase: string; point: string | null; criterion: string; hypothesis: string; entailment: number | null; contradiction: number | null }>;
    verdicts: Array<{ step: string; verdict: Verdict; detail: string; evidence: JudgeRow['evidence'] }>;
}

/** The packet of a synthetic fixture that has NO rubric: its real input and output only. Never judged, never a receipt row. */
export const REVIEW_ONLY_RUBRIC = Object.freeze({ version: 'review-only' });
/** The ONLY fixture that may leave a review-only packet: the full synthetic Focus take, by key AND by its pinned audio checksum. */
export const REVIEW_ONLY_FIXTURES: Readonly<Record<string, string>> = Object.freeze({
    focus_points_tts: '528cac3c11ca5cd18df119636212e654d4fcc6643f0e4b0bf943d581c1b42ccc',
});
/**
 * Which review packet a Focus fixture leaves. `judged`: it has a versioned rubric (the bot judges it, as before).
 * `review_only`: the one named synthetic fixture whose loaded checksum equals the pin here (the loader has already
 * matched the file to the manifest) leaves its input and output for offline review; nothing else about the run changes.
 * `none`: everything else, including a synthetic-labelled fixture that is not that exact audio. Its text is never written.
 */
/**
 * Review of #2205 (Sam): the NO-ANSWER review packet. The base record first; the evidence enrichment can only add to it. A packet
 * write or an evidence read that throws — synchronously or not — is swallowed: the packet is offline review material and never
 * decides whether the journey's remaining no-answer rows are written. Never throws.
 */
export async function recordNoAnswerPacket(packet: { record(input: FocusCoachingJudgeInput): void }, input: FocusCoachingJudgeInput,
    readReview: () => Promise<ReviewEvidence>): Promise<'recorded' | 'base_only' | 'not_recorded'> {
    try { packet.record(input); } catch { return 'not_recorded'; }
    try { const review = await readReview(); packet.record({ ...input, review }); return 'recorded'; } catch { return 'base_only'; }
}

export function coachingReviewMode(fixture: { key: string; kind: string; sha256: string }, rubric: CoachingRubric | null): 'judged' | 'review_only' | 'none' {
    if (fixture.kind !== 'synthetic') return 'none';
    if (rubric) return 'judged';
    return REVIEW_ONLY_FIXTURES[fixture.key] === fixture.sha256 ? 'review_only' : 'none';
}

export function coachingReviewRecord(args: {
    suite: string; release: string; fixture: string; rubric: Pick<CoachingRubric, 'version'>; input: FocusCoachingJudgeInput;
    questions: NliQuestion[] | { hold: string } | { none: true }; scores: readonly NliScore[] | null; rows: JudgeRow[];
    stage?: 'base' | 'judged';
}): CoachingReviewRecord {
    const qs = Array.isArray(args.questions) ? args.questions : [];
    const at = (i: number, k: keyof NliScore) => (args.scores && args.scores[i] && typeof args.scores[i][k] === 'number' ? Math.round(args.scores[i][k] * 1000) / 1000 : null);
    return {
        suite: args.suite, release: args.release, run: evidenceRunId(), fixture: args.fixture,
        points: args.input.labels, statuses: args.input.statuses, transcript: args.input.transcript,
        transcriptStatus: args.input.transcriptStatus ?? null,
        phrases: { well: args.input.well, next: args.input.next },
        provenance: args.input.provenance ?? null,
        output: args.input.noOutputReason ? { none: args.input.noOutputReason } : { shown: true },
        review: args.input.review ?? null,
        rubricVersion: args.rubric.version,
        judgement: args.stage === 'base' ? 'pending' : 'complete',
        scored: qs.map((q, i) => ({ kind: q.kind, phrase: q.phrase, point: q.point, criterion: q.criterion, hypothesis: q.hypothesis,
            entailment: at(i, 'entail'), contradiction: at(i, 'contradict') })),
        verdicts: args.rows.map((r) => ({ step: r.step, verdict: r.verdict, detail: r.detail, evidence: r.evidence })),
    };
}

export type ReviewWriteStatus = 'written' | 'dir_unset' | 'write_failed';
/**
 * Write the review record (0600) only when the review directory is configured; never throws. The outcome is logged as one
 * content-free line (Sam on 343a8696: a missing or failed write is visible, separately from acceptance).
 */
export function writeCoachingReview(dir: string | undefined, record: CoachingReviewRecord, write: (file: string, text: string) => void,
    log: (line: string) => void = (line) => console.log(line), receiptMeta?: Record<string, unknown>): { file: string | null; status: ReviewWriteStatus } {
    const text = `${JSON.stringify(record, null, 2)}\n`;
    const result = ((): { file: string | null; status: ReviewWriteStatus } => {
        if (!dir || !dir.trim()) return { file: null, status: 'dir_unset' };
        const file = resolve(dir, `${record.suite}.coaching-review.json`);
        try { write(file, text); return { file, status: 'written' }; } catch { return { file: null, status: 'write_failed' }; }
    })();
    // The take's own receipt names the exact packet bytes and run, so a packet of another take can never be paired with it. Every
    // write replaces the digest; a failed write clears it.
    if (receiptMeta) {
        receiptMeta.coachingPacketRun = record.run;
        receiptMeta.coachingPacketSha256 = result.status === 'written' ? createHash('sha256').update(text, 'utf8').digest('hex') : null;
    }
    try { log(`[coaching-review] ${record.suite} judgement=${record.judgement} write=${result.status}`); } catch { /* logging never changes a verdict */ }
    return result;
}

// ── J1.b (Open Mic): the same evaluation packet, advisory only (PO 2026-11-29: "i need the same data for j1.b") ──────────

export const OPEN_MIC_REVIEW_ROW = 'coaching is about this speech (bot, advisory)';
/** Grounding rubrics for Open Mic fixtures. The verdict is advisory: it goes to the review record, never the receipt. */
export const OPEN_MIC_REVIEW_RUBRICS: Readonly<Record<string, CoachingRubric>> = Object.freeze({
    open_mic_tts: Object.freeze({
        version: 'open-mic-review-v1',
        threshold: 0.7,
        floor: 0.3,
        points: Object.freeze({}),
        grounding: Object.freeze({
            anchors: Object.freeze(['schedule', 'schedules', 'deadline', 'deadlines', 'updates', 'board', 'owner', 'due', 'pilot', 'team',
                'reminder', 'reminders', 'friday', 'review', 'status', 'results', 'feedback', 'help', 'morning']),
            workedUnsupported: Object.freeze(['\\bbudget', '\\bcosts?\\b', '\\bprice', '\\bslides?\\b', '\\binvestors?\\b', '\\brevenue']),
            adviceUnsupported: Object.freeze(['\\bbudget', '\\bcosts?\\b', '\\bprice', '\\bslides?\\b', '\\binvestors?\\b', '\\brevenue']),
            contradictionFail: 0.8,
        }),
    }),
});
export function openMicReviewRubricFor(fixtureKey: string): CoachingRubric | null {
    return Object.prototype.hasOwnProperty.call(OPEN_MIC_REVIEW_RUBRICS, fixtureKey) ? OPEN_MIC_REVIEW_RUBRICS[fixtureKey] : null;
}

/** One contradiction question per phrase against the saved transcript (none without a transcript or phrases). */
export function groundingQuestions(input: { well: string; next: string; transcript: string | null }): NliQuestion[] {
    if (!input.transcript || !input.transcript.trim() || !input.well.trim() || !input.next.trim()) return [];
    return (['well', 'next'] as const).map((phrase) => ({ kind: 'contradiction' as const, phrase, point: null, criterion: `${phrase}_contradiction`,
        premise: input.transcript!.trim(), hypothesis: input[phrase].trim() }));
}

/** The bot's advisory take on an Open Mic pair: both phrases grounded in this speech. Missing evidence is HOLD. Pure. */
export function openMicAdvisoryRows(rubric: CoachingRubric, input: { well: string; next: string; transcript: string | null },
    questions: readonly NliQuestion[], scores: readonly NliScore[] | null, scorerHold?: string | null): JudgeRow[] {
    const base = { rubricVersion: rubric.version };
    if (!input.well.trim() || !input.next.trim()) return [{ step: OPEN_MIC_REVIEW_ROW, verdict: 'HOLD', detail: 'no coaching pair to judge', evidence: { ...base, reason: 'no_phrases' } }];
    const scored = Boolean(scores) && scores!.length === questions.length && questions.length > 0 && scores!.every(valid);
    // Lexical-only mode (the J1.b spec has no time budget for a model step): contradiction is not scored and says so.
    const lexicalOnly = scorerHold === 'lexical_only';
    const contra = (phrase: PhraseKey) => {
        const i = questions.findIndex((q) => q.phrase === phrase);
        return lexicalOnly ? 0 : scored && i >= 0 ? scores![i].contradict : null;
    };
    const gWell = phraseGrounding(rubric, 'well', input.well, contra('well'), input.transcript);
    const gNext = phraseGrounding(rubric, 'next', input.next, contra('next'), input.transcript);
    const round = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);
    const ev = { ...base, groundingWell: gWell.verdict, groundingWellReason: gWell.reason, contradictionWell: lexicalOnly ? null : round(contra('well')),
        groundingNext: gNext.verdict, groundingNextReason: gNext.reason, contradictionNext: lexicalOnly ? null : round(contra('next')),
        unsupportedDetailWords: input.transcript ? unsupportedDetailCount(input.well, input.transcript, orderedSignpostPraise(input.well, input.transcript)) : null,
        scorer: scored ? 'served_nli' : scorerHold ?? 'not_scored' };
    const parts = [gWell.verdict, gNext.verdict];
    const verdict: Verdict = parts.includes('FAIL') ? 'FAIL' : parts.every((p) => p === 'PASS') ? 'PASS' : 'HOLD';
    const mode = lexicalOnly ? ' (lexical check only; contradiction not scored)' : '';
    const detail = verdict === 'PASS' ? `both phrases are grounded in this speech (advisory)${mode}`
        : verdict === 'FAIL' ? `a phrase is not grounded in this speech: ${[gWell.verdict === 'FAIL' ? `what worked (${gWell.reason})` : null, gNext.verdict === 'FAIL' ? `what to try next (${gNext.reason})` : null].filter(Boolean).join('; ')}`
            : 'the grounding evidence is not conclusive (advisory)';
    return [{ step: OPEN_MIC_REVIEW_ROW, verdict, detail, evidence: ev }];
}
