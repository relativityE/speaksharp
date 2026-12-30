"use strict";
/**
 * What a selected nightly would really launch, in plain terms, before anyone approves it. It is computed by the planner that the protected
 * issuer uses, so the preview and the run cannot differ. It grants nothing, reads no secret and starts nothing.
 */
const { selectionRecord } = require('./nightly-plan.cjs');
const { REQUIRED } = require('./schedule-node-contract.cjs');
const { TEST_SEP } = require('./test-selection.cjs');
const { checkpointSteps } = require('./checkpoint-steps.cjs');
const { failedLegsQuota } = require('./failed-legs-diagnostic.cjs');

const SHA = 'a'.repeat(40);

/**
 * {ok:true, preview} or {ok:false, reason, detail}. `authorized` is optional; when given it must cover every leg that would launch, and a
 * missing one is named. The run id and commits are placeholders: they change the plan's digest, never its scope.
 */
function selectionPreview({ request, authorized } = {}) {
    if (!request || typeof request !== 'object' || request.mode === 'full') return { ok: false, reason: 'preview-needs-a-selection' };
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: SHA }, checkoutSha: SHA,
        input: { request, authorized: [...REQUIRED], runId: '1', attempt: 1 } });
    if (r.state !== 'PLANNED') {
        const { state: _state, reason, plan: _plan, ...detail } = r;
        return { ok: false, reason, ...(Object.keys(detail).length ? { detail } : {}) };
    }
    const { plan } = r;
    if (authorized !== undefined) {
        const missing = plan.legs.filter(id => !authorized.includes(id));
        if (missing.length) return { ok: false, reason: 'plan-scope-not-authorized', detail: { legs: missing } };
    }
    const whole = id => plan.requestedLegs.includes(id) && !plan.reportFilters.includes(id);
    const why = id => (plan.requestedLegs.includes(id) ? 'selected' : plan.companions?.includes(id) ? 'shares-a-run-with-a-selected-leg' : 'needed-by-a-selected-leg');
    const picked = plan.tests.filter(t => plan.reportFilters.includes(t.split(TEST_SEP)[0]));
    const quota = failedLegsQuota(plan.runs);
    return { ok: true, preview: {
        scope: 'subset-only-never-counts-as-the-full-nightly',
        judged: { wholeLegs: plan.requestedLegs.filter(whole), checks: picked },
        launches: plan.runs.map(run => {
            const steps = run.dispatch ? checkpointSteps(plan, run.dispatch) : null;
            return { job: run.job, legs: run.legs.map(leg => ({ leg, why: why(leg) })),
                journey: steps === null ? 'whole-journey' : 'stops-once-the-picked-checks-and-their-account-setup-are-recorded',
                cleanup: 'required', ...(run.coaching ? { coachingRequestsAtMost: run.coaching } : {}) };
        }),
        notSelected: REQUIRED.filter(id => !plan.legs.includes(id)),
        authorizeLegs: [...plan.legs],
        coaching: { requestsAtMost: quota.coachingRequests, dailyLimit: quota.geminiDailyRequests },
    } };
}

if (require.main === module) {
    // node selection-preview.cjs '<json request>' ['<json authorized legs>']
    const [request, authorized] = process.argv.slice(2).map(x => JSON.parse(x));
    const r = selectionPreview({ request, ...(authorized === undefined ? {} : { authorized }) });
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    if (!r.ok) process.exitCode = 1;
}

module.exports = { selectionPreview };
