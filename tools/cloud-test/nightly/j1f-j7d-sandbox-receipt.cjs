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
module.exports = { scoreSandboxDeletion };
