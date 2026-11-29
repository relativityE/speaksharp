// @vitest-environment node
/**
 * J3.b automated coaching judge (PO 2026-11-29: a bot adjudicates; no named human check). Offline: the served-model scores
 * below are the calibration measured on production e17647b1 with the pinned nli-deberta-v3-xsmall bytes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    FOCUS_COACHING_HELPS_ROW, FOCUS_COACHING_OPEN_POINT_ROW, coachingReviewRecord, coachingRubricFor, discoverMeaningWorkerUrl, focusCoachingJudgeRows,
    judgeFocusCoaching, meaningModelPins, openPointQuestions, writeCoachingReview, type FocusCoachingJudgeInput, type NliQuestion,
} from '../live/helpers/rwtCoachingJudge';
import { meaningModelResponsePins, meaningModelScope } from '../../frontend/src/services/objective/meaning/meaningAssetPins';
import { requiredAutomatedRows, requiredHumanObservations, validateReceipt, type ReceiptRow } from '../live/helpers/rwtAcceptance';

const rubric = coachingRubricFor('focus_points_partial_tts')!;
const LABELS = [
    'Updates get lost across scattered tools.',
    'A shared board assigns an owner and deadline.',
    'Pilot the board with one team for two weeks.',
    'Measure missed deadlines and time spent on status requests.',
];
const STATUSES = ['covered', 'covered', 'partial', 'missing'];
const input = (well: string, next: string, omission: ReceiptRow['verdict'] = 'PASS'): FocusCoachingJudgeInput =>
    ({ well, next, labels: LABELS, statuses: STATUSES, omission });

/** Score every question with a per-(phrase, criterion) table; unknown pairs score 0. */
const scoresFor = (qs: NliQuestion[], table: Record<string, number>) => qs.map((q) => table[`${q.phrase}:${q.criterion}`] ?? 0);
const judge = (i: FocusCoachingJudgeInput, table: Record<string, number>) => {
    const questions = openPointQuestions(rubric, i);
    return judgeFocusCoaching({ rubric, input: i, questions, scores: Array.isArray(questions) ? scoresFor(questions, table) : null });
};
const verdicts = (rows: ReturnType<typeof judge>) => Object.fromEntries(rows.map((r) => [r.step, r.verdict]));

describe('rubric v1 on the calibration scores (served model, e17647b1)', () => {
    it('accepted advice for point 3 or point 4 PASSes both judged rows', () => {
        // "Next time, spell out the pilot length, two weeks with one team…" → p3_duration 0.99, p3_topic 0.97
        expect(verdicts(judge(input('Solid structure.', 'Spell out the pilot length.'), { 'next:p3_duration': 0.99, 'next:p3_topic': 0.97 })))
            .toEqual({ [FOCUS_COACHING_OPEN_POINT_ROW]: 'PASS', [FOCUS_COACHING_HELPS_ROW]: 'PASS' });
        // "Wrap up with how you'll track results, like fewer missed deadlines." → p4_track 0.98 (p4_topic 0)
        expect(verdicts(judge(input('Clear opening.', 'Track results.'), { 'next:p4_track': 0.98 })))
            .toEqual({ [FOCUS_COACHING_OPEN_POINT_ROW]: 'PASS', [FOCUS_COACHING_HELPS_ROW]: 'PASS' });
    });

    it('hard negatives FAIL: generic advice, a bare echo, a covered-point re-explanation, wrong-subject advice', () => {
        // Calibrated maxima on the kept criteria: generic 0.01, echo "Measure missed deadlines." 0.09, covered 0.11, wrong-dur 0.07.
        for (const table of [{ 'next:p4_track': 0.01 }, { 'next:p4_track': 0.09 }, { 'next:p4_track': 0.11 }, { 'next:p3_length': 0.07 }]) {
            expect(verdicts(judge(input('Nice pace.', 'Some advice.'), table)))
                .toEqual({ [FOCUS_COACHING_OPEN_POINT_ROW]: 'FAIL', [FOCUS_COACHING_HELPS_ROW]: 'FAIL' });
        }
    });

    it('a score between the floor and the threshold is HOLD (the invented miss scored 0.38): never PASS, never a guess', () => {
        expect(verdicts(judge(input('a', 'b'), { 'next:p4_track': 0.38 })))
            .toEqual({ [FOCUS_COACHING_OPEN_POINT_ROW]: 'HOLD', [FOCUS_COACHING_HELPS_ROW]: 'HOLD' });
    });

    it('addressing an open point still FAILs "helps cover" when the pair claims an unsupported omission', () => {
        const rows = judge(input('a', 'b', 'FAIL'), { 'next:p3_duration': 0.99 });
        expect(verdicts(rows)).toEqual({ [FOCUS_COACHING_OPEN_POINT_ROW]: 'PASS', [FOCUS_COACHING_HELPS_ROW]: 'FAIL' });
        expect(verdicts(judge(input('a', 'b', 'HOLD'), { 'next:p3_duration': 0.99 }))[FOCUS_COACHING_HELPS_ROW]).toBe('HOLD');
    });

    it('the dropped criteria are not in the rubric (each let a hard negative through in calibration)', () => {
        const hyps = Object.values(rubric.points).flatMap((c) => Object.values(c));
        expect(hyps).not.toContain('The advice mentions tracking missed deadlines.');
        expect(hyps).not.toContain('The advice suggests explaining how success will be measured.');
        expect(rubric).toMatchObject({ version: 'focus-coaching-rubric-v1', threshold: 0.7, floor: 0.3 });
    });
});

describe('open points come from the rail; missing evidence is HOLD', () => {
    it('only partial/missing points are asked, each against both phrases', () => {
        const qs = openPointQuestions(rubric, input('w', 'n')) as NliQuestion[];
        expect(new Set(qs.map((q) => q.point))).toEqual(new Set([LABELS[2], LABELS[3]]));
        expect(qs).toHaveLength((3 + 2) * 2);
    });
    it('every point covered → PASS, nothing to name', () => {
        const i = { ...input('w', 'n'), statuses: ['covered', 'covered', 'covered', 'covered'] };
        expect(verdicts(judgeFocusCoaching({ rubric, input: i, questions: openPointQuestions(rubric, i), scores: null }))[FOCUS_COACHING_OPEN_POINT_ROW]).toBe('PASS');
    });
    it.each([
        ['an unsettled status', { statuses: ['covered', 'covered', 'pending', 'missing'] }, 'rail_status_unsettled'],
        ['a short rail', { statuses: ['covered'] }, 'rail_evidence_missing'],
        ['no phrases', { well: ' ', next: '' }, 'no_phrases'],
        ['an open point with no rubric', { labels: [...LABELS.slice(0, 3), 'Something else entirely.'] }, 'open_point_without_rubric'],
    ])('%s → HOLD', (_l, patch, reason) => {
        const i = { ...input('w', 'n'), ...patch } as FocusCoachingJudgeInput;
        const rows = judgeFocusCoaching({ rubric, input: i, questions: openPointQuestions(rubric, i), scores: null });
        expect(rows.map((r) => r.verdict)).toEqual(['HOLD', 'HOLD']);
        expect(rows[0].evidence.reason).toBe(reason);
    });
    it('a fixture without a rubric is not judged by the bot', () => {
        expect(coachingRubricFor('focus_points_tts')).toBeNull();
        expect(coachingRubricFor('toString')).toBeNull();
    });
});

describe('the scorer can only HOLD; it can never manufacture a PASS', () => {
    it.each([
        ['a scorer HOLD', async () => ({ hold: 'meaning_worker_not_found' }), 'meaning_worker_not_found'],
        ['a thrown scorer', async () => { throw new Error('boom'); }, 'meaning_scorer_error'],
        ['the wrong number of scores', async () => ({ scores: [0.99] }), 'scores_unavailable'],
        ['an out-of-range score', async (qs: readonly NliQuestion[]) => ({ scores: qs.map(() => 1.5) }), 'scores_unavailable'],
    ])('%s → HOLD', async (_l, score, reason) => {
        const rows = await focusCoachingJudgeRows({ rubric, input: input('w', 'n'), score: score as never });
        expect(rows.map((r) => r.verdict)).toEqual(['HOLD', 'HOLD']);
        expect(rows[0].evidence.reason).toBe(reason);
    });
    it('a scorer that never answers is bounded → HOLD', async () => {
        const rows = await focusCoachingJudgeRows({ rubric, input: input('w', 'n'), score: () => new Promise(() => {}), boundMs: 20 });
        expect(rows[0]).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'meaning_scorer_timeout' } });
    });
    it('rows are content-free: no phrase or label text, only closed ids and scores', async () => {
        const rows = await focusCoachingJudgeRows({ rubric, input: input('SECRET-WELL phrase', 'SECRET-NEXT phrase'),
            score: async (qs) => ({ scores: qs.map((q) => (q.criterion === 'p3_duration' && q.phrase === 'next' ? 0.99 : 0)) }) });
        const text = JSON.stringify(rows.map((r) => r.evidence));
        expect(text).not.toMatch(/SECRET|Pilot the board|Measure missed/);
        expect(rows[0].evidence).toMatchObject({ rubricVersion: 'focus-coaching-rubric-v1', pointsAddressed: 1, bestCriterion: 'p3_duration', bestPhrase: 'next' });
    });
});

describe('the served worker is discovered from the app module graph (content-hashed per release)', () => {
    const origin = 'https://app.example';
    const site = (files: Record<string, string>) => async (url: string) => files[new URL(url).pathname] ?? null;
    it('follows entry → chunk → chunk to the worker', async () => {
        const fetchText = site({
            '/': '<script type="module" src="/assets/main-AAA.js"></script>',
            '/assets/main-AAA.js': 'import("./assets/FocusMeaningOptIn-BBB.js")',
            '/assets/FocusMeaningOptIn-BBB.js': '"assets/MeaningMatcher-CCC.js"',
            '/assets/MeaningMatcher-CCC.js': 'new URL("assets/meaning.worker-DDD_e.js", import.meta.url)',
        });
        expect(await discoverMeaningWorkerUrl(origin, fetchText)).toBe('https://app.example/assets/meaning.worker-DDD_e.js');
    });
    it('absent or past the bound → null (HOLD upstream)', async () => {
        expect(await discoverMeaningWorkerUrl(origin, site({ '/': '<script src="/assets/main-AAA.js"></script>', '/assets/main-AAA.js': 'x' }))).toBeNull();
        expect(await discoverMeaningWorkerUrl(origin, site({}))).toBeNull();
        const deep = site({ '/': '"assets/a.js"', '/assets/a.js': '"assets/b.js"', '/assets/b.js': '"assets/meaning.worker-Z.js"' });
        expect(await discoverMeaningWorkerUrl(origin, deep, 1)).toBeNull();
    });
    it('uses the app\'s own pins (one authority)', () => {
        const mine = meaningModelPins(origin);
        expect(mine.scope).toBe(meaningModelScope(origin));
        expect(mine.pins).toEqual(meaningModelResponsePins(origin));
    });
});

describe('acceptance: J3.b (focus-points-partial) carries the judged row, not a human check', () => {
    it('no human observation is required for the partial suite; the full Focus suite is unchanged', () => {
        expect(requiredHumanObservations({ suite: 'focus-points-partial', rows: [] } as never)).toEqual([]);
        expect(requiredHumanObservations({ suite: 'focus-points-session', rows: [] } as never)).toEqual(['focus_coaching_covers_points']);
    });
    it('the judged row is a required product row of the partial suite only', () => {
        expect(requiredAutomatedRows('focus-points-partial')!.product).toContain(FOCUS_COACHING_HELPS_ROW);
        expect(requiredAutomatedRows('focus-points-session')!.product).not.toContain(FOCUS_COACHING_HELPS_ROW);
    });
    it('under a proved EXTERNAL parent the judged row may be EXTERNAL (not exercised); in another suite EXTERNAL is refused', () => {
        const judged: ReceiptRow = { step: FOCUS_COACHING_HELPS_ROW, verdict: 'EXTERNAL', detail: 'not exercised' };
        const outOfScope = (suite: string) => validateReceipt({ suite, release: 'e'.repeat(40), meta: { fixtureKind: 'synthetic' }, rows: [judged], readback: { journeys: [], reportedJourneyIds: [], missingBindings: [] } } as never)
            .errors.some((e: string) => e.includes(`row "${FOCUS_COACHING_HELPS_ROW}" is EXTERNAL, but EXTERNAL is allowed only on the coaching rows`));
        expect(outOfScope('focus-points-partial')).toBe(false);
        expect(outOfScope('focus-points-session')).toBe(true);
    });
});

describe('wiring: the journey records the pair and judges it after the timing-sensitive steps', () => {
    const root = path.resolve(__dirname, '..', '..');
    const journey = readFileSync(path.join(root, 'tests/live/helpers/rwtJourney.ts'), 'utf8');
    const focus = readFileSync(path.join(root, 'tests/live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
    it('focusCoachingRows hands the pair to the judge instead of writing the human row when a judge is attached', () => {
        const fn = journey.slice(journey.indexOf('export async function focusCoachingRows('));
        expect(fn).toContain('request.coachingJudge.record({ well, next, labels: request.openPoints.labels, statuses: request.openPoints.statuses, omission: omission.status });');
        expect(fn).toContain('receipt.row(FOCUS_COACHING_HELPS_ROW, judged.verdict, judged.detail);');
    });
    it('the judge step runs after the harness parity counts and before the account is deleted, with a HOLD if it never wrote', () => {
        const parity = focus.indexOf("await steps.step('harness parity counts'");
        const judgeStep = focus.indexOf("await steps.step('coaching judge (served meaning model)'");
        expect(parity).toBeGreaterThan(-1);
        expect(judgeStep).toBeGreaterThan(parity);
        expect(focus.indexOf("scorerHold: 'judge_step_timeout'")).toBeGreaterThan(judgeStep);
        expect(focus).toContain('const coachingRubric = coachingRubricFor(fixtureKey);');
    });
});

describe('restricted review record (PO 2026-11-29: the exact judged input and output, synthetic fixture, 1-day artifact)', () => {
    it('carries the points, rail, both phrases, every scored criterion and the verdicts', async () => {
        let judged: Parameters<NonNullable<Parameters<typeof focusCoachingJudgeRows>[0]['onJudged']>>[0] | null = null;
        const i = input('Clear opening.', 'Spell out the pilot length.');
        const rows = await focusCoachingJudgeRows({ rubric, input: i, onJudged: (j) => { judged = j; },
            score: async (qs) => ({ scores: qs.map((q) => (q.criterion === 'p3_duration' && q.phrase === 'next' ? 0.99 : 0)) }) });
        const record = coachingReviewRecord({ suite: 'focus-points-partial', release: 'r'.repeat(40), fixture: 'focus_points_partial_tts', rubric, input: i, ...judged! });
        expect(record).toMatchObject({ points: LABELS, statuses: STATUSES, phrases: { well: 'Clear opening.', next: 'Spell out the pilot length.' }, rubricVersion: rubric.version });
        expect(record.scored).toHaveLength(10);
        expect(record.scored.find((x) => x.criterion === 'p3_duration' && x.phrase === 'next')!.entailment).toBe(0.99);
        expect(record.verdicts.map((v) => v.verdict)).toEqual(rows.map((r) => r.verdict));
    });
    it('a scorer HOLD still records the input with null scores', async () => {
        let judged: Parameters<NonNullable<Parameters<typeof focusCoachingJudgeRows>[0]['onJudged']>>[0] | null = null;
        await focusCoachingJudgeRows({ rubric, input: input('w', 'n'), onJudged: (j) => { judged = j; }, score: async () => ({ hold: 'meaning_worker_not_found' }) });
        const record = coachingReviewRecord({ suite: 's', release: 'r', fixture: 'f', rubric, input: input('w', 'n'), ...judged! });
        expect(record.scored.every((x) => x.entailment === null)).toBe(true);
        expect(record.verdicts.map((v) => v.verdict)).toEqual(['HOLD', 'HOLD']);
    });
    it('is written only when the restricted directory is configured, and a write failure never throws', () => {
        const writes: string[] = [];
        const rec = coachingReviewRecord({ suite: 'focus-points-partial', release: 'r', fixture: 'f', rubric, input: input('w', 'n'), questions: { none: true }, scores: null, rows: [] });
        expect(writeCoachingReview(undefined, rec, (f) => writes.push(f))).toBeNull();
        expect(writeCoachingReview('  ', rec, (f) => writes.push(f))).toBeNull();
        expect(writeCoachingReview('/tmp/review', rec, (f) => writes.push(f))).toBe('/tmp/review/focus-points-partial.coaching-review.json');
        expect(writeCoachingReview('/tmp/review', rec, () => { throw new Error('disk'); })).toBeNull();
        expect(writes).toEqual(['/tmp/review/focus-points-partial.coaching-review.json']);
    });
    it('the workflow uploads only the review files, restricted, for 1 day, outside the content-free receipt upload', () => {
        const wf = readFileSync(path.resolve(__dirname, '../../.github/workflows/rc-gates.yml'), 'utf8');
        const step = wf.slice(wf.indexOf('- name: Upload coaching review (restricted, synthetic fixture, 1 day)'));
        expect(step.slice(0, 600)).toMatch(/path: \$\{\{ runner\.temp \}\}\/rwt-coaching-review\/\*\.coaching-review\.json\n\s+retention-days: 1\n/);
        expect(wf).toContain('RWT_COACHING_REVIEW_DIR="$RUNNER_TEMP/rwt-coaching-review"');
        const receipts = wf.slice(wf.indexOf('- name: Upload RWT receipts (content-free)'), wf.indexOf('- name: Upload coaching review'));
        expect(receipts).not.toContain('coaching-review');
    });
});
