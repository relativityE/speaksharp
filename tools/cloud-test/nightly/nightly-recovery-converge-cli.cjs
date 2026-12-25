"use strict";
/**
 * #2225: the protected recovery STATE WRITER job's entry point (Sam, 12-16: a dedicated rc-gates job with job-level
 * contents: write and no database credentials). It never touches the database or Auth. Its only account input is the
 * content-free delete report produced, in THIS same run and attempt at THIS commit, by the successful recovery producer job
 * (runOwnedStartRecoveryReport.mjs); a report from another run, attempt or commit is refused.
 *
 * It mirrors the producer's authority (main, first attempt, the exact-commit delete acknowledgement, the exact recovery
 * spec), reads the state since the REAL configured cleanup baseline through the canonical reader (prior-cleanup-read.cjs),
 * builds the recovery record bound to this dispatch, converges BOTH Dec 16 records in one compare-and-swap commit
 * (nightly-recovery-converge.cjs), then re-reads the state and requires, on that one snapshot, the exact claim, the pinned
 * base and a J7.c record that clears it, before the UNCHANGED prior-cleanup gate may report success. Prints codes only.
 */
const { isDeepStrictEqual } = require('node:util');
const { NIGHTLY_LEG_RECOVERY_TARGET, J1E_RECOVERY_TARGET, J1E_RECOVERY_SPEC, J1AB_RECOVERY_TARGET, J1AB_RECOVERY_SPEC, buildJ1abRecoveryRecords, targetKey, claimIsTarget, buildRecoveryRecord, clearsLeg } = require('./nightly-recovery-record.cjs');
const { convergeRecoveryState, convergeJ1abRecoveryState, DEC16_CLEANUP_BASE, DEC19_CLEANUP_BASE, DEC25_CLEANUP_BASE } = require('./nightly-recovery-converge.cjs');
const { readPriorCleanupFiles } = require('./prior-cleanup-read.cjs');
const { priorCleanupAdmission } = require('./prior-cleanup-gate.cjs');

const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const SPEC = 'tests/live/nightly-leg-recovery.live.spec.ts';
const REPORT_KEYS = ['attempt', 'deleted', 'found', 'leg', 'mode', 'remaining', 'runId', 'status'].join();

function parse(text) { try { return JSON.parse(text ?? ''); } catch { return undefined; } }

/** The three records the recovery must leave, all present on ONE snapshot, before the gate's answer counts. */
function snapshotHasRecovery(files, { claim, target }) {
    const key = targetKey(target);
    // Run 51804393186: its own stored cleanup record, and BOTH the J1.a and J1.b records on the same snapshot.
    if (target === J1AB_RECOVERY_TARGET) return isDeepStrictEqual(files[`occurrence/${key}.json`], claim) &&
        isDeepStrictEqual(files[`cleanup/${key}.json`], DEC25_CLEANUP_BASE) &&
        J1AB_RECOVERY_TARGET.legs.every((leg) => clearsLeg(files[`recovery/${key}/${leg}.json`], claim, { ...J1AB_RECOVERY_TARGET, leg }));
    return isDeepStrictEqual(files[`occurrence/${key}.json`], claim) &&
        isDeepStrictEqual(files[`cleanup/${key}.json`], target.leg === J1E_RECOVERY_TARGET.leg ? DEC19_CLEANUP_BASE : DEC16_CLEANUP_BASE) &&
        clearsLeg(files[`recovery/${key}/${target.leg}.json`], claim, target);
}

/** The one target a recovery spec may write for: the spec, never an input, picks it. */
const targetForSpec = (spec) => (spec === J1E_RECOVERY_SPEC ? J1E_RECOVERY_TARGET : spec === J1AB_RECOVERY_SPEC ? J1AB_RECOVERY_TARGET : NIGHTLY_LEG_RECOVERY_TARGET);
const specForTarget = (target) => (target === J1AB_RECOVERY_TARGET ? J1AB_RECOVERY_SPEC : target.leg === J1E_RECOVERY_TARGET.leg ? J1E_RECOVERY_SPEC : SPEC);

async function run(env = process.env, { api, target = targetForSpec(env.NIGHTLY_RECOVERY_SPEC) } = {}) {
    const no = (reason) => ({ written: false, reason });
    if (env.GITHUB_RUN_ATTEMPT !== '1' || !RUN.test(env.GITHUB_RUN_ID ?? '') || !SHA.test(env.GITHUB_SHA ?? ''))
        return no('nightly-recovery-writer-attempt-invalid');
    // The producer's authority, mirrored: main only, the delete acknowledgement bound to this exact commit, the exact spec.
    if (env.GITHUB_REF !== 'refs/heads/main' || env.NIGHTLY_RECOVERY_ACK !== `RWT-INTERRUPTED-RUN-RECOVERY-DELETE@${env.GITHUB_SHA}` ||
        env.NIGHTLY_RECOVERY_SPEC !== specForTarget(target)) return no('nightly-recovery-writer-unauthorized');
    if (typeof api !== 'function') return no('nightly-recovery-writer-unbound');
    // The report is data from the successful producer job of THIS run, attempt and commit; never another run's report.
    const producer = parse(env.NIGHTLY_RECOVERY_PRODUCER);
    const j1e = target.leg === J1E_RECOVERY_TARGET.leg;
    // Gate 3 always fails a diagnostic run as release qualification (rc-gates "Reject diagnostic run as release qualification"),
    // after the recovery and its report publication. For J1.e and run 51804393186's J1 the producer is that intentionally failed
    // job, accepted only with its own successful report publication.
    const rejectedDiagnostic = j1e || target === J1AB_RECOVERY_TARGET;
    if ((rejectedDiagnostic && env.NIGHTLY_RECOVERY_PUBLISH_OUTCOME !== 'success') ||
        !isDeepStrictEqual(producer, { runId: env.GITHUB_RUN_ID, attempt: 1, sha: env.GITHUB_SHA, conclusion: rejectedDiagnostic ? 'failure' : 'success' }))
        return no('nightly-recovery-report-not-this-run');
    const report = parse(env.NIGHTLY_RECOVERY_REPORT);
    if (report === undefined) return no('nightly-recovery-report-unreadable');
    // Content-free by shape: exactly the delete report's fields, nothing that could carry an account or a pin.
    if (report === null || typeof report !== 'object' || Array.isArray(report) || Object.keys(report).sort().join() !== REPORT_KEYS)
        return no('nightly-recovery-report-shape');
    // The REAL configured baseline, never a default: without it the writer fails closed (a configuration blocker).
    const baseline = { baselineCommit: env.NIGHTLY_CLEANUP_BASELINE_COMMIT, baselineDate: env.NIGHTLY_CLEANUP_BASELINE_DATE };
    try {
        const before = await readPriorCleanupFiles({ api, ...baseline });
        if (!before.read) return no(before.reason);
        const claim = before.files[`occurrence/${targetKey(target)}.json`];
        if (!claimIsTarget(claim, target)) return no('nightly-recovery-claim-unverified');
        const recovery = { runId: env.GITHUB_RUN_ID, attempt: 1, sha: env.GITHUB_SHA };
        let written;
        if (target === J1AB_RECOVERY_TARGET) {
            // One account, two legs: both records are built or neither, and written in one commit on the run's own stored cleanup record.
            const records = buildJ1abRecoveryRecords({ claim, report, recovery });
            if (!records) return no('nightly-recovery-record-unbuildable');
            written = await convergeJ1abRecoveryState({ claim, records, api });
            if (written.written !== true && written.written !== 'existing') return written;
        } else {
            const record = buildRecoveryRecord({ claim, report, target, recovery });
            if (!record) return no('nightly-recovery-record-unbuildable');
            written = await convergeRecoveryState({ claim, record, api, target });
            if (written.written !== true && written.written !== 'existing') return written;
        }
        const after = await readPriorCleanupFiles({ api, ...baseline });
        if (!after.read) return { ...written, records: 'unverified', admission: after.reason };
        if (!snapshotHasRecovery(after.files, { claim, target }))
            return { ...written, records: 'unverified', admission: 'nightly-recovery-readback-incomplete' };
        // Sam, 12-16: the exact J7.c records being confirmed is a separate fact from the next nightly being admitted; an
        // unrelated unresolved night can still hold the gate after this recovery is done.
        const gate = priorCleanupAdmission({ baselineDate: baseline.baselineDate, files: after.files });
        return { ...written, records: 'confirmed', admission: gate.admitted ? 'admitted' : gate.reason };
    } catch {
        return no('nightly-recovery-writer-failed');
    }
}

/**
 * The producer job's credential-free publish step: the report file the recovery spec wrote, as one compact JSON line for
 * the job output, only when it is exactly the CLEARED 8-key report. Anything else publishes nothing.
 */
function publishableReport(text, target = NIGHTLY_LEG_RECOVERY_TARGET) {
    const report = parse(text);
    if (report === null || typeof report !== 'object' || Array.isArray(report) || Object.keys(report).sort().join() !== REPORT_KEYS)
        return null;
    // Sam, #2225 review: every field a scalar of the exact expected type and value, bound to the pinned target, before it
    // is published (the writer also refuses a mismatch; this keeps anything else out of the job outputs).
    if (report.mode !== 'delete' || report.status !== 'CLEARED' || report.found !== 1 || report.deleted !== 1 || report.remaining !== 0 ||
        report.runId !== target.runId || report.attempt !== target.attempt || report.leg !== target.leg)
        return null;
    return JSON.stringify(report);
}

module.exports = { run, snapshotHasRecovery, publishableReport, targetForSpec };

if (require.main === module && process.argv[2] === 'publish') {
    // Producer side (gate 3, credential-free step): report file -> job outputs bound to this run, attempt and commit.
    const fs = require('node:fs');
    let line = null;
    try { line = publishableReport(fs.readFileSync(process.argv[3], 'utf8'), targetForSpec(process.env.NIGHTLY_RECOVERY_SPEC)); } catch { line = null; }
    if (!line || !process.env.GITHUB_OUTPUT) {
        process.stdout.write('nightly-recovery-report-unpublishable\n');
        process.exitCode = 78;
    } else {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `report=${line}\nrun_id=${process.env.GITHUB_RUN_ID}\nrun_attempt=${process.env.GITHUB_RUN_ATTEMPT}\nsha=${process.env.GITHUB_SHA}\n`);
        process.stdout.write('nightly-recovery-report-published\n');
    }
} else if (require.main === module) {
    const { makeGh } = require('./prepare-hosted-browser-admission.cjs');
    run(process.env, { api: process.env.GH_TOKEN ? makeGh(process.env.GH_TOKEN) : undefined }).then(r => {
        process.stdout.write(`${JSON.stringify(r)}\n`);
        // 0: the exact records are confirmed on the re-read snapshot AND the unchanged gate admits. 2: the records are
        // confirmed but another night still holds the gate (the recovery is done; the nightly is not yet admitted). 78:
        // anything else; 'unconfirmed' fails the job and a fresh dispatch re-reads and converges.
        const stored = (r.written === true || r.written === 'existing') && r.records === 'confirmed';
        process.exitCode = stored && r.admission === 'admitted' ? 0 : stored ? 2 : 78;
    });
}
