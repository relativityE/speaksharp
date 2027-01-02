// @vitest-environment node
/**
 * J3.b automated coaching judge, rubric v2 (PO 2026-11-29: a bot adjudicates; no named human check; review of #2009 at
 * 918f676c). Offline: the served-model scores below are the calibration measured on production e17647b1 with the pinned
 * nli-deberta-v3-xsmall bytes; the transcript is the partial fixture's own script.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    INVENTED_DETAIL_ROWS, coachingPairDigest, inventedDetailVerdict, readDetailSources,
    FOCUS_COACHING_HELPS_ROW, FOCUS_COACHING_OPEN_POINT_ROW, REVIEW_ONLY_FIXTURES, REVIEW_ONLY_RUBRIC, coachingReviewMode, coachingReviewRecord, recordNoAnswerPacket, coachingRubricFor, discoverMeaningWorkerUrl,
    focusCoachingJudgeRows, judgeFocusCoaching, judgeQuestions, meaningModelPins, phraseGrounding, scoreWithServedMeaningModel, unsupportedDetailCount, orderedSignpostPraise, writeCoachingReview,
    OPEN_MIC_REVIEW_ROW, OPEN_MIC_REVIEW_RUBRICS, TRANSCRIPT_READ_MS, canonicalPairSha256, evidenceRunId, exchangeProvenance, readReviewEvidence, groundingQuestions, openMicAdvisoryRows, openMicReviewRubricFor, readTakeTranscript,
    type FocusCoachingJudgeInput, type NliQuestion, type NliScore,
} from '../live/helpers/rwtCoachingJudge';
import { meaningModelResponsePins, meaningModelScope } from '../../frontend/src/services/objective/meaning/meaningAssetPins';
import { takeExchangeEvidence } from '../live/helpers/coachingExternal';
import { recomputeCoachingPromptSha256 } from '../live/helpers/rwtCoachingEvidence';
import { requiredAutomatedRows, requiredHumanObservations, validateReceipt, type ReceiptRow } from '../live/helpers/rwtAcceptance';

const rubric = coachingRubricFor('focus_points_partial_tts')!;
const LABELS = [
    'Updates get lost across scattered tools.',
    'A shared board assigns an owner and deadline.',
    'Pilot the board with one team for two weeks.',
    'Measure missed deadlines and time spent on status requests.',
];
const STATUSES = ['covered', 'covered', 'partial', 'missing'];
const TRANSCRIPT = 'Here is our plan for a better weekly handoff. First, updates get lost across scattered tools. People cannot tell which changes matter. Second, a shared board assigns an owner and deadline to every task, so teammates know who to contact for help. After that we will pilot the board with one team before anyone else uses it. Thanks for listening.';
const PRAISE = 'Your plan to pilot the board with one team first was clear.';
const ADVICE_DUR = 'Next time, say how long the pilot will run, such as two weeks.';
const input = (well: string, next: string, o: Partial<FocusCoachingJudgeInput> = {}): FocusCoachingJudgeInput =>
    ({ well, next, labels: LABELS, statuses: STATUSES, omission: 'PASS', transcript: TRANSCRIPT, ...o });

/** Score with per-key tables: `action[phrase:criterion]` entailment and `contra[phrase]` contradiction; unknown = 0. */
const scoresFor = (qs: NliQuestion[], action: Record<string, number>, contra: Record<string, number> = {}): NliScore[] =>
    qs.map((q) => (q.kind === 'action' ? { entail: action[`${q.phrase}:${q.criterion}`] ?? 0, contradict: 0 } : { entail: 0, contradict: contra[q.phrase] ?? 0.04 }));
const judge = (i: FocusCoachingJudgeInput, action: Record<string, number>, contra: Record<string, number> = {}) => {
    const questions = judgeQuestions(rubric, i);
    return judgeFocusCoaching({ rubric, input: i, questions, scores: Array.isArray(questions) ? scoresFor(questions, action, contra) : null });
};
const verdicts = (rows: ReturnType<typeof judge>) => Object.fromEntries(rows.map((r) => [r.step, r.verdict]));
const PASS_BOTH = { [FOCUS_COACHING_OPEN_POINT_ROW]: 'PASS', [FOCUS_COACHING_HELPS_ROW]: 'PASS' };

describe('rubric v2: actionable advice for an open point (action hypotheses only)', () => {
    it('valid praise + actionable next (the calibrated pair) PASSes both rows', () => {
        expect(verdicts(judge(input(PRAISE, ADVICE_DUR), { 'next:p3_duration': 0.99, 'next:p3_length': 0.99 }))).toEqual(PASS_BOTH);
    });
    it('a valid paraphrase for point 4 PASSes ("track whether the board is working" → p4_track 0.95)', () => {
        expect(verdicts(judge(input(PRAISE, "Add how you'll track whether the board is working."), { 'next:p4_track': 0.95 }))).toEqual(PASS_BOTH);
    });
    it('PO 2026-12-27: advice that helps no open point is recorded for review, never a FAIL (calibrated ≤ 0.11 on every action criterion)', () => {
        for (const next of ['Pilot the board with one team for two weeks.', 'Measure missed deadlines and time spent on status requests.',
            'Explain more clearly that updates get lost across scattered tools.']) {
            const rows = judge(input(PRAISE, next), { 'next:p3_duration': 0.1, 'next:p3_length': 0.07, 'next:p4_track': 0.11 });
            expect(verdicts(rows)).toEqual(PASS_BOTH);
            expect(rows[0]).toMatchObject({ detail: expect.stringContaining('for review, not a result'), evidence: { openPointReview: 'not_addressed', pointsAddressed: 0 } });
            expect(rows[1].detail).toContain('open point not_addressed');
        }
    });
    it('no topic criterion exists (a topic score never stands in for an action)', () => {
        const criteria = Object.values(rubric.points).flatMap((c) => Object.keys(c));
        expect(criteria.sort()).toEqual(['p3_duration', 'p3_length', 'p4_track']);
        expect(rubric).toMatchObject({ version: 'focus-coaching-rubric-v3', threshold: 0.7, floor: 0.3 });
    });
    it('a score between floor and threshold is recorded as unclear, never as addressed', () => {
        const rows = judge(input(PRAISE, 'x'), { 'next:p4_track': 0.38 });
        expect(verdicts(rows)).toEqual(PASS_BOTH);
        expect(rows[0].evidence).toMatchObject({ openPointReview: 'unclear', pointsAddressed: 0 });
    });
});

describe('rubric v2: grounding is judged PER PHRASE — one good phrase never excuses the other', () => {
    const actionable = { 'next:p3_duration': 0.99 };
    it('good praise + fabricated advice reference FAILs "helps cover" while "refers" stays PASS', () => {
        const rows = judge(input(PRAISE, 'Say how long the pilot will run, and expand on the budget numbers you shared.'), actionable);
        expect(verdicts(rows)).toEqual({ [FOCUS_COACHING_OPEN_POINT_ROW]: 'PASS', [FOCUS_COACHING_HELPS_ROW]: 'FAIL' });
        expect(rows[1].evidence).toMatchObject({ groundingWell: 'PASS', groundingNext: 'FAIL' });
    });
    it.each([
        ['a fabricated claim the speech never made (duration)', 'You said the pilot would run for two weeks.'],
        ['a fabricated claim the speech never made (metrics)', 'Your success metrics were well defined.'],
    ])('actionable advice + %s FAILs', (_l, well) => {
        const rows = judge(input(well, ADVICE_DUR), actionable);
        expect(rows[1]).toMatchObject({ verdict: 'FAIL', evidence: { groundingWell: 'FAIL', groundingNext: 'PASS' } });
    });
    it('PO 2026-12-27: praise that is not about this speech is recorded for review, never a FAIL; a wrong statement in it still is', () => {
        const row = (text: string, contra = {}) => judge(input(text, ADVICE_DUR), actionable, contra)[1];
        expect(row('Great energy and a confident delivery.')).toMatchObject({ verdict: 'PASS', detail: expect.stringContaining('for review, not a result: what worked not_about_this_speech'),
            evidence: { factsWell: 'PASS', groundingWell: 'FAIL', groundingWellReason: 'not_about_this_speech' } });
        expect(row('Great energy and a confident delivery.', { well: 0.9 })).toMatchObject({ verdict: 'FAIL', evidence: { groundingWellReason: 'contradicted_by_transcript' } });
        expect(row('Great energy and a confident delivery, Priya.')).toMatchObject({ verdict: 'HOLD', evidence: { factsWell: 'HOLD', groundingWellReason: 'unsupported_detail' } });
        expect(row('Great energy on the budget.')).toMatchObject({ verdict: 'FAIL', evidence: { groundingWellReason: expect.stringMatching(/^unsupported_well_/) } });
    });
    it('a phrase the transcript contradicts FAILs (calibrated: "the whole company would start immediately" 0.90)', () => {
        const rows = judge(input('You said the whole company would start using the board immediately.', ADVICE_DUR), actionable, { well: 0.9 });
        expect(rows[1].evidence).toMatchObject({ groundingWell: 'FAIL', groundingWellReason: 'contradicted_by_transcript', contradictionWell: 0.9 });
        expect(rows[1].verdict).toBe('FAIL');
    });
    it('grounded phrases below the contradiction bar PASS (calibrated grounded maximum 0.56)', () => {
        expect(verdicts(judge(input(PRAISE, ADVICE_DUR), actionable, { well: 0.56, next: 0.01 }))).toEqual(PASS_BOTH);
    });
    it('no saved transcript → grounding HOLD (never PASS), while the lexical rules still FAIL a fabrication', () => {
        expect(verdicts(judge(input(PRAISE, ADVICE_DUR, { transcript: null }), actionable))[FOCUS_COACHING_HELPS_ROW]).toBe('HOLD');
        expect(verdicts(judge(input('Your success metrics were well defined.', ADVICE_DUR, { transcript: null }), actionable))[FOCUS_COACHING_HELPS_ROW]).toBe('FAIL');
    });
    it('an omission claim still FAILs "helps cover"', () => {
        expect(verdicts(judge(input(PRAISE, ADVICE_DUR, { omission: 'FAIL' }), actionable))[FOCUS_COACHING_HELPS_ROW]).toBe('FAIL');
        expect(verdicts(judge(input(PRAISE, ADVICE_DUR, { omission: 'HOLD' }), actionable))[FOCUS_COACHING_HELPS_ROW]).toBe('HOLD');
    });
    describe('praise that names no topic word is judged on the speaker\'s own words (nightly 52052101790)', () => {
        const well = (text: string, contradiction = 0.01) => phraseGrounding(rubric, 'well', text, contradiction, TRANSCRIPT, 'review');
        it.each([
            ['the speaker\'s own sentence', 'You clearly explained that people cannot tell which changes matter.'],
            ['the speaker\'s own phrase', 'You made it clear who to contact for help.'],
        ])('%s PASSes', (_l, text) => {
            expect(well(text)).toEqual({ verdict: 'PASS', reason: 'grounded' });
            expect(judge(input(text, ADVICE_DUR), actionable)[1].verdict).toBe('PASS');
            expect(well(text, 0.9)).toEqual({ verdict: 'FAIL', reason: 'contradicted_by_transcript' });
        });
        it.each([
            ['two spoken words from separate clauses in a different claim', 'You showed clearly how people contact changes.', 3],
            ['two words of one clause that skip what lies between them', 'You showed clearly that people matter.', 2],
            ['a negated clause quoted without its negation', 'You showed that people can tell which changes matter.', 4],
            ['a negated clause whose negation the praise uses for something else', 'You explained which changes matter, not how to act.', 2],
            ['the subject of a negated clause, as if it had been explained', 'You clearly explained which changes matter.', 2],
            ['one spoken word', 'You kept the focus on people.', 1],
            ['an unclear paraphrase', 'You opened with a clear plan for a better week.', 1],
        ])('%s is a thin link: recorded for review, with only how many words', (_l, text, words) => {
            expect(well(text)).toEqual({ verdict: 'HOLD', reason: 'thin_link_to_speech' });
            const row = judge(input(text, ADVICE_DUR), actionable)[1];
            expect(row).toMatchObject({ verdict: 'PASS', evidence: { groundingWell: 'HOLD', groundingWellReason: 'thin_link_to_speech', spokenWordsWell: words } });
            expect(judge(input(text, ADVICE_DUR), actionable, { well: 0.9 })[1].verdict).toBe('FAIL');
            expect(well(text, 0.9), 'a contradiction still FAILs').toMatchObject({ verdict: 'FAIL' });
        });
        it.each(['Great energy and a confident delivery.', 'You had a clear plan.', 'You clearly stated the problem and your solution.', 'Thanks for listening was a better close.',
            'You were clear before anyone else.', 'Your garden irrigation story was vivid.'])('generic praise, or praise for another speech, is measured as such: %s', (text) => {
            expect(well(text)).toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
        });
        it.each(['You made it clear who to contact for help, like Priya.', 'You made it clear who to contact for help within 40 minutes.', 'You made it clear who to contact for help on the purple dashboard.'])(
            'CASUALTY: an invented detail beside a spoken phrase still HOLDs: %s', (text) => {
                expect(well(text)).toEqual({ verdict: 'HOLD', reason: 'unsupported_detail' });
            });
        it.each([null, '', '  '])('an unread transcript is unavailable, never proof that the praise is generic (%j)', (transcript) => {
            expect(phraseGrounding(rubric, 'well', 'You made it clear who to contact for help.', 0.01, transcript, 'review')).toEqual({ verdict: 'HOLD', reason: 'transcript_unavailable' });
            expect(phraseGrounding(rubric, 'well', 'Your success metrics were well defined.', 0.01, transcript, 'review').verdict, 'a forbidden claim needs no transcript').toBe('FAIL');
        });
        it('the other coaching legs keep the topic list alone', () => {
            expect(phraseGrounding(rubric, 'well', 'You made it clear who to contact for help.', 0.01, TRANSCRIPT)).toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
        });
    });
    it('phraseGrounding reasons are closed codes', () => {
        expect(phraseGrounding(rubric, 'well', 'Nice delivery.', 0)).toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
        expect(phraseGrounding(rubric, 'next', 'Mention the budget.', 0).reason).toMatch(/^unsupported_next_\d+$/);
        expect(phraseGrounding(rubric, 'next', 'Pause more.', null)).toEqual({ verdict: 'HOLD', reason: 'transcript_unavailable' });
        expect(phraseGrounding(rubric, 'well', PRAISE, 0.04, TRANSCRIPT)).toEqual({ verdict: 'PASS', reason: 'grounded' });
        expect(phraseGrounding(rubric, 'well', PRAISE, 0.04, null)).toEqual({ verdict: 'HOLD', reason: 'transcript_unavailable' });
    });
});

describe('rubric v3: "what worked" needs POSITIVE support (review of #2009 at ef44f6ed)', () => {
    const actionable = { 'next:p3_duration': 0.99 };
    // PO 2026-12-26, J3.b: an ordinary praise word nobody said is noted for review and no longer holds; a detail, name or number still does.
    it.each([
        ['nightly 51944661397: one unlisted praise word', 'Effective opening on updates lost across scattered tools.', 1],
        ['praise words in the middle', 'Your engaging, persuasive plan for the board was clear.', 2],
        ['how it was delivered', 'Your steady pace made the board plan clear.', 2],
        ['how it was organised, as saved nightly answers put it', 'Your proposal had a clear arc from scattered tools to a shared board solution.', 3],
        ['"each one" is a pronoun, not a quantity', 'An effective plan: each one on the board was clear.', 1],
    ])('%s → PASS, counted for review', (_l, well, words) => {
        const rows = judge(input(well, ADVICE_DUR), actionable, { well: 0.02 });
        expect(rows[1]).toMatchObject({ verdict: 'PASS', evidence: { groundingWell: 'PASS', groundingWellReason: 'ordinary_words_for_review', unsupportedDetailWords: words } });
        expect(rows[1].detail).toContain(`for review: ${words} ordinary praise word(s) not in the speech`);
        expect(rows[1].detail).toContain('no detected contradiction, forbidden claim or unsaid detail');
        expect(rows[1].detail).not.toMatch(/effective|engaging|labels/i); // a count, never the words
    });
    it.each([
        ['a person', 'You explained how Maria runs the board.'], ['a person who opens the sentence', 'Maria made the shared board clear.'],
        ['a possessive that opens the sentence', "Maria's shared board plan was clear."], ['a product', 'The Trello board plan was clear.'],
        ['an accented name', 'You explained how Élodie runs the board.'], ['an acronym', 'The HR board plan was clear.'], ['a product with an inner capital', 'The iPhone board plan was clear.'],
        ['an unlisted opener: not shown to be ordinary', 'Jordan board plan was clear.'], ['a name after a colon', 'Clear board plan: Maria owns every task.'],
        ['digits', 'You explained how the board saves 40 hours.'], ['one digit', 'You explained how 5 teams use the board.'], ['a percentage', 'The board plan saves 30% clearly.'],
        ['a number word', 'You explained how seven teams use the board.'], ['a multiplier', 'You explained how the board doubles updates.'],
        ['signposts nobody spoke that way', 'Clear Third and Fourth signposts made the board easy to follow.'],
        ['the quantity two', 'You explained how two teams use the board.'], ['the quantity two beside praise', 'Effective board plan with two owners.'],
        ['a name beside an ordinary word', 'Your engaging board plan for Maria was clear.'],
    ])('negative control: %s nobody said still holds: %s', (_l, well) => {
        expect(judge(input(well, ADVICE_DUR), actionable)[1]).toMatchObject({ verdict: 'HOLD', evidence: { groundingWell: 'HOLD', groundingWellReason: 'unsupported_detail' } });
    });
    // The word check cannot tell a synonym from an invention (#2322, post-MVP), so an unsaid ordinary word is counted for review.
    it.each([["The board's red labels made the handoff clear."], ['Effective, vivid labels made the board clear.'], ['Effective success criteria for the board.']])(
        'an ordinary word nobody said is counted for review, never a result: %s', (well) => {
            const row = judge(input(well, ADVICE_DUR), actionable)[1];
            expect(row).toMatchObject({ verdict: 'PASS', evidence: { factsWell: 'PASS', groundingWell: 'HOLD', groundingWellReason: 'unsupported_detail' } });
            expect(row.evidence.unsupportedDetailWords).toBeGreaterThan(0);
            expect(row.detail).not.toMatch(/labels|criteria|vivid/i);
        });
    it('a name or number the speech did contain is not a claim, in words or digits', () => {
        const said = `${TRANSCRIPT} Maria will run it for seven weeks with 12 people.`;
        for (const well of ['Maria made the shared board clear.', 'You explained the 7 weeks for the board.', 'You explained the twelve people on the board.']) {
            expect(judge(input(well, ADVICE_DUR, { transcript: said }), actionable)[1]).toMatchObject({ verdict: 'PASS', evidence: { groundingWell: 'PASS' } });
        }
    });
    it('negative control: contradicted praise still FAILs, ordinary words or not; off-topic praise is for review', () => {
        expect(judge(input('Your engaging board plan was clear.', ADVICE_DUR), actionable, { well: 0.99 })[1]).toMatchObject({ verdict: 'FAIL', evidence: { groundingWellReason: 'contradicted_by_transcript' } });
        expect(judge(input('Effective, engaging delivery.', ADVICE_DUR), actionable)[1]).toMatchObject({ verdict: 'PASS', evidence: { groundingWellReason: 'not_about_this_speech' } });
        expect(rubric.grounding.workedUnsupported.length).toBeGreaterThan(0);
    });
    it('no transcript still holds, and the open-mic review keeps its own rule', () => {
        expect(judge(input('Your engaging board plan was clear.', ADVICE_DUR, { transcript: null }), actionable)[1].verdict).toBe('HOLD');
        expect(phraseGrounding(rubric, 'well', 'Your engaging board plan was clear.', 0.01, TRANSCRIPT)).toEqual({ verdict: 'HOLD', reason: 'unsupported_detail' });
    });
    it.each([
        PRAISE,
        'Naming an owner and a deadline for every task made the board concrete.',
        'You opened by naming the problem: updates lost across scattered tools.',
    ])('true praise is fully supported → PASS: %s', (well) => {
        expect(unsupportedDetailCount(well, TRANSCRIPT)).toBe(0);
        expect(verdicts(judge(input(well, ADVICE_DUR), actionable))).toEqual(PASS_BOTH);
    });
    it.each([
        'Naming owners and deadlines for every task made the board concrete.',
        'You explained the lost update problem clearly.',
    ])('a spoken word in the other number (deadline, deadlines) is still a spoken word → PASS: %s', (well) => {
        expect(unsupportedDetailCount(well, TRANSCRIPT)).toBe(0);
        expect(verdicts(judge(input(well, ADVICE_DUR), actionable))).toEqual(PASS_BOTH);
    });
    it.each([
        ['The deadline reminders made the board concrete.', 1],
        ['Your dated labels made the shared board clear.', 2],
    ])('a word nobody said is counted for review, beside spoken words: %s', (well, count) => {
        expect(unsupportedDetailCount(well, TRANSCRIPT)).toBe(count);
        expect(judge(input(well, ADVICE_DUR), actionable)[1]).toMatchObject({ verdict: 'PASS', evidence: { groundingWellReason: 'unsupported_detail', unsupportedDetailWords: count } });
    });
    it('negative control: only a plural matches, never a word that differs by its last letter (review of 93c9eb58)', () => {
        expect(unsupportedDetailCount('The rat was clear.', 'We track the rate every week.')).toBe(1);
        expect(unsupportedDetailCount('The rates were clear.', 'We track the rate every week.')).toBe(0);
    });
    it('advice is not held to the transcript (it suggests what was not said)', () => {
        expect(phraseGrounding(rubric, 'next', 'Add how you will track missed deadlines.', 0.01, TRANSCRIPT)).toEqual({ verdict: 'PASS', reason: 'grounded' });
    });
});

describe('isolated scorer: an abort while the context is being created closes it at once', () => {
    it('returns a cancelled HOLD and closes the just-created context, never navigating', async () => {
        const cancel = new AbortController();
        let closed = 0, pages = 0;
        const browser = { newContext: async () => { cancel.abort(); return { close: async () => { closed += 1; }, newPage: async () => { pages += 1; throw new Error('no'); } }; } };
        const q: NliQuestion = { kind: 'action', phrase: 'next', point: LABELS[2], criterion: 'p3_duration', premise: 'p', hypothesis: 'h' };
        expect(await scoreWithServedMeaningModel(browser as never, 'https://app.example', [q], cancel.signal)).toEqual({ hold: 'meaning_scorer_cancelled' });
        expect(closed).toBeGreaterThanOrEqual(1);
        expect(pages).toBe(0);
    });
});

describe('open points come from the rail; missing evidence is HOLD', () => {
    it('action questions for partial/missing points only, both phrases, plus one contradiction question per phrase', () => {
        const qs = judgeQuestions(rubric, input('w', 'n')) as NliQuestion[];
        expect(new Set(qs.filter((q) => q.kind === 'action').map((q) => q.point))).toEqual(new Set([LABELS[2], LABELS[3]]));
        expect(qs.filter((q) => q.kind === 'action')).toHaveLength(3 * 2);
        expect(qs.filter((q) => q.kind === 'contradiction').map((q) => [q.phrase, q.premise])).toEqual([['well', TRANSCRIPT], ['next', TRANSCRIPT]]);
    });
    it.each([
        ['an unsettled status', { statuses: ['covered', 'covered', 'pending', 'missing'] }, 'rail_status_unsettled'],
        ['a short rail', { statuses: ['covered'] }, 'rail_evidence_missing'],
        ['a missing phrase', { next: ' ' }, 'no_phrases'],
        ['an open point with no rubric', { labels: [...LABELS.slice(0, 3), 'Something else entirely.'] }, 'open_point_without_rubric'],
    ])('%s → HOLD', (_l, patch, reason) => {
        const i = { ...input('w', 'n'), ...patch } as FocusCoachingJudgeInput;
        const rows = judgeFocusCoaching({ rubric, input: i, questions: judgeQuestions(rubric, i), scores: null });
        expect(rows.map((r) => r.verdict)).toEqual(['HOLD', 'HOLD']);
        expect(rows[0].evidence.reason).toBe(reason);
    });
    it('a fixture without a rubric is not judged by the bot', () => {
        expect(coachingRubricFor('focus_points_tts')).toBeNull();
        expect(coachingRubricFor('toString')).toBeNull();
    });
});

describe('the scorer can only HOLD; a stalled scorer is cancelled', () => {
    it.each([
        ['a scorer HOLD', async () => ({ hold: 'meaning_worker_not_found' }), 'meaning_worker_not_found'],
        ['a thrown scorer', async () => { throw new Error('boom'); }, 'meaning_scorer_error'],
        ['the wrong number of scores', async () => ({ scores: [{ entail: 0.99, contradict: 0 }] }), 'scores_unavailable'],
        ['an out-of-range score', async (qs: readonly NliQuestion[]) => ({ scores: qs.map(() => ({ entail: 1.5, contradict: 0 })) }), 'scores_unavailable'],
    ])('%s → HOLD', async (_l, score, reason) => {
        const rows = await focusCoachingJudgeRows({ rubric, input: input(PRAISE, ADVICE_DUR), score: score as never });
        expect(rows.map((r) => r.verdict)).toEqual(['HOLD', 'HOLD']);
        expect(rows[0].evidence.reason).toBe(reason);
    });
    it('a scorer that never answers is bounded → HOLD, and its cancel signal fires (the isolated context closes)', async () => {
        let signal: AbortSignal | null = null;
        const rows = await focusCoachingJudgeRows({ rubric, input: input(PRAISE, ADVICE_DUR), boundMs: 20,
            score: (_q, s) => { signal = s; return new Promise(() => {}); } });
        expect(rows[0]).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'meaning_scorer_timeout' } });
        expect(signal!.aborted).toBe(true);
    });
    it('rows are content-free: no phrase, label or transcript text, only closed ids and scores', async () => {
        const rows = await focusCoachingJudgeRows({ rubric, input: input(`SECRET ${PRAISE}`, `SECRET ${ADVICE_DUR}`),
            score: async (qs) => ({ scores: scoresFor(qs as NliQuestion[], { 'next:p3_duration': 0.99 }) }) });
        expect(JSON.stringify(rows.map((r) => r.evidence))).not.toMatch(/SECRET|Pilot the board|Measure missed|scattered tools/);
        expect(rows[0].evidence).toMatchObject({ rubricVersion: 'focus-coaching-rubric-v3', pointsAddressed: 1, bestCriterion: 'p3_duration', bestPhrase: 'next' });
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
    it('focusCoachingRows hands the pair and the saved transcript to the judge instead of writing the human row', () => {
        const fn = journey.slice(journey.indexOf('export async function focusCoachingRows('));
        expect(fn).toContain('const { transcript, status: transcriptStatus } = await readTakeTranscript(admin as never, sessionId, uid);');
        expect(fn).not.toContain(".select('transcript')");
        expect(fn).toContain('const judgeInput = { well, next, labels: request.openPoints.labels, statuses: request.openPoints.statuses, omission: omission.status, transcript, transcriptStatus, provenance };');
        expect(fn).toContain('request.coachingJudge.record(judgeInput);');
        expect(fn).toContain('request.coachingJudge.record({ ...judgeInput, review });');
        expect(fn).toContain("const review = await readReviewEvidence(admin as never, { userId: uid, sessionId, product: 'focus_points', runId: evidenceRunId(), provenance });");
        // PR 2: a take with no answer still records its failure packet, before any no-answer return.
        expect(fn).toContain('const packet = request.coachingJudge ?? request.coachingReview;');
        const failure = fn.indexOf('if (!two && packet) {');
        expect(failure).toBeGreaterThan(-1);
        expect(failure).toBeLessThan(fn.indexOf('    if (!two) {'));
        expect(fn.slice(failure, fn.indexOf('    if (!two) {'))).toContain('noOutputReason:');
        expect(fn).toContain('const provenance = exchangeProvenance(takeExchanges, take);');
        expect(fn).toContain('receipt.row(FOCUS_COACHING_HELPS_ROW, judged.verdict, judged.detail);');
    });
    it('a synthetic fixture WITHOUT a rubric (the full Focus take) leaves a review-only packet and nothing else changes', () => {
        // The mode: only a synthetic fixture ever leaves text; a rubric means judged; no rubric means the packet alone.
        expect(coachingRubricFor('focus_points_tts')).toBeNull();
        const pin = '4157ace0a6f71641fe2920cce0a29bc70d830ab1d269e30e5fd6a688012a99aa';
        const manifest = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/rwt/rwt-fixtures.manifest.json'), 'utf8')).fixtures;
        // The pin is the manifest's, and the committed audio really hashes to it (the loader refuses anything else).
        expect(REVIEW_ONLY_FIXTURES).toEqual({ focus_points_tts: pin });
        expect([manifest.focus_points_tts.kind, manifest.focus_points_tts.sha256]).toEqual(['synthetic', pin]);
        expect(createHash('sha256').update(readFileSync(path.join(root, 'tests/fixtures/rwt', manifest.focus_points_tts.file))).digest('hex')).toBe(pin);
        expect(journey).toContain("if (actual !== entry.sha256) throw new Error(`FIXTURE GATE:");
        const full = { key: 'focus_points_tts', kind: 'synthetic', sha256: pin };
        expect(coachingReviewMode(full, null)).toBe('review_only');
        expect(coachingReviewMode(full, rubric)).toBe('judged');
        // Negative controls: a kind label alone is never enough.
        expect(coachingReviewMode({ ...full, sha256: 'a'.repeat(64) }, null)).toBe('none');
        expect(coachingReviewMode({ ...full, key: 'open_mic_tts' }, null)).toBe('none');
        expect(coachingReviewMode({ ...full, key: 'focus_points_partial_repeat_tts', sha256: manifest.focus_points_partial_repeat_tts.sha256 }, null)).toBe('none');
        expect(coachingReviewMode({ ...full, kind: 'human' }, null)).toBe('none');
        expect(coachingReviewMode({ ...full, kind: 'human' }, rubric)).toBe('none');
        // The packet: the real input and output, no question scored, no verdict.
        const rec = coachingReviewRecord({ suite: 'focus-points-session', release: 'r', fixture: 'focus_points_tts', rubric: REVIEW_ONLY_RUBRIC,
            input: input('You named the shared board early.', 'Slow down before the pilot.', { transcript: 'the take' }), questions: { none: true }, scores: null, rows: [], stage: 'base' });
        expect([rec.rubricVersion, rec.judgement, rec.scored, rec.verdicts, rec.phrases, rec.transcript])
            .toEqual(['review-only', 'pending', [], [], { well: 'You named the shared board early.', next: 'Slow down before the pilot.' }, 'the take']);
        // The wiring: the recorder exists only in review-only mode, and the human row is written exactly as before, first.
        expect(focus).toContain("if (coachingReviewMode({ key: fixture.key, kind: fixture.entry.kind, sha256: fixture.entry.sha256 }, coachingRubric) === 'review_only') {");
        expect(focus).toContain('rubric: REVIEW_ONLY_RUBRIC, input,');
        const fn = journey.slice(journey.indexOf('export async function focusCoachingRows('));
        const human = fn.indexOf("humanObservation(receipt, 'focus_coaching_covers_points'");
        const review = fn.indexOf('if (request.coachingReview) {');
        expect(human).toBeGreaterThan(-1);
        expect(review).toBeGreaterThan(human);
        const block = fn.slice(review, fn.indexOf('// #1538 (PROPOSAL)'));
        expect(block).toContain('request.coachingReview.record(reviewInput);');
        expect(block).toContain('} catch { /* the packet never changes the journey */ }');
        expect(block).not.toMatch(/receipt\.row|humanObservation|throw /);
        // The judged branch is untouched: it is still chosen only by the judge recorder.
        expect(fn).toContain('if (request.coachingJudge && request.openPoints) {');
    });
    it('the judge step runs after the harness parity counts, passes the cancel signal, and HOLDs if it never wrote', () => {
        const parity = focus.indexOf("await steps.step('harness parity counts'");
        const judgeStep = focus.indexOf("await steps.step('coaching judge (served meaning model)'");
        expect(parity).toBeGreaterThan(-1);
        expect(judgeStep).toBeGreaterThan(parity);
        expect(focus).toContain('scoreWithServedMeaningModel(browser, origin, questions, signal)');
        expect(focus.indexOf("questions: { hold: 'judge_step_timeout' }")).toBeGreaterThan(judgeStep);
    });
});

describe('review record (PO 2026-11-29: the bot\'s judgement plus the input and output; synthetic fixture; 1-day artifact)', () => {
    it('carries points, rail, transcript, both phrases, every scored criterion and the verdicts with evidence', async () => {
        let judged: Parameters<NonNullable<Parameters<typeof focusCoachingJudgeRows>[0]['onJudged']>>[0] | null = null;
        const i = input(PRAISE, ADVICE_DUR);
        const rows = await focusCoachingJudgeRows({ rubric, input: i, onJudged: (j) => { judged = j; },
            score: async (qs) => ({ scores: scoresFor(qs as NliQuestion[], { 'next:p3_duration': 0.99 }) }) });
        const record = coachingReviewRecord({ suite: 'focus-points-partial', release: 'r'.repeat(40), fixture: 'focus_points_partial_tts', rubric, input: i, ...judged! });
        expect(record).toMatchObject({ points: LABELS, statuses: STATUSES, transcript: TRANSCRIPT, phrases: { well: PRAISE, next: ADVICE_DUR }, rubricVersion: rubric.version });
        expect(record.scored).toHaveLength(8);
        expect(record.scored.find((x) => x.criterion === 'p3_duration' && x.phrase === 'next')!.entailment).toBe(0.99);
        expect(record.scored.find((x) => x.kind === 'contradiction' && x.phrase === 'well')!.contradiction).toBe(0.04);
        expect(record.verdicts.map((v) => v.verdict)).toEqual(rows.map((r) => r.verdict));
        expect(record.verdicts[1].evidence).toMatchObject({ groundingWell: 'PASS', groundingNext: 'PASS' });
    });
    it('is written only when the review directory is configured; a missing or failed write is a visible status, never a throw', () => {
        const writes: string[] = [];
        const lines: string[] = [];
        const log = (l: string) => lines.push(l);
        const rec = coachingReviewRecord({ suite: 'focus-points-partial', release: 'r', fixture: 'f', rubric, input: input('w', 'n'), questions: { none: true }, scores: null, rows: [] });
        expect(writeCoachingReview(undefined, rec, (f) => writes.push(f), log)).toEqual({ file: null, status: 'dir_unset' });
        expect(writeCoachingReview('  ', rec, (f) => writes.push(f), log)).toEqual({ file: null, status: 'dir_unset' });
        expect(writeCoachingReview('/tmp/review', rec, (f) => writes.push(f), log)).toEqual({ file: '/tmp/review/focus-points-partial.coaching-review.json', status: 'written' });
        expect(writeCoachingReview('/tmp/review', rec, () => { throw new Error('disk'); }, log)).toEqual({ file: null, status: 'write_failed' });
        expect(writes).toEqual(['/tmp/review/focus-points-partial.coaching-review.json']);
        expect(lines).toEqual(['dir_unset', 'dir_unset', 'written', 'write_failed'].map((w) => `[coaching-review] focus-points-partial judgement=complete write=${w}`));
        // The base (pre-judgement) copy says so.
        const base = coachingReviewRecord({ suite: 's', release: 'r', fixture: 'f', rubric, input: input('w', 'n'), questions: { hold: 'advisory_pending' }, scores: null, rows: [], stage: 'base' });
        expect(base).toMatchObject({ judgement: 'pending', phrases: { well: 'w', next: 'n' }, verdicts: [], scored: [] });
    });
    it('Sam on 343a8696: the transcript read is bounded and aborted; a stalled, failed or empty read keeps going as unavailable', async () => {
        const reader = (maybeSingle: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>) => {
            const seen: { signal: AbortSignal | null; filters: string[] } = { signal: null, filters: [] };
            const admin = { from: (t: string) => ({ select: (c: string) => ({ eq: (a: string, v: string) => ({ eq: (b: string, w: string) => ({
                abortSignal: (signal: AbortSignal) => { seen.signal = signal; seen.filters = [t, c, `${a}=${v}`, `${b}=${w}`]; return { maybeSingle: () => maybeSingle(signal) }; } }) }) }) }) };
            return { admin, seen };
        };
        const ok = reader(() => Promise.resolve({ data: { transcript: 'we shipped the pilot' }, error: null }));
        expect(await readTakeTranscript(ok.admin as never, 'sid', 'uid', 50)).toEqual({ transcript: 'we shipped the pilot', status: 'read' });
        expect(ok.seen.filters).toEqual(['sessions', 'transcript', 'id=sid', 'user_id=uid']);
        expect(ok.seen.signal?.aborted).toBe(false);
        const stalled = reader(() => new Promise(() => {}));
        const t0 = Date.now();
        expect(await readTakeTranscript(stalled.admin as never, 'sid', 'uid', 30)).toEqual({ transcript: null, status: 'timeout' });
        expect(Date.now() - t0).toBeLessThan(1_000);
        expect(stalled.seen.signal?.aborted).toBe(true);
        // Negative control: the same stalled read without the bound never settles within the window.
        const unbounded = await Promise.race([new Promise(() => {}).then(() => 'settled'), new Promise((d) => setTimeout(() => d('pending'), 60))]);
        expect(unbounded).toBe('pending');
        expect(await readTakeTranscript(reader(() => Promise.resolve({ data: null, error: { code: 'x' } })).admin as never, 's', 'u', 50)).toEqual({ transcript: null, status: 'error' });
        expect(await readTakeTranscript(reader(() => Promise.reject(new Error('net'))).admin as never, 's', 'u', 50)).toEqual({ transcript: null, status: 'error' });
        expect(await readTakeTranscript(reader(() => Promise.resolve({ data: { transcript: '  ' }, error: null })).admin as never, 's', 'u', 50)).toEqual({ transcript: null, status: 'empty' });
        expect(await readTakeTranscript({ from: () => { throw new Error('sync'); } } as never, 's', 'u', 50)).toEqual({ transcript: null, status: 'error' });
        expect(TRANSCRIPT_READ_MS).toBe(5_000);
    });
    it('the workflow uploads only the review files, for 1 day, outside the content-free receipt upload', () => {
        const wf = readFileSync(path.resolve(__dirname, '../../.github/workflows/rc-gates.yml'), 'utf8');
        const step = wf.slice(wf.indexOf('- name: Upload coaching review (synthetic fixture, 1 day)'));
        expect(step.slice(0, 600)).toMatch(/path: \$\{\{ runner\.temp \}\}\/rwt-coaching-review\/\*\.coaching-review\.json\n\s+retention-days: 1\n/);
        expect(wf).toContain('RWT_COACHING_REVIEW_DIR="$RUNNER_TEMP/rwt-coaching-review"');
        const receipts = wf.slice(wf.indexOf('- name: Upload RWT receipts (content-free)'), wf.indexOf('- name: Upload coaching review'));
        expect(receipts).not.toContain('coaching-review');
    });
});

describe('J1.b evaluation packet (PO 2026-11-29: "i need the same data for j1.b") — advisory, never a receipt row', () => {
    const OPEN_MIC = 'Good morning. Today I want to explain a change to how our team schedules work. Um, deadlines live in different places, which makes updates easy to miss. Uh, I propose a shared board showing each task\'s owner and due date. We will pilot it with one team for two weeks. Um, each morning the board will highlight work due soon. You know, that gives us time to ask for help before a deadline passes. Uh, every Friday we will review which reminders helped. Um, success means fewer missed deadlines and less time asking for status. If the pilot works, we will invite a second team. Uh, I will share the results and ask for feedback before expanding. Um, everyone should know what comes next and who can help.';
    const om = openMicReviewRubricFor('open_mic_tts')!;
    const pair = { well: 'Your plan to pilot the shared board with one team for two weeks was clear.', next: 'Cut the um and uh fillers before each new point.', transcript: OPEN_MIC };
    it('grounded pair → advisory PASS with scores; a contradicted or made-up phrase does not pass', () => {
        const qs = groundingQuestions(pair);
        expect(qs.map((q) => [q.kind, q.phrase])).toEqual([['contradiction', 'well'], ['contradiction', 'next']]);
        expect(openMicAdvisoryRows(om, pair, qs, [{ entail: 0, contradict: 0.03 }, { entail: 0, contradict: 0.02 }])[0])
            .toMatchObject({ step: OPEN_MIC_REVIEW_ROW, verdict: 'PASS', evidence: { groundingWell: 'PASS', groundingNext: 'PASS', scorer: 'served_nli' } });
        expect(openMicAdvisoryRows(om, pair, qs, [{ entail: 0, contradict: 0.9 }, { entail: 0, contradict: 0.02 }])[0].verdict).toBe('FAIL');
        const madeUp = { ...pair, well: 'Your colourful slides made the board easy to follow.' };
        expect(openMicAdvisoryRows(om, madeUp, groundingQuestions(madeUp), [{ entail: 0, contradict: 0.01 }, { entail: 0, contradict: 0.01 }])[0].verdict).toBe('FAIL');
        const detail = { ...pair, well: 'The board\'s red labels made the schedule clear.' };
        expect(openMicAdvisoryRows(om, detail, groundingQuestions(detail), [{ entail: 0, contradict: 0.01 }, { entail: 0, contradict: 0.01 }])[0].verdict).toBe('HOLD');
    });
    it('lexical-only mode (J1.b, no model step) judges content words and states that contradiction was not scored', () => {
        const row = openMicAdvisoryRows(om, pair, [], null, 'lexical_only')[0];
        expect(row).toMatchObject({ verdict: 'PASS', evidence: { scorer: 'lexical_only', contradictionWell: null, contradictionNext: null } });
        expect(row.detail).toContain('lexical check only; contradiction not scored');
        expect(openMicAdvisoryRows(om, { ...pair, well: 'The board\'s red labels made the schedule clear.' }, [], null, 'lexical_only')[0].verdict).toBe('HOLD');
        expect(openMicAdvisoryRows(om, { ...pair, transcript: null }, [], null, 'lexical_only')[0].verdict).toBe('HOLD');
    });
    it('no transcript or a scorer HOLD → advisory HOLD, never PASS', () => {
        const noT = { ...pair, transcript: null };
        expect(groundingQuestions(noT)).toEqual([]);
        expect(openMicAdvisoryRows(om, noT, [], null, 'transcript_unavailable')[0].verdict).toBe('HOLD');
        expect(openMicAdvisoryRows(om, pair, groundingQuestions(pair), null, 'meaning_scorer_timeout')[0]).toMatchObject({ verdict: 'HOLD', evidence: { scorer: 'meaning_scorer_timeout' } });
        expect(openMicAdvisoryRows(om, { ...pair, next: '' }, [], null)[0]).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'no_phrases' } });
    });
    it('provenance comes from the unique terminal exchange: observed model (or unconfirmed), request target, prompt digest, attempts', () => {
        const ex = (status: number | null, d: Record<string, unknown> | null) => ({ sent: { sessionId: 's', product: 'open_mic', requestId: 'r', attemptId: 'a', clientAttempt: 1, clientReleaseId: null },
            status, diagnostics: d, suggestions: null, clientMs: 1, at: 1 });
        const d = { configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogen', prompt_sha256: 'a'.repeat(64), provider_attempts: 2,
            attempt_1_reason: 'provider_timeout', attempt_1_status: null, attempt_1_ms: 15002, attempt_2_reason: 'none', attempt_2_status: 200, attempt_2_ms: 3064 };
        const ok = [ex(200, d)];
        const p = exchangeProvenance(ok as never, takeExchangeEvidence(ok as never));
        expect(p).toEqual({ requestProduct: 'open_mic', httpStatus: 200, configuredModel: 'gemini-4-hydrogen', observedModel: 'gemini-4-hydrogen',
            promptSha256: 'a'.repeat(64), attempts: '1 provider_timeout/none/15002ms → 2 none/200/3064ms', answerSource: 'unknown',
            provider: null, requestId: null, attemptId: null, guardDecision: null, preGuardSha256: null });
        // PR 2: provider-neutral — another provider's model id, provider, request id and guard fields are kept; forged values are not.
        const otherEx = ex(200, { ...d, provider: 'claude_double', configured_model: 'second-model-1', observed_model: 'second-model-1',
            request_id: '0f8fad5b-d9cb-469f-a165-70867728950e', attempt_id: '9b2f6c1e-4d3a-4b5c-8e7f-0a1b2c3d4e5f',
            guard_decision: 'replaced_omission_claim', pre_guard_sha256: 'b'.repeat(64) });
        const other = [{ ...otherEx, sent: { ...otherEx.sent, requestId: '0f8fad5b-d9cb-469f-a165-70867728950e', attemptId: '9b2f6c1e-4d3a-4b5c-8e7f-0a1b2c3d4e5f' } }];
        expect(exchangeProvenance(other as never, takeExchangeEvidence(other as never))).toMatchObject({ provider: 'claude_double',
            configuredModel: 'second-model-1', observedModel: 'second-model-1', requestId: '0f8fad5b-d9cb-469f-a165-70867728950e',
            attemptId: '9b2f6c1e-4d3a-4b5c-8e7f-0a1b2c3d4e5f',
            guardDecision: 'replaced_omission_claim', preGuardSha256: 'b'.repeat(64) });
        const forged = [ex(200, { ...d, provider: 'Bad Provider', guard_decision: 'rewrote', pre_guard_sha256: 'x', attempt_id: 'not-a-uuid' })];
        expect(exchangeProvenance(forged as never, takeExchangeEvidence(forged as never))).toMatchObject({ provider: null, attemptId: null, guardDecision: null, preGuardSha256: null });
        // A cache replay is labelled: the observed model generated it originally; no new Gemini call was made.
        const fresh = [ex(200, { ...d, source: 'fresh' })];
        expect(exchangeProvenance(fresh as never, takeExchangeEvidence(fresh as never)).answerSource).toBe('fresh');
        const cached = [ex(200, { ...d, source: 'cache', provider_attempts: 0 })];
        expect(exchangeProvenance(cached as never, takeExchangeEvidence(cached as never))).toMatchObject({ answerSource: 'cache', observedModel: 'gemini-4-hydrogen' });
        const odd = [ex(200, { ...d, source: 'evil' })];
        expect(exchangeProvenance(odd as never, takeExchangeEvidence(odd as never)).answerSource).toBe('unknown');
        const timedOut = [ex(502, { ...d, observed_model: null, configured_model: 'not a model; drop table' })];
        expect(exchangeProvenance(timedOut as never, takeExchangeEvidence(timedOut as never))).toMatchObject({ observedModel: null, configuredModel: null });
        expect(exchangeProvenance([] as never, takeExchangeEvidence([] as never))).toMatchObject({ httpStatus: null, observedModel: null, attempts: 'none reported' });
    });
    it('wiring: J1.b captures the first take\'s packet at the coaching row and judges it in finalization; no receipt row is written', () => {
        const spec = readFileSync(path.resolve(__dirname, '../live/rwt-open-mic-first-session.live.spec.ts'), 'utf8');
        const capture = spec.indexOf("openMicReview = { well: rendered ? shownWell : '', next: rendered ? modelNext : '', transcript, transcriptStatus, provenance, review: null,");
        expect(capture).toBeGreaterThan(spec.indexOf('openMicCoachingRenderedRow(receipt, {'));
        // Bounded read before; the base packet (input and output) written right after, before any advisory evaluation.
        expect(spec.lastIndexOf('await readTakeTranscript(admin as never, persistedId, capturedUid);', capture)).toBeGreaterThan(spec.indexOf('openMicCoachingRenderedRow(receipt, {'));
        expect(spec.indexOf("writeOpenMicReview(openMicReviewRubric, openMicReview, 'base', receipt.meta);", capture)).toBeGreaterThan(capture);
        expect(spec).not.toContain(".select('transcript').eq('id', persistedId)");
        const stepAt = spec.indexOf("await steps.step('coaching review packet'");
        expect(stepAt).toBeGreaterThan(spec.indexOf("await steps.step('harness parity counts'"));
        const step = spec.slice(stepAt, spec.indexOf('}, 5_000);', stepAt));
        expect(step).toContain("writeOpenMicReview(openMicReviewRubric, review, 'judged', aliveReceipt(receipt, alive).meta);");
        expect(step).not.toContain('receipt.row(');
        const writer = spec.slice(spec.indexOf('function writeOpenMicReview('), spec.indexOf('\n}\n', spec.indexOf('function writeOpenMicReview(')));
        expect(writer).toContain("stage === 'judged' ? openMicAdvisoryRows(rubric, review, [], null, 'lexical_only') : []");
        expect(writer).toContain('writeCoachingReview(process.env.RWT_COACHING_REVIEW_DIR');
    });
    it('wiring: J3.b writes the base packet when the pair is recorded, before the judge step can stall', () => {
        const focus = readFileSync(path.resolve(__dirname, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        const record = focus.slice(focus.indexOf('coaching.coachingJudge = { record: (input) => {'), focus.indexOf('} };', focus.indexOf('coaching.coachingJudge = { record: (input) => {')));
        expect(record).toContain("questions: { hold: 'advisory_pending' }, scores: null, rows: [], stage: 'base',");
        expect(record).toContain('writeCoachingReview(process.env.RWT_COACHING_REVIEW_DIR');
    });
});

describe('PR 2 review evidence: exact inputs only when the prompt digest matches; the model\'s own pair only for this run', () => {
    const SID = '22222222-2222-4222-8222-222222222222';
    const UID = '11111111-1111-4111-8111-111111111111';
    const REQ = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const ATT = '9b2f6c1e-4d3a-4b5c-8e7f-0a1b2c3d4e5f';
    const ATT2 = '1c3e5a7b-9d0f-4a2b-8c4d-6e8f0a1b2c3d';
    const PAUSES = { silencePercentage: 11, transitionPauses: 2, extendedPauses: 1, longestPause: 2.2 };
    const row = { id: SID, user_id: UID, product: 'open_mic', transcript: 'We shipped the pilot on Friday.', transcript_state: 'available', total_words: 6,
        wpm: 140, filler_counts: { um: 1 }, filler_words: null, next_action_signal: null, duration: 60, pause_metrics: PAUSES };
    const PAIR_SHA = canonicalPairSha256({ well: 'Orig well', next: 'Orig next' });
    const admin = (opts: { session?: Record<string, unknown> | null; rpc?: () => PromiseLike<{ data: unknown; error: unknown }>; text?: string } = {}) => ({
        from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: opts.session === undefined ? row : opts.session, error: null }) }) }) }) }),
        rpc: (name: string, args: Record<string, unknown>) => {
            expect(name).toBe('read_coaching_review_evidence_v1');
            expect(args).toEqual({ p_user_id: UID, p_session_id: SID, p_run_id: '46282594793-1' });
            return opts.rpc ? opts.rpc() : Promise.resolve({ data: [{ request_id: REQ, attempt_id: ATT, pre_guard: { what_worked: opts.text ?? 'Orig well', what_to_try_next: 'Orig next' }, pre_guard_sha256: PAIR_SHA }], error: null });
        },
    });
    const digestAs = (format: 'aligned' | 'legacy') => recomputeCoachingPromptSha256({ sessionId: SID, userId: UID, product: 'open_mic', transcript: row.transcript,
        metrics: { wpm: 140, filler_counts: { um: 1 }, filler_words: null, next_action_signal: null, duration: 60, pause_metrics: PAUSES, pace_action_words_verified: true },
        promptContext: { transcriptState: 'available', focusContext: { kind: 'none' } } } as never, format);
    const digest = digestAs('aligned');
    const prov = (over: Record<string, unknown> = {}) => ({ requestProduct: 'open_mic', httpStatus: 200, configuredModel: 'm', observedModel: 'm',
        promptSha256: digest, attempts: '1 none/200/1ms', answerSource: 'fresh' as const, provider: 'claude_double', requestId: REQ, attemptId: ATT,
        guardDecision: 'not_applicable' as const, preGuardSha256: PAIR_SHA, ...over });
    const take = (over: Record<string, unknown> = {}) => ({ userId: UID, sessionId: SID, product: 'open_mic' as const, runId: '46282594793-1', provenance: prov(), ...over });

    it('exact inputs + the model\'s own pair for this run and request', async () => {
        expect(digest).toMatch(/^[0-9a-f]{64}$/);
        const ev = await readReviewEvidence(admin() as never, take() as never);
        expect(ev).toMatchObject({ promptInputsStatus: 'exact', recomputedPromptSha256: digest, preGuard: { well: 'Orig well', next: 'Orig next' }, preGuardStatus: 'read', providerAnswered: true });
        // Review of #2015: altered text under an unchanged digest field is refused (the text itself is hashed).
        const altered = await readReviewEvidence(admin({ text: 'Altered well' }) as never, take() as never);
        expect([altered.preGuard, altered.preGuardStatus]).toEqual([null, 'digest_mismatch']);
        // No provider answer at all: no digest in the diagnostic.
        expect((await readReviewEvidence(admin() as never, take({ provenance: prov({ preGuardSha256: null }) }) as never)).providerAnswered).toBe(false);
        expect(ev.promptInputs?.transcript).toBe(row.transcript);
    });
    it('the review reader independently recognizes the aligned three-signal prompt, but rejects changed delivery evidence', async () => {
        const fast = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 171,
            comparator: 'above_target', templateVersion: 'rec_v1' };
        const alignedRow = { ...row, duration: 60, wpm: 171, total_words: 123, next_action_signal: fast,
            pause_metrics: { silencePercentage: 11, transitionPauses: 2, extendedPauses: 1, longestPause: 2.2 } };
        const alignedDigest = recomputeCoachingPromptSha256({ sessionId: SID, userId: UID, product: 'open_mic', transcript: row.transcript,
            metrics: { wpm: alignedRow.wpm, duration: alignedRow.duration, filler_counts: row.filler_counts, filler_words: null,
                pace_action_words_verified: true, pause_metrics: alignedRow.pause_metrics, next_action_signal: fast },
            promptContext: { transcriptState: 'available', focusContext: { kind: 'none' } } } as never, 'aligned');
        expect(alignedDigest).toMatch(/^[0-9a-f]{64}$/);
        expect(alignedDigest).not.toBe(digest);
        const bound = take({ provenance: prov({ promptSha256: alignedDigest }) });
        const verified = await readReviewEvidence(admin({ session: alignedRow }) as never, bound as never);
        expect(verified).toMatchObject({ promptInputsStatus: 'exact', recomputedPromptSha256: alignedDigest });
        expect(verified.promptInputs?.metrics).toMatchObject({ duration: 60, pause_metrics: alignedRow.pause_metrics, wpm: 171, pace_action_words_verified: true });
        expect(verified.promptInputs?.metrics).not.toHaveProperty('total_words');
        expect((await readReviewEvidence(admin({ session: { ...alignedRow, next_action_signal: null } }) as never, bound as never)).promptInputsStatus).toBe('unverified');
        expect((await readReviewEvidence(admin({ session: { ...alignedRow, total_words: 2 } }) as never, bound as never)).promptInputsStatus).toBe('unverified');
        const changed = await readReviewEvidence(admin({ session: { ...alignedRow, pause_metrics: { ...alignedRow.pause_metrics, silencePercentage: 24 } } }) as never, bound as never);
        expect(changed.promptInputsStatus).toBe('unverified');
        expect((await readReviewEvidence(admin({ session: alignedRow }) as never, take({ provenance: prov({ promptSha256: '0'.repeat(64) }) }) as never)).promptInputsStatus).toBe('unverified');
    });
    it('a legacy-shaped exact digest is unverified on the released contract (#38)', async () => {
        const legacy = digestAs('legacy');
        expect(legacy).toMatch(/^[0-9a-f]{64}$/);
        const ev = await readReviewEvidence(admin() as never, take({ provenance: prov({ promptSha256: legacy }) }) as never);
        expect(ev).toMatchObject({ promptInputsStatus: 'unverified', recomputedPromptSha256: digest });
    });
    it('controls: tampered inputs are unverified; expired inputs say so; another request, a wrong digest, no run, an error or a stall never yield text', async () => {
        expect((await readReviewEvidence(admin({ session: { ...row, transcript: 'Something else entirely.' } }) as never, take() as never)).promptInputsStatus).toBe('unverified');
        expect((await readReviewEvidence(admin({ session: { ...row, transcript: null, transcript_state: 'expired' } }) as never, take() as never)).promptInputsStatus).toBe('expired');
        const other = await readReviewEvidence(admin() as never, take({ provenance: prov({ requestId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }) }) as never);
        expect([other.preGuard, other.preGuardStatus]).toEqual([null, 'none']);
        const mismatch = await readReviewEvidence(admin() as never, take({ provenance: prov({ preGuardSha256: 'c'.repeat(64) }) }) as never);
        expect([mismatch.preGuard, mismatch.preGuardStatus]).toEqual([null, 'digest_mismatch']);
        const noRun = await readReviewEvidence({ ...admin(), rpc: () => { throw new Error('must not read without a run'); } } as never, take({ runId: null }) as never);
        expect([noRun.preGuard, noRun.preGuardStatus]).toEqual([null, 'not_authorized']);
        const err = await readReviewEvidence(admin({ rpc: () => Promise.resolve({ data: null, error: { code: '42501' } }) }) as never, take() as never);
        expect([err.preGuard, err.preGuardStatus]).toEqual([null, 'error']);
        const stalled = await readReviewEvidence(admin({ rpc: () => new Promise(() => {}) }) as never, take() as never, 30);
        expect([stalled.preGuard, stalled.preGuardStatus]).toEqual([null, 'error']);
    });
    it('review of #2205 (Sam): on the NO-ANSWER path a throwing packet write or evidence read never rejects into the journey', async () => {
        const input = { well: '', next: '', labels: [], statuses: [], omission: 'HOLD' as const, transcript: null, noOutputReason: 'http_502' };
        const rec = () => { const seen: Array<Record<string, unknown>> = []; return { seen, packet: { record: (i: Record<string, unknown>) => { seen.push(i); } } }; };
        // The hazard is real: the real reader rejects when the RPC throws synchronously (no catch inside its try/finally).
        const syncThrow = admin({ rpc: () => { throw new Error('rpc threw synchronously'); } });
        await expect(readReviewEvidence(syncThrow as never, take() as never)).rejects.toThrow('rpc threw synchronously');
        // Through the no-answer recorder: the base packet stays, the call resolves.
        const a = rec();
        await expect(recordNoAnswerPacket(a.packet as never, input as never, () => readReviewEvidence(syncThrow as never, take() as never))).resolves.toBe('base_only');
        expect(a.seen).toEqual([input]);
        // A reader that throws before returning a promise, and one that rejects later: same outcome.
        const b = rec();
        await expect(recordNoAnswerPacket(b.packet as never, input as never, () => { throw new Error('sync'); })).resolves.toBe('base_only');
        expect(b.seen).toEqual([input]);
        const c = rec();
        await expect(recordNoAnswerPacket(c.packet as never, input as never, () => Promise.reject(new Error('async')))).resolves.toBe('base_only');
        expect(c.seen).toEqual([input]);
        // A packet write that throws: nothing recorded, the reader is never called, still no rejection.
        let read = 0;
        await expect(recordNoAnswerPacket({ record: () => { throw new Error('disk full'); } } as never, input as never,
            () => { read++; return readReviewEvidence(admin() as never, take() as never); })).resolves.toBe('not_recorded');
        expect(read).toBe(0);
        // Control: a working reader still enriches — base first, then the same input plus the evidence.
        const d = rec();
        await expect(recordNoAnswerPacket(d.packet as never, input as never, () => readReviewEvidence(admin() as never, take() as never))).resolves.toBe('recorded');
        expect(d.seen).toHaveLength(2);
        expect(d.seen[0]).toEqual(input);
        expect(d.seen[1]).toMatchObject({ ...input, review: { preGuardStatus: 'read' } });
    });
    it('review of #2015 (Codex P2): a save retry reuses the request id; the reader takes the row of THIS answer\'s attempt only', async () => {
        const PAIR_B = canonicalPairSha256({ well: 'Retry well', next: 'Retry next' });
        const rows = [
            { request_id: REQ, attempt_id: ATT, pre_guard: { what_worked: 'Orig well', what_to_try_next: 'Orig next' }, pre_guard_sha256: PAIR_SHA },
            { request_id: REQ, attempt_id: ATT2, pre_guard: { what_worked: 'Retry well', what_to_try_next: 'Retry next' }, pre_guard_sha256: PAIR_B },
        ];
        const both = admin({ rpc: () => Promise.resolve({ data: rows, error: null }) });
        const retried = await readReviewEvidence(both as never, take({ provenance: prov({ attemptId: ATT2, preGuardSha256: PAIR_B }) }) as never);
        expect([retried.preGuard, retried.preGuardStatus]).toEqual([{ well: 'Retry well', next: 'Retry next' }, 'read']);
        const firstTry = await readReviewEvidence(both as never, take() as never);
        expect(firstTry.preGuard).toEqual({ well: 'Orig well', next: 'Orig next' });
        // Controls: an attempt with no row of its own gets nothing (never the other attempt's text); no attempt id → not read.
        const other = await readReviewEvidence(admin() as never, take({ provenance: prov({ attemptId: ATT2 }) }) as never);
        expect([other.preGuard, other.preGuardStatus]).toEqual([null, 'none']);
        const noAttempt = await readReviewEvidence({ ...admin(), rpc: () => { throw new Error('must not read without an attempt'); } } as never,
            take({ provenance: prov({ attemptId: null }) }) as never);
        expect([noAttempt.preGuard, noAttempt.preGuardStatus]).toEqual([null, 'not_authorized']);
    });
    it('Sam on 1904593d: a stalled prompt read never costs the original answer (both reads start together under one deadline)', async () => {
        const base = admin();
        const stalledPrompt = {
            from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => new Promise(() => {}) }) }) }) }),
            rpc: base.rpc,
        };
        // Sequential reads would issue the evidence query only after the deadline aborted it, so it could never return 'read'.
        const ev = await readReviewEvidence(stalledPrompt as never, take() as never, 50);
        expect(ev).toMatchObject({ promptInputs: null, promptInputsStatus: 'unavailable', preGuard: { well: 'Orig well', next: 'Orig next' }, preGuardStatus: 'read' });
        // Control: the reverse stall (fast prompt read, stalled evidence read) keeps the exact inputs and reports the evidence error.
        const reverse = await readReviewEvidence(admin({ rpc: () => new Promise(() => {}) }) as never, take() as never, 50);
        expect([reverse.promptInputsStatus, reverse.preGuard, reverse.preGuardStatus]).toEqual(['exact', null, 'error']);
    });
    it('the run id comes only from this job\'s GitHub run and attempt', () => {
        expect(evidenceRunId({ GITHUB_RUN_ID: '46282594793', GITHUB_RUN_ATTEMPT: '1' } as never)).toBe('46282594793-1');
        for (const env of [{}, { GITHUB_RUN_ID: '1' }, { GITHUB_RUN_ID: 'x', GITHUB_RUN_ATTEMPT: '1' }, { GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1;' }]) expect(evidenceRunId(env as never)).toBeNull();
    });
    it('a take with no answer still records its packet with an explicit "no output"', () => {
        const rec = coachingReviewRecord({ suite: 's', release: 'r', fixture: 'f', rubric: OPEN_MIC_REVIEW_RUBRICS.open_mic_tts,
            input: { well: '', next: '', labels: [], statuses: [], omission: 'HOLD', transcript: 't', provenance: prov() as never, noOutputReason: 'provider_http_4xx' },
            questions: [], scores: null, rows: [], stage: 'base' });
        expect(rec.output).toEqual({ none: 'provider_http_4xx' });
        expect(rec.provenance?.provider).toBe('claude_double');
        const shown = coachingReviewRecord({ suite: 's', release: 'r', fixture: 'f', rubric: OPEN_MIC_REVIEW_RUBRICS.open_mic_tts,
            input: { well: 'w', next: 'n', labels: [], statuses: [], omission: 'PASS', transcript: 't' }, questions: [], scores: null, rows: [] });
        expect(shown.output).toEqual({ shown: true });
    });
});

describe('review of #2015 (privacy): exact-text evidence only for a checksum-verified synthetic fixture', () => {
    const live = (f: string) => readFileSync(path.resolve(__dirname, '..', f), 'utf8');
    it('Claude slots (Sam on #2018): only the J3.b partial fixture and the J1.b Open Mic spec name a journey slot', () => {
        const focus = live('live/helpers/rwtFocusPointsJourney.ts');
        expect(focus).toContain("...(fixtureKey === 'focus_points_partial_tts' ? { claudeJourney: 'J3.b' as const } : {})");
        expect(live('live/rwt-open-mic-first-session.live.spec.ts')).toContain("claudeJourney: 'J1.b' }");
        // No other caller names a slot.
        for (const other of ['live/rwt-feedback-association-boundaries.live.spec.ts', 'live/rwt-pending-start-navigation.live.spec.ts', 'live/helpers/rwtDisposableAccount.ts']) {
            expect(live(other)).not.toContain('claudeJourney');
        }
    });

    it('the evidence claim is issued only for a synthetic fixture; plain canary telemetry is unchanged', async () => {
        const { markRunOwnedAccountCanary } = await import('../live/helpers/rwtJourney');
        const saved = { ack: process.env.RWT_CANARY_CLAIM_ACK, id: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT };
        Object.assign(process.env, { RWT_CANARY_CLAIM_ACK: 'RWT-CANARY-CLAIM-RUN-OWNED', GITHUB_RUN_ID: '46282594793', GITHUB_RUN_ATTEMPT: '1' });
        try {
            const calls: unknown[] = [];
            const admin = { auth: { admin: {
                getUserById: async () => ({ data: { user: { email: 'rwt-x@example.test' } }, error: null }),
                updateUserById: async (_id: string, attrs: unknown) => { calls.push(attrs); return { error: null }; } } } };
            const prefix = (await import('../live/helpers/rwtJourney')).RWT_ACCOUNT_PREFIX;
            const email = `${prefix}x@example.test`;
            admin.auth.admin.getUserById = async () => ({ data: { user: { email } }, error: null });
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: true });
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: false });
            await markRunOwnedAccountCanary(admin as never, 'uid', email);
            expect(calls).toEqual([{ app_metadata: { canary: true, rwt_evidence_run: '46282594793-1' } },
                { app_metadata: { canary: true } }, { app_metadata: { canary: true } }]);
            // Claude adapter (Sam on #2018): a dispatch-named grant joins the claim ONLY for a synthetic run; never a human
            // fixture, and never an id that is not a v4 UUID.
            calls.length = 0;
            const GRANT = '7a1c2e3d-4b5f-4a6b-8c7d-9e0f1a2b3c4d';
            process.env.RWT_CLAUDE_GRANT = GRANT.toUpperCase();
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: true, claudeJourney: 'J3.b' });
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: true, claudeJourney: 'J1.b' });
            // Sam on #2018 5ab49cf4: an unrelated synthetic fixture (no verified journey slot) and a human fixture get no grant.
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: true });
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: false, claudeJourney: 'J3.b' });
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: true, claudeJourney: 'J3.a' as never });
            process.env.RWT_CLAUDE_GRANT = 'not-a-grant';
            await markRunOwnedAccountCanary(admin as never, 'uid', email, { syntheticFixture: true, claudeJourney: 'J3.b' });
            const run = { canary: true, rwt_evidence_run: '46282594793-1' };
            expect(calls).toEqual([{ app_metadata: { ...run, rwt_claude_grant: GRANT, rwt_claude_journey: 'J3.b' } },
                { app_metadata: { ...run, rwt_claude_grant: GRANT, rwt_claude_journey: 'J1.b' } },
                { app_metadata: run }, { app_metadata: { canary: true } }, { app_metadata: run }, { app_metadata: run }]);
        } finally {
            delete process.env.RWT_CLAUDE_GRANT;
            for (const [k, v] of [['RWT_CANARY_CLAIM_ACK', saved.ack], ['GITHUB_RUN_ID', saved.id], ['GITHUB_RUN_ATTEMPT', saved.attempt]] as const) {
                if (v === undefined) delete process.env[k]; else process.env[k] = v;
            }
        }
    });
    it('J1.b and J3.b gate the packet and the claim on the loaded fixture kind (a valid human fixture makes neither)', () => {
        const spec = live('live/rwt-open-mic-first-session.live.spec.ts');
        expect(spec).toContain("if (openMicReviewRubric && fixture.entry.kind === 'synthetic' && admin && persistedId) {");
        expect(spec).toContain("markRunOwnedAccountCanary(admin as never, capturedUid, createdEmail, { syntheticFixture: fixture.entry.kind === 'synthetic', claudeJourney: 'J1.b' });");
        const focus = live('live/helpers/rwtFocusPointsJourney.ts');
        expect(focus).toContain("const coachingRubric = fixture.entry.kind === 'synthetic' ? coachingRubricFor(fixtureKey) : null;");
        expect(focus).toContain("{ syntheticFixture: fixture.entry.kind === 'synthetic',");
        // Every other caller issues plain canary only.
        for (const f of ['live/rwt-feedback-association-boundaries.live.spec.ts', 'live/rwt-pending-start-navigation.live.spec.ts', 'live/helpers/rwtDisposableAccount.ts']) {
            expect(live(f)).not.toMatch(/markRunOwnedAccountCanary\([^)]*syntheticFixture/);
        }
        // Base packet before enrichment, on both paths.
        const journey = live('live/helpers/rwtJourney.ts');
        expect(journey.indexOf('request.coachingJudge.record(judgeInput);')).toBeLessThan(journey.indexOf("const review = await readReviewEvidence(admin as never, { userId: uid, sessionId, product: 'focus_points'"));
        const noAnswer = journey.slice(journey.indexOf('if (!two && packet) {'), journey.indexOf('    if (!two) {'));
        expect(noAnswer).toContain('await recordNoAnswerPacket(packet, failedInput, () => readReviewEvidence(admin as never,');
        expect(noAnswer).not.toMatch(/packet\.record\(/);
        expect(spec.indexOf("writeOpenMicReview(openMicReviewRubric, openMicReview, 'base', receipt.meta);")).toBeLessThan(spec.indexOf("review: await readReviewEvidence(admin as never, { userId: capturedUid"));
    });
});

describe('PO 2026-11-30 J3.b: praise for ordered signposts is grounded only by the transcript cues, in order', () => {
    const SPOKEN = 'First, updates get lost across scattered tools. Second, a shared board assigns an owner and a deadline. We could pilot the board with one team.';
    const PRAISE = 'Clear "First" and "Second" signposting made your structure easy to follow.';
    it('the saved pair passes: both cited cues are spoken, in order, and signposting is commentary on that path', () => {
        expect(orderedSignpostPraise(PRAISE, SPOKEN)).toBe(true);
        expect(phraseGrounding(rubric, 'well', PRAISE, 0.01, SPOKEN)).toEqual({ verdict: 'PASS', reason: 'grounded' });
        // Before this change the same pair failed at the topic-anchor check.
        expect(unsupportedDetailCount(PRAISE, SPOKEN)).toBe(1);
        expect(unsupportedDetailCount(PRAISE, SPOKEN, true)).toBe(0);
    });
    it('nightly 51863138126: "ordinal" and "chosen" are ordinary wording on the signpost path only, and never open it', () => {
        const plain = 'Clear ordinal signposts (First, Second) made each chosen point easy to follow.';
        expect(phraseGrounding(rubric, 'well', plain, 0.01, SPOKEN)).toEqual({ verdict: 'PASS', reason: 'grounded' });
        expect(unsupportedDetailCount(plain, SPOKEN, true)).toBe(0);
        // Off the path both words are still details nobody said.
        expect(unsupportedDetailCount(plain, SPOKEN)).toBeGreaterThanOrEqual(2);
        expect(phraseGrounding(rubric, 'well', 'The ordinal board made each chosen owner clear.', 0.01, SPOKEN)).toEqual({ verdict: 'HOLD', reason: 'unsupported_detail' });
        // Neither word is signposting commentary: without it, two spoken cues do not open the path.
        expect(orderedSignpostPraise('Your chosen ordinal First and Second ideas were clear.', SPOKEN)).toBe(false);
        // On the path, any other unspoken word still holds.
        expect(phraseGrounding(rubric, 'well', 'Clear ordinal signposts (First, Second) and red labels made each chosen point easy to follow.', 0.01, SPOKEN)).toEqual({ verdict: 'HOLD', reason: 'unsupported_detail' });
        // A signpost claim the speech does not support opens nothing, with or without an invented detail beside it.
        for (const claim of ['Clear ordinal signposts (First, Third) made each chosen board point easy to follow.', 'Clear ordinal signposts (First, Third) and red labels made each chosen board point easy to follow.']) {
            expect(orderedSignpostPraise(claim, SPOKEN)).toBe(false);
            expect(phraseGrounding(rubric, 'well', claim, 0.01, SPOKEN)).toEqual({ verdict: 'HOLD', reason: 'unsupported_detail' });
        }
        // The recorded count is the one the verdict used.
        const helps = (well: string) => judge(input(well, ADVICE_DUR, { transcript: SPOKEN }), { 'next:p3_duration': 0.99 })[1].evidence.unsupportedDetailWords;
        expect(helps(plain)).toBe(0);
        expect(helps('Clear ordinal signposts (First, Second) and purple stickers made each chosen point easy to follow.')).toBe(2);
    });
    it('absent or reversed cues never take the path', () => {
        const absent = 'First, updates get lost across scattered tools. Then a shared board assigns an owner and a deadline.';
        const reversed = 'Second, a shared board assigns an owner. First, updates get lost across scattered tools.';
        for (const transcript of [absent, reversed]) {
            expect(orderedSignpostPraise(PRAISE, transcript)).toBe(false);
            expect(phraseGrounding(rubric, 'well', PRAISE, 0.01, transcript)).toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
        }
        expect(orderedSignpostPraise(PRAISE, null)).toBe(false);
        expect(phraseGrounding(rubric, 'well', PRAISE, null, null)).toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
    });
    it('review of #2023: a doubled transcript, reversed praise and prose ordinals never take the path', () => {
        // A saved transcript can hold the speech twice; the cited run must be contiguous and ascending among spoken cues.
        const doubled = `${SPOKEN} ${SPOKEN}`;
        expect(phraseGrounding(rubric, 'well', PRAISE, 0.01, doubled)).toEqual({ verdict: 'PASS', reason: 'grounded' });
        const swapped = 'Clear "Second" and "First" signposting made your structure easy to follow.';
        expect(orderedSignpostPraise(swapped, doubled)).toBe(false);
        expect(phraseGrounding(rubric, 'well', swapped, 0.01, doubled)).toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
        const prose = 'The first team used a board. The second team reviewed updates.';
        expect(orderedSignpostPraise(PRAISE, prose)).toBe(false);
        // Spoken cues that are not back to back ("First … Third …") do not ground praise for "First and Second".
        expect(orderedSignpostPraise(PRAISE, 'First, updates get lost. Third, pilot the board with one team.')).toBe(false);
        // Review of #2023 at 18474de7: a sentence-initial ordinal that modifies a noun is prose, not a signpost.
        expect(orderedSignpostPraise(PRAISE, 'First team used a board. Second team reviewed updates.')).toBe(false);
        expect(phraseGrounding(rubric, 'well', PRAISE, 0.01, 'First team used a board. Second team reviewed updates.'))
            .toEqual({ verdict: 'FAIL', reason: 'not_about_this_speech' });
        expect(orderedSignpostPraise(PRAISE, 'First updates get lost. Second a shared board assigns an owner.')).toBe(false);
        // Without a comma, a cue still counts when a pronoun or determiner starts the clause it introduces, or in adverbial form.
        expect(orderedSignpostPraise(PRAISE, 'First we lose updates across tools. Second the board assigns an owner.')).toBe(true);
        expect(orderedSignpostPraise('Clear "Firstly" and "Secondly" signposting.', 'Firstly updates get lost. Secondly a board helps.')).toBe(true);
    });
    it('the path needs explicit signposting commentary and two cited cues; invented details and contradictions still count', () => {
        expect(orderedSignpostPraise('Your first and second ideas were clear.', SPOKEN)).toBe(false);
        expect(orderedSignpostPraise('Clear "First" signposting.', SPOKEN)).toBe(false);
        const invented = 'Clear "First" and "Second" signposting and the red status labels made it easy to follow.';
        expect(phraseGrounding(rubric, 'well', invented, 0.01, SPOKEN)).toEqual({ verdict: 'HOLD', reason: 'unsupported_detail' });
        expect(phraseGrounding(rubric, 'well', PRAISE, rubric.grounding.contradictionFail, SPOKEN)).toEqual({ verdict: 'FAIL', reason: 'contradicted_by_transcript' });
    });
});

describe('PO 2026-12-26: coaching that states a name, number or quote the take does not hold is a FAIL, in either phrase', () => {
    const SPEECH = 'Good morning, today I want to explain a change to how our team schedules work. Um, deadlines live in different places. '
        + 'I propose a shared board showing each task\'s owner and due date. We will pilot it with one team for two weeks. '
        + 'Every Friday we will review which reminders helped. It costs $1,200, and Maria moved it in twenty twenty-four.';
    const WELL = 'Clear proposal arc: problem, shared board, two-week pilot, Friday reviews.';
    const NEXT = 'Pause briefly after each signpost, then state the point plainly.';
    const TAKE = { userId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222', product: 'open_mic' as const };
    const SAVED = { id: TAKE.sessionId, user_id: TAKE.userId, product: 'open_mic', transcript: SPEECH, transcript_state: 'available', total_words: 60, wpm: 142, filler_counts: { um: 1 },
        filler_words: null, next_action_signal: null, duration: 60, pause_metrics: { silencePercentage: 12, transitionPauses: 2, extendedPauses: 1, longestPause: 2.3 } };
    const POINTS = [{ id: 'p1', label: 'Launch Atlas in spring', sort_order: 0 }];
    /** The saved rows as the nightly reads them; records which take and owner were asked for. */
    const database = (session: Record<string, unknown> | null = SAVED, asked: unknown[] = [], decided_by = 'nli') => ({ from: (table: string) => {
        const rows: Record<string, unknown> = { sessions: session, objective_session: { id: 'o1', brief_id: 'b1' }, objective_brief: { event_goal: 'Clearing the backlog' }, objective_brief_point: POINTS,
            objective_evidence: [{ brief_point_id: 'p1', verdict: 'detected', detected_at_seconds: 32, coverage: null, decided_by }] };
        const query = { select: () => query, eq: (key: string, value: unknown) => { if (table === 'sessions') asked.push([key, value]); return query; }, order: () => query, limit: () => query,
            maybeSingle: () => Promise.resolve({ data: rows[table], error: null }), then: (done: (v: unknown) => unknown) => Promise.resolve({ data: rows[table], error: null }).then(done) };
        return query;
    } });
    const read = (session?: Record<string, unknown> | null, product: 'open_mic' | 'focus_points' = 'open_mic') => readDetailSources(database(session) as never, { ...TAKE, product });
    const judged = async (o: { well?: string; next?: string }) => inventedDetailVerdict({ well: WELL, next: NEXT, sources: await read(), ...o });

    it('reads the transcript, measurements and points of exactly this owner\'s take', async () => {
        const asked: unknown[] = [];
        const sources = await readDetailSources(database(SAVED, asked) as never, TAKE);
        expect(asked).toEqual([['id', TAKE.sessionId], ['user_id', TAKE.userId]]);
        expect(sources).toMatchObject({ transcript: SPEECH, given: expect.stringContaining('(WPM): 142') });
        expect(sources!.given).toContain('12% measured silence; 1 extended pauses; longest 2.3s');
        const focus = await read({ ...SAVED, product: 'focus_points' }, 'focus_points');
        expect(focus!.given).toContain('"Launch Atlas in spring": detected');
        // A point only keywords matched was given to the coach as not checked, as the Edge function gives it.
        const undecided = await readDetailSources(database({ ...SAVED, product: 'focus_points' }, [], 'keyword') as never, { ...TAKE, product: 'focus_points' });
        expect(undecided!.given).toContain('"Launch Atlas in spring": not checked');
        // The chosen point was given to the coach. A time was not (2026-12-27), so any time it states is made up.
        expect(inventedDetailVerdict({ well: 'Your Atlas point was easy to follow.', next: NEXT, sources: focus })).toMatchObject({ verdict: 'PASS' });
        expect(inventedDetailVerdict({ well: 'The point at 0:32 landed well.', next: NEXT, sources: focus })).toMatchObject({ verdict: 'FAIL' });
    });
    it('real past coaching, right readings in the coach\'s own words and rounded measurements pass', async () => {
        for (const well of [WELL, 'Clear First, Second, Third, Fourth signposts made your four points easy to follow.',
            'Clear problem-to-pilot structure: scattered deadlines, shared board, two-week test, Friday review.',
            'You gave three concrete results and a fourteen-day trial.', 'A steady 142 words per minute kept it clear.', 'Your pace of 138 to 145 felt calm.',
            'Clear Three-Part Structure With Strong Supporting Evidence', 'Naming the 1200 dollar cost made it concrete.', 'Dating the move to 2024 gave it context.',
            "Maria's move made it real.", "It's clear who owns each task.", 'You showed why nobody knew whose job it was.', 'About 12% silence gave it room.', 'Your two-second pause before the cost worked.']) {
            expect({ well, ...await judged({ well }) }).toMatchObject({ well, verdict: 'PASS' });
        }
        for (const next of [NEXT, 'Pause for two seconds before each point.', 'Aim for 20 words or fewer per sentence.', 'Aim for 130 to 150 words per minute.',
            'Vary sentence openings with clear signposts like \'First\' or \'Next\'.', 'Open with "Setup now takes 90% less time, says Priya".',
            'Add one real example, such as Priya saving 40,000 dollars.', 'Use the STAR method for your example.', 'Try this: Open with the result. Then pause.']) {
            expect({ next, ...await judged({ next }) }).toMatchObject({ next, verdict: 'PASS' });
        }
    });
    // These are saved answers handed straight to the check: the app's guard is not in the way, as if it had been missing or had failed.
    it('a fabricated saved answer fails, and the receipt says only which kind', async () => {
        for (const [well, kind] of [['Your story about Priya made it personal.', 'name'], ["Priya's story made it personal.", 'name'], ['Citing 500 renters gave it weight.', 'number'],
            ['The five percent drop was persuasive.', 'number'], ['Your three-month pilot was specific.', 'number'], ['Naming the $2 million saving worked.', 'number'],
            ['Telling us Priya saved 40,000 dollars worked.', 'number,name'], ['You said "customers love it" with energy.', 'quote'],
            // The app's pace range is a target, not what this take measured (142).
            ['Your pace of 150 WPM was good.', 'number'], ['Your pace of 130 WPM was good.', 'number'],
            // Its own measurements are no longer waved through, and none of them supports another kind of figure.
            ['A brisk 190 words per minute kept it lively.', 'number'], ['Only 40% silence kept it moving.', 'number'], ['You held a 9-second pause before the cost.', 'number'],
            ['The 142 dollars saved was clear.', 'number'], ['You said "Words Per Minute" in the speech.', 'quote']]) {
            expect({ well, ...await judged({ well }) }).toEqual({ well, verdict: 'FAIL', detail: expect.any(String), evidence: { inventedWell: kind, inventedNext: 'none' } });
        }
        for (const [next, kind] of [['Explain what Priya decided before the plan.', 'name'], ['Explain how Sarah decided.', 'name'], ['Repeat the 40,000 dollars saved.', 'number'],
            ['Say again that late work fell 30%.', 'number'], ['Return to Priya saving 40,000 dollars.', 'number,name'], ['Slow your 190 words per minute pace.', 'number'],
            ['Your pace of 150 WPM needs work.', 'number'], ['You said "We finished early"; explain it.', 'quote']]) {
            expect({ next, ...await judged({ next }) }).toMatchObject({ next, verdict: 'FAIL', evidence: { inventedWell: 'none', inventedNext: kind } });
        }
        expect(JSON.stringify(await judged({ well: 'Your story about Priya made it personal.' }))).not.toContain('Priya');
    });
    it('inputs that were not read, or belong to another take, are held, never passed', async () => {
        for (const session of [null, { ...SAVED, id: 'another' }, { ...SAVED, user_id: 'another' }, { ...SAVED, product: 'focus_points' }, { ...SAVED, transcript: ' ' }, { ...SAVED, transcript: null, transcript_state: 'expired' }]) {
            const sources = await read(session);
            expect(sources).toBeNull();
            expect(inventedDetailVerdict({ well: WELL, next: NEXT, sources })).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'saved_inputs_unavailable' } });
        }
        // A pace that was never measured supports no pace claim.
        expect(inventedDetailVerdict({ well: 'A steady 142 words per minute kept it clear.', next: NEXT, sources: await read({ ...SAVED, wpm: null }) })).toMatchObject({ verdict: 'FAIL' });
        const stalled = { from: () => { const q = { select: () => q, eq: () => q, maybeSingle: () => new Promise(() => undefined) }; return q; } };
        expect(await readDetailSources(stalled as never, TAKE, 20)).toBeNull();
        for (const o of [{ well: '' }, { next: ' ' }]) expect(await judged(o)).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'no_phrases' } });
    });
    it('KNOWN LIMIT: an invented ordinary word is not judged here (issue #2322)', async () => {
        expect(await judged({ well: "The board's red labels made it clear." })).toMatchObject({ verdict: 'PASS' });
    });
    it('the pair digest is one hash of both phrases, differs by run, and needs a run and both phrases', () => {
        const pair = { well: 'You opened with the price.', next: 'Pause after each point.' };
        const a = coachingPairDigest(pair, '126-1');
        expect(a).toMatch(/^[a-f0-9]{64}$/);
        expect(coachingPairDigest({ well: ' you opened with the PRICE', next: 'pause after each point' }, '126-1'), 'case and punctuation are not a difference').toBe(a);
        expect(coachingPairDigest({ ...pair, well: 'You named the owner.' }, '126-1'), 'the same advice for another speech is not a repeat').not.toBe(a);
        expect(coachingPairDigest(pair, '127-1')).not.toBe(a);
        expect([coachingPairDigest(pair, null), coachingPairDigest({ ...pair, next: ' ' }, '126-1')]).toEqual([null, null]);
    });
    it('all four legs write the row from the saved pair and the take\'s own saved transcript, and it is required', () => {
        const spec = readFileSync(path.resolve(__dirname, '../live/rwt-open-mic-first-session.live.spec.ts'), 'utf8');
        expect(spec).toContain("sources: capturedUid ? await readDetailSources(admin as never, { userId: capturedUid, sessionId: persistedId, product: 'open_mic' }) : null }));");
        expect(spec).toContain('const invented = passOnResponse(received, inventedDetailVerdict({ well: savedWell, next: savedNext,');
        expect(spec).toContain("receipt.row(INVENTED_DETAIL_ROWS.first, inventedRow.verdict, inventedRow.detail, { leg: 'J1.a', ...invented.evidence });");
        expect(spec).toContain("inventedDetailVerdict({ well: repeatPair?.well ?? '', next: repeatPair?.next ?? '', sources: repeatSources }));");
        expect(spec).toContain('const repeatInvented = passOnResponse(Boolean(repeatPair?.well.trim() && repeatPair.next.trim()),');
        expect(spec).toContain("repeatSources = await readDetailSources(admin as never, { userId: capturedUid, sessionId: repeatTakeId, product: 'open_mic' });");
        expect(spec).toContain("receipt.row(INVENTED_DETAIL_ROWS.repeat, repeatInventedRow.verdict, repeatInventedRow.detail, { leg: 'J1.b', ...repeatInvented.evidence });");
        const journey = readFileSync(path.resolve(__dirname, '../live/helpers/rwtJourney.ts'), 'utf8');
        expect(journey).toContain("passOnResponse(received, inventedDetailVerdict({ well, next, sources: await readDetailSources(admin as never, { userId: uid, sessionId, product: 'focus_points' }) }));");
        // The report may only compare two fresh answers, each with the prompt it answered.
        expect(journey).toContain('pairDigest: fresh ? coachingPairDigest({ well, next }, evidenceRunId()) : null, promptSha256: fresh ? answered.promptSha256 : null });');
        const answered = journey.slice(journey.indexOf('const omission = omissionClaimVerdict('));
        // One bounded transcript read for an answered take.
        expect(answered.split('await readTakeTranscript(').length).toBe(2);
        const rows = (suite: string) => requiredAutomatedRows(suite)!.product;
        expect(rows('open-mic-first-session')).toEqual(expect.arrayContaining([INVENTED_DETAIL_ROWS.first, INVENTED_DETAIL_ROWS.repeat]));
        for (const suite of ['focus-points-session', 'focus-points-partial']) expect(rows(suite)).toContain(INVENTED_DETAIL_ROWS.focus);
    });
});
