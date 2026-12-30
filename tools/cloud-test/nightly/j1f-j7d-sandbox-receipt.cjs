"use strict";
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const LEGS = ['J1.f', 'J7.d'];
const SCOPE = 'stripe-test-mode-sandbox';
const HISTORICAL_PATH = '.github/workflows/account-deletion-local-stack.yml';
const CONSOLIDATED_PATH = '.github/workflows/billing-local-stack-journey.yml';
const CONSOLIDATED_JOB = 'account deletion J1.f + J7.d (local stack, test mode)';
const REPO = 'relativityE/speaksharp';
const FILES = {
    raw: 'test-results/account-deletion/account-deletion-receipt.json',
    identity: 'billing-local-stack-identity.json',
    destruction: 'billing-local-stack-destroyed.json',
    combined: 'account-deletion-combined.json',
    checksum: 'account-deletion-combined.sha256',
};
const hold = reason => ({ proofScope: SCOPE, countsAsDeployedExecution: false,
    legs: Object.fromEntries(LEGS.map(id => [id, {outcome: 'HOLD', reason}])) });

/**
 * Read-only adapter for an already downloaded, explicitly bound account-deletion workflow artifact.
 * run/steps come from the trusted exact-attempt reader, not from the artifact file. The sha256 inside
 * the archive is a consistency check, not authentication. This never dispatches or awards deployed credit.
 */
async function scoreSandboxDeletion({ expected, run, steps, files } = {}) {
    const id = String(expected?.runId ?? '');
    const attempt = String(expected?.attempt ?? '');
    const verifiedLane = run?.path === HISTORICAL_PATH ||
        (run?.path === CONSOLIDATED_PATH && run.jobName === CONSOLIDATED_JOB);
    if (!/^[1-9][0-9]{0,19}$/.test(id) || !/^[1-9][0-9]{0,5}$/.test(attempt) ||
        !/^[a-f0-9]{40}$/.test(expected?.sha ?? '') || run?.repo !== REPO || !verifiedLane ||
        run.event !== 'workflow_dispatch' || run.status !== 'completed' || run.branch !== 'main' ||
        String(run.id) !== id || String(run.attempt) !== attempt || run.headSha !== expected.sha ||
        run.artifactName !== `account-deletion-local-stack-${id}`) return hold('sandbox-run-identity-mismatch');
    if (!(files instanceof Map)) return hold('sandbox-artifact-missing');
    const get = k => {
        const val = files.get(FILES[k]);
        if (!Buffer.isBuffer(val) || val.length > 65536 || val.length === 0) throw new Error('missing or oversized receipt');
        return val;
    };
    try {
        const combinedBytes = get('combined');
        const hash = createHash('sha256').update(combinedBytes).digest('hex');
        if (get('checksum').toString('utf8').trimEnd() !== `${hash}  ${FILES.combined}`) {
            return hold('sandbox-combined-digest-mismatch');
        }
        const read = k => JSON.parse(get(k).toString('utf8'));
        const { finaliseDeletionReceipt } = await import(pathToFileURL(path.resolve(__dirname,
            '../../../tests/billing/user-journey/deletionReceipt.mjs')).href);
        const output = finaliseDeletionReceipt(read('raw'), steps, { release: expected.sha,
            stackRun: `billing-local-stack-${id}-${attempt}`, identity: read('identity'), destruction: read('destruction') });
        if (!isDeepStrictEqual(output, read('combined'))) return hold('sandbox-combined-rescore-mismatch');
        return { proofScope: SCOPE, countsAsDeployedExecution: false, legs: Object.fromEntries(LEGS.map(leg => [leg,
            output.legs[leg] === 'PASSED' ? {outcome: 'PASS', reason: 'sandbox-pre-teardown-deletion-verified'}
                : {outcome: 'HOLD', reason: [...output.defects.run, ...output.defects[leg]].join('; ') || 'sandbox-teardown-not-verified'},
        ])) };
    } catch {
        return hold('sandbox-artifact-unreadable');
    }
}

/**
 * The deletion legs' facts for the per-check report (planned-checks.cjs FACT_ROWS), each read from the leg's own raw account record; a
 * missing defect code is never evidence (Sam, 30 Dec). The caller binds the files to its run. Here: the combined receipt's checksum,
 * the trusted finaliser's rescore of the raw receipt with the stack's identity and destruction, and the raw receipt's current schema.
 * Any of those missing gives no facts, so every check stays NOT_PROVEN. A FAIL is a value that was read and is wrong; a PASS also needs
 * the browser test itself to have passed and all three teardown proofs. No leg verdict reads these.
 */
async function deletionFacts({ files, sha, stackRun, legs } = {}) {
    try {
        const get = k => {
            const bytes = files.get(FILES[k]);
            if (!Buffer.isBuffer(bytes) || bytes.length > 65536 || bytes.length === 0) throw new Error('missing or oversized receipt');
            return bytes;
        };
        const read = k => JSON.parse(get(k).toString('utf8'));
        if (get('checksum').toString('utf8').trimEnd() !== `${createHash('sha256').update(get('combined')).digest('hex')}  ${FILES.combined}`) return {};
        const { finaliseDeletionReceipt, DELETION_ACCOUNT_KEYS, DELETION_LEGS, DELETION_RECEIPT_SCHEMA, RESIGNUP_LEG, RESIGNUP_PATHS } = await import(pathToFileURL(
            path.resolve(__dirname, '../../../tests/billing/user-journey/deletionReceipt.mjs')).href);
        const raw = read('raw'), combined = read('combined');
        if (raw?.schema !== DELETION_RECEIPT_SCHEMA) return {};
        const step = proof => (proof === 'PASSED' ? 'success' : 'failure');
        const journeyPassed = Array.isArray(combined?.defects?.run) && !combined.defects.run.includes('journey_step_failed');
        const output = finaliseDeletionReceipt(raw, { journeys: journeyPassed ? 'success' : 'failure', stackStopped: step(combined.stackStopped),
            stackDestroyed: step(combined.stackDestroyed), stripeClean: step(combined.stripeFixturesRemoved) },
        { release: sha, stackRun, identity: read('identity'), destruction: read('destruction'), legs });
        if (!isDeepStrictEqual(output, combined) || output.defects.run.some(d => d !== 'journey_step_failed')) return {};
        const sound = journeyPassed && ['stackStopped', 'stackDestroyed', 'stripeFixturesRemoved'].every(k => output[k] === 'PASSED');
        const word = (right, wrong) => (wrong ? 'FAIL' : right && sound ? 'PASS' : 'NOT RUN');
        const facts = {};
        for (const leg of LEGS) {
            const [a, ...others] = raw.accounts.filter(x => x?.leg === leg);
            if (!a || others.length || !isDeepStrictEqual(Object.keys(a).sort(), [...DELETION_ACCOUNT_KEYS]) || a.route !== DELETION_LEGS[leg] ||
                !/^[0-9a-f]{64}$/.test(a.accountRef)) continue;
            facts[leg] = {
                owner: word(a.ownerBound === true, a.ownerBound === false),
                pages: word(a.pagesClosed === true, a.pagesClosed === false),
                // Before the person opens the deletion link the account is still there by design, so nothing before that is a FAIL.
                deletion: word(a.entryReached === true && a.verificationObserved === true && a.terminalUi === 'deleted' && a.closurePhase === 'completed' &&
                    a.authUserAbsent === true && a.residueVerified === true && a.signInRefused === true && a.retainedData === 'PASS' &&
                    isDeepStrictEqual(a.retainedGaps, []) && a.fallbackCleanup === 'NOT_RUN',
                a.entryReached === true && a.verificationObserved === true && (a.authUserAbsent === false || a.residueVerified === false ||
                    a.signInRefused === false || a.retainedData === 'FAIL' || (typeof a.terminalUi === 'string' && !['deleted', 'none'].includes(a.terminalUi)))),
                ...(leg === RESIGNUP_LEG ? { resignup: word(a.resignup === 'PASS' && RESIGNUP_PATHS.includes(a.resignupPath) && isDeepStrictEqual(a.resignupReasons, []),
                    a.resignup === 'FAIL' && Array.isArray(a.resignupReasons) && a.resignupReasons.length > 0 && a.resignupReasons[0] !== 'resignup_cleanup_unverified') } : {}),
            };
        }
        return facts;
    } catch {
        return {};
    }
}
module.exports = { DELETION_FILES: FILES, deletionFacts, scoreSandboxDeletion };
