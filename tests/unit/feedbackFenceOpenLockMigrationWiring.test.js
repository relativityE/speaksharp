// @vitest-environment node
// J7.c (20261216190000): the feedback-fence open's Auth owner lock is wired into the one-target exact-apply gate and workflow
// exactly like J6, after it. Offline contract checks of the checked-in gate, workflow, postflight SQL and source bytes; no database.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
    FEEDBACK_FENCE_OPEN_LOCK_MIGRATION,
    assertAfterApply,
    assertBeforeApply,
    assertExactDryRun,
    EXACT_MIGRATION_ALLOWLIST,
    resolveExactMigrationConfig,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';

const LOCK = '20261216190000';
const LOCK_FILE = '20261216190000_feedback_fence_open_owner_lock.sql';
const J6 = '20261215170000';
// The J7.c recovery sits right after the lock and requires it (and everything it requires).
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
const FENCE = '20261114100000';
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

const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: LOCK });
// Production after J6 (16 Dec: ledger 151, J6 installed, billing 129 applied);
// the privacy pair and the refund follow-up are accepted either way and left as they are.
const productionInstalled = () => new Set([...config.requiredAppliedVersions, ACTIVATION, BILLING]);
const ledger = (installed, { refundApplied = false } = {}) => [matched, '20260812002000 | 20260812002000 |',
    ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REFUND).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
    refundApplied ? `${REFUND} | ${REFUND} |` : `${REFUND} | |`,
].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
const applied = (text, version) => text.replace(`${version} |  |`, `${version} | ${version} |`);
const fileOf = version => EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;

describe('J7.c fence-open lock migration in the exact allowlist', () => {
    it('pins the checked-in bytes, sits directly after J6 and before trial activation, and needs no --include-all', () => {
        const bytes = readFileSync(`backend/supabase/migrations/${LOCK_FILE}`);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(FEEDBACK_FENCE_OPEN_LOCK_MIGRATION.sha256);
        const order = EXACT_MIGRATION_ALLOWLIST.map(row => row.version);
        expect(order.indexOf(LOCK)).toBe(order.indexOf(J6) + 1);
        expect(order.indexOf(ACTIVATION)).toBeGreaterThan(order.indexOf(LOCK));
        expect(config).toMatchObject({ targetVersion: LOCK, targetFile: LOCK_FILE, classification: 'staged', requiresIncludeAll: false });
    });

    it('requires the #1811 fence, J6 and everything J6 requires, not billing/privacy or activation', () => {
        expect(config.requiredAppliedVersions).toEqual(expect.arrayContaining([FENCE, APP_INSTANCE, CLOSED_TAB, AT_CAP_FIRST_COMPLETION, CANARY_OBSERVER, J6]));
        expect(config.requiredAppliedVersions.at(-1)).toBe(J6);
        for (const free of [BILLING, QUALIFICATION, RETENTION, ACTIVATION]) expect(config.requiredAppliedVersions).not.toContain(free);
    });

    it('accepts the Production state, pushes only its own file, and moves only its own row', () => {
        for (const extra of [[], [QUALIFICATION], [QUALIFICATION, RETENTION]]) {
            const before = ledger(new Set([...productionInstalled(), ...extra]));
            const left = [QUALIFICATION, RETENTION].filter(version => !extra.includes(version));
            expect(assertBeforeApply(before, config).pending).toEqual([...left, LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
            const after = applied(before, LOCK);
            expect(assertAfterApply(before, after, config)).toEqual({ pending: [...left, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND], appliedDelta: `${LOCK}:pending->applied` });
            expect(() => assertAfterApply(before, before, config)).toThrow();
        }
        expect(assertExactDryRun(`Would push these migrations:\n • ${LOCK_FILE}`, config)).toEqual({ files: [LOCK_FILE] });
    });

    it('refuses to run before the fence, J6 or what J6 requires, after the refund follow-up, twice, or with another file', () => {
        for (const missing of [FENCE, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6]) {
            const installed = productionInstalled(); installed.delete(missing);
            expect(() => assertBeforeApply(ledger(installed), config)).toThrow();
        }
        expect(() => assertBeforeApply(ledger(productionInstalled(), { refundApplied: true }), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(applied(ledger(productionInstalled()), LOCK), config)).toThrow();
        for (const other of [J6, FENCE, ACTIVATION, QUALIFICATION]) {
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${LOCK_FILE}\n • ${fileOf(other)}`, config)).toThrow(/target-only/);
        }
        expect(() => assertExactDryRun('Would push these migrations:\n • 20261216190001_feedback_fence_open_owner_lock.sql', config)).toThrow();
    });

    it('no other target requires it, and none holds it pending', () => {
        for (const target of EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== LOCK && row.version !== RECOVERY && row.version !== REPIN && row.version !== TYPED && row.version !== CANARY_REFRESH && row.version !== J1E_RECOVERY && row.version !== REFUSED_SAVE && row.version !== NEVER_BILLED && row.version !== DELETION_ADMISSION && row.version !== PAID_DELETION && row.version !== REFUND && row.version !== GRANTS && row.version !== FINISHED_ZERO && row.version !== CHARGE_ONCE && row.version !== ONE_PACE && row.version !== REMOVE_TRANSCRIPT)) {
            const other = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(other.requiredAppliedVersions.includes(LOCK)).toBe(target.version === TRIAL_RETRY_SAVE);
            expect(other.excludedMigrations.filter(row => row.version === LOCK && row.mustRemainPending === true)).toEqual([]);
        }
    });

    it('changes only open_rwt_feedback_fence_v1: one CREATE OR REPLACE, the owner lock before the insert, no grant change', () => {
        const src = readFileSync(`backend/supabase/migrations/${LOCK_FILE}`, 'utf8').replace(/^--.*$/gm, '');
        expect(src.match(/CREATE (OR REPLACE )?FUNCTION/g)).toEqual(['CREATE OR REPLACE FUNCTION']);
        expect(src).toContain('FUNCTION public.open_rwt_feedback_fence_v1(p_owner uuid, p_binding jsonb, p_case text, p_key_cap integer)');
        expect(src).not.toMatch(/\b(GRANT|REVOKE|ALTER|DROP|DELETE|UPDATE)\b/);
        expect(src.indexOf('FOR KEY SHARE OF u')).toBeGreaterThan(0);
        expect(src.indexOf('FOR KEY SHARE OF u')).toBeLessThan(src.indexOf('INSERT INTO public.rwt_feedback_fences'));
        // Everything but the owner check is byte-identical to the #1811 definition.
        const original = readFileSync(`backend/supabase/migrations/${fileOf(FENCE)}`, 'utf8');
        const fn = text => text.slice(text.indexOf('FUNCTION public.open_rwt_feedback_fence_v1'), text.indexOf('END $$;', text.indexOf('FUNCTION public.open_rwt_feedback_fence_v1')));
        const strip = text => fn(text).replace(/\n {2}(PERFORM 1 FROM auth\.users[^\n]*\n {2}IF NOT FOUND THEN|IF NOT EXISTS \(SELECT 1 FROM auth\.users[^\n]*\) THEN)\n/, '\n  <owner check>\n');
        expect(strip(src)).toBe(strip(original));
        expect(strip(src)).toContain('<owner check>');
    });
});

describe('J7.c fence-open lock migration in the apply workflow', () => {
    const text = readFileSync(workflowPath, 'utf8');
    const workflow = yaml.load(text);
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? []);

    it('offers the target and gives it the C1 password and the verified pooler', () => {
        expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(LOCK);
        const password = steps.find(step => step.name === 'Require existing C1 database password before linked CLI setup');
        expect(password.if).toContain(`inputs.target_version == '${LOCK}'`);
        expect(steps.filter(step => typeof step.if === 'string' && step.if.includes(`steps.contract.outputs.target_version == '${LOCK}'`)
            && step.if.includes('contains(steps.contract.outputs.target_file')).length).toBe(1);
    });

    it('runs its own read-only catalog postflight only for itself, after apply, and the terminal step requires it', () => {
        const post = steps.find(step => step.id === `postflight_${LOCK}`);
        expect(post.if).toBe(`\${{ always() && steps.apply.outcome == 'success' && steps.contract.outputs.target_version == '${LOCK}' }}`);
        expect(post.run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/feedback-fence-open-lock-db-postflight.sql');
        expect(post.run).not.toMatch(/_rwt_feedback_fence_v1\(/);
        const terminal = steps.find(step => step.id === 'terminal');
        expect(terminal.run).toContain(`"postflight_${LOCK}=\${{ steps.postflight_${LOCK}.outcome }}"`);
        expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${LOCK}`, targetFile: LOCK_FILE.replace(/\.sql$/, '') });
    });

    it('runs its exact #1811 preflight only for itself, before the main revalidation and the apply', () => {
        const names = steps.map(step => step.name);
        const pre = steps.find(step => (step.run ?? '').includes('scripts/feedback-fence-open-lock-db-preflight.sql'));
        expect(pre.if).toBe(`\${{ steps.contract.outputs.target_version == '${LOCK}' }}`);
        expect(pre.run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/feedback-fence-open-lock-db-preflight.sql');
        const at = steps.indexOf(pre);
        expect(at).toBeLessThan(names.indexOf('Revalidate main IMMEDIATELY before the irreversible apply'));
        expect(at).toBeLessThan(steps.findIndex(step => step.id === 'apply'));
    });

    // md5(prosrc) is the exact text between the function's dollar quotes in the migration that defines it.
    const body = file => {
        const src = readFileSync(`backend/supabase/migrations/${file}`, 'utf8');
        const start = src.indexOf('$$', src.indexOf('FUNCTION public.open_rwt_feedback_fence_v1(')) + 2;
        return src.slice(start, src.indexOf('$$', start));
    };
    for (const [phase, file] of [['preflight', '20261114100000_rwt_feedback_fence_1811.sql'], ['postflight', LOCK_FILE]]) {
        it(`the ${phase} SQL is read-only, invokes no fence RPC, pins the exact ${file} body and service-role-only EXECUTE`, () => {
            const sql = readFileSync(`scripts/feedback-fence-open-lock-db-${phase}.sql`, 'utf8');
            expect(sql).toMatch(/^begin read only;$/m);
            expect(sql).not.toMatch(/\b(insert|update|delete|truncate|alter|create|drop|grant|revoke)\b(?![^']*')/i);
            expect(sql).not.toMatch(/public\.(open|close|clean|verify|list_unresolved)_rwt_feedback_fences?_v1\(\s*'/);
            expect(sql).toContain(`md5(prosrc) = '${createHash('md5').update(body(file)).digest('hex')}'`);
            for (const needle of ["to_regprocedure('public.open_rwt_feedback_fence_v1(uuid,jsonb,text,integer)')",
                "has_function_privilege('service_role', open_fn, 'EXECUTE')", "array['anon', 'authenticated']", 'a.grantee = 0']) {
                expect(sql).toContain(needle);
            }
        });
    }
});
