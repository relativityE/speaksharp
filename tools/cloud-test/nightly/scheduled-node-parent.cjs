"use strict";
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { wiringManifest } = require('./schedule-ordinary-bridge.cjs');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { runFixtureCarrier } = require('./schedule-fixture-carrier.cjs');
const { REQUIRED, modeFor } = require('./schedule-node-contract.cjs');
const { bindWeeklyQualification } = require('./weekly-billing-single-account.cjs');
const { NIGHTLY, preflightMatches, trustedNightlyKickoff } = require('./release-binding-policy.cjs');
const { createScheduledOrdinaryTransport } = require('./schedule-ordinary-transport.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { REPO, WORKFLOW_PATH } = require('./regression-live-executor.cjs');
const { selectionRecord, selectionInputFromEnv } = require('./nightly-plan.cjs');

const PLANNED_PARENT = '.github/workflows/nightly-node.yml';
const REQUIRED_SHA = /^[a-f0-9]{40}$/;
const denied = reason => ({ admitted: false, reason, dispatched: false });
const verifyExact = (bytes, digest, expected) => Buffer.isBuffer(bytes) && bytes.length <= 8192 &&
    createHash('sha256').update(bytes).digest('hex') === digest && isDeepStrictEqual(JSON.parse(bytes.toString('utf8')), expected);
const requiredPorts = ['readOccurrence', 'readRelease', 'discoverTrustedServed', 'readReviewedAdmission', 'claimOccurrence', 'bindFixtureTransport'];

/**
 * Default-off entrypoint for the scheduled Node parent.
 * The production boundary has no implementation or installed authority: do not infer it from env, CLI, or
 * the older AHT workflow. Test injection is explicitly disposable, and never calls a default transport.
 */
async function runScheduledNodeParent(boundary) {
    if (!boundary) return denied('scheduled-node-production-admission-not-installed');
    if (boundary.kind !== 'sandbox-fixture' || !requiredPorts.every(k => typeof boundary[k] === 'function')) {
        return denied('scheduled-node-boundary-unverified');
    }
    let occurrence, authority, servedSha;
    const viewRelease = boundary.readRelease;
    try {
        occurrence = await boundary.readOccurrence();
        if (occurrence?.repo !== REPO || occurrence.workflow !== PLANNED_PARENT || occurrence.name !== 'schedule' ||
            occurrence.ref !== 'refs/heads/main' || occurrence.refProtected !== true || occurrence.attempt !== 1 ||
            !/^[1-9][0-9]{0,19}$/.test(String(occurrence.runId ?? '')) ||
            !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T03:00:00Z$/.test(occurrence.slot ?? '') || !REQUIRED_SHA.test(occurrence.sha ?? '')) {
            return denied('scheduled-node-occurrence-unverified');
        }
        occurrence = Object.freeze({ ...occurrence });
        const release = await viewRelease();
        servedSha = release?.served;
        if (!await trustedNightlyKickoff({ discover: boundary.discoverTrustedServed, releaseSha: servedSha, orchestrationSha: occurrence.sha })) {
            return denied('scheduled-node-release-unverified');
        }
        authority = await boundary.readReviewedAdmission(occurrence, { servedSha });
        if (authority?.scope !== 'offline-disposable-contract' || authority?.providerScope !== 'stub-only' ||
            authority?.billingScope !== 'stripe-test-mode-sandbox' || !isDeepStrictEqual(authority?.requiredLegs, REQUIRED) ||
            authority.runId !== occurrence.runId || authority.slot !== occurrence.slot || authority.sha !== servedSha || authority.orchestrationSha !== occurrence.sha ||
            !verifyExact(authority.policyBytes, authority.policyDigest, {
                mode: 'offline-disposable-contract', slot: occurrence.slot, sha: servedSha,
                adapters: REQUIRED.map(id => ({ id, mode: modeFor(id) })),
            }) || !verifyExact(authority.transportBytes, authority.transportDigest, {
                mode: 'offline-disposable-contract', repository: REPO, workflow: WORKFLOW_PATH,
                releaseSha: servedSha, orchestrationSha: occurrence.sha, slot: occurrence.slot, attempt: 1, dispatches: DISPATCHES.map(d => d.id), provider: 'stub-only',
            })) {
            return denied('scheduled-node-exact-admission-missing');
        }
    } catch {
        return denied('scheduled-node-review-unreadable');
    }
    // Kept after verification; this hook is fixture-only. A real production boundary must not be loaded on HOLD.
    try {
        const binding = await boundary.bindFixtureTransport(occurrence);
        if (binding?.fixture?.kind !== 'in-process-disposable' ||
            !['trial', 'deletion', 'billing'].every(k => typeof binding.fixture[k] === 'function')) {
            return denied('scheduled-node-required-transport-missing');
        }
        const event = { name: occurrence.name, ref: occurrence.ref, attempt: occurrence.attempt, slot: occurrence.slot, sha: servedSha, orchestrationSha: occurrence.sha };
        const transport = createScheduledOrdinaryTransport({ event, authorization: authority.transportBytes,
            pinnedScopeDigest: authority.transportDigest, ports: binding.ordinaryPorts, workDir: binding.workDir, releasePolicy: NIGHTLY });
        if (!transport.admitted) return denied(transport.reason);
        const weekly = authority.weekly === undefined ? null : bindWeeklyQualification({
            context: { repo: REPO, workflow: PLANNED_PARENT, releaseSha: servedSha,
                parentRunId: occurrence.runId, slot: occurrence.slot, attempt: occurrence.attempt },
            policyBytes: authority.weekly?.policyBytes, pinnedDigest: authority.weekly?.digest,
            transport: binding.weeklyFixtureTransport,
        });
        if (weekly && !weekly.admitted) return denied('scheduled-node-weekly-test-only-admission-missing');
        const result = await runFixtureCarrier({ event, policyBytes: authority.policyBytes, pinnedPolicyDigest: authority.policyDigest,
            viewRelease, releasePolicy: NIGHTLY, claimOccurrence: slot => boundary.claimOccurrence({ repo: REPO, workflow: PLANNED_PARENT, slot }),
            fixture: { ...binding.fixture, ordinaryArtifact: transport.ordinaryArtifact } });
        if (!result.admitted) return { ...result, dispatched: false };
        result.releaseBinding = { policy: NIGHTLY, servedSha, orchestrationSha: occurrence.sha };
        if (weekly && !result.stop) {
            const current = await viewRelease().catch(() => null);
            if (!preflightMatches(NIGHTLY, current, servedSha)) {
                return { ...result, stop: 'release-drift-before-weekly-billing', runId: occurrence.runId };
            }
            const evidence = await weekly.read('J2');
            const post = await viewRelease().catch(() => null);
            if (!preflightMatches(NIGHTLY, post, servedSha)) {
                return { ...result, stop: 'release-drift-after-weekly-billing', runId: occurrence.runId };
            }
            return { ...result, runId: occurrence.runId, sharedBillingQualification: evidence };
        }
        return { ...result, runId: occurrence.runId };
    } catch {
        return denied('scheduled-node-transport-unreadable');
    }
}

/** Read-only deployment observation and wiring report. An identity match never enables runtime. */
async function buildManualPreflight({ expectedSha, checkoutSha, readServed, selection } = {}) {
    const valid = REQUIRED_SHA.test(expectedSha ?? '') && REQUIRED_SHA.test(checkoutSha ?? '');
    let binding = { state: 'HOLD', reason: valid ? 'checkout-sha-mismatch' : 'release-binding-missing', servedSha: null };
    if (valid && expectedSha === checkoutSha) {
        try {
            const observation = await readServed(expectedSha);
            if (observation?.allowed && observation.releaseSha === expectedSha) {
                binding = { state: 'MATCH', reason: null, servedSha: expectedSha };
            } else {
                const seen = REQUIRED_SHA.test(observation?.observedSha ?? '') ? observation.observedSha : null;
                binding = { state: 'HOLD', reason: seen ? 'served-sha-mismatch' : 'served-sha-unverified', servedSha: seen };
            }
        } catch {
            binding = { state: 'HOLD', reason: 'served-sha-unverified', servedSha: null };
        }
    }
    return preflightReport({ expectedSha, checkoutSha, binding, selection });
}

/** Discovery for normal nightly use. A compatible prior deploy is not an error or runtime permission. */
async function buildDeployedPreflight({ checkoutSha, discover, isAncestor, selection } = {}) {
    let binding;
    if (!REQUIRED_SHA.test(checkoutSha ?? '') || typeof discover !== 'function' || typeof isAncestor !== 'function') {
        binding = { state:'HOLD', reason:'release-binding-missing', servedSha:null };
    } else {
        try {
            const found = await discover();
            if (found?.allowed !== true || found.state !== 'SERVED' || !REQUIRED_SHA.test(found.releaseSha ?? '')) {
                binding = { state:'HOLD', reason:found?.reason ?? 'served-sha-unverified', servedSha:null };
            } else if (!await isAncestor(found.releaseSha, checkoutSha)) {
                binding = { state:'HOLD', reason:'served-release-not-ancestor-of-checkout', servedSha:found.releaseSha };
            } else {
                binding = { state:'MATCH', reason:null, servedSha:found.releaseSha };
            }
        } catch {
            binding = { state:'HOLD', reason:'serving-lineage-unreadable', servedSha:null };
        }
    }
    return preflightReport({ checkoutSha, binding, selection });
}

function preflightReport({ expectedSha, checkoutSha, binding, selection }) {
    const manifest=wiringManifest();
    const legs=manifest.flatMap(row=>row.subtests);
    return {
        schema: 'speaksharp/nightly-node-preflight/v1', mode: 'read-only-preflight',
        admission: 'HOLD', reason: 'production-admission-not-installed', scheduled: false, dispatched: false,
        expectedSha: REQUIRED_SHA.test(expectedSha ?? '') ? expectedSha : null,
        checkoutSha: REQUIRED_SHA.test(checkoutSha ?? '') ? checkoutSha : null,
        binding, required: REQUIRED.length, executed: 0,
        protectedDependencies: [
            'trusted exact scheduled occurrence and reviewed standing admission issuer',
            'durable once-only occurrence claim under the scheduled parent',
            'vetted exact-child GitHub dispatch/attempt/receipt access and owned live runtime',
            'provider spend boundary or reviewed no-spend split for shared J1 and J3.b; exact J1.a/b row attribution',
            'approved J1.e browser/fresh auth/expiry/cleanup and reserved server-probe runtime',
            'approved Stripe TEST-only child runners and trusted receipts, including the one-account weekly command; no J9.b live payment',
        ],
        sourceWiring: {
            stagedDisabledBrowser: legs.filter(row=>row.route==='staged-disabled-browser').map(row=>row.id),
            missingHosted: legs.filter(row=>row.route==='missing-hosted-route').map(row=>row.id),
            excluded: legs.filter(row=>row.route==='excluded').map(row=>row.id),
        },
        journeys: manifest.map(({journey, subtests}) => ({ journey, subtests: subtests.map(row => ({
            ...row, required: row.scope !== 'excluded', outcome: 'NOT RUN',
        })) })),
        selection: selectionRecord({ binding, checkoutSha: REQUIRED_SHA.test(checkoutSha ?? '') ? checkoutSha : null, input: selection }),
    };
}

if (require.main === module) {
    const preflight = process.argv.length === 3 && process.argv[2] === 'preflight';
    const loadReleasePolicy = () => import(pathToFileURL(path.resolve(__dirname, '../../../scripts/production-release-policy.mjs')).href);
    const selection = preflight ? selectionInputFromEnv() : undefined;
    const result = !preflight ? runScheduledNodeParent() : process.env.NIGHTLY_EXPECTED_RELEASE_SHA ? buildManualPreflight({
        expectedSha: process.env.NIGHTLY_EXPECTED_RELEASE_SHA, checkoutSha: process.env.NIGHTLY_CHECKOUT_SHA, selection,
        async readServed(sha) {
            const policy = await loadReleasePolicy();
            return policy.verifyServedRelease(sha);
        },
    }) : buildDeployedPreflight({
        checkoutSha: process.env.NIGHTLY_CHECKOUT_SHA, selection,
        async discover() { return (await loadReleasePolicy()).discoverServedRelease(); },
        isAncestor(servedSha, checkoutSha) {
            const run = args => execFileSync('git', args, { timeout:10000, stdio:['ignore','pipe','ignore'] });
            if (run(['rev-parse','HEAD']).toString().trim() !== checkoutSha) return false;
            try { run(['merge-base','--is-ancestor',servedSha,checkoutSha]); return true; }
            catch { return false; }
        },
    });
    result.then(value => {
        process.stdout.write(`${JSON.stringify(value, null, preflight ? 2 : 0)}\n`);
        if (!preflight) process.exitCode = 78;
    });
}

module.exports = { PLANNED_PARENT, buildManualPreflight, buildDeployedPreflight, runScheduledNodeParent, selectionRecord, selectionInputFromEnv };
