"use strict";
/**
 * The nightly plan, shared by the coordinator's preflight and the protected issuer (Sam 12-17, option B). Pure apart from
 * reading the reviewed catalog modules; no I/O, no network, no authority of its own.
 */
const selector = require('./test-selection.cjs');
const { REQUIRED } = require('./schedule-node-contract.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { CONFIG: SELECTION_CONFIG } = require('./nightly-selection-config.cjs');
const { selectionCatalog, hasEvaluatedRowAdapter } = require('./receipt-subtests.cjs');
const { WRITER_JOBS } = require('./nightly-cleanup-writer-cli.cjs');
const { allowedInFailedLegs, failedLegsTermsProblem, runCoaching } = require('./failed-legs-diagnostic.cjs');

/**
 * The ordered runs that launch exactly `launch`: one per nightly-node.yml leg job, in the workflow's own order (the cleanup
 * writer's job table), with the spec and tests of a dispatched browser run. Null when a launched leg has no job or a job
 * would run only part of its legs (a runner always runs all of them).
 */
function planRuns(launch, { withCoaching = false } = {}) {
    const used = WRITER_JOBS.filter(row => row.legs.some(id => launch.includes(id)));
    if (used.some(row => row.legs.some(id => !launch.includes(id)))) return null;
    if (launch.some(id => !used.some(row => row.legs.includes(id)))) return null;
    return used.map(row => {
        const d = row.dispatchId ? DISPATCHES.find(x => x.id === row.dispatchId) : null;
        return { job: row.job, kind: row.kind, legs: [...row.legs], ...(row.journey ? { journey: row.journey } : {}),
            ...(d ? { dispatch: d.id, spec: d.spec, tests: [...d.tests] } : {}),
            // Failed-legs plans only: the dispatch's reviewed coaching requests, bound by the plan digest (never another count).
            ...(withCoaching && runCoaching(d?.id) > 0 ? { coaching: runCoaching(d.id) } : {}) };
    });
}

const REQUIRED_SHA = /^[a-f0-9]{40}$/;

/**
 * Sam 12-17, option B: the coordinator calls the selector and RECORDS the selected plan. Read-only: recording a plan launches,
 * skips or authorizes nothing; the workflow's jobs are unchanged. `input.request` defaults to {mode:'full'}, whose scope is the
 * reviewed standing nightly legs (schedule-node-contract REQUIRED). Any other request needs an explicit `input.authorized` leg
 * list covering every leg it launches; there is no default authority for a subset. A plan is bound only to a verified served
 * SHA and a first attempt; otherwise the record HOLDs with a fixed reason and no plan.
 */
function selectionRecord({ binding, checkoutSha, input = {} } = {}) {
    const refused = (reason, extra) => ({ state: 'REFUSED', reason, plan: null, ...extra });
    if (input.requestError) return refused('selection-request-invalid');
    const request = input.request ?? { mode: 'full' };
    // Sam 12-17 20:03 option A: ordinary legs offer their reviewed receipt row ids (receipt-subtests.cjs).
    const cat = selectionCatalog();
    if (!cat.ok) return refused(cat.reason);
    const selection = selector.resolveSelection(cat.catalog, request, SELECTION_CONFIG.named);
    if (!selection.ok) return refused(selection.reason, selection.leg || selection.id || selection.tag ? { detail: selection.leg ?? selection.id ?? selection.tag } : {});
    // Sam 12-17: inputs are requests, never authority. Whatever authority is supplied is intersected with the reviewed
    // standing nightly legs, so nothing outside them can be authorized here; a full request with none supplied uses them.
    const supplied = input.authorized ?? (request.mode === 'full' ? [...REQUIRED] : null);
    const authorized = supplied === null ? null : supplied.filter(id => REQUIRED.includes(id));
    if (binding?.state !== 'MATCH' || !REQUIRED_SHA.test(binding.servedSha ?? '')) {
        return { state: 'HOLD', reason: 'served-sha-unbound', plan: null, launch: selection.launch };
    }
    if (input.runId == null) return { state: 'HOLD', reason: 'run-unbound', plan: null, launch: selection.launch };
    const failedLegs = selection.mode === selector.FAILED_LEGS;
    const runs = planRuns(selection.launch, { withCoaching: failedLegs });
    if (!runs) return refused('selection-runner-unavailable', { legs: selection.launch });
    const built = selector.buildPlan({ catalog: cat.catalog, selection, authorized, runs,
        run: { runId: String(input.runId), attempt: input.attempt, sourceSha: checkoutSha, servedSha: binding.servedSha } });
    if (!built.ok) return refused(built.reason, built.legs ? { legs: built.legs } : {});
    // Codex P2 (Sam 12-18): a subset must be able to pass. Refuse it here, before any reservation, when a launched leg has
    // no evaluated-row adapter; its required subtests could only ever be NOT_SET. The full nightly keeps its scope and
    // its parents' strict leg verdict, so this applies to subsets only.
    // The one exception is the reviewed failed-legs diagnostic (failed-legs-diagnostic.cjs): its four coaching legs are judged
    // on their strict same-run leg verdict, exactly as the full nightly judges them; trial, sandbox, billing and J8 legs stay
    // refused there too. Its quota must be the reviewed per-dispatch counts, total the reviewed selection's (4 or 11) and fit
    // one free Gemini day.
    if (built.plan.scope !== 'full') {
        const noRows = built.plan.legs.filter(id => !(failedLegs ? allowedInFailedLegs(id) : hasEvaluatedRowAdapter(id)));
        if (noRows.length) return refused('selection-row-evidence-unavailable', { legs: [...noRows].sort() });
        if (failedLegs) {
            // Bound again on the built plan: the prior report, the reviewed selection and its exact coaching total.
            const problem = failedLegsTermsProblem(built.plan);
            if (problem) return refused(problem);
        }
    }
    return { state: 'PLANNED', reason: null, plan: built.plan };
}

/** The selection input from the job environment. Malformed JSON is a refusal, never a silent full run. */
function selectionInputFromEnv(env = process.env) {
    const parse = (raw) => { try { return { value: JSON.parse(raw) }; } catch { return { error: true }; } };
    const input = {};
    if (env.NIGHTLY_SELECTION) {
        const r = parse(env.NIGHTLY_SELECTION);
        if (r.error || !r.value || typeof r.value !== 'object' || Array.isArray(r.value)) return { requestError: true };
        input.request = r.value;
    }
    if (env.NIGHTLY_AUTHORIZED_LEGS) {
        const r = parse(env.NIGHTLY_AUTHORIZED_LEGS);
        if (r.error || !Array.isArray(r.value) || r.value.some(x => typeof x !== 'string')) return { requestError: true };
        input.authorized = r.value;
    }
    if (/^[1-9]\d{0,15}$/.test(env.GITHUB_RUN_ID ?? '')) input.runId = env.GITHUB_RUN_ID;
    if (/^[1-9]\d{0,3}$/.test(env.GITHUB_RUN_ATTEMPT ?? '')) input.attempt = Number(env.GITHUB_RUN_ATTEMPT);
    return input;
}

module.exports = { selectionRecord, selectionInputFromEnv, planRuns };
