// @vitest-environment node
/**
 * Live J3.b run 46097290741 — the Edge Focus omission guard and the live acceptance row must judge the same phrase the same
 * way. The Edge tree cannot import the live helper (not deployed) and the live typecheck may not import the Edge tree, so the
 * classifier is mirrored; this test is the binding. It fails if a phrase family, a regex or the decision rule drifts.
 */
import coachingContract from '../../backend/supabase/functions/get-ai-suggestions/contract.json';
import { withTranscriptQuestions } from '../../backend/supabase/functions/get-ai-suggestions/transcriptPoints';
import { askingTranscriptLevels } from '../live/helpers/rwtCoachingEvidence';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { omissionClaimVerdict } from '../live/helpers/rwtCoachingConsistency';
import {
    FRAGMENT_CLAIM, NEGATOR, OBJECT_POINT_CLAIM, PASSIVE_CLAIM, PRESENT_MISSING, SPEAKER_CLAIM,
    classifyOmission, guardFocusOmission, isServableOmissionForm, type FocusGuardPoint,
} from '../../backend/supabase/functions/get-ai-suggestions/focusOmissionGuard';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LIVE = readFileSync(path.join(ROOT, 'tests/live/helpers/rwtCoachingConsistency.ts'), 'utf8');
const LABELS = ['Money-back guarantee', 'Launch date', 'Pricing tiers'];
const WELL = 'Clear opening with a steady pace.';
/** The live J3.b fixture's four chosen points (focus_points_partial_tts). */
const J3B_LABELS = ['Updates get lost across scattered tools.', 'A shared board assigns an owner and deadline.',
    'Pilot the board with one team for two weeks.', 'Measure missed deadlines and time spent on status requests.'];

/** Every phrase the live classifier's own unit corpus names, plus clarity/placement advice the product allows. */
const CORPUS: Array<[string, readonly string[] | null]> = [
    ...['You missed the money-back guarantee.', 'The launch date was not mentioned.', "You didn't cover the pricing tiers.",
        'You left it out at the end.', 'You forgot the guarantee.', 'The guarantee went unmentioned.', 'You skipped your strongest point.',
        'You never mentioned the guarantee.', 'The launch date was never covered.', "You haven't mentioned the launch date.",
        'The pricing tiers have not been covered.', 'The guarantee has never been addressed.', 'You skipped every point.',
        "Don't skip the guarantee next time.", 'Never forget the launch date.', 'The pricing tiers are still missing.',
        'The missing guarantee needs a mention.', 'No chosen point was overlooked.', 'You covered every point; nothing was omitted.',
        'Not one point was skipped.', 'No clear signposting meant you skipped the launch date.',
        'Nothing was omitted, but you skipped the launch date.', 'You are missing one of your chosen points.',
        'Do not skip any of your points next time.', 'Omit filler words when introducing the launch date.', 'You skip the launch date.',
        'Leaving out the launch date weakens the close.', 'Skip the filler words between points.', "Don't miss a breath before the close.",
        'Avoid skipping transitions.', 'Name the guarantee early so it is unmistakable.', 'Pause before the launch date so it lands.',
        'Make point 2 clearer by naming it first.', 'Signpost your third point earlier.', 'You never got to the pricing tiers; open with them.',
        'The launch date was overlooked.', 'You omitted the pricing tiers.', 'You did not get to the pricing tiers.', 'The guarantee was left out.',
        // PM review of #1993: time-out omissions, attributive participles, an object noun after "you missed".
        'You ran out of time before getting to the pricing tiers.', "You didn't get a chance to cover the launch date.",
        'You never got around to the guarantee.', 'You missed pricing tiers.', 'Name the cost of missed deadlines before the close.',
        'Flag the skipped steps in the rollout before the demo.',
        'Discuss the cost of missed deadlines.', 'Missed pricing tiers.', 'The speaker missed pricing tiers.', 'You missed Money-back guarantee.',
    ].map((next) => [next, LABELS] as [string, readonly string[]]),
    ['You keep missing the mission statement.', ['Mission statement']],
    ['Your mission statement was clear and well paced.', ['Mission statement', 'Launch date']],
    ["Don't skip the guarantee next time.", null],
    ["Don't skip the guarantee next time.", []],
    ['You missed the guarantee.', null],
    // Review of #1999: verbal omissions with an intervening adverb, and a short label inside an omission verb.
    ['You also missed two of your chosen points.', ['Launch date', 'Pricing tiers']],
    ['You completely skipped mentioning the launch date.', ['Launch date', 'Pricing tiers']],
    ['The pricing tiers were omitted.', ['IT', 'Pricing tiers']],
    ['You left it out at the end.', ['IT', 'Pricing tiers']],
    // PM review at 307c686a: a label word as the predicate, and "and" alone, never make a verb attributive.
    ['You missed deadlines.', ['Missed deadlines']],
    ['Discuss the cost of missed deadlines.', ['Missed deadlines']],
    ['You covered the launch date and omitted details.', ['Launch date', 'Pricing tiers']],
    ['You finished one point and skipped mentioning others.', ['Launch date', 'Pricing tiers']],
    // Review of #1999 at 68a70284: a stranded preposition before the main verb; pacing advice is not a time-out omission.
    ['The section you focused on missed two of your chosen points.', ['Launch date', 'Pricing tiers']],
    ["You didn't have time to pause before the launch date.", ['Launch date', 'Pricing tiers']],
    ["You didn't have time to mention the launch date.", ['Launch date', 'Pricing tiers']],
    ["You didn't get around to pausing between points.", ['Launch date', 'Pricing tiers']],
    ['You never got around to the guarantee.', ['Money-back guarantee']],
    // Review of #1999 at 1f4f8b17: an attributive participle whose clause names a chosen point elsewhere is still a claim.
    ['The omitted detail was the launch date.', ['Launch date', 'Pricing tiers']],
    ['The skipped second point was the pricing tiers.', ['Launch date', 'Pricing tiers']],
    ['The skipped second point needs a clearer opening.', ['Launch date', 'Pricing tiers']],
    // Review of #1999 at 183c12fc: a point reference anywhere in the clause, or a speech-content noun, keeps it a claim.
    ['The skipped portion of your chosen points needs attention.', ['Launch date', 'Pricing tiers']],
    ['The skipped part of point 2 needs work.', ['Launch date', 'Pricing tiers']],
    ['The missed topic needs a clearer introduction.', ['Launch date', 'Pricing tiers']],
    ['The skipped material from your chosen points needs attention.', ['Launch date', 'Pricing tiers']],
    ['The omitted example in point 2 needs work.', ['Launch date', 'Pricing tiers']],
    // A label that itself contains an omission participle: quoting it is not an omission claim.
    ['Your point on missed deadlines landed well.', ['Measure missed deadlines and time spent']],
    ['You missed the deadlines point.', ['Measure missed deadlines and time spent']],
    // PO 2026-11-30 (live J3.b run 46365014288): a participle after a measuring verb is the metric, not the speaker.
    ...['Add a closing line: "We will measure missed deadlines and time spent on status requests."',
        'Next time, say how you will measure missed deadlines.', 'Track skipped handoffs for two weeks.',
        'You missed the measurement point.', 'You missed deadlines.', 'You measured missed points.', 'You skipped measuring missed deadlines.',
        'Measure missed deadlines and time spent on status requests.',
        // Review of #2023 at 25990c9b: a measuring word used as a NOUN never masks a claim.
        'Your report omitted details about the pilot.', 'The count omitted the pilot.', 'Status reports skipped the board.',
        'The measure missed deadlines entirely.', 'Next time, measure missed deadlines.', "We'll track skipped handoffs.",
        'The audit and report omitted details about the pilot.', 'Your summary and report omitted details about the pilot.',
        // PO 2026-12-01 (#2035): both real J3.b advice wordings, and the claims that must stay blocked.
        'Next time, name the missed-deadline measures.', 'Next time, state the two-week pilot duration and name the missed-deadline measures.',
        'You missed-deadlines in this take.', 'Missed-deadlines.', 'The missed-deadline measures were skipped.',
        'You missed the pilot, so name the missed-deadline measures.', 'You are missing the pilot.',
        'The board was covered, but the pilot was never mentioned.', 'The opening was covered, but the pilot was skipped.',
        'Next time, measure missed deadlines for each point.', 'Count skipped handoffs at every point in the pilot.',
        'You opened strongly and left out the pilot.', "You opened strongly and didn't mention the pilot.",
        'You opened strongly and never covered the pilot.', 'The pilot in the second half of your talk was skipped.',
        'Your talk opened strongly and skipped the pilot.', 'Your presentation opened strongly and omitted the pilot.',
        'The pilot and its timeline were skipped.', 'The board was covered and the pilot was skipped.',
        // Review of #2035 at 578d9335: adverbs before a coordinated predicate; singular copula before 'missing'.
        'You opened strongly and completely omitted the pilot.', 'You opened strongly and also missed the pilot.', 'Your presentation is missing the pilot.', 'Your talk was still missing the pilot.',
        // Review of #2035 at e21bb765: a comma before the coordinating conjunction.
        'You opened strongly, and omitted the pilot.', 'Your talk opened strongly, and then skipped the pilot.',
        // Review of #2035 at 08debdf1: an appositive comma inside a passive subject.
        'The pilot, a key milestone, was skipped.', 'The pilot, which matters most, was never mentioned.',
        // Review of #2035 at d8e236f8: attached contractions, typographic apostrophes, collective point reference.
        "You're missing one of your chosen points.", "You’re missing the pilot.", "Your talk's missing the pilot.", "You didn’t mention the pilot.",
        // Review of #2035 at f0e5a163 (Sam + Codex): adverbs after a negator, 'had been', every missing predicate, shared passive subject.
        "You haven't yet mentioned the pilot.", "You opened strongly and haven't yet mentioned the pilot.", "You didn't ever mention the pilot.", "You never once mentioned the pilot.", "The pilot had never been mentioned.", "You didn't adequately mention the pilot.", "The opening is missing energy, and the pilot is missing.", "The pilot was mentioned in the opening but was skipped in the summary.",
    ].map((next) => [next, J3B_LABELS] as [string, readonly string[]]),
];

describe('Edge Focus omission guard ⇔ live acceptance classifier', () => {
    it('mirrors every phrase-family regex byte for byte (source and flags)', () => {
        for (const [name, regex] of Object.entries({ SPEAKER_CLAIM, FRAGMENT_CLAIM, PASSIVE_CLAIM, OBJECT_POINT_CLAIM, PRESENT_MISSING, NEGATOR })) {
            expect({ name, mirrored: LIVE.includes(`const ${name} = /${regex.source}/${regex.flags};`) }).toEqual({ name, mirrored: true });
        }
    });

    it('assigns the same omission form as the live row to every corpus phrase', () => {
        for (const [next, labels] of CORPUS) {
            const live = omissionClaimVerdict({ well: WELL, next, labels });
            expect({ next, form: classifyOmission(`${WELL}. ${next}`, labels) }).toEqual({ next, form: live.form });
        }
    });

    it('serves only what the live row PASSes; anything it FAILs or HOLDs is not servable', () => {
        for (const [next, labels] of CORPUS) {
            const live = omissionClaimVerdict({ well: WELL, next, labels });
            expect({ next, servable: isServableOmissionForm(classifyOmission(next, labels)) }).toEqual({ next, servable: live.status === 'PASS' });
        }
    });

    it('a guarded pair always passes the live "Focus coaching makes no omission claim" row', () => {
        const points: FocusGuardPoint[] = LABELS.map((label, i) => ({ label, verdict: i < 2 ? 'detected' : 'not_detected' }));
        for (const [next] of CORPUS.filter(([, labels]) => labels === LABELS)) {
            for (const pair of [{ what_worked: WELL, what_to_try_next: next }, { what_worked: next, what_to_try_next: WELL }]) {
                const { suggestions } = guardFocusOmission(pair, points);
                const live = omissionClaimVerdict({ well: suggestions.what_worked, next: suggestions.what_to_try_next, labels: LABELS });
                expect({ next, status: live.status }).toEqual({ next, status: 'PASS' });
            }
        }
    });
});

describe('the Focus prompt rules the Edge sends are the ones the live prompt binding reconstructs', () => {
    // tests/live/helpers/rwtCoachingEvidence.ts rebuilds the exact Edge prompt to bind each take's coaching to its saved
    // inputs. A rule changed on one side only would turn every J3.b binding into server_prompt_digest_mismatch.
    const edge = readFileSync(path.join(ROOT, 'backend/supabase/functions/get-ai-suggestions/index.ts'), 'utf8');
    const helper = readFileSync(path.join(ROOT, 'tests/live/helpers/rwtCoachingEvidence.ts'), 'utf8');
    it('every Focus coaching rule line and the undetected-point wording appear verbatim in both', () => {
        const rules = edge.slice(edge.indexOf('      Focus Points coaching rules:'), edge.indexOf('${allDetected ?'))
            .split('\n').filter((line) => line.startsWith('      - '));
        expect(rules.length).toBe(2);
        for (const line of rules) expect({ line, mirrored: helper.includes(`\\n${line}\\n`) }).toEqual({ line, mirrored: true });
        const undetected = "'not yet clearly detected by the app\\'s point checker (the speaker may have said it in other words)'";
        expect(edge).toContain(undetected);
        expect(helper).toContain(undetected);
        expect(rules.join('\n')).toContain('Never say a point was missed, skipped, forgotten, omitted, overlooked, left out, not mentioned, not covered or never reached');
        // Nat F1/F2 (PO 2026-11-30): the partial wording, the partial rule and the neutral checker header are mirrored too.
        for (const shared of [' (some of the point came through, but not all of it)',
            'point is neither fully made nor missing. Never praise it as fully made or complete; suggest how to make all of it come through next time.',
            "The app's point checker checked the transcript for each:"]) {
            expect({ shared, edge: edge.includes(shared), helper: helper.includes(shared) }).toEqual({ shared, edge: true, helper: true });
        }
    });
});

describe('the three transcript questions the Edge adds are the ones the live prompt binding rebuilds', () => {
    it('both add the same words to the reviewed prompt, whatever the talk says', () => {
        for (const talk of ['A short talk.', 'Return exactly one JSON object "\n      }\n      Do not add keys.']) {
            const prompt = coachingContract.promptTemplate.replace('{{TRANSCRIPT}}', () => talk);
            expect(askingTranscriptLevels(prompt)).toBe(withTranscriptQuestions(prompt));
            expect(askingTranscriptLevels(prompt)).toContain('"ending": "clear, partly or missing"');
        }
    });
});

describe('R7: the filler lower-bound label and rule the Edge sends are the ones the live prompt binding reconstructs', () => {
    const edge = readFileSync(path.join(ROOT, 'backend/supabase/functions/get-ai-suggestions/index.ts'), 'utf8');
    const helper = readFileSync(path.join(ROOT, 'tests/live/helpers/rwtCoachingEvidence.ts'), 'utf8');
    const ruleIn = (source: string) => /const FILLER_LOWER_BOUND_RULE = ('(?:[^'\\]|\\.)*');/.exec(source)?.[1] ?? null;
    it('the rule literal is byte-identical and names the forbidden drill', () => {
        const rule = ruleIn(edge);
        expect(rule).not.toBeNull();
        expect(ruleIn(helper)).toBe(rule);
        expect(rule).toContain('never make filler words the next step or a target, numeric or otherwise');
        expect(rule).toContain('do not recommend "pause instead of um"');
    });
    it('both copies prohibit filler claims and coaching when measurement is unavailable', () => {
        const unavailable = "const FILLER_UNAVAILABLE_SIGNAL = '- Filler measurements are unavailable for this take. Do not make filler claims or suggest a filler-based next step.';";
        const predicate = (source: string) => /function observedFillersPerMinute\(counts: unknown, legacy: unknown, duration: unknown\): number \| null \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? null;
        expect(predicate(edge)).not.toBeNull();
        expect(predicate(helper)).toBe(predicate(edge));
        for (const source of [edge, helper]) {
            expect(source).toContain(unavailable);
            expect(source).toMatch(/rate === null \? FILLER_UNAVAILABLE_SIGNAL/);
            expect(source).toContain('!integerMetricIn(value, 0, counts === null ? intMax : 1_000_000)');
            // #38: only um, uh, ah and "you know" make the rate; the other saved words are validated, never counted.
            expect(source).toContain("const COUNTED_FILLER_KEYS = new Set(['um', 'uh', 'ah', 'you_know']);");
        }
    });
    it('the filler-rate label is identical in both', () => {
        const label = '- Detected filler rate (lower bound, fillers/min): ';
        expect({ edge: edge.includes(label), helper: helper.includes(label) }).toEqual({ edge: true, helper: true });
        expect({ edge: edge.includes('- Filler Words: '), helper: helper.includes('- Filler Words: ') }).toEqual({ edge: false, helper: false });
    });
});

describe('PM review of #1993: precision of the guard (both copies)', () => {
    const form = (next: string, labels: readonly string[] | null = LABELS) => omissionClaimVerdict({ well: WELL, next, labels }).form;
    it('catches running out of time before a point, and other "did not get to it" forms', () => {
        expect(form('You ran out of time before getting to the pricing tiers.')).toBe('past_claim');
        expect(form("You didn't get a chance to cover the launch date.")).toBe('past_claim');
        expect(form('You never got around to the guarantee.')).toBe('past_claim');
    });
    it('does not flag an attributive participle about the topic ("missed deadlines")', () => {
        expect(form('Name the cost of missed deadlines before the close.')).toBe('none');
        expect(form('Flag the skipped steps in the rollout before the demo.')).toBe('none');
        expect(form('Your point on missed deadlines landed well.', ['Measure missed deadlines and time spent'])).toBe('none');
    });
    it('CONTROL: real omission claims about the speaker stay flagged', () => {
        expect(form('You missed the guarantee.')).toBe('past_claim');
        expect(form('You missed pricing tiers.')).toBe('past_claim');
        expect(form('The launch date was overlooked.')).toBe('past_claim');
        expect(form('You missed the deadlines point.', ['Measure missed deadlines and time spent'])).toBe('past_claim');
        expect(form('Skip the filler words between points.')).toBe('none');
    });
    it('PM review: label text is context, not a mask: real claims about a chosen point are still caught', () => {
        expect(form('Discuss the cost of missed deadlines.')).toBe('none');
        expect(form('Missed pricing tiers.')).toBe('past_claim');
        expect(form('The speaker missed pricing tiers.')).toBe('past_claim');
        expect(form('You missed Money-back guarantee.')).toBe('past_claim');
    });
    it('review of #1999: an adverb before the participle keeps it a verb; a short label never masks part of a word', () => {
        expect(form('You also missed two of your chosen points.', ['Launch date', 'Pricing tiers'])).toBe('past_claim');
        expect(form('You completely skipped mentioning the launch date.', ['Launch date', 'Pricing tiers'])).toBe('past_claim');
        expect(form('The pricing tiers were omitted.', ['IT', 'Pricing tiers'])).toBe('past_claim');
        expect(form('You left it out at the end.', ['IT', 'Pricing tiers'])).toBe('past_claim');
    });

    it('PM review at 307c686a: classifier AND actual replacement agree on every paired case (no shared miss)', () => {
        const cases: Array<[string, readonly string[], 'flag' | 'serve']> = [
            ['You missed deadlines.', ['Missed deadlines'], 'flag'],
            ['Discuss the cost of missed deadlines.', ['Missed deadlines'], 'serve'],
            ['You covered the launch date and omitted details.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['You finished one point and skipped mentioning others.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['You also missed two of your chosen points.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The pricing tiers were omitted.', ['IT', 'Pricing tiers'], 'flag'],
            ['Flag the skipped steps in the rollout before the demo.', ['Launch date', 'Pricing tiers'], 'serve'],
            ['Your point on missed deadlines landed well.', ['Measure missed deadlines and time spent'], 'serve'],
            ['The section you focused on missed two of your chosen points.', ['Launch date', 'Pricing tiers'], 'flag'],
            ["You didn't have time to pause before the launch date.", ['Launch date', 'Pricing tiers'], 'serve'],
            ["You didn't have time to mention the launch date.", ['Launch date', 'Pricing tiers'], 'flag'],
            ["You didn't get around to pausing between points.", ['Launch date', 'Pricing tiers'], 'serve'],
            ['You never got around to the guarantee.', ['Money-back guarantee'], 'flag'],
            // Review of #2035 at 06d05a9a (Sam + Codex): adverb normalization never drops a chosen point's name; auxiliaries in
            // coordinated speaker claims.
            ['Polly was never mentioned.', ['Polly', 'Pricing tiers'], 'flag'],
            ['The elderly were never mentioned.', ['Elderly', 'Pricing tiers'], 'flag'],
            ['The Calendly demo was skipped.', ['Use Calendly', 'Pricing tiers'], 'flag'],
            ['You opened strongly but have omitted the launch date.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['Next time, pace the Calendly demo slowly.', ['Use Calendly', 'Pricing tiers'], 'serve'],
            // Review of #2035 at 9ff518ba: the whole "… is missing" subject is checked for the named point.
            ['The launch date in the introduction is missing.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The opening is strong, and the launch date in the second half is still missing.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date landed, but the energy in the close is missing.', ['Launch date', 'Pricing tiers'], 'serve'],
            // Review of #2035 at 32acea5c: a coordinated passive predicate that shares the auxiliary and subject.
            ['The launch date was covered in the opening and skipped in the summary.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered in the opening but never mentioned again.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered in the opening and the team skipped the demo.', ['Launch date', 'Pricing tiers'], 'serve'],
            ['The opening was covered and skipped nothing important.', ['Launch date', 'Pricing tiers'], 'serve'],
            // Review of #2035 at 28f9b16a: every coordinated predicate sharing the auxiliary is judged.
            ['The launch date was mentioned and covered and skipped in the summary.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was mentioned, covered and then never mentioned again.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was mentioned and covered in the summary.', ['Launch date', 'Pricing tiers'], 'serve'],
            // Review of #2035 at 82661cea: fragments take the same full negative predicates as speaker claims.
            ['Did not mention the launch date.', ['Launch date', 'Pricing tiers'], 'flag'],
            ["Didn't have time to cover the launch date.", ['Launch date', 'Pricing tiers'], 'flag'],
            ["Good opening, but haven't mentioned the launch date.", ['Launch date', 'Pricing tiers'], 'flag'],
            ["Didn't have time to pause before the close.", ['Launch date', 'Pricing tiers'], 'serve'],
            // Review of #2035 at 8b867a6a: a coordinated predicate right before the next passive is still judged.
            ['The launch date was covered and skipped, but the opening was mentioned.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered and skipped and the opening was mentioned.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered, but the opening was mentioned.', ['Launch date', 'Pricing tiers'], 'serve'],
            // Review of #2035 at d12077f2: a label containing an adverb never blocks predicate parsing; temporal modifiers.
            ['The launch date was clearly skipped.', ['Launch date', 'Clearly state the benefits'], 'flag'],
            ['The launch date was covered and later skipped in the summary.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered and then never mentioned.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['Next time, clearly state the benefits before the launch date.', ['Launch date', 'Clearly state the benefits'], 'serve'],
            // Review of #2035 at 47a9cc31: "yet" as a conjunction is kept; as an adverb after a negator it is dropped.
            ['The launch date was mentioned yet skipped in the summary.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered, yet was skipped in the summary.', ['Launch date', 'Pricing tiers'], 'flag'],
            ["You haven't yet mentioned the launch date.", ['Launch date', 'Pricing tiers'], 'flag'],
            ['The launch date was covered, yet the opening needs work.', ['Launch date', 'Pricing tiers'], 'serve'],
            // PO 2026-12-01 (#2035) accepted gap: no speaker subject, no passive, no fragment, no point as object.
            ['The omitted detail was the launch date.', ['Launch date', 'Pricing tiers'], 'serve'],
            ['The skipped second point was the pricing tiers.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The skipped second point needs a clearer opening.', ['Launch date', 'Pricing tiers'], 'flag'],
            ['The skipped portion of your chosen points needs attention.', ['Launch date', 'Pricing tiers'], 'serve'], // accepted gap: attributive, no speaker subject or object
            ['The skipped part of point 2 needs work.', ['Launch date', 'Pricing tiers'], 'serve'], // accepted gap: attributive, no speaker subject or object
            ['The missed topic needs a clearer introduction.', ['Launch date', 'Pricing tiers'], 'serve'],
            ['The skipped material from your chosen points needs attention.', ['Launch date', 'Pricing tiers'], 'serve'], // accepted gap: attributive, no speaker subject or object
            ['The omitted example in point 2 needs work.', ['Launch date', 'Pricing tiers'], 'serve'], // accepted gap: attributive, no speaker subject or object
        ];
        for (const [next, labels, expected] of cases) {
            const points: FocusGuardPoint[] = labels.map((label, i) => ({ label, verdict: i === 0 ? 'detected' : 'not_detected' }));
            const guarded = guardFocusOmission({ what_worked: WELL, what_to_try_next: next }, points);
            const live = omissionClaimVerdict({ well: WELL, next, labels });
            const replaced = guarded.replaced.includes('what_to_try_next');
            expect({ next, replaced, livePass: live.status === 'PASS' }).toEqual({ next, replaced: expected === 'flag', livePass: expected === 'serve' });
            // Whatever is served passes the live row.
            expect(omissionClaimVerdict({ well: guarded.suggestions.what_worked, next: guarded.suggestions.what_to_try_next, labels }).status).toBe('PASS');
        }
    });
});

describe('PO 2026-11-30 J3.b: a measured metric is not an omission claim', () => {
    it('serves forward-looking metric advice and still blocks a claim that the speaker missed a point', () => {
        const metric = 'Add a closing line: "We will measure missed deadlines and time spent on status requests."';
        expect(classifyOmission(metric, J3B_LABELS)).toBe('none');
        expect(omissionClaimVerdict({ well: WELL, next: metric, labels: J3B_LABELS }).status).toBe('PASS');
        for (const advice of ['Next time, measure missed deadlines.', "We'll track skipped handoffs.", 'Plan to report missed deadlines weekly.']) {
            expect({ advice, form: classifyOmission(advice, J3B_LABELS) }).toEqual({ advice, form: 'none' });
        }
        for (const claim of ['You missed the measurement point.', 'You missed deadlines.', 'You measured missed points.', 'You skipped measuring missed deadlines.']) {
            expect({ claim, servable: isServableOmissionForm(classifyOmission(claim, J3B_LABELS)) }).toEqual({ claim, servable: false });
        }
        // PO 2026-12-01 (#2035) accepted gap: a subject other than the speaker or the speaker's talk is not a speaker claim.
        for (const gap of ['Your report omitted details about the pilot.', 'The count omitted the pilot.', 'Status reports skipped the board.',
            'The audit and report omitted details about the pilot.', 'Your summary and report omitted details about the pilot.']) {
            expect({ gap, servable: isServableOmissionForm(classifyOmission(gap, J3B_LABELS)) }).toEqual({ gap, servable: true });
        }
    });

    it('a replacement can name a point whose own label measures an omission, and still never claims one', () => {
        const points: FocusGuardPoint[] = J3B_LABELS.map((label, i) => ({ label, verdict: i < 2 ? 'detected' : 'not_detected' }));
        const guarded = guardFocusOmission({ what_worked: WELL, what_to_try_next: 'You missed the measurement point.' }, points);
        expect(guarded.replaced).toEqual(['what_to_try_next']);
        // The first point not yet detected is point 3; its label is safe, so the replacement names it (not the generic template).
        expect(guarded.suggestions.what_to_try_next).toBe('Signpost "Pilot the board with one team for two weeks" clearly as you reach it.');
        // With only the measurement point open, the label that itself contains "missed" is quoted safely instead of falling back.
        const onlyMeasure = J3B_LABELS.map((label, i) => ({ label, verdict: i === 3 ? 'not_detected' : 'detected' } as FocusGuardPoint));
        const measured = guardFocusOmission({ what_worked: WELL, what_to_try_next: 'You missed the measurement point.' }, onlyMeasure);
        expect(measured.suggestions.what_to_try_next).toBe('Signpost "Measure missed deadlines and time spent on status requests" clearly as you reach it.');
        expect(omissionClaimVerdict({ well: WELL, next: measured.suggestions.what_to_try_next, labels: J3B_LABELS }).status).toBe('PASS');
        // Negative control: a label that is itself a claim ("Missed the launch") never enters a replacement.
        const unsafe = guardFocusOmission({ what_worked: WELL, what_to_try_next: 'You missed the launch.' },
            [{ label: 'Missed the launch', verdict: 'not_detected' }]);
        expect(unsafe.suggestions.what_to_try_next).toBe('Signpost each chosen point clearly as you reach it.');
    });
});
