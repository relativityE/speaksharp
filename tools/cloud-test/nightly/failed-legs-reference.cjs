"use strict";
/**
 * The immutable prior report a failed-legs diagnostic rerun is bound to (review, Dec 25: the selector stays not cleared
 * until it binds the reviewed selections to the prior immutable report and preserves quotas, dependencies and
 * nonqualification).
 *
 * How the binding works:
 *   1. A reviewed, content-free copy of the prior run's per-leg verdicts and identity is committed beside this file
 *      (failed-legs-reference/run-<id>.json) and pinned here by its SHA-256. A copy whose bytes differ is refused.
 *   2. Only the reviewed selections below are accepted, each exactly (as a set) and only for its own prior run. Every
 *      listed leg must read FAIL, HOLD or INVALID in that copy: a leg that passed there, or is missing, is refused. NOT RUN is
 *      accepted only for the legs a selection names in `notRun`.
 *   3. The one-run approval's selection must carry `report`, the exact identity below (run, head/served SHA, attempt,
 *      workflow, event, conclusion, the report artifact's id, name, size and digest, and the copy's digest). The approval
 *      is pinned by its own digest, so a different report can never be named after review.
 *   4. Before any read of reviewed pairs or any reservation, the issuer re-reads the prior run, its report artifact's
 *      metadata and its state claim through the Actions/contents API with its read-only token, and refuses on any
 *      difference (rerunIdentityProblem). The artifact's bytes are not read at admission: its retention is one day and
 *      its download leaves api.github.com, so the reviewed copy plus the artifact digest is the binding, and the reviewer
 *      checks the copy's verdicts against the downloaded artifact once.
 * The selection carries nothing a run can widen: legs, quota and prior run are all fixed here.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const SCHEMA = 'speaksharp-nightly-failed-legs-reference/v1';
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const ARTIFACT_DIGEST = /^sha256:[a-f0-9]{64}$/;
/** A listed leg must have one of these verdicts in the prior report. PASS (or no verdict) refuses. */
const NOT_PASSED = Object.freeze(['FAIL', 'HOLD', 'INVALID']);

/** The reviewed prior runs: the committed copy of each one's report identity and verdicts, pinned by SHA-256. */
const REVIEWED_RERUNS = Object.freeze({
    '51804393186': Object.freeze({ file: 'failed-legs-reference/run-51804393186.json',
        sha256: '0dac54c07fa56b0cfd326668e2fab11bc09199254e6145a6c968be02ff591440' }),
    '52797861259': Object.freeze({ file: 'failed-legs-reference/run-52797861259.json',
        sha256: '0cde7cfff79b3fff98bcc35edb739666a4079d63678a5089a94699bbe065bfc4' }),
});

/**
 * The only failed-legs selections accepted, each exactly: its legs (as a set), its prior run and its reviewed coaching
 * request total (the sum of its dispatches' reviewed counts; a plan carrying any other total is refused).
 */
const REVIEWED_SELECTIONS = Object.freeze([
    Object.freeze({ id: 'coaching-4', rerunOf: '51804393186', coachingRequests: 4,
        legs: Object.freeze(['J1.a', 'J1.b', 'J1.d', 'J4.a', 'J5.c', 'J6']) }),
    Object.freeze({ id: 'coaching-11', rerunOf: '51804393186', coachingRequests: 11,
        legs: Object.freeze(['J3.a', 'J3.b']) }),
    // Dec 30: the four legs of 52797861259 that did not pass. J1.f and J7.d are one job on its own disposable stack (Stripe test
    // mode); that stack never started, so the report says NOT RUN for these two legs, and only for them is that accepted.
    Object.freeze({ id: 'deletion-coaching-11', rerunOf: '52797861259', coachingRequests: 11,
        legs: Object.freeze(['J1.f', 'J3.a', 'J3.b', 'J7.d']), notRun: Object.freeze(['J1.f', 'J7.d']) }),
]);

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keysAre = (o, keys) => plain(o) && Object.keys(o).sort().join(',') === [...keys].sort().join(',');

/** The committed copy for `rerunOf`, verified against its pinned digest and shape, or a refusal. `read`/`pins`: tests only. */
function loadReference(rerunOf, { read = (f) => fs.readFileSync(path.join(__dirname, f)), pins = REVIEWED_RERUNS } = {}) {
    const pin = Object.hasOwn(pins, rerunOf ?? '') ? pins[rerunOf] : null;
    if (!pin) return { ok: false, reason: 'failed-legs-rerun-not-reviewed' };
    let bytes, ref;
    try { bytes = read(pin.file); ref = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return { ok: false, reason: 'failed-legs-reference-unverified' }; }
    if (sha256(bytes) !== pin.sha256) return { ok: false, reason: 'failed-legs-reference-unverified' };
    const { run, report, legVerdicts } = ref ?? {};
    if (!keysAre(ref, ['schema', 'rerunOf', 'run', 'report', 'legVerdicts']) || ref.schema !== SCHEMA || ref.rerunOf !== rerunOf
        || !keysAre(run, ['workflow', 'event', 'headBranch', 'headSha', 'servedSha', 'attempt', 'conclusion', 'claim'])
        || run.workflow !== WORKFLOW || run.event !== 'workflow_dispatch' || run.headBranch !== 'main' || !SHA.test(run.headSha ?? '')
        || !SHA.test(run.servedSha ?? '') || run.attempt !== 1 || typeof run.conclusion !== 'string'
        || !new RegExp(String.raw`^occurrence\/\d{4}-\d{2}-\d{2}-run-${rerunOf}\.json$`).test(run.claim ?? '')
        || !keysAre(report, ['artifactName', 'artifactId', 'artifactDigest', 'artifactSize'])
        || report.artifactName !== `nightly-journey-report-${rerunOf}-1` || !Number.isSafeInteger(report.artifactId) || report.artifactId < 1
        || !ARTIFACT_DIGEST.test(report.artifactDigest ?? '') || !Number.isSafeInteger(report.artifactSize) || report.artifactSize < 1
        || !plain(legVerdicts) || Object.entries(legVerdicts).some(([k, v]) => !/^J[1-9](\.[a-z])?$/.test(k) || typeof v !== 'string'))
        return { ok: false, reason: 'failed-legs-reference-unverified' };
    return { ok: true, reference: ref, sha256: pin.sha256 };
}

/** The identity an approval's selection must carry as `report`, exactly. */
function referenceIdentity({ reference, sha256: digest }) {
    const { run, report } = reference;
    return { referenceSha256: digest, workflow: run.workflow, event: run.event, headBranch: run.headBranch, headSha: run.headSha,
        servedSha: run.servedSha, attempt: run.attempt, conclusion: run.conclusion, claim: run.claim, artifactName: report.artifactName,
        artifactId: report.artifactId, artifactDigest: report.artifactDigest, artifactSize: report.artifactSize };
}

/** The reviewed selection whose leg set is exactly `legs` for `rerunOf`, or null (a subset, superset or union is null). */
function reviewedSelectionFor(rerunOf, legs) {
    if (!Array.isArray(legs)) return null;
    const want = [...legs].sort();
    return REVIEWED_SELECTIONS.find(s => s.rerunOf === rerunOf && isDeepStrictEqual([...s.legs].sort(), want)) ?? null;
}

/**
 * Resolve a failed-legs request against its prior report: the prior run must be reviewed, its committed copy intact, the
 * approval's `report` identical to that copy's identity, the leg set exactly one reviewed selection, and every listed leg
 * not passed there. Returns the identity and the reviewed selection, or a refusal reason (selection-failed-legs-*).
 */
function resolveReviewedRerun({ rerunOf, legs, report }, opts) {
    const loaded = loadReference(rerunOf, opts);
    if (!loaded.ok) return { ok: false, reason: `selection-${loaded.reason}` };
    const identity = referenceIdentity(loaded);
    if (!isDeepStrictEqual(report, identity)) return { ok: false, reason: 'selection-failed-legs-report-identity-mismatch' };
    const selection = reviewedSelectionFor(rerunOf, legs);
    if (!selection) return { ok: false, reason: 'selection-failed-legs-not-reviewed' };
    for (const leg of selection.legs) {
        const verdict = Object.hasOwn(loaded.reference.legVerdicts, leg) ? loaded.reference.legVerdicts[leg] : null;
        if (!NOT_PASSED.includes(verdict) && !(verdict === 'NOT RUN' && selection.notRun?.includes(leg))) return { ok: false, reason: 'selection-failed-legs-leg-not-failed-in-report', leg, verdict };
    }
    return { ok: true, identity, selection: { id: selection.id, coachingRequests: selection.coachingRequests } };
}

/**
 * Why the prior run as GitHub reports it now differs from the reviewed identity, or null. `run` is GET actions/runs/<id>,
 * `artifacts` is GET actions/runs/<id>/artifacts?name=<artifactName>, `claim` is the decoded state claim. An expired
 * artifact still names the same id, size and digest; one that is gone, duplicated or different refuses.
 */
function rerunIdentityProblem({ identity, rerunOf, run, artifacts, claim }) {
    const bad = 'failed-legs-report-identity-mismatch';
    if (!plain(identity) || !RUN.test(rerunOf ?? '')) return bad;
    if (!plain(run) || run.id !== Number(rerunOf) || ![identity.workflow, `${identity.workflow}@refs/heads/main`].includes(run.path)
        || run.event !== identity.event || run.head_branch !== identity.headBranch || run.head_sha !== identity.headSha
        || run.run_attempt !== identity.attempt || run.status !== 'completed' || run.conclusion !== identity.conclusion
        || run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO) return bad;
    const named = Array.isArray(artifacts?.artifacts) ? artifacts.artifacts.filter(a => a?.name === identity.artifactName) : [];
    const a = named.length === 1 ? named[0] : null;
    if (!a || a.id !== identity.artifactId || a.digest !== identity.artifactDigest || a.size_in_bytes !== identity.artifactSize
        || a.workflow_run?.id !== Number(rerunOf) || a.workflow_run?.head_sha !== identity.headSha) return bad;
    if (!plain(claim) || claim.schema !== 'speaksharp-nightly-claim/v1' || claim.runId !== rerunOf || claim.attempt !== identity.attempt
        || claim.sourceSha !== identity.headSha || claim.servedSha !== identity.servedSha) return bad;
    return null;
}

/** The issuer's read of the prior run (read-only GETs inside this repository), then rerunIdentityProblem. Throws on I/O. */
async function readRerunIdentityProblem({ readGithub, plan }) {
    const identity = plan?.rerunReport, rerunOf = plan?.rerunOf;
    if (!plain(identity) || !RUN.test(rerunOf ?? '') || !/^[a-z0-9.-]{1,80}$/.test(identity.artifactName ?? '')
        || !/^occurrence\/[0-9a-z-]{1,40}\.json$/.test(identity.claim ?? '')) return 'failed-legs-report-identity-mismatch';
    const run = await readGithub(`/repos/${REPO}/actions/runs/${rerunOf}`);
    const artifacts = await readGithub(`/repos/${REPO}/actions/runs/${rerunOf}/artifacts?name=${identity.artifactName}`);
    const file = await readGithub(`/repos/${REPO}/contents/${identity.claim}?ref=nightly-regression-state`);
    let claim = null;
    if (file?.type === 'file' && file.encoding === 'base64' && typeof file.content === 'string' && file.size > 0 && file.size <= 8192) {
        try { claim = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')); } catch { claim = null; }
    }
    return rerunIdentityProblem({ identity, rerunOf, run, artifacts, claim });
}

module.exports = { REVIEWED_RERUNS, REVIEWED_SELECTIONS, NOT_PASSED, loadReference, referenceIdentity, reviewedSelectionFor,
    resolveReviewedRerun, rerunIdentityProblem, readRerunIdentityProblem };
