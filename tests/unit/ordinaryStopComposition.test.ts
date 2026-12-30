// @vitest-environment node
/**
 * J4.b stopped once its picked checks are recorded, through the parts that judge a real run: the plan, the job's own plan reader, the hosted entry and
 * browser launcher, the readback port, the published disposition and the nightly report. Only the browser is a fake: it writes the journey's rows in the
 * journey's own order and asks the real checkpoint helper at the journey's two stops. No disposition or verdict is written by hand.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CheckpointReached, stopAtCheckpoint } from '../live/helpers/rwtCheckpointStop';

const load = createRequire(import.meta.url);
const NIGHTLY = '../../tools/cloud-test/nightly/';
const { runHostedOrdinary } = load(`${NIGHTLY}hosted-ordinary-entry.cjs`);
const { publishOrdinary, selectedSteps } = load(`${NIGHTLY}hosted-ordinary-cli.cjs`);
const { ordinaryReadback } = load(`${NIGHTLY}ordinary-readback.cjs`);
const { ORDINARY_STOP_ROWS } = load(`${NIGHTLY}checkpoint-steps.cjs`);
const { ORDINARY_ROW_ALLOWLIST, REQUIRED_PRODUCT_STEPS, SETUP_STEPS } = load(`${NIGHTLY}coaching-row-allowlist.cjs`);
const { REGISTERED_ROWS } = load(`${NIGHTLY}no-readback-stage.cjs`);
const { selectionRecord } = load(`${NIGHTLY}nightly-plan.cjs`);
const { selectionCatalog } = load(`${NIGHTLY}receipt-subtests.cjs`);
const { REQUIRED } = load(`${NIGHTLY}schedule-node-contract.cjs`);
const { APPROVED_PROJECT_HOST } = load(`${NIGHTLY}approved-admin-origin.cjs`);
const { reportFromHostedArtifacts } = load(`${NIGHTLY}hosted-nightly-report-cli.cjs`);

const REPO = 'relativityE/speaksharp', WORKFLOW = '.github/workflows/nightly-node.yml';
const SOURCE = 'a'.repeat(40), SERVED = 'b'.repeat(40), RUN_ID = '131', LEG = 'J4.b', SUITE = 'save-retry-recovery-response-lost';
const SPEC = readFileSync(path.resolve(__dirname, '../live/rwt-save-retry-recovery.live.spec.ts'), 'utf8');
const STOPS = ['the Retry Save take reopens and the next take starts', 'the next take records'];
const START_ROW = 'the Open Mic start shows no clarity score or unkept comparison';
const stepOf = (id: string): string => [...ORDINARY_ROW_ALLOWLIST.get(SUITE)].find(([, of]: [string, { id: string }]) => of.id === id)![0];
const EARLY: string[] = ORDINARY_STOP_ROWS[LEG].map(stepOf).filter((s: string) => s !== START_ROW);
/** The rows the journey's one finalization writes, stopped or not. */
const FINAL = ['completion attempts are the fault and one Retry', 'no Cloud speech-to-text request', 'Start presses within budget', 'owned pages closed',
    'J4.b: cleanup removed the privacy choice', 'coaching request budget', 'fail-early watchdog', 'telemetry decodable', 'signup-stage telemetry (user class)',
    'signup-stage telemetry received', 'receipt content-free', 'run-owned cleanup'];
const LATE: string[] = [...new Set([...REGISTERED_ROWS[SUITE], ...REQUIRED_PRODUCT_STEPS.get(SUITE)] as string[])]
    .filter((s) => ![...Object.values(SETUP_STEPS), ...EARLY, START_ROW, ...FINAL].includes(s));

interface Row { step: string; verdict: string }
const temps: string[] = [];
const temp = () => { const d = mkdtempSync(path.join(tmpdir(), 'j4b-stop-')); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const put = (dir: string, name: string, value: unknown) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, name), JSON.stringify(value)); };

/** The journey's receipt under `steps`: `set` gives a step another verdict, or none ('missing') or two rows ('repeated'). */
function journey(steps: string | undefined, set: Record<string, string> = {}) {
    const rows: Row[] = [], meta: Record<string, string | number | boolean | null> = {};
    const write = (names: string[]) => { for (const step of names) {
        const v = set[step] ?? 'PASS';
        if (v !== 'missing') rows.push({ step, verdict: v === 'repeated' ? 'PASS' : v });
        if (v === 'repeated') rows.push({ step, verdict: 'PASS' });
    } };
    const saved = () => ['Retry Save leaves one saved session', 'Retry Save saved the exact payload once'].every((s) => rows.some((r) => r.step === s && r.verdict === 'PASS'));
    try {
        write([...Object.values(SETUP_STEPS) as string[], ...EARLY]);
        if (saved()) stopAtCheckpoint({ rows, meta }, STOPS[0], steps ?? '');
        write([START_ROW]);
        if (saved()) stopAtCheckpoint({ rows, meta }, STOPS[1], steps ?? '');
        write(LATE);
    } catch (error) { if (!(error instanceof CheckpointReached)) throw error; }
    write(FINAL);
    return { suite: SUITE, release: SERVED, meta, rows, testStatus: rows.some((r) => r.verdict === 'FAIL') ? 'failed' : 'passed' };
}

const planOf = (ids: string[] | null) => selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
    input: { runId: RUN_ID, attempt: 1, ...(ids ? { request: { mode: 'custom', ids }, authorized: [...REQUIRED] } : {}) } }).plan;

async function run(ids: string[] | null, set: Record<string, string> = {}) {
    const plan = planOf(ids), runnerTemp = temp(), cwd = temp(), root = temp();
    put(path.join(runnerTemp, 'nightly-plan-input', `nightly-plan-${RUN_ID}-1`), 'nightly-plan.json', plan);
    const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO, GITHUB_WORKFLOW_REF: `${REPO}/${WORKFLOW}@refs/heads/main`, GITHUB_EVENT_NAME: 'schedule',
        GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: RUN_ID, GITHUB_SHA: SOURCE, PATH: '/usr/bin',
        LIVE_TEST_EMAIL_DOMAIN: 'nightly.example.test', SUPABASE_URL: `https://${APPROVED_PROJECT_HOST}`, SUPABASE_SERVICE_ROLE_KEY: 'fixture-not-real',
        RUNNER_TEMP: runnerTemp, NIGHTLY_PLAN_DIGEST: plan.digest };
    const selected = await selectedSteps({ env, id: LEG, checkoutSha: SOURCE, servedSha: SERVED });
    const seen: { steps?: string; receipt?: ReturnType<typeof journey> } = {};
    const result = await runHostedOrdinary({ env, cwd, checkoutSha: SOURCE, servedSha: SERVED, dispatchId: LEG, ...(selected.steps ? { checkpointSteps: selected.steps } : {}), ports: {
        readGithub: async () => ({ id: Number(RUN_ID), run_attempt: 1, repository: { full_name: REPO }, head_repository: { full_name: REPO }, event: 'schedule', head_branch: 'main',
            head_sha: SOURCE, path: WORKFLOW, status: 'in_progress', created_at: '2026-12-12T18:00:00Z' }),
        discoverServed: async () => ({ allowed: true, state: 'SERVED', releaseSha: SERVED }), isAncestor: async () => true, readServedSha: async () => SERVED,
        readAdmission: async (identity: object) => ({ ...identity, domain: env.LIVE_TEST_EMAIL_DOMAIN, allowedWrites: 'run-owned-account-only', coachProvider: 'none', maxCreates: 1 }),
        reserve: async () => true, settle: ordinaryReadback({ cwd, env, suites: [SUITE] }),
        launch: async ({ cwd: dir, env: child }: { cwd: string; env: Record<string, string> }) => {
            seen.steps = child.RWT_CHECKPOINT_STEPS;
            seen.receipt = journey(seen.steps, set);
            put(path.join(dir, 'test-results', 'rwt'), `${SUITE}.receipt.json`, seen.receipt);
            return { code: seen.receipt.testStatus === 'failed' ? 1 : 0, drained: true, spawned: true, timedOut: false, outputClass: 'test-passed' };
        } } });
    const disposition = publishOrdinary(result, LEG);
    put(path.join(root, `nightly-disposition-${LEG}-${RUN_ID}-1`), 'nightly-disposition.json', disposition);
    put(path.join(root, `nightly-plan-${RUN_ID}-1`), 'nightly-plan.json', plan);
    const report = await reportFromHostedArtifacts({ root, binding: { runId: RUN_ID, attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED }, planDigest: plan.digest,
        jobNextSafe: {}, jobOutputs: {}, jobResults: Object.fromEntries(plan.runs.map((r: { job: string }) => [r.job, 'success'])) });
    return { seen, disposition, selection: report.selection };
}
const check = (id: string) => `${LEG}::${id}`;

describe('J4.b stopped once its picked checks are recorded, from the plan to the report', () => {
    it.each(ORDINARY_STOP_ROWS[LEG] as string[])('credits only the picked check %s, with cleanup and setup proven, and holds the leg', async (id) => {
        const { seen, disposition, selection } = await run([check(id)]);
        expect(JSON.parse(seen.steps!)).toEqual([...Object.values(SETUP_STEPS), stepOf(id)].sort());
        expect(seen.receipt!.meta.checkpointStoppedBefore).toBe(STOPS[stepOf(id) === START_ROW ? 1 : 0]);
        expect(seen.receipt!.rows.some((r) => LATE.includes(r.step))).toBe(false);
        expect([disposition.cleanup, disposition.legs, disposition.setup]).toEqual(['verified', { [LEG]: 'HOLD' }, Object.fromEntries(Object.keys(SETUP_STEPS).map((k) => [k, 'PASS']))]);
        expect([selection.verdict, selection.qualification, selection.fullPass, selection.invalid]).toEqual(['PASS', 'subset-only', false, []]);
        expect(selection.subtests).toEqual({ [check(id)]: { status: 'PASS', reason: 'evaluated-pass', launched: true } });
    });

    it('runs the whole journey for a full nightly, the whole leg, and any check recorded after the stops', async () => {
        const later = (selectionCatalog().catalog.legs[LEG].tests as string[]).filter((t) => !ORDINARY_STOP_ROWS[LEG].includes(t.split('::')[1]));
        for (const ids of [null, [LEG], ...later.map((t) => [t]), [check('recovery-banner-is-truthful'), later[0]]]) {
            const { seen } = await run(ids);
            expect([seen.steps, seen.receipt!.meta, LATE.every((s) => seen.receipt!.rows.some((r) => r.step === s)), String(ids)]).toEqual([undefined, {}, true, String(ids)]);
        }
    });

    it('never stops on an unproven Retry Save, and never credits it', async () => {
        for (const step of ['Retry Save leaves one saved session', 'Retry Save saved the exact payload once']) for (const verdict of ['HOLD', 'FAIL', 'missing']) {
            const { seen, selection } = await run([check('recovery-banner-is-truthful')], { [step]: verdict });
            expect([step, verdict, seen.receipt!.meta, seen.receipt!.rows.some((r) => r.step === LATE[0])]).toEqual([step, verdict, {}, true]);
            expect([step, verdict, selection.verdict]).toEqual([step, verdict, verdict === 'FAIL' ? 'FAIL' : 'PASS']);
            const own = await run([check([...ORDINARY_STOP_ROWS[LEG]].find((id) => stepOf(id) === step)!)], { [step]: verdict });
            expect([step, verdict, own.selection.verdict]).toEqual([step, verdict, verdict === 'FAIL' ? 'FAIL' : 'NOT_SET']);
        }
    });

    it('is never a pass with its setup, its own row or its cleanup unproven', async () => {
        const id = 'recovery-banner-is-truthful';
        for (const step of [...Object.values(SETUP_STEPS) as string[], stepOf(id)]) for (const verdict of ['HOLD', 'missing', 'FAIL', ...(step === stepOf(id) ? [] : ['repeated'])])
            expect([step, verdict, (await run([check(id)], { [step]: verdict })).selection.verdict]).toEqual([step, verdict, verdict === 'FAIL' ? 'FAIL' : 'NOT_SET']);
        for (const verdict of ['FAIL', 'HOLD', 'missing']) expect((await run([check(id)], { 'run-owned cleanup': verdict })).selection.verdict).not.toBe('PASS');
    });

    it('refuses the leg before any launch when its plan is missing, changed or another run\'s', async () => {
        const plan = planOf([check('recovery-banner-is-truthful')]);
        const env = { RUNNER_TEMP: '/nowhere', GITHUB_RUN_ID: RUN_ID, NIGHTLY_PLAN_DIGEST: plan.digest }, at = { env, id: LEG, checkoutSha: SOURCE, servedSha: SERVED };
        expect((await selectedSteps(at, async () => plan)).steps).toContain(stepOf('recovery-banner-is-truthful'));
        expect(await selectedSteps(at)).toBeNull();
        for (const bad of [null, {}, { ...plan, tests: [] }, planOf(['J4.a'])]) expect(await selectedSteps(at, async () => bad)).toBeNull();
        for (const over of [{ checkoutSha: SERVED }, { servedSha: SOURCE }, { env: { ...env, GITHUB_RUN_ID: '9' } }]) expect(await selectedSteps({ ...at, ...over }, async () => plan)).toBeNull();
        expect(await selectedSteps({ ...at, id: 'J5.c' }, async () => { throw new Error('not read'); })).toEqual({ steps: null });
    });

    it('the journey records those rows before its two stops, asks only on a proven Retry Save, and never after the second Start', () => {
        const at = (text: string) => { const i = SPEC.indexOf(text); if (i < 1) throw new Error(`not in the journey: ${text}`); return i; };
        const [first, second] = STOPS.map((s) => at(`if (retrySaved) stopAtCheckpoint(receipt, '${s}');`));
        expect(SPEC.split('stopAtCheckpoint(receipt,')).toHaveLength(3);
        for (const step of EARLY) expect(at(`receipt.row('${step}'`)).toBeLessThan(first);
        expect([first < at(`receipt.row('${START_ROW}'`), at(`receipt.row('${START_ROW}'`) < second, second < at('startBenchmarkRecording(page, `save-retry-${variant}-2`')]).toEqual([true, true, true]);
        expect(SPEC).toContain("const retrySaved = saved.status === 'PASS' && exact.status === 'PASS';");
        expect(SPEC).toMatch(/if \(error instanceof CheckpointReached\) return;\n *receipt\.row\('scenario execution', 'FAIL'[\s\S]{0,140}?\} finally \{\n *await finish\(\);/);
    });
});
