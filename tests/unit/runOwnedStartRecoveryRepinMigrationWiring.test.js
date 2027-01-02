// @vitest-environment node
// The one J7.c recovery-pin repair (20261217140000) is wired into the one-target exact-apply gate and workflow exactly like the
// J7.c recovery, directly after it. Offline contract checks of the checked-in gate, workflow, postflight SQL and source bytes;
// no database. Apply and postflight install and verify only: nothing calls the repair, registers a pin or recovers.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
    RUN_OWNED_START_RECOVERY_REPIN_MIGRATION,
    assertAfterApply,
    assertBeforeApply,
    assertExactDryRun,
    EXACT_MIGRATION_ALLOWLIST,
    resolveExactMigrationConfig,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';

const REPIN = '20261217140000';
const REPIN_FILE = '20261217140000_repin_run_owned_start_recovery_j7c.sql';
// Its lint forward fix (20261217180000) sits right after it and requires it; it is proven in runOwnedStartRecoveryRepinTypedMigrationWiring.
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
const RECOVERY = '20261217013000';
const LOCK = '20261216190000';
const J6 = '20261215170000';
const FENCE = '20261114100000';
const ABANDONMENT = '20261112133000';
const JOURNAL_CLEANUP = '20261119200000';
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

const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: REPIN });
// Production after the J7.c recovery (17 Dec: the recovery applied, billing 129 applied); the privacy pair and the refund
// follow-up are accepted either way and left as they are.
const productionInstalled = () => new Set([...config.requiredAppliedVersions, ACTIVATION, BILLING]);
const ledger = (installed, { refundApplied = false } = {}) => [matched, '20260812002000 | 20260812002000 |',
    ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REFUND).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
    refundApplied ? `${REFUND} | ${REFUND} |` : `${REFUND} | |`,
].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
const applied = (text, version) => text.replace(`${version} |  |`, `${version} | ${version} |`);
const fileOf = version => EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;

describe('J7.c recovery-pin repair migration in the exact allowlist', () => {
    it('pins the checked-in bytes, sits directly after the recovery and before trial activation, and needs no --include-all', () => {
        const bytes = readFileSync(`backend/supabase/migrations/${REPIN_FILE}`);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(RUN_OWNED_START_RECOVERY_REPIN_MIGRATION.sha256);
        const order = EXACT_MIGRATION_ALLOWLIST.map(row => row.version);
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
        expect(config).toMatchObject({ targetVersion: REPIN, targetFile: REPIN_FILE, classification: 'staged', requiresIncludeAll: false });
    });

    it('requires the recovery and everything it requires, not billing/privacy or activation', () => {
        expect(config.requiredAppliedVersions).toEqual(expect.arrayContaining([FENCE, ABANDONMENT, JOURNAL_CLEANUP, J6, LOCK, RECOVERY]));
        expect(config.requiredAppliedVersions.at(-1)).toBe(RECOVERY);
        for (const free of [BILLING, QUALIFICATION, RETENTION, ACTIVATION]) expect(config.requiredAppliedVersions).not.toContain(free);
    });

    it('accepts the Production state, pushes only its own file, and moves only its own row', () => {
        for (const extra of [[], [QUALIFICATION], [QUALIFICATION, RETENTION]]) {
            const before = ledger(new Set([...productionInstalled(), ...extra]));
            const left = [QUALIFICATION, RETENTION].filter(version => !extra.includes(version));
            expect(assertBeforeApply(before, config).pending).toEqual([...left, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
            const after = applied(before, REPIN);
            expect(assertAfterApply(before, after, config)).toEqual({ pending: [...left, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND], appliedDelta: `${REPIN}:pending->applied` });
            expect(() => assertAfterApply(before, before, config)).toThrow();
        }
        expect(assertExactDryRun(`Would push these migrations:\n • ${REPIN_FILE}`, config)).toEqual({ files: [REPIN_FILE] });
    });

    it('refuses to run before the recovery or what it requires, after the refund follow-up, twice, or with another file', () => {
        for (const missing of [RECOVERY, LOCK, J6, FENCE, ABANDONMENT, JOURNAL_CLEANUP]) {
            const installed = productionInstalled(); installed.delete(missing);
            expect(() => assertBeforeApply(ledger(installed), config)).toThrow();
        }
        expect(() => assertBeforeApply(ledger(productionInstalled(), { refundApplied: true }), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(applied(ledger(productionInstalled()), REPIN), config)).toThrow();
        for (const other of [RECOVERY, LOCK, ACTIVATION, QUALIFICATION]) {
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${REPIN_FILE}\n • ${fileOf(other)}`, config)).toThrow(/target-only/);
        }
        expect(() => assertExactDryRun('Would push these migrations:\n • 20261217140001_repin_run_owned_start_recovery_j7c.sql', config)).toThrow();
    });

    it('no other target but its own lint fix requires it, and none holds it pending', () => {
        for (const target of EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REPIN && row.version !== TYPED && row.version !== CANARY_REFRESH && row.version !== J1E_RECOVERY && row.version !== REFUSED_SAVE && row.version !== NEVER_BILLED && row.version !== DELETION_ADMISSION && row.version !== PAID_DELETION && row.version !== REFUND && row.version !== GRANTS && row.version !== FINISHED_ZERO && row.version !== CHARGE_ONCE && row.version !== ONE_PACE && row.version !== REMOVE_TRANSCRIPT)) {
            const other = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(other.requiredAppliedVersions.includes(REPIN)).toBe(target.version === TRIAL_RETRY_SAVE);
            expect(other.excludedMigrations.filter(row => row.version === REPIN && row.mustRemainPending === true)).toEqual([]);
        }
    });

    it('adds exactly one service-role-only function fixed to the J7.c target that derives the pin itself; no table, row, trigger or product object', () => {
        const src = readFileSync(`backend/supabase/migrations/${REPIN_FILE}`, 'utf8').replace(/^--.*$/gm, '');
        expect(src.match(/CREATE (OR REPLACE )?FUNCTION public\.\w+/g)).toEqual([`CREATE FUNCTION public.${FUNCTION}`]);
        expect(src).not.toMatch(/CREATE OR REPLACE|CREATE TABLE|CREATE TRIGGER|ALTER |DROP |INSERT INTO|DELETE FROM/);
        expect(src.match(/UPDATE public\.\w+/g)).toEqual(['UPDATE public.run_owned_start_recovery_targets']);
        expect(src).toContain("target CONSTANT text := '2026-12-16-run-49809044924/J7.c';");
        expect(src).toContain("window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00';");
        expect(src).toContain("window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00';");
        expect(src).not.toMatch(/[0-9a-f]{64}/); // no pin or digest is ever in source
        // The corrected pin is derived, never an input; it is derived only after both identifications agree, and only a success
        // returns it.
        const body = src.slice(src.indexOf('CREATE FUNCTION'), src.indexOf('END $$;', src.indexOf('CREATE FUNCTION')));
        expect(body).not.toMatch(/p_to\b/);
        expect(body.indexOf('d := encode(sha256(')).toBeGreaterThan(body.indexOf("'claim_outside_window'"));
        expect(body.indexOf("'claim_owner_mismatch'")).toBeLessThan(body.indexOf('d := encode(sha256('));
        expect(body.match(/'pin', d/g)).toHaveLength(1);
        expect(body.indexOf("'pin', d")).toBeGreaterThan(body.indexOf('UPDATE public.run_owned_start_recovery_targets'));
        // Every refusal carries a fixed reason and at most a count: never the account, the claim or a digest.
        const refusals = [...body.matchAll(/jsonb_build_object\('repinned', false[^;]*;/g)].map((m) => m[0]);
        expect(refusals.length).toBe(15);
        expect(body.indexOf("'already_repaired'")).toBeLessThan(body.indexOf('UPDATE public.run_owned_start_recovery_targets'));
        for (const r of refusals) expect(r).toMatch(/^jsonb_build_object\('repinned', false, 'reason', '[a-z_]+'(, 'count', n)?\);$/);
        expect(src).toMatch(new RegExp(`FUNCTION public\\.${FUNCTION}\\(p_from text\\)\\s*RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''`));
        expect(src).toMatch(/REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon, authenticated, service_role;\s*GRANT EXECUTE ON FUNCTION[\s\S]*TO service_role;/);
    });
});

describe('J7.c recovery-pin repair migration in the apply workflow', () => {
    const workflow = yaml.load(readFileSync(workflowPath, 'utf8'));
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? []);

    it('offers the target and gives it the C1 password and the verified pooler', () => {
        expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(REPIN);
        const password = steps.find(step => step.name === 'Require existing C1 database password before linked CLI setup');
        expect(password.if).toContain(`inputs.target_version == '${REPIN}'`);
        expect(steps.filter(step => typeof step.if === 'string' && step.if.includes(`steps.contract.outputs.target_version == '${REPIN}'`)
            && step.if.includes('contains(steps.contract.outputs.target_file')).length).toBe(1);
    });

    it('runs its own read-only catalog postflight only for itself, after apply; the terminal step requires it; nothing is invoked', () => {
        const post = steps.find(step => step.id === `postflight_${REPIN}`);
        expect(post.if).toBe(`\${{ always() && steps.apply.outcome == 'success' && steps.contract.outputs.target_version == '${REPIN}' }}`);
        expect(post.run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/run-owned-start-recovery-repin-db-postflight.sql');
        const terminal = steps.find(step => step.id === 'terminal');
        expect(terminal.run).toContain(`"postflight_${REPIN}=\${{ steps.postflight_${REPIN}.outcome }}"`);
        expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${REPIN}`, targetFile: REPIN_FILE.replace(/\.sql$/, '') });
        expect(steps.some(step => (step.run ?? '').includes(FUNCTION))).toBe(false);
    });

    it('the postflight SQL is read-only, calls no repair, and pins the exact body, service-role-only EXECUTE and a pinned unrecovered target', () => {
        const src = readFileSync(`backend/supabase/migrations/${REPIN_FILE}`, 'utf8');
        const start = src.indexOf('$$', src.indexOf(`FUNCTION public.${FUNCTION}(`)) + 2;
        const body = src.slice(start, src.indexOf('$$', start));
        const sql = readFileSync('scripts/run-owned-start-recovery-repin-db-postflight.sql', 'utf8');
        expect(sql).toMatch(/^begin read only;$/m);
        expect(sql).not.toMatch(/\b(insert|update|delete|truncate|alter|create|drop|grant|revoke)\b(?![^']*')/i);
        expect(sql).not.toMatch(new RegExp(`public\\.${FUNCTION}\\(\\s*'`));
        expect(sql).toContain(`md5(prosrc) = '${createHash('md5').update(body).digest('hex')}'`);
        for (const needle of ["has_function_privilege('service_role', repin_fn, 'EXECUTE')", "array['anon', 'authenticated']", 'a.grantee = 0',
            "'2026-12-16-run-49809044924/J7.c'", 't.owner_digest is not null', 't.completed_at is null', 't.recovered_user_id is null']) {
            expect(sql).toContain(needle);
        }
    });
});
