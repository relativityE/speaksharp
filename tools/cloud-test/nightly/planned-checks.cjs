"use strict";
/**
 * One result for every planned row of the legs in LEGS (the rows the plan names, receipt-subtests.cjs SELECTION_PLAN), from the checks the
 * leg's own run made. Every other leg is simply not listed. PASS only when every check a row rests on is a proven PASS in that run; FAIL
 * when any of them failed; otherwise NOT_PROVEN with a named reason. A row that no check records is NOT_PROVEN, and a row is never
 * inferred from its leg's verdict.
 *
 * No stop, exit code or cleanup decision reads it, and receipt-subtests.cjs is unchanged. The report uses it only to be stricter: the legs
 * in ROW_VERDICT_LEGS also need every planned row PASS. For every other leg it is evidence beside the verdict.
 *
 * What is published is a letter per row and, for each row that is not PASS, one reason from REASONS below and, for J1, the reviewed
 * id of the check it rests on. That id must be one this module lists for that very row. The check's own cause is in the same disposition's
 * `diagnostics` (coaching-row-allowlist.cjs), so no cause is repeated or copied here.
 */
const { isDeepStrictEqual } = require('node:util');
const { SELECTION_PLAN } = require('./receipt-subtests.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { ROW_ALLOWLIST } = require('./coaching-row-allowlist.cjs');

const { rowsForLeg } = SELECTION_PLAN;
const PASS = 'PASS', FAIL = 'FAIL', NOT_PROVEN = 'NOT_PROVEN';
const RESULTS = Object.freeze([PASS, FAIL, NOT_PROVEN]);
const LETTER = Object.freeze({ P: PASS, F: FAIL, N: NOT_PROVEN });
const letterOf = (r) => Object.keys(LETTER).find((k) => LETTER[k] === r);
const NOT_COMPARABLE_REASONS = Object.freeze(['first-take-not-comparable', 'repeat-not-comparable', 'filler-methods-differ']);
/** Every reason a row can publish, all written here. */
const REASONS = Object.freeze(['check-failed', 'check-held', 'row-not-recorded', 'row-recorded-more-than-once', 'row-results-conflict', 'provider-unavailable', 'human-check-open', 'reason-not-published', 'results-not-published', 'leg-not-executed',
    // Why J3.a had no numbers to compare, from its receipt (rwtHarnessParity.ts NUMERIC_NOT_COMPARABLE).
    ...NOT_COMPARABLE_REASONS,
    // A row this leg's journey never exercises (UNAVAILABLE below).
    'leg-never-records', 'release-proof-only',
    'isolated-check-not-run', 'isolated-check-held', 'isolated-check-cleanup-unproven',
    // Why a leg has no executed receipt (hosted-nightly-report-cli.cjs notExecuted).
    'coaching-refused-before-launch', 'not-reached-setup-dependency', 'no-own-evaluated-row', 'job-skipped']);
const REASON_SET = new Set(REASONS);
const OWN_STACK_REASONS = new Set(REASONS.filter((r) => r.startsWith('isolated-check-')));

// ---- J1: receipt steps ----------------------------------------------------------------------------------------------------
const COMMON = Object.freeze({
    'start-press-budget': ['Start presses within budget'],
    'no-cloud-stt': ['no Cloud speech-to-text request'],
    'owned-pages-closed': ['owned pages closed'],
});
const J1_OWNER = ['signup', 'sign-in', 'session bears canary claim'];
const REPEAT = Object.freeze({
    'analytics-repeat-opens-product': ['Analytics Practice again opens the product'],
    'rapid-repeat-gate': ['review Practice again starts after the gate clears'],
    'rapid-repeat-release': ['repeated take stopped, microphone off'],
    'next-start': ['next Start'],
    'next-start-release': ['next take stopped, microphone off'],
});
/**
 * J3.a and J3.b run the same journey (rwtFocusPointsJourney.ts), so they share these entries. Every step here is one the finalizer requires of
 * that leg's receipt (rwtAcceptance.ts), so a missing one is NOT_PROVEN, never skipped. How well the coaching helps is a person's question and is not here.
 */
const FOCUS = Object.freeze({
    ...COMMON, ...REPEAT,
    'owner-bound': ['sign-in', 'session bears canary claim', 'new-account entitlement', 'saved exactly once'],
    'focus-pace-guide': ['pace guide'],
    'focus-rail-before': ['rail before speaking'],
    'focus-rail-legend': ['rail legend'],
    'focus-pending-labelled': ['pending points labelled'],
    'focus-next-point-marked': ['next point marked'],
    'focus-no-red-before-stop': ['no red before Stop'],
    // Marked while spoken, and still so in the take's final and saved verdicts.
    'focus-live-durable': ['live marker changes', 'final point verdicts', 'persisted verdicts'],
    'focus-final': ['final point verdicts', 'persisted verdicts'],
    'focus-coverage-count': ['coverage count'],
    // M4: the average is judged from this take's own saved timing (rwtFocusPresentation.ts FOCUS_PRESENTATION_SOURCE_ROWS).
    'focus-average-per-point': ['saved timing matches the take'],
    'focus-final-rail-colours-words': ['final rail colours and words'],
    'focus-presentation-contract': ['Focus presentation contract'],
    'saved-once': ['session saved', 'saved exactly once'],
    'grounded-coaching': ['Focus coaching rendered', 'Focus coaching request bound to this take', 'Focus coaching visible = saved',
        'Focus coaching server receipt', 'Focus coaching invents no name or number', 'Focus coaching makes no omission claim',
        'Focus coaching praises no undetected point', 'coaching prompt binding'],
    'focus-back-reload': ['Focus Back from Progress and reload keep the saved session'],
    'review-reopen': ['analytics session detail', 'reopen after reload'],
    'same-target-repeat': ['Practice again keeps the saved target', 'Focus coaching differs between takes'],
    // J3.b always compares. J3.a does when both its takes are comparable and linked; otherwise its receipt says why not, and the row stays open.
    'same-target-numeric': ['saved and displayed comparison numbers match'],
    'probe-save-isolation': ['probe saves isolated'],
});
/** Catalog assertion -> the exact receipt steps it rests on, per leg. A catalog row and the invariant of the same name share one entry. */
const RECEIPT_STEPS = Object.freeze({
    'J1.a': Object.freeze({
        // The first take is this owner's one completed session, counted over the whole account.
        ...COMMON, 'owner-bound': [...J1_OWNER, 'saved exactly once'],
        'fresh-first-session': ['signup', 'new-account entitlement', 'Products → Open Mic', 'no mic on navigation', 'saved exactly once'],
        // J1.a is judged on its own take's coaching, its saved inputs and generation included. The two rows that also need the repeat's answer
        // are J1.b's (PO 2026-12-27: a leg passes on the results it produced; nightly 52052101790 held J1.a only because J1.b's second
        // answer never came). The human question about the advice (`human: coaching is about this speech`) stays an open row of its own
        // and is never read as a PASS here.
        'grounded-coaching': ['coaching rendered', 'coaching request bound to this take', 'coaching visible = saved', 'coaching server receipt',
            'coaching consistent with saved fillers', 'coaching invents no name or number', 'first take coaching prompt binding'],
        'open-mic-coaching-distinct': ['coaching phrases distinct'],
        // The length row was merged into this one (coaching-row-allowlist.cjs, nightly audit Dec 23).
        'open-mic-coaching-length': ['coaching visible = saved'],
        // The coached assessment must include the saved transcript points and the exact four-part score out of 100.
        'open-mic-review-presentation': ['coaching rendered', 'coaching visible = saved', 'coaching phrases distinct',
            'a coached take shows its score out of 100'],
        'pdf-owner-take': ['session PDF'],
        'review-reopen': ['analytics session detail', 'reopen after reload'],
        'saved-once': ['session saved', 'saved exactly once'],
        'trial-length-thirty-days': ['new account starts a 30-day trial'],
    }),
    'J1.b': Object.freeze({
        // `saved product marker` reads every saved take of the journey under this owner.
        ...COMMON, ...REPEAT, 'owner-bound': [...J1_OWNER, 'saved product marker'],
        'same-target-repeat': ['repeat result names the measured metric', 'coaching differs between takes', 'coaching prompt binding'],
        'same-target-numeric': ['saved and displayed comparison numbers match'],
    }),
    'J3.a': Object.freeze({
        ...FOCUS,
        'open-mic-isolation': ['Open Mic take kept out of Focus'],
        'focus-switch-isolation': ['take after switching products is clean'],
        'focus-new-set': ['Focus New Set'],
        'focus-edit-cancel-save': ['Focus Edit', 'Focus Edit cancel keeps the set'],
    }),
    'J3.b': Object.freeze({
        ...FOCUS, 'focus-not-detected-explained': ['not-detected explained'],
    }),
});

/**
 * The ordinary browser legs: their planned rows ARE their receipt's reviewed rows, so each row's own check has the row's id. The job
 * publishes the evaluated ones as `rows` and every other recorded one in `diagnostics`.
 */
const ORDINARY_LEGS = Object.freeze(['J1.c', 'J1.d', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
/** J5.c's two rows that run on their own disposable stack, by the check that proves each (hosted-nightly-report-cli.cjs closedTabRetention). */
const ISOLATED_ROWS = Object.freeze({ 'late-retry-save-saves-once': 'late_retry_save', 'never-return-take-keeps-nothing-past-its-keep': 'never_return' });

const MAPPED_LEGS = Object.freeze(['J1.a', 'J1.b', 'J3.a', 'J3.b']);
/** J8's rows are scored by its own reviewed mapping (j8-receipt-mapping.cjs) in the job that holds the receipt; only its letters travel. */
const SCORED_LEGS = Object.freeze(['J8.a', 'J8.b', 'J8.c']);
const SCORED = Object.freeze({ P: { result: PASS }, F: { result: FAIL, reason: 'check-failed' }, H: { result: NOT_PROVEN, reason: 'check-held' }, N: { result: NOT_PROVEN, reason: 'leg-not-executed' } });
/**
 * The legs that run outside the browser dispatches: the trial leg and the local-stack legs. Each planned row rests on named facts of that
 * leg's own receipt (hosted-nightly-report-cli.cjs trialFacts, deletionFacts and billingFacts read them). J2 and J9.a facts are the billing
 * journeys' own steps (journeySteps.mjs).
 */
const SHARED_STEPS = Object.freeze({ 'start-press-budget': ['start_presses_within_budget'], 'no-cloud-stt': ['no_cloud_speech_request'], 'owned-pages-closed': ['owned_pages_closed'] });
const DELETION = Object.freeze({ 'owner-bound': ['owner'], 'owned-pages-closed': ['pages'], 'start-press-budget': [], 'no-cloud-stt': [] });
const FACT_ROWS = Object.freeze({
    'J1.e': Object.freeze({
        // The account, and the deletion that names it: a cleanup alone never proves whose take it was.
        'owner-bound': ['ownerBound', 'cleanup'], 'start-press-budget': ['startPresses'], 'no-cloud-stt': ['noCloudSpeech'], 'owned-pages-closed': ['pagesClosed'],
        'trial-expired-wall-on-open-session': ['openSession'],
        'trial-expired-payment-wall': ['freshSignIn', 'subscribeBeforeWall', 'accountActions'],
        'trial-expired-server-refuses': ['startRefusal', 'saveRefusal', 'coachingRefusal'],
    }),
    'J1.f': Object.freeze({ ...DELETION, 'account-delete-from-wall': ['owner', 'deletion'] }),
    'J7.d': Object.freeze({ ...DELETION, 'account-delete-during-trial': ['owner', 'deletion', 'resignup'] }),
    'J2': Object.freeze({
        // The account that signs in again after paying is the one the journey began with, so both identity steps are needed.
        ...SHARED_STEPS, 'owner-bound': ['owner_bound', 'sign_in_again'], 'paid-wall-before-payment': ['paid_wall_before_payment'],
        'checkout-opens-for-expired-user': ['trial_expired', 'checkout_opened'], 'abandoned-checkout-stays-walled': ['checkout_cancelled', 'abandoned_checkout_stays_walled'],
        'deployed-webhook-ready': [],
    }),
    'J9.a': Object.freeze({
        ...SHARED_STEPS, 'owner-bound': ['sign_in_again', 'owner_bound'], 'entitlement-survives-upgrade': ['paid_entitlement', 'entitlement_kept'],
        'pre-upgrade-history-opens': ['history_opens'], 'pre-upgrade-progress-opens': ['progress_opens'], 'old-sessions-no-new-coaching': ['no_new_coaching'],
    }),
});
const FACT_LEGS = Object.freeze(Object.keys(FACT_ROWS));
/** Every leg this module reports, in plan order. */
const LEGS = Object.freeze(SELECTION_PLAN.ALL_LEGS.map(({ id }) => id).filter((id) => [MAPPED_LEGS, SCORED_LEGS, ORDINARY_LEGS, FACT_LEGS].some((legs) => legs.includes(id))));
const assertionOf = (row) => row.slice(row.indexOf(':') + 1);
/**
 * Planned rows that nothing in the leg's journey can prove, each with its named reason. Always NOT_PROVEN, whatever the run recorded.
 */
const UNAVAILABLE = Object.freeze({
    // The deletion legs never record, so nothing is there to observe; and a TEST stack cannot show that the deployed webhook is ready.
    'J1.f': Object.freeze({ 'start-press-budget': 'leg-never-records', 'no-cloud-stt': 'leg-never-records' }),
    'J7.d': Object.freeze({ 'start-press-budget': 'leg-never-records', 'no-cloud-stt': 'leg-never-records' }),
    'J2': Object.freeze({ 'deployed-webhook-ready': 'release-proof-only' }),
});
const unavailableReason = (leg, row) => (Object.hasOwn(UNAVAILABLE, leg) ? UNAVAILABLE[leg][assertionOf(row)] : undefined);
/** What a plan row rests on for `leg`, or undefined when no reviewed entry exists. */
const sourcesOf = (leg, row) => RECEIPT_STEPS[leg]?.[assertionOf(row)];
const factsOf = (leg, row) => FACT_ROWS[leg]?.[assertionOf(row)];
/** A question for a person (rwtJourney.ts humanObservation). It is recorded beside the automated checks and never stands for one. */
const isHumanStep = (step) => step.startsWith('human: ');
/** A plan row with no reviewed entry, or an entry with no plan row, stops the module from loading, so neither can go unnoticed. */
for (const leg of MAPPED_LEGS) {
    const rows = rowsForLeg(leg), missing = rows.filter((r) => sourcesOf(leg, r) === undefined);
    const extra = Object.keys(RECEIPT_STEPS[leg]).filter((k) => !rows.some((r) => assertionOf(r) === k));
    // A row rests on at least one step, or is listed as unavailable and rests on none. An empty list alone would read as a PASS.
    for (const row of rows) if (sourcesOf(leg, row) && (sourcesOf(leg, row).length === 0) !== (unavailableReason(leg, row) !== undefined)) throw new Error(`planned-checks: ${leg} ${row} must rest on a step or be unavailable, not both`);
    // No automated row may rest on a person's open question, so binding a check can never turn a pending judgement into a PASS.
    if (Object.values(RECEIPT_STEPS[leg]).flat().some(isHumanStep)) throw new Error(`planned-checks: ${leg} maps a row to a human question`);
    if (missing.length || extra.length) throw new Error(`planned-checks: ${leg} does not match its plan rows (${[...missing, ...extra].join(', ')})`);
}
for (const leg of FACT_LEGS) {
    const rows = rowsForLeg(leg), extra = Object.keys(FACT_ROWS[leg]).filter((k) => !rows.some((r) => assertionOf(r) === k));
    const missing = rows.filter((row) => factsOf(leg, row) === undefined || (factsOf(leg, row).length === 0) !== (unavailableReason(leg, row) !== undefined));
    if (missing.length || extra.length) throw new Error(`planned-checks: ${leg} does not match its plan rows (${[...missing, ...extra].join(', ')})`);
}

// ---- One row ---------------------------------------------------------------------------------------------------------------------
const notProven = (reason, from) => ({ result: NOT_PROVEN, reason, ...(from ? { from } : {}) });
const failed = (from) => ({ result: FAIL, reason: 'check-failed', ...(from ? { from } : {}) });
const NUMERIC_STEP = 'saved and displayed comparison numbers match';
/** The worst of a row's checks. A FAIL is never hidden behind an earlier check that was only held. */
const worstOf = (parts) => parts.find((p) => p.result === FAIL) ?? parts.find((p) => p.result !== PASS) ?? { result: PASS };
const suiteOfLeg = (leg) => DISPATCHES.flatMap((d) => Object.entries(d.suites ?? {})).find(([suite, legs]) => ROW_ALLOWLIST.has(suite) && legs.includes(leg))?.[0];
/** The reviewed ids a published row may name as the check it rests on: J1 only, and only that row's own steps. */
const fromIds = (leg, row) => (sourcesOf(leg, row) ?? []).map((step) => ROW_ALLOWLIST.get(suiteOfLeg(leg)).get(step).id);

/**
 * One receipt step from the scored assertions the leg's own verdict is made of (regression-run.cjs). It proves something only when it was
 * recorded exactly once and is PASS. No mapped step is written twice on purpose: the finalizer refuses a receipt that repeats a product row
 * (rwtAcceptance.ts bindReceipt) and the journey writes each harness row in RECEIPT_STEPS once, so a repeat is never extra evidence. A step
 * that a journey must record more than once needs its own reviewed count here before a row may rest on it.
 */
function stepOutcome(suite, assertions, step, notComparable) {
    const from = ROW_ALLOWLIST.get(suite).get(step).id;
    const verdicts = assertions.filter((a) => a?.assertion === step).map((a) => a.verdict);
    // A reason is read only when nothing was recorded: it explains a missing number check and can never soften a FAIL or stand as a PASS.
    if (!verdicts.length) return notProven(step === NUMERIC_STEP && NOT_COMPARABLE_REASONS.includes(notComparable) ? notComparable : 'row-not-recorded', from);
    if (verdicts.includes('FAIL')) return failed(from);
    if (verdicts.includes('EXTERNAL')) return notProven('provider-unavailable', from);
    if (verdicts.includes('HUMAN')) return notProven('human-check-open', from);
    if (!verdicts.every((v) => v === 'PASS')) return notProven('check-held', from);
    return verdicts.length === 1 ? { result: PASS } : notProven('row-recorded-more-than-once', from);
}

// ---- J1, in the job that holds the receipts ---------------------------------------------------------------------------
const dispatchLegs = (dispatchId) => Object.values(DISPATCHES.find((d) => d.id === dispatchId)?.suites ?? {}).flat().filter((leg) => RECEIPT_STEPS[leg] || SCORED_LEGS.includes(leg));
/** `{ leg: [result per plan row] }` for one coaching dispatch from its scored suites. `{}` for any other. */
function dispatchChecks({ dispatchId, suites } = {}) {
    return Object.fromEntries(dispatchLegs(dispatchId).map((leg) => {
        if (SCORED_LEGS.includes(leg)) {
            const own = (Array.isArray(suites) ? suites : []).filter((s) => s?.legs instanceof Map && s.legs.has(leg)), letters = own.length === 1 ? own[0].rowLetters?.[leg] : undefined;
            const plan = rowsForLeg(leg), readable = typeof letters === 'string' && letters.length === plan.length && /^[PFHN]+$/.test(letters);
            return [leg, plan.map((_, i) => (readable ? { ...SCORED[letters[i]] } : notProven('row-not-recorded')))];
        }
        const suite = suiteOfLeg(leg), scored = (Array.isArray(suites) ? suites : []).filter((s) => s?.suite === suite);
        const assertions = scored.length === 1 && Array.isArray(scored[0].assertions) ? scored[0].assertions : [];
        return [leg, rowsForLeg(leg).map((row) => unavailableReason(leg, row) ? notProven(unavailableReason(leg, row)) : worstOf(sourcesOf(leg, row).map((step) => stepOutcome(suite, assertions, step, scored[0]?.numericNotComparable))))];
    }));
}

// ---- Publishing ------------------------------------------------------------------------------------------------------------------
/** The dispatch's results as published: `{ leg: { rows: 'PFN…', why: [[row index, reason, check id?], …] } }`. Null when it has none. */
function publishedChecks(checks) {
    const legs = Object.entries(checks ?? {});
    return legs.length ? Object.fromEntries(legs.map(([leg, rows]) => [leg, { rows: rows.map((r) => letterOf(r.result)).join(''),
        why: rows.flatMap((r, i) => (r.result === PASS ? [] : [[i, r.reason, ...(r.from ? [r.from] : [])]])) }])) : null;
}
/** The same results without their reasons, for a disposition with no room for them. */
const bareChecks = (published) => Object.fromEntries(Object.entries(published).map(([leg, { rows }]) => [leg, { rows }]));
/**
 * One leg read back: exactly one letter per plan row, and one listed reason, with a check id reviewed for that row, for each row that is not PASS.
 * Anything else makes every row of the leg NOT_PROVEN, so no malformed file can show a PASS.
 */
function readLeg(leg, published) {
    const plan = rowsForLeg(leg), refused = () => plan.map(() => notProven('results-not-published'));
    if (published === null || typeof published !== 'object' || typeof published.rows !== 'string' || published.rows.length !== plan.length || !/^[PFN]+$/.test(published.rows)) return refused();
    if (!isDeepStrictEqual(Object.keys(published).sort(), published.why === undefined ? ['rows'] : ['rows', 'why'])) return refused();
    if (plan.some((row, i) => unavailableReason(leg, row) && published.rows[i] !== 'N')) return refused();
    const open = [...published.rows].flatMap((c, i) => (c === 'P' ? [] : [i]));
    if (published.why === undefined) return [...published.rows].map((c) => (c === 'P' ? { result: PASS } : { result: LETTER[c], reason: 'reason-not-published' }));
    if (!Array.isArray(published.why) || !published.why.every((w) => Array.isArray(w) && (w.length === 2 || w.length === 3)) || !isDeepStrictEqual(published.why.map(([i]) => i), open)
        || !published.why.every(([i, reason, from]) => REASON_SET.has(reason) && (from === undefined || fromIds(leg, plan[i]).includes(from)))) return refused();
    const why = new Map(published.why.map(([i, reason, from]) => [i, { reason, ...(from ? { from } : {}) }]));
    return [...published.rows].map((c, i) => (c === 'P' ? { result: PASS } : { result: LETTER[c], ...why.get(i) }));
}
/** `{ leg: [result per plan row] }` from one bound coaching disposition. Legs of another dispatch refuse the whole field. */
function readChecks(dispatchId, published) {
    const legs = dispatchLegs(dispatchId);
    const own = published !== null && typeof published === 'object' && isDeepStrictEqual(Object.keys(published).sort(), [...legs].sort());
    return Object.fromEntries(legs.map((leg) => [leg, readLeg(leg, own ? published[leg] : null)]));
}

// ---- The ordinary browser legs, in the report job --------------------------------------------------------------------------------
const HELD = Object.freeze({ EXTERNAL: 'provider-unavailable', HUMAN: 'human-check-open' });
/**
 * An ordinary leg's rows from its bound disposition: `rows` is the collector's evaluated rows of this leg, `diagnostics` the re-checked row
 * diagnostics (coaching-row-allowlist.cjs readDiagnostics; null when they were refused). `isolated`: J5.c's own-stack checks.
 */
function ordinaryChecks(leg, { rows, diagnostics, isolated } = {}) {
    const bucket = diagnostics?.byOwner?.[leg] ?? { notPassing: [], truncated: 0 };
    return rowsForLeg(leg).map((id) => {
        if (leg === 'J5.c' && Object.hasOwn(ISOLATED_ROWS, id)) return isolatedCheck((Array.isArray(isolated) ? isolated : []).filter((c) => c?.check === ISOLATED_ROWS[id]));
        const own = rows !== null && typeof rows === 'object' && Object.hasOwn(rows, id) ? rows[id] : undefined;
        const open = bucket.notPassing.filter((r) => r.id === id).map((r) => r.verdict);
        if (own === 'FAIL' || open.includes('FAIL')) return failed();
        // A PASS counts only when the same file can be read to say nothing else about the row: its other results must be readable, whole and silent.
        if (diagnostics === null) return notProven('results-not-published');
        if (own === 'PASS') return open.length ? notProven('row-results-conflict') : bucket.truncated ? notProven('reason-not-published') : { result: PASS };
        if (open.length) return notProven(HELD[open.find((v) => HELD[v])] ?? 'check-held');
        return notProven(bucket.truncated ? 'reason-not-published' : 'row-not-recorded');
    });
}
function isolatedCheck(found) {
    if (found.length !== 1 || found[0].outcome === 'NOT RUN') return notProven('isolated-check-not-run');
    if (found[0].cleanupVerified !== true) return notProven('isolated-check-cleanup-unproven');
    return found[0].outcome === 'PASS' ? { result: PASS } : found[0].outcome === 'FAIL' ? failed() : notProven('isolated-check-held');
}

/**
 * A trial or local-stack leg's rows from its own facts, `{ fact: 'PASS' | 'FAIL' | anything else }`. A fact that is absent or not exactly
 * one of those two words was not recorded, and is never a PASS.
 */
function factChecks(leg, facts) {
    const known = facts !== null && typeof facts === 'object' && !Array.isArray(facts) ? facts : {};
    const one = (name) => (Object.hasOwn(known, name) && known[name] === PASS ? { result: PASS } : Object.hasOwn(known, name) && known[name] === FAIL ? failed() : notProven('row-not-recorded'));
    return rowsForLeg(leg).map((row) => (unavailableReason(leg, row) ? notProven(unavailableReason(leg, row)) : worstOf(factsOf(leg, row).map(one))));
}

/** J5.c's two own-stack rows by themselves, `{ row: { result, reason? } }`, whatever the leg's live run recorded. */
const ownStackRows = (isolated) => Object.fromEntries(Object.entries(ISOLATED_ROWS).map(([row, check]) => [row, isolatedCheck((Array.isArray(isolated) ? isolated : []).filter((c) => c?.check === check))]));
/** Exactly those two rows with listed values: what the report may take beside J5.c's own receipt. */
const validOwnStackRows = (rows) => rows !== null && typeof rows === 'object' && !Array.isArray(rows) && isDeepStrictEqual(Object.keys(rows).sort(), Object.keys(ISOLATED_ROWS).sort())
    && Object.values(rows).every((r) => (r?.result === PASS ? r.reason === undefined : r?.result === FAIL ? r.reason === 'check-failed' : r?.result === NOT_PROVEN && OWN_STACK_REASONS.has(r.reason)));

/**
 * A leg's questions for a person that are still open, as reviewed ids, from its re-checked row diagnostics. Shown beside the automated
 * rows and never counted with them. The coaching-quality questions (QUALITY_IDS) and the one optional question (OPTIONAL_ID) hold nothing.
 */
const humanOpen = (leg, diagnostics) => (diagnostics?.byOwner?.[leg]?.notPassing ?? []).filter((r) => r.verdict === 'HUMAN').map((r) => r.id);
/** The legs that ask a person something, J3.a included, although it is judged as a whole leg and has no planned rows here. */
const QUESTION_LEGS = Object.freeze([...new Set([...ROW_ALLOWLIST.values()].flatMap((steps) => [...steps].filter(([step]) => isHumanStep(step)).map(([, { leg }]) => leg)))].sort());
const asks = (leg, legs) => QUESTION_LEGS.includes(leg) && (legs.includes(leg) || !LEGS.includes(leg));
const HUMAN_IDS = new Set([...ROW_ALLOWLIST.values()].flatMap((steps) => [...steps].filter(([step]) => isHumanStep(step)).map(([, { id }]) => id)));

/**
 * The evaluated rows of one ordinary leg that the report's own verdict may use: a PASS that the leg's other published results contradict, or
 * that cannot be checked against them, is left out, and an observed FAIL is kept as FAIL. It only takes credit away.
 */
function creditedRows(leg, rows, diagnostics) {
    const bucket = diagnostics?.byOwner?.[leg] ?? { notPassing: [], truncated: 0 };
    return Object.fromEntries(Object.entries(rows ?? {}).flatMap(([id, v]) => {
        const open = bucket.notPassing.filter((r) => r.id === id).map((r) => r.verdict);
        if (v === 'FAIL' || open.includes('FAIL')) return [[id, 'FAIL']];
        return diagnostics === null || open.length || bucket.truncated ? [] : [[id, v]];
    }));
}

/**
 * Every planned row of `legs`, each once: `{ legs: { leg: { row: { result, reason?, from? } } }, tally }`. A leg with no results is
 * not left out: each of its rows is NOT_PROVEN with the named reason its leg did not execute, even when a
 * receipt it shares with another leg has results for its rows. `ownStack` (ownStackRows): J5.c's two rows that ran
 * on their own stack keep their own result when J5.c's live run has none. `human`: open questions per leg, never in the tally.
 */
function plannedCheckReport(byLeg, { legs = LEGS, notExecuted = {}, ownStack, human = {} } = {}) {
    const out = {}, tally = { planned: 0, [PASS]: 0, [FAIL]: 0, [NOT_PROVEN]: 0 };
    for (const leg of LEGS.filter((id) => legs.includes(id))) {
        const plan = rowsForLeg(leg), why = REASON_SET.has(notExecuted?.[leg]) ? notExecuted[leg] : 'leg-not-executed';
        const ran = !(notExecuted !== null && typeof notExecuted === 'object' && Object.hasOwn(notExecuted, leg));
        const rows = ran && Array.isArray(byLeg?.[leg]) && byLeg[leg].length === plan.length ? byLeg[leg] : plan.map(() => notProven(why));
        out[leg] = Object.fromEntries(plan.map((row, i) => [row, leg === 'J5.c' && ownStack?.[row] && ownStack[row].reason !== 'isolated-check-not-run' ? ownStack[row] : rows[i]]));
        for (const { result } of Object.values(out[leg])) { tally.planned += 1; tally[result] += 1; }
    }
    const open = Object.fromEntries(QUESTION_LEGS.filter((leg) => asks(leg, Object.keys(out)) && human[leg]?.length).map((leg) => [leg, human[leg]]));
    return { legs: out, tally, ...(Object.keys(open).length ? { humanOpen: open } : {}) };
}
/**
 * The legs whose own verdict in the report also needs every one of their planned rows (hosted-nightly-report.cjs selectionVerdict): the
 * coaching legs with every row mapped to checks that can pass. A leg verdict alone is never enough for them.
 */
const ROW_VERDICT_LEGS = Object.freeze(['J1.a', 'J1.b']);
/** A leg's results as the report carries them, `{ row: { result, reason? } }`: every planned row, listed values only. The ordinary legs carry `rows`. */
function validPlannedRows(leg, rows) {
    return LEGS.includes(leg) && !ORDINARY_LEGS.includes(leg) && rows !== null && typeof rows === 'object' && !Array.isArray(rows)
        && isDeepStrictEqual(Object.keys(rows).sort(), [...rowsForLeg(leg)].sort())
        && Object.values(rows).every((r) => (r?.result === PASS ? r.reason === undefined : RESULTS.includes(r?.result) && REASON_SET.has(r.reason)));
}
const plannedRowsOf = (leg, results) => Object.fromEntries(rowsForLeg(leg).map((row, i) => [row, results[i]]));
// The one question that may stay unanswered: it reads OPTIONAL NOT OBSERVED and holds nothing.
const { OPTIONAL_HUMAN_ROW } = require('./human-review-evidence.cjs');
const OPTIONAL_ID = ROW_ALLOWLIST.get(OPTIONAL_HUMAN_ROW.suite).get(OPTIONAL_HUMAN_ROW.step).id;
/** PO, 26 Dec: how good the coaching is, is reviewed separately and holds nothing (regression-run.cjs COACHING_QUALITY_ROWS). */
const QUALITY_IDS = new Set(['human-coaching-about-speech', 'human-focus-coaching-covers-points']);
/** The report's lines, printing only planned rows, listed results and reasons, and reviewed ids. */
function plannedCheckLines(report) {
    const shown = LEGS.filter((leg) => report?.legs && Object.hasOwn(report.legs, leg));
    if (!shown.length) return [];
    const tally = { planned: 0, [PASS]: 0, [FAIL]: 0, [NOT_PROVEN]: 0 };
    const lines = shown.map((leg) => {
        const plan = rowsForLeg(leg), open = [];
        plan.forEach((row) => {
            const r = report.legs[leg]?.[row], result = RESULTS.includes(r?.result) ? r.result : NOT_PROVEN;
            tally.planned += 1; tally[result] += 1;
            if (result !== PASS) open.push(`${row} ${result} (${REASON_SET.has(r?.reason) ? r.reason : 'reason-not-published'}${fromIds(leg, row).includes(r?.from) ? `: ${r.from}` : ''})`);
        });
        return `- **${leg}**: ${plan.length - open.length} of ${plan.length} passed${open.length ? `; ${open.join('; ')}` : ''}`;
    });
    const questions = QUESTION_LEGS.filter((leg) => asks(leg, shown)).flatMap((leg) => {
        const ids = (report.humanOpen?.[leg] ?? []).filter((id) => HUMAN_IDS.has(id));
        const required = ids.filter((id) => id !== OPTIONAL_ID && !QUALITY_IDS.has(id)), quality = ids.filter((id) => QUALITY_IDS.has(id));
        return [...(required.length ? [`- **${leg}, for a person to answer**: ${required.join(', ')}. Open, not in the counts above, and never a pass.`] : []),
            ...(quality.length ? [`- **${leg}, coaching quality, reviewed separately**: ${quality.join(', ')}. It does not hold the leg, is not in the counts above, and is never a pass.`] : []),
            ...(ids.includes(OPTIONAL_ID) ? [`- **${leg}, OPTIONAL NOT OBSERVED**: ${OPTIONAL_ID}. It does not hold the leg, is not in the counts above, and is never a pass.`] : [])];
    });
    return ['', '### Planned checks, one by one', '',
        `${tally[PASS]} of ${tally.planned} passed on their own checks, ${tally[FAIL]} failed, ${tally[NOT_PROVEN]} not proven. A leg never passes on these alone.`, ...lines, ...questions];
}

module.exports = { NOT_COMPARABLE_REASONS, FACT_LEGS, FACT_ROWS, ISOLATED_ROWS, LEGS, MAPPED_LEGS, NOT_PROVEN, ORDINARY_LEGS, REASONS, RECEIPT_STEPS, ROW_VERDICT_LEGS, SCORED_LEGS, UNAVAILABLE, bareChecks, creditedRows, dispatchChecks, factChecks, fromIds, humanOpen, ordinaryChecks, ownStackRows, plannedCheckLines, plannedCheckReport,
    plannedRowsOf, publishedChecks, readChecks, sourcesOf, unavailableReason, validOwnStackRows, validPlannedRows };
