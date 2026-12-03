import { assertEquals, assertNotEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  classifyOmission, FOCUS_SAFE_TEMPLATES, guardFocusOmission, isServableOmissionForm, type FocusGuardPoint,
} from './focusOmissionGuard.ts';

// The live J3.b classifier's own corpus labels (tests/unit/rwtCoachingConsistency1258.test.ts).
const LABELS = ['Money-back guarantee', 'Launch date', 'Pricing tiers'];
const POINTS: FocusGuardPoint[] = [
  { label: 'Money-back guarantee', verdict: 'detected' },
  { label: 'Launch date', verdict: 'detected' },
  { label: 'Pricing tiers', verdict: 'not_detected' },
];
const WELL = 'Clear opening with a steady pace.';

Deno.test('every omission phrase family the live classifier FAILs is flagged, with the same form', () => {
  const pastClaims = ['You missed the money-back guarantee.', 'The launch date was not mentioned.', "You didn't cover the pricing tiers.",
    'You left it out at the end.', 'You forgot the guarantee.', 'The guarantee went unmentioned.', 'You skipped your strongest point.',
    'You never mentioned the guarantee.', 'The launch date was never covered.', "You haven't mentioned the launch date.",
    'The pricing tiers have not been covered.', 'The guarantee has never been addressed.', 'You skipped every point.',
    'You omitted the pricing tiers.', 'The launch date was overlooked.', 'You did not get to the pricing tiers.'];
  for (const next of pastClaims) assertEquals({ next, form: classifyOmission(next, LABELS) }, { next, form: 'past_claim' });
  // PO 2026-12-01 (#2035, speaker-claim rule): forward-looking advice is not a claim about what the speaker did.
  assertEquals(classifyOmission("Don't skip the guarantee next time.", LABELS), 'none');
  assertEquals(classifyOmission('Never forget the launch date.', LABELS), 'none');
  assertEquals(classifyOmission('The pricing tiers are still missing.', LABELS), 'present_point');
  assertEquals(classifyOmission('The missing guarantee needs a mention.', LABELS), 'present_point');
  for (const form of ['past_claim', 'implied_point', 'present_point', 'ambiguous', 'unknown_point'] as const) {
    assertEquals(isServableOmissionForm(form), false, form);
  }
});

Deno.test('a negated speaker claim is ambiguous (a HOLD in the live row) and not servable; a present-tense speaker claim is a claim', () => {
  assertEquals(classifyOmission('No chosen point was overlooked.', LABELS), 'ambiguous');
  assertEquals(classifyOmission('You are missing one of your chosen points.', LABELS), 'past_claim');
  for (const form of ['ambiguous', 'past_claim'] as const) assertEquals(isServableOmissionForm(form), false, form);
});

Deno.test('allowed phrasings pass: clarity, prominence, placement, signposting, pace, and omission words not about a point', () => {
  for (const next of ['Make point 2 clearer by naming it before you explain it.', 'Signpost your third point earlier.',
    'Name the guarantee early so it is unmistakable.', 'Pause before the launch date so it lands.',
    'Move the pricing tiers earlier and give them their own pause.', 'Slow down between the launch date and the pricing tiers.',
    'Skip the filler words between points.', 'Avoid skipping transitions.']) {
    assertEquals({ next, servable: isServableOmissionForm(classifyOmission(next, LABELS)) }, { next, servable: true });
  }
});

Deno.test('an omission claim is replaced in its own field only; the other phrase is kept exactly', () => {
  const next = 'Make the pricing tiers clearer with a signpost.';
  const guarded = guardFocusOmission({ version: 'gemini_coaching_focus_v1', what_worked: 'You skipped the pricing tiers but the opening was clear.', what_to_try_next: next }, POINTS);
  assertEquals(guarded.replaced, ['what_worked']);
  assertEquals(guarded.forms, { what_worked: 'past_claim', what_to_try_next: 'none' });
  assertEquals(guarded.suggestions.what_to_try_next, next);
  assertEquals(guarded.suggestions.version, 'gemini_coaching_focus_v1');
  assertEquals(guarded.suggestions.what_worked, 'Your point "Money-back guarantee" came through clearly enough to be detected.');
  assertEquals(isServableOmissionForm(classifyOmission(`${guarded.suggestions.what_worked}. ${guarded.suggestions.what_to_try_next}`, LABELS)), true);
});

Deno.test('the live J3.b failure shape: a past-tense omission claim in "what to try next" names the open point instead', () => {
  const guarded = guardFocusOmission({ what_worked: WELL, what_to_try_next: 'You never got to the pricing tiers; open with them.' }, POINTS);
  assertEquals(guarded.replaced, ['what_to_try_next']);
  assertEquals(guarded.suggestions.what_worked, WELL);
  assertEquals(guarded.suggestions.what_to_try_next, 'Signpost "Pricing tiers" clearly as you reach it.');
  assertEquals(classifyOmission(guarded.suggestions.what_to_try_next, LABELS), 'none');
});

Deno.test('a clean pair is returned unchanged (same object, nothing replaced)', () => {
  const pair = { what_worked: WELL, what_to_try_next: 'Signpost the pricing tiers earlier.' };
  const guarded = guardFocusOmission(pair, POINTS);
  assertEquals(guarded.replaced, []);
  assertEquals(guarded.suggestions === pair, true);
});

Deno.test('a label with omission wording, sentence punctuation or excess length never enters a replacement', () => {
  for (const label of ['You skipped the refund window', 'Missing parts. Then the fix', 'x'.repeat(61)]) {
    const points: FocusGuardPoint[] = [{ label, verdict: 'detected' }, { label, verdict: 'not_detected' }];
    const guarded = guardFocusOmission({ what_worked: 'You forgot nothing important here and skipped it.', what_to_try_next: 'You missed it.' }, points);
    assertEquals(guarded.replaced, ['what_worked', 'what_to_try_next']);
    assertEquals(guarded.suggestions, { what_worked: FOCUS_SAFE_TEMPLATES.what_worked, what_to_try_next: FOCUS_SAFE_TEMPLATES.what_to_try_next });
  }
});

Deno.test('the label-free templates are themselves servable, distinct and within the soft length target band', () => {
  for (const labels of [LABELS, ['Mission statement'], []]) {
    for (const text of Object.values(FOCUS_SAFE_TEMPLATES)) assertEquals(isServableOmissionForm(classifyOmission(text, labels)), true, text);
  }
  assertNotEquals(FOCUS_SAFE_TEMPLATES.what_worked, FOCUS_SAFE_TEMPLATES.what_to_try_next);
  for (const text of Object.values(FOCUS_SAFE_TEMPLATES)) {
    const words = text.trim().split(/\s+/).length;
    assertEquals(words >= 8 && words <= 10, true, text);
  }
});

Deno.test('Nat F1: a PARTLY made point is never offered as "came through clearly" — the guard uses a fully detected point or the template', () => {
  const partialOnly: FocusGuardPoint[] = [{ label: 'Pricing tiers', verdict: 'partial' }, { label: 'Launch date', verdict: 'not_detected' }];
  const guarded = guardFocusOmission({ what_worked: 'You skipped the launch date but the opening was clear.', what_to_try_next: 'Signpost the pricing tiers.' }, partialOnly);
  assertEquals(guarded.replaced, ['what_worked']);
  assertEquals(guarded.suggestions.what_worked, FOCUS_SAFE_TEMPLATES.what_worked);
  // CONTROL: with a fully detected point present, that point is the one named.
  const withDetected: FocusGuardPoint[] = [...partialOnly, { label: 'Refund window', verdict: 'detected' }];
  const named = guardFocusOmission({ what_worked: 'You skipped the launch date but the opening was clear.', what_to_try_next: 'Signpost the pricing tiers.' }, withDetected);
  assertEquals(named.suggestions.what_worked, 'Your point "Refund window" came through clearly enough to be detected.');
});

// ── PO 2026-12-01 (#2035): ONE rule — block only claims about what the speaker did (live J3.b run 46544653921) ─────────────
const J3B_METRIC_LABELS = ['Updates get lost across scattered tools.', 'A shared board assigns an owner and deadline.',
  'Pilot the board with one team for two weeks.', 'Measure missed deadlines and time spent on status requests.'];
const J3B_METRIC_POINTS: FocusGuardPoint[] = J3B_METRIC_LABELS.map((label, i) => ({ label, verdict: i === 3 ? 'not_detected' : 'detected' }));

Deno.test('MUST PASS: advice and metric phrasing in any spelling, including both real J3.b advice wordings', () => {
  for (const next of ['Next time, name the missed-deadline measures.', 'Next time, measure missed deadlines.', 'Count missed deadlines for two weeks.',
    'Next time, state the two-week pilot duration and name the missed-deadline measures.', 'Report the skipped-handoff count each Friday.',
    'Track overlooked-request totals weekly.', 'Name the cost of missed deadlines before the close.', "Don't skip the pilot next time.",
    // Review of #2035 at 02a57415 (Codex): a metric modifier before a later point reference is not an omission verb's object.
    'Next time, measure missed deadlines for each point.', 'Count skipped handoffs at every point in the pilot.',
    // Review of #2035 at 578d9335: adverbs in a coordinated positive claim stay advice.
    'You opened strongly and clearly named the missed-deadline measures.', 'You paused well and then measured missed deadlines.',
    'You opened strongly, and the team should count missed deadlines.', 'You named the pilot, and clearly stated the missed-deadline measures.',
    'You named the pilot clearly, but the intro was skipped.',
    'The family story was strong; next time, report the weekly totals.', 'The opening was mentioned briefly but was skipped later.']) {
    const guarded = guardFocusOmission({ what_worked: WELL, what_to_try_next: next }, J3B_METRIC_POINTS);
    assertEquals({ next, replaced: guarded.replaced, kept: guarded.suggestions.what_to_try_next }, { next, replaced: [], kept: next });
  }
});

Deno.test('MUST BLOCK: claims about what the speaker did — active, coordinated, fragment, passive about a point, point as object', () => {
  for (const next of ['You missed the measurement point.', 'You missed the two-week pilot.', 'You missed-deadlines in this take.',
    'The speaker missed-deadlines.', 'Missed-deadlines.', 'You skipped-steps.', 'You missed the pilot, so name the missed-deadline measures.',
    'The pilot was skipped; name the missed-deadline measures.', 'The missed-deadline measures were skipped.',
    'Missed the pilot entirely, so name the missed-deadline measures.', 'You opened strongly and omitted the pilot.',
    'Good opening, but skipped the pilot.', 'The section you focused on missed two of your chosen points.', 'You are missing the pilot.',
    // Review of #2035 at 02a57415: every passive in the clause is judged, not only the first.
    'The board was covered, but the pilot was never mentioned.', 'The opening was covered, but the pilot was skipped.',
    'You skipped your strongest point.', 'You skipped point 2.',
    // Review of #2035 at 9d8f46e0 (Codex): every omission predicate after a coordinated speaker subject, and a long passive subject.
    'You opened strongly and left out the pilot.', "You opened strongly and didn't mention the pilot.",
    'You opened strongly and never covered the pilot.', 'The pilot in the second half of your talk was skipped.',
    // Review of #2035 at 15135a47: the same subjects in coordinated claims; a coordinated noun inside a passive subject.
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
  ]) {
    const guarded = guardFocusOmission({ what_worked: WELL, what_to_try_next: next }, J3B_METRIC_POINTS);
    assertEquals({ next, replaced: guarded.replaced }, { next, replaced: ['what_to_try_next'] });
  }
});

Deno.test('ACCEPTED GAP (PO 2026-12-01): indirect phrasings with no speaker subject are served, not rewritten', () => {
  const points: FocusGuardPoint[] = [{ label: 'Discuss omitted examples', verdict: 'not_detected' }, { label: 'Launch date', verdict: 'detected' }];
  for (const next of ['The omitted-example concerned your launch date.', 'The timeline was not part of this take.']) {
    assertEquals({ next, replaced: guardFocusOmission({ what_worked: WELL, what_to_try_next: next }, points).replaced }, { next, replaced: [] });
  }
});

Deno.test('MUST BLOCK: adverb normalization never drops a chosen point name; auxiliaries in coordinated claims (review of #2035 at 06d05a9a)', () => {
  for (const [next, label] of [['Polly was never mentioned.', 'Polly'], ['The elderly were never mentioned.', 'Elderly'],
    ['The Calendly demo was skipped.', 'Use Calendly'], ['You opened strongly but have omitted the launch date.', 'Launch date'],
    ['You opened strongly and had skipped the launch date.', 'Launch date'],
    // Review of #2035 at 9ff518ba: the whole "… is missing" subject is checked for the named point.
    ['The launch date in the introduction is missing.', 'Launch date'],
    // Review of #2035 at 32acea5c: a coordinated passive predicate that shares the auxiliary and subject.
    ['The launch date was covered in the opening and skipped in the summary.', 'Launch date'],
    ['The launch date was covered in the opening but never mentioned again.', 'Launch date'],
    // Review of #2035 at 28f9b16a: every coordinated predicate sharing the auxiliary is judged.
    ['The launch date was mentioned and covered and skipped in the summary.', 'Launch date'],
    // Review of #2035 at 82661cea: fragments take the same full negative predicates as speaker claims.
    ['Did not mention the launch date.', 'Launch date'], ["Didn't have time to cover the launch date.", 'Launch date'],
    // Review of #2035 at 8b867a6a: a coordinated predicate right before the next passive is still judged.
    ['The launch date was covered and skipped, but the opening was mentioned.', 'Launch date'],
    // Review of #2035 at d12077f2: temporal modifiers before a shared-auxiliary predicate.
    ['The launch date was covered and later skipped in the summary.', 'Launch date'],
    // Review of #2035 at 47a9cc31: "yet" as a conjunction is kept.
    ['The launch date was mentioned yet skipped in the summary.', 'Launch date'], ['The launch date was covered, yet was skipped in the summary.', 'Launch date']] as const) {
    const points: FocusGuardPoint[] = [{ label, verdict: 'detected' }, { label: 'Pricing tiers', verdict: 'not_detected' }];
    const guarded = guardFocusOmission({ what_worked: WELL, what_to_try_next: next }, points);
    assertEquals({ next, replaced: guarded.replaced }, { next, replaced: ['what_to_try_next'] });
  }
  const served = guardFocusOmission({ what_worked: WELL, what_to_try_next: 'Next time, pace the Calendly demo slowly.' },
    [{ label: 'Use Calendly', verdict: 'detected' }, { label: 'Pricing tiers', verdict: 'not_detected' }]);
  assertEquals(served.replaced, []);
});

Deno.test('MUST BLOCK: a chosen label containing an adverb never stops predicate parsing (review of #2035 at d12077f2)', () => {
  const points: FocusGuardPoint[] = [{ label: 'Launch date', verdict: 'detected' }, { label: 'Clearly state the benefits', verdict: 'not_detected' }];
  assertEquals(guardFocusOmission({ what_worked: WELL, what_to_try_next: 'The launch date was clearly skipped.' }, points).replaced, ['what_to_try_next']);
  assertEquals(guardFocusOmission({ what_worked: WELL, what_to_try_next: 'Next time, clearly state the benefits before the launch date.' }, points).replaced, []);
});
