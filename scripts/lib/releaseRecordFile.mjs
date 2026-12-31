// Validates a saved release record: the exact JSON the release-record workflow uploaded, kept verbatim in Git under
// product_release/release-records/. Strict allow-lists at every level keep anything unsanitized out, and the
// cross-field rules mean a saved CANDIDATE or VERIFIED_LIVE can't hide a failed job or an unheld safety check.
import { CARRIED_RELEASE_JOBS, REQUIRED_RELEASE_JOBS } from '../production-release-policy.mjs';
import { HOLD_REASONS } from './releaseDocumentationRecord.mjs';

export const RELEASE_RECORDS_DIR = 'product_release/release-records';
const SHA = /^[0-9a-f]{40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const ORIGIN = 'https://speaksharp-public.vercel.app';
const STATES = new Set(['CANDIDATE', 'VERIFIED_LIVE', 'HOLD']);
const PHASE_OF = { CANDIDATE: 'candidate', VERIFIED_LIVE: 'live' };
const CHECKS = new Set(['HELD', 'NOT_HELD', 'UNVERIFIED']);
const JOB_CONCLUSIONS = new Set(['success', 'failure', 'cancelled', 'skipped', 'timed_out', 'neutral',
    'action_required', 'stale', 'startup_failure', 'not_completed', 'missing', 'duplicate', 'other', 'unread', 'carried']);
const PRODUCTION = ['frontend', 'edge', 'schema', 'settings'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
function exactKeys(value, keys, where, errors) {
    if (!isObject(value)) { errors.push(`${where}: not an object`); return false; }
    const extra = Object.keys(value).filter(key => !keys.includes(key));
    const missing = keys.filter(key => !(key in value));
    if (extra.length) errors.push(`${where}: unexpected ${extra.join(', ')}`);
    if (missing.length) errors.push(`${where}: missing ${missing.join(', ')}`);
    return !extra.length && !missing.length;
}

function checkProduction(production, record, errors) {
    if (!exactKeys(production, PRODUCTION, 'production', errors)) return;
    for (const name of PRODUCTION) {
        const entry = production[name];
        if (entry?.state === 'UNVERIFIED') { exactKeys(entry, ['state'], `production.${name}`, errors); continue; }
        // Only the frontend can be VERIFIED, only by a live record, and only for the release SHA it read.
        const ok = name === 'frontend' && record.state === 'VERIFIED_LIVE'
            && exactKeys(entry, ['state', 'sha', 'source'], 'production.frontend', errors)
            && entry.state === 'VERIFIED' && entry.sha === record.releaseSha && entry.source === ORIGIN;
        if (!ok) errors.push(`production.${name}: only UNVERIFIED, or a live frontend VERIFIED for this SHA`);
    }
    if (record.state === 'VERIFIED_LIVE' && production.frontend?.state !== 'VERIFIED') {
        errors.push('VERIFIED_LIVE needs a VERIFIED frontend');
    }
}

function checkV2(record, errors) {
    const hold = record.state === 'HOLD';
    const keys = ['schemaVersion', 'state', 'phase', 'operation', 'releaseSha', 'observedAt',
        ...(hold ? ['reason'] : []), 'ci', 'requiredJobs', 'production', 'acceptance', 'recordRun', 'controls'];
    exactKeys(record, keys, 'record', errors);
    if (hold) {
        if (!HOLD_REASONS.includes(record.reason)) errors.push('HOLD needs a known reason');
        if (record.phase !== null && !['candidate', 'live'].includes(record.phase)) errors.push('phase invalid');
        if (record.operation !== null && !['frontend', 'edge-functions'].includes(record.operation)) errors.push('operation invalid');
    } else {
        if (record.phase !== PHASE_OF[record.state]) errors.push(`${record.state} needs phase ${PHASE_OF[record.state]}`);
        if (record.operation !== 'frontend' && !(record.state === 'CANDIDATE' && record.operation === 'edge-functions')) {
            errors.push('operation invalid for this state');
        }
    }
    if (!(SHA.test(record.releaseSha ?? '') || (hold && record.releaseSha === null))) errors.push('releaseSha must be a full SHA');
    const carried = isObject(record.ci) && 'carriedFrom' in record.ci ? record.ci.carriedFrom ?? {} : null;
    if (record.ci === null) {
        if (!hold) errors.push('ci missing');
    } else if (exactKeys(record.ci, ['workflow', 'event', 'branch', 'runId', 'attempt', ...(carried ? ['carriedFrom'] : [])], 'ci', errors)) {
        if (record.ci.workflow !== 'ci.yml' || record.ci.event !== 'push' || record.ci.branch !== 'main'
            || !positive(record.ci.runId) || !positive(record.ci.attempt)) errors.push('ci: not an exact main push run and attempt');
        // Only main's first attempt can carry, and only from another run.
        if (carried && exactKeys(carried, ['runId', 'attempt', 'headSha', 'testedSha'], 'ci.carriedFrom', errors)
            && (!positive(carried.runId) || carried.runId === record.ci.runId || !positive(carried.attempt)
                || !SHA.test(carried.headSha ?? '') || !SHA.test(carried.testedSha ?? '') || record.ci.attempt !== 1)) {
            errors.push('ci.carriedFrom: not an exact pull request run, attempt, head and tested commit');
        }
    }
    // Every required job is always listed, in the policy's order. On HOLD a job the record never read is `unread`,
    // distinct from `missing` (the CI run lacked it) and from a failure.
    if (!Array.isArray(record.requiredJobs)) {
        errors.push('requiredJobs must be a list');
    } else {
        for (const [i, job] of record.requiredJobs.entries()) {
            if (exactKeys(job, ['name', 'conclusion'], `requiredJobs[${i}]`, errors) && !JOB_CONCLUSIONS.has(job.conclusion)) {
                errors.push(`requiredJobs[${i}]: unknown conclusion`);
            }
        }
        if (JSON.stringify(record.requiredJobs.map(job => job?.name)) !== JSON.stringify(REQUIRED_RELEASE_JOBS)) {
            errors.push('requiredJobs must list every required job, in order');
        }
        // With a named source run, exactly the carried jobs say `carried`. Without one, none may.
        const expected = (job) => (carried && CARRIED_RELEASE_JOBS.includes(job?.name) ? 'carried' : 'success');
        if (!hold && record.requiredJobs.some(job => job?.conclusion !== expected(job))) {
            errors.push(`${record.state} needs every required job to be success${carried ? ', or carried from the named run' : ''}`);
        }
        if (hold && !carried && record.requiredJobs.some(job => job?.conclusion === 'carried')) {
            errors.push('carried jobs need ci.carriedFrom');
        }
    }
    if (exactKeys(record.recordRun, ['workflow', 'runId', 'attempt'], 'recordRun', errors)
        && (record.recordRun.workflow !== 'release-record.yml' || !positive(record.recordRun.runId) || !positive(record.recordRun.attempt))) {
        errors.push('recordRun: not a release-record.yml run and attempt');
    }
    if (exactKeys(record.controls, ['staleSha', 'edgeWithoutReceipt'], 'controls', errors)) {
        if (!CHECKS.has(record.controls.staleSha) || !CHECKS.has(record.controls.edgeWithoutReceipt)) errors.push('controls: HELD, NOT_HELD or UNVERIFIED only');
        if (!hold && (record.controls.staleSha !== 'HELD' || record.controls.edgeWithoutReceipt !== 'HELD')) {
            errors.push(`${record.state} needs both safety checks HELD`);
        }
    }
}

// v1 is only the first automatic record (main 192977d2, record run 47950790700 attempt 1), preserved as-is before the
// v2 schema. It is accepted as pre-v2 and never counts as v2 proof: it has no per-job results, no safety-check
// results and no record-run binding (its run id is known only from its file name).
function checkV1(record, errors) {
    exactKeys(record, ['schemaVersion', 'state', 'operation', 'releaseSha', 'observedAt', 'ci', 'production', 'acceptance'], 'record', errors);
    if (record.state === 'HOLD') errors.push('v1 never saved a HOLD record');
    if (record.operation !== 'frontend') errors.push('operation invalid');
    if (!SHA.test(record.releaseSha ?? '')) errors.push('releaseSha must be a full SHA');
    if (exactKeys(record.ci, ['workflow', 'event', 'branch', 'runId', 'attempt', 'url'], 'ci', errors)) {
        if (record.ci.workflow !== 'ci.yml' || record.ci.event !== 'push' || record.ci.branch !== 'main'
            || !positive(record.ci.runId) || !positive(record.ci.attempt)
            || record.ci.url !== `https://github.com/relativityE/speaksharp/actions/runs/${record.ci.runId}/attempts/${record.ci.attempt}`) {
            errors.push('ci: not an exact main push run and attempt');
        }
    }
}

// One file per record-workflow attempt: <sha>-<phase>[-hold]-run<id>-<attempt>.json. The same SHA can move from HOLD to
// verified later, and both receipts are kept side by side.
export const V1_SEED_FILE = '192977d2f7358c67181d93ac790a8c25ad43db41-candidate-run47950790700-1.json';
export function recordFileName(record) {
    if (record.schemaVersion === 1) return V1_SEED_FILE;
    const phase = record.phase ?? PHASE_OF[record.state];
    return `${record.releaseSha}-${phase}${record.state === 'HOLD' ? '-hold' : ''}-run${record.recordRun.runId}-${record.recordRun.attempt}.json`;
}

// Returns { ok, errors, version, fileName }. `text` is the file's exact contents.
export function validateReleaseRecordFile(text) {
    const errors = [];
    let parsed;
    try { parsed = JSON.parse(text); } catch { return { ok: false, errors: ['not JSON'] }; }
    if (!exactKeys(parsed, ['state', 'record'], 'file', errors)) return { ok: false, errors };
    const { state, record } = parsed;
    if (!STATES.has(state) || !isObject(record) || record.state !== state) {
        return { ok: false, errors: [...errors, 'state must match record.state'] };
    }
    if (record.schemaVersion === 2) checkV2(record, errors);
    else if (record.schemaVersion === 1) checkV1(record, errors);
    else return { ok: false, errors: [...errors, 'unknown schemaVersion'] };
    if (typeof record.observedAt !== 'string' || !ISO.test(record.observedAt)) errors.push('observedAt must be an ISO UTC time');
    if (record.acceptance !== 'NOT_EVALUATED') errors.push('acceptance is never evaluated by a record');
    checkProduction(record.production, record, errors);
    if (record.schemaVersion === 1 && record.releaseSha !== V1_SEED_FILE.slice(0, 40)) errors.push('only the 192977d2 seed is v1');
    const fileName = errors.length === 0 && SHA.test(record.releaseSha ?? '') ? recordFileName(record) : null;
    if (!fileName && !errors.length) errors.push('a record without a full SHA cannot be saved');
    return { ok: errors.length === 0, errors, version: record.schemaVersion === 1 ? 'pre-v2' : 'v2', fileName };
}
