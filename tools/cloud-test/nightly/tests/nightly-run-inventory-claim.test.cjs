"use strict";
// The run-wide inventory's claim preflight: an authenticated, read-only read of the pinned slot claim, written as one receipt
// bound to the run, first attempt and commit. A failed read, a wrong shape or another occurrence writes nothing, each with
// its own fixed reason, so the spec that holds the Production credential stops before it uses it.
const assert = require('node:assert/strict');
const { test } = require('node:test');
// Historical Dec 12 assertions, unchanged (Sam, 12-16): bound explicitly to the reviewed Dec 12 target, which is no longer active.
const T = require('./historical-dec12-inventory-target.cjs');
const claimModule = require('../nightly-run-inventory-claim.cjs');
const { INVENTORY_FORBIDDEN_TOKEN_ENV, RUN_INVENTORY_CLAIM_RECEIPT_SCHEMA, gitCredentialVerdict, inventoryTokenVerdict, claimReadReason } = claimModule;
const readInventoryClaim = (o) => claimModule.readInventoryClaim({ target: T, ...o });
const buildClaimReceipt = (o) => claimModule.buildClaimReceipt({ target: T, ...o });
const verifyClaimReceipt = (text, run, target = T) => claimModule.verifyClaimReceipt(text, run, target);
const runClaimPreflight = (o) => claimModule.runClaimPreflight({ target: T, ...o });

const SHA = 'c'.repeat(40);
const RUN = Object.freeze({ runId: '49500000001', attempt: '1', sha: SHA });
const CLAIM = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: T.attempt, sourceSha: T.sourceSha, servedSha: T.servedSha, policyDigest: 'p' });
const fileOf = (claim, over = {}) => {
    const bytes = Buffer.from(typeof claim === 'string' ? claim : JSON.stringify(claim), 'utf8');
    return { type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64').replace(/(.{60})/g, '$1\n'), ...over };
};
const answer = (status, body, headers = {}) => ({ status, ok: status === 200, headers: { get: (k) => headers[k] ?? null }, json: async () => body });
const fetchOf = (response, calls = []) => async (url, init) => { calls.push({ url, init }); if (response instanceof Error) throw response; return response; };
const ENV = Object.freeze({ GITHUB_RUN_ID: RUN.runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA, INVENTORY_CLAIM_GITHUB_TOKEN: 'read-only-token' });
const cleanGit = () => { const e = new Error('no match'); e.status = 1; e.stdout = ''; throw e; };
const disk = (existing = false) => {
    const files = new Map(); if (existing) files.set('/t/claim.json', 'old');
    return { files, writeFileSync: (f, text, opts) => { assert.deepEqual(opts, { flag: 'wx', mode: 0o600 }); if (files.has(f)) throw new Error('EEXIST'); files.set(f, text); } };
};

test('the pinned claim is read once, authenticated, from the state ref, and becomes one receipt bound to this run', async () => {
    const calls = [], fs = disk();
    const result = await runClaimPreflight({ execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fetchImpl: fetchOf(answer(200, fileOf(CLAIM)), calls), fs });
    assert.deepEqual(result, { ok: true, reason: 'claim_verified' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/relativityE/speaksharp/contents/occurrence/2026-12-12.json?ref=nightly-regression-state');
    assert.equal(calls[0].init.headers.authorization, 'Bearer read-only-token');
    assert.equal(calls[0].init.redirect, 'error');
    const receipt = JSON.parse(fs.files.get('/t/claim.json'));
    assert.deepEqual(receipt, { schema: RUN_INVENTORY_CLAIM_RECEIPT_SCHEMA, run: RUN, claim: CLAIM });
    assert.ok(!fs.files.get('/t/claim.json').includes('read-only-token'));
    assert.deepEqual(verifyClaimReceipt(fs.files.get('/t/claim.json'), RUN), { ok: true, claim: CLAIM });
});

test('negative: every failed read has its own fixed reason and writes no receipt', async () => {
    const cases = [
        [new Error('socket'), 'claim_read_network'], [answer(401, {}), 'claim_read_denied'], [answer(403, {}, { 'x-ratelimit-remaining': '12' }), 'claim_read_denied'],
        [answer(403, {}, { 'x-ratelimit-remaining': '0' }), 'claim_read_rate_limited'], [answer(429, {}), 'claim_read_rate_limited'],
        [answer(404, {}), 'claim_read_missing'], [answer(500, {}), 'claim_read_server'], [answer(503, {}), 'claim_read_server'],
        [answer(302, {}), 'claim_read_status'], [answer(204, {}), 'claim_read_status'], [undefined, 'claim_read_status'],
    ];
    for (const [response, reason] of cases) {
        const fs = disk();
        assert.deepEqual(await runClaimPreflight({ execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fetchImpl: fetchOf(response), fs }), { ok: false, reason });
        assert.equal(fs.files.size, 0);
    }
    assert.equal(claimReadReason(403, null), 'claim_read_denied');
});

test('negative: a wrong shape and another occurrence are told apart, and neither writes a receipt', async () => {
    const shape = [
        [], null, 'text', fileOf(CLAIM, { type: 'dir' }), fileOf(CLAIM, { encoding: 'utf-8' }), fileOf(CLAIM, { size: 0 }), fileOf(CLAIM, { size: 5 }),
        fileOf(CLAIM, { size: 5000 }), fileOf(CLAIM, { content: 7 }), fileOf('not json'), fileOf('[1]'), fileOf('null'),
    ];
    const mismatch = [
        { ...CLAIM, runId: '49002004879' }, { ...CLAIM, attempt: 2 }, { ...CLAIM, attempt: '1' }, { ...CLAIM, slot: '2026-12-13T03:00:00Z' },
        { ...CLAIM, sourceSha: 'a'.repeat(40) }, { ...CLAIM, servedSha: 'b'.repeat(40) }, { ...CLAIM, schema: 'other' }, {},
    ];
    for (const [bodies, reason] of [[shape, 'claim_shape'], [mismatch.map((c) => fileOf(c)), 'claim_mismatch']]) {
        for (const body of bodies) {
            const fs = disk();
            assert.deepEqual(await runClaimPreflight({ execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fetchImpl: fetchOf(answer(200, body)), fs }), { ok: false, reason }, JSON.stringify(body));
            assert.equal(fs.files.size, 0);
        }
    }
    const threw = { status: 200, headers: { get: () => null }, json: async () => { throw new Error('bad json'); } };
    assert.deepEqual(await readInventoryClaim({ fetchImpl: fetchOf(threw), token: 't' }), { ok: false, reason: 'claim_shape' });
});

test('negative: no token, a re-run, an unbound run, a bad path or an existing receipt stops before or without a write', async () => {
    const good = fetchOf(answer(200, fileOf(CLAIM)));
    const calls = [];
    for (const env of [{ ...ENV, INVENTORY_CLAIM_GITHUB_TOKEN: '' }, { ...ENV, INVENTORY_CLAIM_GITHUB_TOKEN: undefined }])
        assert.deepEqual(await runClaimPreflight({ execFileSync: cleanGit, env, argv: ['/t/claim.json'], fetchImpl: fetchOf(answer(200, fileOf(CLAIM)), calls), fs: disk() }), { ok: false, reason: 'claim_token_missing' });
    for (const env of [{ ...ENV, GITHUB_RUN_ATTEMPT: '2' }, { ...ENV, GITHUB_RUN_ID: '' }, { ...ENV, GITHUB_SHA: 'main' }, { ...ENV, GITHUB_SHA: SHA.toUpperCase() }])
        assert.deepEqual(await runClaimPreflight({ execFileSync: cleanGit, env, argv: ['/t/claim.json'], fetchImpl: fetchOf(answer(200, fileOf(CLAIM)), calls), fs: disk() }), { ok: false, reason: 'claim_run_unbound' });
    for (const argv of [[], [''], ['/t/claim.json', 'extra']])
        assert.deepEqual(await runClaimPreflight({ execFileSync: cleanGit, env: ENV, argv, fetchImpl: fetchOf(answer(200, fileOf(CLAIM)), calls), fs: disk() }), { ok: false, reason: 'claim_usage' });
    assert.equal(calls.length, 0);   // none of those reached GitHub
    const taken = disk(true);
    assert.deepEqual(await runClaimPreflight({ execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fetchImpl: good, fs: taken }), { ok: false, reason: 'claim_receipt_write' });
    assert.equal(taken.files.get('/t/claim.json'), 'old');
});

test('negative: a receipt from another run, attempt or commit, a changed claim or a malformed file yields no claim', () => {
    const text = JSON.stringify(buildClaimReceipt({ claim: CLAIM, run: RUN }));
    assert.deepEqual(verifyClaimReceipt(text, RUN), { ok: true, claim: CLAIM });
    for (const run of [{ ...RUN, runId: '49500000002' }, { ...RUN, sha: 'd'.repeat(40) }, { ...RUN, attempt: '2' }, {}, null, undefined])
        assert.deepEqual(verifyClaimReceipt(text, run), { ok: false, reason: 'claim_receipt_unbound' });
    for (const missing of ['', undefined, null, 7]) assert.deepEqual(verifyClaimReceipt(missing, RUN), { ok: false, reason: 'claim_receipt_missing' });
    const edit = (patch) => JSON.stringify({ ...JSON.parse(text), ...patch });
    for (const bad of ['{', '[]', 'null', edit({ schema: 'other' }), edit({ extra: 1 }), edit({ run: { ...RUN, extra: 1 } }), edit({ run: 'r' }), edit({ claim: [] }), 'x'.repeat(20000)])
        assert.deepEqual(verifyClaimReceipt(bad, RUN), { ok: false, reason: 'claim_receipt_shape' });
    for (const claim of [{ ...CLAIM, runId: '1' }, { ...CLAIM, servedSha: 'b'.repeat(40) }, {}])
        assert.deepEqual(verifyClaimReceipt(edit({ claim }), RUN), { ok: false, reason: 'claim_mismatch' });
    // A receipt is never built for another occurrence or an unbound run.
    assert.equal(buildClaimReceipt({ claim: { ...CLAIM, runId: '1' }, run: RUN }), null);
    assert.equal(buildClaimReceipt({ claim: CLAIM, run: { ...RUN, attempt: '2' } }), null);
});

test('negative: a persisted git credential in the checkout, or an unreadable git config, stops before the token is used', async () => {
    const calls = [];
    const found = (names) => () => names;
    const failing = (status, stdout = '') => () => { const e = new Error('git'); e.status = status; e.stdout = stdout; throw e; };
    const seen = [];
    assert.deepEqual(gitCredentialVerdict((cmd, args, opts) => { seen.push([cmd, args, opts]); return cleanGit(); }), { ok: true });
    // Key names only, across every scope (no --local), and stderr discarded.
    assert.equal(seen[0][0], 'git');
    assert.deepEqual(seen[0][1].slice(0, 3), ['config', '--name-only', '--get-regexp']);
    assert.ok(!seen[0][1].includes('--local'));
    const pattern = new RegExp(seen[0][1][3]);
    for (const key of ['http.https://github.com/.extraheader', 'includeif.gitdir:/w/.git.path', 'credential.helper', 'credential.https://github.com.username'])
        assert.ok(pattern.test(key), key);
    for (const key of ['core.bare', 'remote.origin.url', 'safe.directory', 'http.sslverify', 'user.name']) assert.ok(!pattern.test(key), key);
    const cases = [
        [found('http.https://github.com/.extraheader\n'), 'git_credentials_present'], [found('includeif.gitdir:/w/.git.path\n'), 'git_credentials_present'],
        [found(''), 'git_config_unreadable'], [failing(1, 'http.x.extraheader\n'), 'git_config_unreadable'], [failing(128), 'git_config_unreadable'],
        [failing(undefined), 'git_config_unreadable'], [() => { throw null; }, 'git_config_unreadable'],
    ];
    for (const [execFileSync, reason] of cases) {
        assert.deepEqual(gitCredentialVerdict(execFileSync), { ok: false, reason });
        const fs = disk();
        assert.deepEqual(await runClaimPreflight({ env: ENV, argv: ['/t/claim.json'], fetchImpl: fetchOf(answer(200, fileOf(CLAIM)), calls), fs, execFileSync }), { ok: false, reason });
        assert.equal(fs.files.size, 0);
    }
    assert.equal(calls.length, 0);   // the token was never sent
});

test('negative: any GitHub token name set in the inventory process is refused, and the value is never returned', () => {
    assert.deepEqual([...INVENTORY_FORBIDDEN_TOKEN_ENV], ['GITHUB_TOKEN', 'GH_TOKEN', 'MODEL_COMPARISON_GITHUB_TOKEN', 'INVENTORY_CLAIM_GITHUB_TOKEN']);
    assert.deepEqual(inventoryTokenVerdict({}), { ok: true });
    assert.deepEqual(inventoryTokenVerdict({ GITHUB_TOKEN: '', GH_TOKEN: undefined, SUPABASE_SERVICE_ROLE_KEY: 'k' }), { ok: true });
    for (const name of INVENTORY_FORBIDDEN_TOKEN_ENV) {
        const verdict = inventoryTokenVerdict({ [name]: 'value-never-shown' });
        assert.deepEqual(verdict, { ok: false, reason: 'github_token_present' });
        assert.ok(!JSON.stringify(verdict).includes('value-never-shown'));
    }
    for (const bad of [null, undefined, 'env', []]) assert.deepEqual(inventoryTokenVerdict(bad), { ok: false, reason: 'github_token_env_unreadable' });
});

/**
 * #2253: the J1.e recovery spec reads the same claim, so the claim step's condition and its literal shell check name exactly
 * these two specs (and nothing else), with no test filter. Returns the problems found; an empty list is the contract.
 */
const CLAIM_SPECS = ['tests/live/nightly-j1e-recovery.live.spec.ts', 'tests/live/nightly-run-inventory.live.spec.ts'];
function claimStepConditionProblems(step) {
    const problems = [];
    const IF = "        if: ${{ github.event.inputs.diagnostic_dast_spec == 'tests/live/nightly-run-inventory.live.spec.ts' || " +
        "github.event.inputs.diagnostic_dast_spec == 'tests/live/nightly-j1e-recovery.live.spec.ts' }}\n";
    if (!step.includes(IF)) problems.push('if_not_two_spec');
    if ((step.match(/^        if: /gm) || []).length !== 1) problems.push('if_count');
    if (!step.includes("if { [ \"$DIAGNOSTIC_SPEC\" != 'tests/live/nightly-run-inventory.live.spec.ts' ] && " +
        "[ \"$DIAGNOSTIC_SPEC\" != 'tests/live/nightly-j1e-recovery.live.spec.ts' ]; } || [ -n \"$DIAGNOSTIC_GREP\" ]; then")) problems.push('shell_check_not_two_spec');
    const named = [...new Set(step.match(/tests\/live\/[\w.-]+\.spec\.ts/g) || [])].sort();
    if (JSON.stringify(named) !== JSON.stringify(CLAIM_SPECS)) problems.push('specs_named');
    return problems;
}

test('the workflow reads the claim in its own step: the token never reaches the spec step, and the spec gets only the receipt path', () => {
    const wf = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../../.github/workflows/rc-gates.yml'), 'utf8');
    const NAME = '      - name: Nightly run inventory claim (read-only token; exact spec, first attempt, default branch)\n';
    const at = wf.indexOf(NAME);
    assert.ok(at > -1 && wf.indexOf(NAME, at + 1) === -1);
    const step = wf.slice(at, wf.indexOf('\n      - name: ', at + 1));
    assert.deepEqual(claimStepConditionProblems(step), []);
    assert.ok(step.includes('[ "${GITHUB_RUN_ATTEMPT:-}" != "1" ] || [ "$GITHUB_REF" != "refs/heads/main" ] || [ "$(git rev-parse HEAD)" != "$GITHUB_SHA" ]'));
    assert.ok(step.includes('          node tools/cloud-test/nightly/nightly-run-inventory-claim.cjs "$INVENTORY_CLAIM_FILE"\n'));
    assert.doesNotMatch(step, /secrets\.|SERVICE_ROLE|SUPABASE/);
    // No workflow expression inside the script body, and the only token is the workflow's own read-only one.
    assert.doesNotMatch(step.slice(step.indexOf('        run: |')), /\$\{\{/);
    const TOKEN = '          INVENTORY_CLAIM_GITHUB_TOKEN: ${{ github.token }}';
    assert.deepEqual(wf.split('\n').filter((line) => line.includes('INVENTORY_CLAIM_GITHUB_TOKEN:')), [TOKEN]);
    assert.match(wf, /^permissions:\n  contents: read\n/m);
    // Same path on both sides; the spec step holds the path and no claim token.
    const PATH = '${{ runner.temp }}/nightly-run-inventory-claim-${{ github.run_id }}-${{ github.run_attempt }}.json';
    assert.ok(step.includes(`          INVENTORY_CLAIM_FILE: ${PATH}\n`));
    const specAt = wf.indexOf('      - name: Run DAST Live Gate (DIAGNOSTIC single spec — NOT a Gate 3 pass)\n');
    assert.ok(specAt > at);
    const spec = wf.slice(specAt, wf.indexOf('\n      - name: ', specAt + 1));
    assert.ok(spec.includes(`          NIGHTLY_RUN_INVENTORY_CLAIM_FILE: ${PATH}\n`));
    // The workflow env gives the inventory selector an empty read token, so its shell never receives one; every other spec
    // receives it as before. The unset is a second line of defence and runs before the first node or Playwright call.
    const READ_TOKEN = "          MODEL_COMPARISON_GITHUB_TOKEN: ${{ github.event.inputs.diagnostic_dast_spec != 'tests/live/nightly-run-inventory.live.spec.ts' && " +
        "github.event.inputs.diagnostic_dast_spec != 'tests/live/nightly-j1e-recovery.live.spec.ts' && github.event.inputs.diagnostic_dast_spec != 'tests/live/nightly-j1-recovery.live.spec.ts' && github.token || '' }}\n";
    assert.ok(spec.includes(READ_TOKEN));
    assert.deepEqual(wf.split('\n').filter((line) => line.includes('MODEL_COMPARISON_GITHUB_TOKEN:')), [READ_TOKEN.slice(0, -1)]);
    // No other env line in the spec step carries a GitHub token expression.
    assert.equal(spec.match(/github\.token|secrets\.GITHUB_TOKEN/g).length, 1);
    const UNSET = "          if [ \"$DIAGNOSTIC_DAST_SPEC\" = 'tests/live/nightly-run-inventory.live.spec.ts' ] || " +
        "[ \"$DIAGNOSTIC_DAST_SPEC\" = 'tests/live/nightly-j1e-recovery.live.spec.ts' ] || " +
        "[ \"$DIAGNOSTIC_DAST_SPEC\" = 'tests/live/nightly-j1-recovery.live.spec.ts' ]; then\n" +
        '            unset MODEL_COMPARISON_GITHUB_TOKEN GITHUB_TOKEN GH_TOKEN INVENTORY_CLAIM_GITHUB_TOKEN\n          fi\n';
    const unsetAt = spec.indexOf(UNSET);
    assert.ok(unsetAt > -1 && spec.indexOf(UNSET, unsetAt + 1) === -1);
    for (const name of INVENTORY_FORBIDDEN_TOKEN_ENV) assert.ok(UNSET.includes(name), name);
    const script = spec.slice(spec.indexOf('        run: |'));
    const lines = script.slice(script.indexOf(UNSET) + UNSET.length).split('\n').filter((line) => /^\s*(node|VITE_USE_LIVE_DB=true pnpm exec playwright) /.test(line));
    const before = script.slice(0, script.indexOf(UNSET)).split('\n').filter((line) => /^ {10}(node|VITE_USE_LIVE_DB=true pnpm exec playwright) /.test(line));
    assert.deepEqual(before, []);                      // nothing at the script's top level runs before the unset
    assert.ok(lines.some((line) => line.includes('playwright test "$DIAGNOSTIC_DAST_SPEC"')));
    // The Gate 3 checkout persists no git credential for the inventory, and keeps the default for every other path.
    const jobAt = wf.indexOf('    name: Gate 3 - DAST / Running App\n');
    const checkout = wf.slice(wf.indexOf('      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6\n', jobAt), wf.indexOf('\n      - ', wf.indexOf('      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6\n', jobAt) + 1));
    assert.ok(checkout.includes("          persist-credentials: ${{ github.event.inputs.diagnostic_dast_spec != 'tests/live/nightly-run-inventory.live.spec.ts' && " +
        "github.event.inputs.diagnostic_dast_spec != 'tests/live/nightly-j1e-recovery.live.spec.ts' && " +
        "github.event.inputs.diagnostic_dast_spec != 'tests/live/nightly-j1-recovery.live.spec.ts' }}"));
    assert.ok(jobAt > -1 && jobAt < at);
});

test('a target pinned to a manual run reads exactly that run\'s own claim, once; the pinned date target is unchanged', async () => {
    const manualTarget = Object.freeze({ ...T, manual: true });
    const calls = [];
    const r = await readInventoryClaim({ fetchImpl: fetchOf(answer(200, fileOf(CLAIM)), calls), token: 't', target: manualTarget });
    assert.deepEqual(r, { ok: true, claim: CLAIM });
    assert.deepEqual(calls.map(c => c.url), [`https://api.github.com/repos/relativityE/speaksharp/contents/occurrence/${T.slot.slice(0, 10)}-run-${T.runId}.json?ref=nightly-regression-state`]);
    // A run-keyed file holding another run's claim is a mismatch, never borrowed.
    assert.deepEqual(await readInventoryClaim({ fetchImpl: fetchOf(answer(200, fileOf({ ...CLAIM, runId: '1' }))), token: 't', target: manualTarget }),
        { ok: false, reason: 'claim_mismatch' });

    // The live preflight has a separate, exact diagnostic pin. The historic reader and writer stay pinned independently.
    const target = claimModule.NIGHTLY_RUN_INVENTORY_DIAGNOSTIC_TARGET;
    const expected = {
        slot: '2026-12-19T03:00:00Z', runId: '50509789181', attempt: 1, manual: true,
        sourceSha: '98c9b9b445161b0cda58b941b005316c763054f2',
        servedSha: 'f5512d53b45feba10e74b6f8bff158c26719cafe',
    };
    assert.deepEqual(target, expected);
    assert.ok(Object.isFrozen(target));
    const diagnosticClaim = { schema: 'speaksharp-nightly-claim/v1', ...expected };
    delete diagnosticClaim.manual;
    const received = [], fs = disk();
    const invoke = (c) => claimModule.runClaimPreflight({
        execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fetchImpl: fetchOf(answer(200, fileOf(c)), received), fs,
    });
    for (const wrong of [CLAIM, { ...diagnosticClaim, attempt: 2 }, { ...diagnosticClaim, sourceSha: diagnosticClaim.servedSha }]) {
        assert.deepEqual(await invoke(wrong), { ok: false, reason: 'claim_mismatch' });
        assert.equal(fs.files.size, 0);
    }
    assert.deepEqual(await invoke(diagnosticClaim), { ok: true, reason: 'claim_verified' });
    assert.ok(received.every(({ url }) => url.endsWith('/occurrence/2026-12-19-run-50509789181.json?ref=nightly-regression-state')));
    const receipt = fs.files.get('/t/claim.json');
    assert.deepEqual(claimModule.verifyClaimReceipt(receipt, RUN, target), { ok: true, claim: diagnosticClaim });
    assert.deepEqual(claimModule.verifyClaimReceipt(receipt, RUN), { ok: false, reason: 'claim_mismatch' });
    const historical = require('../nightly-run-inventory-record.cjs');
    assert.equal(historical.claimIsInventoryTarget(diagnosticClaim), false);
});

// The Private proof account lookup shares this claim step and entry point. Offline, with injected targets: the reviewed pin is null.
const proof = require('../private-proof-lookup.cjs');
const P = Object.freeze({ runId: '50600000001', attempt: 1, sourceSha: 'd'.repeat(40) });
const proofRun = (over = {}) => ({ id: Number(P.runId), run_attempt: 1, repository: { full_name: 'relativityE/speaksharp' }, head_repository: { full_name: 'relativityE/speaksharp' },
    path: '.github/workflows/specialized-release-proofs.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: P.sourceSha, status: 'completed', conclusion: 'cancelled', ...over });
const job = (name, over = {}) => ({ name, run_id: Number(P.runId), run_attempt: 1, head_sha: P.sourceSha, status: 'completed', conclusion: 'cancelled', runner_id: 1000197365, steps: [{ name: 'Set up job' }], ...over });
const unused = (name) => job(name, { conclusion: 'skipped', runner_id: null, steps: [] });
const jobsOf = (...jobs) => ({ total_count: jobs.length, jobs });
const proofJobs = (over = {}) => jobsOf(job('specialized-proof-admission', { conclusion: 'success' }), job('private-recording-proof', over), unused('stripe-checkout-readiness'));
/** The run's own record for the first two reads, then its job list. */
const github = (run = proofRun(), jobs = proofJobs(), calls = []) => async (url, init) => {
    const body = url.includes('/jobs?') ? jobs : run;
    return fetchOf(body instanceof Error ? body : answer(200, body), calls)(url, init);
};
const proofPreflight = (o = {}) => proof.runLookupPreflight({ execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fs: disk(), fetchImpl: github(), target: P, ...o });

test('private proof lookup: no pinned run refuses at every step, before a read', async () => {
    assert.equal(proof.PRIVATE_PROOF_LOOKUP_TARGET, null);
    const calls = [], fs = disk();
    const bad = [undefined, null, {}, { ...P, attempt: 2 }, { ...P, runId: '0' }, { ...P, sourceSha: 'main' }, { ...P, extra: 1 }];
    for (const target of bad) {
        const given = target === undefined ? {} : { target };
        assert.deepEqual(await proof.runLookupPreflight({ execFileSync: cleanGit, env: ENV, argv: ['/t/claim.json'], fs, fetchImpl: fetchOf(answer(200, proofRun()), calls), ...given }), { ok: false, reason: 'lookup_no_target' });
        assert.deepEqual(proof.verifyLookupReceipt('{}', RUN, ...(target === undefined ? [] : [target])), { ok: false, reason: 'lookup_no_target' });
        assert.equal(proof.lookupProofAccounts({ users: [], complete: true, ...given }).status, 'HOLD_NO_TARGET');
    }
    assert.equal(calls.length, 0); assert.equal(fs.files.size, 0);
});

test('private proof lookup: the exact workflow, commit and ended attempt are checked on GitHub, twice, before a receipt exists', async () => {
    const calls = [], fs = disk();
    assert.deepEqual(await proofPreflight({ fs, fetchImpl: github(proofRun(), proofJobs(), calls) }), { ok: true, reason: 'lookup_verified' });
    assert.deepEqual(calls.map((c) => c.url), [`/attempts/1`, '', '/attempts/1/jobs?per_page=100'].map((s) => `https://api.github.com/repos/relativityE/speaksharp/actions/runs/${P.runId}${s}`));
    const text = fs.files.get('/t/claim.json');
    assert.ok(!text.includes('read-only-token'));
    assert.deepEqual(proof.verifyLookupReceipt(text, RUN, P), { ok: true });
    const refused = [
        [proofRun({ path: '.github/workflows/rc-gates.yml' }), 'lookup_run_mismatch'], [proofRun({ head_sha: 'e'.repeat(40) }), 'lookup_run_mismatch'],
        [proofRun({ id: 1 }), 'lookup_run_mismatch'], [proofRun({ head_branch: 'x' }), 'lookup_run_mismatch'], [proofRun({ event: 'push' }), 'lookup_run_mismatch'],
        [proofRun({ repository: { full_name: 'x/y' } }), 'lookup_run_mismatch'], [proofRun({ head_repository: { full_name: 'x/y' } }), 'lookup_run_mismatch'],
        [proofRun({ status: 'in_progress', conclusion: null }), 'lookup_run_not_ended'], [proofRun({ conclusion: 'neutral' }), 'lookup_run_not_ended'], [[], 'lookup_run_mismatch'],
    ].map(([body, reason]) => [answer(200, body), reason]).concat([[answer(404, {}), 'lookup_run_unreadable'], [new Error('socket'), 'lookup_run_unreadable']]);
    for (const [response, reason] of refused) {
        const none = disk();
        assert.deepEqual(await proofPreflight({ fs: none, fetchImpl: fetchOf(response) }), { ok: false, reason });
        assert.equal(none.files.size, 0);
    }
    // The same workflow has other modes: only a run whose proof job really ran and ended can have left the account.
    const admitted = job('specialized-proof-admission', { conclusion: 'success' });
    for (const [jobs, reason] of [
        [jobsOf(admitted, unused('private-recording-proof'), job('stripe-checkout-readiness', { conclusion: 'success' })), 'lookup_job_not_run'],
        [jobsOf(admitted, job('stripe-checkout-readiness', { conclusion: 'success' })), 'lookup_job_missing'], [jobsOf(), 'lookup_job_missing'],
        [jobsOf(job('private-recording-proof'), job('private-recording-proof')), 'lookup_job_ambiguous'],
        [jobsOf(job('private-recording-proof'), unused('private-recording-proof')), 'lookup_job_ambiguous'],
        [proofJobs({ status: 'in_progress', conclusion: null }), 'lookup_job_not_run'], [proofJobs({ runner_id: 0 }), 'lookup_job_not_run'], [proofJobs({ steps: [] }), 'lookup_job_not_run'],
        [proofJobs({ run_attempt: 2 }), 'lookup_job_mismatch'], [proofJobs({ run_id: 1 }), 'lookup_job_mismatch'], [proofJobs({ head_sha: 'e'.repeat(40) }), 'lookup_job_mismatch'],
        [{ ...proofJobs(), total_count: 101 }, 'lookup_job_unreadable'], [{ jobs: null }, 'lookup_job_unreadable'], [new Error('socket'), 'lookup_job_unreadable'],
    ]) {
        const none = disk();
        assert.deepEqual(await proofPreflight({ fs: none, fetchImpl: github(proofRun(), jobs) }), { ok: false, reason });
        assert.equal(none.files.size, 0);
    }
    // A later attempt exists: the pinned attempt reads fine, the latest one does not match.
    const rerun = async (url) => answer(200, proofRun(url.endsWith('/attempts/1') ? {} : { run_attempt: 2 }));
    assert.deepEqual(await proofPreflight({ fetchImpl: rerun }), { ok: false, reason: 'lookup_run_mismatch' });
    assert.deepEqual(await proofPreflight({ env: { ...ENV, INVENTORY_CLAIM_GITHUB_TOKEN: '' } }), { ok: false, reason: 'lookup_token_missing' });
    assert.deepEqual(await proofPreflight({ env: { ...ENV, GITHUB_RUN_ID: P.runId } }), { ok: false, reason: 'lookup_run_unbound' });
    assert.deepEqual(await proofPreflight({ env: { ...ENV, GITHUB_RUN_ATTEMPT: '2' } }), { ok: false, reason: 'lookup_run_unbound' });
    assert.deepEqual(await proofPreflight({ execFileSync: () => 'http.x.extraheader' }), { ok: false, reason: 'git_credentials_present' });
    assert.deepEqual(await proofPreflight({ fs: disk(true) }), { ok: false, reason: 'lookup_receipt_write' });
    assert.deepEqual(await proofPreflight({ argv: ['/t/claim.json', 'x'] }), { ok: false, reason: 'lookup_usage' });
    // The receipt is this run's only, and only for the pinned run. A nightly claim receipt is not one.
    for (const other of [{ ...RUN, runId: '2' }, { ...RUN, sha: 'f'.repeat(40) }]) assert.equal(proof.verifyLookupReceipt(text, other, P).ok, false);
    assert.equal(proof.verifyLookupReceipt(text, RUN, { ...P, runId: '50600000002' }).reason, 'lookup_receipt_unbound');
    for (const wrong of ['', '{', 'x'.repeat(5000), JSON.stringify(buildClaimReceipt({ claim: CLAIM, run: RUN }))]) assert.equal(proof.verifyLookupReceipt(wrong, RUN, P).ok, false);
});

test('private proof lookup: owned needs address and exact binding; address alone is a possible orphan; anything else holds', () => {
    const ms = '1797704209218', binding = proof.proofBinding(P);
    let n = 0;
    const user = (runId, ct_run, over = {}) => ({ id: `id-${n += 1}`, email: `rwt-journey-private-proof-${ms}-${runId}@runs.example.test`, app_metadata: ct_run === undefined ? {} : { ct_run }, ...over });
    const look = (users, complete = true) => proof.lookupProofAccounts({ users, complete, target: P });
    const person = { id: 'person', email: 'person@example.test', app_metadata: {} };
    const other = user('50600000002', { ...binding, runId: '50600000002' });
    const owned = user(P.runId, binding), bare = user(P.runId, undefined);
    assert.equal(look([person, other]).status, 'NONE_FOUND');
    assert.deepEqual(look([person, other, owned]), { status: 'ONE_OWNED', runId: P.runId, attempt: 1, scanned: 3, owned: 1, addressOnly: 0, conflicting: 0 });
    assert.equal(look([person, bare]).status, 'HOLD_POSSIBLE_ORPHAN');
    const holds = {
        'two accounts': [owned, { ...bare, email: bare.email.replace(ms, '1797704209219') }],
        'the same address twice': [owned, { ...owned, id: 'again' }], 'the same id twice': [owned, { ...person, id: owned.id }],
        'a nightly binding': [user(P.runId, { ...binding, workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' })],
        'another attempt': [user(P.runId, { ...binding, runAttempt: '2' })], 'a partial binding': [user(P.runId, { runId: P.runId })],
        'an extended binding': [user(P.runId, { ...binding, extra: '1' })], 'an empty binding': [user(P.runId, null)],
        'another label': [user(P.runId, binding, { email: `rwt-journey-open-mic-${ms}-${P.runId}@runs.example.test` })],
        'a binding on an unrelated address': [user(P.runId, binding, { email: 'someone@example.test' })],
    };
    for (const [name, users] of Object.entries(holds)) assert.equal(look(users).status, 'HOLD_AMBIGUOUS', name);
    for (const [users, complete] of [[[], false], [[owned], false], [[], null], [null, true], [[null], true]]) assert.equal(look(users, complete).status, 'UNREADABLE');
    // Only a complete empty result passes, and no outcome prints an identity.
    for (const [users, ok] of [[[person, other], true], [[owned], false], [[bare], false], [[owned, bare], false]]) {
        const report = look(users);
        assert.equal(proof.lookupVerdict(report).ok, ok);
        const printed = proof.lookupReportLine(report, RUN) + proof.lookupVerdict(report).message;
        assert.ok(!/@|id-\d|rwt-journey|person/.test(printed), printed);
    }
    assert.equal(proof.lookupVerdict(undefined).ok, false);
});

test('private proof lookup: it can only read, and the nightly claim stays the default', () => {
    const { readFileSync } = require('node:fs'), { join } = require('node:path');
    const source = readFileSync(join(__dirname, '../private-proof-lookup.cjs'), 'utf8');
    assert.doesNotMatch(source, /deleteUser|\.delete\(|\.insert\(|\.update\(|\.upsert\(|\.rpc\(|method:|RECOVERY-DELETE/);
    const claim = readFileSync(join(__dirname, '../nightly-run-inventory-claim.cjs'), 'utf8');
    assert.ok(claim.includes('lookup.PRIVATE_PROOF_LOOKUP_TARGET === null ? runClaimPreflight : lookup.runLookupPreflight'));
    // Entry point: authority and token checks, then the pin, and in the lookup the receipt before credentials before a client.
    const spec = readFileSync(join(__dirname, '../../../../tests/live/nightly-run-inventory.live.spec.ts'), 'utf8');
    const inOrder = (steps) => { let at = -1; for (const step of steps) { const next = spec.indexOf(step, at + 1); assert.ok(next > at, step); at = next; } };
    inOrder(['if (!authority.ok) throw', 'if (!tokens.ok) throw', 'if (PRIVATE_PROOF_LOOKUP_TARGET !== null) { await lookUpProofAccount(run); return; }', 'readRunInventoryClaim(process.env']);
    inOrder(['async function lookUpProofAccount', 'if (!receipt.ok) throw', 'if (!configured.ok) throw', 'createClient(', 'listAuthUsersBounded(', 'console.log(lookupReportLine(found, run))', 'expect(outcome.ok']);
});

test('negative: the claim step condition refuses the old single-spec form, a third spec, and a dropped shell check', () => {
    const wf = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../../.github/workflows/rc-gates.yml'), 'utf8');
    const NAME = '      - name: Nightly run inventory claim (read-only token; exact spec, first attempt, default branch)\n';
    const at = wf.indexOf(NAME);
    const step = wf.slice(at, wf.indexOf('\n      - name: ', at + 1));
    assert.deepEqual(claimStepConditionProblems(step), []);
    const J1E = " || github.event.inputs.diagnostic_dast_spec == 'tests/live/nightly-j1e-recovery.live.spec.ts' }}";
    // The pre-#2253 single-spec condition (main before #2253; what the stale assertion expected).
    assert.ok(claimStepConditionProblems(step.replace(J1E, ' }}')).includes('if_not_two_spec'));
    // A third spec let into the claim step.
    const third = step.replace(J1E, J1E.replace(' }}', " || github.event.inputs.diagnostic_dast_spec == 'tests/live/other.live.spec.ts' }}"));
    assert.ok(claimStepConditionProblems(third).includes('specs_named'));
    // The literal shell check dropped back to one spec.
    const shell = step.replace(" && [ \"$DIAGNOSTIC_SPEC\" != 'tests/live/nightly-j1e-recovery.live.spec.ts' ]; }", '; }');
    assert.ok(claimStepConditionProblems(shell).includes('shell_check_not_two_spec'));
    // A second if: in the step.
    assert.ok(claimStepConditionProblems(step + '\n        if: ${{ true }}\n').includes('if_count'));
});
