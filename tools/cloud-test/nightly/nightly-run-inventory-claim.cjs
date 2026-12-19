#!/usr/bin/env node
'use strict';
/**
 * The run-wide nightly inventory's claim preflight (rc-gates.yml, its own step). The spec that holds the Production
 * credential must not also hold a GitHub token, and an unauthenticated read from a shared runner address can be refused.
 * So this step reads the pinned occurrence's slot claim from the nightly state ref with the workflow's read-only token,
 * requires it to be exactly the pinned occurrence, and writes ONE receipt bound to this run, attempt and commit. The spec
 * reads that file, rechecks the binding and the pin, and only then creates its client.
 *
 * Usage: node nightly-run-inventory-claim.cjs <receipt path>   (INVENTORY_CLAIM_GITHUB_TOKEN, GITHUB_RUN_ID,
 *        GITHUB_RUN_ATTEMPT, GITHUB_SHA)
 * It first requires the checkout to hold no persisted git credential (the inventory runs in it next).
 * Prints one fixed reason code. Never the token, a header or the response body.
 */
const { NIGHTLY_RUN_INVENTORY_TARGET, claimIsInventoryTarget } = require('./nightly-run-inventory-record.cjs');
const { occurrenceKey } = require('./occurrence-key.cjs');

// Read-only diagnostic only. Its cleanup record already exists; this pin does not authorize a writer or clear admission.
const NIGHTLY_RUN_INVENTORY_DIAGNOSTIC_TARGET = Object.freeze({
    slot: '2026-12-19T03:00:00Z',
    runId: '50509789181',
    attempt: 1,
    sourceSha: '98c9b9b445161b0cda58b941b005316c763054f2',
    servedSha: 'f5512d53b45feba10e74b6f8bff158c26719cafe',
    manual: true,
});

const REPO = 'relativityE/speaksharp';
const STATE_REF = 'nightly-regression-state';
const RECEIPT = 'speaksharp-nightly-run-inventory-claim/v1';
const MAX_CLAIM_BYTES = 4096;
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const no = (reason) => ({ ok: false, reason });

/** Pure: the fixed reason for a response that is not the file. A refusal is told apart from a rate limit, a miss and a fault. */
function claimReadReason(status, remaining) {
    if (status === 429 || (status === 403 && remaining === '0')) return 'claim_read_rate_limited';
    if (status === 401 || status === 403) return 'claim_read_denied';
    if (status === 404) return 'claim_read_missing';
    if (Number.isInteger(status) && status >= 500 && status <= 599) return 'claim_read_server';
    return 'claim_read_status';
}

/** Read the pinned slot's claim with the read-only token. Returns the claim only when it is exactly the pinned occurrence. */
async function readInventoryClaim({ fetchImpl = fetch, token, target = NIGHTLY_RUN_INVENTORY_TARGET } = {}) {
    if (typeof token !== 'string' || token === '') return no('claim_token_missing');
    // Exactly the pinned claim, read once: a target pinned to a manual run names it (manual: true) and is read under its
    // own run key; the pinned scheduled or pre-change target keeps its date key (occurrence-key.cjs).
    const key = occurrenceKey({ slot: target?.slot, runId: target?.runId, manual: target?.manual === true });
    if (key === null) return no('claim_shape');
    let response;
    try {
        response = await fetchImpl(`https://api.github.com/repos/${REPO}/contents/occurrence/${key}.json?ref=${STATE_REF}`,
            { redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` } });
    } catch {
        return no('claim_read_network');
    }
    if (response?.status !== 200) return no(claimReadReason(response?.status, response?.headers?.get?.('x-ratelimit-remaining') ?? null));
    let claim;
    try {
        const file = await response.json();
        if (!plain(file) || file.type !== 'file' || file.encoding !== 'base64' || !Number.isSafeInteger(file.size) || file.size < 1 ||
            file.size > MAX_CLAIM_BYTES || typeof file.content !== 'string' || file.content.length > MAX_CLAIM_BYTES * 2) return no('claim_shape');
        const bytes = Buffer.from(file.content, 'base64');
        if (bytes.length !== file.size) return no('claim_shape');
        claim = JSON.parse(bytes.toString('utf8'));
    } catch {
        return no('claim_shape');
    }
    if (!plain(claim)) return no('claim_shape');
    return claimIsInventoryTarget(claim, target) ? { ok: true, claim } : no('claim_mismatch');
}

/** GitHub token names the inventory process must never hold. The claim token exists only in this preflight's own step. */
const INVENTORY_FORBIDDEN_TOKEN_ENV = Object.freeze(['GITHUB_TOKEN', 'GH_TOKEN', 'MODEL_COMPARISON_GITHUB_TOKEN', 'INVENTORY_CLAIM_GITHUB_TOKEN']);

/** Pure: the inventory process holds no GitHub token. Names only; a value is never returned or printed. */
function inventoryTokenVerdict(env) {
    if (!plain(env)) return no('github_token_env_unreadable');
    return INVENTORY_FORBIDDEN_TOKEN_ENV.some((name) => typeof env[name] === 'string' && env[name] !== '') ? no('github_token_present') : { ok: true };
}

const GIT_CREDENTIAL_KEYS = '^(http\\..*\\.extraheader|includeif\\..*\\.path|credential\\..*)$';
/**
 * The checkout holds no persisted GitHub credential in any git config scope (actions/checkout keeps one as an http
 * extraheader, directly or through an included file). `git config --name-only --get-regexp` exits 1 when no key matches:
 * only that is clean. A match, any other exit or no git at all is a refusal. Key names only; values are never read.
 */
function gitCredentialVerdict(execFileSync = require('node:child_process').execFileSync) {
    try {
        const names = String(execFileSync('git', ['config', '--name-only', '--get-regexp', GIT_CREDENTIAL_KEYS], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
        return names.trim() === '' ? no('git_config_unreadable') : no('git_credentials_present');
    } catch (error) {
        return error && error.status === 1 && String(error.stdout ?? '').trim() === '' ? { ok: true } : no('git_config_unreadable');
    }
}

const boundRun = (run) => plain(run) && RUN.test(run.runId ?? '') && run.attempt === '1' && SHA.test(run.sha ?? '');

/** The one receipt: the verified claim, bound to the run, first attempt and commit that read it. Null unless all hold. */
function buildClaimReceipt({ claim, run, target = NIGHTLY_RUN_INVENTORY_TARGET } = {}) {
    if (!boundRun(run) || !claimIsInventoryTarget(claim, target)) return null;
    return { schema: RECEIPT, run: { runId: run.runId, attempt: run.attempt, sha: run.sha }, claim };
}

/**
 * Pure: the claim from a receipt's text, only when the receipt is exactly this run's (same run, first attempt, same commit)
 * and its claim is still exactly the pinned occurrence. Anything else is a fixed reason and no claim.
 */
function verifyClaimReceipt(text, run, target = NIGHTLY_RUN_INVENTORY_TARGET) {
    if (typeof text !== 'string' || text === '') return no('claim_receipt_missing');
    if (text.length > MAX_CLAIM_BYTES * 4) return no('claim_receipt_shape');
    let receipt;
    try { receipt = JSON.parse(text); } catch { return no('claim_receipt_shape'); }
    if (!plain(receipt) || Object.keys(receipt).sort().join() !== 'claim,run,schema' || receipt.schema !== RECEIPT || !plain(receipt.run) ||
        Object.keys(receipt.run).sort().join() !== 'attempt,runId,sha' || !plain(receipt.claim)) return no('claim_receipt_shape');
    if (!boundRun(run) || receipt.run.runId !== run.runId || receipt.run.attempt !== run.attempt || receipt.run.sha !== run.sha) return no('claim_receipt_unbound');
    return claimIsInventoryTarget(receipt.claim, target) ? { ok: true, claim: receipt.claim } : no('claim_mismatch');
}

/** Read, verify and write the receipt once. `wx`: an existing file is never replaced. Returns the fixed reason. */
// The CLI uses only the reviewed diagnostic pin; injected targets keep historical checks bound to their old occurrences.
async function runClaimPreflight({ env = process.env, argv = process.argv.slice(2), fetchImpl = fetch, fs = require('node:fs'), execFileSync,
    target = NIGHTLY_RUN_INVENTORY_DIAGNOSTIC_TARGET } = {}) {
    const [file, ...rest] = argv;
    if (typeof file !== 'string' || file === '' || rest.length !== 0) return no('claim_usage');
    const run = { runId: env.GITHUB_RUN_ID ?? '', attempt: env.GITHUB_RUN_ATTEMPT ?? '', sha: env.GITHUB_SHA ?? '' };
    if (!boundRun(run)) return no('claim_run_unbound');
    // Before the token is used: the checkout the inventory will run in holds no persisted GitHub credential.
    const git = gitCredentialVerdict(execFileSync);
    if (!git.ok) return git;
    const read = await readInventoryClaim({ fetchImpl, token: env.INVENTORY_CLAIM_GITHUB_TOKEN, target });
    if (!read.ok) return read;
    const receipt = buildClaimReceipt({ claim: read.claim, run, target });
    if (!receipt) return no('claim_mismatch');
    try {
        fs.writeFileSync(file, `${JSON.stringify(receipt)}\n`, { flag: 'wx', mode: 0o600 });
    } catch {
        return no('claim_receipt_write');
    }
    return { ok: true, reason: 'claim_verified' };
}

module.exports = { NIGHTLY_RUN_INVENTORY_DIAGNOSTIC_TARGET, INVENTORY_FORBIDDEN_TOKEN_ENV, RUN_INVENTORY_CLAIM_RECEIPT_SCHEMA: RECEIPT, buildClaimReceipt, gitCredentialVerdict, inventoryTokenVerdict, claimReadReason, readInventoryClaim, runClaimPreflight, verifyClaimReceipt };

/* c8 ignore start */
if (require.main === module) {
    // Only a reviewed pin turns this step into the Private proof account lookup; with none, the nightly claim is read as always.
    const lookup = require('./private-proof-lookup.cjs');
    const preflight = lookup.PRIVATE_PROOF_LOOKUP_TARGET === null ? runClaimPreflight : lookup.runLookupPreflight;
    preflight().then((result) => {
        console.log(`NIGHTLY_RUN_INVENTORY_CLAIM ${result.reason}`);
        process.exit(result.ok ? 0 : 1);
    }, () => {
        console.log('NIGHTLY_RUN_INVENTORY_CLAIM claim_error');
        process.exit(1);
    });
}
/* c8 ignore stop */
