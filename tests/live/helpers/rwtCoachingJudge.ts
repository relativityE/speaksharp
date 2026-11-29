/**
 * J3.b — AUTOMATED COACHING JUDGE (PO 2026-11-29: "This is what a bot needs to run similar to nightly regression … If you
 * know you need some output to decide or judge success, instrument it").
 *
 * Replaces the named human check "Focus coaching helps cover the chosen points" and the keyword-only HOLD of "Focus coaching
 * refers to an open point" for fixtures that carry a versioned rubric. The judge scores the live coaching phrases with the
 * app's OWN served NLI model (the pinned `nli-deberta-v3-xsmall` bytes, through the app's own served meaning worker) in an
 * ISOLATED browser context after the journey's timing-sensitive steps: no product consent, flag, cache or Gemini call is
 * touched in the journey's own context.
 *
 * Rubric (Sam 2026-11-29): not the matcher's speech-coverage rule. Each open point carries fixture-specific hypotheses that
 * describe ADVICE for that point, calibrated offline against accepted paraphrases and hard negatives (generic advice, a bare
 * point-name echo, advice for an already-covered point, an invented miss, wrong-subject advice). A hypothesis that let a hard
 * negative through was dropped (see `calibration` in the rubric).
 *
 * Content-free: phrases stay in memory. Rows carry only closed verdicts, the rubric version, criterion ids and scores.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@playwright/test';
import type { Verdict } from './rwtAcceptance';

/** The app's own pin list for the served meaning model (one authority; never copied). */
const pins = JSON.parse(readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../frontend/src/services/objective/meaning/meaningAssetPins.json'), 'utf8',
)) as { modelId: string; servedFrom: string; files: Array<{ path: string; sha256: string; bytes: number }> };

export const FOCUS_COACHING_HELPS_ROW = 'Focus coaching helps cover the chosen points';
export const FOCUS_COACHING_OPEN_POINT_ROW = 'Focus coaching refers to an open point';

export interface CoachingRubric {
    version: string;
    /** A phrase addresses a point when its best hypothesis entailment is at or above this. */
    threshold: number;
    /** Below this for every open point, the advice clearly misses them (FAIL); between floor and threshold is HOLD. */
    floor: number;
    /** Open point label (exactly as the fixture and rail name it) → criterion id → hypothesis. */
    points: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/**
 * Versioned rubrics, keyed by fixture. Calibration (2026-11-29, served model on production e17647b1, entailment P):
 *   point 3 — accepted paraphrases 0.97–0.99; every hard negative ≤ 0.07.
 *   point 4 — accepted paraphrases 0.84–0.99 (incl. "track results, like fewer missed deadlines" and "how you will know the
 *             board is working"); worst hard negative 0.38 (an invented miss). Dropped: "mentions tracking missed deadlines"
 *             (a bare echo scored 0.97) and "explaining how success will be measured" (wrong-subject advice scored 0.79).
 */
export const FOCUS_COACHING_RUBRICS: Readonly<Record<string, CoachingRubric>> = Object.freeze({
    focus_points_partial_tts: Object.freeze({
        version: 'focus-coaching-rubric-v1',
        threshold: 0.7,
        floor: 0.3,
        points: Object.freeze({
            'Pilot the board with one team for two weeks.': Object.freeze({
                p3_duration: 'The speaker should say how long the pilot will run.',
                p3_length: 'The advice suggests stating the length of the pilot.',
                p3_topic: 'The advice is about piloting the board with one team for two weeks.',
            }),
            'Measure missed deadlines and time spent on status requests.': Object.freeze({
                p4_track: 'The speaker should say how results will be tracked.',
                p4_topic: 'The advice is about measuring missed deadlines and time spent on status requests.',
            }),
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
}

/** One premise/hypothesis question for the scorer. */
export interface NliQuestion { phrase: 'well' | 'next'; point: string; criterion: string; premise: string; hypothesis: string }

/** The open points the rail ended with, each with its rubric criteria. null when the rail evidence cannot say. */
export function openPointQuestions(rubric: CoachingRubric, input: FocusCoachingJudgeInput): NliQuestion[] | { hold: string } | { none: true } {
    if (input.labels.length === 0 || input.statuses.length !== input.labels.length) return { hold: 'rail_evidence_missing' };
    if (input.statuses.some((s) => s !== 'covered' && s !== 'partial' && s !== 'missing')) return { hold: 'rail_status_unsettled' };
    const open = input.labels.filter((_, i) => input.statuses[i] === 'partial' || input.statuses[i] === 'missing');
    if (open.length === 0) return { none: true };
    if (input.well.trim() === '' && input.next.trim() === '') return { hold: 'no_phrases' };
    const questions: NliQuestion[] = [];
    for (const label of open) {
        const criteria = rubric.points[label.trim()];
        if (!criteria) return { hold: 'open_point_without_rubric' };
        for (const [criterion, hypothesis] of Object.entries(criteria)) {
            for (const phrase of ['well', 'next'] as const) {
                const premise = input[phrase].trim();
                if (premise) questions.push({ phrase, point: label.trim(), criterion, premise, hypothesis });
            }
        }
    }
    return questions;
}

export interface JudgeRow { step: string; verdict: Verdict; detail: string; evidence: Record<string, string | number | boolean | null> }

/**
 * The two judged rows from scored questions. `scores[i]` is the entailment for `questions[i]`; a scorer failure is a HOLD
 * (`scorerHold`), never a pass and never a FAIL. Pure.
 */
export function judgeFocusCoaching(args: {
    rubric: CoachingRubric;
    input: FocusCoachingJudgeInput;
    questions: NliQuestion[] | { hold: string } | { none: true };
    scores: readonly number[] | null;
    scorerHold?: string | null;
}): JudgeRow[] {
    const { rubric, input, questions } = args;
    const base = { rubricVersion: rubric.version } as const;
    const pair = (open: JudgeRow, helps: JudgeRow) => [open, helps];
    if ('none' in questions) {
        const open = { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'PASS' as const, detail: 'every point was explicitly covered; there is no open point to name', evidence: { ...base, openPoints: 0 } };
        return pair(open, helpsFrom(open, input.omission, base));
    }
    if ('hold' in questions) {
        const open = { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'HOLD' as const, detail: `the open points cannot be judged (${questions.hold})`, evidence: { ...base, reason: questions.hold } };
        return pair(open, helpsFrom(open, input.omission, base));
    }
    const scores = args.scores;
    if (!scores || scores.length !== questions.length || scores.some((s) => typeof s !== 'number' || !Number.isFinite(s) || s < 0 || s > 1)) {
        const reason = args.scorerHold ?? 'scores_unavailable';
        const open = { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'HOLD' as const, detail: `the served meaning model could not score the advice (${reason})`, evidence: { ...base, reason } };
        return pair(open, helpsFrom(open, input.omission, base));
    }
    const points = [...new Set(questions.map((q) => q.point))];
    const best = points.map((point) => {
        let top = { score: -1, criterion: '', phrase: '' };
        questions.forEach((q, i) => { if (q.point === point && scores[i] > top.score) top = { score: scores[i], criterion: q.criterion, phrase: q.phrase }; });
        return { point, ...top };
    });
    const addressed = best.filter((b) => b.score >= rubric.threshold);
    const max = best.reduce((m, b) => (b.score > m.score ? b : m), best[0]);
    const evidence = {
        ...base, openPoints: points.length, pointsAddressed: addressed.length,
        bestScore: Math.round(max.score * 1000) / 1000, bestCriterion: max.criterion, bestPhrase: max.phrase,
        scores: best.map((b) => `${b.criterion}:${b.phrase}:${Math.round(b.score * 1000) / 1000}`).join(','),
    };
    const open: JudgeRow = addressed.length > 0
        ? { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'PASS', detail: `the advice addresses ${addressed.length} of ${points.length} open point(s) by meaning (served NLI, ${rubric.version})`, evidence }
        : max.score < rubric.floor
            ? { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'FAIL', detail: `the advice addresses none of the ${points.length} open point(s) (best ${evidence.bestScore} < ${rubric.floor})`, evidence }
            : { step: FOCUS_COACHING_OPEN_POINT_ROW, verdict: 'HOLD', detail: `the advice is ambiguous for the open points (best ${evidence.bestScore}, between ${rubric.floor} and ${rubric.threshold})`, evidence };
    return pair(open, helpsFrom(open, input.omission, evidence));
}

/** "Helps cover the chosen points": addresses an open point AND claims no omission the matcher cannot know. */
function helpsFrom(open: JudgeRow, omission: Verdict, evidence: Record<string, string | number | boolean | null>): JudgeRow {
    const ev = { ...evidence, openPointVerdict: open.verdict, omissionVerdict: omission };
    if (open.verdict === 'FAIL' || omission === 'FAIL') {
        return { step: FOCUS_COACHING_HELPS_ROW, verdict: 'FAIL', detail: open.verdict === 'FAIL' ? 'the advice does not address any open point' : 'the advice claims an omission the matcher cannot know', evidence: ev };
    }
    if (open.verdict === 'PASS' && omission === 'PASS') {
        return { step: FOCUS_COACHING_HELPS_ROW, verdict: 'PASS', detail: 'the advice addresses an open point and claims no unsupported omission', evidence: ev };
    }
    return { step: FOCUS_COACHING_HELPS_ROW, verdict: 'HOLD', detail: 'the open-point or omission evidence is not conclusive', evidence: ev };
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

export const JUDGE_LOAD_TIMEOUT_MS = 120_000;
export const JUDGE_QUESTION_TIMEOUT_MS = 15_000;

/**
 * Score questions with the served model in a FRESH browser context on the app origin (no session, consent or flag of the
 * journey's context is touched). Returns entailment per question, or a closed HOLD reason.
 */
export async function scoreWithServedMeaningModel(browser: Browser, origin: string, questions: readonly NliQuestion[]): Promise<{ scores: number[] } | { hold: string }> {
    if (questions.length === 0) return { scores: [] };
    const context = await browser.newContext();
    try {
        const page = await context.newPage();
        await page.goto(new URL('/', origin).href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        const workerUrl = await discoverMeaningWorkerUrl(origin, (url) => page.evaluate(async (u) => {
            try { const r = await fetch(u, { cache: 'no-store' }); return r.ok ? await r.text() : null; } catch { return null; }
        }, url));
        if (!workerUrl) return { hold: 'meaning_worker_not_found' };
        const model = meaningModelPins(origin);
        const result = await page.evaluate(async ({ workerUrl, model, questions, loadMs, askMs }) => {
            const worker = new Worker(workerUrl, { type: 'module' });
            let nextId = 1;
            const pending = new Map<number, (d: { type: string; entail?: number; code?: string }) => void>();
            worker.onmessage = (e: MessageEvent) => { const d = e.data; if (d.type === 'progress') return; const p = pending.get(d.id); if (p) { pending.delete(d.id); p(d); } };
            const ask = (msg: Record<string, unknown>, ms: number) => new Promise<{ type: string; entail?: number; code?: string }>((resolve) => {
                const id = nextId++;
                const timer = setTimeout(() => { pending.delete(id); resolve({ type: 'timeout' }); }, ms);
                pending.set(id, (d) => { clearTimeout(timer); resolve(d); });
                worker.postMessage({ id, ...msg });
            });
            try {
                const loaded = await ask({ type: 'load', mode: 'download', modelId: model.modelId, pins: model.pins, scope: model.scope }, loadMs);
                if (loaded.type !== 'loaded') return { hold: `meaning_model_${loaded.type === 'error' ? 'error' : loaded.type}` };
                const scores: number[] = [];
                for (const q of questions) {
                    const r = await ask({ type: 'nli', premise: q.premise, hypothesis: q.hypothesis }, askMs);
                    if (r.type !== 'nli-result' || typeof r.entail !== 'number') return { hold: 'meaning_question_failed' };
                    scores.push(r.entail);
                }
                return { scores };
            } finally { worker.terminate(); }
        }, { workerUrl, model, questions: questions.map((q) => ({ premise: q.premise, hypothesis: q.hypothesis })), loadMs: JUDGE_LOAD_TIMEOUT_MS, askMs: JUDGE_QUESTION_TIMEOUT_MS });
        return result;
    } catch {
        return { hold: 'meaning_scorer_error' };
    } finally {
        await context.close().catch(() => {});
    }
}

export const JUDGE_STEP_MS = 180_000;

/**
 * The judged rows for one recorded pair: questions → served-model scores (bounded) → verdicts. Every failure to score is a
 * closed HOLD; nothing here can turn missing evidence into PASS.
 */
export async function focusCoachingJudgeRows(args: {
    rubric: CoachingRubric;
    input: FocusCoachingJudgeInput;
    score: (questions: readonly NliQuestion[]) => Promise<{ scores: number[] } | { hold: string }>;
    boundMs?: number;
    /** Receives exactly what was judged (for the restricted review record). */
    onJudged?: (judged: { questions: NliQuestion[] | { hold: string } | { none: true }; scores: readonly number[] | null; rows: JudgeRow[] }) => void;
}): Promise<JudgeRow[]> {
    const questions = openPointQuestions(args.rubric, args.input);
    let scores: number[] | null = null;
    let rows: JudgeRow[];
    if (!Array.isArray(questions)) {
        rows = judgeFocusCoaching({ rubric: args.rubric, input: args.input, questions, scores: null });
    } else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const bound = new Promise<{ hold: string }>((resolve) => { timer = setTimeout(() => resolve({ hold: 'meaning_scorer_timeout' }), args.boundMs ?? JUDGE_STEP_MS - 10_000); });
        const scored = await Promise.race([args.score(questions).catch(() => ({ hold: 'meaning_scorer_error' })), bound]);
        if (timer) clearTimeout(timer);
        if ('scores' in scored) scores = scored.scores;
        rows = 'scores' in scored
            ? judgeFocusCoaching({ rubric: args.rubric, input: args.input, questions, scores: scored.scores })
            : judgeFocusCoaching({ rubric: args.rubric, input: args.input, questions, scores: null, scorerHold: scored.hold });
    }
    try { args.onJudged?.({ questions, scores, rows }); } catch { /* the review record never changes a verdict */ }
    return rows;
}

/**
 * PO 2026-11-29 ("provide me the input and output from this and I will judge or give guidance"): for a SYNTHETIC fixture
 * only, the judge's exact input and output are written to the run's restricted review directory (outside the checkout and
 * the content-free receipt upload). The workflow uploads it as a separate restricted artifact kept for 1 day.
 */
export interface CoachingReviewRecord {
    suite: string;
    release: string;
    fixture: string;
    points: readonly string[];
    statuses: readonly (string | null)[];
    phrases: { well: string; next: string };
    rubricVersion: string;
    scored: Array<{ phrase: string; point: string; criterion: string; hypothesis: string; entailment: number | null }>;
    verdicts: Array<{ step: string; verdict: Verdict; detail: string }>;
}

export function coachingReviewRecord(args: {
    suite: string; release: string; fixture: string; rubric: CoachingRubric; input: FocusCoachingJudgeInput;
    questions: NliQuestion[] | { hold: string } | { none: true }; scores: readonly number[] | null; rows: JudgeRow[];
}): CoachingReviewRecord {
    const qs = Array.isArray(args.questions) ? args.questions : [];
    return {
        suite: args.suite, release: args.release, fixture: args.fixture,
        points: args.input.labels, statuses: args.input.statuses,
        phrases: { well: args.input.well, next: args.input.next },
        rubricVersion: args.rubric.version,
        scored: qs.map((q, i) => ({ phrase: q.phrase, point: q.point, criterion: q.criterion, hypothesis: q.hypothesis,
            entailment: args.scores && typeof args.scores[i] === 'number' ? Math.round(args.scores[i] * 1000) / 1000 : null })),
        verdicts: args.rows.map((r) => ({ step: r.step, verdict: r.verdict, detail: r.detail })),
    };
}

/** Write the review record (0600) only when the restricted review directory is configured; never throws. */
export function writeCoachingReview(dir: string | undefined, record: CoachingReviewRecord, write: (file: string, text: string) => void): string | null {
    if (!dir || !dir.trim()) return null;
    const file = resolve(dir, `${record.suite}.coaching-review.json`);
    try { write(file, `${JSON.stringify(record, null, 2)}\n`); return file; } catch { return null; }
}
