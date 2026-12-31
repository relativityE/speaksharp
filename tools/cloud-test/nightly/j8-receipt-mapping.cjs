"use strict";
// Nightly AHT suite: J8's ONE receipt (tests/live/rwt-feedback-association-boundaries.live.spec.ts, suite
// `feedback-association-boundaries-j8`) turned into the J8 invocation's case result, so case-results.cjs can split it per leg.
//
// The mapping satisfies no gate. In the nightly plan J8 stays NOT RUN behind `no-j8-harness-adapter`. The dedicated nightly entry
// (j8-nightly-entry.cjs, Sam: "a dedicated nightly entry, not an rc-gates step") records the account-create attempt before the
// signup, runs the spec, and reads its receipt and its independent readback through this mapping.
//
// Rules, all fail closed:
// - Every plan row of J8.a, J8.b and J8.c is emitted exactly once, naming the ONE leg it was observed on. A row is the worst of
//   the receipt steps it rests on; a step the receipt does not carry is HOLD, never PASS.
// - Leg-scoped steps (`J8.x: …`) prove only their own leg. A journey-wide step is used only where the property is one of the
//   whole journey (one account, one browser context), so it holds for every leg if it holds for the journey.
// - Every plan row rests on steps the receipt writes for that row's own leg (or for the whole journey); none is borrowed.
// - A leg's `prerequisites` step decides whether the leg ran. FAIL: every row of the leg FAILs (a failed setup is a failure, never
//   hidden as NOT RUN). Anything else that is not PASS (HOLD, HUMAN, EXTERNAL): the leg was NOT RUN, so its rows are NOT RUN unless
//   one already FAILs.
// - RECEIVED is never read from the browser (Sam: "the final submit's captured events prove sent, not received"). Each leg's
//   received row rests on the independent PostHog readback verdict of the ONE journey the receipt binds to that leg, and the
//   readback must be for this receipt's suite, release and exact bound journeys. J8.b's binding window starts at its final
//   submit and drops the fault-leg journeys, so none of the three fault attempts can be its received evidence. No readback,
//   or one that does not match, is HOLD.
// - Every receipt step the mapping does not consume floors the rows it could affect: a journey-wide one every leg, a leg-scoped one
//   that leg. FAIL floors to FAIL; anything else that is not PASS floors to HOLD. So a renamed, new or failed step is never ignored.
// - One exception, by name only: `feedback retention` is deferred for J8 (not a J8 plan row). The spec writes it HOLD because the
//   parent deletes the account after the spec exits, so retention after deletion is not observed in the run. Written HOLD it is
//   listed in `unmapped` (marked deferred) and floors nothing; written FAIL it still floors every leg to FAIL, and any other verdict
//   that is not PASS (HUMAN, EXTERNAL) still floors to HOLD.
// - The reviewed finalizer's report-only rows (`NON_GATING_ROWS` in tests/live/helpers/rwtAcceptance.ts, PO 2026-09-28) keep their
//   exemption here, by the same names and on the same terms: written exactly HOLD (every time) a row floors nothing and is listed in
//   `unmapped` (marked nonGating); FAIL, HUMAN or EXTERNAL on it still floors. The J8 spec writes `signup-stage telemetry received`
//   HOLD on every run (telemetryClassRows), so without this no J8 run could PASS. The list mirrors the finalizer's closed list exactly
//   (a test reads that list from its source); no other row, and no leg-scoped copy of one, is exempt.
// - `journey telemetry received` is the finalizer's merge of the SAME per-journey readback each leg already rests on (READBACK),
//   so a HOLD there held every leg on any one leg's miss: J8.a was held by J8.b's journey. A HOLD on it floors nothing only when
//   the readback covers the legs exactly (`readbackCoversLegs`): this receipt's readback, exactly one PASS binding record naming
//   the three legs, each bound once to a distinct journey of its own, no missing binding, and the receipt's and the readback's
//   journeys exactly those three, once each, on the feedback stage; and the merge's own counts agree with the legs' outcomes, with
//   at least one leg's own readback held (`mergeAgreesWithLegs`). Each leg's own received row then carries its own journey's
//   verdict. Written FAIL, HUMAN or EXTERNAL, or with any other coverage or count, it floors as before.
const { rowsForLeg } = require('./journey-plan.cjs');

const J8_SUITE = 'feedback-association-boundaries-j8';
/** The one place J8 may stop early (a selected nightly that picked only J8.a's own checks): after J8.a's last step, before any take. */
const J8_STOP_BEFORE_TAKES = 'J8.b — two saved takes';
/**
 * Whether the receipt says outright that J8's takes never began, so J8.b and J8.c were never entered. It needs the journey's own witness to
 * be exactly false, that one stop, J8.a's last check recorded exactly once, no J8.b or J8.c step, and one bound journey, J8.a's alone. Anything
 * missing, repeated, malformed, true or contradicted is no. The reviewed finalizer applies the same rule (rwtAcceptance.ts j8TakesNeverBegan).
 */
const onlyJ8aBound = (receipt) => {
    const rows = receipt.rows.filter((r) => r?.step === 'J8 leg readback bindings'), of = rows.length === 1 ? rows[0].evidence : null;
    const { journeys, missingBindings } = receipt.readback ?? {}, id = of?.['J8.a'];
    return typeof id === 'string' && id !== '' && !id.includes(',') && of['J8.b'] === '' && of['J8.c'] === '' && Array.isArray(journeys) && journeys.length === 1
        && journeys[0]?.journeyId === id && Array.isArray(journeys[0].stages) && journeys[0].stages.length === 1 && journeys[0].stages[0] === 'share_feedback'
        && Array.isArray(missingBindings) && missingBindings.length === 0;
};
const takesNeverBegan = (receipt) => receipt?.meta?.takesEntered === false && receipt.meta.checkpointStoppedBefore === J8_STOP_BEFORE_TAKES
    && Array.isArray(receipt.rows) && receipt.rows.filter((r) => r?.step === 'J8.a: no coaching before any take').length === 1
    && !receipt.rows.some((r) => /^J8\.[bc]: /.test(String(r?.step))) && onlyJ8aBound(receipt);
/**
 * What a journey that stopped before its takes must prove once for the whole run before any J8.a check counts: its write fence opened and closed,
 * every feedback write settled and inside its window, its one journey bound, nothing left behind and its events received. Each is one row that says exactly PASS.
 */
const STOPPED_RUN_PROOF = Object.freeze(['feedback fence open', 'feedback fence close', 'feedback writer drained', 'J8 write windows', 'J8 leg readback bindings', 'zero residue', 'journey telemetry received']);
const LEGS = Object.freeze(['J8.a', 'J8.b', 'J8.c']);
const RANK = Object.freeze({ PASS: 0, 'NOT RUN': 1, HOLD: 2, FAIL: 3 });
const worse = (a, b) => (RANK[b] > RANK[a] ? b : a);
/** Receipt verdicts: PASS and FAIL as written; HOLD, HUMAN (an open human observation) and EXTERNAL are all HOLD here. */
const receiptOutcome = (v) => (v === 'PASS' || v === 'FAIL' ? v : 'HOLD');
/**
 * #10: the closed set of reason labels a non-PASS J8 row (and so its leg, in the run summary) can carry. Fixed strings only: no
 * receipt contents, ids, emails or free text ever travel with them. Order is the reporting order.
 */
const J8_REASON_CODES = Object.freeze([
    // the case was never settled (every row HOLD)
    'spec-did-not-run', 'spec-not-stopped', 'spec-unbound', 'parent-operation-unsettled', 'receipt-unreadable', 'receipt-unbound',
    'spec-failed-without-failing-row', 'readback-process-unconfirmed', 'step-deadline', 'receipt-unsettled', 'case-unsettled',
    // a row's own scored evidence
    'leg-setup-failed', 'leg-not-opened', 'receipt-step-failed', 'receipt-step-held', 'unmapped-step-failed', 'unmapped-step-held',
    // the independent readback of the leg's received feedback
    'readback-missing', 'readback-unbound', 'readback-budget-cut-off', 'readback-leg-unbound', 'readback-not-final-submit',
    'readback-received-failed',
    // PO 12-20: which part of a held readback was missing, from the readback CLI's own evidence line (j8-live-adapters.cjs)
    'readback-journey-not-identified', 'readback-events-missing', 'readback-stage-unproven',
    'readback-unqualified',
]);
/** The causes one held journey may carry; anything else stays `readback-unqualified`. */
const READBACK_HOLD_CAUSES = Object.freeze(['readback-journey-not-identified', 'readback-events-missing', 'readback-stage-unproven']);

const J = (step) => Object.freeze({ scope: 'journey', step });
const L = (step) => Object.freeze({ scope: 'leg', step });
/** The leg's received evidence: the independent readback verdict of the leg's one bound journey (never a receipt row). */
const READBACK = Object.freeze({ scope: 'readback', step: 'received feedback (independent readback)' });
const BINDINGS_ROW = 'J8 leg readback bindings';
const READBACK_STAGES = Object.freeze(['share_feedback']);
/** Receipt steps J8 defers: a HOLD written for one of these floors nothing (see the rules above). */
const DEFERRED_STEPS = Object.freeze(['feedback retention']);
/** The finalizer's report-only rows (rwtAcceptance.ts `NON_GATING_ROWS`), by name: a HOLD on one of these floors nothing. */
const NON_GATING_STEPS = Object.freeze(['base_q4 primary', 'signup-stage telemetry received']);
/** The finalizer's merged received row: excused on HOLD only when the per-leg readback covers it exactly (see the rules above). */
const PER_LEG_READBACK_STEP = 'journey telemetry received';

const ACCOUNT = [J('run-owned signup'), J('canary claim in fresh login')];
const NO_CLOUD_STT = [J('no Cloud speech-to-text request')];
const PAGES_CLOSED = [J('owned pages closed')];
// `picker selection` (PO directive, 3 Dec): the leg's chosen take (Current for the Praise lost-response retry, Last otherwise)
// read as the person sees it, kept through the failure, with exactly one report stored for that take.
const FAULT_ROWS = (name) => ['fault exercised', 'alert copy truthful', 'dialog kept open', 'same key on Retry',
    'no fresh acknowledgement before the Retry', 'Retry treated as stored', 'exactly one stored row for the leg key', 'picker selection']
    .map((s) => L(`feedback leg ${name}: ${s}`));
const NO_SESSION_SUBMIT = [L('fresh acknowledgment'), L('no-session report stored once'), L('no-session association'),
    L('no-session diagnostic binding'), L('received feedback'), READBACK];

// The three former named gaps (Sam, #1926 merge tree), each now its own leg-scoped receipt row:
// - J8.a's own zero-Start observation (`J8.a: no Start press`, from the journey's start to the end of its submit);
// - J8.b's own Start presses (`J8.b: Start presses within budget`, its two takes against AHT-07's budget). The journey-wide
//   count alone cannot prove J8.b's: a press in J8.a would hide a missing one in J8.b;
// - J8.b's fresh acknowledgment and its final older-take pair (`J8.b: final feedback pair sent`, Sam's d25925d0). That row is
//   SENT only; J8.b's received row also needs the independent readback of the final submit's own journey (READBACK).
const J8A_NO_START = L('no Start press');
const J8B_OWN_STARTS = L('Start presses within budget');

/** Each plan row: the receipt steps it rests on. Keys are the plan's own row names (`rowsForLeg`), checked at load. */
const MAP = Object.freeze({
    'J8.a': {
        'invariant:owner-bound': ACCOUNT,
        'invariant:start-press-budget': [J8A_NO_START],
        'invariant:no-cloud-stt': NO_CLOUD_STT,
        'invariant:owned-pages-closed': PAGES_CLOSED,
        'AHT-08:owner-bound': ACCOUNT,
        'AHT-08:fresh-acknowledgment': [L('fresh acknowledgment')],
        'AHT-08:feedback-stored-once': [L('no-session report stored once'), L('private feedback review: confused')],
        'AHT-08:no-session-association': [L('no-session association')],
        'AHT-08:no-coaching-association': [L('no-session diagnostic binding'), L('no coaching before any take')],
        'AHT-08:received-feedback-proof': [L('received feedback'), J(BINDINGS_ROW), READBACK],
        'AHT-08:start-press-budget': [J8A_NO_START],
        'AHT-08:no-cloud-stt': NO_CLOUD_STT,
        'AHT-08:owned-pages-closed': PAGES_CLOSED,
    },
    'J8.b': {
        'invariant:owner-bound': ACCOUNT,
        'invariant:start-press-budget': [J8B_OWN_STARTS, J('Start presses within budget')],
        'invariant:no-cloud-stt': NO_CLOUD_STT,
        'invariant:owned-pages-closed': PAGES_CLOSED,
        'AHT-07:owner-bound': ACCOUNT,
        'AHT-07:fresh-acknowledgment': [L('fresh acknowledgment')],
        'AHT-07:feedback-stored-once': [L('older-take report stored once'), L('private feedback review: broke')],
        'AHT-07:older-take-association': [L('two saved takes'), L('older-take association')],
        'AHT-07:older-coaching-association': [L('older take coaching request observed'), L('older-take diagnostic binding'),
            L('feedback diagnostic chain'), J('coaching request budget')],
        // The chain row is settled only by the readback's exact join to THIS stored report (its hashed trace in J8.b's journey).
        'AHT-07:received-feedback-proof': [L('final feedback pair sent'), L('final submit isolated from the fault legs'), J(BINDINGS_ROW),
            READBACK, L('feedback diagnostic chain')],
        'AHT-07:feedback-failure-retry-form': [...FAULT_ROWS('synthetic 42501'), ...FAULT_ROWS('request lost'),
            ...FAULT_ROWS('stored response lost')],
        'AHT-07:feedback-transport-form-retry': FAULT_ROWS('request lost'),
        'AHT-07:feedback-rejection-form-retry': FAULT_ROWS('synthetic 42501'),
        'AHT-07:feedback-response-lost-form-retry': [...FAULT_ROWS('stored response lost'), L('private feedback review: praise')],
        'AHT-07:feedback-attempts': [L('feedback attempts within the cap'),
            L('feedback attempts are three faults, three Retries and one final submit'), L('final submit isolated from the fault legs'),
            J('feedback writer drained'), J('J8 write windows')],
        'AHT-07:feedback-readback-preflight': [J('feedback fence open')],
        'AHT-07:start-press-budget': [J8B_OWN_STARTS, J('Start presses within budget')],
        'AHT-07:no-cloud-stt': NO_CLOUD_STT,
        'AHT-07:owned-pages-closed': PAGES_CLOSED,
    },
    'J8.c': {
        'invariant:owner-bound': ACCOUNT,
        'invariant:start-press-budget': [L('no extra Start or coaching')],
        'invariant:no-cloud-stt': NO_CLOUD_STT,
        'invariant:owned-pages-closed': PAGES_CLOSED,
        'new:no-session-choice-with-takes': [...NO_SESSION_SUBMIT, L('private feedback review: idea'), L('both saved takes unchanged'), L('no extra Start or coaching'),
            J(BINDINGS_ROW)],
    },
});
for (const leg of LEGS) {
    const want = [...rowsForLeg(leg)].sort(), have = Object.keys(MAP[leg]).sort();
    if (JSON.stringify(want) !== JSON.stringify(have)) throw new Error(`J8 receipt mapping for ${leg} does not cover exactly its plan rows`);
}

/** The id case-results.cjs reads for a plan row: invariants and new rows by their bare name, catalog rows as `${home}:X`. */
const reportedId = (row) => (row.startsWith('invariant:') || row.startsWith('new:') ? row.slice(row.indexOf(':') + 1) : row);
const toResult = (o) => (o === 'NOT RUN' ? 'NOT_RUN' : o);
/** Known labels in J8_REASON_CODES order; anything unknown is dropped, never emitted. */
const orderedCauses = (set) => J8_REASON_CODES.filter((c) => set.has(c));

const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const readbackStages = (j) => (Array.isArray(j?.stages) ? j.stages.map(String) : null);

/**
 * Each leg's received outcome from the independent readback (rc-gates' readback-verdicts shape: { suite, release, journeys:
 * [{ journeyId, stages, verdict }], missingBindings }). PASS only when the readback is this receipt's (suite, release, and exactly
 * the receipt's bound journeys and stages) and the leg's ONE bound journey (the receipt's own `J8 leg readback bindings`, PASS)
 * declares exactly `share_feedback` and QUALIFIED. An observed received FAIL is FAIL. Anything else is HOLD.
 */
function readbackOutcomes(receipt, readback) {
    const hold = (why, code = 'readback-unbound') => Object.fromEntries(LEGS.map((l) => [l, { outcome: 'HOLD', why, code }]));
    if (readback === undefined || readback === null) return hold('no independent readback', 'readback-missing');
    if (typeof readback !== 'object' || Array.isArray(readback) || !Array.isArray(readback.journeys) || !Array.isArray(readback.missingBindings))
        return hold('the readback is malformed');
    if (readback.suite !== J8_SUITE || typeof receipt.release !== 'string' || readback.release !== receipt.release)
        return hold('the readback is not for this receipt\'s suite and release');
    // Sam on b1f8323f (3): the readback carries its own run, attempt and create-attempt binding, and it must be this receipt's.
    const b = readback.binding;
    if (!b || typeof b !== 'object' || typeof receipt.meta?.runnerAttempt !== 'string' || b.createAttempt !== receipt.meta.runnerAttempt
        || typeof b.runId !== 'string' || !b.runId || typeof b.runAttempt !== 'string' || !b.runAttempt)
        return hold('the readback is not bound to this receipt\'s run and create attempt');
    const bound = Array.isArray(receipt.readback?.journeys) ? receipt.readback.journeys : null;
    if (!bound) return hold('the receipt binds no readback journeys');
    const key = (j) => `${String(j?.journeyId)}=${(readbackStages(j) ?? ['?']).join(',')}`;
    if (!sameSet(bound.map(key), readback.journeys.map(key))) return hold('the readback does not cover exactly the receipt\'s bound journeys');
    const bindings = receipt.rows.find((r) => r && r.step === BINDINGS_ROW);
    const legIds = Object.fromEntries(LEGS.map((leg) => [leg, String(bindings?.evidence?.[leg] ?? '').split(',').filter(Boolean)]));
    const all = LEGS.flatMap((leg) => legIds[leg]);
    if (new Set(all).size !== all.length) return hold('one journey is bound to more than one leg');
    const out = {};
    for (const leg of LEGS) {
        const ids = legIds[leg];
        if (!bindings || bindings.verdict !== 'PASS' || ids.length !== 1) { out[leg] = { outcome: 'HOLD', why: 'the leg has no single bound journey', code: 'readback-leg-unbound' }; continue; }
        const mine = readback.journeys.filter((j) => j && j.journeyId === ids[0]);
        const declared = bound.filter((j) => j && j.journeyId === ids[0]);
        if (mine.length !== 1 || declared.length !== 1 || !sameSet(readbackStages(mine[0]) ?? [], READBACK_STAGES)
            || !sameSet(readbackStages(declared[0]) ?? [], READBACK_STAGES)) {
            out[leg] = { outcome: 'HOLD', why: 'the leg\'s journey is not bound once to its feedback stage', code: 'readback-leg-unbound' };
            continue;
        }
        // A received verdict must carry what the readback CLI itself checked: this journey on this release.
        const v = mine[0].verdict;
        const got = mine[0].received;
        if ((v === 'QUALIFIED' || v === 'FAIL') && (!got || got.journey_id !== ids[0] || got.release_sha !== receipt.release)) {
            out[leg] = { outcome: 'HOLD', why: 'the readback verdict carries no evidence of this journey on this release', code: 'readback-unbound' };
            continue;
        }
        // J8.b is received only for the final submit's own journey (its window starts at the final submit's click).
        if (leg === 'J8.b' && v === 'QUALIFIED' && readback.finalSubmit?.journeyId !== ids[0]) {
            out[leg] = { outcome: 'HOLD', why: 'the readback is not bound to the final submit\'s journey', code: 'readback-not-final-submit' };
            continue;
        }
        // #10: a journey left unread because an earlier call spent the readback budget is named as that, not as unqualified.
        out[leg] = v === 'QUALIFIED' ? { outcome: 'PASS', why: 'received', code: null }
            : v === 'FAIL' ? { outcome: 'FAIL', why: 'readback observed a received failure', code: 'readback-received-failed' }
            : { outcome: 'HOLD', why: 'the readback did not qualify the leg\'s journey', code: readback.cutOff ? 'readback-budget-cut-off'
                : READBACK_HOLD_CAUSES.includes(mine[0].cause) ? mine[0].cause : 'readback-unqualified' };
    }
    return out;
}

/**
 * Whether the per-leg readback covers the merged `journey telemetry received` row exactly: every leg's readback outcome is bound
 * (not missing, not unbound, not leg-unbound), neither the receipt nor the readback names a missing binding, and the receipt's
 * bound journeys are exactly the three legs' single bound journeys. Anything else is false, so the merged row floors as before.
 */
function readbackCoversLegs(receipt, readback, received) {
    if (!readback || typeof readback !== 'object' || !Array.isArray(readback.missingBindings) || readback.missingBindings.length !== 0) return false;
    if (!Array.isArray(receipt.readback?.missingBindings) || receipt.readback.missingBindings.length !== 0) return false;
    if (LEGS.some((l) => ['readback-missing', 'readback-unbound', 'readback-leg-unbound'].includes(received[l]?.code))) return false;
    // Sam (J8 GO): exactly ONE binding record, PASS, naming exactly the three legs, each with one journey of its own.
    const records = receipt.rows.filter((r) => r && r.step === BINDINGS_ROW);
    if (records.length !== 1 || records[0].verdict !== 'PASS') return false;
    const ev = records[0].evidence;
    if (!ev || typeof ev !== 'object' || Array.isArray(ev) || !sameSet(Object.keys(ev), LEGS)) return false;
    const legIds = LEGS.map((leg) => (typeof ev[leg] === 'string' ? ev[leg].split(',').filter(Boolean) : []));
    if (legIds.some((ids) => ids.length !== 1)) return false;
    const own = legIds.map((ids) => ids[0]);
    if (new Set(own).size !== LEGS.length) return false;
    // Exact receipt/readback correspondence: the receipt binds exactly those three journeys, once each, to the feedback stage,
    // and the readback answers exactly those three, once each, with the same stage.
    const once = (list) => Array.isArray(list) && list.length === LEGS.length && sameSet(list.map((j) => String(j?.journeyId)), own)
        && list.every((j) => sameSet(readbackStages(j) ?? [], READBACK_STAGES));
    return once(receipt.readback?.journeys) && once(readback.journeys);
}

/**
 * Whether the finalizer's merged row is explained by the legs' own outcomes: written once, its merge counts (readbackJourneys,
 * readbackQualified, readbackFailed, from applyReadback) say three journeys, none failed and exactly as many qualified as legs
 * whose own readback PASSed, and at least one leg's own readback HOLDs. A HOLD the legs do not account for floors as before.
 */
function mergeAgreesWithLegs(rows, received) {
    if (rows.length !== 1) return false;
    const e = rows[0].evidence ?? {};
    const passed = LEGS.filter((l) => received[l]?.outcome === 'PASS').length;
    const held = LEGS.filter((l) => received[l]?.outcome === 'HOLD').length;
    return e.readbackJourneys === LEGS.length && e.readbackFailed === 0 && e.readbackQualified === passed && held > 0 && passed + held === LEGS.length;
}

/**
 * The J8 invocation's case result from its receipt body. Throws on a receipt that is not J8's or is malformed (the runner then
 * records every J8 leg FAIL with the reason). `neverBegan` is `takesNeverBegan` of the receipt as the spec wrote it: J8.b and J8.c are then
 * NOT RUN, as a leg that never opened, and J8.a is held unless the run's shared proof is whole (STOPPED_RUN_PROOF). Returns { caseId: 'J8', assertions: [{ id, leg, result, sources }], unmapped }.
 */
function mapJ8Receipt(receipt, readback, { neverBegan = false } = {}) {
    if (!receipt || typeof receipt !== 'object' || receipt.suite !== J8_SUITE)
        throw new Error(`expected the ${J8_SUITE} receipt, got ${receipt?.suite ?? 'nothing'}`);
    if (!Array.isArray(receipt.rows) || receipt.rows.length === 0) throw new Error('the J8 receipt has no rows');
    const steps = new Map();
    // Every verdict written for a step, as written: an exempt step is excused only when each of its rows says exactly HOLD.
    const written = new Map();
    const received = readbackOutcomes(receipt, readback);
    for (const r of receipt.rows) {
        if (!r || typeof r.step !== 'string' || !r.step || typeof r.verdict !== 'string') throw new Error('the J8 receipt has a malformed row');
        const o = receiptOutcome(r.verdict);
        steps.set(r.step, steps.has(r.step) ? worse(steps.get(r.step), o) : o);
        written.set(r.step, [...(written.get(r.step) ?? []), r.verdict]);
    }
    const exemptHold = (step) => (DEFERRED_STEPS.includes(step) || NON_GATING_STEPS.includes(step)) && written.get(step).every((v) => v === 'HOLD');
    const coveredHold = (step) => step === PER_LEG_READBACK_STEP && written.get(step).every((v) => v === 'HOLD')
        && readbackCoversLegs(receipt, readback, received) && mergeAgreesWithLegs(receipt.rows.filter((r) => r && r.step === step), received);
    const legOf = (step) => LEGS.find((l) => step.startsWith(`${l}: `)) ?? null;
    const stepName = (leg, s) => (s.scope === 'journey' ? s.step : `${leg}: ${s.step}`);
    // A receipt row can never stand in for the readback: the readback outcome is read from `received`, not from `steps`.
    const sourceOutcome = (leg, s) => (s.scope === 'readback' ? received[leg].outcome : steps.has(stepName(leg, s)) ? steps.get(stepName(leg, s)) : 'HOLD');
    const consumed = new Set(LEGS.map((l) => `${l}: prerequisites`));
    for (const leg of LEGS) for (const sources of Object.values(MAP[leg])) for (const s of sources) if (s.scope !== 'readback') consumed.add(stepName(leg, s));
    // Unconsumed steps floor what they could affect: never ignored, never a PASS on their own.
    const floor = { journey: 'PASS', 'J8.a': 'PASS', 'J8.b': 'PASS', 'J8.c': 'PASS' };
    const unmapped = [];
    for (const [step, o] of steps) {
        if (consumed.has(step)) continue;
        if (exemptHold(step)) { unmapped.push({ step, outcome: o, ...(DEFERRED_STEPS.includes(step) ? { deferred: true } : { nonGating: true }) }); continue; }
        if (coveredHold(step)) { unmapped.push({ step, outcome: o, perLegReadback: true }); continue; }
        unmapped.push({ step, outcome: o });
        if (o === 'PASS') continue;
        const key = legOf(step) ?? 'journey';
        floor[key] = worse(floor[key], o === 'FAIL' ? 'FAIL' : 'HOLD');
    }
    const unproven = neverBegan && !(received['J8.a'].outcome === 'PASS'
        && STOPPED_RUN_PROOF.every((step) => written.get(step)?.length === 1 && written.get(step)[0] === 'PASS'));
    if (unproven) floor['J8.a'] = worse(floor['J8.a'], 'HOLD');
    const assertions = [];
    for (const leg of LEGS) {
        const prerequisites = neverBegan && leg !== 'J8.a' ? 'NOT RUN' : steps.has(`${leg}: prerequisites`) ? steps.get(`${leg}: prerequisites`) : 'PASS';
        for (const [row, sources] of Object.entries(MAP[leg])) {
            let outcome = 'PASS';
            const used = [];
            // #10: the fixed label of every source that kept this row from PASS (J8_REASON_CODES only).
            const causes = new Set();
            for (const s of sources) {
                used.push(s.scope === 'readback' ? `${stepName(leg, s)}: ${received[leg].why}` : stepName(leg, s));
                const o = sourceOutcome(leg, s);
                if (o !== 'PASS') causes.add(s.scope === 'readback' ? received[leg].code : o === 'FAIL' ? 'receipt-step-failed' : 'receipt-step-held');
                outcome = worse(outcome, o);
            }
            // The row's own observed result, before anything that belongs to other steps: a failed step elsewhere fails the leg, never this
            // row. Only its own source can say FAIL; a leg whose setup failed or never opened did not run it.
            // A step written more than once is never extra proof here: which copy is this check's cannot be told, so it is held.
            const repeated = sources.some((s) => s.scope !== 'readback' && (written.get(stepName(leg, s))?.length ?? 0) > 1);
            const own = outcome === 'FAIL' ? 'FAIL' : (repeated || (unproven && leg === 'J8.a')) && prerequisites === 'PASS' ? 'HOLD' : prerequisites === 'FAIL' ? 'HOLD' : prerequisites !== 'PASS' ? 'NOT RUN' : outcome;
            for (const f of [floor.journey, floor[leg]]) if (f !== 'PASS') causes.add(f === 'FAIL' ? 'unmapped-step-failed' : 'unmapped-step-held');
            outcome = worse(worse(outcome, floor.journey), floor[leg]);
            if (prerequisites !== 'PASS') used.push(`${leg}: prerequisites`);
            // A failed setup fails the leg. A leg that never opened ran nothing: its rows are NOT RUN, unless something already FAILed.
            if (prerequisites === 'FAIL') { outcome = 'FAIL'; causes.add('leg-setup-failed'); }
            else if (prerequisites !== 'PASS' && outcome !== 'FAIL') { outcome = 'NOT RUN'; causes.add('leg-not-opened'); }
            assertions.push({ id: reportedId(row), leg, result: toResult(outcome), own: toResult(own), sources: used, causes: orderedCauses(causes) });
        }
    }
    return { caseId: 'J8', assertions, unmapped };
}

/**
 * J8's per-check results as the run summary carries them: one letter per plan row, in the plan's own order (`rowsForLeg`). H is held, N is
 * not run. Each is the row's OWN observed result (`own`), so a leg can fail or hold with no failed row. Letters only, so no row text, id or receipt content travels with them.
 */
const ROW_LETTER = Object.freeze({ PASS: 'P', FAIL: 'F', HOLD: 'H', NOT_RUN: 'N' });
/** One leg's letters from the case result. A row the case does not carry exactly once is held, never passed. */
function rowLettersOf(leg, assertions) {
    return rowsForLeg(leg).map((row) => {
        const own = (Array.isArray(assertions) ? assertions : []).filter((a) => a?.leg === leg && a.id === reportedId(row));
        return own.length === 1 && Object.hasOwn(ROW_LETTER, own[0].own) ? ROW_LETTER[own[0].own] : 'H';
    }).join('');
}
/** The only reasons a leg may FAIL, or HOLD, while none of its own rows says so (J8_REASON_CODES). */
const FAILED_WITHOUT_A_ROW = ['unmapped-step-failed', 'leg-setup-failed'];
const HELD_WITHOUT_A_ROW = ['unmapped-step-held'];
function fits(verdict, letters, named) {
    const clean = /^P+$/.test(letters);
    if (verdict === 'PASS') return clean;
    if (verdict === 'FAIL') return letters.includes('F') || FAILED_WITHOUT_A_ROW.some((c) => named.includes(c));
    return verdict === 'HOLD' && !letters.includes('F') && (!clean || HELD_WITHOUT_A_ROW.some((c) => named.includes(c)));
}
/**
 * Whether a summary's letters are one per plan row of every leg and fit that leg's verdict. A PASS leg has only passed rows and a failed
 * row always fails its leg. A leg that failed or held with no such row must name the bounded reason that explains it.
 */
function rowLettersAgree(rows, legs, reasons) {
    return rows !== null && typeof rows === 'object' && !Array.isArray(rows) && sameSet(Object.keys(rows), LEGS) && LEGS.every((leg) => {
        const s = rows[leg];
        return typeof s === 'string' && s.length === rowsForLeg(leg).length && /^[PFHN]+$/.test(s)
            && fits(legs?.[leg], s, Array.isArray(reasons?.[leg]) ? reasons[leg] : []);
    });
}

module.exports = { rowLettersAgree, rowLettersOf, J8_REASON_CODES, READBACK_HOLD_CAUSES, J8_DEFERRED_STEPS: DEFERRED_STEPS, J8_NON_GATING_STEPS: NON_GATING_STEPS,
    J8_PER_LEG_READBACK_STEP: PER_LEG_READBACK_STEP, J8_SUITE, J8_STOP_BEFORE_TAKES, J8_RECEIPT_MAP: MAP, mapJ8Receipt, takesNeverBegan };
