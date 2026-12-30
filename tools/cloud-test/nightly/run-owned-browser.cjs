"use strict";
const {isVerifiedManualRuntime}=require('./hosted-occurrence.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {constants} = require('node:fs');
const {spawnRunner} = require('./j8-live-adapters.cjs');
const {isDeepStrictEqual} = require('node:util');
const {approvedAdminOrigin} = require('./approved-admin-origin.cjs');
const {BASE_URL, CANARY_ACK, CLAUDE_GRANT_ID, DISPATCHES, WRITES_ACK} = require('./regression-sequence.cjs');
const {ordinaryBrowserCommand} = require('./ordinary-browser-command.cjs');
const {ordinaryBrowserBudgetMs} = require('./ordinary-browser-budget.cjs');
const {admittedCoachingPlan}=require('./hosted-coaching-plan.cjs');
const {BLOCKED_CLAIMS, BLOCKED_FILE, BLOCKED_PHASE_LEGS, BLOCKED_WITNESSED_FILE, RECONNECT_FILE, RECONNECT_LEGS, RECONNECT_WITNESSED_FILE,
    witnessHeldLeaseWhileOffline, witnessLeaseClearedAfterReconnect, WITNESS_LABELS, reservedOwner, sealTakeWitness, watchTakeHandoff,
    witnessNoTakeWhileBlocked, witnessOneSavedTake} = require('./ordinary-take-witness.cjs');

const REPOSITORY = 'relativityE/speaksharp';
const WORKFLOW = `${REPOSITORY}/.github/workflows/nightly-node.yml@refs/heads/main`;
const SHA = /^[a-f0-9]{40}$/;
const DOMAIN = /^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,16}$/;
const MAX_BYTES = 1024 * 1024;
const failure = (reason) => ({admitted:false, reason, files:null});

// Stderr is captured in memory only so it can be classified (Playwright reports config and module failures there).
const runQuietly = spawnRunner({stderr:'capture'});
/**
 * A fixed, content-free category for the browser's own output. The output itself is never kept, echoed or uploaded:
 * only one of these slugs leaves this function, so a failed launch can say *why* without exposing a transcript,
 * address or credential. Order matters: the most specific cause wins.
 */
const OUTPUT_CLASSES = Object.freeze([
    ['blocked-setup', /BLOCKED_SETUP/],
    ['no-tests-found', /No tests found/i],
    ['browser-launch-failed', /browserType\.launch|Executable doesn't exist|Failed to launch/i],
    ['timeout', /Timeout \d+ms exceeded|Test timeout of \d+ms exceeded/i],
    ['config-or-module-error', /Cannot find module|Error loading config|SyntaxError|ERR_MODULE_NOT_FOUND/],
    ['test-failed', /^\s*\d+ failed\b/m],
    ['test-passed', /^\s*\d+ passed\b/m],
]);
const OUTPUT_CLASS_SET = new Set([...OUTPUT_CLASSES.map(([name]) => name), 'no-output', 'unclassified']);
function classifyBrowserOutput(text) {
    if (typeof text !== 'string' || !text.trim()) return 'no-output';
    for (const [name, pattern] of OUTPUT_CLASSES) if (pattern.test(text)) return name;
    return 'unclassified';
}
function makeRunBrowser(run) {
    return async function runBrowser({args, cwd, env, timeout=450_000}) {
        // Use the existing process-tree drain and never emit browser output; keep only its category.
        const result = await run(args[0],args.slice(1),{cwd,env,timeout});
        const text = [result?.stdout, result?.stderr].filter(t => typeof t === 'string' && t).join('\n');
        return {code:result?.status,drained:result?.drained,timedOut:result?.timedOut===true,spawned:result?.spawned===true,
            outputClass:classifyBrowserOutput(text)};
    };
}
const runBrowser = makeRunBrowser(runQuietly);
/** Content-free facts about one launch: integers, booleans and a known category only. */
function launchFacts(result, ms) {
    return Object.freeze({
        // Only a launcher that confirms the process was created can claim it spawned.
        spawned:result?.spawned === true,
        exitCode:Number.isInteger(result?.code) ? result.code : null,
        timedOut:result?.timedOut === true,
        ms:Number.isInteger(ms) && ms >= 0 ? ms : null,
        outputClass:OUTPUT_CLASS_SET.has(result?.outputClass) ? result.outputClass : 'unclassified',
    });
}

async function readExactReceipt(dir, expected, servedSha) {
    const file = await fs.open(path.join(dir, expected), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stats = await file.stat();
        if (!stats.isFile() || stats.nlink !== 1 || stats.size < 1 || stats.size > MAX_BYTES) return null;
        const raw = await file.readFile('utf8');
        if (Buffer.byteLength(raw) > MAX_BYTES) return null;
        const receipt = JSON.parse(raw);
        if (receipt?.suite + '.receipt.json' !== expected || receipt.release !== servedSha ||
            !Array.isArray(receipt.rows) || !receipt.rows.some(r => r.step === 'receipt content-free' && r.verdict === 'PASS')) return null;
        return raw;
    } finally { await file.close(); }
}

/**
 * The RWT spec creates, binds, and removes its own synthetic account. This is the
 * launcher for those existing specs, not a second signup implementation. It has no
 * default admission, reservation, or credential source; the protected job supplies
 * independently reviewed authorization and an atomic, once-only budget reservation.
 */
async function executeRunOwnedBrowser({ occurrence, servedSha, dispatchId, cwd, jobEnv = {}, readAdmission, readServedSha,
    reserve, coaching, takeWitness, checkpointSteps, launch = runBrowser } = {}) {
    const plan=coaching?.plan;
    const reservation=coaching?.reservation;
    const exactCoaching=!!plan&&plan.launcher==='protected-browser'&&
        isDeepStrictEqual(plan,admittedCoachingPlan(dispatchId,occurrence,servedSha,plan.provider))&&
        reservation?.schema==='nightly-coaching-reservation/v1'&&reservation.dispatch===dispatchId&&
        reservation.runId===occurrence?.runId&&reservation.orchestrationSha===occurrence.sha&&reservation.servedSha===servedSha&&
        reservation.attempt===1&&reservation.provider===plan.provider&&reservation.requests===plan.requests&&
        reservation.maxOwnedAccounts===1&&reservation.claudeLeg===plan.claudeLeg&&
        (plan.provider==='gemini'?reservation.providerGrant===null:true);
    if(coaching&&!exactCoaching)return failure('run-owned-coaching-boundary-unverified');
    const args=exactCoaching
        ? ['pnpm','exec','playwright','test',plan.spec,'--grep',plan.grep,'--config=playwright.nightly-deployed.config.ts',
            '--project=deployed-live-chromium','--reporter=line','--workers=1','--retries=0','--forbid-only']
        : ordinaryBrowserCommand(dispatchId);
    const dispatch = DISPATCHES.find(d => d.id === dispatchId);
    // The coaching path keeps its reviewed 28-minute budget; an ordinary leg launches only with its own reviewed budget,
    // which outlasts the spec's test.setTimeout so Playwright's timeout and the spec's cleanup fire first (12-12 J7.a).
    const timeout = exactCoaching ? 28*60_000 : ordinaryBrowserBudgetMs(dispatchId);
    if (!args || !dispatch || !Number.isInteger(timeout) || !SHA.test(servedSha ?? '') || !SHA.test(occurrence?.sha ?? '') ||
        occurrence?.repo !== REPOSITORY || occurrence?.workflow !== '.github/workflows/nightly-node.yml' ||
        (occurrence?.name !== 'schedule'&&!isVerifiedManualRuntime(occurrence,servedSha)) || occurrence?.ref !== 'refs/heads/main' || occurrence.refProtected !== true ||
        occurrence.attempt !== 1 || !/^[1-9]\d{0,15}$/.test(occurrence.runId ?? '') ||
        !path.isAbsolute(cwd ?? '') || typeof reserve !== 'function' || typeof readAdmission !== 'function' ||
        typeof readServedSha !== 'function') {
        return failure('run-owned-browser-input-unverified');
    }
    const identity = Object.freeze({
        runId:occurrence.runId, attempt:1, orchestrationSha:occurrence.sha, servedSha, dispatchId,
    });
    // Optional and evidence-only (ordinary-take-witness.cjs): the parent's own look at the leg's saved take before the test
    // deletes its account. Only a leg with a reviewed witness may carry one, never the coaching path; anything else is refused
    // before any admission. It adds two values to the child and one field to the result, and changes no other outcome.
    const witnessing = takeWitness !== undefined;
    if (witnessing && (exactCoaching || !Object.hasOwn(WITNESS_LABELS, dispatchId) || !/^\d{13}$/.test(takeWitness?.stamp ?? '') ||
        !path.isAbsolute(takeWitness.dir ?? '') || typeof takeWitness.admin?.from !== 'function' ||
        typeof takeWitness.pause !== 'function')) return failure('run-owned-browser-input-unverified');
    // An ordinary leg's selected steps (hosted-ordinary-cli.cjs selectedSteps). A coaching leg carries its own in `coaching.extra`.
    if (checkpointSteps !== undefined && (exactCoaching || !Array.isArray(checkpointSteps) || checkpointSteps.length === 0 ||
        !checkpointSteps.every(s => typeof s === 'string' && s !== ''))) return failure('run-owned-browser-input-unverified');
    let env, dir, reserved = null;
    try {
        const reviewed = await readAdmission(identity);
        const domain = jobEnv.LIVE_TEST_EMAIL_DOMAIN;
        if (!DOMAIN.test(domain ?? '') || !isDeepStrictEqual(reviewed, {
            ...identity, domain, allowedWrites:'run-owned-account-only', coachProvider:exactCoaching?plan.provider:'none', maxCreates:1,
        })) return failure('run-owned-browser-admission-unverified');
        const origin = approvedAdminOrigin(jobEnv.SUPABASE_URL);
        if (!jobEnv.SUPABASE_SERVICE_ROLE_KEY || typeof jobEnv.PATH !== 'string' || !jobEnv.PATH) {
            return failure('run-owned-browser-capability-missing');
        }
        // Each same-run child has a fresh checkout. Never accept a prior leg's receipt or remove an existing folder.
        const results = path.join(cwd,'test-results');
        try { await fs.lstat(results); return failure('run-owned-browser-checkout-not-fresh'); }
        catch (err) { if (err?.code !== 'ENOENT') return failure('run-owned-browser-checkout-unreadable'); }
        dir = path.join(results,'rwt');
        env = {
            PATH:jobEnv.PATH, ...(jobEnv.HOME ? {HOME:jobEnv.HOME} : {}),
            ...(jobEnv.PLAYWRIGHT_BROWSERS_PATH ? {PLAYWRIGHT_BROWSERS_PATH:jobEnv.PLAYWRIGHT_BROWSERS_PATH} : {}),
            CI:'true', GITHUB_ACTIONS:'true', GITHUB_REPOSITORY:REPOSITORY, GITHUB_WORKFLOW_REF:WORKFLOW,
            GITHUB_RUN_ID:occurrence.runId, GITHUB_RUN_ATTEMPT:'1', GITHUB_REF:'refs/heads/main', GITHUB_SHA:occurrence.sha,
            BASE_URL:BASE_URL, EXPECTED_RELEASE_SHA:servedSha, SUPABASE_URL:origin, VITE_SUPABASE_URL:origin,
            SUPABASE_SERVICE_ROLE_KEY:jobEnv.SUPABASE_SERVICE_ROLE_KEY, LIVE_TEST_EMAIL_DOMAIN:domain,
            ...(jobEnv.SUPABASE_ANON_KEY ? {SUPABASE_ANON_KEY:jobEnv.SUPABASE_ANON_KEY, VITE_SUPABASE_ANON_KEY:jobEnv.SUPABASE_ANON_KEY} : {}),
            RWT_WRITES_ACK:WRITES_ACK, RWT_CANARY_CLAIM_ACK:CANARY_ACK, RWT_PRACTICE_CONSENT:exactCoaching?plan.consent:'save_on',
            ...(exactCoaching&&reservation.providerGrant?{RWT_CLAUDE_GRANT:reservation.providerGrant}:{}),
            ...(exactCoaching?Object.fromEntries(Object.entries(coaching.extra??{}).filter(([k,v])=>
                ['RWT_PRIVATE_EVIDENCE_DIR','RWT_COACHING_REVIEW_DIR','RWT_J1D_RUNNER_ADMISSION','RWT_J1D_LEG','RWT_CHECKPOINT_STEPS'].includes(k)&&typeof v==='string')):{}),
            // A coaching leg's fallback grant: only on its Gemini-first route, only a v4 grant id (the budget row's guard reads it).
            ...(exactCoaching&&plan.provider==='gemini'&&CLAUDE_GRANT_ID.test(coaching.extra?.RWT_CLAUDE_FALLBACK_GRANT??'')
                ?{RWT_CLAUDE_FALLBACK_GRANT:coaching.extra.RWT_CLAUDE_FALLBACK_GRANT}:{}),
            ...(checkpointSteps !== undefined ? {RWT_CHECKPOINT_STEPS:JSON.stringify(checkpointSteps)} : {}),
            RWT_RUN_SCOPE:'diagnostic', VITE_USE_LIVE_DB:'true', VITE_SKIP_MSW:'true',
        };
        if (witnessing) {
            // The one address this leg may sign up with, fixed here from the same run values the child is given below, so the
            // parent finds the account from its own reservation and never from anything the child writes.
            reserved = reservedOwner({ label:WITNESS_LABELS[dispatchId], stamp:takeWitness.stamp, runId:occurrence.runId, attempt:'1',
                domain, repository:REPOSITORY, workflow:WORKFLOW });
            if (!reserved) return failure('run-owned-browser-input-unverified');
            env.RWT_NIGHTLY_ACCOUNT_STAMP = takeWitness.stamp;
            env.RWT_NIGHTLY_HANDOFF_DIR = takeWitness.dir;
        }
        if (await readServedSha() !== servedSha) return failure('run-owned-browser-serving-drift');
        if (await reserve(identity) !== true) return failure('run-owned-browser-reservation-refused');
    } catch { return failure('run-owned-browser-admission-unreadable'); }
    let launchInfo;
    // Every outcome after the spawn carries the launch facts, so a refusal can be told apart on the hosted runner.
    const after = (reason) => ({ ...failure(reason), admitted:true, ...(launchInfo ? {launch:launchInfo} : {}) });
    try {
        const started = Date.now();
        // The watcher lives only while the browser does. It can never fail or delay the launch: its error is no handoff.
        let ended = false;
        const watching = !witnessing ? null : watchTakeHandoff({ dir:takeWitness.dir, done:()=>ended, wait:takeWitness.pause,
            witness:()=>witnessOneSavedTake({ admin:takeWitness.admin, reserved, pause:takeWitness.pause }) }).catch(()=>null);
        // J7.b/c: the parent's own zero, read while the download is still blocked and before the test may start recovery.
        const blockedPhase = witnessing && BLOCKED_PHASE_LEGS.includes(dispatchId);
        const watchingBlocked = !blockedPhase ? null : watchTakeHandoff({ dir:takeWitness.dir, done:()=>ended, wait:takeWitness.pause,
            files:{ ready:BLOCKED_FILE, witnessed:BLOCKED_WITNESSED_FILE }, carriesDigest:BLOCKED_CLAIMS[dispatchId] === 'held_lease_while_offline',
            // J7.c (PO/Sam, 12-18): offline, the claim is exactly this Start's lease (its run/attempt-bound digest), held unchanged;
            // J7.b keeps the zero and its request stays empty.
            witness:(leaseDigest)=>BLOCKED_CLAIMS[dispatchId] === 'held_lease_while_offline'
                ? witnessHeldLeaseWhileOffline({ admin:takeWitness.admin, reserved, pause:takeWitness.pause, leaseDigest })
                : witnessNoTakeWhileBlocked({ admin:takeWitness.admin, reserved, pause:takeWitness.pause }) }).catch(()=>null);
        // J7.c: after reconnect and before Retry, that lease cleared and still no take.
        const reconnectPhase = witnessing && RECONNECT_LEGS.includes(dispatchId);
        const watchingReconnect = !reconnectPhase ? null : watchTakeHandoff({ dir:takeWitness.dir, done:()=>ended, wait:takeWitness.pause,
            files:{ ready:RECONNECT_FILE, witnessed:RECONNECT_WITNESSED_FILE },
            witness:()=>witnessLeaseClearedAfterReconnect({ admin:takeWitness.admin, reserved, pause:takeWitness.pause }) }).catch(()=>null);
        let result;
        try { result = await launch({args,cwd,env,timeout}); }
        finally { ended = true; }
        launchInfo = launchFacts(result, Date.now() - started);
        const witnessed = witnessing ? sealTakeWitness({ dispatchId, runId:occurrence.runId, attempt:1, servedSha,
            sourceSha:occurrence.sha }, await watching) : undefined;
        const blockedWitnessed = blockedPhase ? sealTakeWitness({ dispatchId, runId:occurrence.runId, attempt:1, servedSha,
            sourceSha:occurrence.sha }, await watchingBlocked, BLOCKED_CLAIMS[dispatchId]) : undefined;
        const reconnectWitnessed = reconnectPhase ? sealTakeWitness({ dispatchId, runId:occurrence.runId, attempt:1, servedSha,
            sourceSha:occurrence.sha }, await watchingReconnect, 'lease_cleared_online') : undefined;
        if (await readServedSha() !== servedSha) return after('run-owned-browser-serving-drift');
        if (result?.drained !== true) return after('run-owned-browser-process-tree-unverified');
        if (![0,1].includes(result?.code)) return after('run-owned-browser-ended-without-proof');
        if (!(await fs.lstat(path.dirname(dir))).isDirectory() || !(await fs.lstat(dir)).isDirectory())
            return after('run-owned-browser-receipt-unverified');
        const names = Object.keys(dispatch.suites).map(suite=>suite+'.receipt.json');
        const receipts = (await fs.readdir(dir)).filter(name=>name.endsWith('.receipt.json'));
        // G9 (#2312): a suite whose account and cleanup another suite's receipt owns (dispatch.cleanupBy; none since G10 gave J1.d
        // its own dispatch, so today every dispatch needs its exact set) writes
        // no receipt when it was never reached. It may be absent only while its owner's receipt is present; the scorer then
        // reads it as not reached and the owner's cleanup row decides the stop. Every other suite's receipt is required, and
        // nothing outside the dispatch's suites is accepted.
        const mayBeAbsent = Object.entries(dispatch.cleanupBy ?? {})
            .filter(([, owner])=>receipts.includes(owner+'.receipt.json')).map(([suite])=>suite+'.receipt.json');
        const present = names.filter(name=>receipts.includes(name));
        if (receipts.some(name=>!names.includes(name)) || names.some(name=>!receipts.includes(name) && !mayBeAbsent.includes(name)) ||
            present.length === 0) return after('run-owned-browser-receipt-set-mismatch');
        const files = new Map();
        for (const name of present) {
            const raw = await readExactReceipt(dir,name,servedSha);
            if (!raw) return after('run-owned-browser-receipt-unverified');
            files.set(name,raw);
        }
        // Exit 1 is not itself the product verdict. Let the caller require a passing cleanup row and a verified readback.
        return {admitted:true, exitCode:result.code, qualification:'nightly-only', identity, files, launch:launchInfo,
            ...(witnessing ? {takeWitness:witnessed} : {}), ...(blockedPhase ? {blockedWitness:blockedWitnessed} : {}),
            ...(reconnectPhase ? {reconnectWitness:reconnectWitnessed} : {})};
    } catch { return after('run-owned-browser-receipt-unreadable'); }
}

module.exports = { classifyBrowserOutput, executeRunOwnedBrowser, makeRunBrowser };
