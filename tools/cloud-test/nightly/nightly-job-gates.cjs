"use strict";
/**
 * The exact `needs:` and `if:` of every leg job in .github/workflows/nightly-node.yml (Sam 12-17, option B). Pure.
 *
 * `needs:` (waitsOn) is ORDER and PACING only: who runs after whom. It never decides whether a leg may start.
 *
 * `if:` (gateFor) is: the issuer admitted a full-once run, the reviewed plan (`plan_legs`) selects the leg, the run was not
 * cancelled, and every CONTAINMENT term below holds. PO 12-25 09:55Z: "All 23 nightly legs must execute. If a leg cannot
 * prove its cleanup, the later legs still run, the whole run is INVALID and never PASS, and the next run stays refused until
 * recovery is proved." review: isolation by construction; where containment can't be proved, fail closed, but only on the
 * shared resource that is actually uncertain, never on any earlier failure.
 *
 * Isolation by construction, so no production leg waits on another leg's proof (G1-G4, G6):
 *   - account: every production leg signs up its own run-owned account under a run-unique address (label, clock stamp, run
 *     id: rwtJourney.ts newDisposableEmail, rwtParentWitness.ts parentReservedEmail; J4.a: account-reservation.cjs) and never
 *     reads or reuses another leg's; the one-instance lock and the recording mutex are keyed by user id
 *     (20261203180000_strict_app_instance.sql active_app_instance PRIMARY KEY user_id); feedback fences are keyed per run and
 *     case. J1.a-J1.d and J8.a-J8.c share an account INSIDE one job, so they stand or fall together there.
 *   - release identity: every leg checks the served build itself before it does anything (hosted-ordinary-entry.cjs,
 *     hosted-coaching-entry.cjs, hosted-trial-browser-cli.cjs, hosted-stripe-admission.cjs) and again before scoring,
 *     so a drift refuses that leg on its own evidence, not on a neighbour's.
 *   - credentials: each job is given only its own named secrets (nightly-child-secrets.test.cjs) and checks them itself
 *     (require-credentials-cli.cjs); no job can change what another job receives.
 * A leg whose cleanup is unproven still runs nothing on anyone else's resource; its own record reads unproven, so the report
 * reads INVALID (hosted-nightly-report.cjs invalidLegs) and the next night's issuer refuses until a bound recovery clears it
 * (nightly-cleanup-record.cjs, prior-cleanup-gate.cjs: G19). Unchanged.
 *
 * The one resource a leg cannot own by construction is the ONE Stripe test account the Stripe lane shares, with account-wide
 * before/after checks (G5, G14). Those terms stay: a Stripe leg starts only on its own lane predecessors' proof that they left
 * that account clean (`stripe_clean`, leg-proof.cjs stripeProof). A predecessor's local stack ran on its own ephemeral runner,
 * so a stack that failed to start or was not proven destroyed no longer refuses the next Stripe leg; it still makes its own
 * record unproven (the run reads INVALID; the next night is refused until recovery). Real Stripe residue refuses J2/J9.a.
 *
 * Layout A (PO 12-22 00:33Z, the review's go 01:22Z): J1 then J1.e, then three lanes side by side, each one job after another:
 * coaching (J3.a, J3.b, J8, then J6), ordinary (J4.a to J7.c) and Stripe test mode (J1.f/J7.d, J2, J9.a), which is the only
 * lane that calls the local-stack workflow and so the only one inside its stripe-commercial-lifecycle concurrency group.
 * A lane job waits on J1, J1.e and every earlier job of its own lane, and on nothing in another lane.
 *
 * J6 (PO 12-25, 60-minute limit): J6 used to run alone after every lane and wait on every leg's proof. Its narrower scope is
 * proven: it signs up its own run-owned account, its one-instance lock is the account's own row (active_app_instance PRIMARY
 * KEY user_id, ON DELETE CASCADE), every read in its spec is filtered by its own user id or its own take's id, and it makes
 * no coaching request (regression-sequence.cjs J6 coaching: 0). So nothing another leg leaves can reach it, and it needs no
 * slot of its own. It
 * runs at the end of the coaching lane, the production lane that finishes first (run 51690450753: 00:49:59 against the
 * ordinary lane's 00:53:35), so it adds no production browser beside the two lanes already running and stays off the
 * critical path; the coaching peak is unchanged because J6 sends nothing to the coaching provider.
 *
 * The job table is the cleanup writer's (WRITER_JOBS), so jobs and their legs have one source; the lanes below must
 * name every one of its jobs exactly once (checked at load). Adding a leg job is a workflow edit, a WRITER_JOBS row and a
 * place in LAYOUT.
 */
const { WRITER_JOBS } = require('./nightly-cleanup-writer-cli.cjs');
const { SEPARABLE_LEGS } = require('./test-selection.cjs');

const ISSUER = 'reviewed-browser-issuer';
const I = `needs.${ISSUER}.outputs`;
const selected = (leg) => `contains(fromJSON(${I}.plan_legs), '${leg}')`;
/** Every leg job, in the writer's record order, with the one leg that selects it (a job always runs all its legs together). */
const LEG_JOBS = Object.freeze(WRITER_JOBS.map(row => Object.freeze({ job: row.job, leg: row.legs[0], legs: [...row.legs] })));

const LAYOUT = Object.freeze({
    prefix: Object.freeze(['coaching-j1', 'trial-j1-e']),
    // G10 (Dec 25): J1.c and J1.d each on their own run-owned account, beside J1 (they wait on nothing but the issuer, so a J1
    // stop never stops them, and they add nothing to the spine). No job waits on them; each runs on its own account.
    beside: Object.freeze(['ordinary-j1-c', 'ordinary-j1-d']),
    lanes: Object.freeze({
        coaching: Object.freeze(['coaching-j3-a', 'coaching-j3-b', 'coaching-j8', 'ordinary-j6']),
        ordinary: Object.freeze(['ordinary-j4-a', 'ordinary-j4-b', 'ordinary-j5-a', 'ordinary-j5-b', 'ordinary-j5-c',
            'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c']),
        stripe: Object.freeze(['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a']),
    }),
});
const LANE_JOBS = Object.freeze(Object.values(LAYOUT.lanes).flat());
const LAYOUT_JOBS = Object.freeze([...LAYOUT.prefix, ...LAYOUT.beside, ...LANE_JOBS]);
{
    const want = LEG_JOBS.map(j => j.job).sort();
    if (new Set(LAYOUT_JOBS).size !== LAYOUT_JOBS.length || JSON.stringify([...LAYOUT_JOBS].sort()) !== JSON.stringify(want))
        throw new Error('nightly layout must name every leg job exactly once');
}

/** The lane a job runs in: 'prefix', 'beside' or a lane name; null for a job that is not a leg job. */
function laneOf(job) {
    if (LAYOUT.prefix.includes(job)) return 'prefix';
    if (LAYOUT.beside.includes(job)) return 'beside';
    return Object.entries(LAYOUT.lanes).find(([, jobs]) => jobs.includes(job))?.[0] ?? null;
}

/** The leg jobs `job` waits on, in a fixed order (prefix, then its own lane's earlier jobs). */
function waitsOn(job) {
    const lane = laneOf(job);
    if (lane === null) return null;
    if (lane === 'prefix') return LAYOUT.prefix.slice(0, LAYOUT.prefix.indexOf(job));
    if (lane === 'beside') return [];
    const own = LAYOUT.lanes[lane];
    return [...LAYOUT.prefix, ...own.slice(0, own.indexOf(job))];
}

function needsFor(job) {
    const before = waitsOn(job);
    return before === null ? null : [ISSUER, ...before];
}

const legOf = (job) => LEG_JOBS.find(j => j.job === job).leg;

/**
 * The shared resources a job cannot own by construction: for each, the earlier jobs whose uncertainty about it would reach
 * this job, and the output of that job that proves it left the resource clean. Only the Stripe lane is here.
 */
const CONTAINMENT = Object.freeze({
    'sandbox-j2': Object.freeze([
        Object.freeze({ resource: 'stripe-test-account', from: 'sandbox-deletion', output: 'stripe_clean' })]),
    'sandbox-j9-a': Object.freeze([
        Object.freeze({ resource: 'stripe-test-account', from: 'sandbox-deletion', output: 'stripe_clean' }),
        Object.freeze({ resource: 'stripe-test-account', from: 'sandbox-j2', output: 'stripe_clean' })]),
});
{
    for (const [job, terms] of Object.entries(CONTAINMENT))
        if (!waitsOn(job) || terms.some(t => !waitsOn(job).includes(t.from)))
            throw new Error('a containment term must name a job its job already waits on');
}
const containmentOf = (job) => CONTAINMENT[job] ?? [];
/** The closed report reason for a job its containment refused: named by the shared resource that was not proven clean. */
const REFUSAL_REASONS = Object.freeze({ 'stripe-test-account': 'refused-shared-stripe-not-proven-clean' });
const refusalReason = (job) => REFUSAL_REASONS[containmentOf(job)[0]?.resource] ?? 'refused-predecessor-not-proven-safe';
/** Every output a gate can read, plus next_safe (each job still writes it for the cleanup record). */
const PROOF_OUTPUTS = Object.freeze([...new Set(['next_safe', ...Object.values(CONTAINMENT).flat().map(c => c.output)])]);

/** The plan selected a leg of `job`. One leg stands for the whole job, except the deletion job, whose two legs a selection may launch alone. */
const jobLegs = (job) => (job === 'sandbox-deletion' ? SEPARABLE_LEGS : [legOf(job)]);
const selectedJob = (job) => (jobLegs(job).length === 1 ? selected(legOf(job)) : `(${jobLegs(job).map(selected).join(' || ')})`);

function gateFor(job) {
    const before = waitsOn(job);
    if (before === null) return null;
    const terms = [...(before.length === 0 ? [] : ['!cancelled()']), `${I}.run_mode == 'full-once'`, `${I}.admitted == 'true'`,
        selectedJob(job),
        ...containmentOf(job).map(c => `(!${selectedJob(c.from)} || needs.${c.from}.outputs.${c.output} == 'true')`)];
    return terms.join(' && ');
}

module.exports = { ISSUER, LEG_JOBS, LAYOUT, LAYOUT_JOBS, CONTAINMENT, PROOF_OUTPUTS, containmentOf, laneOf, waitsOn, needsFor, gateFor, selected };

/**
 * The selected jobs that refused `job` under its own gate (gateFor): every containment term whose job the plan selected and
 * whose proving output is not exactly 'true'. Pure, and the same terms as gateFor, so the report can name WHY a leg did not run
 * instead of a quiet NOT RUN. `outputs`: job name → { output: value } as GitHub gives them (toJSON(needs)); `nextSafe`: job
 * name → its next_safe output alone (the older shape, read for next_safe terms when `outputs` has no such entry). Absent or
 * '' when the job was skipped or never wrote it. Empty when nothing refused it; null for a job that is not a leg job.
 */
function refusedBy(job, { planLegs, nextSafe, outputs } = {}) {
    const before = waitsOn(job);
    if (before === null) return null;
    const plan = Array.isArray(planLegs) ? planLegs : [];
    const value = (c) => outputs?.[c.from]?.[c.output] ?? (c.output === 'next_safe' ? nextSafe?.[c.from] : undefined) ?? '';
    return [...new Set(containmentOf(job).filter(c => jobLegs(c.from).some(id => plan.includes(id)) && value(c) !== 'true').map(c => c.from))];
}

module.exports.refusedBy = refusedBy;
module.exports.legOf = legOf;
module.exports.refusalReason = refusalReason;
module.exports.REFUSAL_REASONS = REFUSAL_REASONS;
