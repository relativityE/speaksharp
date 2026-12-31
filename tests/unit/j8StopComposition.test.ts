// @vitest-environment node
/**
 * J8 stopped before its takes, through the parts that judge a real run (review of the J8.a early stop): the plan, the hosted entry and launcher,
 * J8's parent runner with its own mapper, cleanup and run summary, the reviewed finalizer in its own process, and the nightly report. Only the
 * browser journey, the PostHog readback and the account store are fakes; no summary, disposition or verdict is written by hand.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RwtReceipt, telemetryClassRows } from '../live/helpers/rwtJourney';
import { J8_STOP_BEFORE_TAKES, automatedEvaluation, requiredAutomatedRows, type ReceiptRow } from '../live/helpers/rwtAcceptance';
import { CheckpointReached, stopAtCheckpoint } from '../live/helpers/rwtCheckpointStop';
import { J8_SUITE } from '../live/helpers/rwtJ8Journey';

const load = createRequire(import.meta.url);
const NIGHTLY = '../../tools/cloud-test/nightly/';
const { hostedJ8Cli } = load(`${NIGHTLY}hosted-j8-cli.cjs`);
const { createJ8LaunchPort } = load(`${NIGHTLY}hosted-j8-launcher.cjs`);
const { additionalNightlyAdmission } = load(`${NIGHTLY}additional-nightly-admission.cjs`);
const { selectionRecord } = load(`${NIGHTLY}nightly-plan.cjs`);
const { REQUIRED } = load(`${NIGHTLY}schedule-node-contract.cjs`);
const { J8A_LAST_STEP } = load(`${NIGHTLY}checkpoint-steps.cjs`);
const mapping = load(`${NIGHTLY}j8-receipt-mapping.cjs`);
const { reportFromHostedArtifacts } = load(`${NIGHTLY}hosted-nightly-report-cli.cjs`);
const { j8RunSummary } = load(`${NIGHTLY}j8-nightly-entry.cjs`);
const { liveMain } = load('../../scripts/rwt-j8-parent-runner.cjs');

const REPO = 'relativityE/speaksharp', WORKFLOW = '.github/workflows/nightly-node.yml';
const SOURCE = 'a'.repeat(40), SERVED = 'b'.repeat(40), RUN_ID = '129', SLOT = '2026-12-11T03:00:00Z', HOST = `${'a'.repeat(20)}.supabase.co`;
const PICKED = 'J8.a::AHT-08:fresh-acknowledgment';
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const temps: string[] = [];
const temp = () => { const d = mkdtempSync(path.join(tmpdir(), 'j8-stop-')); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

interface Written { suite: string; release: string; meta: Record<string, unknown>; rows: ReceiptRow[]; readback: Record<string, unknown> }
/** The receipt a stopped J8 journey writes: everything it owes except J8.b's and J8.c's rows, stopped by the journey's own checkpoint call. */
function stoppedReceipt(attempt: string, steps: string | undefined): Written {
    const receipt = new RwtReceipt(J8_SUITE);
    receipt.meta.runnerAttempt = attempt;
    receipt.meta.takesEntered = false;
    const tap = { undecodable: 0, blindBeacons: 0, events: [{ trafficType: 'user' }, { trafficType: 'canary' }],
        journeyIds: (c: string) => (c === 'canary' ? ['journey-a'] : ['journey-signup']), trafficTypes: () => ['user', 'canary'] };
    telemetryClassRows(receipt, tap as never, true, true);
    const mapped = Object.values(mapping.J8_RECEIPT_MAP['J8.a'] as Record<string, { scope: string; step: string }[]>).flat()
        .filter((s) => s.scope !== 'readback').map((s) => (s.scope === 'leg' ? `J8.a: ${s.step}` : s.step));
    const owed = requiredAutomatedRows(J8_SUITE)!.product.filter((step) => !/^J8\.[bc]: /.test(step));
    for (const step of new Set([...owed, ...mapped, 'receipt content-free'])) {
        if (receipt.rows.some((r) => r.step === step)) continue;
        receipt.row(step, step === 'feedback retention' ? 'HOLD' : 'PASS', 'observed',
            step === 'J8 leg readback bindings' ? { 'J8.a': 'journey-a', 'J8.b': '', 'J8.c': '' } : undefined);
    }
    // The write path's own proof, and the Start count a stopped journey holds because its takes were never due.
    for (const step of ['feedback fence open', 'feedback fence close', 'feedback writer drained']) receipt.row(step, 'PASS', 'observed');
    receipt.row('Start presses within budget', 'HOLD', 'no take was due');
    expect(() => stopAtCheckpoint(receipt, 'J8.b — two saved takes', steps)).toThrow(CheckpointReached);
    return { suite: J8_SUITE, release: SERVED, meta: { ...receipt.meta }, rows: [...receipt.rows],
        readback: { journeys: [{ journeyId: 'journey-a', stages: ['share_feedback'] }], reportedJourneyIds: [], missingBindings: [] } };
}
const without = (step: string) => (r: Written): Written => ({ ...r, rows: r.rows.filter((x) => x.step !== step) });
const verdict = (step: string, to: ReceiptRow['verdict']) => (r: Written): Written => ({ ...r, rows: r.rows.map((x) => (x.step === step ? { ...x, verdict: to } : x)) });
const repeated = (step: string) => (r: Written): Written => ({ ...r, rows: [...r.rows, r.rows.find((x) => x.step === step)!] });
const binding = (evidence: Record<string, string>) => (r: Written): Written => ({ ...r, rows: r.rows.map((x) => (x.step === 'J8 leg readback bindings' ? { ...x, evidence } : x)) });
const readbackOf = (over: Record<string, unknown>) => (r: Written): Written => ({ ...r, readback: { ...r.readback, ...over } });

/** One selected run, from the plan to the report. */
async function selectedRun({ edit = (r: Written) => r, qualified = true, deleted = true, residue = 0 } = {}) {
    const plan = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
        input: { runId: RUN_ID, attempt: 1, request: { mode: 'custom', ids: [PICKED] }, authorized: [...REQUIRED] } }).plan;
    const runnerTemp = temp(), cwd = temp(), root = temp();
    const put = (dir: string, name: string, value: unknown) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, name), JSON.stringify(value)); };
    put(path.join(runnerTemp, 'nightly-plan-input', `nightly-plan-${RUN_ID}-1`), 'nightly-plan.json', plan);
    const occurrence = { repo: REPO, workflow: WORKFLOW, name: 'schedule', ref: 'refs/heads/main', refProtected: true, attempt: 1, runId: RUN_ID, slot: SLOT, sha: SOURCE };
    const reviewBytes = Buffer.from(JSON.stringify({ schema: 'nightly-additional-scope-review/v1', runId: RUN_ID, slot: SLOT, attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED,
        claudeGrantDigests: { 'J1.b': sha('fixture-grant-one'), 'J3.b': sha('fixture-grant-two') }, recoveryScope: 'first-attempt-exact-nightly-main',
        trialExpiry: { maxOwnedAccounts: 1, maxExpiryWrites: 1, maxCoachingProbes: 1 },
        sandbox: { mode: 'stripe-test-mode', lanes: ['conversion', 'account_deletion', 'paid_account_kept', 'weekly-billing'], maxWeeklyCustomers: 1, liveCharges: false } }));
    const manifest = additionalNightlyAdmission({ occurrence, servedSha: SERVED, reviewBytes, reviewDigest: sha(reviewBytes), state: { admitted: true, stateCommit: 'f'.repeat(40),
        claim: { schema: 'speaksharp-nightly-claim/v1', slot: SLOT, runId: RUN_ID, attempt: 1, sourceSha: SOURCE, servedSha: SERVED, policyDigest: 'e'.repeat(64) } } }).bytes;
    const env = { GH_TOKEN: 'fixture', NIGHTLY_SERVED_SHA: SERVED, NIGHTLY_ORCHESTRATION_SHA: SOURCE, NIGHTLY_ADDITIONAL_SCOPE_SHA256: sha(manifest),
        NIGHTLY_INTERRUPTED_RECOVERY_VERIFIED: 'reviewed', NIGHTLY_PLAN_DIGEST: plan.digest, RUNNER_TEMP: runnerTemp, PATH: process.env.PATH, HOME: process.env.HOME,
        GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO, GITHUB_WORKFLOW_REF: `${REPO}/${WORKFLOW}@refs/heads/main`, GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main',
        GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: RUN_ID, GITHUB_SHA: SOURCE, SUPABASE_URL: `https://${HOST}`,
        SUPABASE_SERVICE_ROLE_KEY: 'fixture-not-real', LIVE_TEST_EMAIL_DOMAIN: 'tests.example.com', POSTHOG_PERSONAL_API_KEY: 'fixture-not-real', POSTHOG_PROJECT_ID: '42' };
    const seen: { steps?: string; summary?: { legs: Record<string, string>; rows: Record<string, string>; cleanup: string } } = {};
    let account: { email: string; createdAt: string; ctRun: unknown } | null = null;
    /** The parent runner's own live composition, with only its browser, readback and account store replaced. */
    const parent = async (_command: string, argv: string[], options: { env: Record<string, string> }) => {
        seen.steps = options.env.RWT_CHECKPOINT_STEPS;
        const adapters = {
            artifactRoot: cwd,
            runSpec: async ({ env: child }: { env: Record<string, string> }) => {
                const admission = JSON.parse(readFileSync(child.RWT_J8_RUNNER_ADMISSION, 'utf8'));
                account = { email: admission.createAttempt.lookupRef, createdAt: new Date().toISOString(), ctRun: { repository: REPO, workflow: options.env.GITHUB_WORKFLOW_REF,
                    runId: child.GITHUB_RUN_ID, runAttempt: child.GITHUB_RUN_ATTEMPT, role: 'rwt-journey' } };
                put(path.join(cwd, 'test-results', 'rwt'), `${J8_SUITE}.receipt.json`, edit(stoppedReceipt(admission.createAttempt.attemptId, seen.steps)));
                return { exitCode: 0, admissionFile: child.RWT_J8_RUNNER_ADMISSION, runId: child.GITHUB_RUN_ID, runAttempt: child.GITHUB_RUN_ATTEMPT, timedOut: false, drained: true };
            },
            qualify: async (q: { release: string; journeyId: string; stages: string[]; attemptIds: string[] }) => (qualified ? { status: 0, evidence: { verdict: 'QUALIFIED',
                release_sha: q.release, journey_id: q.journeyId, boot_id: 'boot-a', traffic_type: 'canary', stages_declared: q.stages, attempts_declared: q.attemptIds } } : { status: 2, evidence: null }),
            lookup: async () => (account ? { lookup: 'one', uid: 'uid-1', reason: 'fixture' } : { lookup: 'zero', reason: 'fixture' }),
            readAccount: async () => account,
            scopedDelete: async () => { if (deleted) account = null; return { deleted, drained: true }; },
            readResidue: async ({ store }: { store: string }) => (store === 'auth:account' && account ? 1 : residue),
        };
        const result = await liveMain(argv.slice(1), options.env, { createClient: () => ({}), approvedHost: HOST, liveAdapters: () => adapters });
        seen.summary = j8RunSummary(result);
        return { status: result.exitCode, drained: true, stdout: `J8_RUNNER_RESULT ${JSON.stringify(seen.summary)}\n` };
    };
    const disposition = await hostedJ8Cli({ env, cwd, inject: {
        checkout: () => SOURCE, readManifest: async () => manifest, isAncestor: async () => true, reserve: async () => true,
        release: { readGithub: async () => ({ id: 129, run_attempt: 1, repository: { full_name: REPO }, head_repository: { full_name: REPO }, event: 'schedule', head_branch: 'main',
            head_sha: SOURCE, path: WORKFLOW, status: 'in_progress', created_at: '2026-12-11T03:00:01Z' }),
        discoverServedRelease: async () => ({ allowed: true, state: 'SERVED', releaseSha: SERVED }), verifyServedRelease: async () => ({ allowed: true, releaseSha: SERVED }) },
        makeJ8Port: (args: object) => createJ8LaunchPort({ ...args, run: parent }),
    } });
    put(path.join(root, `nightly-coaching-J8-${RUN_ID}-1`), 'nightly-j8-disposition.json', disposition);
    put(path.join(root, `nightly-plan-${RUN_ID}-1`), 'nightly-plan.json', plan);
    const report = await reportFromHostedArtifacts({ root, binding: disposition.binding, planDigest: plan.digest, jobNextSafe: {}, jobOutputs: {},
        jobResults: Object.fromEntries(plan.runs.map((r: { job: string }) => [r.job, 'success'])) });
    return { seen, disposition, selection: report.selection };
}

describe('J8 stopped before its takes, from the plan to the report', () => {
    it('credits the picked J8.a check with cleanup proven, and gives J8.b and J8.c nothing', async () => {
        const { seen, disposition, selection } = await selectedRun();
        expect(seen.steps).toBe(JSON.stringify([J8A_LAST_STEP]));
        expect([seen.summary?.legs, seen.summary?.cleanup]).toEqual([{ 'J8.a': 'PASS', 'J8.b': 'HOLD', 'J8.c': 'HOLD' }, 'complete']);
        expect([/^P+$/.test(seen.summary!.rows['J8.a']), /^N+$/.test(seen.summary!.rows['J8.b']), /^N+$/.test(seen.summary!.rows['J8.c'])]).toEqual([true, true, true]);
        expect([disposition.executedLegs, disposition.neverEntered, disposition.stop]).toEqual([['J8.a'], ['J8.b', 'J8.c'], false]);
        expect([selection.verdict, selection.qualification, selection.invalid]).toEqual(['PASS', 'subset-only', []]);
        expect(selection.subtests).toEqual({ [PICKED]: { status: 'PASS', reason: 'evaluated-pass', launched: true } });
    }, 60_000);

    const missing: Array<[string, Parameters<typeof selectedRun>[0]]> = [
        ['no terminal J8.a row', { edit: without(J8A_LAST_STEP) }],
        ['a repeated terminal J8.a row', { edit: repeated(J8A_LAST_STEP) }],
        ['no writer proof', { edit: without('feedback writer drained') }],
        ['no write-window proof', { edit: without('J8 write windows') }],
        ['a held writer', { edit: verdict('feedback writer drained', 'HOLD') }],
        ['no zero-residue proof from the fence', { edit: without('zero residue') }],
        ['no leg binding', { edit: without('J8 leg readback bindings') }],
        ...['feedback fence open', 'feedback fence close'].flatMap((step): Array<[string, Parameters<typeof selectedRun>[0]]> => [
            [`no ${step} row`, { edit: without(step) }], [`a held ${step} row`, { edit: verdict(step, 'HOLD') }], [`a repeated ${step} row`, { edit: repeated(step) }]]),
        ['a J8.b journey bound beside it', { edit: binding({ 'J8.a': 'journey-a', 'J8.b': 'journey-b', 'J8.c': '' }) }],
        ['a J8.c journey bound beside it', { edit: binding({ 'J8.a': 'journey-a', 'J8.b': '', 'J8.c': 'journey-c' }) }],
        ['two journeys bound to J8.a', { edit: binding({ 'J8.a': 'journey-a,journey-b', 'J8.b': '', 'J8.c': '' }) }],
        ['a binding that names another journey', { edit: binding({ 'J8.a': 'journey-z', 'J8.b': '', 'J8.c': '' }) }],
        ['a second journey to read back', { edit: readbackOf({ journeys: ['journey-a', 'journey-b'].map((journeyId) => ({ journeyId, stages: ['share_feedback'] })) }) }],
        ['another stage to read back', { edit: readbackOf({ journeys: [{ journeyId: 'journey-a', stages: ['share_feedback', 'recording'] }] }) }],
        ['a missing binding', { edit: readbackOf({ missingBindings: ['J8.b:share_feedback'] }) }],
        ['no readback of its journey', { qualified: false }],
        ['an account that was not deleted', { deleted: false }],
        ['something left behind', { residue: 1 }],
        ['takes that did begin', { edit: (r) => ({ ...r, meta: { ...r.meta, takesEntered: true } }) }],
        ['another stop', { edit: (r) => ({ ...r, meta: { ...r.meta, checkpointStoppedBefore: 'elsewhere' } }) }],
        ['a J8.b row', { edit: (r) => ({ ...r, rows: [...r.rows, { step: 'J8.b: two saved takes', verdict: 'PASS', detail: 'x' }] }) }],
    ];
    it.each(missing)('is never a pass with %s', async (_name, options) => {
        const { seen, selection } = await selectedRun(options);
        expect(['NOT_SET', 'INVALID']).toContain(selection.verdict);
        for (const id of ['J8.b', 'J8.c']) expect(seen.summary?.rows[id]).not.toContain('P');
    }, 60_000);
});

describe('the finalizer on a stopped J8 receipt', () => {
    const steps = JSON.stringify([J8A_LAST_STEP]);
    const errors = (edit: (r: Written) => Written) => automatedEvaluation(edit(stoppedReceipt('j8-129-1', steps))).errors;
    it('owes every account, fence and J8.a row, and only J8.b and J8.c rows are not owed', () => {
        expect(J8_STOP_BEFORE_TAKES).toBe(mapping.J8_STOP_BEFORE_TAKES);
        expect(errors((r) => r)).toEqual([]);
        const owed = requiredAutomatedRows(J8_SUITE)!;
        expect([...owed.required, ...owed.product.filter((s) => !/^J8\.[bc]: /.test(s))].filter((step) => errors(without(step)).length === 0)).toEqual([]);
        const takes = owed.product.filter((s) => /^J8\.[bc]: /.test(s)).length;
        for (const meta of [{}, { takesEntered: true }, { checkpointStoppedBefore: 'elsewhere' }, { takesEntered: 'false' }])
            expect(errors((r) => ({ ...r, meta: Object.keys(meta).length ? { ...r.meta, ...meta } : {} })).length).toBe(takes);
    });
});
