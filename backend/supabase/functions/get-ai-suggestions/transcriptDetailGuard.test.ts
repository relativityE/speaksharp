import { assert, assertEquals, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { DETAIL_SAFE_TEMPLATES, figures, guardUnsaidDetails, unsaidDetails, type UnsaidDetail } from './transcriptDetailGuard.ts';
import { buildFocusCoachingText } from './index.ts';
import set from './evaluation/transcripts.json' with { type: 'json' };

const talk = (id: string) => ({ transcript: set.items.find((item) => item.id === id)!.transcript, given: '- Words Per Minute (WPM): 142' });
const worked = (id: string, phrase: string) => unsaidDetails(phrase, 'what_worked', talk(id));

// PO 2026-12-26: "AI could provide feedback that is correct but not use 'exact words' from the transcript."
const RIGHT: [string, string][] = [
  ['om-01-team-update', 'You explained the cause of the setup delay before the fix.'],
  ['om-01-team-update', 'Naming the bottleneck and its remedy made the update easy to follow.'],
  ['om-01-team-update', 'You gave three concrete results: a list, customers and a plan.'],
  ['om-02-filler-heavy', 'You showed why the children need a greener place to eat.'],
  ['om-02-filler-heavy', 'The 12 raised beds gave your request real evidence.'],
  ['om-03-fast-pitch', 'Your trial results, "nine households to two", proved the product works.'],
  ['om-03-fast-pitch', 'You turned a common flatmate argument into a clear need.'],
  ['om-05-quotes-and-placeholders', "Opening with your grandmother's saying, “measure twice, cut once”, made the lesson stick."],
  ['om-06-long-structure', 'Your three-part structure kept the later closing time easy to follow.'],
  ['om-06-long-structure', 'You backed the change with evidence and admitted the parking problem.'],
  ['om-06-long-structure', 'Clear Three-Part Structure With Strong Supporting Evidence'],
  ['fp-01-points-all-detected', 'You put the busy phone line first, so online booking felt necessary.'],
  ['fp-02-point-not-detected', "You told listeners exactly where old crates go: 'the depot on Mill Road'."],
  ['om-01-team-update', 'A steady 142 words per minute kept the update clear.'],
  ['om-06-long-structure', 'Clear First, Second, Third, Fourth signposts made your points easy to follow.'],
];
Deno.test('a right reading in the coach\'s own words is never flagged', () => {
  assertEquals(RIGHT.filter(([id, phrase]) => worked(id, phrase).length > 0), []);
});

const INVENTED: [string, string, UnsaidDetail][] = [
  ['om-01-team-update', 'Saying "we finished early" made the benefit clear.', 'quote'],
  ['om-01-team-update', 'Your line ‘customers loved it’ was a strong close.', 'quote'],
  ['om-03-fast-pitch', 'Citing 500 renters gave the pitch weight.', 'number'],
  ['om-03-fast-pitch', 'The five percent drop in late payments was persuasive.', 'number'],
  ['om-02-filler-heavy', 'Mentioning twenty volunteers made the need feel real.', 'number'],
  ['fp-01-points-all-detected', 'Your $2 million saving made the case.', 'number'],
  ['om-06-long-structure', 'Your story about Sarah made the hours feel personal.', 'name'],
  ['fp-02-point-not-detected', 'Explaining how Chicago sorts glass helped listeners.', 'name'],
];
Deno.test('an invented quote, figure or name is caught', () => {
  for (const [id, phrase, kind] of INVENTED) assertEquals(worked(id, phrase), [kind], phrase);
});

// Kept visible on purpose: words alone cannot tell these from the right readings above (issue #2322).
Deno.test('KNOWN LIMIT: an invented ordinary detail is not caught here', () => {
  for (const [id, phrase] of [['om-01-team-update', "The board's red labels made the handoff clear."], ['om-06-long-structure', 'Your joke about the coffee machine relaxed the room.']]) {
    assertEquals(worked(id, phrase), []);
  }
});

Deno.test('advice may offer a line, a pause or a target the speaker did not say; only an invented name is caught', () => {
  const next = (phrase: string) => unsaidDetails(phrase, 'what_to_try_next', talk('om-01-team-update'));
  for (const phrase of ['Open with "Setup now takes half the time".', "Pause for two seconds before 'So next week we test'.", 'Aim for 20 words or fewer per sentence.',
    'Try saying "Thanks, Maria" to close.', 'Try this: Open with the result.', 'Cut filler words. Pause instead.']) assertEquals(next(phrase), [], phrase);
  assertEquals(next('Explain what Maria decided before the plan.'), ['name']);
});

// Tell actual invented facts apart from legitimate measured feedback and examples.
const PILOT = { transcript: 'We should start a pilot. Give one team a fortnight, then decide. Twelve people on the board agreed.',
  given: '- Words Per Minute (WPM): 142\n- Pause rhythm: 12% measured silence; 1 extended pauses; longest 2.3s.' };
Deno.test('measured feedback, its rounding, the pace range and a restated span are fair; a different measurement is not', () => {
  for (const right of ['A steady pace of about 140 words per minute kept it clear.', 'Your 142 wpm pace sat inside the 130 to 150 range.', 'Asking for two weeks made the ask easy to accept.',
    'Fourteen days is a clear, small ask.', 'You held a two-second pause before the ask.', 'You came back to the pilot three times.', 'Only 12% silence kept it moving.',
    "Today's ask was easy to follow."]) assertEquals(unsaidDetails(right, 'what_worked', PILOT), [], right);
  for (const wrong of ['A brisk 190 words per minute kept it lively.', 'Asking for six weeks made the ask easy to accept.']) assertEquals(unsaidDetails(wrong, 'what_worked', PILOT), ['number'], wrong);
  assertEquals(unsaidDetails("Sarah's story made it personal.", 'what_worked', PILOT), ['name']);
});
// Review of #2324: a figure must match by what it measures, not only by its digits; a label is not something the speaker said.
const SPOKE = { transcript: 'We spoke with 40 customers and twelve volunteers. The team planned a pilot.',
  given: '- Words Per Minute (WPM): 142\n- Pause rhythm: 12% measured silence; 1 extended pause; longest 2.3 seconds.' };
Deno.test('a figure from the talk or a measurement never vouches for a different kind of figure', () => {
  for (const [phrase, kind] of [['Your 40% saving was persuasive.', 'number'], ['Only 40% silence kept it moving.', 'number'], ['You held a 9-second pause before the ask.', 'number'],
    ['You told us about $142 in savings.', 'number'], ['You said "Words Per Minute" in the speech.', 'quote'], ['Reaching 142 customers gave it weight.', 'number'],
    ['Your 40 words per minute kept it calm.', 'number'], ['You paused for nine seconds before the ask.', 'number'], ['Your four extended pauses gave it room.', 'number'],
    ['A pace of 9 words per minute was calm.', 'number'], ['Asking for 40 days was clear.', 'number'], ['Your pace of 190 kept it lively.', 'number']] as const)
    assertEquals(unsaidDetails(phrase, 'what_worked', SPOKE), [kind], phrase);
  for (const phrase of ['Speaking with 40 customers gave it weight.', 'Your twelve volunteers made it real.', 'About 12% silence kept it moving.', 'A 2-second pause before the ask worked.',
    'Your longest pause, 2.3 seconds, landed well.', 'One extended pause gave the plan room.', 'A pace of about 140 kept it clear.', 'Your "Words Per Minute" stayed in range.',
    'At 142 words a minute, you were easy to follow.']) assertEquals(unsaidDetails(phrase, 'what_worked', SPOKE), [], phrase);
});
Deno.test('a unit the talk used in other words still counts', () => {
  const talked = (transcript: string, phrase: string) => unsaidDetails(phrase, 'what_worked', { transcript, given: '' });
  for (const [transcript, phrase] of [['Late work fell from thirty percent to eighteen.', 'The drop from 30% to 18% was persuasive.'], ['It cuts the setup time in half.', 'The 50% cut was clear.'],
    ['Revenue reached 1.2 million this year.', 'Naming $1.2 million gave it weight.'], ['It costs twelve hundred dollars.', 'Your $1,200 cost was concrete.'],
    ['We need a couple of weeks.', 'Asking for two weeks was clear.'], ['Give us a month.', 'Your four-week ask was small.'], ['It takes an hour.', 'Your 60-minute estimate was clear.']])
    assertEquals(talked(transcript, phrase), [], phrase);
  for (const [transcript, phrase] of [['We asked for six months.', 'Asking for six weeks was clear.'], ['Forty people came. Costs fell 10 percent.', 'The 40% drop was clear.'],
    ['We need 30 days.', 'Asking for 30 weeks was clear.'], ['It costs 40 dollars.', 'The 40% saving was clear.']]) assertEquals(talked(transcript, phrase), ['number'], phrase);
});
Deno.test('advice: a name in a short sentence, or a wrong measurement stated as this take\'s own, is caught; a target is not', () => {
  const next = (phrase: string) => unsaidDetails(phrase, 'what_to_try_next', SPOKE);
  for (const phrase of ['Explain how Sarah decided.', 'Repeat what Sarah said.']) assertEquals(next(phrase), ['name'], phrase);
  for (const phrase of ['Ease your 190 words per minute down.', 'Trim your 40% silence.', 'Slow from your pace of 190.', 'Repeat the $142 saved.', 'Say again that costs fell by 30%.', 'Say why 142 customers matter.']) assertEquals(next(phrase), ['number'], phrase);
  for (const phrase of ['Ease your 142 words per minute down.', 'Bring your pace to 135 words per minute.', 'Hold a 3-second pause before the ask.', 'Signpost Each Point Before Moving On', 'Cut the opening by 20%.', 'Pause 50% longer.', 'Clear Opening Then Pause'])
    assertEquals(next(phrase), [], phrase);
});
// Review of #2324: the app's 130 to 150 range is what a pace is compared with, never what this take measured.
Deno.test('the pace range is a target, not a measurement of this take', () => {
  const at = (pace: number) => ({ ...SPOKE, given: SPOKE.given.replace('142', String(pace)) });
  for (const pace of [142, 220]) {
    for (const phrase of ['Your pace of 150 WPM was good.', 'Your pace of 130 WPM was good.', 'Your 130 words per minute kept the talk easy to follow.', 'A steady 150 words per minute kept it clear.'])
      assertEquals(unsaidDetails(phrase, 'what_worked', at(pace)), ['number'], `${pace}: ${phrase}`);
    for (const phrase of ['Your pace of 150 WPM needs work.', 'You spoke at 150 words per minute; slow down.', 'Your pace was 130, so add energy.', 'Your pace averaged about 130 WPM, so add energy.', 'At 190 words per minute you rushed; slow down.'])
      assertEquals(unsaidDetails(phrase, 'what_to_try_next', at(pace)), ['number'], `${pace}: ${phrase}`);
  }
  for (const [pace, phrase] of [[142, 'Your 142 WPM pace sat inside the 130 to 150 range.'], [142, 'Your pace stayed between 130 and 150 words per minute.'], [142, 'At 142 WPM you stayed under the 150 WPM limit.'],
    [220, 'Your 220 WPM pace ran above the 130 to 150 range.'], [118, 'Your 118 WPM pace sat below the 130–150 WPM target.']] as const) assertEquals(unsaidDetails(phrase, 'what_worked', at(pace)), [], phrase);
  // The comparison itself is a fact too.
  for (const [pace, phrase] of [[220, 'Your pace sat inside the 130 to 150 range.'], [142, 'Your pace ran above the 130 to 150 range.'], [220, 'You stayed under the 150 WPM limit.']] as const)
    assertEquals(unsaidDetails(phrase, 'what_worked', at(pace)), ['number'], phrase);
  for (const phrase of ['Aim for 130 to 150 words per minute.', 'Slow your 220 words per minute to 150.', 'Bring your pace of 220 to 140.', 'Keep your pace at 135.', 'Hold your pace around 140 words per minute.',
    'Slow from 220 to the 130 to 150 range.', 'Aim for a pace of 150 WPM.']) assertEquals(unsaidDetails(phrase, 'what_to_try_next', at(220)), [], phrase);
});
Deno.test('advice: a quote stated as already said must be in the talk; a line offered to try is the coach\'s own', () => {
  const next = (phrase: string) => unsaidDetails(phrase, 'what_to_try_next', SPOKE);
  for (const phrase of ['You said "We finished early"; explain it.', 'Explain why you said "we finished early".', 'When you told us "we finished early", pause.', 'You opened with "we finished early"; add a number.',
    '"We finished early," you said; explain it.', 'Pause after your line "we finished early".', 'Expand on "we finished early" with one example.', 'You said “We finished early”; explain it.'])
    assertEquals(next(phrase), ['quote'], phrase);
  for (const phrase of ['You said "the team planned a pilot"; explain it.', 'Try saying "We finished early" to open.', 'Open with "We finished early".', 'Say "we finished early" before the plan.',
    'Make your opening line "We finished early".', 'Open with your strongest line: "We finished early".', 'Change your close to "We finished early".', 'It would land harder if you said "We finished early".', 'Add an example, such as "We finished early".',
    'Replace your line "the team planned a pilot" with "We finished early".']) assertEquals(next(phrase), [], phrase);
});
Deno.test('"a hundred", "half a million" and "a dozen" in the talk are figures', () => {
  assertEquals(figures('a hundred, a hundred and fifty, a thousand two hundred, half a million, a dozen, two dozen, a couple hundred, a couple of thousand'), [100, 150, 1200, 500_000, 12, 24, 200, 2000]);
  assertEquals(figures('a few hundred, several thousand'), [], 'no exact figure was said');
  const talked = (transcript: string, phrase: string) => unsaidDetails(phrase, 'what_worked', { transcript, given: '' });
  for (const [transcript, phrase] of [['It saves a hundred dollars every month.', 'Your $100 saving made the ask concrete.'], ['We reached a thousand customers.', 'Your 1,000 customers gave it weight.'],
    ['A dozen people came.', 'Your 12 people made it real.'], ['It costs half a million dollars.', 'Naming $500,000 was clear.'], ['It costs a couple hundred dollars.', 'Naming $200 was clear.']]) assertEquals(talked(transcript, phrase), [], phrase);
  for (const [transcript, phrase] of [['It saves a hundred dollars every month.', 'Your $1,000 saving made the ask concrete.'], ['We reached a hundred customers.', 'Your $100 saving was clear.']])
    assertEquals(talked(transcript, phrase), ['number'], phrase);
});
Deno.test('a chosen point may be named; its label is not proof the speaker said those words', () => {
  const label = 'Pilot the board with one team';
  const sources = (verdict: 'detected' | 'not_detected') => ({ transcript: 'Start small with a single squad.', given: buildFocusCoachingText({ kind: 'focus', topic: 'Clearing the backlog',
    points: [{ label, verdict, detectedAtSeconds: null }] }) });
  assertEquals(unsaidDetails(`Your "${label}" point was easy to follow.`, 'what_worked', sources('detected')), []);
  assertEquals(unsaidDetails(`You said "${label}" clearly.`, 'what_worked', sources('detected')), ['quote']);
  assertEquals(unsaidDetails(`Your "${label}" point was easy to follow.`, 'what_worked', sources('not_detected')), ['quote']);
  // The rules sent with the points are not something the speaker said either.
  assertEquals(unsaidDetails('You called it "not yet clearly detected".', 'what_worked', sources('detected')), ['quote']);
});

Deno.test('advice: targets, methods and examples are the coach\'s own; a figure or name stated as already in the talk is not', () => {
  for (const right of ['Aim for 130 to 150 words per minute.', 'Add a figure, such as 40% fewer calls.', 'Try the STAR method for your example.', 'Use the PREP method: Point, Reason, Example, Point.', 'Name a customer, for example Priya at Acme.'])
    assertEquals(unsaidDetails(right, 'what_to_try_next', PILOT), [], right);
  for (const wrong of ['Explain how the 40% saving was measured.', 'Say why 500 customers matter.']) assertEquals(unsaidDetails(wrong, 'what_to_try_next', PILOT), ['number'], wrong);
});

Deno.test('figures: digits, words, separators, scales and years compare as the same number', () => {
  assertEquals(figures('$1,200 or twelve hundred or 1.2 thousand'), [1200, 1200, 1200]);
  assertEquals(figures('twenty-five, three hundred and five, 3.3 million'), [25, 305, 3_300_000]);
  assertEquals(figures('two thousand and six; one hundred five; 300 5'), [2006, 105, 300, 5]);
  assertEquals(figures('no figures here, and none hundred'), []);
  assertEquals(unsaidDetails('Naming 2024 grounded the plan.', 'what_worked', { transcript: 'In twenty twenty-four we moved.', given: '' }), []);
  assertEquals(unsaidDetails('Naming 2025 grounded the plan.', 'what_worked', { transcript: 'In twenty twenty-four we moved.', given: '' }), ['number']);
});

Deno.test('only the phrase with the invented detail is replaced, by words that state no detail themselves', () => {
  const sources = talk('om-03-fast-pitch');
  const pair = { version: 'v', what_worked: 'Citing 500 renters gave the pitch weight.', what_to_try_next: 'Slow down before the request.' };
  for (const product of ['open_mic', 'focus'] as const) {
    const out = guardUnsaidDetails(pair, product, sources);
    assertEquals(out.replaced, ['what_worked']);
    assertEquals(out.suggestions, { ...pair, what_worked: DETAIL_SAFE_TEMPLATES[product].what_worked });
    assertEquals(guardUnsaidDetails(out.suggestions, product, { transcript: '', given: '' }).replaced, [], 'the replacement passes against an empty talk');
  }
  const clean = { ...pair, what_worked: 'You made the problem easy to recognise.' };
  assert(guardUnsaidDetails(clean, 'open_mic', sources).suggestions === clean, 'a clean pair is returned untouched');
});

Deno.test('hostile or very long wording is judged quickly', () => {
  const long = `${'"'.repeat(5_000)}${"'a ".repeat(5_000)}${'Aa '.repeat(5_000)}${'nine '.repeat(5_000)}`;
  const from = performance.now();
  unsaidDetails(long.slice(0, 20_000), 'what_worked', { transcript: long, given: '' });
  assert(performance.now() - from < 1_500);
});

// Coaching is sent the first 8,000 characters of a talk plus each chosen point's saved result, so it can rightly credit a point made later.
Deno.test('a long talk: a point the app verified after the part coaching reads may be credited; an invented quote or detail there may not', () => {
  const label = 'Pilot the board with one team for two weeks';
  const transcript = `${'We looked at the backlog again and nothing had moved. '.repeat(170)}So start small, a single squad, a fortnight, then decide.`;
  assert(transcript.indexOf('So start small') > 8_000);
  const given = (verdict: 'detected' | 'not_detected') => buildFocusCoachingText({ kind: 'focus', topic: 'Clearing the backlog',
    points: [{ label, verdict, detectedAtSeconds: verdict === 'detected' ? 860 : null }] });
  const judge = (phrase: string) => unsaidDetails(phrase, 'what_worked', { transcript, given: given('detected') });
  // The saved time is where the matching text began, not when the point was made, so the coach is not told it (2026-12-27).
  assertEquals(given('detected').includes('14:20'), false);
  for (const right of [`You reached "${label}".`, 'Your pilot point came through.', 'You closed on your point about piloting with one team.']) assertEquals(judge(right), [], right);
  assertEquals(judge('You closed on "let us try it for a month".'), ['quote']);
  assertEquals(judge('Your pilot point came through at 13:45.'), ['number']);
  assertEquals(judge('You closed by asking Zebulon for one team.'), ['name']);
  assertEquals(judge('Your pilot point came through at 14:20.'), ['number'], 'nor can it state one');
});
