"use strict";
/**
 * PO 2026-12-27: a received coaching response passes, and its quality is reviewed over time. The journeys therefore record what a check found
 * on a PASS row (rwtCoachingConsistency.ts passOnResponse), and that private receipt is not kept. These are the fixed codes for those findings,
 * for J1.a, J1.b, J3.a and J3.b, so that the kept result still names them. Evidence only: never read by a verdict, never copied text. A
 * finding that no list holds is published as `code-unlisted`, so one is never lost without a trace. The two rows that compare one take's
 * coaching with another's also say when they compared and found no repeat, so that is never confused with having nothing to compare.
 */
const { JUDGE_HOLDS } = require('./row-causes.cjs');
/** Both journeys' own words for "recorded, not a result"; only a PASS row that says so carries a finding. */
const MARK = 'for the quality review, not a result: ';
const UNLISTED = 'code-unlisted', MAX = 8;
const OPEN_MIC = new Set(['open-mic-first-session']), FOCUS = new Set(['focus-points-session', 'focus-points-partial']);
const DETAILS = Object.freeze(['quote', 'number', 'name']), PHRASES = Object.freeze([['inventedWell', 'well'], ['inventedNext', 'next']]);
const INVENTED = Object.freeze(new Set([...PHRASES.flatMap(([, p]) => DETAILS.map((d) => `${p}:${d}`)), 'saved_inputs_unavailable', 'no_phrases']));
/** The kinds of unsaid detail per phrase, or why the check could not be made (rwtCoachingJudge.ts inventedDetailVerdict). */
const invented = (e) => (typeof e.reason === 'string' ? [e.reason]
    : PHRASES.flatMap(([field, p]) => (typeof e[field] === 'string' && e[field] !== 'none' ? e[field].split(',').slice(0, 4).map((d) => `${p}:${d}`) : [])));
/** rwtJ1aReviewChecks.ts nextStepRuleVerdict; its PASS reason is no finding. */
const NEXT_STEP = Object.freeze(['no-next-step', 'filler-next-step', 'speed-up-for-fast-take', 'slow-down-for-slow-take', 'pace-change-for-in-band-take', 'action-not-pace-scored', 'nothing-checked']);
const nextStep = (e) => (typeof e.nextStepRule === 'string' && e.nextStepRule !== 'next-step-consistent' ? [e.nextStepRule] : []);
/** Whole sentences of a check that records no reason of its own (rwtCoachingConsistency.ts and its callers), never a part of one. */
const SAME = Object.freeze({ 'both headings show the same phrase': 'same-phrase-twice' });
const FILLERS = Object.freeze({ 'the advice is to cut fillers, but the saved take has none': 'filler-advice-without-fillers', 'the saved filler count is unreadable': 'filler-count-unread' });
const DIFFERS = Object.freeze({ 'two takes with different saved evidence received the identical coaching pair': 'identical-coaching',
    'the two takes\' saved evidence did not differ, so identical advice proves nothing': 'saved-evidence-did-not-differ' });
const OPEN_POINT = Object.freeze({ 'the rail evidence is missing or does not match the set, so open points are unknown': 'rail-evidence-missing',
    'a point\'s final status is unreadable or not yet settled, so open points are unknown': 'rail-status-unsettled',
    'the rail\'s final statuses were not supplied': 'rail-statuses-not-supplied',
    'the advice names no open point by its words; the human check decides': 'names-no-open-point' });
const sentence = (map) => (_, found) => (Object.hasOwn(map, found) ? [map[found]] : []);
/** rwtCoachingConsistency.ts OmissionForm: the forms that FAIL or HOLD. */
const OMISSION = Object.freeze(['past_claim', 'implied_point', 'present_point', 'ambiguous', 'unknown_point']);
const NO_REPEAT = 'compared-no-repeat';
/** J1.b's own comparison (rwtRetentionSuccession.ts paceChangeVerdict): it reaches either reason only with both takes' saved pairs. */
const repeated = (e) => (e.scripted === 'pairs-identical' ? ['identical-coaching'] : e.scripted === 'pace-change-proven' ? [NO_REPEAT] : []);
/** `clean` reads a PASS row that records no finding; only the comparing rows have one. */
const row = (suites, step, id, read, vocabulary, clean = () => []) => Object.freeze({ suites, step, id, read, clean, vocabulary: vocabulary instanceof Set ? vocabulary : new Set(vocabulary) });
const ROWS = Object.freeze([
    row(OPEN_MIC, 'coaching phrases distinct', 'coaching-distinct', sentence(SAME), Object.values(SAME)),
    row(OPEN_MIC, 'coaching consistent with saved fillers', 'coaching-filler-consistent', (e, found) => [...sentence(FILLERS)(e, found), ...nextStep(e)], [...Object.values(FILLERS), ...NEXT_STEP]),
    row(OPEN_MIC, 'coaching invents no name or number', 'coaching-invents-nothing', invented, INVENTED),
    row(OPEN_MIC, 'coaching differs between takes', 'coaching-differs-between-takes', (e) => [...repeated(e), ...nextStep(e)], ['identical-coaching', NO_REPEAT, ...NEXT_STEP], repeated),
    row(OPEN_MIC, 'repeat coaching invents no name or number', 'repeat-coaching-invents-nothing', invented, INVENTED),
    row(FOCUS, 'Focus coaching distinct', 'focus-coaching-distinct', sentence(SAME), Object.values(SAME)),
    row(FOCUS, 'Focus coaching makes no omission claim', 'focus-coaching-makes-no-omission-claim', (e) => [e.form], OMISSION),
    row(FOCUS, 'Focus coaching invents no name or number', 'focus-coaching-invents-nothing', invented, INVENTED),
    row(FOCUS, 'Focus coaching refers to an open point', 'focus-coaching-refers-to-an-open-point', (e, found) => (typeof e.reason === 'string' ? [e.reason] : sentence(OPEN_POINT)(e, found)), [...Object.values(OPEN_POINT), ...JUDGE_HOLDS]),
    row(FOCUS, 'Focus coaching differs between takes', 'focus-coaching-differs-between-takes', sentence(DIFFERS), [...Object.values(DIFFERS), NO_REPEAT],
        (_, detail) => (detail === 'the two takes received different coaching' ? [NO_REPEAT] : [])),
    // Its measurements are published as `coachingQuality`; when nothing could be measured, this says why.
    row(new Set(['focus-points-partial']), 'Focus coaching helps cover the chosen points', 'focus-coaching-helps-cover-the-chosen-points',
        (e) => (typeof e.reason === 'string' ? [e.reason] : ['measured']), ['measured', ...JUDGE_HOLDS]),
]);

/** The codes of one PASS row that records a finding or a comparison, from its single matching receipt row; null for anything else. */
function observedQualityFindings(scored, raw, suite) {
    const known = scored?.verdict === 'PASS' ? ROWS.find((r) => r.step === scored.step && r.suites.has(suite)) : undefined;
    const matches = known ? (Array.isArray(raw) ? raw : []).filter((x) => x?.step === scored.step) : [];
    if (matches.length !== 1 || matches[0].verdict !== 'PASS' || typeof matches[0].detail !== 'string') return null;
    const at = matches[0].detail.indexOf(MARK);
    const e = matches[0].evidence, own = e !== null && typeof e === 'object' && !Array.isArray(e) ? e : {};
    const read = at < 0 ? known.clean(own, matches[0].detail) : known.read(own, matches[0].detail.slice(at + MARK.length));
    if (at < 0 && !read.length) return null;
    const codes = [...new Set(read.map((c) => (known.vocabulary.has(c) ? c : UNLISTED)))].slice(0, MAX);
    return codes.length ? codes : [UNLISTED];
}
/** Re-checked at publication, for that row id in that suite: only its listed codes, each once; anything else publishes nothing. */
function publishedQualityFindings(id, codes, suite) {
    const known = ROWS.find((r) => r.id === id && r.suites.has(suite));
    return known && Array.isArray(codes) && codes.length > 0 && codes.length <= MAX && new Set(codes).size === codes.length
        && codes.every((c) => c === UNLISTED || known.vocabulary.has(c)) ? [...codes] : null;
}
module.exports = { MARK, UNLISTED, QUALITY_ROWS: ROWS, observedQualityFindings, publishedQualityFindings };
