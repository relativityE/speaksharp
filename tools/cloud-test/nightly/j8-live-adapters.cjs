'use strict';
// J8 nightly entry, live adapters (Jack, 21 Nov). These are the four calls `runJ8Nightly` takes, built the way rc-gates already
// runs them, so the dedicated entry reads RECEIVED evidence exactly as the reviewed workflow does:
//   runSpec   — the J8 live spec on the deployed-live Playwright project, with the entry's admission, run and attempt bound in env.
//               Its outcome names the admission, run and attempt it ran with, and whether the deadline killed it;
//   qualify   — `pnpm telemetry:readback-qualification` per bound journey (canary), exit 0 QUALIFIED / 3 FAIL (final) / else retried,
//               after one wait for ingestion before the first readback of the run. It returns the CLI's OWN evidence line, so the
//               entry can check what the readback actually checked (release, journey, stages, attempts), never an exit code alone;
//   coaching  — the same CLI in coaching-diagnostic mode, anchored by the entry to J8.b's one journey; only the CLI's own bound
//               receipt whose verdict agrees with its exit code is returned;
//   lookup    — the parent's complete exact-email lookup through the admin listing (`enumerateUsers` + `exactEmailLookup`), bounded;
// and, for the parent's landed-and-cleaned recovery (Sam on 27ee1856, route (b); j8-parent-recovery.cjs), over the caller's admin client:
//   readAccount  — the account re-read by id: its email, creation time and run binding (app_metadata.ct_run);
//   scopedDelete — the established scoped path (scripts/rwt-j8-parent-delete.mts -> runOwnedCleanup.ts cleanupRunOwnedAccount) as its
//                  own process, bound to the run the parent checked; deleted only on exit 0 with exactly one verified-cleanup line;
//   readResidue  — the parent's own read of one required store: a head count by owner id or reserved email, the save journal through
//                  its count function (service_role cannot read that table), the account itself by a not-found re-read.
// Sam on b1f8323f (4): every process and the lookup is bounded. A process over its deadline is killed (SIGKILL) and is never a
// terminal outcome; a lookup over its deadline is `unreadable`.
// Sam on 65365f36: a HOLD must never be reported while a delete or a browser is still running. Every process starts in its own
// process group with a per-run tag in its environment, which its whole tree inherits (pnpm, Playwright, the browser Playwright
// starts in a group of its own, tsx's node). When it exits, or is killed at its deadline, the runner kills every process still
// carrying that tag and resolves only once none is left (`drained`). A tree it cannot confirm gone (no /proc, or still there after
// the drain window) is `drained: false`, and nothing that depends on it counts: the spec is not an exit, a delete is not deleted.
// Nothing here opens the J8 live gate: `main` still refuses, and `no-j8-harness-adapter` stays NEVER_SATISFIED until Sam opens it.
// The adapters read no credential themselves: the spec and the readback inherit the parent's environment, and the admin listing
// comes from a client the caller builds. Every malformed input is refused before a process starts (HOLD), never guessed.
const path = require('node:path');
const { enumerateUsers, exactEmailLookup } = require('./account-lookup.cjs');
const { readbackFamilyStates } = require('./j8-telemetry-diagnostic.cjs');
const { EXACTLY_ONCE_FAMILIES, READBACK_FAMILIES, READBACK_STAGES, readbackCodes } = require('./telemetry-refusals.cjs');
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

const SPEC = 'tests/live/rwt-feedback-association-boundaries.live.spec.ts';
const LIVE_CONFIG = 'playwright.deployed-live.config.ts';
const LIVE_PROJECT = 'deployed-live-chromium';
// Sam on 27ee1856: only the J8 test uses the journaled reservation, so the adapter selects exactly it, by its exact combined title
// (describe, a space, the test; Playwright matches --grep against the title path), and proves the selection with --list first.
const J8_DESCRIBE = 'RWT — Share Feedback association boundaries @live';
const J8_TEST = 'J8: one account — No session before any take, older-take feedback, No session with both takes listed';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SPEC_GREP = `${escapeRe(J8_DESCRIBE)} ${escapeRe(J8_TEST)}$`;
const LIST_TIMEOUT_MS = 2 * 60_000;
const specArgs = (...extra) => ['exec', 'playwright', 'test', SPEC, `--config=${LIVE_CONFIG}`, `--project=${LIVE_PROJECT}`, `--grep=${SPEC_GREP}`, ...extra];
/** The --list output selects exactly one test, and it is the J8 test of the J8 spec. */
function listsOnlyJ8(stdout) {
    const lines = String(stdout ?? '').split('\n').map((l) => l.trim());
    const listed = lines.filter((l) => l.startsWith('[') && l.includes(' › '));
    return listed.length === 1 && listed[0].endsWith(` › ${J8_DESCRIBE} › ${J8_TEST}`)
        && listed[0].includes(` › ${SPEC.replace(/^tests\//, '')}:`) && lines.includes('Total: 1 test in 1 file');
}
const INGESTION_WAIT_MS = 120_000;
const RETRY_WAIT_MS = 60_000;
const ATTEMPTS = 3;
const READBACK_TIMEOUT_MS = 5 * 60_000;
// The list, the spec and both settles (drain plus close grace) end inside the entry's 32-minute spec deadline, so the entry never
// moves on while they run.
const SPEC_TIMEOUT_MS = 28 * 60_000;
const DRAIN_TIMEOUT_MS = 30_000;
// After the drain, how long the runner waits for the child's stdout to reach end of file. A pipe still open then is held by a process
// that does not carry the tag, so the tree is not confirmed stopped (Sam on eb8165a0).
const CLOSE_GRACE_MS = 2_000;
// The most a runner can take after its deadline: the drain window, then the close grace.
const SETTLE_MS = DRAIN_TIMEOUT_MS + CLOSE_GRACE_MS;
const PROC_TAG_ENV = 'RWT_J8_PROC_TAG';
const LOOKUP_TIMEOUT_MS = 2 * 60_000;
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[A-Za-z0-9._:-]{1,120}$/;
const STAGE = /^[a-z_]{1,40}$/;
const RECEIPT_PREFIX = 'COACHING_DIAGNOSTIC_RECEIPT ';
const EVIDENCE_PREFIX = 'TELEMETRY_READBACK_QUALIFICATION_EVIDENCE ';
const DELETE_SCRIPT = 'scripts/rwt-j8-parent-delete.mts';
const DELETE_TIMEOUT_MS = 5 * 60_000;
const DELETE_VERDICT = /^RUN_OWNED_CLEANUP cleanup_verified residue=0 tables_verified=\d+$/;
const SAVE_JOURNAL_COUNT_FN = 'count_account_save_journal_v1';
const BINDING_ENV = Object.freeze({ repository: 'GITHUB_REPOSITORY', workflow: 'GITHUB_WORKFLOW_REF', runId: 'GITHUB_RUN_ID', runAttempt: 'GITHUB_RUN_ATTEMPT' });
/** runOwnedCleanup.ts isNotFoundError, the same rule: only the documented not-found answer proves the account is gone. */
const isNotFound = (e) => !!e && e.status === 404 && /user_not_found|not[_\s-]?found|does not exist|no user/i.test(`${e.code ?? ''} ${e.message ?? ''}`);
const countOf = (r) => (!r?.error && Number.isSafeInteger(r?.count) && r.count >= 0 ? r.count : null);

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reading a process's environment fails with ENOENT once it has exited and ESRCH when it has no address space (a kernel thread, or
// a process already exiting); neither can carry the tag or run code, so neither is a process to drain.
const NO_ENVIRONMENT = new Set(['ENOENT', 'ESRCH']);
/**
 * Field 22 of /proc/<pid>/stat, the start time in clock ticks since boot: a number, 'gone', or null when it cannot be read.
 * A zombie (Z) or dead (X) process is 'gone': it has already closed every file and runs nothing, it only waits to be reaped, and
 * the kernel refuses a non-root reader its environment (EACCES) even when it was this run's (CI on 87fef151).
 */
function startTicksOf(pid, procFs) {
    let stat;
    try { stat = procFs.readFileSync(`/proc/${pid}/stat`, 'latin1'); } catch (e) { return NO_ENVIRONMENT.has(e?.code) ? 'gone' : null; }
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z' || fields[0] === 'X') return 'gone';
    return /^\d+$/.test(fields[19] ?? '') ? Number(fields[19]) : null;
}
/** The real uid (the first Uid: field) of /proc/<pid>/status: a number, 'gone', or null when it cannot be read. */
function realUidOf(pid, procFs) {
    let status;
    try { status = procFs.readFileSync(`/proc/${pid}/status`, 'latin1'); } catch (e) { return NO_ENVIRONMENT.has(e?.code) ? 'gone' : null; }
    const m = /^Uid:\s+(\d+)\s/m.exec(status);
    return m ? Number(m[1]) : null;
}
/**
 * Whether a process whose environment cannot be read may still be this run's (Sam on eb8165a0): true unless it has exited, started
 * before this runner's own process (so it cannot descend from it), or runs with another real uid (a program this run starts keeps
 * ours, setuid or not). Anything that cannot be read is treated as this run's.
 */
function mayBeRunOwned(pid, { procFs, selfPid, uid }) {
    const started = startTicksOf(pid, procFs);
    if (started === 'gone') return false;
    const self = startTicksOf(selfPid, procFs);
    if (Number.isInteger(started) && Number.isInteger(self) && started < self) return false;
    const owner = realUidOf(pid, procFs);
    if (owner === 'gone' || (Number.isInteger(owner) && owner !== uid)) return false;
    return true;
}

/**
 * Return every known tagged live PID and whether the scan was conclusive. Incomplete scans cannot confirm cleanup,
 * but can still identify processes that the runner can safely terminate.
 */
function scanTaggedPids(tag, { procFs = require('node:fs'), selfPid = process.pid, uid = process.getuid() } = {}) {
    let entries;
    try { entries = procFs.readdirSync('/proc'); } catch { return { pids: [], complete: false }; }
    const needle = `${PROC_TAG_ENV}=${tag}`;
    const pids = [];
    let complete = true;
    for (const e of entries) {
        if (!/^\d+$/.test(e) || Number(e) === selfPid) continue;
        let environ;
        try { environ = procFs.readFileSync(`/proc/${e}/environ`, 'latin1'); } catch (err) {
            if (NO_ENVIRONMENT.has(err?.code) || !mayBeRunOwned(e, { procFs, selfPid, uid })) continue;
            // Keep scanning: an unreadable process cannot confirm cleanup, but it must not hide a known tagged sibling.
            complete = false;
            continue;
        }
        if (environ.split('\0').includes(needle)) pids.push(Number(e));
    }
    return { pids, complete };
}

function taggedPids(tag, options) {
    const scan = scanTaggedPids(tag, options);
    return scan.complete ? scan.pids : null;
}

/**
 * Kill every process carrying `tag` until none is left. true only once a scan finds none; false when /proc cannot be read or a
 * process is still there when the window closes. A killed process that is not yet reaped has no environment, so it is gone.
 */
async function drainTagged(tag, { list = scanTaggedPids, kill = (pid) => process.kill(pid, 'SIGKILL'), sleep = realSleep, timeoutMs = DRAIN_TIMEOUT_MS, now = Date.now } = {}) {
    if (typeof tag !== 'string' || !tag) return false;
    const until = now() + timeoutMs;
    for (;;) {
        const scan = list(tag);
        const pids = Array.isArray(scan) ? scan : scan?.pids ?? [];
        if ((Array.isArray(scan) || scan?.complete === true) && pids.length === 0) return true;
        for (const pid of pids) { try { kill(pid); } catch { /* already gone */ } }
        if (now() >= until) return false;
        await sleep(100);
    }
}

/**
 * The process runner: (command, args, { env, cwd, timeout }) -> Promise<{ status, stdout, timedOut, drained }>. The process starts in
 * its own group, tagged; at its deadline the group is killed (SIGKILL) and it is reported `timedOut` with no status. The drain (above)
 * starts when the child exits or its deadline passes, never from the stdout pipe closing, since a descendant that inherited stdout
 * holds the pipe open (Sam on eb8165a0). After the drain, stdout must reach end of file within the close grace; a pipe still held
 * then belongs to a process without the tag, so `drained` is false. It resolves within `timeout` + SETTLE_MS. Proofs inject a runner.
 */
function spawnRunner({ drain = drainTagged, newTag = () => require('node:crypto').randomUUID(), closeGraceMs = CLOSE_GRACE_MS,
    spawn = require('node:child_process').spawn, stderr = 'inherit' } = {}) {
    // 'capture' keeps stderr in memory for the caller to classify; it is never written anywhere by this runner.
    const capture = stderr === 'capture';
    return (command, args, { env, cwd, timeout }) => new Promise((resolve) => {
        const tag = newTag();
        let stdout = '';
        let errText = '';
        let errClosed = !capture;
        let onErrClosed = () => {};
        // Bounded like stdout: a grandchild holding stderr open delays classification by at most the grace period.
        const errEnd = () => new Promise((done) => {
            if (errClosed) { done(); return; }
            const grace = setTimeout(done, closeGraceMs);
            onErrClosed = () => { clearTimeout(grace); done(); };
        });
        let timedOut = false;
        let settling = false;
        let child;
        let timer;
        let closed = false;
        let onClosed = () => {};
        const pipeClosed = () => { closed = true; onClosed(); };
        const endOfFile = () => new Promise((done) => {
            if (closed) { done(true); return; }
            const grace = setTimeout(() => done(false), closeGraceMs);
            onClosed = () => { clearTimeout(grace); done(true); };
        });
        const settle = (status) => {
            if (settling) return;
            settling = true;
            clearTimeout(timer);
            Promise.resolve().then(() => drain(tag)).then((drained) => drained === true, () => false)
                .then(async (drained) => {
                    const eof = await endOfFile();
                    if (!eof) { try { child.stdout.destroy(); } catch { /* already closed */ } }
                    if (capture) { await errEnd(); try { child.stderr.destroy(); } catch { /* already closed */ } }
                    resolve({ status: timedOut ? null : status, stdout, timedOut, drained: drained && eof,
                        ...(capture ? { stderr: errText, spawned: Boolean(child?.pid) } : {}) });
                });
        };
        try { child = spawn(command, args, { env: { ...env, [PROC_TAG_ENV]: tag }, cwd, stdio: ['ignore', 'pipe', capture ? 'pipe' : stderr], detached: true }); }
        catch { closed = true; errClosed = true; settle(null); return; }
        // Only while the child is alive is its pid its group's id, so the group is killed only here; then the tag decides.
        timer = setTimeout(() => {
            timedOut = true;
            try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
            settle(null);
        }, timeout);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (d) => { if (stdout.length < 16 * 1024 * 1024) stdout += d; });
        child.stdout.on('close', pipeClosed);
        if (capture) {
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (d) => { if (errText.length < 1024 * 1024) errText += d; });
            child.stderr.on('error', () => { /* a lost diagnostic stream never changes the result */ });
            child.stderr.on('close', () => { errClosed = true; onErrClosed(); });
        }
        child.on('error', () => { if (!child.pid) { closed = true; errClosed = true; } settle(null); });
        child.on('exit', (code) => settle(typeof code === 'number' ? code : null));
    });
}

/** 0 and 3 are final; anything else (including a spawn failure or a kill at the deadline) is retried, then HOLD. */
function finalCode(status) { return status === 0 || status === 3; }

function readbackArgs(release, journeyId) {
    return ['-s', 'telemetry:readback-qualification', '--release-sha', release, '--journey-id', journeyId, '--traffic-type', 'canary'];
}

/** A readback whose process tree was not confirmed stopped: never final, so the entry HOLDs it. */
const UNCONFIRMED = Object.freeze({ status: null, stdout: '', unconfirmed: true });

/**
 * One wait for ingestion before the run's first readback (rc-gates' `sleep 120`), shared by `qualify` and `coaching`, then up to
 * three tries with a wait between them. Returns the last { status, stdout }.
 * A run whose process tree is not confirmed stopped (`drained !== true`, or a runner that threw) is never accepted, even with a
 * final code and a valid line, and nothing runs after it in this session: no retry and no later journey or coaching call, since
 * the earlier process may still be running (Sam on 87fef151).
 */
/**
 * Credentials (Sam, 23 Nov). These adapters never receive the production key in `baseEnv`: the protected entry
 * (scripts/rwt-j8-parent-runner.cjs) strips it and hands it over only as `heldEnv`, for the scoped delete child alone. Any spec,
 * readback or coaching env that would still carry a held value is refused, so a key re-introduced by another path is caught by value.
 * The browser spec also never inherits the PostHog personal key (the readback needs it; the spec does not).
 */
const SPEC_WITHHELD_ENV = Object.freeze(['POSTHOG_PERSONAL_API_KEY']);
const heldValues = (heldEnv) => Object.values(heldEnv || {}).filter((v) => typeof v === 'string' && v.length > 0);
const carriesHeld = (env, held) => held.length > 0 && Object.values(env).some((v) => held.includes(v));
const OPS_SCRIPT = 'scripts/rwt-j8-parent-ops.mts';
const without = (env, names) => Object.fromEntries(Object.entries(env).filter(([k]) => !names.includes(k)));

/** The reserved email the entry admitted (the admission record's createAttempt.lookupRef), or null. Never from the spec. */
function admittedEmail(admissionFile, readFile = (f) => require('node:fs').readFileSync(f, 'utf8')) {
    try {
        const ref = JSON.parse(readFile(admissionFile))?.createAttempt?.lookupRef;
        return typeof ref === 'string' && /^[^@\s]+@[^@\s]+$/.test(ref) ? ref.toLowerCase() : null;
    } catch { return null; }
}

/**
 * The parent operations (scripts/rwt-j8-parent-ops.mts), served inside THIS process: the entry's operations client (`opsAdmin`, the
 * approved project over its own capped transport) is the only client they use, so the production key never leaves the parent. Every
 * operation runs through the entry's settlement gate (`gate`, j8-nightly-entry.cjs parentOperations().port). -> { url, stop } or null.
 */
async function startParentOps({ opsAdmin, gate, email, token, binding, repoRoot, load = loadParentOps }) {
    try {
        const { serveJ8ParentOps } = await load(repoRoot);
        const served = await serveJ8ParentOps({ admin: opsAdmin, email, binding, token, gate });
        return { url: served.url, stop: async () => { served.close(); } };
    } catch { return null; }
}
async function loadParentOps(repoRoot) {
    const { tsImport } = require('tsx/esm/api');
    return tsImport(require('node:url').pathToFileURL(path.join(repoRoot, OPS_SCRIPT)).href, __filename);
}

function readbackSession({ run, sleep, repoRoot, baseEnv, held = [], clock = Date.now }) {
    let waited = false;
    let unconfirmed = false;
    // Sam (6cd2a664): the host-clock time the FIRST bound readback query process actually starts, after the ingestion wait.
    let firstQueryAt = null;
    const readback = async function readback(release, journeyId, extraEnv) {
        if (unconfirmed) return UNCONFIRMED;
        if (!waited) { waited = true; await sleep(INGESTION_WAIT_MS); }
        let last = { status: null, stdout: '' };
        for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
            const env = { ...baseEnv, ...extraEnv };
            // A held credential in the readback's env: nothing is started, and the answer is not final (HOLD).
            if (carriesHeld(env, held)) return { status: null, stdout: '' };
            if (firstQueryAt === null) { const t = clock(); firstQueryAt = Number.isSafeInteger(t) ? t : null; }
            try { last = await run('pnpm', readbackArgs(release, journeyId), { env, cwd: repoRoot, timeout: READBACK_TIMEOUT_MS }); }
            catch { last = null; }
            if (last?.drained !== true) { unconfirmed = true; return UNCONFIRMED; }
            if (last.timedOut === true) last = { status: null, stdout: '' };
            if (finalCode(last?.status)) return last;
            // Nightly audit Dec 23 (J8): a held answer that OBSERVED a duplicate receipt is returned at once. Ingestion only adds rows,
            // so another try cannot un-see the second copy; it would spend RETRY_WAIT_MS and end held all the same.
            if (observedDuplicate(last?.stdout, last?.status, { release, journeyId })) return last;
            if (attempt < ATTEMPTS) await sleep(RETRY_WAIT_MS);
        }
        return last;
    };
    readback.firstQueryAt = () => firstQueryAt;
    return readback;
}

/**
 * A held readback (exit 1) whose own bound evidence line (this release and journey) names at least one duplicate family, each with a
 * received count above one (scripts/telemetry-readback-qualification.mts `duplicate_families` and `received_counts`, from
 * deliveryReceiptGate.ts). Anything else, a missing or unbound line included, is not an observed duplicate, so it keeps its retries.
 */
function observedDuplicate(stdout, status, { release, journeyId }) {
    const o = status === 1 ? oneLine(stdout ?? '', EVIDENCE_PREFIX) : null;
    if (!o || o.gate !== 'TELEMETRY-READBACK-COMPLETENESS' || o.verdict !== 'HOLD' || o.release_sha !== release || o.journey_id !== journeyId) return false;
    const dup = o.duplicate_families;
    const counts = o.received_counts;
    return Array.isArray(dup) && dup.length > 0 && !!counts && typeof counts === 'object' && !Array.isArray(counts)
        && dup.every((f) => typeof f === 'string' && Object.hasOwn(counts, f) && Number.isSafeInteger(counts[f]) && counts[f] > 1);
}

/** Exactly one prefixed JSON line, or null. */
function oneLine(stdout, prefix) {
    const lines = String(stdout).split('\n').filter((l) => l.startsWith(prefix));
    if (lines.length !== 1) return null;
    try { const o = JSON.parse(lines[0].slice(prefix.length)); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

/** The coaching CLI's own receipt line, kept only when it is bound (release + expected binding) and agrees with the exit code. */
function boundCoachingReceipt(stdout, status) {
    const verdict = status === 0 ? 'PASS' : status === 3 ? 'FAIL' : 'HOLD';
    const o = oneLine(stdout, RECEIPT_PREFIX);
    if (!o || o.verdict !== verdict || !Array.isArray(o.reasons) || typeof o.release !== 'string' || !o.expected || typeof o.expected !== 'object') return null;
    return { verdict: o.verdict, reasons: o.reasons, release: o.release, expected: o.expected };
}

/**
 * The readback CLI's own evidence line for a final answer (exit 0 or 3), kept only when its verdict agrees with the exit code.
 * The entry then checks what it names (release, journey, traffic, stages, attempts) against what it asked for.
 */
function readbackEvidence(stdout, status) {
    if (!finalCode(status)) return null;
    const o = oneLine(stdout, EVIDENCE_PREFIX);
    const verdict = status === 0 ? 'QUALIFIED' : 'FAIL';
    if (!o || o.gate !== 'TELEMETRY-READBACK-COMPLETENESS' || o.verdict !== verdict) return null;
    return { verdict: o.verdict, release_sha: o.release_sha, journey_id: o.journey_id, boot_id: o.boot_id, traffic_type: o.traffic_type,
        stages_declared: o.stages_declared, attempts_declared: o.attempts_declared };
}

/**
 * PO 12-20: why a held readback (exit 1) did not qualify, as one fixed label from its own evidence line, or null. The line itself,
 * its reasons and its ids are never carried on. Diagnostic only: a held readback stays held.
 */
function readbackHoldCause(stdout, status, { release, journeyId }) {
    const o = status === 1 ? oneLine(stdout, EVIDENCE_PREFIX) : null;
    if (!o || o.gate !== 'TELEMETRY-READBACK-COMPLETENESS' || o.verdict !== 'HOLD' || o.release_sha !== release || o.journey_id !== journeyId) return null;
    if (typeof o.boot_id !== 'string' || !o.boot_id) return 'readback-journey-not-identified';
    if (Array.isArray(o.missing) && o.missing.length > 0) return 'readback-events-missing';
    return Array.isArray(o.stage_reasons) && o.stage_reasons.length > 0 ? 'readback-stage-unproven' : null;
}

/**
 * Run 51690450753 (diagnostic only, beside `readbackHoldCause`): which declared stage held (by a missing required family or by
 * an invariant), which required family was missing, and which exactly-once family arrived twice, from the same bound line.
 * Review, 25 Dec: bound to the ask exactly as `readbackFamilyStates` is (release, journey, canary traffic, the very stages and
 * attempts asked for), and only governed stage and family names (telemetry-refusals.cjs) are kept; no id, count or reason text.
 * Null when the line is not that ask's, or names nothing governed.
 */
function readbackHoldCodes(stdout, status, ask) {
    const o = status === 1 ? oneLine(stdout, EVIDENCE_PREFIX) : null;
    if (!o || o.gate !== 'TELEMETRY-READBACK-COMPLETENESS' || o.verdict !== 'HOLD' || o.release_sha !== ask?.release || o.journey_id !== ask?.journeyId
        || o.traffic_type !== 'canary' || !Array.isArray(ask?.stages) || !Array.isArray(ask?.attemptIds)
        || !sameList(o.stages_declared, ask.stages) || !sameList(o.attempts_declared, ask.attemptIds)) return null;
    const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    const stages = ask.stages.filter((s) => READBACK_STAGES.includes(s));
    const required = new Set(strings(o.required_families).filter((f) => READBACK_FAMILIES.includes(f)));
    const reasons = strings(o.stage_reasons);
    const codes = [];
    for (const s of stages) {
        const mine = reasons.filter((r) => r.startsWith(`${s}: `));
        if (mine.some((r) => r.startsWith(`${s}: missing required family `))) codes.push(`stage:${s}:missing-family`);
        if (mine.some((r) => !r.startsWith(`${s}: missing required family `))) codes.push(`stage:${s}:invariant`);
    }
    for (const f of new Set(strings(o.missing))) if (required.has(f) || EXACTLY_ONCE_FAMILIES.includes(f)) codes.push(`family:${f}`);
    for (const f of new Set(strings(o.duplicate_families))) if (EXACTLY_ONCE_FAMILIES.includes(f)) codes.push(`duplicate:${f}`);
    return readbackCodes(codes.slice(0, 12));
}

/** A promise bounded by `ms`: past it, `onTimeout()` is the answer. */
async function bounded(promise, ms, onTimeout) {
    let timer;
    try { return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(onTimeout()), ms); })]); }
    finally { clearTimeout(timer); }
}

/**
 * The four live calls for `runJ8Nightly`. `listUsers` is the caller's admin listing (`admin.auth.admin.listUsers`); with none,
 * `lookup` is absent and the entry cannot prove zero residue, so the run cannot be admitted by `main`.
 */
function j8LiveAdapters({ repoRoot = path.join(__dirname, '..', '..', '..'), baseEnv = process.env, run = spawnRunner(), sleep = realSleep,
    listUsers = null, admin = null, opsAdmin = null, heldEnv = {}, lookupTimeoutMs = LOOKUP_TIMEOUT_MS, clock = Date.now,
    startOps = startParentOps, readAdmission = undefined } = {}) {
    const held = heldValues(heldEnv);
    if (!listUsers && admin?.auth?.admin && typeof admin.auth.admin.listUsers === 'function') listUsers = (args) => admin.auth.admin.listUsers(args);
    const readback = readbackSession({ run, sleep, repoRoot, baseEnv, held, clock });
    const adapters = {
        /** Diagnostic only: when the first bound readback query started (null before one starts). Never read by a verdict. */
        firstReadbackQueryAt: () => readback.firstQueryAt(),
        /**
         * Where the spec writes its receipt: Playwright runs with `cwd: repoRoot` and the receipt writer resolves `test-results/rwt`
         * against its working directory. The entry admits a run only when its run directory is this one (Codex on 4a5d718a).
         */
        artifactRoot: repoRoot,
        /** -> { exitCode, admissionFile, runId, runAttempt, timedOut, drained }: the spec's terminal outcome, naming what it ran with. */
        async runSpec({ env, operations }) {
            if (!env || typeof env !== 'object') return { exitCode: null, timedOut: false };
            const notRun = (why) => ({ exitCode: null, timedOut: false, drained: true, notRun: why, admissionFile: env.RWT_J8_RUNNER_ADMISSION, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT });
            // Sam, 23 Nov: every parent operation goes through the entry's settlement gate; without it (or the operations client) the
            // spec is not run at all.
            if (!operations || typeof operations.run !== 'function' || !opsAdmin) return notRun('no parent operations gate or client');
            const email = admittedEmail(env.RWT_J8_RUNNER_ADMISSION, readAdmission);
            if (!email) return notRun('the admission record names no reserved email');
            const token = require('node:crypto').randomBytes(32).toString('hex');
            const binding = { repository: String(baseEnv.GITHUB_REPOSITORY ?? ''), workflow: String(baseEnv.GITHUB_WORKFLOW_REF ?? ''),
                runId: String(env.GITHUB_RUN_ID ?? ''), runAttempt: String(env.GITHUB_RUN_ATTEMPT ?? '') };
            const ops = await startOps({ opsAdmin, gate: operations, email, token, binding, repoRoot });
            if (!ops) return notRun('the parent operations did not start');
            // The spec gets the parent's address and token, never the production or PostHog key.
            const specEnv = { ...without(baseEnv, SPEC_WITHHELD_ENV), VITE_USE_LIVE_DB: 'true', ...without(env, SPEC_WITHHELD_ENV), RWT_J8_OPS_URL: ops.url, RWT_J8_OPS_TOKEN: token };
            try {
                if (carriesHeld(specEnv, held)) return notRun('a held credential would reach the spec');
                let listed;
                try { listed = await run('pnpm', specArgs('--list'), { env: specEnv, cwd: repoRoot, timeout: LIST_TIMEOUT_MS }); } catch { listed = null; }
                if (listed?.timedOut === true || listed?.status !== 0 || listed?.drained !== true || !listsOnlyJ8(listed?.stdout))
                    return { exitCode: null, timedOut: false, drained: listed?.drained === true, notRun: 'the selector did not list exactly the J8 test', admissionFile: env.RWT_J8_RUNNER_ADMISSION, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT };
                let r;
                try {
                    r = await run('pnpm', specArgs('--reporter=line'), { env: specEnv, cwd: repoRoot, timeout: SPEC_TIMEOUT_MS });
                } catch { r = null; }
                const timedOut = r?.timedOut === true;
                return { exitCode: !timedOut && typeof r?.status === 'number' ? r.status : null, timedOut, drained: r?.drained === true,
                    admissionFile: env.RWT_J8_RUNNER_ADMISSION, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT };
            } finally {
                // Stop listening and refuse new operations; the entry closes its gate next and waits for anything still in flight.
                await ops.stop();
            }
        },
        /** -> { status, evidence }: the readback's exit code and its own evidence line (null unless final and agreeing). */
        async qualify({ journeyId, stages, attemptIds, firstDownload, release }) {
            if (!SHA.test(String(release)) || !ID.test(String(journeyId)) || !Array.isArray(stages) || stages.length === 0
                || !stages.every((s) => STAGE.test(String(s))) || !Array.isArray(attemptIds) || !attemptIds.every((a) => ID.test(String(a)))) return { status: 1, evidence: null };
            const r = await readback(release, journeyId, { TELEMETRY_READBACK_ACQUISITION_RECEIPT: firstDownload === true ? '1' : '0',
                QUALIFICATION_ATTEMPT_IDS: attemptIds.join(','), QUALIFICATION_STAGES: stages.join(',') });
            // Sam on 586d50fb: the entry must know, so teardown leaves the account for protected recovery.
            if (r?.unconfirmed === true) return { status: 1, evidence: null, unconfirmed: true };
            const status = typeof r?.status === 'number' ? r.status : 1;
            const cause = readbackHoldCause(r?.stdout ?? '', status, { release, journeyId });
            const causeCodes = cause ? readbackHoldCodes(r?.stdout ?? '', status, { release, journeyId, stages, attemptIds }) : null;
            // PO option B (diagnostic only, see j8-telemetry-diagnostic.cjs): closed family states from the same bound line.
            const familyStates = readbackFamilyStates(oneLine(r?.stdout ?? '', EVIDENCE_PREFIX), status, { release, journeyId, stages, attemptIds });
            return { status, evidence: readbackEvidence(r?.stdout ?? '', status),  ...(cause ? { cause } : {}), ...(causeCodes ? { causeCodes } : {}), ...(familyStates ? { familyStates } : {}) };
        },
        async coaching({ journeyId, expectation, release }) {
            if (!SHA.test(String(release)) || !ID.test(String(journeyId)) || !expectation || typeof expectation !== 'object') return null;
            const r = await readback(release, journeyId, { TELEMETRY_READBACK_COACHING_DIAGNOSTIC: '1', COACHING_DIAGNOSTIC_EXPECTATION: JSON.stringify(expectation) });
            if (r?.unconfirmed === true) return { unconfirmed: true };
            return boundCoachingReceipt(r?.stdout ?? '', r?.status);
        },
    };
    if (typeof listUsers === 'function') {
        adapters.lookup = async ({ email, runOwnedPrefix }) => {
            const enumeration = await bounded(enumerateUsers(listUsers).catch(() => ({ complete: false, reason: 'the listing threw', users: [] })), lookupTimeoutMs,
                () => ({ complete: false, reason: `the listing did not finish within ${lookupTimeoutMs} ms`, users: [] }));
            return exactEmailLookup(enumeration, { email, runOwnedPrefix });
        };
    }
    if (admin && typeof admin.from === 'function' && typeof admin.rpc === 'function' && typeof admin.auth?.admin?.getUserById === 'function') {
        adapters.readAccount = async (uid) => {
            const r = await admin.auth.admin.getUserById(uid);
            const user = r?.error ? null : r?.data?.user;
            return user ? { email: user.email ?? null, createdAt: user.created_at ?? null, ctRun: user.app_metadata?.ct_run ?? null } : null;
        };
        adapters.readResidue = async ({ store, table, column, key, uid, email }) => {
            if (store === 'auth:account') {
                const r = await admin.auth.admin.getUserById(uid);
                return isNotFound(r?.error) ? 0 : r?.data?.user ? 1 : null;
            }
            if (table === 'account_save_obligations') {
                const r = await admin.rpc(SAVE_JOURNAL_COUNT_FN, { p_user_id: uid });
                return !r?.error && Number.isSafeInteger(r?.data) && r.data >= 0 ? r.data : null;
            }
            if (typeof table !== 'string' || typeof column !== 'string' || !['owner', 'email'].includes(key)) return null;
            return countOf(await admin.from(table).select(column, { count: 'exact', head: true }).eq(column, key === 'email' ? String(email).toLowerCase() : uid));
        };
        // `timeoutMs`: what is left of the parent's cleanup budget (Sam on 65365f36). The delete is killed early enough that the kill,
        // the drain and the close grace all end inside it, and it is told its deadline; with no room for them, it does not start.
        adapters.scopedDelete = async ({ uid, email, binding, timeoutMs }) => {
            if (typeof uid !== 'string' || !uid || typeof email !== 'string' || !email || !binding
                || Object.keys(BINDING_ENV).some((k) => typeof binding[k] !== 'string' || !binding[k])) return { deleted: false, drained: true };
            if (!Number.isFinite(timeoutMs) || timeoutMs <= SETTLE_MS) return { deleted: false, drained: true };
            const processTimeout = Math.min(DELETE_TIMEOUT_MS, timeoutMs - SETTLE_MS);
            // The one child that receives the held credential: the scoped delete of the run-owned account.
            const env = { ...baseEnv, ...heldEnv, RWT_J8_DELETE_UID: uid, RWT_J8_DELETE_EMAIL: email, RWT_J8_DELETE_DEADLINE_AT: String(clock() + processTimeout) };
            for (const [k, name] of Object.entries(BINDING_ENV)) env[name] = binding[k];
            let r;
            try { r = await run(path.join(repoRoot, 'node_modules', '.bin', 'tsx'), [path.join(repoRoot, DELETE_SCRIPT)], { env, cwd: repoRoot, timeout: processTimeout }); }
            catch { r = null; }
            const drained = r?.drained === true;
            const verdicts = String(r?.stdout ?? '').split('\n').filter((l) => l.startsWith('RUN_OWNED_CLEANUP '));
            return { deleted: drained && r?.timedOut !== true && r?.status === 0 && verdicts.length === 1 && DELETE_VERDICT.test(verdicts[0]), drained };
        };
    }
    return adapters;
}

module.exports = {
    CLOSE_GRACE_MS, DELETE_SCRIPT, DELETE_TIMEOUT_MS, DRAIN_TIMEOUT_MS, PROC_TAG_ENV, SETTLE_MS, drainTagged, scanTaggedPids, taggedPids, J8_DESCRIBE, J8_TEST, SPEC_GREP, LIST_TIMEOUT_MS, listsOnlyJ8, SPEC, LIVE_CONFIG, LIVE_PROJECT, INGESTION_WAIT_MS, RETRY_WAIT_MS, ATTEMPTS, observedDuplicate, READBACK_TIMEOUT_MS, SPEC_TIMEOUT_MS, LOOKUP_TIMEOUT_MS, EVIDENCE_PREFIX,
    boundCoachingReceipt, j8LiveAdapters, readbackEvidence, readbackHoldCodes, spawnRunner,
    SPEC_WITHHELD_ENV, OPS_SCRIPT, admittedEmail, startParentOps,
};
