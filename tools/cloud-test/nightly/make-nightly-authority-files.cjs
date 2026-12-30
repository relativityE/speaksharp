"use strict";
// Builds the four reviewed authority files one manual `full-once` nightly needs, in exactly the shapes their readers
// deep-compare, and the protected-environment values that pin them. It grants nothing: the files only take effect once
// they are reviewed, committed on their own authority commit (never the source SHA they name), and the PO sets the
// digests in the `nightly-parent-admission` environment. Readers (unchanged): make-browser-authority.cjs (standing
// policy + spec pairs), standing-additional-window.cjs (one-slot v2 scope), manual-occurrence.cjs (one-run approval).
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { ordinaryBrowserCommand } = require('./ordinary-browser-command.cjs');
const { selectionPreview } = require('./selection-preview.cjs');
const { loadReference, referenceIdentity, resolveReviewedRerun } = require('./failed-legs-reference.cjs');

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const DOMAIN = /^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,16}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const FALLBACK_LEGS = Object.freeze(['J1', 'J3.a', 'J3.b', 'J8']);
// G10 (Dec 25): J1.c and J1.d on their own run-owned accounts are ordinary (no-coaching) legs too.
const IDS = Object.freeze(['J1.c', 'J1.d', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
const REPOSITORY = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const FILES = Object.freeze({
    policy: 'reviewed-browser-standing.json',
    pairs: 'reviewed-browser-test-pairs.json',
    scope: 'reviewed-nightly-additional-scope.json',
    manual: 'reviewed-nightly-manual-once.json',
});
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const utcMs = (s) => (UTC.test(s ?? '') && new Date(Date.parse(s)).toISOString().replace('.000Z', 'Z') === s ? Date.parse(s) : NaN);

/**
 * Pure: every value is an input, so a reviewer can recompute the bytes. Refuses (throws) rather than emitting a file its
 * reader would reject later. Claude grant digests stay null for the manual Gemini-first path (Sam, 2026-12-14).
 */
function buildNightlyAuthorityFiles({ reviewedSource, orchestrationSha, stateRoot, domain, actorId, nonce, notBefore, notAfter,
    claudeGrantDigests = { 'J1.b': null, 'J3.b': null }, claudeFallbackDigests = null, selection = null } = {}) {
    const { servedSha, sourceSha, gitDiffSha256 } = reviewedSource ?? {};
    if (!SHA.test(servedSha ?? '') || !SHA.test(sourceSha ?? '') || !DIGEST.test(gitDiffSha256 ?? '')) throw Error('reviewed-source-invalid');
    if (!SHA.test(orchestrationSha ?? '')) throw Error('orchestration-sha-invalid');
    if (!SHA.test(stateRoot ?? '')) throw Error('state-root-invalid');
    if (!DOMAIN.test(domain ?? '')) throw Error('domain-invalid');
    if (!Number.isSafeInteger(actorId) || actorId < 1) throw Error('actor-invalid');
    if (!DIGEST.test(nonce ?? '')) throw Error('nonce-invalid');
    const start = utcMs(notBefore), end = utcMs(notAfter);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 3_600_000
        || notBefore.slice(0, 10) !== notAfter.slice(0, 10)) throw Error('approval-window-invalid');
    const grants = { 'J1.b': claudeGrantDigests['J1.b'] ?? null, 'J3.b': claudeGrantDigests['J3.b'] ?? null };
    const geminiFirst = grants['J1.b'] === null && grants['J3.b'] === null;
    if (!geminiFirst && !(DIGEST.test(grants['J1.b'] ?? '') && DIGEST.test(grants['J3.b'] ?? ''))) throw Error('claude-grants-incomplete');
    // PO 12-22: each coaching leg's Claude fallback grant digest (J1, J3.a, J3.b, J8; each a digest or null), set only once Sam
    // has verified the caps, scope and admission checks. Omitted by default, so the scope and its pinned digest are unchanged.
    if (claudeFallbackDigests !== null && !(claudeFallbackDigests && typeof claudeFallbackDigests === 'object' &&
        Object.keys(claudeFallbackDigests).length === FALLBACK_LEGS.length && FALLBACK_LEGS.every(id =>
            Object.hasOwn(claudeFallbackDigests, id) && (claudeFallbackDigests[id] === null || DIGEST.test(claudeFallbackDigests[id] ?? ''))) &&
        FALLBACK_LEGS.some(id => claudeFallbackDigests[id] !== null))) throw Error('claude-fallback-digest-invalid');
    const slot = `${notBefore.slice(0, 10)}T03:00:00Z`;

    const policy = Buffer.from(JSON.stringify({ schema: 'nightly-browser-standing-policy/v1', repository: REPOSITORY, workflow: WORKFLOW,
        stateRoot, domain, allowed: [...IDS], coachProvider: 'none', maxCreatesPerLeg: 1 }));
    const pairs = Buffer.from(JSON.stringify(Object.fromEntries(IDS.map((id) => {
        const command = ordinaryBrowserCommand(id);
        if (!command) throw Error(`no-ordinary-command:${id}`);
        return [id, { schema: 'nightly-browser-spec-pair/v1', servedSha, sourceSha, gitDiffSha256, dispatchId: id, command: [...command] }];
    }))));
    const scope = Buffer.from(JSON.stringify({ schema: 'nightly-additional-standing/v2', orchestrationSha, servedSha,
        firstSlot: slot, lastSlot: slot, maximumSlots: 1, claudeGrantDigests: grants,
        ...(claudeFallbackDigests === null ? {} : { claudeFallbackDigests: Object.fromEntries(FALLBACK_LEGS.map(id => [id, claudeFallbackDigests[id]])) }),
        recoveryScope: 'first-attempt-exact-nightly-main',
        trialExpiry: { maxOwnedAccounts: 1, maxExpiryWrites: 1, maxSaveRefusalProbes: 1, maxCoachingProbes: 1 },
        sandbox: { mode: 'stripe-test-mode', lanes: ['conversion', 'account_deletion', 'paid_account_kept', 'weekly-billing'],
            maxWeeklyCustomers: 1, liveCharges: false } }));
    // Sam 12-17 option B: a selected subset is pinned in the one-run approval (v2). No selection keeps v1 = the full nightly.
    if (selection !== null && (typeof selection !== 'object' || !selection.request || !Array.isArray(selection.authorized)
        || selection.authorized.length === 0)) throw Error('selection-invalid');
    const manual = Buffer.from(JSON.stringify(selection === null
        ? { schema: 'nightly-manual-once/v1', actorId, nonce, checkoutSha: orchestrationSha, servedSha, notBefore, notAfter }
        : { schema: 'nightly-manual-once/v2', actorId, nonce, checkoutSha: orchestrationSha, servedSha, notBefore, notAfter,
            selection: selection.request, authorizedLegs: [...selection.authorized] }));
    return {
        files: new Map([[FILES.policy, policy], [FILES.pairs, pairs], [FILES.scope, scope], [FILES.manual, manual]]),
        // Names and non-secret digests only; the authority commit is known only after these files are committed.
        environment: {
            NIGHTLY_PARENT_ADMISSION: 'reviewed', NIGHTLY_RUN_OWNED_BROWSER: 'enabled',
            NIGHTLY_REVIEWED_POLICY_SHA256: sha256(policy), NIGHTLY_REVIEWED_TEST_PAIRS_SHA256: sha256(pairs),
            NIGHTLY_ADDITIONAL_SCOPE_SHA256: sha256(scope), NIGHTLY_MANUAL_APPROVAL_SHA256: sha256(manual),
        },
        // Exactly the nightly-node.yml workflow_dispatch inputs (GitHub rejects undeclared ones); the slot is metadata.
        dispatch: { mode: 'full-once', approval_nonce: nonce, expected_release_sha: servedSha },
        slot,
    };
}

/**
 * The v2 selection for the reviewed failed-legs diagnostic (Dec 25 15:41Z product decision): exactly one of the two reviewed
 * leg sets, authorized exactly, bound to the prior run's report identity (failed-legs-reference.cjs: run, head/served SHA,
 * attempt, workflow, event, report artifact id/size/digest and the committed copy's digest). Refuses (throws) any other
 * set, an unreviewed prior run, or a listed leg that did not fail there, so no approval is built that the selector would
 * refuse. Pass it as `selection` above; the approval's own digest then pins the binding.
 */
function failedLegsSelection({ legs, rerunOf } = {}) {
    if (!Array.isArray(legs) || legs.length === 0 || legs.some(id => typeof id !== 'string' || !/^J[1-9](\.[a-z])?$/.test(id))
        || new Set(legs).size !== legs.length || !/^[1-9]\d{0,15}$/.test(rerunOf ?? '')) throw Error('failed-legs-selection-invalid');
    const loaded = loadReference(rerunOf);
    if (!loaded.ok) throw Error(`failed-legs-selection-${loaded.reason}`);
    const report = referenceIdentity(loaded);
    const bound = resolveReviewedRerun({ rerunOf, legs, report });
    if (!bound.ok) throw Error(`failed-legs-selection-${bound.reason.replace(/^selection-failed-legs-/, '')}`);
    const sorted = [...legs].sort();
    return { request: { mode: 'failed-legs', legs: sorted, rerunOf, report }, authorized: [...sorted] };
}

/**
 * Write the files create-only into a directory this call creates (0700), each file 0600: the manual approval file carries
 * the run's nonce. An existing path (directory, file or symlink, dangling or not) is refused, never reused, and the
 * created directory is re-checked as a real directory, not a symlink, before anything is written into it.
 */
function writeNightlyAuthorityFiles(dir, built) {
    if (!path.isAbsolute(dir ?? '')) throw Error('output-dir-must-be-absolute');
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) {
        throw Error(e?.code === 'EEXIST' ? 'output-dir-already-exists' : 'output-dir-not-created');
    }
    const made = fs.lstatSync(dir);
    if (!made.isDirectory() || made.isSymbolicLink() || fs.readdirSync(dir).length) throw Error('output-dir-not-private');
    fs.chmodSync(dir, 0o700);
    for (const [name, bytes] of built.files) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
        fs.chmodSync(file, 0o600);
    }
}

/**
 * The dispatch inputs carry the run's approval nonce. Keep them out of stdout and logs: write them create-only, owner-read
 * only (0600), to an absolute path outside the authority directory, so they are never committed with the four files.
 */
function writeDispatchPrivately(file, dispatch, authorityDir) {
    if (!path.isAbsolute(file ?? '')) throw Error('dispatch-path-must-be-absolute');
    const rel = path.relative(path.resolve(authorityDir ?? '/'), path.resolve(file));
    if (authorityDir && (rel === '' || !rel.startsWith('..'))) throw Error('dispatch-path-inside-authority-dir');
    fs.writeFileSync(file, `${JSON.stringify(dispatch)}\n`, { flag: 'wx', mode: 0o600 });
    fs.chmodSync(file, 0o600);
}

const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** What the CLI prints: everything needed to review and install, except the nonce. */
function publicSummary(built, dispatchPath) {
    const { mode, expected_release_sha } = built.dispatch;
    return { files: [...built.files.keys()], environment: built.environment,
        slot: built.slot, dispatch: { mode, expected_release_sha, approval_nonce_file: dispatchPath } };
}

if (require.main === module) {
    // node make-nightly-authority-files.cjs --served <sha> --approved-source <sha> --state-root <sha> --domain <d>
    //   --actor-id <n> --not-before <UTC> --not-after <UTC> --out <absolute new dir> --dispatch-out <absolute new file>
    //   [--fallback-digests '{"J1":<sha256|null>,"J3.a":…,"J3.b":…,"J8":…}' (each coaching leg's Claude fallback grant)]
    // Run from a clean checkout of the orchestration commit (the main SHA the nightly will run).
    const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
    const { execFileSync } = require('node:child_process');
    const { readReviewedSourcePair } = require('./reviewed-source-compatibility.cjs');
    const cwd = process.cwd();
    const orchestrationSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd }).toString().trim();
    const reviewedSource = readReviewedSourcePair({ cwd, servedSha: arg('served'), currentSha: orchestrationSha, approvedSha: arg('approved-source') });
    // Optional subset: --selection '<json request>' --authorized-legs '<json leg list>' (both or neither).
    const selection = arg('selection') === undefined && arg('authorized-legs') === undefined ? null
        : { request: JSON.parse(arg('selection')), authorized: JSON.parse(arg('authorized-legs')) };
    // A selection the issuer would refuse gets no files, and the reviewer sees exactly what an accepted one launches.
    const previewed = selection === null ? null : selectionPreview(selection);
    if (previewed && !previewed.ok) throw Error(`selection-refused:${previewed.reason}`);
    const built = buildNightlyAuthorityFiles({ reviewedSource, orchestrationSha, stateRoot: arg('state-root'), domain: arg('domain'),
        actorId: Number(arg('actor-id')), nonce: randomBytes(32).toString('hex'), notBefore: arg('not-before'), notAfter: arg('not-after'),
        claudeFallbackDigests: arg('fallback-digests') === undefined ? null : JSON.parse(arg('fallback-digests')), selection });
    const dispatchOut = arg('dispatch-out');
    if (!path.isAbsolute(dispatchOut ?? '')) throw Error('dispatch-path-must-be-absolute');
    if (!path.isAbsolute(arg('out') ?? '')) throw Error('output-dir-must-be-absolute');
    if (fs.existsSync(arg('out')) || isLink(arg('out'))) throw Error('output-dir-already-exists'); // before the dispatch write
    writeDispatchPrivately(dispatchOut, built.dispatch, arg('out')); // first: a refused dispatch path leaves no authority files
    writeNightlyAuthorityFiles(arg('out'), built);
    process.stdout.write(`${JSON.stringify({ ...publicSummary(built, dispatchOut), ...(previewed ? { preview: previewed.preview } : {}) }, null, 2)}\n`);
}

module.exports = { failedLegsSelection, FILES, buildNightlyAuthorityFiles, writeNightlyAuthorityFiles, writeDispatchPrivately, publicSummary };
