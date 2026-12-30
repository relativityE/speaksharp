/**
 * Decision rules of the Focus Points meaning matcher, with a FAKE model. The fake answers by rule
 * (premise pattern + hypothesis pattern → entailment), so each test states exactly what the "model" believes and
 * the assertion is about what the RULES do with it.
 */
import { describe, expect, it } from 'vitest';
import {
    computeMeaningCoverage,
    ENTAIL_THRESHOLD,
    mayCrossCut,
    toHypothesis,
    WEAK_THRESHOLD,
    type NliFn,
} from '../meaningCoverage';
import { splitClaims } from '../meaningClaims';
import type { TalkingPointCoverage, TranscriptSegment } from '@/services/rehearsal/outcomeScorecard';

type Rule = { premise: RegExp; hypothesis?: RegExp; entail: number; contradict?: number };

function fakeNli(rules: Rule[], calls: Array<[string, string]> = []): NliFn {
    return async (premise, hypothesis) => {
        calls.push([premise, hypothesis]);
        const hit = rules.find((r) => r.premise.test(premise) && (!r.hypothesis || r.hypothesis.test(hypothesis)));
        return { entail: hit?.entail ?? 0.01, contradict: hit?.contradict ?? 0.01 };
    };
}

const seg = (startSec: number, text: string): TranscriptSegment => ({ startSec, text });

async function one(point: string, segments: TranscriptSegment[], rules: Rule[]): Promise<TalkingPointCoverage> {
    const [result] = await computeMeaningCoverage([point], segments, fakeNli(rules));
    return result;
}

/** Contract inherited from the keyword matcher: no result without a verbatim local quote + its segment time. */
function expectAttributed(result: TalkingPointCoverage, segments: TranscriptSegment[]): void {
    if (result.status === 'missing') {
        expect(result.evidence).toBeUndefined();
        return;
    }
    expect(result.evidence).toBeDefined();
    const { quote, timestampSec } = result.evidence!;
    expect(quote.length).toBeGreaterThan(0);
    // The quote is built only from whole transcript segments, in order.
    const texts = segments.map((s) => s.text.trim());
    const covered = texts.filter((t) => quote.includes(t));
    expect(covered.length).toBeGreaterThan(0);
    expect(covered.join(' ')).toBe(quote);
    expect(segments.map((s) => s.startSec)).toContain(timestampSec);
}

describe('meaning matcher — hypotheses and claims', () => {
    it('reads an imperative claim as "We will …"', () => {
        expect(toHypothesis('Hire two engineers in March')).toBe('We will hire two engineers in March.');
        expect(toHypothesis('Customers want faster checkout.')).toBe('Customers want faster checkout.');
    });

    it('splits a two-part point into two claims', () => {
        expect(splitClaims('Keep the pilot under $50k and launch in June')).toEqual(['Keep the pilot under $50k', 'launch in June']);
    });

    it('uses the measured thresholds', () => {
        expect(ENTAIL_THRESHOLD).toBe(0.7);
        expect(WEAK_THRESHOLD).toBe(0.3);
    });
});

describe('meaning matcher — covered / partial / missing', () => {
    const POINT = 'Keep the pilot under $50k and launch in June';
    const rules: Rule[] = [
        { premise: /pilot under 50k/i, hypothesis: /pilot/i, entail: 0.92 },
        { premise: /launch in June/i, hypothesis: /launch in June/i, entail: 0.9 },
    ];

    it('COVERED when every claim is supported; landed = the moment the LAST claim is first supported', async () => {
        const segments = [
            seg(2, 'We will keep the pilot under 50k.'),
            seg(8, 'Thanks for the questions so far.'),
            seg(12, 'We launch in June.'),
            seg(20, 'Again, we launch in June.'),
        ];
        const r = await one(POINT, segments, rules);
        expect(r.status).toBe('covered');
        expect(r.evidence).toEqual({ quote: 'We launch in June.', timestampSec: 12 });
        expect(r.matchRatio).toBe(1);
        expectAttributed(r, segments);
    });

    it('takes the EARLIEST supporting window, not the strongest', async () => {
        const segments = [seg(3, 'We keep the pilot under 50k and launch in June.'), seg(30, 'We keep the pilot under 50k and launch in June!')];
        const r = await one(POINT, segments, [
            { premise: /June\.$/, entail: 0.75 },
            { premise: /June!$/, entail: 0.99 },
        ]);
        expect(r.status).toBe('covered');
        expect(r.evidence?.timestampSec).toBe(3);
    });

    it('PARTIAL when only some claims are supported; landed = the first supported claim', async () => {
        const segments = [seg(1, 'Hello everyone.'), seg(5, 'We will keep the pilot under 50k.')];
        const r = await one(POINT, segments, rules);
        expect(r.status).toBe('partial');
        expect(r.evidence).toEqual({ quote: 'We will keep the pilot under 50k.', timestampSec: 5 });
        expect(r.matchRatio).toBe(0.5);
        expectAttributed(r, segments);
    });

    it('PARTIAL when the best entailment is only WEAK (0.3 ≤ p < 0.7)', async () => {
        const segments = [seg(4, 'Customer onboarding is something we keep looking at.')];
        const r = await one('Onboarding keeps customers longer', segments, [{ premise: /onboarding/i, entail: 0.45 }]);
        expect(r.status).toBe('partial');
        expect(r.evidence?.timestampSec).toBe(4);
        expectAttributed(r, segments);
    });

    it('MISSING when nothing reaches the weak threshold', async () => {
        const segments = [seg(2, 'Thanks for joining.'), seg(6, 'Let us talk about hiring.')];
        const r = await one(POINT, segments, [{ premise: /hiring/i, entail: 0.29 }]);
        expect(r).toEqual({ point: POINT, status: 'missing', matchRatio: 0 });
    });

    it('credits a claim spread over two adjacent clauses, stamped where the second clause starts', async () => {
        const segments = [seg(3, 'We will hire two engineers.'), seg(9, 'That happens in March.')];
        const r = await one('Hire two engineers in March', segments, [
            { premise: /^We will hire two engineers\. That happens in March\.$/, entail: 0.88 },
        ]);
        expect(r.status).toBe('covered');
        expect(r.evidence).toEqual({ quote: 'We will hire two engineers. That happens in March.', timestampSec: 9 });
        expectAttributed(r, segments);
    });

    it('judges each clause of a contrast on its own ("…; we do not")', async () => {
        const calls: Array<[string, string]> = [];
        const segments = [seg(5, 'Other companies review security before every launch; we do not.')];
        const [r] = await computeMeaningCoverage(['We review security before every launch'], segments, fakeNli([
            { premise: /^Other companies review security before every launch$/, entail: 0.97 },
        ], calls));
        expect(calls.map(([p]) => p)).toContain('Other companies review security before every launch');
        expect(calls.map(([p]) => p)).toContain('we do not.');
        expect(r.status).toBe('missing');
    });

    it('preserves point order and scores every point', async () => {
        const segments = [seg(2, 'We launch in June.')];
        const results = await computeMeaningCoverage(['Launch in June', 'Hire two engineers'], segments, fakeNli([
            { premise: /launch in June/i, hypothesis: /launch in June/i, entail: 0.9 },
        ]));
        expect(results.map((r) => [r.point, r.status])).toEqual([['Launch in June', 'covered'], ['Hire two engineers', 'missing']]);
    });

    it('rejects when the model cannot answer (the caller owns the keyword fallback)', async () => {
        const failing: NliFn = async () => { throw new Error('MEANING_MODEL_NOT_READY'); };
        await expect(computeMeaningCoverage(['Launch in June'], [seg(1, 'We launch in June.')], failing)).rejects.toThrow('MEANING_MODEL_NOT_READY');
    });
});

describe('meaning matcher — negation and contradiction', () => {
    it('a negated statement the model reads as contradiction is not credited', async () => {
        const segments = [seg(4, 'We will not launch in June.')];
        const r = await one('Launch in June', segments, [{ premise: /not launch/i, entail: 0.02, contradict: 0.97 }]);
        expect(r.status).toBe('missing');
    });

    it('the deterministic veto overrides a model that wrongly entails a NEGATED quantity claim', async () => {
        const segments = [seg(4, 'We will not keep the pilot under 50k.')];
        const r = await one('Keep the pilot under $50k', segments, [{ premise: /pilot/i, entail: 0.95 }]);
        expect(r.status).toBe('missing');
    });
});

describe('meaning matcher — number / month guard', () => {
    const POINT = 'Retention reached 30% this quarter';
    const believesEverything: Rule[] = [{ premise: /retention/i, entail: 0.93 }];

    it('vetoes support when the spoken number contradicts the claim ("we hit 18%" vs 30%)', async () => {
        const r = await one(POINT, [seg(6, 'We hit 18% retention this quarter.')], believesEverything);
        expect(r.status).toBe('missing');
    });

    it('control: the same model answer with the RIGHT number is covered', async () => {
        const segments = [seg(6, 'We hit 30% retention this quarter.')];
        const r = await one(POINT, segments, believesEverything);
        expect(r.status).toBe('covered');
        expectAttributed(r, segments);
    });

    it('vetoes a different month', async () => {
        const r = await one('Launch in June', [seg(3, 'We launch in July.')], [{ premise: /launch/i, entail: 0.9 }]);
        expect(r.status).toBe('missing');
    });

    it('accepts a quantity inside the claimed bound ("$45k" supports "under $50k")', async () => {
        const segments = [seg(3, 'We will keep the pilot at $45k.')];
        const r = await one('Keep the pilot under $50k', segments, [{ premise: /pilot/i, entail: 0.9 }]);
        expect(r.status).toBe('covered');
    });
});

describe('meaning matcher — subject and attribution guards', () => {
    const believes: Rule[] = [{ premise: /./, entail: 0.95 }];

    it('first-person claim, but a third party leads the clause → no credit', async () => {
        expect((await one('We offer offline mode', [seg(5, 'A competitor already offers offline mode.')], believes)).status).toBe('missing');
    });

    it('control: the speaker says it → covered', async () => {
        const segments = [seg(5, 'We already offer offline mode.')];
        const r = await one('We offer offline mode', segments, believes);
        expect(r.status).toBe('covered');
        expectAttributed(r, segments);
    });

    it('group claim, but a different group leads the clause → no credit', async () => {
        expect((await one('Customers want faster checkout', [seg(2, 'Managers want faster checkout.')], believes)).status).toBe('missing');
    });

    it('control: users and customers are one audience → covered', async () => {
        expect((await one('Customers want faster checkout', [seg(2, 'Our users want faster checkout.')], believes)).status).toBe('covered');
    });

    it('a bare pronoun ("They …") earns at most partial, still with its quote', async () => {
        const segments = [seg(7, 'They want faster checkout.')];
        const r = await one('Customers want faster checkout', segments, believes);
        expect(r.status).toBe('partial');
        expect(r.evidence).toEqual({ quote: 'They want faster checkout.', timestampSec: 7 });
        expectAttributed(r, segments);
    });

    it('a reported view ("X says …") → no credit', async () => {
        expect((await one('We need weekly reports', [seg(3, 'Jordan says we need weekly reports.')], believes)).status).toBe('missing');
    });

    it('control: stated by the speaker → covered', async () => {
        expect((await one('We need weekly reports', [seg(3, 'We need weekly reports.')], believes)).status).toBe('covered');
    });
});

describe('meaning matcher — evidence contract across mixed transcripts', () => {
    it('every non-missing result carries a verbatim quote and a real segment start', async () => {
        const segments = [
            seg(0.5, 'Good morning.'),
            seg(4.25, 'We keep the pilot under 50k.'),
            seg(9, 'They want faster checkout.'),
            seg(15.75, 'We launch in June.'),
        ];
        const results = await computeMeaningCoverage(
            ['Keep the pilot under $50k and launch in June', 'Customers want faster checkout', 'Hire two engineers'],
            segments,
            fakeNli([
                { premise: /pilot under 50k/i, hypothesis: /pilot/i, entail: 0.9 },
                { premise: /launch in June/i, hypothesis: /launch in June/i, entail: 0.9 },
                { premise: /faster checkout/i, hypothesis: /checkout/i, entail: 0.9 },
            ]),
        );
        expect(results.map((r) => r.status)).toEqual(['covered', 'partial', 'missing']);
        results.forEach((r) => expectAttributed(r, segments));
    });

    it('ignores empty segments and an empty transcript yields missing', async () => {
        expect(await computeMeaningCoverage(['Launch in June'], [seg(1, '   ')], fakeNli([{ premise: /./, entail: 0.99 }])))
            .toEqual([{ point: 'Launch in June', status: 'missing', matchRatio: 0 }]);
    });
});

describe('subject and attribution guards follow each claim (Codex P2s on #1995)', () => {
    it('a point with claims about two different groups is covered when both are said, each by its own group', async () => {
        const point = 'Customers want faster checkout and managers need weekly reports';
        expect(splitClaims(point).length).toBe(2);
        const segments = [seg(3, 'Customers want faster checkout.'), seg(9, 'Managers need weekly reports.')];
        const result = await one(point, segments, [
            { premise: /^Customers want faster checkout/i, hypothesis: /checkout/i, entail: 0.95 },
            { premise: /^Managers need weekly reports/i, hypothesis: /weekly reports/i, entail: 0.95 },
        ]);
        expect(result.status).toBe('covered');
        expectAttributed(result, segments);
    });

    it('CONTROL: a claim about one group credited by a DIFFERENT group is still vetoed', async () => {
        const point = 'Customers want faster checkout and managers need weekly reports';
        const segments = [seg(3, 'Customers want faster checkout.'), seg(9, 'Customers need weekly reports.')];
        const result = await one(point, segments, [
            { premise: /^Customers want faster checkout/i, hypothesis: /checkout/i, entail: 0.95 },
            { premise: /^Customers need weekly reports/i, hypothesis: /weekly reports/i, entail: 0.95 },
        ]);
        expect(result.status).not.toBe('covered');
    });

    it('a point that itself asks for a reported view is covered by that report', async () => {
        const point = 'Customers say checkout is too slow';
        const segments = [seg(4, 'Customers say checkout is too slow.')];
        const result = await one(point, segments, [{ premise: /checkout is too slow/i, hypothesis: /checkout is too slow/i, entail: 0.97 }]);
        expect(result.status).toBe('covered');
        expectAttributed(result, segments);
    });

    it('CONTROL: a reported view still never substitutes for a direct claim, and a report by another party never covers a group report', async () => {
        const direct = await one('Checkout is too slow', [seg(4, 'A competitor claims checkout is too slow.')],
            [{ premise: /checkout is too slow/i, hypothesis: /checkout is too slow/i, entail: 0.97 }]);
        expect(direct.status).toBe('missing');
        const otherParty = await one('Customers say checkout is too slow', [seg(4, 'Managers say checkout is too slow.')],
            [{ premise: /checkout is too slow/i, hypothesis: /checkout is too slow/i, entail: 0.97 }]);
        expect(otherParty.status).toBe('missing');
    });
});

describe('guards choose among candidate windows; named third parties (Codex P2s on #1995, round 2)', () => {
    it('an earlier reported statement does not hide a later direct assertion of the same claim', async () => {
        const segments = [seg(2, 'Jordan says we need weekly reports.'), seg(8, 'We need weekly reports.')];
        const result = await one('We need weekly reports', segments, [
            { premise: /^Jordan says we need weekly reports/i, entail: 0.968 },
            { premise: /^We need weekly reports/i, entail: 0.995 },
        ]);
        expect(result.status).toBe('covered');
        expect(result.evidence?.timestampSec).toBe(8);
        expectAttributed(result, segments);
    });

    it('CONTROL: only a reported statement is still never credited to the speaker', async () => {
        const result = await one('We need weekly reports', [seg(2, 'Jordan says we need weekly reports.')],
            [{ premise: /^Jordan says we need weekly reports/i, entail: 0.968 }]);
        expect(result.status).toBe('missing');
    });

    it('a point about a named third party is covered by evidence about that same party', async () => {
        const segments = [seg(5, 'Engineers need faster builds.')];
        const result = await one('Engineers need faster builds', segments, [{ premise: /^Engineers need faster builds/i, entail: 0.993 }]);
        expect(result.status).toBe('covered');
        expectAttributed(result, segments);
    });

    it('CONTROL: a named third party is not credited by a different party or by our own team', async () => {
        const other = await one('Engineers need faster builds', [seg(5, 'Investors need faster builds.')],
            [{ premise: /faster builds/i, entail: 0.99 }]);
        expect(other.status).toBe('missing');
        const ours = await one('We need faster builds', [seg(5, 'Engineers need faster builds.')],
            [{ premise: /faster builds/i, entail: 0.99 }]);
        expect(ours.status).toBe('missing');
    });
});

describe('a point that names nobody, made by talking about colleagues', () => {
    // The model already accepts every sentence here; only the guard decides. Live and saved must agree.
    const status = async (point: string, text: string) => {
        const always: NliFn = async () => ({ entail: 0.99, contradict: 0 });
        const [saved] = await computeMeaningCoverage([point], [seg(5, text)], always);
        const [live] = await computeMeaningCoverage([point], [seg(5, text)], always, { live: true });
        expect(live.status).toBe(saved.status);
        return saved.status;
    };

    it.each([
        ['People are burning out', 'Engineers burned out last year.'],
        ['Updates get lost across scattered tools', 'Employees keep losing updates across too many tools.'],
        ['The current tool is slow', 'Designers wait minutes for the current tool to load.'],
    ])('%s: "%s" makes it', async (point, text) => expect(await status(point, text)).toBe('covered'));

    it.each([
        ['another party', 'Costs dropped by a third', 'Competitors cut their costs by a third.'],
        ['another party’s colleagues', 'Costs dropped by a third', 'Engineers at a competitor cut costs by a third.'],
        ['colleagues’ reported view', 'The new process saves time', 'Engineers say the new process saves time.'],
        ['the speaker’s own plan, done by someone else', 'We will ship in March', 'Developers will ship in March.'],
        ['a named group’s point', 'Managers approve every purchase', 'Engineers approve every purchase.'],
        ['a named colleague’s point', 'Engineers approve every purchase', 'Designers approve every purchase.'],
    ])('CONTROL, %s: no credit', async (_why, point, text) => expect(await status(point, text)).toBe('missing'));
});

describe('imperatives and one-segment transcripts (Codex P2s on #1995, round 3)', () => {
    it('an imperative whose OBJECT is a third party ("Hire two engineers") is the speaker\'s own claim', async () => {
        const segments = [seg(6, 'Hire two engineers in March.')];
        const result = await one('Hire two engineers in March', segments, [{ premise: /^Hire two engineers in March/i, entail: 0.98 }]);
        expect(result.status).toBe('covered');
        expectAttributed(result, segments);
    });

    it('CONTROL: a third party as the SUBJECT still never credits the speaker\'s plan', async () => {
        const result = await one('Hire two engineers in March', [seg(6, 'The competitors hire two engineers in March.')],
            [{ premise: /hire two engineers in March/i, entail: 0.98 }]);
        expect(result.status).toBe('missing');
    });

    it('sentences inside ONE segment are separate candidates: a leading report does not hide the later direct assertion', async () => {
        const segments = [seg(3, 'Jordan says we need weekly reports. We need weekly reports.')];
        const result = await one('We need weekly reports', segments, [
            { premise: /^Jordan says we need weekly reports\.?$/i, entail: 0.97 },
            { premise: /^We need weekly reports\.?$/i, entail: 0.993 },
            { premise: /Jordan says we need weekly reports\. We need weekly reports/i, entail: 0.99 },
        ]);
        expect(result.status).toBe('covered');
        expect(result.evidence?.quote).toBe('Jordan says we need weekly reports. We need weekly reports.');
        expect(result.evidence?.timestampSec).toBe(3);
    });

    it('CONTROL: a decimal number is not a sentence boundary', async () => {
        const result = await one('Churn fell to 3.5 percent', [seg(4, 'Churn fell to 3.5 percent this quarter.')],
            [{ premise: /^Churn fell to 3\.5 percent this quarter/i, entail: 0.95 }]);
        expect(result.status).toBe('covered');
    });
});

describe('polarity and weak evidence (Codex P2s on #1995, round 4)', () => {
    it('a negative point said verbatim is covered: negation is compared with the claim\'s own polarity', async () => {
        const segments = [seg(5, 'We will not launch in June.')];
        const result = await one('We will not launch in June', segments, [{ premise: /^We will not launch in June/i, entail: 0.995 }]);
        expect(result.status).toBe('covered');
        expectAttributed(result, segments);
    });

    it('CONTROL: a negated transcript still contradicts a positive claim', async () => {
        const result = await one('We will launch in June', [seg(5, 'We will not launch in June.')],
            [{ premise: /launch in June/i, entail: 0.9 }]);
        expect(result.status).toBe('missing');
    });

    it('weak evidence from a reported view is never saved as partial coverage', async () => {
        const result = await one('We need weekly reports', [seg(3, 'Jordan thinks we might need weekly reports.')],
            [{ premise: /weekly reports/i, entail: 0.33 }]);
        expect(result.status).toBe('missing');
        expect(result.evidence).toBeUndefined();
    });

    it('CONTROL: weak evidence from the speaker\'s own words is still partial', async () => {
        const segments = [seg(3, 'We might need weekly reports.')];
        const result = await one('We need weekly reports', segments, [{ premise: /weekly reports/i, entail: 0.33 }]);
        expect(result.status).toBe('partial');
        expectAttributed(result, segments);
    });
});

describe('limits of the shared verb and the continued object (2026-12-24)', () => {
    it.each([
        ['a bare month', 'Ship the mobile app in June and September', ['Ship the mobile app in June', 'September']],
        ['a list item after a semicolon', 'Cut travel spend; two new offices', ['Cut travel spend', 'two new offices']],
    ])('%s never gets the verb', (_name, point, claims) => {
        expect(splitClaims(point)).toEqual(claims);
    });
    it('a continued object counts only after the speaker\'s own sentence', async () => {
        const rules: Rule[] = [{ premise: /pilot[.] The board with one team/, entail: 0.99 }];
        const point = 'Pilot the board with one team for two weeks.';
        const fragment = seg(4, 'The board with one team for two weeks.');
        expect((await one(point, [seg(1, 'Next year will pilot.'), fragment], rules)).status).toBe('missing');
        expect((await one(point, [seg(1, 'We will pilot.'), fragment], rules)).status).toBe('covered');
    });
});

describe('weak evidence must be about the point (2026-12-24)', () => {
    const POINT = 'Measure missed deadlines and time spent on status requests.';
    it('a sentence that shares no content word earns nothing from a weak model score', async () => {
        // Real whisper-base.en text and real nli-deberta-v3-xsmall score.
        const said = 'Signs an owner and deadline to every task.';
        const result = await one(POINT, [seg(3, said)], [{ premise: /^Signs an owner/, hypothesis: /time spent on status requests/, entail: 0.376 }]);
        expect(result.status).toBe('missing');
        expect(result.evidence).toBeUndefined();
    });
    it('CONTROL: the same weak score on the point\'s own words is still partial', async () => {
        const segments = [seg(3, 'We looked at status requests.')];
        const result = await one(POINT, segments, [{ premise: /status requests/, hypothesis: /time spent on status requests/, entail: 0.376 }]);
        expect(result.status).toBe('partial');
        expectAttributed(result, segments);
    });
    it('CONTROL: a paraphrase with no shared word that the model fully supports still counts', async () => {
        const result = await one('Onboarding keeps customers longer', [seg(3, 'People stay when the first week goes well.')], [{ premise: /People stay/, entail: 0.9 }]);
        expect(result.status).toBe('covered');
    });
    it.each([
        ['the point\'s own verb', 'We will measure the room before we start.'],
        ['a generic noun', 'It is time to talk about lunch.'],
        ['a common verb', 'We spent the morning outside.'],
        ['a word from the other half only', 'The deadlines are on the wall.'],
    ])('sharing only %s earns nothing from a weak score', async (_name, said) => {
        const result = await one(POINT, [seg(3, said)], [{ premise: /./, hypothesis: /time spent on status requests/, entail: 0.5 }]);
        expect(result.status).toBe('missing');
    });
    it('CONTROL: a claim made only of generic words can still be partly covered by them', async () => {
        expect((await one('Save time', [seg(3, 'This might save some time.')], [{ premise: /./, entail: 0.5 }])).status).toBe('partial');
    });
    it('a half with the shared verb and only generic words of its own earns nothing from a weak score', async () => {
        const point = 'Measure milestones and time spent';
        expect(splitClaims(point)).toEqual(['Measure milestones', 'Measure time spent']);
        const rules = (entail: number): Rule[] => [{ premise: /./, hypothesis: /time spent/, entail }];
        expect((await one(point, [seg(3, 'It is time for lunch.')], rules(0.45))).status).toBe('missing');
        // Only the weak level needs a specific word: full support still counts.
        expect((await one(point, [seg(3, 'We will measure how long it all takes.')], rules(0.9))).status).toBe('partial');
    });
    it.each([
        ['a single claim', 'Onboarding keeps customers longer', 'Clients stay when setup is easy.'],
        ['a half that keeps its own words', 'Hire two engineers and launch the app in June', 'It goes live around then.'],
    ])('CONTROL: %s keeps partial credit for a loose paraphrase with no shared word', async (_name, point, said) => {
        expect((await one(point, [seg(3, said)], [{ premise: /./, entail: 0.45 }])).status).toBe('partial');
    });
    it('an off-topic sentence with a higher weak score does not hide the speaker\'s own weaker one', async () => {
        const segments = [seg(1, 'Signs an owner and deadline to every task.'), seg(5, 'We looked at status requests.')];
        const result = await one(POINT, segments, [
            { premise: /^Signs an owner/, hypothesis: /status requests/, entail: 0.5 }, { premise: /^We looked/, hypothesis: /status requests/, entail: 0.35 }]);
        expect(result.status).toBe('partial');
        expect(result.evidence?.timestampSec).toBe(5);
    });
});


describe('clause pairs check both clauses\' attribution (Codex P2 on #1995, round 6)', () => {
    it('another party\'s clause cannot complete the speaker\'s claim through a pair', async () => {
        const segments = [seg(3, 'We will hire two engineers. Competitors do that in March.')];
        const result = await one('We will hire two engineers in March', segments, [
            { premise: /We will hire two engineers\. Competitors do that in March/i, entail: 0.978 },
            { premise: /^We will hire two engineers\.?$/i, entail: 0.4 },
        ]);
        expect(result.status).not.toBe('covered');
    });

    it('CONTROL: a same-subject continuation still completes the claim through a pair', async () => {
        const segments = [seg(3, 'We will hire two engineers. That happens in March.')];
        const result = await one('We will hire two engineers in March', segments, [
            { premise: /We will hire two engineers\. That happens in March/i, entail: 0.97 },
            { premise: /^We will hire two engineers\.?$/i, entail: 0.4 },
        ]);
        expect(result.status).toBe('covered');
        expectAttributed(result, segments);
    });
});

describe('pre-enable follow-up (deferred Codex P2s on #1995)', () => {
    it('a singular first-person claim spoken verbatim is covered, even when it names a third party as its object', async () => {
        const point = 'I need two engineers in March';
        const segments = [seg(4, 'I need two engineers in March.')];
        const result = await one(point, segments, [{ premise: /I need two engineers in March/, entail: 0.995 }]);
        expect(result.status).toBe('covered');
        expect(result.evidence?.timestampSec).toBe(4);
    });

    it('CONTROL: a third party leading the clause still gets no credit for a first-person claim', async () => {
        const result = await one('I need two engineers in March', [seg(4, 'Engineers need two engineers in March.')],
            [{ premise: /Engineers need/, entail: 0.995 }]);
        expect(result.status).toBe('missing');
    });

    it('an earlier clause pair that entails the claim wins over a later single clause that repeats it', async () => {
        const point = 'Hire two engineers in March';
        const segments = [seg(3, 'We will hire two engineers.'), seg(9, 'That happens in March.'), seg(50, 'We will hire two engineers in March.')];
        const result = await one(point, segments, [
            { premise: /^We will hire two engineers\. That happens in March\.$/, entail: 0.995 },
            { premise: /^We will hire two engineers in March\.$/, entail: 0.995 },
        ]);
        expect(result.status).toBe('covered');
        expect(result.evidence?.timestampSec).toBe(9);
    });

    it('review of #2006: a later fully attributed statement beats an earlier pronoun pair, so the point stays covered', async () => {
        const point = 'We will hire two engineers in March';
        const segments = [seg(3, 'We will hire two engineers.'), seg(9, 'They do that in March.'), seg(50, 'We will hire two engineers in March.')];
        const result = await one(point, segments, [
            { premise: /^We will hire two engineers\. They do that in March\.$/, entail: 0.995 },
            { premise: /^We will hire two engineers in March\.$/, entail: 0.995 },
        ]);
        expect(result.status).toBe('covered');
        expect(result.evidence?.timestampSec).toBe(50);
    });

    it('review of #2006: the same holds for an earlier bare-pronoun single clause', async () => {
        const point = 'We will hire two engineers in March';
        const segments = [seg(3, 'They will hire two engineers in March.'), seg(50, 'We will hire two engineers in March.')];
        const result = await one(point, segments, [{ premise: /hire two engineers in March/, entail: 0.995 }]);
        expect(result.status).toBe('covered');
        expect(result.evidence?.timestampSec).toBe(50);
    });

    it('a pair whose second clause starts with a bare pronoun stays partial, never covered', async () => {
        const point = 'We will hire two engineers in March';
        const segments = [seg(3, 'We will hire two engineers.'), seg(9, 'They do that in March.')];
        const result = await one(point, segments, [
            { premise: /^We will hire two engineers\. They do that in March\.$/, entail: 0.995 },
        ]);
        expect(result.status).toBe('partial');
    });
});

/**
 * 2026-12-24 (PO approved): three marking defects found with the real speech and meaning models on the Focus Points
 * recordings. "Measure missed deadlines and time spent on status requests" was marked before it was said in 30 of 30
 * runs, because its second half became the verbless claim "time spent on status requests.", which the model scores as
 * supported by unrelated sentences.
 */
describe('a shared verb belongs to both of its objects', () => {
    it.each([
        ['Measure missed deadlines and time spent on status requests', ['Measure missed deadlines', 'Measure time spent on status requests']],
        ['Hire two engineers and three designers', ['Hire two engineers', 'Hire three designers']],
        ['We will measure missed deadlines and time spent on status requests', ['We will measure missed deadlines', 'We will measure time spent on status requests']],
        ['We will not cut the support team and the training budget', ['We will not cut the support team', 'We will not cut the training budget']],
        ['Cut travel spend by 20% and office costs by 10%', ['Cut travel spend by 20%', 'Cut office costs by 10%']],
        ['Measure missed deadlines and time spent on requests and late customer replies',
            ['Measure missed deadlines', 'Measure time spent on requests', 'Measure late customer replies']],
    ])('CASUALTY: "%s"', (point, claims) => {
        expect(splitClaims(point)).toEqual(claims);
    });

    it.each([
        ['its own imperative', 'Keep the pilot under $50k and launch in June', ['Keep the pilot under $50k', 'launch in June']],
        ['its own subject', 'Customers want faster checkout and managers need weekly reports', ['Customers want faster checkout', 'managers need weekly reports']],
        ['its own pronoun', 'Hire two engineers and we train them in March', ['Hire two engineers', 'we train them in March']],
        ['its own auxiliary', 'Cut travel costs and headcount will stay flat', ['Cut travel costs', 'headcount will stay flat']],
        ['its own finite verb', 'Cut travel costs and customer revenue grows in June', ['Cut travel costs', 'customer revenue grows in June']],
        ['its own negation', 'Hire two engineers and not three designers', ['Hire two engineers', 'not three designers']],
        ['an unlisted verb taking an object', 'Hire two engineers and onboard them in March', ['Hire two engineers', 'onboard them in March']],
        ['only a month or number', 'Launch in June and September', ['Launch in June', 'September']],
        ['no verb in the first half', 'Faster checkout and fewer support calls', ['Faster checkout', 'fewer support calls']],
    ])('CONTROL: %s is kept as written', (_name, point, claims) => {
        expect(splitClaims(point)).toEqual(claims);
    });

    const POINT = 'Measure missed deadlines and time spent on status requests';
    // What the real model does with the fragment: it "supports" it from anything. The full claim it judges correctly.
    const rules: Rule[] = [
        { premise: /./, hypothesis: /^time spent on status requests/i, entail: 0.91 },
        { premise: /measure missed deadlines/i, hypothesis: /missed deadlines/i, entail: 0.95 },
        { premise: /time spent on status requests/i, hypothesis: /measure time spent/i, entail: 0.94 },
    ];
    it('CASUALTY: an unrelated sentence earns it nothing', async () => {
        const [r] = await computeMeaningCoverage([POINT], [seg(1, 'Status updates are scattered today.')], fakeNli(rules));
        expect(r.status).toBe('missing');
    });
    it('either half alone is partial, both halves are covered', async () => {
        expect((await one(POINT, [seg(1, 'We will measure missed deadlines.')], rules)).status).toBe('partial');
        expect((await one(POINT, [seg(1, 'We will measure time spent on status requests.')], rules)).status).toBe('partial');
        expect((await one(POINT, [seg(1, 'We will measure missed deadlines.'), seg(3, 'We will measure time spent on status requests.')], rules)).status).toBe('covered');
    });
});

describe('a party that is the OBJECT of the speaker\'s own cut-off sentence', () => {
    const POINT = 'Pilot the board with one team for two weeks';
    const rules: Rule[] = [{ premise: /pilot\W+the board with one team for two weeks/i, entail: 0.99 }, { premise: /the board (thinks|does|pilots|ran|wanted)/i, entail: 0.99 }];
    it('CASUALTY: "we will pilot. The board with one team for two weeks." is the speaker\'s own point', async () => {
        const segments = [seg(1, 'For help, third, we will pilot.'), seg(4, 'The board with one team for two weeks.')];
        const r = await one(POINT, segments, rules);
        expect(r.status).toBe('covered');
        expectAttributed(r, segments);
    });
    it.each([
        ['the board has a view', 'We will pilot.', 'The board thinks one team for two weeks is enough.'],
        ['the board acts', 'We will pilot.', 'The board does one team for two weeks.'],
        ['the board has the same verb', 'We will pilot.', 'The board pilots with one team for two weeks.'],
        ['the board acted in the past', 'We will pilot.', 'The board ran it with one team for two weeks.'],
        ['the fragment ends in the board\'s own verb', 'We will pilot.', 'The board with one team for two weeks wanted more.'],
        ['someone else is the actor', 'The engineers will pilot.', 'The board with one team for two weeks.'],
        ['it is reported', 'Jordan says we will pilot.', 'The board with one team for two weeks.'],
        ['the speaker\'s sentence has another verb', 'We will review.', 'The board with one team for two weeks.'],
        ['the speaker\'s sentence was already complete', 'We will pilot the app.', 'The board with one team for two weeks.'],
        ['the speaker said the opposite', 'We will not pilot.', 'The board with one team for two weeks.'],
    ])('CONTROL: %s: no credit, even if the model agrees', async (_name, a, b) => {
        // The model accepts the two clauses together, so only the attribution rule decides.
        expect((await one(POINT, [seg(1, a), seg(4, b)], [{ premise: /[.] The board/, entail: 0.99 }])).status).toBe('missing');
    });
    describe('when the point is worded differently, so it never names the object', () => {
        const REWORDED = 'One group will try it out for fourteen days.';
        const believed: Rule[] = [{ premise: /[.] /, entail: 0.85 }];
        it.each([
            ['we will', 'For help, third, we will pilot.'],
            ['we\'ll', 'Third, we\'ll pilot.'],
            ['we are …ing', 'We are piloting.'],
            ['we are going to', 'We are going to pilot.'],
        ])('CASUALTY: "%s pilot. The board with one team for two weeks." is still the speaker\'s own point', async (_name, a) => {
            const segments = [seg(1, a), seg(4, 'The board with one team for two weeks.')];
            const r = await one(REWORDED, segments, believed);
            expect(r.status).toBe('covered');
            expectAttributed(r, segments);
        });
        it.each([
            ['the board has a view', 'We will pilot.', 'The board thinks one team for two weeks is enough.'],
            ['the board acts', 'We will pilot.', 'The board does one team for two weeks.'],
            ['the board acted in the past', 'We will pilot.', 'The board ran it with one team for two weeks.'],
            ['the fragment ends in the board\'s own verb', 'We will pilot.', 'The board with one team for two weeks wanted more.'],
            ['someone else is the actor', 'The engineers will pilot.', 'The board with one team for two weeks.'],
            ['it is reported', 'Jordan says we will pilot.', 'The board with one team for two weeks.'],
            ['the speaker asked someone else to', 'We told Jordan to pilot.', 'The board with one team for two weeks.'],
            ['the speaker\'s sentence was already complete', 'We will pilot the app.', 'The board with one team for two weeks.'],
            ['the speaker\'s sentence has no action', 'We will be there.', 'The board with one team for two weeks.'],
            ['the speaker\'s sentence ends on a word that is not an action', 'We are ready.', 'The board with one team for two weeks.'],
            ['the speaker said the opposite', 'We will not pilot.', 'The board with one team for two weeks.'],
            ['the length is wrong', 'We will pilot.', 'The board with one team for three weeks.'],
        ])('CONTROL: %s: no credit, even if the model agrees', async (_name, a, b) => {
            expect((await one(REWORDED, [seg(1, a), seg(4, b)], believed)).status).toBe('missing');
        });
        it('CONTROL: the model must still accept the two clauses together', async () => {
            const segments = [seg(1, 'We will pilot.'), seg(4, 'The board with one team for two weeks.')];
            expect((await one(REWORDED, segments, [{ premise: /[.] /, entail: 0.69 }])).status).toBe('missing');
        });
        it('CONTROL: a point about another party is not made by an object of the speaker\'s sentence', async () => {
            const segments = [seg(1, 'We will pilot.'), seg(4, 'The board with one team for two weeks.')];
            expect((await one('Give engineers fourteen days to try it.', segments, believed)).status).toBe('missing');
        });
    });
    it('CONTROL: the board clause alone is never enough', async () => {
        expect((await one(POINT, [seg(4, 'The board with one team for two weeks.')], [{ premise: /./, entail: 0.99 }])).status).toBe('missing');
    });
});

describe('the action was said but its time detail was not', () => {
    const POINT = 'Pilot the board with one team for two weeks';
    // The real model gives the whole claim 0.001 when the duration is missing, and judges the action on its own.
    const rules: Rule[] = [
        { premise: /for two weeks/i, hypothesis: /for two weeks/i, entail: 0.98 },
        { premise: /pilot the board with one team/i, hypothesis: /pilot the board with one team\.$/i, entail: 0.97 },
    ];
    it('CASUALTY: is partial, with the sentence that said it', async () => {
        const segments = [seg(1, 'Status updates are scattered.'), seg(4, 'We will pilot the board with one team.')];
        const r = await one(POINT, segments, rules);
        expect(r.status).toBe('partial');
        expect(r.evidence).toEqual({ quote: 'We will pilot the board with one team.', timestampSec: 4 });
    });
    it('CONTROL: with the detail it is covered, not partial', async () => {
        expect((await one(POINT, [seg(4, 'We will pilot the board with one team for two weeks.')], rules)).status).toBe('covered');
    });
    it('CONTROL: a WRONG duration earns nothing', async () => {
        expect((await one(POINT, [seg(4, 'We will pilot the board with one team for five weeks.')], rules)).status).toBe('missing');
    });
    it('CONTROL: a wrong duration said right after the action earns nothing, and never joins its two neighbours', async () => {
        expect((await one(POINT, [seg(4, 'We will pilot the board with one team.'), seg(6, 'For three days.')], rules)).status).toBe('missing');
        const joined: Rule[] = [{ premise: /we will pilot[.] .*with one team/i, hypothesis: /one team[.]$/i, entail: 0.97 }];
        expect((await one(POINT, [seg(1, 'We will pilot.'), seg(3, 'It lasts for five months.'), seg(5, 'It works with one team.')], joined)).status).toBe('missing');
    });
    describe.each([0.45, 0.9])('a wrong time the model scores %s for the WHOLE claim', (entail) => {
        const believed: Rule[] = [{ premise: /pilot|starts/i, entail }];
        it.each([
            ['another number of weeks', 'We will pilot the board with one team for three weeks.'],
            ['another number of weeks in digits', 'We will pilot the board with one team for 3 weeks.'],
            ['a hyphenated duration', 'We will run a three-week pilot of the board with one team.'],
            ['another unit', 'We will pilot the board with one team for two months.'],
            ['a single week', 'We will pilot the board with one team for a week.'],
        ])('%s earns nothing', async (_name, said) => {
            expect((await one(POINT, [seg(4, said)], believed)).status).toBe('missing');
        });
        it('a wrong duration said right after the action earns nothing', async () => {
            expect((await one(POINT, [seg(4, 'We will pilot the board with one team.'), seg(6, 'For three weeks.')], believed)).status).toBe('missing');
        });
        it('a wrong date earns nothing', async () => {
            expect((await one('Our pilot starts on Monday', [seg(4, 'Our pilot starts on Friday.')], believed)).status).toBe('missing');
        });
        it('CONTROL: a distinct correct statement later still counts, at its own time', async () => {
            const segments = [seg(4, 'We will pilot the board with one team for three weeks.'), seg(9, 'We will pilot the board with one team for two weeks.')];
            const r = await one(POINT, segments, believed);
            expect(r.status).toBe(entail >= ENTAIL_THRESHOLD ? 'covered' : 'partial');
            expect(r.evidence).toEqual({ quote: segments[1].text, timestampSec: 9 });
        });
        it.each([
            ['the same duration in other units', 'We will pilot the board with one team for fourteen days.'],
            ['the same duration in working days', 'We will pilot the board with one team for ten working days.'],
            ['the right duration beside another time', 'In June we will pilot the board with one team for two weeks.'],
            ['when it was agreed', 'Three weeks ago we agreed to pilot the board with one team.'],
            ['how often the team meets', 'We will pilot the board with one team and meet twice a week.'],
            ['the right duration beside another length', 'We will pilot the board with one team for two weeks, with one hour of training.'],
            ['the right duration, then a fragment about something else', 'We will pilot the board with one team for two weeks. For one hour every morning.'],
            ['the right duration, then an unrelated time', 'We will pilot the board with one team for two weeks. In three weeks we report back.'],
        ])('CONTROL: %s is not a wrong duration', async (_name, said) => {
            expect((await one(POINT, [seg(4, said)], believed)).status).not.toBe('missing');
        });
    });
    describe('a point that names two times ("from ten days to three days")', () => {
        const FROM_TO = 'Cut onboarding from ten days to three days';
        // As the real model answers: the whole point only from both times, the bare action from any sentence about it.
        const believed: Rule[] = [
            { premise: /(ten days|10 ).*(three days|3 days)/i, entail: 0.95 },
            { premise: /onboarding/i, hypothesis: /^We will cut onboarding\.$/i, entail: 0.95 },
        ];
        const say = (...texts: string[]) => one(FROM_TO, texts.map((text, i) => seg(4 + 2 * i, text)), believed);
        it.each([
            ['in one sentence', ['We will cut onboarding from ten days to three days.']],
            ['with a short form', ['We will cut onboarding from 10 to 3 days.']],
            ['over two sentences', ['Onboarding takes ten days today.', 'We will cut it to three days.']],
        ])('is covered when both are said %s', async (_name, texts) => {
            expect((await say(...texts)).status).toBe('covered');
        });
        it.each([
            ['the new time', 'We will cut onboarding to three days.'],
            ['the old time', 'We will cut onboarding, which takes ten days.'],
        ])('CASUALTY: is partial, not missing, when only %s is said', async (_name, text) => {
            const r = await say(text);
            expect(r.status).toBe('partial');
            expect(r.evidence).toEqual({ quote: text, timestampSec: 4 });
        });
        it('one time said first does not hide the full statement later', async () => {
            const r = await say('We will cut onboarding to three days.', 'So, onboarding goes from ten days to three days.');
            expect(r.status).toBe('covered');
            expect(r.evidence?.timestampSec).toBe(6);
        });
        it.each([
            ['a wrong new time', 'We will cut onboarding from ten days to five days.'],
            ['a wrong old time', 'We will cut onboarding from eight days to three days.'],
            ['only a wrong time', 'We will cut onboarding to five days.'],
        ])('CONTROL: %s earns nothing', async (_name, text) => {
            expect((await say(text)).status).toBe('missing');
        });
        it('CONTROL: one correct time earns nothing when the model does not accept the sentence', async () => {
            expect((await one(FROM_TO, [seg(4, 'Lunch is in three days.')], [{ premise: /onboarding/i, entail: 0.95 }])).status).toBe('missing');
        });
        it('CONTROL: one correct time earns nothing from someone else\'s mouth', async () => {
            expect((await say('Competitors cut onboarding to three days.')).status).toBe('missing');
        });
    });
    describe('a time of another kind ("in June" for "two weeks") neither proves nor contradicts the claim', () => {
        const said = 'We will pilot the board with one team in June.';
        const whole = (entail: number): Rule => ({ premise: /pilot/i, hypothesis: /for two weeks/i, entail });
        const action: Rule = { premise: /pilot the board with one team/i, hypothesis: /one team\.$/i, entail: 0.97 };
        it.each([0.45, 0.9])('is partial when the action itself is entailed, whatever the whole claim scores (%s)', async (entail) => {
            const r = await one(POINT, [seg(4, said)], [whole(entail), action]);
            expect(r.status).toBe('partial');
            expect(r.evidence).toEqual({ quote: said, timestampSec: 4 });
        });
        it.each([0.45, 0.9])('is missing when the action itself is not entailed (%s)', async (entail) => {
            expect((await one(POINT, [seg(4, said)], [whole(entail)])).status).toBe('missing');
        });
        it('CONTROL: the right duration in the next clause still completes it', async () => {
            expect((await one(POINT, [seg(4, said), seg(6, 'For two weeks.')], [{ premise: /June\. For two weeks/, hypothesis: /for two weeks/i, entail: 0.9 }, action])).status).toBe('covered');
        });
    });
    it('CONTROL: a time limit is not contradicted by a shorter time', async () => {
        const rules2: Rule[] = [{ premise: /answer/i, entail: 0.9 }];
        expect((await one('Answer every ticket within two days', [seg(4, 'We will answer every ticket within one hour.')], rules2)).status).toBe('covered');
        expect((await one('Answer every ticket within two days', [seg(4, 'We will answer every ticket within five days.')], rules2)).status).toBe('missing');
        // "in two weeks" is when it happens, not a limit.
        expect((await one('Answer the survey in two weeks', [seg(4, 'We will answer the survey in one week.')], rules2)).status).toBe('missing');
    });
    it('CONTROL: shared words without the action, or someone else\'s action, earn nothing', async () => {
        expect((await one(POINT, [seg(4, 'The team likes the board.')], rules)).status).toBe('missing');
        expect((await one(POINT, [seg(4, 'Competitors pilot the board with one team.')], rules)).status).toBe('missing');
    });
    it('CONTROL: a claim that is little more than its date is not split', async () => {
        const calls: Array<[string, string]> = [];
        const [r] = await computeMeaningCoverage(['Launch in June'], [seg(1, 'We will launch.')], fakeNli([{ premise: /launch/i, hypothesis: /launch\.$/i, entail: 0.99 }], calls));
        expect(r.status).toBe('missing');
        expect(new Set(calls.map(([, h]) => h))).toEqual(new Set(['We will launch in June.']));
    });
    it('the action is asked about only when the whole claim was not found', async () => {
        const calls: Array<[string, string]> = [];
        await computeMeaningCoverage([POINT], [seg(4, 'We will pilot the board with one team for two weeks.')], fakeNli(rules, calls));
        expect(new Set(calls.map(([, h]) => h)).size).toBe(1);
    });
});

describe('a point about a board that is a thing, not a board of directors (PO 2026-12-27)', () => {
    const agree: Rule[] = [{ premise: /./, entail: 0.99 }];
    const POINT = 'A shared board assigns an owner and deadline.';
    it.each(['On the board, every task has an owner and a due date.', 'The board gives every task an owner and a deadline.'])('counts "%s"', async (said) => {
        expect(await one(POINT, [seg(2, 'We will use one shared board.'), seg(5, said)], [{ premise: /owner/, entail: 0.99 }]))
            .toMatchObject({ status: 'covered', evidence: { quote: said, timestampSec: 5 } });
    });
    it.each([
        ['the model does not agree', POINT, 'On the board, everyone can see the work.', [{ premise: /owner/, entail: 0.99 }] as Rule[]],
        ['somebody else\u2019s board', POINT, 'A competitor says the board assigns an owner and deadline.', agree],
        ['another party', POINT, 'Some companies use the board to assign an owner and deadline.', agree],
        ['the directors, for a point that never names a board', 'Travel spending falls by half.', 'The board wants travel spending to fall by half.', agree],
        ['the board acting on the speaker\u2019s own plan', 'Pilot the board with one team.', 'The board pilots with one team.', agree],
    ])('NC: no credit when it is %s', async (_name, point, said, rules) => {
        expect((await one(point, [seg(5, said)], rules)).status).toBe('missing');
    });
});

describe('taken back in the same sentence (Sam, 2026-12-27)', () => {
    const POINT = 'Pilot the board with one team for two weeks.';
    const said = 'We will pilot the board with one team for two weeks';
    const rules = (contradict: number): Rule[] => [{ premise: /\bbut\b|however/i, entail: 0.2, contradict }, { premise: /pilot the board/i, entail: 0.98 }];
    it.each([
        ['the model reads the whole sentence as the opposite', `${said}, but that is off the table.`, 0.92],
        ['a plain refusal the model does not see', `${said}, but we rejected that idea.`, 0.001],
        ['decided against it', `${said}, but we decided not to do it.`, 0.001],
        ['however', `${said}, however we dropped it.`, 0.001],
    ])('NC: no full credit: %s', async (_name, text, contradict) => {
        expect((await one(POINT, [seg(2, text)], rules(contradict))).status).not.toBe('covered');
    });
    it.each([`${said}, but the old process stays available.`, `${said}, but not in December.`, `${said}, but we will not add a second team yet.`])('CONTROL: a harmless "but" keeps the point: %s', async (text) => {
        expect((await one(POINT, [seg(2, text)], rules(0.7))).status).toBe('covered');
    });
    it('said again properly later, it counts from there', async () => {
        const again = 'In the end we will pilot the board with one team for two weeks.';
        expect(await one(POINT, [seg(2, `${said}, but we rejected that.`), seg(9, again)], rules(0.001))).toMatchObject({ status: 'covered', evidence: { quote: again, timestampSec: 9 } });
    });
});

describe('a sentence still being said needs a surer answer (Sam, 2026-12-27)', () => {
    const POINT = 'Measure time spent on status requests.';
    const rules: Rule[] = [{ premise: /how much time$/, entail: 0.83 }, { premise: /asking for status/, entail: 0.99 }];
    const check = async (text: string, live: boolean) => (await computeMeaningCoverage([POINT], [seg(3, text)], fakeNli(rules), { live }))[0].status;
    it('while recording, a cut-off sentence at 0.83 is not green; the finished one is, at once', async () => {
        expect(await check('We will track how much time', true)).not.toBe('covered');
        expect(await check('We will track how much time goes into asking for status', true)).toBe('covered');
    });
    it('CONTROL: once more words follow, and in the saved check, the usual threshold decides', async () => {
        const later = [{ premise: /finished clause/, entail: 0.83 }];
        const judge = async (text: string, live: boolean) => (await computeMeaningCoverage([POINT], [seg(3, text)], fakeNli(later), { live }))[0].status;
        expect(await judge('A finished clause. Then something else', true)).toBe('covered');
        expect(await judge('A finished clause', true)).not.toBe('covered');
        expect(await judge('A finished clause', false)).toBe('covered');
    });
});

describe('taken back in a later sentence (Sam, 2026-12-27)', () => {
    const POINT = 'Pilot the board with one team for two weeks.';
    const said = 'We will pilot the board with one team for two weeks.';
    const rules: Rule[] = [{ premise: /not pilot|in August/i, entail: 0.01, contradict: 0.99 }, { premise: /pilot the board/i, entail: 0.98 }];
    it.each(['Actually, we decided not to do it.', 'Scratch that.', 'We dropped that.', 'Actually, we will not pilot the board.', 'Never mind, we start in August.'])('NC: no credit after "%s"', async (back) => {
        expect((await one(POINT, [seg(2, `${said} ${back}`)], rules)).status).not.toBe('covered');
        expect((await one(POINT, [seg(2, said), seg(8, back)], rules)).status).not.toBe('covered');
    });
    it.each(['With the board, we will not pilot anything else.', 'Actually, everyone likes the plan.', 'No one team will do it alone.'])('CONTROL: "%s" takes nothing back', async (next) => {
        expect((await one(POINT, [seg(2, `${said} ${next}`)], rules)).status).toBe('covered');
    });
    it('said again after the correction, it counts from there', async () => {
        expect(await one(POINT, [seg(2, said), seg(6, 'Scratch that.'), seg(9, `In the end, ${said}`)], rules)).toMatchObject({ status: 'covered', evidence: { timestampSec: 9 } });
    });
    it('only a live check reports it, so the saved result keeps its shape', async () => {
        const judge = async (live: boolean) => (await computeMeaningCoverage([POINT], [seg(2, `${said} Scratch that.`)], fakeNli(rules), { live }))[0];
        expect(await judge(true)).toMatchObject({ takenBack: true });
        expect(await judge(false)).not.toHaveProperty('takenBack');
    });
});

describe('mayCrossCut: whether the audio across a live cut is worth hearing again (nightly 52581830652)', () => {
    const POINT = 'A shared board assigns an owner';
    it.each([[WEAK_THRESHOLD, true], [WEAK_THRESHOLD - 0.01, false]])('the model alone decides, at the weak threshold: %d → %s', async (entail, asked) => {
        const calls: Array<[string, string]> = [];
        const nli = fakeNli([{ premise: /^On the board\. Every task has an owner\.$/, entail }], calls);
        expect(await mayCrossCut([POINT], 'We talk a lot. It is late. On the board.', 'Every task has an owner. It is Monday. The end.', nli)).toBe(asked);
        // Always words from both sides of the cut, nearest first, at most two sentences each, never the rest of the talk.
        const all = ['On the board. Every task has an owner.', 'On the board. Every task has an owner. It is Monday.',
            'It is late. On the board. Every task has an owner.', 'It is late. On the board. Every task has an owner. It is Monday.'];
        expect(calls).toEqual((asked ? all.slice(0, 1) : all).map((text) => [text, toHypothesis(POINT)]));
    });
    it('a point whose opening is two sentences back is found', async () => {
        const nli = fakeNli([{ premise: /^On the board\. Every task has an owner\.$/, entail: 0.5 }]);
        expect(await mayCrossCut([POINT], 'On the board. Every task', 'has an owner.', nli)).toBe(true);
    });
    it('nothing to ask when there is no point or one side has no words', async () => {
        const calls: Array<[string, string]> = [];
        const nli = fakeNli([{ premise: /./, entail: 1 }], calls);
        expect(await mayCrossCut([], 'On the board.', 'Every task.', nli)).toBe(false);
        expect(await mayCrossCut([POINT], '  ', 'Every task.', nli)).toBe(false);
        expect(calls).toEqual([]);
    });
});
