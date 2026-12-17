"use strict";
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const REPO = 'relativityE/speaksharp';
const PARENT = '.github/workflows/nightly-node.yml';
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[1-9][0-9]{0,19}$/;
const PHASES = Object.freeze(['checkout','webhook','renewal','payment_failure','cancellation','continuation']);
const COMMAND = Object.freeze(['deno','run','--config','scripts/billing-qualification/deno.json','--node-modules-dir=auto',
    '--allow-read','--allow-write','--allow-env','--allow-net','--allow-ffi','--allow-sys','scripts/billing-qualification/qualify.ts']);
const SCOPE = 'stripe-test-mode-sandbox';
const OUT = 'weekly-billing-single-account';
const JOINT = Object.freeze(['J2','J9.a']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * Default-off, one exact shared TEST child. The only supported boundary is an explicitly
 * injected local transport. A successful command is one verified account through expiry,
 * recovery, continuation, revocation and checked teardown; it never passes either base leg.
 */
function bindWeeklyQualification({ context, policyBytes, pinnedDigest, transport } = {}) {
    const shell = (outcome, reason, evidence = {}) => ({ receipt: OUT, proofScope: SCOPE,
        sharedBy: [...JOINT], countsAsBaseLegEvidence: false, countsAsDeployedExecution: false, outcome, reason,
        journeyResults: JOINT.map(leg => ({leg, scope:'shared-weekly-billing-test', outcome, reason})), ...evidence });
    const refuse = reason => ({ admitted: false, async read() { return shell('HOLD', reason); } });
    if (context?.repo !== REPO || context.workflow !== PARENT ||
        !SHA.test(context.releaseSha ?? '') || !ID.test(String(context.parentRunId ?? '')) || context.attempt !== 1 ||
        !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T03:00:00Z$/.test(context.slot ?? '') ||
        !Buffer.isBuffer(policyBytes) || policyBytes.length > 8192 || sha256(policyBytes) !== pinnedDigest ||
        transport?.kind !== 'in-process-disposable' || typeof transport.execute !== 'function') return refuse('weekly-qualification-authority-unverified');
    const scope = Object.freeze({ ...context });
    const trusted = {
        schema: 'nightly-weekly-billing-admission/v1', context: scope, billingMode: 'test',
        execution: 'fixture-only', childWorkflow: PARENT, childJob: OUT, command: COMMAND, legs: JOINT,
    };
    try {
        if (!isDeepStrictEqual(JSON.parse(policyBytes.toString('utf8')), trusted)) return refuse('weekly-qualification-scope-mismatch');
    } catch {
        return refuse('weekly-qualification-authority-unreadable');
    }
    const execute = transport.execute;
    let result;
    const one = async () => {
        try {
            const child = await execute({ context: scope, command: COMMAND, childJob: OUT, billingMode: 'test' });
            if (!isDeepStrictEqual(child?.context, scope) || child?.job !== OUT || child?.workflow !== PARENT ||
                String(child?.childRunId ?? '') !== String(scope.parentRunId) || child?.childAttempt !== scope.attempt || child?.checkoutSha !== scope.releaseSha ||
                child?.billingMode !== 'test' || child?.status !== 'completed') return shell('HOLD', 'weekly-child-identity-mismatch');
            if (child.conclusion !== 'success' || child.exitCode !== 0) return shell('HOLD', 'weekly-command-or-cleanup-not-proven');
            if (!Buffer.isBuffer(child.stdout) || child.stdout.length > 65536 || sha256(child.stdout) !== child.stdoutDigest) {
                return shell('HOLD', 'weekly-summary-unbound');
            }
            const summaries = child.stdout.toString('utf8').split(/\r?\n/).filter(l => l.trim().startsWith('{'));
            if (summaries.length !== 1 || !isDeepStrictEqual(JSON.parse(summaries[0]), {
                result: 'PASSED', mode: 'test', livemode: false, phases: PHASES,
            })) return shell('HOLD', 'weekly-test-summary-incomplete');
            // qualify.ts emits this only after runner.ts checked the complete lifecycle and verified clock deletion.
            return shell('PASS', 'one-account-test-clock-lifecycle-and-cleanup-proven', {
                releaseSha: scope.releaseSha, parentRunId: scope.parentRunId, childRunId: child.childRunId,
                childAttempt: 1, phases: [...PHASES], recovery: 'verified-before-continuation', cleanup: 'verified-before-success',
            });
        } catch {
            return shell('HOLD', 'weekly-child-proof-unreadable');
        }
    };
    return { admitted: true, read(leg) {
        if (!JOINT.includes(leg)) return Promise.resolve(shell('HOLD', 'not-a-weekly-qualification-owner'));
        result ??= one();
        return result;
    } };
}
module.exports = { bindWeeklyQualification, COMMAND, PHASES };
