// @vitest-environment node
// J5.c (20261208010000): the closed-tab take checkpoint is wired into the one-target exact-apply gate and workflow. These are
// offline contract checks of the checked-in gate, workflow, postflight script and source bytes; nothing here touches a database.
// tests/db/closedTabCheckpointPostflight.integration.test.ts runs the catalog gate and the operator script on the real chain.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
    assertAfterApply,
    assertBeforeApply,
    assertExactDryRun,
    assertTerminalOutcome,
    CLOSED_TAB_CHECKPOINT_MIGRATION,
    COACHING_CHAIN,
    SELECTABLE_MIGRATION_TARGETS, EXACT_MIGRATION_ALLOWLIST,
    expectedAuthorizationPhrase,
    resolveExactMigrationConfig,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';
import { sqlContract } from '../../scripts/lib/nativeTestExecutionEvidence.mjs';

const CLOSED_TAB = '20261208010000';
const CANARY_OBSERVER = '20261209023000';
const J6_HANDOFF = '20261215170000';
// #2223: the feedback fence open locks its Auth owner row; allowlisted directly after J6.
const FENCE_OPEN_LOCK = '20261216190000';
const RECOVERY = '20261217013000';
// The one J7.c recovery-pin repair sits right after the recovery and requires it (and everything it requires).
const REPIN = '20261217140000';
// Its lint forward fix sits right after it, on the same terms.
const TYPED = '20261217180000';
const CANARY_REFRESH = '20261219020000';
const J1E_RECOVERY = '20261219210000';
const REFUSED_SAVE = '20261219235500';
const NEVER_BILLED = '20261222160000';
const DELETION_ADMISSION = '20261223020000';
const GOAL_SYNC = '20261224025117';
const TRIAL_RETRY_SAVE = '20261224154000';
const ONE_GENERATION = '20261224230000';
const CHARGED_DAY = '20261225100000';
const DECIDED_BY = '20261225140000';
const TRANSCRIPT_POINTS = '20261227180000';
const FEEDBACK_REPLY = '20261227181000';
const PAID_DELETION = '20261227190000';
const CLOSED_TAB_FILE = '20261208010000_closed_tab_take_checkpoint_j5c.sql';
const APP_INSTANCE = '20261203180000';
const AT_CAP_FIRST_COMPLETION = '20261207140000';
const AT_CAP_LEASE = '20261205160000';
const TAKE_CROSSES_EXPIRY = '20261205030000';
const FALLBACK = '20261204120000';
const ACTIVATION = '20260812042000';
const BILLING = '20261027192550';
const QUALIFICATION = '20261128220000';
const RETENTION = '20261129233000';
const REFUND = '20261112130000';
const GRANTS = '20261229210000'; // service-only routine grants: requires every earlier migration
const FINISHED_ZERO = '20261231140000'; // a finished zero filler count is Progress evidence: requires every earlier migration
const CHARGE_ONCE = '20261231213500'; // one coaching operation costs one daily unit: requires every earlier migration
const ONE_PACE = '20270102140000'; // the all-session pace averages saved paces measured one way: requires every earlier migration
const REMOVE_TRANSCRIPT = '20270102150000'; // one saved transcript removed by its owner: requires every earlier migration
const matched = ' 20260810120000 | 20260810120000 | 2026-08-10 12:00:00';

const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: CLOSED_TAB });
// Production as of 2026-12-08: everything J5.c requires, the strict app-instance migration last, and activation applied; billing 129,
// both privacy migrations and the refund follow-up pending.
const productionInstalled = () => new Set([...config.requiredAppliedVersions, ACTIVATION]);
const ledger = (installed, { refundApplied = false } = {}) => [matched, '20260812002000 | 20260812002000 |',
    ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REFUND).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
    refundApplied ? `${REFUND} | ${REFUND} |` : `${REFUND} | |`,
].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
const applied = (text, version) => text.replace(`${version} |  |`, `${version} | ${version} |`);
const fileOf = version => EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;

describe('closed-tab checkpoint migration in the exact allowlist', () => {
    it('pins the checked-in bytes, sits right after the strict app-instance migration and before trial activation, and needs no --include-all', () => {
        const bytes = readFileSync(resolve(process.cwd(), 'backend/supabase/migrations', CLOSED_TAB_FILE));
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(CLOSED_TAB_CHECKPOINT_MIGRATION.sha256);
        expect(CLOSED_TAB_CHECKPOINT_MIGRATION).toMatchObject({ version: CLOSED_TAB, file: CLOSED_TAB_FILE, classification: 'staged' });
        const order = EXACT_MIGRATION_ALLOWLIST.map(({ version }) => version);
        expect(order.indexOf(CLOSED_TAB)).toBe(order.indexOf(APP_INSTANCE) + 1);
        expect(order.indexOf(CANARY_OBSERVER)).toBe(order.indexOf(CLOSED_TAB) + 1);
        expect(order.indexOf(J6_HANDOFF)).toBe(order.indexOf(CANARY_OBSERVER) + 1);
        expect(order.indexOf(FENCE_OPEN_LOCK)).toBe(order.indexOf(J6_HANDOFF) + 1);
        expect(order.indexOf(RECOVERY)).toBe(order.indexOf(FENCE_OPEN_LOCK) + 1);
        expect(order.indexOf(REPIN)).toBe(order.indexOf(RECOVERY) + 1);
        expect(order.indexOf(TYPED)).toBe(order.indexOf(REPIN) + 1);
        expect(order.indexOf(CANARY_REFRESH)).toBe(order.indexOf(TYPED) + 1);
        expect(order.indexOf(J1E_RECOVERY)).toBe(order.indexOf(CANARY_REFRESH) + 1);
        expect(order.indexOf(NEVER_BILLED)).toBe(order.indexOf(REFUSED_SAVE) + 1);
        expect(order.indexOf(DELETION_ADMISSION)).toBe(order.indexOf(NEVER_BILLED) + 1);
        expect(order.indexOf(GOAL_SYNC)).toBe(order.indexOf(DELETION_ADMISSION) + 1);
        expect(order.indexOf(TRIAL_RETRY_SAVE)).toBe(order.indexOf(GOAL_SYNC) + 1);
        expect(order.indexOf(ONE_GENERATION)).toBe(order.indexOf(TRIAL_RETRY_SAVE) + 1);
        expect(order.indexOf(CHARGED_DAY)).toBe(order.indexOf(ONE_GENERATION) + 1);
        expect(order.indexOf(DECIDED_BY)).toBe(order.indexOf(CHARGED_DAY) + 1);
        expect(order.indexOf(TRANSCRIPT_POINTS)).toBe(order.indexOf(DECIDED_BY) + 1);
        expect(order.indexOf(FEEDBACK_REPLY)).toBe(order.indexOf(TRANSCRIPT_POINTS) + 1);
        expect(order.indexOf(PAID_DELETION)).toBe(order.indexOf(FEEDBACK_REPLY) + 1);
        expect(order.indexOf(REFUND)).toBe(order.indexOf(PAID_DELETION) + 1);
        expect(order.indexOf(GRANTS)).toBe(order.indexOf(REFUND) + 1);
        expect(order.indexOf(FINISHED_ZERO)).toBe(order.indexOf(GRANTS) + 1);
        expect(order.indexOf(CHARGE_ONCE)).toBe(order.indexOf(FINISHED_ZERO) + 1);
        expect(order.indexOf(ONE_PACE)).toBe(order.indexOf(CHARGE_ONCE) + 1);
        expect(order.indexOf(REMOVE_TRANSCRIPT)).toBe(order.indexOf(ONE_PACE) + 1);
        expect(order.indexOf(ACTIVATION)).toBe(order.indexOf(REMOVE_TRANSCRIPT) + 1);
        // It sorts after every applied version, so `supabase db push` takes it without --include-all.
        expect(order.filter(version => version > CLOSED_TAB)).toEqual([CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT]);
        expect(config).toMatchObject({ targetVersion: CLOSED_TAB, targetFile: CLOSED_TAB_FILE, requiresIncludeAll: false,
            targetSha256: CLOSED_TAB_CHECKPOINT_MIGRATION.sha256 });
        expect(expectedAuthorizationPhrase('a'.repeat(40), config))
            .toBe(`APPLY ${CLOSED_TAB} ${CLOSED_TAB_FILE} SHA256 ${CLOSED_TAB_CHECKPOINT_MIGRATION.sha256} AT ${'a'.repeat(40)}`);
    });

    it('requires the strict app-instance migration last and the whole recording chain before it; holds only the refund follow-up pending', () => {
        expect(config.requiredAppliedVersions.at(-1)).toBe(APP_INSTANCE);
        for (const migration of COACHING_CHAIN) expect(config.requiredAppliedVersions).toContain(migration.version);
        expect(config.requiredAppliedVersions.slice(-5)).toEqual([FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE]);
        for (const version of [ACTIVATION, BILLING, QUALIFICATION, RETENTION, REFUND, CLOSED_TAB]) {
            expect(config.requiredAppliedVersions).not.toContain(version);
        }
        expect(config.excludedMigrations.map(({ version, mustRemainPending }) => [version, Boolean(mustRemainPending)])).toEqual([
            [CANARY_OBSERVER, false], [J6_HANDOFF, false], [FENCE_OPEN_LOCK, false], [RECOVERY, false], [REPIN, false], [TYPED, false], [CANARY_REFRESH, false], [J1E_RECOVERY, false], [REFUSED_SAVE, false], [NEVER_BILLED, false], [DELETION_ADMISSION, false], [GOAL_SYNC, false], [TRIAL_RETRY_SAVE, false], [ONE_GENERATION, false], [CHARGED_DAY, false], [DECIDED_BY, false], [TRANSCRIPT_POINTS, false], [FEEDBACK_REPLY, false], [PAID_DELETION, false], [REFUND, true], [GRANTS, false], [FINISHED_ZERO, false], [CHARGE_ONCE, false], [ONE_PACE, false], [REMOVE_TRANSCRIPT, false], [ACTIVATION, false], [BILLING, false], [QUALIFICATION, false], [RETENTION, false],
        ]);
    });

    it('accepts the real Production pending set, pushes only its own file, and moves only its own row', () => {
        const before = ledger(productionInstalled());
        expect(assertBeforeApply(before, config).pending).toEqual([BILLING, QUALIFICATION, RETENTION, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
        expect(assertExactDryRun(`Would push these migrations:\n • ${CLOSED_TAB_FILE}`, config)).toEqual({ files: [CLOSED_TAB_FILE] });
        const after = applied(before, CLOSED_TAB);
        expect(assertAfterApply(before, after, config)).toEqual({ pending: [BILLING, QUALIFICATION, RETENTION, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND],
            appliedDelta: `${CLOSED_TAB}:pending->applied` });
        for (const other of [BILLING, QUALIFICATION, RETENTION]) expect(() => assertAfterApply(before, applied(after, other), config)).toThrow();
        expect(() => assertAfterApply(before, before, config)).toThrow();
    });

    it('is independent of billing 129 and the privacy rollout: either applied or pending is accepted and left as it is', () => {
        for (const extra of [[BILLING], [BILLING, QUALIFICATION], [BILLING, QUALIFICATION, RETENTION]]) {
            const before = ledger(new Set([...productionInstalled(), ...extra]));
            const left = [BILLING, QUALIFICATION, RETENTION].filter(version => !extra.includes(version));
            expect(assertBeforeApply(before, config).pending).toEqual([...left, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
            expect(assertAfterApply(before, applied(before, CLOSED_TAB), config).appliedDelta).toBe(`${CLOSED_TAB}:pending->applied`);
        }
        // Activation pending (it sorts last in the allowlist) is left as it is too.
        const noActivation = productionInstalled(); noActivation.delete(ACTIVATION);
        const before = ledger(noActivation);
        expect(assertBeforeApply(before, config).pending).toEqual([BILLING, QUALIFICATION, RETENTION, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, ACTIVATION, REFUND]);
        expect(assertAfterApply(before, applied(before, CLOSED_TAB), config).pending).toEqual([BILLING, QUALIFICATION, RETENTION, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, ACTIVATION, REFUND]);
    });

    it('refuses to run before strict app-instance or any of the recording chain, after the refund follow-up, twice, or with another file', () => {
        for (const missing of [APP_INSTANCE, AT_CAP_FIRST_COMPLETION, AT_CAP_LEASE, TAKE_CROSSES_EXPIRY, FALLBACK]) {
            const installed = productionInstalled(); installed.delete(missing);
            expect(() => assertBeforeApply(ledger(installed), config)).toThrow();
        }
        expect(() => assertBeforeApply(ledger(productionInstalled(), { refundApplied: true }), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(applied(ledger(productionInstalled()), CLOSED_TAB), config)).toThrow();
        for (const other of [APP_INSTANCE, AT_CAP_FIRST_COMPLETION, ACTIVATION, BILLING, QUALIFICATION, RETENTION]) {
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${CLOSED_TAB_FILE}\n • ${fileOf(other)}`, config)).toThrow(/target-only/);
        }
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${CLOSED_TAB_FILE}\n • ${REFUND}_stripe_refund_followups.sql`, config)).toThrow();
        expect(() => assertExactDryRun('Would push these migrations:\n • 20261208010001_closed_tab_take_checkpoint_j5c.sql', config)).toThrow();
    });

    it('only the later canary observer, the J6 handoff and the #2223 fence lock require it; another apply cannot pull it in', () => {
        for (const target of SELECTABLE_MIGRATION_TARGETS.filter(row => row.version !== CLOSED_TAB)) {
            const other = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(other.requiredAppliedVersions.includes(CLOSED_TAB)).toBe([CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, TRIAL_RETRY_SAVE, PAID_DELETION, REFUND, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT].includes(target.version));
            expect(other.excludedMigrations.filter(row => row.version === CLOSED_TAB && row.mustRemainPending === true)).toEqual([]);
        }
    });
});

describe('closed-tab checkpoint migration in the apply workflow', () => {
    const workflow = yaml.load(readFileSync(resolve(process.cwd(), '.github/workflows/apply-exact-allowlisted-migration.yml'), 'utf8'));
    const job = workflow.jobs['apply-one-allowlisted-migration'];
    const index = predicate => job.steps.findIndex(predicate);
    const step = id => job.steps.find(entry => entry.id === id);

    it('offers the target, injects the C1 password, and resolves the verified pooler for it', () => {
        const trigger = workflow.on ?? workflow[true];
        expect(trigger.workflow_dispatch.inputs.target_version.options).toContain(CLOSED_TAB);
        const password = job.steps.find(entry => entry.name === 'Require existing C1 database password before linked CLI setup');
        expect(password.if).toContain(`inputs.target_version == '${CLOSED_TAB}'`);
        const pooler = job.steps.find(entry => entry.name === 'Prove verification path reachable and TLS-encrypted BEFORE the irreversible apply');
        expect(pooler.if).toContain(`steps.contract.outputs.target_version == '${CLOSED_TAB}'`);
    });

    it('takes the read-only before receipt, Supabase Cron included, after the pooler and ahead of the irreversible apply', () => {
        const at = index(entry => typeof entry.run === 'string' && entry.run.includes('closed-tab-take-checkpoint-migration-postflight.mjs before'));
        const before = job.steps[at];
        expect(before.if).toBe(`\${{ steps.contract.outputs.target_version == '${CLOSED_TAB}' }}`);
        expect(before.run).toContain(`node scripts/closed-tab-take-checkpoint-migration-postflight.mjs before '${CLOSED_TAB}' "$RUNNER_TEMP/closed-tab-checkpoint-before.json"`);
        expect(before.run).toContain('[ -f "$RUNNER_TEMP/pooler.env" ]');
        expect(before.run).toContain('unset DB_URL');
        expect(before.name).toContain('Supabase Cron');
        // Not `always()`: a failed earlier gate stops it, and its own failure stops the apply.
        expect(before.if).not.toContain('always()');
        expect(at).toBeGreaterThan(index(entry => entry.name === 'Prove verification path reachable and TLS-encrypted BEFORE the irreversible apply'));
        expect(at).toBeLessThan(index(entry => entry.id === 'apply'));
        expect(at).toBeLessThan(index(entry => entry.name === 'Revalidate main IMMEDIATELY before the irreversible apply'));
    });

    it('runs its own catalog postflight and the T2 release ledger check only for it, after apply, against the same receipt', () => {
        const postflight = step(`postflight_${CLOSED_TAB}`);
        expect(postflight.if).toBe(`\${{ always() && steps.apply.outcome == 'success' && steps.contract.outputs.target_version == '${CLOSED_TAB}' }}`);
        expect(postflight.run).toContain(`node scripts/closed-tab-take-checkpoint-migration-postflight.mjs after '${CLOSED_TAB}' "$RUNNER_TEMP/closed-tab-checkpoint-before.json"`);
        expect(postflight.run).toContain('node scripts/t2-migration-postflight.mjs verify closed-tab-checkpoint-release');
        expect(postflight.run).toContain('[ -f "$RUNNER_TEMP/pooler.env" ]');
        expect(postflight.run).toContain('unset DB_URL');
        expect(postflight.run.indexOf('postflight.mjs after')).toBeLessThan(postflight.run.indexOf('t2-migration-postflight.mjs verify'));
        expect(index(entry => entry.id === `postflight_${CLOSED_TAB}`)).toBeGreaterThan(index(entry => entry.id === 'apply'));
        const terminal = job.steps.find(entry => entry.name === 'Require unambiguous exact-operation success');
        expect(terminal.run).toContain(`"postflight_${CLOSED_TAB}=\${{ steps.postflight_${CLOSED_TAB}.outcome }}"`);
    });

    it('cannot finish green unless its own postflight succeeded', () => {
        expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${CLOSED_TAB}`, targetFile: '20261208010000_closed_tab_take_checkpoint_j5c' });
        const terminal = postflights => assertTerminalOutcome({ apply: 'success', verify: 'success', lint: 'success',
            targetFile: '20261208010000_closed_tab_take_checkpoint_j5c', postflights });
        const others = Object.fromEntries(TARGET_POSTFLIGHT_GATES.filter(gate => gate.id !== `postflight_${CLOSED_TAB}`).map(gate => [gate.id, 'skipped']));
        expect(() => terminal({})).toThrow();
        expect(() => terminal({ ...others, [`postflight_${CLOSED_TAB}`]: 'skipped' })).toThrow();
        expect(() => terminal({ ...others, [`postflight_${CLOSED_TAB}`]: 'failure' })).toThrow();
        expect(() => terminal({ ...others, [`postflight_${APP_INSTANCE}`]: 'success', [`postflight_${CLOSED_TAB}`]: 'skipped' })).toThrow();
        expect(terminal({ ...others, [`postflight_${CLOSED_TAB}`]: 'success' }).terminal).toBe('success');
    });
});

describe('closed-tab checkpoint postflight script', () => {
    const script = readFileSync(resolve(process.cwd(), 'scripts/closed-tab-take-checkpoint-migration-postflight.mjs'), 'utf8');

    it('reads only, through psql with a read-only transaction and a pinned search_path, and invokes no checkpoint, settle or expiry RPC', () => {
        expect(script).toContain("PGOPTIONS: '-c default_transaction_read_only=on -c search_path=pg_catalog'");
        expect(script).toContain("execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query]");
        expect(script.match(/execFileSync\(/g)).toHaveLength(1);
        for (const rpc of ['checkpoint_session', 'settle_closed_tab_takes', 'expire_take_checkpoints_j5c', 'complete_session', 'cron.schedule']) {
            expect(script).not.toContain(rpc);
        }
    });

    it('writes its before receipt once, owner-only, and pins it to the source and endpoint', () => {
        expect(script).toContain("{ flag: 'wx', mode: 0o600 }");
        expect(script).toContain("['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER']");
        expect(script).toContain('process.env.DB_URL || process.env.PGSERVICE || process.env.PGHOSTADDR');
        expect(script).toContain('prior?.endpointSha256 !== endpointSha256');
        expect(script).toContain('prior?.targetSha256 !== contract.targetSha256');
        expect(script).toContain('migration/release remains held');
    });

    it('is bound to an executed SQL contract over the exact migration bytes', () => {
        expect(sqlContract(`backend/supabase/migrations/${CLOSED_TAB_FILE}`)).toMatchObject({
            consumer: 'tests/db/closedTabCheckpointPostflight.integration.test.ts',
            files: [`backend/supabase/migrations/${CLOSED_TAB_FILE}`],
        });
    });
});
