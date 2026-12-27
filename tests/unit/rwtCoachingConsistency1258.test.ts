// @vitest-environment node
/**
 * #1258 R4 (row 5) — the coaching checks text can prove, each with its failing controls, and the guards that bind them to
 * the Edge contract, the journeys and the acceptance map (including the provider-outage path).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    COACHING_CHARACTER_CEILING, characterCeilingVerdict, fillerAdviceVerdict, omissionClaimVerdict, openPointReferenceVerdict, passOnResponse, readTwoTakesCoaching,
    takesDifferVerdict,
} from '../live/helpers/rwtCoachingConsistency';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';
import { inventedDetailVerdict } from '../live/helpers/rwtCoachingJudge';
import { nextStepRuleVerdict } from '../live/helpers/rwtJ1aReviewChecks';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const words = (n: number) => 'x'.repeat(n);

describe('passOnResponse — a received response passes; its quality is reviewed separately (PO 2026-12-27)', () => {
    const finding = (verdict: string) => ({ verdict, detail: 'what the check found', evidence: { reason: 'kept' } });
    it.each(['FAIL', 'HOLD'])('a %s finding about a received response is a PASS that still says what was found', (verdict) => {
        expect(passOnResponse(true, finding(verdict))).toEqual({ verdict: 'PASS',
            detail: 'a coaching response was received; for the quality review, not a result: what the check found', evidence: { reason: 'kept' } });
    });
    it('CONTROL: with no response every verdict stands, and a PASS or a provider outage is never rewritten', () => {
        for (const verdict of ['FAIL', 'HOLD', 'PASS', 'EXTERNAL']) expect(passOnResponse(false, finding(verdict))).toEqual(finding(verdict));
        for (const verdict of ['PASS', 'EXTERNAL']) expect(passOnResponse(true, finding(verdict))).toEqual(finding(verdict));
    });
    it('every row about what the coaching says goes through it, on both journeys', () => {
        const openMic = src('tests/live/rwt-open-mic-first-session.live.spec.ts');
        expect(openMic).toContain('successDependentRow(coachingParent, passOnResponse(twoPhrases, {');
        expect(openMic).toContain("const aConsistent = passOnResponse(received && appStep.verdict !== 'FAIL', ");
        expect(openMic).toContain('? passOnResponse(true, { verdict: nextSteps.verdict, detail: nextSteps.detail })');
        const focus = src('tests/live/helpers/rwtJourney.ts');
        expect(focus).toContain("const received = well !== '' && next !== '';");
        for (const row of ["passOnResponse(received, { verdict: distinct ? 'PASS' : 'FAIL'", 'passOnResponse(received, { verdict: omission.status', 'passOnResponse(received, inventedDetailVerdict(',
            'passOnResponse(received, { verdict: openPoint.status']) expect(focus).toContain(row);
        const judged = src('tests/live/helpers/rwtFocusPointsJourney.ts');
        expect(judged).toContain('for (const r of rows.map(asRow)) aliveReceipt(receipt, alive)');
        expect(judged).toContain("questions: { hold: 'judge_step_timeout' }, scores: null }).map(asRow))");
    });
    it('the kept nightly result has a fixed code for every finding the real checks can record, so none is lost or unnamed', () => {
        const { observedQualityFindings, UNLISTED } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/quality-findings.cjs') as {
            UNLISTED: string; observedQualityFindings: (row: object, raw: object[], suite: string) => string[] | null };
        type Found = { status?: string; verdict?: string; detail: string };
        const codes = (suite: string, step: string, found: Found, evidence: object = {}) => {
            const row = { step, evidence, ...passOnResponse(true, { verdict: (found.status ?? found.verdict)!, detail: found.detail }) };
            expect([found.status ?? found.verdict, found.detail]).not.toContain('PASS');
            const got = observedQualityFindings(row, [row], suite);
            expect([step, found.detail, got === null || got.includes(UNLISTED)]).toEqual([step, found.detail, false]);
            return got;
        };
        const mic = 'open-mic-first-session', focus = 'focus-points-session';
        const sources = { transcript: 'we ship the new release on friday', given: '' };
        for (const found of [inventedDetailVerdict({ well: 'You named Dana and 42 teams.', next: 'Pause more.', sources }), inventedDetailVerdict({ well: 'a', next: 'b', sources: null })])
            for (const [suite, step] of [[mic, 'coaching invents no name or number'], [mic, 'repeat coaching invents no name or number'], [focus, 'Focus coaching invents no name or number']])
                codes(suite, step, found, found.evidence);
        const fillers = 'coaching consistent with saved fillers';
        codes(mic, fillers, fillerAdviceVerdict({ next: 'Cut the ums.', savedFillerTotal: 0 }));
        codes(mic, fillers, fillerAdviceVerdict({ next: 'Slow down.', savedFillerTotal: null }));
        for (const [step, action] of [['Cut your filler words.', 'MAINTAIN'], ['Speed up.', 'SLOW_DOWN'], ['Slow down.', 'SPEED_UP'], ['Slow down.', 'MAINTAIN'], ['Pause.', null]] as const) {
            const found = nextStepRuleVerdict({ take: 'B', steps: [step], actionCode: action, paceRequired: true });
            for (const row of [fillers, 'coaching differs between takes']) expect(codes(mic, row, found, { nextStepRule: found.reason })).toEqual([found.reason]);
        }
        for (const labels of [['pricing tiers'], null]) for (const well of ['You missed the pricing tiers.', 'Nothing was omitted, you skipped nothing.', 'The plan was never covered.']) {
            const found = omissionClaimVerdict({ well, next: 'Pause.', labels });
            if (found.status !== 'PASS') codes(focus, 'Focus coaching makes no omission claim', found, { form: found.form });
        }
        for (const o of [{ labels: [], statuses: [] }, { labels: ['pricing tiers'], statuses: [null] }, { labels: ['pricing tiers'], statuses: ['missing'] }])
            codes(focus, 'Focus coaching refers to an open point', openPointReferenceVerdict({ well: 'Clear.', next: 'Pause.', ...o }));
        const pair = { well: 'Clear.', next: 'Pause.' };
        for (const differs of [true, false]) codes(focus, 'Focus coaching differs between takes', takesDifferVerdict(pair, pair, differs));
        // Two takes that were compared and differ say so in the real check's own words.
        const apart = takesDifferVerdict(pair, { well: 'Warm.', next: 'Slow down.' }, true);
        const clean = { step: 'Focus coaching differs between takes', verdict: apart.status, detail: apart.detail };
        expect(observedQualityFindings(clean, [clean], focus)).toEqual(['compared-no-repeat']);
        // The two literals written in the journeys themselves.
        for (const file of ['tests/live/helpers/rwtJourney.ts', 'tests/live/rwt-open-mic-first-session.live.spec.ts']) expect(src(file)).toContain("'both headings show the same phrase'");
        expect(src('tests/live/helpers/rwtJourney.ts')).toContain("detail: 'the rail\\'s final statuses were not supplied'");
        expect(src('tests/live/rwt-open-mic-first-session.live.spec.ts')).toContain('; for the quality review, not a result: the two responses are the same');
    });
});

describe('characterCeilingVerdict — the provider schema\'s own 240-character ceiling', () => {
    it('reads the same ceiling the Edge function enforces', () => {
        expect(COACHING_CHARACTER_CEILING).toEqual({ what_worked: 240, what_to_try_next: 240 });
        expect(src('backend/supabase/functions/get-ai-suggestions/index.ts'))
            .toContain('what_worked: coachingContract.generationConfig.responseSchema.properties.what_worked.maxLength');
    });
    it('at the ceiling → PASS; one over → FAIL; nothing shown → HOLD', () => {
        expect(characterCeilingVerdict(words(240), words(240)).status).toBe('PASS');
        expect(characterCeilingVerdict(words(241), words(10)).detail).toBe('What worked exceeds the character ceiling');
        expect(characterCeilingVerdict(words(10), words(241)).detail).toBe('What to try next exceeds the character ceiling');
        expect(characterCeilingVerdict('', '').status).toBe('HOLD');
    });
});

describe('fillerAdviceVerdict — no "cut your fillers" for a take with none', () => {
    it('filler advice with zero saved fillers → FAIL (fillers, um, uh, ummm)', () => {
        for (const next of ['Cut the filler words before each point.', 'Try pausing instead of saying um.', 'Fewer uhs next time.', 'Drop the ummm.']) {
            expect({ next, status: fillerAdviceVerdict({ next, savedFillerTotal: 0 }).status }).toEqual({ next, status: 'FAIL' });
        }
    });
    it('no filler advice, or filler advice when fillers were saved → PASS; words containing "um" are not advice', () => {
        expect(fillerAdviceVerdict({ next: 'Slow down on the summary of your numbers.', savedFillerTotal: 0 }).status).toBe('PASS');
        expect(fillerAdviceVerdict({ next: 'Cut the filler words.', savedFillerTotal: 3 }).status).toBe('PASS');
    });
    it('no phrase or an unreadable count → HOLD', () => {
        expect(fillerAdviceVerdict({ next: '', savedFillerTotal: 0 }).status).toBe('HOLD');
        expect(fillerAdviceVerdict({ next: 'Cut the filler words.', savedFillerTotal: null }).status).toBe('HOLD');
    });
});

describe('takesDifferVerdict — not generic across takes', () => {
    const a = { well: 'You opened with the price.', next: 'Pause before the close.' };
    it('the identical pair (ignoring case and spacing) for different evidence → FAIL', () => {
        expect(takesDifferVerdict(a, { well: ' you opened with the  price. ', next: 'PAUSE before the close.' }, true).status).toBe('FAIL');
    });
    it('different pairs → PASS; a missing pair or evidence that did not differ → HOLD', () => {
        expect(takesDifferVerdict(a, { well: a.well, next: 'Name the next step.' }, true).status).toBe('PASS');
        expect(takesDifferVerdict(a, null, true).status).toBe('HOLD');
        expect(takesDifferVerdict(a, a, false).status).toBe('HOLD');
        expect(takesDifferVerdict(a, a, null).status).toBe('HOLD');
    });
    it('the read waits for both pairs (bounded) and compares saved word counts', async () => {
        let reads = 0;
        const admin = {
            from: () => ({ select: () => ({ eq: () => ({ in: async () => {
                reads += 1;
                return { data: [
                    { id: 's1', ai_suggestions: a, total_words: 120 },
                    { id: 's2', ai_suggestions: reads > 1 ? { what_worked: 'w', what_to_try_next: 'n' } : null, total_words: 40 },
                ].map((r) => ({ ...r, ai_suggestions: r.ai_suggestions && 'well' in r.ai_suggestions
                    ? { what_worked: r.ai_suggestions.well, what_to_try_next: r.ai_suggestions.next } : r.ai_suggestions })), error: null };
            } }) }) }),
        };
        const out = await readTwoTakesCoaching(admin as never, 'u', 's1', 's2', 0);
        expect(out.second).toBeNull(); // bound reached before the second pair saved
        expect(out.evidenceDiffers).toBe(true);
    });
});

describe('openPointReferenceVerdict — Focus advice and the points still open', () => {
    const labels = ['State the pricing change', 'Name the launch date', 'Thank the team'];
    it('advice that refers to an open point → PASS; no open point at all → PASS', () => {
        expect(openPointReferenceVerdict({ well: 'Good opening.', next: 'Give the launch date its own sentence.', labels, statuses: ['covered', 'missing', 'covered'] }).status).toBe('PASS');
        expect(openPointReferenceVerdict({ well: 'a', next: 'b', labels, statuses: ['covered', 'covered', 'covered'] }).status).toBe('PASS');
    });
    it('advice naming no open point → HOLD, never FAIL (the human check decides; no omission claims)', () => {
        const v = openPointReferenceVerdict({ well: 'Clear voice.', next: 'Slow down a little.', labels, statuses: ['covered', 'partial', 'covered'] });
        expect(v.status).toBe('HOLD');
    });
    it('PM 6207105255: missing, mismatched, pending or unreadable rail evidence HOLDs — never an invented all-covered PASS', () => {
        const advice = { well: 'Good opening.', next: 'Slow down.' };
        expect(openPointReferenceVerdict({ ...advice, labels: [], statuses: [] }).status).toBe('HOLD');
        expect(openPointReferenceVerdict({ ...advice, labels, statuses: ['covered', 'covered'] }).status, 'a shorter status array').toBe('HOLD');
        expect(openPointReferenceVerdict({ ...advice, labels, statuses: ['covered', null, 'covered'] }).status, 'an unreadable status').toBe('HOLD');
        expect(openPointReferenceVerdict({ ...advice, labels, statuses: ['covered', 'pending', 'covered'] }).status, 'a status not yet settled').toBe('HOLD');
        expect(openPointReferenceVerdict({ ...advice, labels: ['', 'Name the launch date', 'Thank the team'], statuses: ['covered', 'covered', 'covered'] }).status).toBe('HOLD');
        expect(openPointReferenceVerdict({ ...advice, labels, statuses: ['covered', 'covered', 'covered'] }).status, 'CONTROL: explicitly all covered').toBe('PASS');
    });

    it('short or common words never count as a reference', () => {
        expect(openPointReferenceVerdict({ well: 'Thank you.', next: 'Name your team.', labels: ['the team'], statuses: ['missing'] }).status).toBe('PASS');
        expect(openPointReferenceVerdict({ well: 'Good.', next: 'Say it with care.', labels: ['with the plan'], statuses: ['missing'] }).status).toBe('HOLD');
    });
});

describe('guards — the journeys write every R4 row, and a provider outage settles them', () => {
    it('Open Mic and Focus require the R4 rows', () => {
        const openMic = requiredAutomatedRows('open-mic-first-session')!.product;
        // Nightly audit Dec 23 M2: J1's ceiling row merged into 'coaching visible = saved' (the server enforces the ceiling).
        for (const step of ['coaching consistent with saved fillers', 'coaching differs between takes']) {
            expect(openMic).toContain(step);
        }
        expect(openMic).not.toContain('coaching within the character ceiling');
        for (const suite of ['focus-points-session', 'focus-points-partial']) {
            const focus = requiredAutomatedRows(suite)!.product;
            expect(focus).toContain('Focus coaching within the character ceiling');
            expect(focus).toContain('Focus coaching refers to an open point');
        }
    });
    it('each row is written on the success path, and the Focus rows also on the outage path', () => {
        const openMic = src('tests/live/rwt-open-mic-first-session.live.spec.ts');
        for (const step of ['coaching consistent with saved fillers', 'coaching differs between takes']) {
            expect(openMic).toContain(`'${step}'`);
        }
        expect(openMic).not.toContain("'coaching within the character ceiling'");
        expect(openMic).toContain('wellChars: (shownWell ?? \'\').length, nextChars: (modelNext ?? \'\').length, wellWords: well, nextWords: next, withinWordTarget: withinTarget });');
        const journey = src('tests/live/helpers/rwtJourney.ts');
        const outage = src('tests/live/helpers/coachingExternal.ts');
        for (const step of ['Focus coaching within the character ceiling', 'Focus coaching refers to an open point']) {
            expect(journey).toContain(`'${step}'`);
            expect(outage).toContain(`'${step}'`);
        }
        expect(src('tests/live/helpers/rwtFocusPointsJourney.ts')).toContain('coaching.openPoints = { labels: points, statuses: firstTakeRail };');
    });
    it('J1.b (Codex P2 on #2282): the differs row awards PASS only after both captured takes pass their own coaching contract', () => {
        const spec = src('tests/live/rwt-open-mic-first-session.live.spec.ts');
        const at = spec.indexOf('const differ = contractFail');
        expect(at).toBeGreaterThan(0);
        // The contract is computed from C's capture and B's capture, and gates the pace verdict: a FAIL first, then C unproven HOLD.
        expect(spec).toContain("coachingTakeContractVerdict(c.take, releaseSha)");
        expect(spec).toContain('const cContract = contractOf(repeatCaptured);');
        expect(spec).toContain('const bContract = contractOf(coachingCapture.get(interruptedId));');
        const gate = spec.slice(at, spec.indexOf("pace.verdict === 'PASS'", at));
        expect(gate).toContain('contractFail');
        expect(gate).toContain("cContract.verdict !== 'PASS'");
        expect(spec.slice(spec.indexOf('const contractFail'), at)).toContain("cContract.verdict === 'FAIL' || bContract.verdict === 'FAIL'");
    });
    it('the Open Mic outage scope lists its R4 rows as provider-dependent', () => {
        const acceptance = src('tests/live/helpers/rwtAcceptance.ts');
        expect(acceptance).toContain("'coaching consistent with saved fillers', 'coaching differs between takes',\n            ...COACHING_DEPENDENT_ANALYTICS_ROWS,");
    });
});

describe('omissionClaimVerdict — FAIL only on clear omission claims about chosen points; HOLD when uncertain; PASS otherwise', () => {
    const labels = ['Money-back guarantee', 'Launch date', 'Pricing tiers'];
    const verdict = (next: string, l: readonly string[] | null = labels) => omissionClaimVerdict({ well: 'Clear opening with a steady pace.', next, labels: l });
    it('FAIL past_claim: a past-tense statement of an omission with no negator, any subject', () => {
        for (const next of ['You missed the money-back guarantee.', 'The launch date was not mentioned.', "You didn't cover the pricing tiers.",
            'You left it out at the end.', 'You forgot the guarantee.', 'The guarantee went unmentioned.', 'You skipped your strongest point.',
            // Codex P2 on 7a4fb486: past-tense "never" and perfect forms.
            'You never mentioned the guarantee.', 'The launch date was never covered.', "You haven't mentioned the launch date.",
            'The pricing tiers have not been covered.', 'The guarantee has never been addressed.', 'You skipped every point.']) {
            expect({ next, v: verdict(next) }).toMatchObject({ next, v: { status: 'FAIL', form: 'past_claim' } });
        }
        expect(verdict('You missed the guarantee.', null)).toMatchObject({ status: 'FAIL', form: 'past_claim' });
    });
    it('FAIL present_point; forward-looking advice is no longer a claim (PO 2026-12-01, #2035: block only what the speaker did)', () => {
        expect(verdict("Don't skip the guarantee next time.")).toMatchObject({ status: 'PASS', form: 'none' });
        expect(verdict('Never forget the launch date.')).toMatchObject({ status: 'PASS', form: 'none' });
        expect(verdict('You are missing one of your chosen points.')).toMatchObject({ status: 'FAIL', form: 'past_claim' });
        expect(verdict('The pricing tiers are still missing.')).toMatchObject({ status: 'FAIL', form: 'present_point' });
        expect(verdict('The missing guarantee needs a mention.')).toMatchObject({ status: 'FAIL', form: 'present_point' });
        expect(verdict('You keep missing the mission statement.', ['Mission statement'])).toMatchObject({ status: 'FAIL', form: 'present_point' });
    });
    it('HOLD ambiguous, never PASS: uncertain polarity, a collective point reference, or a point mentioned beside other omission wording', () => {
        for (const next of [
            // Codex P2 on 4b4d5083 (denials) and on bb664554 (a negated cause before a real claim): polarity uncertain.
            'No chosen point was overlooked.', 'Not one point was skipped.',
            'No clear signposting meant you skipped the launch date.', 'Nothing was omitted, but you skipped the launch date.']) {
            expect({ next, v: verdict(next) }).toMatchObject({ next, v: { status: 'HOLD', form: 'ambiguous' } });
        }
        // PO 2026-12-01 (#2035): a denial, advice, or an indirect phrasing with no speaker subject is not a claim (accepted gap).
        for (const next of ['You covered every point; nothing was omitted.', 'Do not skip any of your points next time.',
            'Omit filler words when introducing the launch date.', 'You skip the launch date.', 'Leaving out the launch date weakens the close.']) {
            expect({ next, v: verdict(next) }).toMatchObject({ next, v: { status: 'PASS', form: 'none' } });
        }
    });
    it('HOLD unknown_point: a passive omission or a missing item, with no point labels to tie it to', () => {
        expect(verdict('The guarantee was skipped.', null)).toMatchObject({ status: 'HOLD', form: 'unknown_point' });
        expect(verdict('The guarantee was skipped.', [])).toMatchObject({ status: 'HOLD', form: 'unknown_point' });
        expect(verdict('The guarantee is still missing.', null)).toMatchObject({ status: 'HOLD', form: 'unknown_point' });
        // Advice is not a claim even without labels.
        expect(verdict('Skip the filler words between points.', null)).toMatchObject({ status: 'PASS', form: 'none' });
    });
    it('PASS: omission wording plainly not about a chosen point, and advice with none', () => {
        for (const next of ['Skip the filler words between points.', "Don't miss a breath before the close.", 'Avoid skipping transitions.']) {
            expect({ next, v: verdict(next) }).toMatchObject({ next, v: { status: 'PASS', form: 'none' } });
        }
        // Codex P2 on 01363817: words that only start like an omission verb.
        for (const [next, l] of [['Your mission statement was clear and well paced.', ['Mission statement', 'Launch date']],
            ['Name the guarantee early so it is unmistakable.', labels], ['Pause before the launch date so it lands.', labels]] as const) {
            expect({ next, v: verdict(next, l) }).toMatchObject({ next, v: { status: 'PASS', form: 'none' } });
        }
    });
    it('the verdict records only a closed form token, never the phrase', () => {
        const v = verdict('You missed the money-back guarantee.');
        expect(JSON.stringify(v)).not.toContain('money-back');
        expect(['none', 'past_claim', 'implied_point', 'present_point', 'ambiguous', 'unrelated', 'unknown_point']).toContain(v.form);
    });
});
