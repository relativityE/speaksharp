// @vitest-environment node
// The J7.c repair's lint forward fix (20261217180000) is wired into the one-target exact-apply gate and workflow exactly like
// the repair (20261217140000), directly after it. Offline contract checks of the checked-in gate, workflow, postflight SQL and
// source bytes; no database (the PGlite behaviour proof is tests/db/run-owned-start-recovery-repin-typed-j7c.integration.test.ts
// and the plpgsql_check RED/GREEN is scripts/run-repin-j7c-lint-proof.sh). Apply and postflight install and verify only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
    RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION,
    assertAfterApply,
    assertBeforeApply,
    assertExactDryRun,
    SELECTABLE_MIGRATION_TARGETS, EXACT_MIGRATION_ALLOWLIST,
    resolveExactMigrationConfig,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';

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
const TYPED_FILE = '20261217180000_repin_j7c_typed_window_constants.sql';
const REPIN = '20261217140000';
const REPIN_FILE = '20261217140000_repin_run_owned_start_recovery_j7c.sql';
const RECOVERY = '20261217013000';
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
const FUNCTION = 'repin_run_owned_start_recovery_j7c_v1';
const REPAIR_BODY_MD5 = '26a6df635370e4040ca10d2332f3ffc9';

const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: TYPED });
// Production after the repair (17 Dec, run 50096057025: 20261217140000 applied; its pre-apply pending set was exactly
// 20261112130000 and the repair), so today only the refund follow-up stays pending beside this target.
const productionInstalled = () => new Set([...config.requiredAppliedVersions, ACTIVATION, BILLING, QUALIFICATION, RETENTION]);
const ledger = (installed, { refundApplied = false } = {}) => [matched, '20260812002000 | 20260812002000 |',
    ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REFUND).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
    refundApplied ? `${REFUND} | ${REFUND} |` : `${REFUND} | |`,
].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
const applied = (text, version) => text.replace(`${version} |  |`, `${version} | ${version} |`);
/** What PostgreSQL stores as prosrc: the text between the function's AS $$ and its closing $$. */
const bodyOf = (file) => { const s = readFileSync(`backend/supabase/migrations/${file}`, 'utf8'); return s.slice(s.indexOf('AS $$') + 5, s.lastIndexOf('END $$;') + 4); };
const md5 = (s) => createHash('md5').update(s).digest('hex');

describe('J7.c repair lint forward fix in the exact allowlist', () => {
    it('pins the checked-in bytes, sits directly after the repair and before trial activation, and needs no --include-all', () => {
        const bytes = readFileSync(`backend/supabase/migrations/${TYPED_FILE}`);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION.sha256);
        const order = EXACT_MIGRATION_ALLOWLIST.map(row => row.version);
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
        expect(config).toMatchObject({ targetVersion: TYPED, targetFile: TYPED_FILE, classification: 'staged', requiresIncludeAll: false });
    });

    it('requires the repair and everything it requires, not billing/privacy or activation', () => {
        expect(config.requiredAppliedVersions.at(-1)).toBe(REPIN);
        expect(config.requiredAppliedVersions).toContain(RECOVERY);
        for (const free of [BILLING, QUALIFICATION, RETENTION, ACTIVATION]) expect(config.requiredAppliedVersions).not.toContain(free);
    });

    it('accepts the exact live Production pending set, pushes only its own file, and moves only its own row', () => {
        const before = ledger(productionInstalled());
        expect(assertBeforeApply(before, config).pending).toEqual([TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
        expect(assertAfterApply(before, applied(before, TYPED), config)).toEqual({ pending: [CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND], appliedDelta: `${TYPED}:pending->applied` });
        expect(() => assertAfterApply(before, before, config)).toThrow();
        expect(assertExactDryRun(`Would push these migrations:\n • ${TYPED_FILE}`, config)).toEqual({ files: [TYPED_FILE] });
    });

    it('refuses to run before the repair, after the refund follow-up, twice, or with another file', () => {
        const installed = productionInstalled(); installed.delete(REPIN);
        expect(() => assertBeforeApply(ledger(installed), config)).toThrow();
        expect(() => assertBeforeApply(ledger(productionInstalled(), { refundApplied: true }), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(applied(ledger(productionInstalled()), TYPED), config)).toThrow();
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${TYPED_FILE}\n • ${REPIN_FILE}`, config)).toThrow(/target-only/);
    });

    it('only the observer refresh requires it, and none holds it pending', () => {
        for (const target of SELECTABLE_MIGRATION_TARGETS.filter(row => row.version !== TYPED)) {
            const other = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(other.requiredAppliedVersions.includes(TYPED)).toBe([CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, TRIAL_RETRY_SAVE, PAID_DELETION, REFUND, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT].includes(target.version));
            expect(other.excludedMigrations.filter(row => row.version === TYPED && row.mustRemainPending === true)).toEqual([]);
        }
    });

    it('replaces only the one function, byte-identical to the reviewed body except ::timestamptz on its two window literals', () => {
        const src = readFileSync(`backend/supabase/migrations/${TYPED_FILE}`, 'utf8').replace(/^--.*$/gm, '');
        expect(src.match(/CREATE (OR REPLACE )?FUNCTION public\.\w+/g)).toEqual([`CREATE OR REPLACE FUNCTION public.${FUNCTION}`]);
        expect(src).not.toMatch(/CREATE TABLE|CREATE TRIGGER|ALTER |DROP |INSERT INTO|DELETE FROM/);
        expect(md5(bodyOf(REPIN_FILE))).toBe(REPAIR_BODY_MD5);
        expect(bodyOf(TYPED_FILE)).toBe(bodyOf(REPIN_FILE)
            .replace("window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00';", "window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00'::timestamptz;")
            .replace("window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00';", "window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00'::timestamptz;"));
        expect(bodyOf(TYPED_FILE)).not.toBe(bodyOf(REPIN_FILE));
        // The guard runs before the replacement and accepts only the reviewed body.
        expect(src.indexOf(`md5(prosrc) = '${REPAIR_BODY_MD5}'`)).toBeGreaterThan(-1);
        expect(src.indexOf(`md5(prosrc) = '${REPAIR_BODY_MD5}'`)).toBeLessThan(src.indexOf('CREATE OR REPLACE FUNCTION'));
        expect(src).toMatch(new RegExp(`FUNCTION public\\.${FUNCTION}\\(p_from text\\)\\s*RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''`));
        expect(src).toMatch(/REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon, authenticated, service_role;\s*GRANT EXECUTE ON FUNCTION[\s\S]*TO service_role;/);
        expect(src).not.toMatch(/[0-9a-f]{64}/);
    });
});

describe('J7.c repair lint forward fix in the apply workflow', () => {
    const workflow = yaml.load(readFileSync(workflowPath, 'utf8'));
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? []);

    it('offers the target and gives it the C1 password and the verified pooler', () => {
        expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(TYPED);
        const password = steps.find(step => step.name === 'Require existing C1 database password before linked CLI setup');
        expect(password.if).toContain(`inputs.target_version == '${TYPED}'`);
        expect(steps.filter(step => typeof step.if === 'string' && step.if.includes(`steps.contract.outputs.target_version == '${TYPED}'`)
            && step.if.includes('contains(steps.contract.outputs.target_file')).length).toBe(1);
    });

    it('runs its own read-only postflight only for itself; the repair keeps its original one; the terminal step requires it', () => {
        const post = steps.find(step => step.id === `postflight_${TYPED}`);
        expect(post.if).toBe(`\${{ always() && steps.apply.outcome == 'success' && steps.contract.outputs.target_version == '${TYPED}' }}`);
        expect(post.run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/run-owned-start-recovery-repin-typed-db-postflight.sql');
        expect(steps.find(step => step.id === `postflight_${REPIN}`).run)
            .toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/run-owned-start-recovery-repin-db-postflight.sql');
        const terminal = steps.find(step => step.id === 'terminal');
        expect(terminal.run).toContain(`"postflight_${TYPED}=\${{ steps.postflight_${TYPED}.outcome }}"`);
        expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${TYPED}`, targetFile: TYPED_FILE.replace(/\.sql$/, '') });
        expect(steps.some(step => (step.run ?? '').includes(FUNCTION))).toBe(false);
    });

    it('the typed postflight is the original with only the body hash moved to the typed body; the original pins the repair', () => {
        const typed = readFileSync('scripts/run-owned-start-recovery-repin-typed-db-postflight.sql', 'utf8');
        const original = readFileSync('scripts/run-owned-start-recovery-repin-db-postflight.sql', 'utf8');
        expect(original).toContain(`md5(prosrc) = '${REPAIR_BODY_MD5}'`);
        expect(typed).toContain(`md5(prosrc) = '${md5(bodyOf(TYPED_FILE))}'`);
        expect(typed).toMatch(/^begin read only;$/m);
        const strip = (s) => s.split('\n').filter(line => !/^-- Read-only postflight for /.test(line)).join('\n')
            .replace(/md5\(prosrc\) = '[0-9a-f]{32}'/, 'md5(prosrc) = <body>').replace(/ typed/g, '');
        expect(strip(typed)).toBe(strip(original));
    });
});
