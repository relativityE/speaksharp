// @vitest-environment node
// J6 (20261215170000): the app-instance pagehide release and atomic same-tab handoff are wired into the one-target exact-apply
// gate and workflow. Offline contract checks of the checked-in gate, workflow, postflight SQL and source bytes; no database.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
    APP_INSTANCE_RELOAD_HANDOFF_MIGRATION,
    assertAfterApply,
    assertBeforeApply,
    assertExactDryRun,
    EXACT_MIGRATION_ALLOWLIST,
    resolveExactMigrationConfig,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';

const J6 = '20261215170000';
const J6_FILE = '20261215170000_app_instance_reload_grace_j6.sql';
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
const CLOSED_TAB = '20261208010000';
const CANARY_OBSERVER = '20261209023000';
const APP_INSTANCE = '20261203180000';
const AT_CAP_FIRST_COMPLETION = '20261207140000';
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
const workflowPath = '.github/workflows/apply-exact-allowlisted-migration.yml';

const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: J6 });
// Production as Sam read it on 2026-12-15 (all six migrations through the canary observer installed, billing 129 applied);
// the privacy pair and the refund follow-up are accepted either way and left as they are.
const productionInstalled = () => new Set([...config.requiredAppliedVersions, ACTIVATION, BILLING]);
const ledger = (installed, { refundApplied = false } = {}) => [matched, '20260812002000 | 20260812002000 |',
    ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REFUND).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
    refundApplied ? `${REFUND} | ${REFUND} |` : `${REFUND} | |`,
].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
const applied = (text, version) => text.replace(`${version} |  |`, `${version} | ${version} |`);
const fileOf = version => EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;

describe('J6 reload-handoff migration in the exact allowlist', () => {
    it('pins the checked-in bytes, sits after the canary observer and before trial activation, and needs no --include-all', () => {
        const bytes = readFileSync(`backend/supabase/migrations/${J6_FILE}`);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(APP_INSTANCE_RELOAD_HANDOFF_MIGRATION.sha256);
        const order = EXACT_MIGRATION_ALLOWLIST.map(row => row.version);
        expect(order.indexOf(J6)).toBe(order.indexOf(CANARY_OBSERVER) + 1);
        expect(order.indexOf(ACTIVATION)).toBeGreaterThan(order.indexOf(J6));
        expect(config).toMatchObject({ targetVersion: J6, targetFile: J6_FILE, classification: 'staged', requiresIncludeAll: false });
    });

    it('requires the one-instance fence, J5.c and the canary observer before it, not billing/privacy or activation', () => {
        expect(config.requiredAppliedVersions).toEqual(expect.arrayContaining([APP_INSTANCE, CLOSED_TAB, AT_CAP_FIRST_COMPLETION, CANARY_OBSERVER]));
        expect(config.requiredAppliedVersions.at(-1)).toBe(CANARY_OBSERVER);
        for (const free of [BILLING, QUALIFICATION, RETENTION, ACTIVATION]) {
            expect(config.requiredAppliedVersions).not.toContain(free);
        }
    });

    it('accepts the Production state, pushes only its own file, and moves only its own row', () => {
        for (const extra of [[], [QUALIFICATION], [QUALIFICATION, RETENTION]]) {
            const before = ledger(new Set([...productionInstalled(), ...extra]));
            const left = [QUALIFICATION, RETENTION].filter(version => !extra.includes(version));
            expect(assertBeforeApply(before, config).pending).toEqual([...left, J6, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
            const after = applied(before, J6);
            expect(assertAfterApply(before, after, config)).toEqual({ pending: [...left, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND], appliedDelta: `${J6}:pending->applied` });
            expect(() => assertAfterApply(before, before, config)).toThrow();
        }
        expect(assertExactDryRun(`Would push these migrations:\n • ${J6_FILE}`, config)).toEqual({ files: [J6_FILE] });
    });

    it('refuses to run before the one-instance fence, J5.c or the canary observer, after the refund follow-up, twice, or with another file', () => {
        for (const missing of [APP_INSTANCE, CLOSED_TAB, AT_CAP_FIRST_COMPLETION, CANARY_OBSERVER]) {
            const installed = productionInstalled(); installed.delete(missing);
            expect(() => assertBeforeApply(ledger(installed), config)).toThrow();
        }
        expect(() => assertBeforeApply(ledger(productionInstalled(), { refundApplied: true }), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(applied(ledger(productionInstalled()), J6), config)).toThrow();
        for (const other of [CLOSED_TAB, APP_INSTANCE, ACTIVATION, QUALIFICATION]) {
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${J6_FILE}\n • ${fileOf(other)}`, config)).toThrow(/target-only/);
        }
        expect(() => assertExactDryRun('Would push these migrations:\n • 20261215170001_app_instance_reload_grace_j6.sql', config)).toThrow();
    });

    it('no other target requires it except the J7.c fence-open lock after it, and none holds it pending', () => {
        for (const target of EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== J6 && row.version !== FENCE_OPEN_LOCK && row.version !== RECOVERY && row.version !== REPIN && row.version !== TYPED && row.version !== CANARY_REFRESH && row.version !== J1E_RECOVERY && row.version !== REFUSED_SAVE && row.version !== NEVER_BILLED && row.version !== DELETION_ADMISSION && row.version !== PAID_DELETION && row.version !== REFUND && row.version !== GRANTS && row.version !== FINISHED_ZERO && row.version !== CHARGE_ONCE && row.version !== ONE_PACE && row.version !== REMOVE_TRANSCRIPT)) {
            const other = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(other.requiredAppliedVersions.includes(J6)).toBe(target.version === TRIAL_RETRY_SAVE);
            expect(other.excludedMigrations.filter(row => row.version === J6 && row.mustRemainPending === true)).toEqual([]);
        }
    });
});

describe('J6 reload-handoff migration in the apply workflow', () => {
    const text = readFileSync(workflowPath, 'utf8');
    const workflow = yaml.load(text);
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? []);

    it('offers the target and gives it the C1 password and the verified pooler', () => {
        expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(J6);
        const password = steps.find(step => step.name === 'Require existing C1 database password before linked CLI setup');
        expect(password.if).toContain(`inputs.target_version == '${J6}'`);
        expect(steps.filter(step => typeof step.if === 'string' && step.if.includes(`steps.contract.outputs.target_version == '${J6}'`)
            && step.if.includes('contains(steps.contract.outputs.target_file')).length).toBe(1);
    });

    it('runs its own read-only catalog postflight only for itself, after apply, and the terminal step requires it', () => {
        const post = steps.find(step => step.id === `postflight_${J6}`);
        expect(post.if).toBe(`\${{ always() && steps.apply.outcome == 'success' && steps.contract.outputs.target_version == '${J6}' }}`);
        expect(post.run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/app-instance-reload-handoff-db-postflight.sql');
        expect(post.run).not.toMatch(/release_app_instance\(|handoff_app_instance\(/);
        const terminal = steps.find(step => step.id === 'terminal');
        expect(terminal.run).toContain(`"postflight_${J6}=\${{ steps.postflight_${J6}.outcome }}"`);
        expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${J6}`, targetFile: J6_FILE.replace(/\.sql$/, '') });
    });

    it('the postflight SQL is read-only and invokes no app-instance RPC', () => {
        const sql = readFileSync('scripts/app-instance-reload-handoff-db-postflight.sql', 'utf8');
        expect(sql).toMatch(/^begin read only;$/m);
        expect(sql).not.toMatch(/\b(insert|update|delete|truncate|alter|create|drop|grant|revoke)\b/i);
        expect(sql).not.toMatch(/public\.(open|renew|close|release|handoff|check)_app_instance\(\s*'/);
        for (const needle of ['released_instance_id', "to_regprocedure('public.release_app_instance(uuid)')",
            "to_regprocedure('public.handoff_app_instance(uuid,uuid)')",
            "to_regprocedure('public.renew_app_instance(uuid)')", "a.released_instance_id IS DISTINCT FROM a.instance_id"]) {
            expect(sql).toContain(needle);
        }
    });
});
