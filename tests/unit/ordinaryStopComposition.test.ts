// @vitest-environment node
/**
 * J1.c, J1.d, J4.b, J5.a, J5.b, J6 and J7.a stopped once their picked checks are recorded, through the parts that judge a real run: the plan, the job's own plan reader, the hosted entry and
 * browser launcher, the readback port, the published disposition and the nightly report. Only the browser is a fake: it writes the journey's rows in the
 * journey's own order and asks the real checkpoint helper at the journey's own stops. No disposition or verdict is written by hand.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CheckpointReached, stopAtCheckpoint } from '../live/helpers/rwtCheckpointStop';
import { bindReadbackJourneys } from '../live/helpers/rwtOracles';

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
const SOURCE = 'a'.repeat(40), SERVED = 'b'.repeat(40), RUN_ID = '131';
interface Leg { suite: string; /** The journey's file, and the part of it that is this leg's own. */ spec: string; from: string; to?: string; meta?: Record<string, string>; /** Each stop, with the rows recorded since the one before it, in the journey's order. */ stops: { before: string; rows: string[] }[];
    /** The stop's own proof: with any of these not PASS the journey goes on. */ guard: string[]; /** Rows of this leg written by the finalization. */ final: string[];
    /** The first thing after the last stop, and the code each stop is asked with. */ next: string; asks: string[] }
const SAVED = ['Retry Save leaves one saved session', 'Retry Save saved the exact payload once'];
const J1C_FIXTURE = 'J1.c fixture: a normal take saved before the short Stop', J1D_FIXTURE = 'J1.d fixture: its own three takes saved';
const LEGS: Record<string, Leg> = {
    'J1.c': { suite: 'short-stop-own-account-j1c', spec: 'helpers/rwtJ1OwnAccount', from: 'export async function runJ1cOwnAccount(', to: "J1.d's Practice-again options",
        guard: [J1C_FIXTURE], final: ['no Cloud STT request', 'owner bound', 'probe saves isolated'], stops: [{ before: 'the short Stop', rows: [J1C_FIXTURE] }],
        next: 'const obs = await shortStopEvidence(',
        asks: ["if (await leaseGoneForCheckpoint(admin as never, j.owner.uid, CHECKPOINT_LEASE_MS)) {\n            j.probe = j1cProbeOf(first.savedId, 'not-reached');\n            stopAtCheckpoint("] },
    'J1.d': { suite: 'returning-signout-j1d', spec: 'helpers/rwtJ1OwnAccount', from: 'export async function runJ1dOwnAccount(',
        guard: [J1D_FIXTURE], final: ['no Cloud STT request', 'owner bound'], stops: [{ before: 'the return and sign-out leg', rows: [J1D_FIXTURE] }],
        next: 'const obs = await runJ1dLeg(',
        asks: ["{ holdAll(fx.reason); return; }\n", "if (await leaseGoneForCheckpoint(admin as never, j.owner.uid, CHECKPOINT_LEASE_MS)) stopAtCheckpoint("] },
    'J4.b': { suite: 'save-retry-recovery-response-lost', spec: 'rwt-save-retry-recovery.live.spec', from: 'async function runVariant(', guard: SAVED, final: ['completion attempts are the fault and one Retry', 'J4.b: cleanup removed the privacy choice'],
        stops: [{ before: 'the Retry Save take reopens and the next take starts', rows: ['completion request altered once', 'recovery banner is truthful', 'no Discard after the save resolves', ...SAVED] },
            { before: 'the next take records', rows: ['the Open Mic start shows no clarity score or unkept comparison'] }],
        next: 'startBenchmarkRecording(page, `save-retry-${variant}-2`',
        asks: ["const retrySaved = saved.status === 'PASS' && exact.status === 'PASS';", "if (retrySaved) stopAtCheckpoint(receipt, 'the next take records');"] },
    'J5.a': { suite: 'pending-start-navigation', spec: 'rwt-pending-start-navigation.live.spec', from: "test('leaving during a cold Start", guard: ['abandoned Start settles after leaving', 'return does not resume abandoned recording'], final: [],
        stops: [{ before: 'the deliberate recovery take', rows: ['cold Start is pending', 'Start transition observed', 'leaving pending Start releases microphone', 'leaving pending Start creates no session',
            'abandoned Start settles after leaving', 'return to Open Mic exposes truthful Start state', 'return does not resume abandoned recording'] }],
        next: 'const pressed = await driveRecoveryPress(',
        asks: ["watch.setFaultPhase(false);\n        // A selected nightly may end here (J5.a)", "if (cancelled.status === 'PASS' && noUnexpectedResume && await leaseGoneForCheckpoint(admin as never, uid, 0)) stopAtCheckpoint("] },
    'J5.b': { suite: 'abandon-and-two-tabs-navigate-away', spec: 'rwt-abandon-and-two-tabs.live.spec', from: 'async function abandonAndReturn(', to: 'test.describe(', guard: ['leaving saved the left take', 'return does not resume the abandoned take'], final: ['no Cloud STT request'],
        stops: [{ before: 'the next take starts', rows: ['cold first press keeps the mic disabled while the model loads', 'take is recording before leaving',
            'no sound before recording is said on screen, and recording starts when sound arrives',
            'a muted microphone is said on screen and clears when sound returns', 'leave prompt answered Leave', 'leaving mid-recording releases the microphone',
            'return does not resume the abandoned take', 'leaving saved the left take', 'recovery notice is truthful'] }],
        next: "creations.arm('B');",
        asks: ["if (variant === 'navigate-away' && await leftTakeSettledForCheckpoint(receipt, noResume.status === 'PASS',\n"
            + "            () => creations.awaitRelease('A', LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS))) stopAtCheckpoint("] },
    'J6': { suite: 'one-instance-strict', spec: 'rwt-abandon-and-two-tabs.live.spec', from: "test('one account, one open app:", meta: { oneInstance: 'STRICT_ENFORCED' },
        guard: ["the first browser's take saved once"], final: ['no Cloud STT request'],
        stops: [{ before: 'the first browser signs out', rows: ['one-instance enforcement is on for this run', 'a second tab of the same browser is refused at the app boundary',
            'another device is refused at the app boundary', 'Try again while the first browser records is still refused', "the first browser's take saved once",
            "the first browser's review shows its saved words and pace", "the first browser's take reopens by id"] }],
        next: 'await signOutThroughProduct(tabA',
        asks: ["if (saved.status === 'PASS' && await leaseGoneForCheckpoint(admin as never, owner.uid, LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS))\n                stopAtCheckpoint("] },
    'J7.a': { suite: 'adverse-mic-model-mic-denied', spec: 'helpers/rwtAdverseJourney', from: 'export async function runVariant(',
        guard: ['blocked microphone is stated truthfully', 'no take is saved after the blocked Start'], final: ['no Cloud STT request'],
        stops: [{ before: 'the microphone is allowed and a take saves', rows: ['blocked microphone is stated truthfully', 'no take is saved after the blocked Start'] }],
        next: 'const allowError = await allowSiteMicrophone(site);',
        asks: ["watch.setForbidRecording(false);\n            watch.setFaultPhase(false);\n            // A selected nightly may end here (J7.a)",
            "if (denied.status === 'PASS' && noTake.status === 'PASS' && await leaseGoneForCheckpoint(admin as never, owner.uid, CHECKPOINT_LEASE_MS))\n                stopAtCheckpoint("] },
};
/** The rows a journey names by a constant. */
const NAMED: Record<string, string> = { 'no take is saved after the blocked Start': 'NO_TAKE_SAVED_ROW', [J1C_FIXTURE]: 'J1C_FIXTURE_ROW', [J1D_FIXTURE]: 'J1D_FIXTURE_ROW' };
const NAMES = Object.keys(LEGS);
const SETUP = Object.values(SETUP_STEPS) as string[];
const stepOf = (leg: string, id: string): string => [...ORDINARY_ROW_ALLOWLIST.get(LEGS[leg].suite)].find(([, of]: [string, { id: string }]) => of.id === id)![0];
const idOf = (leg: string, step: string): string => ORDINARY_ROW_ALLOWLIST.get(LEGS[leg].suite).get(step).id;
/** The rows every one of these journeys writes in its one finalization, stopped or not. */
const FINAL = ['no Cloud speech-to-text request', 'Start presses within budget', 'owned pages closed', 'coaching request budget', 'fail-early watchdog', 'telemetry decodable',
    'signup-stage telemetry (user class)', 'signup-stage telemetry received', 'receipt content-free', 'run-owned cleanup'];
const earlyOf = (leg: string) => LEGS[leg].stops.flatMap((s) => s.rows);
/** What the journey records only after its last stop. */
const lateOf = (leg: string): string[] => [...new Set([...(REGISTERED_ROWS[LEGS[leg].suite] ?? []), ...REQUIRED_PRODUCT_STEPS.get(LEGS[leg].suite)] as string[])]
    .filter((s) => ![...SETUP, ...earlyOf(leg), ...FINAL, ...LEGS[leg].final].includes(s));

interface Row { step: string; verdict: string }
const temps: string[] = [];
const temp = () => { const d = mkdtempSync(path.join(tmpdir(), 'j4b-stop-')); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const put = (dir: string, name: string, value: unknown) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, name), JSON.stringify(value)); };

/** The journey's receipt under `steps`: `set` gives a step another verdict, or none ('missing') or two rows ('repeated'). */
function journey(leg: string, steps: string | undefined, set: Record<string, string> = {}) {
    const { suite, stops, guard, final } = LEGS[leg], rows: Row[] = [], meta: Record<string, string | number | boolean | null> = { ...LEGS[leg].meta };
    const write = (names: string[]) => { for (const step of names) {
        const v = set[step] ?? 'PASS';
        if (v !== 'missing') rows.push({ step, verdict: v === 'repeated' ? 'PASS' : v });
        if (v === 'repeated') rows.push({ step, verdict: 'PASS' });
    } };
    try {
        write(SETUP);
        for (const stop of stops) {
            write(stop.rows);
            if (guard.every((step) => rows.some((r) => r.step === step && r.verdict === 'PASS'))) stopAtCheckpoint({ rows, meta }, stop.before, steps ?? '');
        }
        write(lateOf(leg));
    } catch (error) { if (!(error instanceof CheckpointReached)) throw error; }
    // What two of J1.c's and J1.d's end rows say: the probe pair is held once the short Stop was not reached, and the owner is bound by its own signup and sign-in.
    const said = (step: string) => rows.find((r) => r.step === step)?.verdict;
    const ends: Record<string, string> = { ...(meta.checkpointStoppedBefore ? { 'probe saves isolated': 'HOLD' } : {}),
        ...(SETUP.slice(0, 2).every((step) => said(step) === 'PASS') ? {} : { 'owner bound': 'HOLD' }) };
    set = { ...ends, ...set };
    write([...final, ...FINAL]);
    // The journeys' own declaration: these specs bind no journey to read back, so the leg's telemetry is not declared rather than unverified.
    const { journeys, missingBindings } = bindReadbackJourneys([], { recording: [], feedback: false });
    return { suite, release: SERVED, meta, rows, readback: { journeys, missingBindings }, testStatus: rows.some((r) => r.verdict === 'FAIL') ? 'failed' : 'passed' };
}

const planOf = (ids: string[] | null) => selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
    input: { runId: RUN_ID, attempt: 1, ...(ids ? { request: { mode: 'custom', ids }, authorized: [...REQUIRED] } : {}) } }).plan;

async function run(leg: string, ids: string[] | null, set: Record<string, string> = {}) {
    const { suite } = LEGS[leg];
    const plan = planOf(ids), runnerTemp = temp(), cwd = temp(), root = temp();
    put(path.join(runnerTemp, 'nightly-plan-input', `nightly-plan-${RUN_ID}-1`), 'nightly-plan.json', plan);
    const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO, GITHUB_WORKFLOW_REF: `${REPO}/${WORKFLOW}@refs/heads/main`, GITHUB_EVENT_NAME: 'schedule',
        GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: RUN_ID, GITHUB_SHA: SOURCE, PATH: '/usr/bin',
        LIVE_TEST_EMAIL_DOMAIN: 'nightly.example.test', SUPABASE_URL: `https://${APPROVED_PROJECT_HOST}`, SUPABASE_SERVICE_ROLE_KEY: 'fixture-not-real',
        RUNNER_TEMP: runnerTemp, NIGHTLY_PLAN_DIGEST: plan.digest };
    const selected = await selectedSteps({ env, id: leg, checkoutSha: SOURCE, servedSha: SERVED });
    const seen: { steps?: string; receipt?: ReturnType<typeof journey> } = {};
    const result = await runHostedOrdinary({ env, cwd, checkoutSha: SOURCE, servedSha: SERVED, dispatchId: leg, ...(selected.steps ? { checkpointSteps: selected.steps } : {}), ports: {
        readGithub: async () => ({ id: Number(RUN_ID), run_attempt: 1, repository: { full_name: REPO }, head_repository: { full_name: REPO }, event: 'schedule', head_branch: 'main',
            head_sha: SOURCE, path: WORKFLOW, status: 'in_progress', created_at: '2026-12-12T18:00:00Z' }),
        discoverServed: async () => ({ allowed: true, state: 'SERVED', releaseSha: SERVED }), isAncestor: async () => true, readServedSha: async () => SERVED,
        readAdmission: async (identity: object) => ({ ...identity, domain: env.LIVE_TEST_EMAIL_DOMAIN, allowedWrites: 'run-owned-account-only', coachProvider: 'none', maxCreates: 1 }),
        reserve: async () => true, settle: ordinaryReadback({ cwd, env, suites: [suite] }),
        launch: async ({ cwd: dir, env: child }: { cwd: string; env: Record<string, string> }) => {
            seen.steps = child.RWT_CHECKPOINT_STEPS;
            seen.receipt = journey(leg, seen.steps, set);
            put(path.join(dir, 'test-results', 'rwt'), `${suite}.receipt.json`, seen.receipt);
            return { code: seen.receipt.testStatus === 'failed' ? 1 : 0, drained: true, spawned: true, timedOut: false, outputClass: 'test-passed' };
        } } });
    const disposition = publishOrdinary(result, leg);
    put(path.join(root, `nightly-disposition-${leg}-${RUN_ID}-1`), 'nightly-disposition.json', disposition);
    put(path.join(root, `nightly-plan-${RUN_ID}-1`), 'nightly-plan.json', plan);
    const report = await reportFromHostedArtifacts({ root, binding: { runId: RUN_ID, attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED }, planDigest: plan.digest,
        jobNextSafe: {}, jobOutputs: {}, jobResults: Object.fromEntries(plan.runs.map((r: { job: string }) => [r.job, 'success'])) });
    return { seen, disposition, selection: report.selection };
}
const check = (leg: string, id: string) => `${leg}::${id}`;
const PICKS = NAMES.flatMap((leg) => (ORDINARY_STOP_ROWS[leg] as string[]).map((id) => [leg, id] as const));
/** An early row other than `not`, and no part of the stop's own proof where the leg has one, so a changed proof row can be told from the picked row. */
const plain = (leg: string, not = '') => idOf(leg, earlyOf(leg).find((s) => !LEGS[leg].guard.includes(s)) ?? earlyOf(leg).find((s) => s !== not) ?? earlyOf(leg)[0]);

describe('J1.c, J1.d, J4.b, J5.a, J5.b, J6 and J7.a stopped once their picked checks are recorded, from the plan to the report', () => {
    it('covers every leg with an early stop, and each of its checks is one the journey records before a stop', () => {
        expect(Object.keys(ORDINARY_STOP_ROWS).sort()).toEqual([...NAMES].sort());
        for (const leg of NAMES) expect([leg, ORDINARY_STOP_ROWS[leg].map((id: string) => stepOf(leg, id)).sort()]).toEqual([leg, earlyOf(leg).sort()]);
    });

    it.each(PICKS)('%s credits only the picked check %s, with cleanup and setup proven, and holds the leg', async (leg, id) => {
        const { seen, disposition, selection } = await run(leg, [check(leg, id)]);
        expect(JSON.parse(seen.steps!)).toEqual([...SETUP, stepOf(leg, id)].sort());
        expect(seen.receipt!.meta.checkpointStoppedBefore).toBe(LEGS[leg].stops.find((s) => s.rows.includes(stepOf(leg, id)))!.before);
        expect(seen.receipt!.rows.some((r) => lateOf(leg).includes(r.step))).toBe(false);
        expect([disposition.cleanup, disposition.telemetry, disposition.legs, disposition.setup]).toEqual(['verified', 'not-declared', { [leg]: 'HOLD' }, Object.fromEntries(Object.keys(SETUP_STEPS).map((k) => [k, 'PASS']))]);
        expect([selection.verdict, selection.qualification, selection.fullPass, selection.invalid]).toEqual(['PASS', 'subset-only', false, []]);
        expect(selection.subtests).toEqual({ [check(leg, id)]: { status: 'PASS', reason: 'evaluated-pass', launched: true } });
    });

    it.each(NAMES)('%s runs its whole journey for a full nightly, the whole leg, and any check recorded after the stops', async (leg) => {
        const later = (selectionCatalog().catalog.legs[leg].tests as string[]).filter((t) => !ORDINARY_STOP_ROWS[leg].includes(t.split('::')[1]));
        expect([later.length > 0, lateOf(leg).length > 0]).toEqual([true, true]);
        for (const ids of [null, [leg], ...later.map((t) => [t]), [check(leg, plain(leg)), later[0]]]) {
            const { seen } = await run(leg, ids);
            expect([seen.steps, seen.receipt!.meta, lateOf(leg).every((s) => seen.receipt!.rows.some((r) => r.step === s)), String(ids)]).toEqual([undefined, { ...LEGS[leg].meta }, true, String(ids)]);
        }
    });

    it.each(NAMES)('%s never stops on its own unproven state, and never credits it', async (leg) => {
        for (const step of LEGS[leg].guard) for (const verdict of ['HOLD', 'FAIL', 'missing']) {
            // Another early check of the leg, where it has one (J1.c's and J1.d's only one is the stop's own proof).
            for (const other of earlyOf(leg).filter((s) => s === stepOf(leg, plain(leg, step)) && s !== step)) {
                const { seen, selection } = await run(leg, [check(leg, idOf(leg, other))], { [step]: verdict });
                expect([step, verdict, seen.receipt!.meta, seen.receipt!.rows.some((r) => r.step === lateOf(leg)[0])]).toEqual([step, verdict, { ...LEGS[leg].meta }, true]);
                expect([step, verdict, selection.verdict]).toEqual([step, verdict, verdict === 'FAIL' ? 'FAIL' : 'PASS']);
            }
            const own = await run(leg, [check(leg, idOf(leg, step))], { [step]: verdict });
            expect([step, verdict, own.seen.receipt!.meta]).toEqual([step, verdict, { ...LEGS[leg].meta }]);
            expect([step, verdict, own.selection.verdict]).toEqual([step, verdict, verdict === 'FAIL' ? 'FAIL' : 'NOT_SET']);
        }
    });

    it.each(NAMES)('%s is never a pass with its setup, its own row or its cleanup unproven', async (leg) => {
        const id = plain(leg), own = stepOf(leg, id);
        for (const step of [...SETUP, own]) for (const verdict of ['HOLD', 'missing', 'FAIL', ...(step === own ? [] : ['repeated'])])
            expect([step, verdict, (await run(leg, [check(leg, id)], { [step]: verdict })).selection.verdict]).toEqual([step, verdict, verdict === 'FAIL' ? 'FAIL' : 'NOT_SET']);
        for (const verdict of ['FAIL', 'HOLD', 'missing']) expect((await run(leg, [check(leg, id)], { 'run-owned cleanup': verdict })).selection.verdict).not.toBe('PASS');
    });

    it.each(NAMES)('%s is refused before any launch when its plan is missing, changed or another run\'s', async (leg) => {
        const plan = planOf([check(leg, plain(leg))]);
        const env = { RUNNER_TEMP: '/nowhere', GITHUB_RUN_ID: RUN_ID, NIGHTLY_PLAN_DIGEST: plan.digest }, at = { env, id: leg, checkoutSha: SOURCE, servedSha: SERVED };
        expect((await selectedSteps(at, async () => plan)).steps).toContain(stepOf(leg, plain(leg)));
        expect(await selectedSteps(at)).toBeNull();
        for (const bad of [null, {}, { ...plan, tests: [] }, planOf(['J4.a'])]) expect(await selectedSteps(at, async () => bad)).toBeNull();
        for (const over of [{ checkoutSha: SERVED }, { servedSha: SOURCE }, { env: { ...env, GITHUB_RUN_ID: '9' } }]) expect(await selectedSteps({ ...at, ...over }, async () => plan)).toBeNull();
        expect(await selectedSteps({ ...at, id: 'J5.c' }, async () => { throw new Error('not read'); })).toEqual({ steps: null });
    });

    it.each(NAMES)('the %s journey records those rows before each stop, asks only on its own proof, and never after its next Start', (leg) => {
        const { spec, from, to, stops, next, asks } = LEGS[leg], file = readFileSync(path.resolve(__dirname, `../live/${spec}.ts`), 'utf8');
        const source = file.slice(file.indexOf(from), to ? file.indexOf(to) : undefined);
        const written = (r: string) => (NAMED[r] ? `receipt.row(${NAMED[r]}` : `receipt.row('${r.replaceAll("'", "\\'")}'`);
        const at = (text: string) => { const i = source.indexOf(text); if (i < 1) throw new Error(`not in the journey: ${text}`); return i; };
        expect(source.split(/stopAtCheckpoint\((?:j\.)?receipt,/)).toHaveLength(stops.length + 1);
        const order = stops.flatMap((s) => [Math.max(...s.rows.filter((r) => !/^(cold first press|no sound before recording)/.test(r)).map((r) => at(written(r)))), at(`receipt, '${s.before}');`)]);
        expect([...order, at(next)]).toEqual([...order, at(next)].sort((a, b) => a - b));
        for (const text of asks) expect(source).toContain(text);
        expect(source).toMatch(/if \(error instanceof CheckpointReached\) (?:return;|\{ watch\.setFaultPhase\(false\); return; \})\n *receipt\.row\('scenario execution', 'FAIL'[\s\S]{0,140}?\} finally \{\n *await finish\(\);|\} catch \(error\) \{\n *endAtCheckpoint\(error\);\n *\} finally \{\n *await finish\(\);/);
    });
});
