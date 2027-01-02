// @vitest-environment node
import {PGlite} from '@electric-sql/pglite';
import {C1_VERSIONS,c1Contract,c1CatalogQuery,assertC1Catalog,functionDefinitions} from '../../scripts/lib/c1MigrationPostflight.mjs';
import {bootstrapSql} from '../db/content-free-retention-evidence.realpg.mjs';
import {proveC1CatalogStages} from '../db/c1CatalogStages.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    assertAfterApply,
    parseMigrationList,
    assertBeforeApply,
    assertExactDryRun,
    assertNoNewLint,
    assertTerminalOutcome,
    EXACT_MIGRATION_ALLOWLIST,
    SELECTABLE_MIGRATION_TARGETS,
    expectedAuthorizationPhrase,
    HELD_FILE,
    ledgerAwareConfig,
    TARGET_FILE,
    TARGET_SHA256,
    prepareExactMigrationWorkspace,
    resolveExactMigrationConfig,
    validateExactMigrationAllowlist,
    verifyMigrationSourceIdentity,
    verifyExactMigrationWorkspace,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';
import yaml from 'js-yaml';
import { spawnSync } from 'node:child_process';

const matched = ' 20260810120000 | 20260810120000 | 2026-08-10 12:00:00';
const heldPending = ' 20260811143000 |                | 2026-08-11 14:30:00';
const targetPending = ' 20260812002000 |                | 2026-08-12 00:20:00';
const targetApplied = ' 20260812002000 | 20260812002000 | 2026-08-12 00:20:00';
const PRIOR_FILE = '20260810120000_prior.sql';
const TARGET_BYTES = '-- target\n';
const PRIOR_BYTES = '-- prior\n';

const t2Versions = ['20261018090000','20261018170000','20261019010000',
    '20261019055102','20261019202856','20261020230653'];
const c1Versions = ['20261024083000','20261025021046'];
describe('C1 ordered exact-operation enforcement', () => {
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const job = workflow.jobs['apply-one-allowlisted-migration'];
    const guardName = 'Require existing C1 database password before linked CLI setup';

    it('requires the existing C1 password after authorization and before setup or any Supabase invocation', () => {
        const index = job.steps.findIndex(step => step.name === guardName);
        expect(index).toBeGreaterThan(job.steps.findIndex(step => step.name === 'Validate exact main identity and authorization phrase'));
        expect(index).toBeLessThan(job.steps.findIndex(step => step.uses?.startsWith('supabase/setup-cli@')));
        expect(index).toBeLessThan(job.steps.findIndex(step => /\bsupabase\s/.test(step.run ?? '')));
        const guard = job.steps[index];
        expect(guard.if).toBe("${{ inputs.target_version == '20261024083000' || inputs.target_version == '20261025021046' || inputs.target_version == '20261110173548' || inputs.target_version == '20261112133000' || inputs.target_version == '20261114100000' || inputs.target_version == '20261114170000' || inputs.target_version == '20261117105700' || inputs.target_version == '20261119120000' || inputs.target_version == '20261119200000' || inputs.target_version == '20261027192550' || inputs.target_version == '20261126005433' || inputs.target_version == '20261127144500' || inputs.target_version == '20261127210000' || inputs.target_version == '20261129190000' || inputs.target_version == '20261129230000' || inputs.target_version == '20261128220000' || inputs.target_version == '20261129233000' || inputs.target_version == '20261204120000' || inputs.target_version == '20261205030000' || inputs.target_version == '20261205160000' || inputs.target_version == '20261207140000' || inputs.target_version == '20261203180000' || inputs.target_version == '20261208010000' || inputs.target_version == '20261209023000' || inputs.target_version == '20261215170000' || inputs.target_version == '20261216190000' || inputs.target_version == '20261217013000' || inputs.target_version == '20261217140000' || inputs.target_version == '20261217180000' || inputs.target_version == '20261219020000' || inputs.target_version == '20261219235500' || inputs.target_version == '20261222160000' || inputs.target_version == '20261223020000' || inputs.target_version == '20261224025117' || inputs.target_version == '20261224154000' || inputs.target_version == '20261224230000' || inputs.target_version == '20261225100000' || inputs.target_version == '20261225140000' || inputs.target_version == '20261227180000' || inputs.target_version == '20261227181000' || inputs.target_version == '20261227190000' || inputs.target_version == '20261229210000' || inputs.target_version == '20261231140000' || inputs.target_version == '20261231213500' || inputs.target_version == '20270102140000' || inputs.target_version == '20270102150000' || inputs.target_version == '20261112130000' }}");
        expect(guard['continue-on-error']).toBeUndefined();
        expect(guard.env).toBeUndefined();
        expect(job.env.SUPABASE_DB_PASSWORD).toBe('${{ secrets.SUPABASE_DB_PASSWORD }}');
        expect(guard.run).not.toMatch(/\b(?:supabase|curl|wget)\s|set\s+-x/);
    });

    it.each(['absent', 'empty', 'present'])('executes the YAML shell with %s synthetic injection before the downstream sentinel', state => {
        const guard = job.steps.find(step => step.name === guardName);
        expect(guard?.run).toEqual(expect.any(String));
        const syntheticPassword = 'synthetic-only-not-a-credential-guard-control';
        // Deliberately do not inherit real database credentials, tokens or user shell configuration.
        const env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
        if (state !== 'absent') env.SUPABASE_DB_PASSWORD = state === 'empty' ? '' : syntheticPassword;
        const child = spawnSync('bash', ['--noprofile', '--norc', '-c', `${guard.run}\nprintf 'DOWNSTREAM_SENTINEL\\n'`], {
            env, encoding: 'utf8', timeout: 5_000,
        });
        expect(child.error).toBeUndefined();
        expect(child.signal).toBeNull();
        const output = `${child.stdout}${child.stderr}`;
        expect(output).not.toContain(syntheticPassword);
        expect(child.status).toBe(state === 'present' ? 0 : 1);
        expect(output.includes('C1 existing database password injection present')).toBe(state === 'present');
        expect(output.includes('DOWNSTREAM_SENTINEL')).toBe(state === 'present');
        expect(output.includes('refusing credential setup')).toBe(state !== 'present');
    });

    it.each(c1Versions)('cannot finish %s using generic or another target postflight', version => {
        const targetFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;
        const outcomes = Object.fromEntries(TARGET_POSTFLIGHT_GATES.map(gate => [gate.id, 'skipped']));
        const base = { apply: 'success', verify: 'success', lint: 'success', targetFile };
        const key = `postflight_${version}`;
        for (const value of [undefined, '', 'skipped', 'failure', 'cancelled']) {
            expect(() => assertTerminalOutcome({ ...base, postflights: { ...outcomes, [key]: value } })).toThrow();
        }
        expect(assertTerminalOutcome({ ...base, postflights: { ...outcomes, [key]: 'success' } }).enforcedPostflights).toEqual([key]);
    });
    it('requires the C1 read-only preimage before apply and machine-enforced target checks after', () => {
        const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
        const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
        const before = steps.findIndex(step => step.run?.includes('node scripts/c1-migration-postflight.mjs before'));
        const apply = steps.findIndex(step => step.id === 'apply');
        const connectivity = steps.findIndex(step => step.id === 'connectivity_preflight');
        expect(connectivity).toBeLessThan(before);
        expect(before).toBeGreaterThan(-1);
        expect(before).toBeLessThan(apply);
        expect(steps[before]['continue-on-error']).not.toBe(true);
        const terminal = steps.find(step => step.id === 'terminal').run;
        for (const version of c1Versions) {
            expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(version);
            expect(steps[connectivity].if).toContain(version);
            expect(steps[before].if).toContain(version);
            const after = steps.find(step => step.id === `postflight_${version}`);
            expect(after.if).toContain("steps.apply.outcome == 'success'");
            expect(after.if).toContain(version);
            expect(after.run).toContain(`node scripts/c1-migration-postflight.mjs after '${version}'`);
            expect(after.run).toContain('$RUNNER_TEMP/c1-before.json');
            expect(after['continue-on-error']).not.toBe(true);
            expect(terminal).toContain(`postflight_${version}=`);
        }
    });
});
describe('pre-apply connectivity covers every target whose checks read the verified pooler', () => {
    // Codex P1 on #1899: connectivity_preflight is the only producer of $RUNNER_TEMP/pooler.env. A target named by any
    // pre-apply step that reads it, but absent from the connectivity condition, can never reach apply.
    it('names every such target (by version or file) in the connectivity_preflight condition', () => {
        const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
        const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
        const apply = steps.findIndex(step => step.id === 'apply');
        const connectivityIndex = steps.findIndex(step => step.id === 'connectivity_preflight');
        const connectivity = steps[connectivityIndex];
        expect(connectivity.run).toContain('"$RUNNER_TEMP/pooler.env"');
        const readers = steps.slice(connectivityIndex + 1, apply).filter(step => step.run?.includes('$RUNNER_TEMP/pooler.env'));
        const targets = [...new Set(readers.flatMap(step => [...String(step.if ?? '').matchAll(/'(20\d{12})'/g)].map(m => m[1])))];
        expect(targets).toEqual(expect.arrayContaining(['20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000', '20261027192550']));
        const missing = targets.filter(version => {
            const file = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version)?.file ?? version;
            return !connectivity.if.includes(`'${version}'`) && !connectivity.if.includes(file.replace(/\.sql$/, ''));
        });
        expect(missing).toEqual([]);
        // Every postflight that reads the verified pooler after the apply also needs the preflight for its target: the preflight
        // is the only producer of pooler.env, so a target missing from it would apply and then fail its own verification.
        const postflightTargets = [...new Set(steps.slice(apply + 1).filter(step => step.run?.includes('$RUNNER_TEMP/pooler.env'))
            .flatMap(step => [...String(step.if ?? '').matchAll(/target_version == '(20\d{12})'/g)].map(m => m[1])))];
        expect(postflightTargets).toEqual(expect.arrayContaining(['20261222160000', '20261223020000']));
        expect(postflightTargets.filter(version => !connectivity.if.includes(`steps.contract.outputs.target_version == '${version}'`))).toEqual([]);
        // The two release targets are named explicitly, not by a substring of another target.
        for (const version of ['20261114170000', '20261117105700', '20261119120000', '20261119200000', '20261027192550']) {
            expect(connectivity.if).toContain(`steps.contract.outputs.target_version == '${version}'`);
        }
    });
});
describe('#1906 cleanup exact-operation enforcement', () => {
    it('cannot apply without the verified preflight or claim success without its own postflight', () => {
        const version = '20261119200000';
        const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
        const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
        const apply = steps.findIndex(step => step.id === 'apply');
        const connect = steps.findIndex(step => step.id === 'connectivity_preflight');
        const before = steps.findIndex(step => step.run?.includes('node scripts/save-journal-cleanup-migration-postflight.mjs before'));
        const after = steps.findIndex(step => step.id === `postflight_${version}`);
        const terminal = steps.findIndex(step => step.id === 'terminal');
        expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(version);
        expect(connect).toBeGreaterThanOrEqual(0);
        expect(before).toBeGreaterThan(connect);
        expect(before).toBeLessThan(apply);
        expect(steps[before]['continue-on-error']).not.toBe(true);
        expect(steps[before].if).toContain(version);
        expect(after).toBeGreaterThan(apply);
        expect(after).toBeLessThan(terminal);
        expect(steps[after].if).toContain("steps.apply.outcome == 'success'");
        expect(steps[after].if).toContain(version);
        expect(steps[after].run).toContain('node scripts/save-journal-cleanup-migration-postflight.mjs after');
        expect(steps[terminal].run).toContain('steps.postflight_20261119200000.outcome');
        const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
        expect(config.requiredAppliedVersions).toContain('20261119120000');
        expect(config.excludedMigrations.map(row => row.version)).toEqual(expect.arrayContaining(['20261027192550','20261112130000']));
        const base = { apply: 'success', verify: 'success', lint: 'success', targetFile: config.targetFile };
        const postflights = Object.fromEntries(TARGET_POSTFLIGHT_GATES.map(gate => [gate.id,'skipped']));
        expect(() => assertTerminalOutcome({ ...base, postflights })).toThrow();
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...postflights, postflight_20261119200000: 'success' } })).not.toThrow();
    });
});

describe('migration 129 completion-settlement exact-operation enforcement', () => {
    it('cannot apply without the verified preflight or claim success without its own postflight', () => {
        const version = '20261027192550';
        const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
        const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
        const apply = steps.findIndex(step => step.id === 'apply');
        const connect = steps.findIndex(step => step.id === 'connectivity_preflight');
        const before = steps.findIndex(step => step.run?.includes('node scripts/completion-settlement-migration-postflight.mjs before'));
        const after = steps.findIndex(step => step.id === `postflight_${version}`);
        const terminal = steps.findIndex(step => step.id === 'terminal');
        expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(version);
        expect(connect).toBeGreaterThanOrEqual(0);
        expect(before).toBeGreaterThan(connect);
        expect(before).toBeLessThan(apply);
        expect(steps[before]['continue-on-error']).not.toBe(true);
        expect(steps[before].if).toContain(version);
        expect(after).toBeGreaterThan(apply);
        expect(after).toBeLessThan(terminal);
        expect(steps[after].if).toContain("steps.apply.outcome == 'success'");
        expect(steps[after].if).toContain(version);
        expect(steps[after].run).toContain('node scripts/completion-settlement-migration-postflight.mjs after');
        expect(steps[terminal].run).toContain('steps.postflight_20261027192550.outcome');
        const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
        expect(config.requiredAppliedVersions).toContain('20261119200000');
        expect(config.excludedMigrations.map(row => row.version)).toEqual(['20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261128220000', '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261112130000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000', '20260812042000']);
        const base = { apply: 'success', verify: 'success', lint: 'success', targetFile: config.targetFile };
        const postflights = Object.fromEntries(TARGET_POSTFLIGHT_GATES.map(gate => [gate.id,'skipped']));
        expect(() => assertTerminalOutcome({ ...base, postflights })).toThrow();
        // Another target's postflight never stands in for 129's own.
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...postflights, postflight_20261119200000: 'success' } })).toThrow();
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...postflights, postflight_20261027192550: 'failure' } })).toThrow();
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...postflights, postflight_20261027192550: 'success' } })).not.toThrow();
    });
});

describe('six-target T2 exact-operation enforcement', () => {
    it.each(t2Versions)('requires the named %s postflight and refuses missing/skipped/wrong evidence', version => {
        const targetFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;
        const outcomes = Object.fromEntries(TARGET_POSTFLIGHT_GATES.map(gate => [gate.id,'skipped']));
        const base = { apply:'success',verify:'success',lint:'success',targetFile };
        const key = `postflight_${version}`;
        for (const value of [undefined, '', 'skipped', 'failure', 'cancelled']) {
            expect(() => assertTerminalOutcome({ ...base, postflights:{ ...outcomes,[key]:value } })).toThrow();
        }
        expect(() => assertTerminalOutcome({ ...base,postflights:{ ...outcomes,[key]:'success' } })).not.toThrow();
        const wrong = t2Versions.find(other => other !== version);
        expect(() => assertTerminalOutcome({ ...base,postflights:{ ...outcomes,[key]:'success',[`postflight_${wrong}`]:'success' } })).toThrow();
    });
    it('wires all exact targets through pre-apply catalog checks, named after checks, and terminal outcomes', () => {
        const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml','utf8'));
        const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
        const before = steps.findIndex(step => step.run?.includes('node scripts/t2-migration-postflight.mjs before'));
        expect(before).toBeGreaterThan(-1);
        expect(before).toBeLessThan(steps.findIndex(step => step.id === 'apply'));
        expect(steps[before]['continue-on-error']).not.toBe(true);
        const terminal = steps.find(step => step.id === 'terminal').run;
        for (const version of t2Versions) {
            expect(workflow.on.workflow_dispatch.inputs.target_version.options).toContain(version);
            const after = steps.find(step => step.id === `postflight_${version}`);
            expect(after.run).toContain(`node scripts/t2-migration-postflight.mjs after '${version}'`);
            expect(after.if).toContain("steps.apply.outcome == 'success'");
            expect(terminal).toContain(`postflight_${version}=`);
        }
    });
});

describe('strict app-instance schema rollout', () => {
    it('requires isolated out-of-order apply and a named read-only OFF postflight', () => {
        const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20261203180000' });
        expect(config.requiresIncludeAll).toBe(true);
        expect(config.requiredAppliedVersions).toContain('20261204120000');
        expect(expectedAuthorizationPhrase('a'.repeat(40), config)).toContain('USING ISOLATED --include-all');
        const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
        const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
        const key = 'postflight_20261203180000';
        const postflight = steps.find(step => step.id === key);
        expect(postflight.if).toContain("steps.apply.outcome == 'success'");
        expect(postflight.run).toContain('default_transaction_read_only=on');
        expect(postflight.run).toContain('singleton AND NOT enforced');
        expect(postflight.run).not.toContain('set_app_instance_enforcement');
        expect(steps.find(step => step.id === 'terminal').run).toContain(key + '=');
        const outcomes = Object.fromEntries(TARGET_POSTFLIGHT_GATES.map(gate => [gate.id, 'skipped']));
        const base = {apply: 'success', verify: 'success', lint: 'success', targetFile: config.targetFile};
        for (const result of [undefined, 'skipped', 'failure']) {
            expect(() => assertTerminalOutcome({...base, postflights: {...outcomes, [key]: result}})).toThrow();
        }
        expect(assertTerminalOutcome({...base, postflights: {...outcomes, [key]: 'success'}}).terminal).toBe('success');
    });
});

function createWorkspaceFixture() {
    const fixture = mkdtempSync(join(tmpdir(), 'exact-migration-workspace-'));
    const source = join(fixture, 'source-supabase');
    const migrations = join(source, 'migrations');
    const isolatedRoot = join(fixture, 'runner-temp');
    mkdirSync(migrations, { recursive: true });
    mkdirSync(isolatedRoot);
    writeFileSync(join(source, 'config.toml'), 'project_id = "fixture"\n');
    writeFileSync(join(migrations, TARGET_FILE), TARGET_BYTES);
    writeFileSync(join(migrations, HELD_FILE), '-- held\n');
    writeFileSync(join(migrations, PRIOR_FILE), PRIOR_BYTES);
    return { fixture, source, migrations, isolatedRoot };
}

describe('exact migration gate', () => {
    it('pins corrected v2 bytes and rejects the old hash through the legacy source-check interface', () => {
        const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20260819120000' });
        expect(config.targetSha256).toBe('da6392389dc74ab1d7cf06ca9326a089d565eff497745473ab61379d7dd5c41e');
        expect(() => verifyMigrationSourceIdentity(resolve(process.cwd(), 'backend/supabase'), {
            ...config, allowlisted: false, targetSha256: 'b70efd30a0ee0f5806ef9484f5c9eb3ca889d4122eaf4773d22f47486d9c7584',
        })).toThrow(/hash/);
    });
    it('accepts a workflow-pinned target while preserving the webhook contract as the default', () => {
        expect(resolveExactMigrationConfig({})).toEqual({
            targetVersion: '20260812002000',
            targetFile: '20260812002000_webhook_lifecycle_completeness_1282.sql',
            targetSha256: TARGET_SHA256,
            classification: 'legacy-webhook-prerequisite',
            requiresIncludeAll: false,
            requiredAppliedVersions: [],
            excludedMigrations: [{ version: '20260811143000', file: HELD_FILE }],
            allowlisted: false,
        });
        expect(resolveExactMigrationConfig({
            TARGET_VERSION: '20260812030000',
            TARGET_FILE: '20260812030000_progress_cohort_mode_separation_1265.sql',
            TARGET_SHA256: 'progress-hash',
            EXCLUDED_VERSIONS: '20260811143000 20260812039500',
            EXCLUDED_FILES: `${HELD_FILE} 20260812039500_webhook_duplicate_snapshot_convergence_1282.sql`,
        })).toEqual({
            targetVersion: '20260812030000',
            targetFile: '20260812030000_progress_cohort_mode_separation_1265.sql',
            targetSha256: 'progress-hash',
            classification: 'legacy-webhook-prerequisite',
            requiresIncludeAll: false,
            requiredAppliedVersions: [],
            excludedMigrations: [
                { version: '20260811143000', file: HELD_FILE },
                { version: '20260812039500', file: '20260812039500_webhook_duplicate_snapshot_convergence_1282.sql' },
            ],
            allowlisted: false,
        });
        expect(() => resolveExactMigrationConfig({
            TARGET_VERSION: '20260812030000',
            TARGET_FILE: 'target.sql',
            EXCLUDED_VERSIONS: '20260811143000 20260812039500',
            EXCLUDED_FILES: HELD_FILE,
        })).toThrow(/paired lists/);
    });

    it('preserves the full byte-identical Supabase inventory while removing only the held migration', () => {
        const { fixture, source, isolatedRoot } = createWorkspaceFixture();
        try {
            const result = prepareExactMigrationWorkspace(source, isolatedRoot);

            expect(result.workdir).toBe(join(isolatedRoot, 'exact-backend'));
            expect(existsSync(join(result.workdir, 'supabase', 'config.toml'))).toBe(true);
            expect(existsSync(join(result.workdir, 'supabase', 'migrations', TARGET_FILE))).toBe(true);
            expect(existsSync(join(result.workdir, 'supabase', 'migrations', PRIOR_FILE))).toBe(true);
            expect(existsSync(join(result.workdir, 'supabase', 'migrations', HELD_FILE))).toBe(false);
            expect(existsSync(join(result.heldDir, HELD_FILE))).toBe(true);
            expect(result.isolatedInventory).toEqual(
                result.sourceInventory.filter(({ path }) => path !== `migrations/${HELD_FILE}`),
            );
            expect(readFileSync(join(result.supabaseDir, 'migrations', TARGET_FILE)))
                .toEqual(readFileSync(join(source, 'migrations', TARGET_FILE)));
            expect(readFileSync(join(result.supabaseDir, 'migrations', PRIOR_FILE)))
                .toEqual(readFileSync(join(source, 'migrations', PRIOR_FILE)));
            expect(() => prepareExactMigrationWorkspace(source, isolatedRoot)).toThrow(/already exists/);
        } finally {
            rmSync(fixture, { recursive: true, force: true });
        }
    });

    it('fails before copying when the source target or held migration is missing', () => {
        const targetFixture = createWorkspaceFixture();
        try {
            rmSync(join(targetFixture.migrations, TARGET_FILE));
            expect(() => prepareExactMigrationWorkspace(targetFixture.source, targetFixture.isolatedRoot))
                .toThrow(/source target migration is missing/);
        } finally {
            rmSync(targetFixture.fixture, { recursive: true, force: true });
        }

        const heldFixture = createWorkspaceFixture();
        try {
            rmSync(join(heldFixture.migrations, HELD_FILE));
            expect(() => prepareExactMigrationWorkspace(heldFixture.source, heldFixture.isolatedRoot))
                .toThrow(/source excluded migration .* is missing/);
        } finally {
            rmSync(heldFixture.fixture, { recursive: true, force: true });
        }
    });

    it('rejects a workspace outside exact-backend/supabase and missing required layout entries', () => {
        const { fixture, source, isolatedRoot } = createWorkspaceFixture();
        try {
            const result = prepareExactMigrationWorkspace(source, isolatedRoot);
            expect(() => verifyExactMigrationWorkspace(source, result.supabaseDir, result.sourceInventory))
                .toThrow(/must be named exact-backend/);
            rmSync(join(result.supabaseDir, 'config.toml'));
            expect(() => verifyExactMigrationWorkspace(source, result.workdir, result.sourceInventory))
                .toThrow(/isolated supabase\/config.toml is missing/);
        } finally {
            rmSync(fixture, { recursive: true, force: true });
        }
    });

    it('rejects any removed or byte-changed retained file', () => {
        const { fixture, source, isolatedRoot } = createWorkspaceFixture();
        try {
            const result = prepareExactMigrationWorkspace(source, isolatedRoot);
            const isolatedPrior = join(result.supabaseDir, 'migrations', PRIOR_FILE);
            rmSync(isolatedPrior);
            expect(() => verifyExactMigrationWorkspace(source, result.workdir, result.sourceInventory))
                .toThrow(/isolated Supabase inventory or bytes differ/);

            writeFileSync(isolatedPrior, PRIOR_BYTES);
            writeFileSync(join(result.supabaseDir, 'migrations', TARGET_FILE), '-- changed target\n');
            expect(() => verifyExactMigrationWorkspace(source, result.workdir, result.sourceInventory))
                .toThrow(/isolated Supabase inventory or bytes differ/);
        } finally {
            rmSync(fixture, { recursive: true, force: true });
        }
    });

    it('rejects source-tree mutation after the inventory snapshot', () => {
        const { fixture, source, migrations, isolatedRoot } = createWorkspaceFixture();
        try {
            const result = prepareExactMigrationWorkspace(source, isolatedRoot);
            writeFileSync(join(migrations, PRIOR_FILE), '-- changed source\n');
            expect(() => verifyExactMigrationWorkspace(source, result.workdir, result.sourceInventory))
                .toThrow(/source Supabase inventory or bytes differ/);
        } finally {
            rmSync(fixture, { recursive: true, force: true });
        }
    });

    it('accepts only the observed two-migration pre-apply state', () => {
        expect(assertBeforeApply([matched, heldPending, targetPending].join('\n'))).toEqual({
            pending: ['20260811143000', '20260812002000'],
            excludedVersions: ['20260811143000'],
        });
        expect(() => assertBeforeApply([matched, targetPending].join('\n'))).toThrow(/unexpected pending/);
        expect(() => assertBeforeApply([matched, heldPending, targetPending, ' 20260813000000 | | x'].join('\n')))
            .toThrow(/unexpected pending/);
    });

    it('requires a dry-run containing exactly the webhook prerequisite', () => {
        const exact = `Would push these migrations:\n • ${TARGET_FILE}\nFinished supabase db push.`;
        expect(assertExactDryRun(exact)).toEqual({ files: [TARGET_FILE] });
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${HELD_FILE}\n • ${TARGET_FILE}`))
            .toThrow(/not target-only/);
        expect(() => assertExactDryRun('Remote database is up to date.')).toThrow(/did not advertise/);
    });

    it('proves only the target moved to remote history after apply', () => {
        const before = [matched, heldPending, targetPending].join('\n');
        expect(assertAfterApply(before, [matched, heldPending, targetApplied].join('\n'))).toEqual({
            pending: ['20260811143000'],
            appliedDelta: '20260812002000:pending->applied',
        });
        expect(() => assertAfterApply(before, [matched, targetApplied].join('\n'))).toThrow(/added, removed/);
        expect(() => assertAfterApply(before, [matched, targetApplied, ' 20260811143000 | 20260811143000 | x'].join('\n')))
            .toThrow(/unexpected migration history delta/);
        expect(() => assertAfterApply(before, [matched, heldPending, targetPending].join('\n')))
            .toThrow(/unexpected migration history delta/);
        expect(() => assertAfterApply(before, [matched, heldPending, targetApplied, ' | 20260813000000 | x'].join('\n')))
            .toThrow(/remote migration history/);
        expect(() => assertAfterApply(before, [matched, heldPending, targetApplied, ' 20260813000000 | 20260813000000 | x'].join('\n')))
            .toThrow(/added, removed/);
    });

    it('allows lint cleanup while rejecting additions, changes, and increased duplicate counts', () => {
        const baseline = 'Connecting to remote database\nwarning: existing issue\nwarning: duplicate issue\nwarning: duplicate issue\n';
        expect(assertNoNewLint(baseline, baseline)).toEqual({ baselineFindings: 3, postFindings: 3 });
        expect(assertNoNewLint(baseline, 'warning: existing issue\n')).toEqual({ baselineFindings: 3, postFindings: 1 });
        expect(() => assertNoNewLint(baseline, `${baseline}warning: new issue\n`)).toThrow(/adds or increases/);
        expect(() => assertNoNewLint(baseline, 'warning: changed issue\n')).toThrow(/adds or increases/);
        expect(() => assertNoNewLint(baseline, `${baseline}warning: duplicate issue\n`)).toThrow(/adds or increases/);
    });

    it('requires an unambiguous successful terminal outcome', () => {
        // Named fields: a dropped positional argument is what let a failed postflight report success.
        const t = (o) => assertTerminalOutcome({
            apply: 'success', verify: 'success', lint: 'success',
            targetFile: '20260819120000_complete_session_v2_atomic_retention_1314.sql',
            postflights: { postflight_1314: 'success' }, ...o,
        });
        expect(t({})).toEqual({ terminal: 'success', enforcedPostflights: ['postflight_1314'], postflightCoverage: 'target_specific' });
        expect(() => t({ apply: 'failure' })).toThrow(/apply command outcome/);
        expect(() => t({ verify: 'failure' })).toThrow(/history verification/);
        expect(() => t({ lint: 'failure' })).toThrow(/lint verification/);
    });

    it('fails closed on unparsable or remote-only migration state', () => {
        expect(() => assertBeforeApply('not a migration table')).toThrow(/no parseable rows/);
        expect(() => assertBeforeApply([
            matched,
            heldPending,
            targetPending,
            '                | 20260809000000 | 2026-08-09 00:00:00',
        ].join('\n'))).toThrow(/remote migration history/);
    });

    it('pins the reviewed migration bytes and a non-generic production workflow', () => {
        const root = process.cwd();
        const migration = readFileSync(resolve(root, 'backend/supabase/migrations', TARGET_FILE));
        expect(createHash('sha256').update(migration).digest('hex')).toBe(TARGET_SHA256);

        const workflow = readFileSync(resolve(root, 'product_release/evidence/retained/workflow-contracts/apply-webhook-db-prerequisite.yml'), 'utf8');
        expect(workflow).toContain(TARGET_SHA256);
        expect(workflow).toMatch(/permissions:\s*\n\s+actions: read\s*\n\s+contents: read/);
        expect(workflow).toContain('environment: production-db');
        expect(workflow).toContain('group: production-database-migrations');
        expect(workflow).toContain('default branch advanced after dry-run');
        expect(workflow).toContain('another migration-capable or migration-preflight workflow is active or pending');
        expect(workflow).toContain('for status in in_progress queued waiting pending requested');
        expect(workflow).toContain('node ../../scripts/exact-migration-gate.mjs before');
        expect(workflow).toContain('node "$GITHUB_WORKSPACE/scripts/exact-migration-gate.mjs" dry-run');
        expect(workflow).toContain('node ../../scripts/exact-migration-gate.mjs after "$RUNNER_TEMP/migrations-before.txt" "$RUNNER_TEMP/migrations-after.txt"');
        expect(workflow).toContain('continue-on-error: true');
        expect(workflow).toContain("if: ${{ always() && steps.apply.outcome != 'skipped' }}");
        expect(workflow).toContain('node ../../scripts/exact-migration-gate.mjs lint-delta');
        expect(workflow).toContain('node scripts/exact-migration-gate.mjs final');
        expect(workflow).toContain('prepare-workspace backend/supabase "$RUNNER_TEMP"');
        expect(workflow.match(/working-directory: \$\{\{ runner\.temp \}\}\/exact-backend/g)).toHaveLength(2);
        expect(workflow).not.toContain('exact-supabase');
        expect(workflow).not.toMatch(/^\s+supabase migration repair/m);
        expect(workflow).not.toMatch(/^\s+supabase db push .*--include-all/m);

        const legacyWorkflow = readFileSync(resolve(root, '.github/workflows/deploy-supabase-migrations.yml'), 'utf8');
        expect(legacyWorkflow).toContain('group: production-database-migrations');
    });

    it('pins the reusable one-target workflow to the checked-in allowlist and fail-closed controls', () => {
        const root = process.cwd();
        const workflow = readFileSync(resolve(root, '.github/workflows/apply-exact-allowlisted-migration.yml'), 'utf8');
        expect(workflow).toContain('name: Apply one allowlisted migration (exact)');
        for (const entry of EXACT_MIGRATION_ALLOWLIST) {
            expect(workflow.includes(`- '${entry.version}'`)).toBe(SELECTABLE_MIGRATION_TARGETS.includes(entry));
        }
        expect(workflow).toContain('SELECTED_TARGET_VERSION: ${{ inputs.target_version }}');
        expect(workflow).toContain('exact-migration-gate.mjs phrase "$EXPECTED_HEAD_SHA"');
        expect(workflow).toContain('exact-migration-gate.mjs source .');
        expect(workflow).toContain('exact allowlist-derived authorization phrase missing');
        expect(workflow).toMatch(/permissions:\s*\n\s+actions: read\s*\n\s+contents: read/);
        expect(workflow).toContain('environment: production-db');
        expect(workflow).toContain('group: production-database-migrations');
        expect(workflow).toContain('default branch advanced after dry-run');
        expect(workflow).toContain('Apply one allowlisted migration (exact)');
        expect(workflow).toContain('prepare-workspace backend/supabase "$RUNNER_TEMP"');
        expect(workflow).toContain('continue-on-error: true');
        expect(workflow).toContain('node ../../scripts/exact-migration-gate.mjs after');
        expect(workflow).toContain('node ../../scripts/exact-migration-gate.mjs lint-delta');
        expect(workflow).toContain('node scripts/exact-migration-gate.mjs final');
        expect(workflow).toContain("if [ '${{ steps.contract.outputs.requires_include_all }}' = 'true' ]; then");
        const exactJob = workflow.split('  apply-one-allowlisted-migration:\n')[1].split('\n  apply-exact-webhook-prerequisite:\n')[0];
        expect(exactJob.match(/push_args\+=\(--include-all\)/g)).toHaveLength(2);
        expect(workflow).not.toMatch(/^\s+supabase migration repair/m);
    });

    it('pins every allowlisted source byte and gives commercial activation a distinct phrase', () => {
        const source = resolve(process.cwd(), 'backend/supabase');
        const sha = 'a'.repeat(40);
        const actualPhrases = [];
        const expectedPhrases = [];
        for (const target of EXACT_MIGRATION_ALLOWLIST) {
            const migration = readFileSync(resolve(source, 'migrations', target.file));
            expect(createHash('sha256').update(migration).digest('hex')).toBe(target.sha256);
            if (!SELECTABLE_MIGRATION_TARGETS.includes(target)) continue; // refused below
            const first = target.appliesAfterInSameDispatch;
            const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(verifyMigrationSourceIdentity(source, config).targetSha256).toBe(target.sha256);
            actualPhrases.push(expectedAuthorizationPhrase(sha, config));
            const prefix = target.classification === 'commercial-activation' ? 'ACTIVATE COMMERCIAL TRIAL WITH' : 'APPLY';
            // Migration 129 sorts before already-applied entries, so its phrase discloses the isolated --include-all too; so do
            // the privacy and strict app-instance targets, which sort before the applied coaching fallback, and deletion admission and
            // the refund follow-up, which later applied updates overtook.
            const outOfOrderDisclosure = ['20260811143000', '20261027192550', '20261128220000', '20261129233000', '20261203180000', '20261223020000', '20261112130000'].includes(target.version) ? ' USING ISOLATED --include-all' : '';
            const named = [...(first ? [first] : []), target].map(({ version, file, sha256 }) => `${version} ${file} SHA256 ${sha256}`).join(' THEN ');
            expectedPhrases.push(`${prefix} ${named}${outOfOrderDisclosure} AT ${sha}`);
        }
        expect(actualPhrases).toEqual(expectedPhrases);
        const retired = EXACT_MIGRATION_ALLOWLIST.filter(entry => !SELECTABLE_MIGRATION_TARGETS.includes(entry)).map(({ version }) => version);
        expect(retired).toEqual(['20261219210000']);
        expect(() => resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: retired[0] })).toThrow(/retired as a standalone target; select 20261219235500/);
        expect(() => resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20260812999999' }))
            .toThrow(/not in the checked-in allowlist/);
        expect(() => expectedAuthorizationPhrase('short', resolveExactMigrationConfig({
            SELECTED_TARGET_VERSION: '20260812030000',
        }))).toThrow(/full lowercase hex/);
        expect(validateExactMigrationAllowlist()).toBe(EXACT_MIGRATION_ALLOWLIST);
        // #1314: the allowlist is ordered by OPERATIONAL PREREQUISITE, not version chronology, so a
        // non-version-monotonic order is intentionally NOT rejected (the #1314 entry, a later version,
        // deliberately precedes the earlier-versioned commercial-activation entry). Swapping two staged
        // entries therefore does not throw; uniqueness and activation-last remain enforced (below).
        expect(() => validateExactMigrationAllowlist([
            EXACT_MIGRATION_ALLOWLIST[1],
            EXACT_MIGRATION_ALLOWLIST[0],
            ...EXACT_MIGRATION_ALLOWLIST.slice(2),
        ])).not.toThrow();
        expect(() => validateExactMigrationAllowlist([
            EXACT_MIGRATION_ALLOWLIST[0], EXACT_MIGRATION_ALLOWLIST[0],
            ...EXACT_MIGRATION_ALLOWLIST.slice(1),
        ])).toThrow(/duplicate/);
        expect(() => validateExactMigrationAllowlist([
            { ...EXACT_MIGRATION_ALLOWLIST[0], classification: 'commercial-activation' },
            ...EXACT_MIGRATION_ALLOWLIST.slice(1),
        ])).toThrow(/must be the final/);
    });

    it('uses isolated --include-all only for #1276 when newer webhook history already exists', () => {
        const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20260811143000' });
        const before = [
            matched,
            ' 20260811143000 |                | pending',
            ' 20260812002000 | 20260812002000 | applied',
            ...EXACT_MIGRATION_ALLOWLIST.slice(1).map(({ version }) => ` ${version} |                | pending`),
        ].join('\n');
        const after = before.replace(
            ' 20260811143000 |                | pending',
            ' 20260811143000 | 20260811143000 | applied',
        );

        expect(config.requiresIncludeAll).toBe(true);
        expect(config.requiredAppliedVersions).toEqual(['20260812002000']);
        expect(expectedAuthorizationPhrase('a'.repeat(40), config)).toContain('USING ISOLATED --include-all');
        expect(assertBeforeApply(before, config).pending).toEqual(EXACT_MIGRATION_ALLOWLIST.map(({ version }) => version));
        expect(assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}`, config))
            .toEqual({ files: [config.targetFile] });
        expect(assertAfterApply(before, after, config)).toEqual({
            pending: EXACT_MIGRATION_ALLOWLIST.slice(1).map(({ version }) => version),
            appliedDelta: '20260811143000:pending->applied',
        });
    });

    it('enforces staged dependency order, one-row history delta, and target-only visibility for every allowlisted target', () => {
        const appliedWebhook = ' 20260812002000 | 20260812002000 | applied';
        const dependencyViolations = [];
        let pairRefusals = 0;
        for (const [targetIndex, target] of EXACT_MIGRATION_ALLOWLIST.entries()) {
            if (!SELECTABLE_MIGRATION_TARGETS.includes(target)) continue;
            const first = target.appliesAfterInSameDispatch; // the one migration this target's dispatch applies before it
            const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            const billing = {
                version: '20261027192550', file: '20261027192550_account_completion_billing_settlement.sql',
                sha256: '398aa50b8db168acc0cee68a11a433b40bd3101af03e3051dcdc2c87b2bef45d', mustRemainPending: true,
            };
            // #1831 start abandonment also leaves the #1829 refund follow-up pending (PO hold).
            const refund = {
                version: '20261112130000', file: '20261112130000_stripe_refund_followups.sql',
                sha256: '47fce28446a1e8f56c27dd10a6bb92e803a5907db0fd9d7fa67cbf11f9701fe8', mustRemainPending: true,
            };
            // The #1643 single-use completion qualification (#2005) depends on withheld 129: coaching targets leave it pending.
            const qualification = {
                version: '20261128220000', file: '20261128220000_account_completion_qualification_single_use.sql',
                sha256: 'bdedf4d20fa526c5c9db9b2887f0b29b7df37746d855d309a669d7764fbf0ebc', mustRemainPending: true,
            };
            // Additive migrations independent of completion billing (coaching readiness/checks, Focus partial coverage, the
            // coaching fallback, #1900's take-crosses-expiry, which follows the whole coaching chain, #2079 and #2090 after it, and J5.c's
            // closed-tab checkpoint after #2062).
            const isReadiness = ['20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261208010000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219210000', '20261219235500'].includes(target.version);
            // The coaching fallback (PO 2026-12-04), #1900, #2079, #2090 and J5.c also leave both privacy entries in their ledger state (applied or pending).
            const isFallback = ['20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261208010000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219210000', '20261219235500'].includes(target.version);
            const isCanaryObserver = ['20261209023000', '20261219020000'].includes(target.version);
            // Never-billed deletion requires both privacy entries applied (it replaces functions the qualification installed) and,
            // like the J7.c/J1.e successors, leaves completion billing 129 in its ledger state.
            const isNeverBilled = ['20261222160000', '20261223020000', '20261227190000'].includes(target.version);
            // Four targets depend on exactly one earlier migration: the weekly goal grant, one coaching generation per take, the charged day,
            // and the check that decided each Focus point.
            const standaloneAfter = { '20261224025117': '20261114170000', '20261224230000': '20261019202856', '20261225100000': '20261114170000', '20261225140000': '20261127210000', '20261227180000': '20261117105700', '20261227181000': '20261114100000' }[target.version];
            const isStandalone = standaloneAfter !== undefined;
            const isRetry = target.version === '20261224154000';
            const isActivation = target.classification === 'commercial-activation';
            const isPrivacy = ['20261128220000', '20261129233000', '20261203180000'].includes(target.version);
            const isAppInstance = target.version === '20261203180000';
            const independentBilling = { version: billing.version, file: billing.file, sha256: billing.sha256 };
            const readiness = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261126005433');
            const checks = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261127144500');
            const partial = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261127210000');
            const review = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261129190000');
            const claude = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261129230000');
            const fallback = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261204120000');
            const takeCrossesExpiry = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261205030000');
            const atCapLease = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261205160000');
            const atCapFirstCompletion = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261207140000');
            const retention = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261129233000');
            const qualificationPin = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === qualification.version);
            const appInstance = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261203180000');
            const closedTab = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261208010000');
            const canaryObserver = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261209023000');
            const reloadHandoff = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261215170000');
            const fenceOpenLock = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261216190000');
            const runOwnedRecovery = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261217013000');
            const runOwnedRecoveryRepin = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261217140000');
            const runOwnedRecoveryRepinTyped = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261217180000');
            const canaryRefresh = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261219020000');
            const j1eRecovery = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261219210000');
            const refusedSave = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261219235500');
            const neverBilled = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261222160000');
            const deletionAdmission = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261223020000');
            const goal = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261224025117');
            const retry = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261224154000');
            const oneGeneration = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261224230000');
            const chargedDay = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261225100000');
            const decidedBy = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261225140000');
            const transcriptPoints = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261227180000');
            const feedbackReply = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261227181000');
            const paidDeletion = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261227190000');
            // Paid deletion requires what deletion admission requires; every independent row between the two keeps its own state.
            const isPaidDeletion = target.version === '20261227190000';
            // The refund follow-up signal is last: it also requires the two independent updates of this release and paid deletion itself.
            const isRefund = target.version === refund.version;
            const refundSignal = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === refund.version);
            const serviceOnly = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261229210000');
            const finishedZero = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261231140000');
            const chargeOnce = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20261231213500');
            const onePace = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20270102140000');
            const removeTranscript = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.version === '20270102150000');
            const besidePaid = [goal, retry, oneGeneration, chargedDay, decidedBy, transcriptPoints, feedbackReply].map(({ version, file }) => ({ version, file }));
            const optionalEarlier = isRefund ? [...besidePaid.slice(0, 5), independentBilling] : isPaidDeletion ? [...besidePaid, independentBilling] : isRetry ? [...[neverBilled, deletionAdmission, goal].map(({ version, file }) => ({ version, file })),
                independentBilling, ...[qualificationPin, retention].map(({ version, file }) => ({ version, file }))]
                : isStandalone ? EXACT_MIGRATION_ALLOWLIST.slice(0, targetIndex).filter(row => row.version !== standaloneAfter).map(({ version, file }) => ({ version, file }))
                : isFallback ? [independentBilling, ...[qualificationPin, retention].map(({ version, file }) => ({ version, file }))]
                // #2062 leaves #1900, #2079 and #2090 (allowlisted before it) as they are, like the privacy entries.
                : isAppInstance ? [independentBilling, ...[qualificationPin, retention, takeCrossesExpiry, atCapLease, atCapFirstCompletion].map(({ version, file }) => ({ version, file }))]
                : (isReadiness || isNeverBilled) ? [independentBilling]
                : isActivation ? [readiness, checks, partial, review, claude, fallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion, qualificationPin, retention, appInstance, closedTab, canaryObserver, reloadHandoff, fenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilled, deletionAdmission, goal, retry, oneGeneration, chargedDay, decidedBy, transcriptPoints, feedbackReply, paidDeletion, refundSignal, serviceOnly, finishedZero, chargeOnce, onePace, removeTranscript].map(({ version, file }) => ({ version, file })) : [];
            const optionalVersions = optionalEarlier.map(row => row.version);
            const withheld = target.version === '20261110173548' ? [billing]
                : ['20261112133000', '20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000'].includes(target.version) ? [billing, refund]
                    : (isCanaryObserver || isFallback || isAppInstance || isNeverBilled || isStandalone || isRetry) ? [refund] : isReadiness ? [refund, qualification] : target.version === billing.version ? [refund]
                        : isPrivacy ? [refund, ...(target.version === qualification.version ? [{ ...retention, mustRemainPending: true }] : [])] : [];
            // #1276, migration 129 and both privacy targets (once the coaching fallback is applied) sort before already-applied
            // history; each pushes from an isolated workspace.
            expect(config.requiresIncludeAll).toBe(targetIndex === 0 || [billing.version, qualification.version, retention.version, appInstance.version, deletionAdmission.version, refund.version].includes(target.version));
            expect(config.requiredAppliedVersions).toEqual([
                '20260812002000',
                ...EXACT_MIGRATION_ALLOWLIST.slice(0, targetIndex).filter(row => row !== first).map(({ version }) => version).filter(version => !optionalVersions.includes(version)),
            ]);
            // 129 is both a later allowlisted entry and a reviewed hold for the six targets before it: it is excluded ONCE,
            // at its allowlist position, still pinned by hash and still required to remain pending.
            const later = EXACT_MIGRATION_ALLOWLIST.slice(targetIndex + 1).map(({ version, file }) => ({ version, file }));
            const laterHeld = later.map(row => withheld.find(hold => hold.version === row.version) ?? row);
            const split = isRefund ? 5 : isPaidDeletion ? besidePaid.length : isRetry ? 3 : optionalEarlier.length;
            expect(config.excludedMigrations).toEqual((isRefund || isPaidDeletion || isRetry || isStandalone) ? [...optionalEarlier.slice(0, split), ...laterHeld, ...optionalEarlier.slice(split)] : [
                ...laterHeld,
                ...optionalEarlier,
                ...withheld.filter(hold => !later.some(row => row.version === hold.version)),
            ]);
            expect(config.excludedMigrations.filter(row => row.version === billing.version).length)
                .toBe(target.version === billing.version ? 0 : isReadiness || isAppInstance || isNeverBilled || isStandalone || isRetry || isRefund || later.some(row => row.version === billing.version) ? 1 : 0);

            const fixture = mkdtempSync(join(tmpdir(), `allowlisted-${target.version}-`));
            try {
                const source = join(fixture, 'source-supabase');
                const migrations = join(source, 'migrations');
                const isolatedRoot = join(fixture, 'runner-temp');
                mkdirSync(migrations, { recursive: true });
                mkdirSync(isolatedRoot);
                writeFileSync(join(source, 'config.toml'), 'project_id = "fixture"\n');
                writeFileSync(join(migrations, PRIOR_FILE), PRIOR_BYTES);
                for (const entry of EXACT_MIGRATION_ALLOWLIST) {
                    writeFileSync(join(migrations, entry.file), `-- ${entry.version}\n`);
                }
                for (const entry of withheld) {
                    writeFileSync(join(migrations, entry.file), readFileSync(join('backend/supabase/migrations', entry.file)));
                }

                const result = prepareExactMigrationWorkspace(source, isolatedRoot, config);
                const visible = EXACT_MIGRATION_ALLOWLIST
                    .filter((entry) => existsSync(join(result.supabaseDir, 'migrations', entry.file)))
                    .map(({ version }) => version);
                const held = EXACT_MIGRATION_ALLOWLIST
                    .filter((entry) => existsSync(join(result.heldDir, entry.file)))
                    .map(({ version }) => version);
                expect(visible).toEqual(EXACT_MIGRATION_ALLOWLIST.slice(0, targetIndex + 1).map(({ version }) => version).filter(version => !optionalVersions.includes(version)));
                expect(held).toEqual(EXACT_MIGRATION_ALLOWLIST.filter((row, index) => index > targetIndex || optionalVersions.includes(row.version)).map(({ version }) => version));
                for (const entry of withheld) {
                    expect(existsSync(join(result.heldDir, entry.file))).toBe(true);
                    expect(existsSync(join(result.supabaseDir, 'migrations', entry.file))).toBe(false);
                }

                const beforeRows = [matched, appliedWebhook];
                const afterRows = [matched, appliedWebhook];
                for (const [index, entry] of EXACT_MIGRATION_ALLOWLIST.entries()) {
                    const wasApplied = index < targetIndex && entry !== first && !optionalVersions.includes(entry.version);
                    beforeRows.push(wasApplied
                        ? ` ${entry.version} | ${entry.version} | applied`
                        : ` ${entry.version} |                | pending`);
                    afterRows.push(index <= targetIndex && !optionalVersions.includes(entry.version)
                        ? ` ${entry.version} | ${entry.version} | applied`
                        : ` ${entry.version} |                | pending`);
                }
                // A hold that is also a later allowlisted entry (129) is already listed above: the CLI lists a version once.
                const extraHolds = withheld.filter(hold => !EXACT_MIGRATION_ALLOWLIST.some(entry => entry.version === hold.version));
                for (const entry of extraHolds) {
                    beforeRows.push(` ${entry.version} | | pending`);
                    afterRows.push(` ${entry.version} | | pending`);
                }
                const before = beforeRows.join('\n');
                const after = afterRows.join('\n');
                expect(assertBeforeApply(before, config).pending).toEqual(
                    [...EXACT_MIGRATION_ALLOWLIST.filter((row, index) => index >= targetIndex || row === first || optionalVersions.includes(row.version)).map(({ version }) => version), ...extraHolds.map(row => row.version)],
                );
                const files = [...(first ? [first.file] : []), target.file];
                const dryRun = (listed) => assertExactDryRun(['Would push these migrations:', ...listed.map(file => ` • ${file}`)].join('\n'), config);
                expect(dryRun(files)).toEqual({ files });
                // The CLI commits each file separately: whatever did not land is named, and the run fails.
                const row = version => ` ${version} | ${version} | applied`;
                const missing = version => ` ${version} |                | pending`;
                const without = version => after.replace(row(version), missing(version));
                const refusals = !first ? [] : [
                    ...[[target.file], [first.file], [target.file, first.file], [...files, PRIOR_FILE]].map(listed => [() => dryRun(listed), 'target-only']),
                    [() => assertAfterApply(before, without(target.version), config), `partial apply: landed ${first.version}, not landed ${target.version}`],
                    [() => assertAfterApply(before, without(first.version), config), `partial apply: landed ${target.version}, not landed ${first.version}`],
                    [() => assertAfterApply(before, before, config), 'partial apply: landed none'],
                    [() => assertBeforeApply(without(target.version), config), `expected pending but not: ${first.version}`],
                ];
                for (const [run, message] of refusals) expect(run).toThrow(message);
                pairRefusals += refusals.length;
                expect(assertAfterApply(before, after, config)).toEqual({
                    pending: [...EXACT_MIGRATION_ALLOWLIST.filter((row, index) => index > targetIndex || optionalVersions.includes(row.version)).map(({ version }) => version), ...extraHolds.map(row => row.version)],
                    appliedDelta: [...(first ? [first.version] : []), target.version].map(version => `${version}:pending->applied`).join(','),
                });

                if (targetIndex > 0) {
                    const prerequisite = config.requiredAppliedVersions.at(-1);
                    const outOfOrder = before.replace(
                        ` ${prerequisite} | ${prerequisite} | applied`,
                        ` ${prerequisite} |                | pending`,
                    );
                    dependencyViolations.push(() => assertBeforeApply(outOfOrder, config));
                }
            } finally {
                rmSync(fixture, { recursive: true, force: true });
            }
        }
        expect(pairRefusals).toBe(8); // the one pair: four wrong dry runs, three partial applies, one half-applied start
        expect(dependencyViolations).toHaveLength(SELECTABLE_MIGRATION_TARGETS.length - 1);
        for (const violation of dependencyViolations) expect(violation).toThrow(/unexpected pending/);
    });
});

const root=process.cwd();
const witness=contract=>({checks:c1CatalogQuery(contract).names.map(name=>({name,ok:true})),
  activation:[{policy_version:'newest_one_v1',activated_at:'2026-09-20T16:29:29.114Z'}]});

describe('C1 exact source/catalog postflight',()=>{
  it('executes the native runner\'s actual catalog hook through a real PGlite SQL connection',async()=>{
    const db=new PGlite();
    try {
      const exec=async sql=>{
        if(sql.startsWith('WITH checks AS'))return (await db.query(sql)).rows[0].jsonb_build_object;
        await db.exec(sql);return '';
      };
      const checks=await proveC1CatalogStages(exec);
      expect(checks.map(row=>[row.phase,row.version,row.checks,row.passed])).toEqual([
        ['before',C1_VERSIONS[0],32,true],['after',C1_VERSIONS[0],36,true],
        ['before',C1_VERSIONS[1],36,true],['after',C1_VERSIONS[1],38,true],
      ]);
    } finally {await db.close();}
  },60000);
  it('executes all three real disposable catalog states and refuses body, ACL and trigger drift',async()=>{
    const sql=version=>readFileSync(`backend/supabase/migrations/${EXACT_MIGRATION_ALLOWLIST.find(row=>row.version===version).file}`,'utf8');
    const bootstrap=bootstrapSql(),fence=sql(C1_VERSIONS[0]);
    expect(bootstrap.split(fence)).toHaveLength(2);
    const db=new PGlite();
    try {
      await db.exec(bootstrap.replace(fence,''));
      const catalog=async contract=>JSON.parse((await db.query(c1CatalogQuery(contract).sql)).rows[0].jsonb_build_object);
      let prior;
      for(const version of C1_VERSIONS) {
        const before=c1Contract(root,'before',version),after=c1Contract(root,'after',version);
        const preimage=await catalog(before);
        expect(assertC1Catalog(preimage,before).passed).toBe(true);
        prior={version,targetSha256:before.targetSha256,catalog:preimage};
        await db.exec(`SET ROLE closure_owner; ${sql(version)} RESET ROLE;`);
        expect(assertC1Catalog(await catalog(after),after,prior).passed).toBe(true);
        const drift=version===C1_VERSIONS[0]?[
          ['127 WHEN(false)',`DROP TRIGGER a_guard_account_coaching_ai_suggestions_insert ON public.sessions;
            CREATE TRIGGER a_guard_account_coaching_ai_suggestions_insert BEFORE INSERT ON public.sessions
              FOR EACH ROW WHEN(false) EXECUTE FUNCTION public.guard_account_coaching_ai_suggestions_write_v1()`],
          ['127 wrong function',`CREATE FUNCTION public.fixture_wrong_guard() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;
            DROP TRIGGER a_guard_account_coaching_ai_suggestions_insert ON public.sessions;
            CREATE TRIGGER a_guard_account_coaching_ai_suggestions_insert BEFORE INSERT ON public.sessions
              FOR EACH ROW WHEN(NEW.ai_suggestions IS NOT NULL) EXECUTE FUNCTION public.fixture_wrong_guard()`],
          ['127 wrong UPDATE columns',`DROP TRIGGER a_guard_account_coaching_ai_suggestions_update ON public.sessions;
            CREATE TRIGGER a_guard_account_coaching_ai_suggestions_update BEFORE UPDATE OF total_words ON public.sessions
              FOR EACH ROW WHEN(NEW.ai_suggestions IS DISTINCT FROM OLD.ai_suggestions)
              EXECUTE FUNCTION public.guard_account_coaching_ai_suggestions_write_v1()`],
          ['127 wrong timing',`DROP TRIGGER a_guard_account_coaching_ai_suggestions_update ON public.sessions;
            CREATE TRIGGER a_guard_account_coaching_ai_suggestions_update AFTER UPDATE OF ai_suggestions ON public.sessions
              FOR EACH ROW WHEN(NEW.ai_suggestions IS DISTINCT FROM OLD.ai_suggestions)
              EXECUTE FUNCTION public.guard_account_coaching_ai_suggestions_write_v1()`],
          ['127 inner writer exposed','GRANT EXECUTE ON FUNCTION public.persist_ai_suggestion_with_authority_v1(uuid,uuid,jsonb,text,text,text,date,integer,integer) TO service_role'],
          ['127 receipt table write restored','GRANT INSERT,UPDATE ON public.ai_suggestion_authority_receipts TO service_role'],
          ['127 receipt column write restored','GRANT INSERT(session_id) ON public.ai_suggestion_authority_receipts TO service_role'],
          ['127 intended fence execution removed','REVOKE EXECUTE ON FUNCTION public.fence_account_coaching_unknown_v1(uuid,uuid,uuid,uuid,text,text) FROM service_role'],
          ['127 cache execution exposed','GRANT EXECUTE ON FUNCTION public.record_ai_suggestion_cache_read_v1(uuid,uuid) TO authenticated'],
        ]:[
          ['128 WHEN(false)',`DROP TRIGGER aa_retention_content_row_guard ON public.sessions;
            CREATE TRIGGER aa_retention_content_row_guard BEFORE INSERT OR UPDATE OF transcript,transcript_state,user_id,status,created_at,engine,engine_version,model_name,product ON public.sessions
              FOR EACH ROW WHEN(false) EXECUTE FUNCTION public._ss_retention_content_row_guard()`],
          ['128 wrong function',`DROP TRIGGER aa_retention_content_row_guard ON public.sessions;
            CREATE TRIGGER aa_retention_content_row_guard BEFORE INSERT OR UPDATE OF transcript,transcript_state,user_id,status,created_at,engine,engine_version,model_name,product ON public.sessions
              FOR EACH ROW EXECUTE FUNCTION public._ss_retention_expired_derived_guard()`],
          ['128 wrong UPDATE columns',`DROP TRIGGER aa_retention_content_row_guard ON public.sessions;
            CREATE TRIGGER aa_retention_content_row_guard BEFORE INSERT OR UPDATE OF transcript ON public.sessions
              FOR EACH ROW EXECUTE FUNCTION public._ss_retention_content_row_guard()`],
          ['128 wrong row mode',`DROP TRIGGER aa_retention_content_row_guard ON public.sessions;
            CREATE TRIGGER aa_retention_content_row_guard BEFORE INSERT OR UPDATE OF transcript,transcript_state,user_id,status,created_at,engine,engine_version,model_name,product ON public.sessions
              FOR EACH STATEMENT EXECUTE FUNCTION public._ss_retention_content_row_guard()`],
          ['128 expiry grants exposed','GRANT SELECT ON public.transcript_retention_expiry_grants TO service_role'],
          ['128 expiry column exposed','GRANT SELECT(capture_id) ON public.transcript_retention_expiry_grants TO authenticated'],
        ];
        for(const [name,mutation] of drift) {
          await db.exec(`BEGIN; SET ROLE closure_owner; ${mutation};`);
          try {
            const actual=await catalog(after);
            expect(()=>assertC1Catalog(actual,after,prior)).toThrow(/C1 catalog mismatch/);
            console.info(JSON.stringify({c1CatalogDrift:name,version,status:'REFUSED'}));
          }
          finally {await db.exec('ROLLBACK; RESET ROLE;');}
        }
        expect(assertC1Catalog(await catalog(after),after,prior).passed).toBe(true);
      }
      const contract=c1Contract(root,'after',C1_VERSIONS[1]);
      for(const mutation of [
        'ALTER FUNCTION public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text) SECURITY INVOKER',
        'GRANT SELECT ON public.session_progress_content_evidence TO service_role',
        'ALTER TABLE public.sessions DISABLE TRIGGER aa_retention_content_row_guard',
      ]) {
        await db.exec(`BEGIN; SET ROLE closure_owner; ${mutation};`);
        try {const actual=await catalog(contract);expect(()=>assertC1Catalog(actual,contract,prior)).toThrow(/C1 catalog mismatch/);}
        finally {await db.exec('ROLLBACK; RESET ROLE;');}
      }
      expect(assertC1Catalog(await catalog(contract),contract,prior).passed).toBe(true);
    } finally {await db.close();}
  },60000);
  it('pins both source files and parses every declared target function',()=>{
    for(const [index,version] of C1_VERSIONS.entries()) {
      const pin=EXACT_MIGRATION_ALLOWLIST.find(row=>row.version===version);
      const source=readFileSync(`backend/supabase/migrations/${pin.file}`,'utf8');
      expect(createHash('sha256').update(source).digest('hex')).toBe(pin.sha256);
      expect(functionDefinitions(source)).toHaveLength(index===0?7:14);
    }
  });
  it('requires reviewed predecessor bodies, absence of future objects, and ordered127→128 states',()=>{
    const before127=c1Contract(root,'before',C1_VERSIONS[0]);
    const after127=c1Contract(root,'after',C1_VERSIONS[0]);
    const before128=c1Contract(root,'before',C1_VERSIONS[1]);
    const after128=c1Contract(root,'after',C1_VERSIONS[1]);
    expect(before127.stage).toBe(0);expect(after127.stage).toBe(1);expect(after128.stage).toBe(2);
    expect(after127.functions).toEqual(before128.functions);
    expect(before127.functions.some(row=>row.expected===null)).toBe(true);
    expect(after128.functions.every(row=>row.expected!==null)).toBe(true);
    // The signature must be checked for absence; the not-yet-installed function must never be called.
    expect(c1CatalogQuery(before127).sql).toContain("to_regprocedure('public.retention_content_free_compatible()') IS NULL");
    expect(c1CatalogQuery(before127).sql).not.toMatch(/(?:AND|SELECT)\s+public\.retention_content_free_compatible\(\)/);
    expect(c1CatalogQuery(after128).sql).toContain("'retention-pins'");
  });
  it('accepts complete boolean catalog proof but refuses missing/duplicated/false/null rows and changed activation',()=>{
    for(const version of C1_VERSIONS) {
      const before=c1Contract(root,'before',version),after=c1Contract(root,'after',version);
      const prior={version,targetSha256:before.targetSha256,catalog:witness(before)};
      const current=witness(after);
      expect(assertC1Catalog(current,after,prior).passed).toBe(true);
      for(const mutate of [value=>value.checks.pop(),value=>value.checks.push(value.checks[0]),
        value=>{value.checks[0].ok=false;},value=>{value.checks[0].ok=null;},
        value=>{value.activation[0].activated_at=null;},value=>{delete value.activation[0].activated_at;}]) {
        const changed=structuredClone(current);mutate(changed);
        expect(()=>assertC1Catalog(changed,after,prior)).toThrow();
      }
      expect(()=>assertC1Catalog(current,after,{...prior,targetSha256:'0'.repeat(64)})).toThrow();
      for(const missing of [undefined,null,{}, {...prior,catalog:null}])expect(()=>assertC1Catalog(current,after,missing)).toThrow();
      expect(()=>c1Contract(root,'after','unselected')).toThrow();
    }
  });
});

describe('migration 129 exact apply (completion billing settlement): out of order, isolated, refund held', () => {
    const settlement = '20261027192550';
    const refund = '20261112130000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: settlement });
    const index = EXACT_MIGRATION_ALLOWLIST.findIndex(({ version }) => version === settlement);
    const list = (settlementApplied = false, refundApplied = false) => [
        matched, ' 20260812002000 | 20260812002000 | applied',
        ...EXACT_MIGRATION_ALLOWLIST.filter(({ version }) => version !== refund).map(({ version }, i) => i < index || (i === index && settlementApplied)
            ? ` ${version} | ${version} | applied` : ` ${version} |                | pending`),
        refundApplied ? ` ${refund} | ${refund} | applied` : ` ${refund} | | pending`,
    ].join('\n');

    it('is pushed with an isolated --include-all, disclosed in the phrase, after every earlier allowlisted target', () => {
        expect(index).toBe(EXACT_MIGRATION_ALLOWLIST.length - 40); // before the five coaching and two privacy targets, then the coaching fallback, #1900, #2079, #2090, app-instance, J5.c, the J6 handoff, the J7.c fence-open lock, the J7.c recovery, its one pin repair and that repair's lint fix, never-billed deletion, with activation last
        expect(config.requiresIncludeAll).toBe(true);
        expect(expectedAuthorizationPhrase('a'.repeat(40), config)).toContain('USING ISOLATED --include-all');
        expect(config.requiredAppliedVersions.at(-1)).toBe('20261119200000');
        expect(config.excludedMigrations.map(({ version }) => version)).toEqual(['20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261128220000', '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', refund, '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000', '20260812042000']);
        expect(config.excludedMigrations.find(({ version }) => version === refund)?.mustRemainPending).toBe(true);
    });

    it('applies only 129: the dry run may name nothing else, and the refund follow-up must stay pending', () => {
        expect(assertBeforeApply(list(), config).pending).toEqual([settlement, '20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261128220000', '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000', '20260812042000', refund]);
        expect(assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}`, config)).toEqual({ files: [config.targetFile] });
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}\n • 20261112130000_stripe_refund_followups.sql`, config)).toThrow();
        expect(() => assertExactDryRun('Would push these migrations:\n • 20261112130000_stripe_refund_followups.sql', config)).toThrow();
        expect(() => assertBeforeApply(list(false, true), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(list(true), config)).toThrow();
        expect(assertAfterApply(list(), list(true), config)).toEqual({
            pending: ['20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261128220000', '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000', '20260812042000', refund], appliedDelta: `${settlement}:pending->applied`,
        });
        expect(() => assertAfterApply(list(), list(true, true), config)).toThrow();
    });
});

it('coaching readiness applies only itself and preserves existing completion billing status', () => {
    const version = '20261126005433', billing = '20261027192550', refund = '20261112130000', qualification = '20261128220000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toContain('20261119200000');
    expect(config.requiredAppliedVersions).not.toContain(billing);
    for (const billingApplied of [false, true]) {
        const installed = new Set([...config.requiredAppliedVersions, '20260812042000', ...(billingApplied ? [billing] : [])]);
        const ledger = [matched, '20260812002000 | 20260812002000 |',
            ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== refund).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
            `${refund} | |`,
        ].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
        const next = ['20261127144500', '20261127210000', '20261129190000', '20261129230000', qualification, '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000'];
        const pending = billingApplied ? [version, ...next, refund] : [billing, version, ...next, refund];
        expect(assertBeforeApply(ledger, config).pending).toEqual(pending);
        expect(ledgerAwareConfig(ledger, config).excludedMigrations.map(row => row.version))
            .toEqual(billingApplied ? [...next.slice(0, -5), refund, ...next.slice(-5)] : [...next.slice(0, -5), refund, ...next.slice(-5), billing]);
        expect(assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}`, config).files).toEqual([config.targetFile]);
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}\n • ${refund}_stripe_refund_followups.sql`, config)).toThrow();
        const after = ledger.replace(`${version} |  |`, `${version} | ${version} |`);
        expect(assertAfterApply(ledger, after, config).appliedDelta).toBe(`${version}:pending->applied`);
    }
});


it('requires the existing readiness ledger and its own catalog postflight for coaching checks', () => {
    const version = '20261127144500';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toContain('20261126005433');
    expect(config.requiredAppliedVersions).not.toContain('20261027192550');
    const targetFile = config.targetFile.replace(/\.sql$/, '');
    const terminal = (postflights) => assertTerminalOutcome({ apply: 'success', verify: 'success', lint: 'success',
        targetFile, postflights });
    expect(() => terminal({})).toThrow();
    expect(() => terminal({ postflight_20261127144500: 'failure' })).toThrow();
    expect(terminal({ postflight_20261127144500: 'success' }).terminal).toBe('success');
});

it('2026-11-30 Claude path: the coaching targets accept the real Production pending set with the single-use qualification withheld', () => {
    // Run 46334949434 refused 20261129190000 at pre-apply on exactly this pending set: the #2005 qualification (20261128220000)
    // was pending but not a reviewed exclusion. It depends on withheld 129, so every coaching target must leave it pending.
    const refund = '20261112130000', qualification = '20261128220000';
    for (const [version, later] of [['20261129190000', ['20261129230000']], ['20261129230000', []]]) {
        const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
        const held = config.excludedMigrations.find(row => row.version === qualification);
        expect(held).toEqual({ version: qualification, file: '20261128220000_account_completion_qualification_single_use.sql',
            sha256: 'bdedf4d20fa526c5c9db9b2887f0b29b7df37746d855d309a669d7764fbf0ebc', mustRemainPending: true });
        const installed = new Set([...config.requiredAppliedVersions, '20260812042000', '20261027192550']);
        const rows = (extra = []) => [matched, '20260812002000 | 20260812002000 |',
            ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== refund && (row.version !== qualification || !extra.some(line => line.startsWith(qualification))))
                .map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
            `${refund} | |`, ...extra,
        ].filter((row, i, all) => all.indexOf(row) === i);
        const ledger = rows().join('\n');
        expect(assertBeforeApply(ledger, config).pending).toEqual([version, ...later, qualification, '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000', refund]);
        // Each target selects only its own file; the qualification (or the other Claude migration) in the push set is refused.
        expect(assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}`, config).files).toEqual([config.targetFile]);
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}\n • 20261128220000_account_completion_qualification_single_use.sql`, config)).toThrow(/target-only/);
        // The later coaching fallback (20261204120000) and #1900 (20261205030000) are their own targets too and are refused in
        // either push set.
        for (const other of [...later, '20261204120000', '20261205030000', '20261205160000', '20261207140000']) {
            const otherFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === other).file;
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}\n • ${otherFile}`, config)).toThrow(/target-only/);
        }
        // After its apply, only its own row moved; the qualification is still pending.
        const after = ledger.replace(`${version} |  |`, `${version} | ${version} |`);
        expect(assertAfterApply(ledger, after, config).appliedDelta).toBe(`${version}:pending->applied`);
        expect(parseMigrationList(after).find(row => row.local === qualification).remote).toBeNull();
        // Negative controls: the qualification applied is refused (it must remain pending); any other pending migration is
        // still refused by name; and the qualification absent from the source is refused.
        expect(() => assertBeforeApply(rows([`${qualification} | ${qualification} |`]).join('\n'), config)).toThrow(/withheld migration 20261128220000 must remain pending/);
        expect(() => assertBeforeApply(rows([`${qualification} | |`, '20261201000000 | |']).join('\n'), config)).toThrow(/refused, not selected: 20261201000000/);
        expect(() => assertBeforeApply(rows().filter(line => !line.startsWith(qualification)).join('\n'), config)).toThrow(/20261128220000 is absent/);
    }
    // Other targets may recognize the privacy migrations in either ledger state without applying them.
    for (const target of SELECTABLE_MIGRATION_TARGETS.filter(row => !['20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261203180000'].includes(row.version))) {
        expect(resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version }).excludedMigrations.find(row => row.version === qualification)?.mustRemainPending).not.toBe(true);
    }
});

it('requires the canary observer postflight without changing the scheduled canary', () => {
    const version = '20261209023000';
    const observer = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    const migration = readFileSync(resolve('backend/supabase/migrations', observer.targetFile), 'utf8');
    const sqlPrerequisites = [...migration.matchAll(/'(\d{14})'/g)].map((match) => match[1]);
    expect([...observer.requiredAppliedVersions].sort()).toEqual(sqlPrerequisites.sort());
    expect(observer.requiredAppliedVersions).not.toContain(version);
    expect(observer.excludedMigrations.some((row) => row.version === '20261112130000' && row.mustRemainPending)).toBe(true);
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const job = workflow.jobs['apply-one-allowlisted-migration'];
    expect(job.environment).toBe('production-db');
    expect(job.steps.find((step) => step.id === 'connectivity_preflight').if).toContain(version);
    const postflight = job.steps.find((step) => step.id === `postflight_${version}`);
    expect(postflight.if).toContain(version);
    expect(postflight.run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/canary-readiness-db-postflight.sql');
    const terminal = { apply: 'success', verify: 'success', lint: 'success', targetFile: observer.targetFile };
    expect(() => assertTerminalOutcome({ ...terminal, postflights: {} })).toThrow(/postflight/);
    expect(() => assertTerminalOutcome({ ...terminal, postflights: { [`postflight_${version}`]: 'failure' } })).toThrow(/postflight/);
    expect(() => assertTerminalOutcome({ ...terminal, postflights: { [`postflight_${version}`]: 'success' } })).not.toThrow();

    const refreshVersion = '20261219020000';
    const refresh = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: refreshVersion });
    const refreshSql = readFileSync(resolve('backend/supabase/migrations', refresh.targetFile), 'utf8');
    const fullProductSet = [...refreshSql.matchAll(/'(\d{14})'/g)].map(match => match[1]);
    expect(fullProductSet).toHaveLength(57);
    expect([...refresh.requiredAppliedVersions].sort()).toEqual([...fullProductSet, version].sort());
    expect(job.steps.find(step => step.id === 'connectivity_preflight').if).toContain(refreshVersion);
    const refreshPostflight = job.steps.find(step => step.id === `postflight_${refreshVersion}`);
    expect(refreshPostflight.if).toContain(refreshVersion);
    expect(refreshPostflight.run).toContain('scripts/canary-readiness-refresh-db-postflight.sql');
    const refreshTerminal = { ...terminal, targetFile: refresh.targetFile };
    const key = `postflight_${refreshVersion}`;
    expect(() => assertTerminalOutcome({ ...refreshTerminal, postflights: {} })).toThrow(/postflight/);
    expect(() => assertTerminalOutcome({ ...refreshTerminal, postflights: { [key]: 'failure' } })).toThrow(/postflight/);
    expect(() => assertTerminalOutcome({ ...refreshTerminal, postflights: { [key]: 'success' } })).not.toThrow();
});

// Run 51359591563: the workflow passed postflight_20261222160000 to the terminal step, but the gate list did not
// register it, so the terminal assertion threw on an applied, verified migration. Every key the workflow reports must
// be a registered gate, and the terminal assertion must still refuse an unknown key (fail-closed is unchanged).
describe('terminal postflight keys: the workflow and the registered gates agree', () => {
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const steps = Object.values(workflow.jobs).find(job => job.steps?.some(step => step.id === 'apply')).steps;
    const terminal = steps.find(step => step.id === 'terminal');
    const passed = [...terminal.run.matchAll(/"(postflight_[0-9a-z_]+)=\$\{\{ steps\.\1\.outcome \}\}"/g)].map(m => m[1]);
    const registered = TARGET_POSTFLIGHT_GATES.map(gate => gate.id);

    it('reports only registered gates, and every reported gate has a step with that id', () => {
        expect(passed.length).toBeGreaterThan(0);
        expect(new Set(passed).size).toBe(passed.length);
        expect(passed.filter(key => !registered.includes(key))).toEqual([]);
        for (const key of passed) expect(steps.some(step => step.id === key)).toBe(true);
    });

    it.each(['20261222160000', '20261223020000'])('finishes %s only on its own postflight, with the workflow\'s exact key set', version => {
        const targetFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;
        const key = `postflight_${version}`;
        const gate = TARGET_POSTFLIGHT_GATES.find(g => g.id === key);
        expect(gate).toBeDefined();
        expect(targetFile.includes(gate.targetFile)).toBe(true);
        const base = { apply: 'success', verify: 'success', lint: 'success', targetFile };
        const outcomes = Object.fromEntries(passed.map(id => [id, 'skipped']));
        for (const value of ['', 'skipped', 'failure', 'cancelled']) {
            expect(() => assertTerminalOutcome({ ...base, postflights: { ...outcomes, [key]: value } })).toThrow();
        }
        expect(assertTerminalOutcome({ ...base, postflights: { ...outcomes, [key]: 'success' } }).enforcedPostflights).toEqual([key]);
    });

    it.each([['20261222160000', '20261223020000'], ['20261223020000', '20261222160000']])(
        'refuses %s finished on %s\'s evidence (mismatched postflight fails closed)', (version, other) => {
        const targetFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;
        const outcomes = Object.fromEntries(passed.map(id => [id, 'skipped']));
        const base = { apply: 'success', verify: 'success', lint: 'success', targetFile };
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...outcomes, [`postflight_${other}`]: 'success' } }))
            // Either refusal is fail-closed; which fires first depends only on registration order.
            .toThrow(new RegExp(`applicable postflight postflight_${version} outcome is skipped|postflight postflight_${other} ran \\(success\\) for a target it does not verify`));
        const withoutOwn = Object.fromEntries(Object.entries(outcomes).filter(([id]) => id !== `postflight_${version}`));
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...withoutOwn, [`postflight_${other}`]: 'success' } }))
            // Either refusal is fail-closed; which fires first depends only on registration order.
            .toThrow(new RegExp(`applicable postflight postflight_${version} outcome is missing|postflight postflight_${other} ran \\(success\\) for a target it does not verify`));
        // Own success alongside the other target's success is drift, not success.
        expect(() => assertTerminalOutcome({ ...base, postflights: { ...outcomes, [`postflight_${version}`]: 'success', [`postflight_${other}`]: 'success' } }))
            .toThrow(new RegExp(`postflight postflight_${other} ran \\(success\\) for a target it does not verify`));
    });

    it('maps each deletion target to exactly its own gate', () => {
        for (const version of ['20261222160000', '20261223020000']) {
            const targetFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file;
            const matching = TARGET_POSTFLIGHT_GATES.filter(gate => targetFile.includes(gate.targetFile)).map(gate => gate.id);
            expect(matching).toEqual([`postflight_${version}`]);
        }
    });

    it('still refuses an unregistered key (fail-closed)', () => {
        const targetFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === '20261222160000').file;
        const outcomes = Object.fromEntries(passed.map(id => [id, 'skipped']));
        expect(() => assertTerminalOutcome({ apply: 'success', verify: 'success', lint: 'success', targetFile,
            postflights: { ...outcomes, postflight_20261222160000: 'success', postflight_29991231000000: 'success' } }))
            .toThrow(/unknown postflight gate 'postflight_29991231000000'/);
    });
});

it('weekly-only goal grant is an independent target with exact preflight and terminal postflight', () => {
    const version = '20261224025117';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toEqual(['20260812002000','20261114170000']);
    expect(config.requiresIncludeAll).toBe(false);
    expect(config.targetSha256).toBe(createHash('sha256').update(readFileSync(join('backend/supabase/migrations',config.targetFile))).digest('hex'));
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml','utf8'));
    const steps = workflow.jobs['apply-one-allowlisted-migration'].steps;
    const pre = steps.findIndex(step => step.name === 'Verify the exact weekly goal baseline (read-only)');
    const revalidate = steps.findIndex(step => step.name === 'Revalidate main IMMEDIATELY before the irreversible apply');
    const apply = steps.findIndex(step => step.id === 'apply');
    const after = steps.findIndex(step => step.id === 'postflight_20261224025117');
    expect(pre).toBeGreaterThan(steps.findIndex(step => step.id === 'connectivity_preflight'));
    expect(pre).toBeLessThan(revalidate);
    expect(revalidate+1).toBe(apply);
    expect(after).toBeGreaterThan(apply);
    expect(steps[pre].if).toBe("${{ steps.contract.outputs.target_version == '20261224025117' }}");
    expect(steps[pre].run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/goal-sync-db-preflight.sql');
    expect(steps[pre]['continue-on-error']).not.toBe(true);
    expect(steps[after].run).toContain('psql -X -v ON_ERROR_STOP=1 -qtA -f scripts/goal-sync-db-postflight.sql');
    expect(steps[after].if).toContain("steps.apply.outcome == 'success'");
    const terminal = postflights => assertTerminalOutcome({apply:'success',verify:'success',lint:'success',targetFile:config.targetFile,postflights});
    expect(() => terminal({})).toThrow();
    expect(() => terminal({postflight_20261224025117:'failure'})).toThrow();
    expect(terminal({postflight_20261224025117:'success'}).terminal).toBe('success');
});

it('#2079 exact apply keeps unrelated migrations excluded and requires its own read-only pre/postflight', () => {
    const version = '20261224154000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toEqual(expect.arrayContaining(['20261219210000', '20261219235500']));
    expect(config.excludedMigrations.map(m => m.version)).toEqual(expect.arrayContaining(['20261222160000','20261223020000','20261224025117']));
    expect(config.appliedFirst).toBeUndefined();
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const steps = workflow.jobs['apply-one-allowlisted-migration'].steps;
    const pre = steps.findIndex(step => step.name === 'Verify the exact trial Retry Save predecessor (read-only)');
    const apply = steps.findIndex(step => step.id === 'apply');
    const post = steps.findIndex(step => step.id === 'postflight_20261224154000');
    expect(pre).toBeGreaterThanOrEqual(0);
    expect(pre).toBeLessThan(apply);
    expect(post).toBeGreaterThan(apply);
    expect(steps[pre].run).toContain('scripts/trial-retry-save-db-preflight.sql');
    expect(steps[post].run).toContain('scripts/trial-retry-save-db-postflight.sql');
    expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: 'postflight_20261224154000', targetFile: '20261224154000_trial_retry_save_same_admission_2079' });
});

it('one coaching generation per take: exact apply needs only the admission it replaces, with its own read-only pre/postflight', () => {
    const version = '20261224230000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toEqual(['20260812002000', '20261019202856']);
    expect(config.excludedMigrations.map(m => m.version)).toEqual(expect.arrayContaining(['20261222160000', '20261223020000', '20261224025117', '20261224154000']));
    expect(config.appliedFirst).toBeUndefined();
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const steps = workflow.jobs['apply-one-allowlisted-migration'].steps;
    const pre = steps.findIndex(step => step.name === 'Verify the exact coaching admission predecessor (read-only)');
    const apply = steps.findIndex(step => step.id === 'apply');
    const post = steps.findIndex(step => step.id === `postflight_${version}`);
    expect(pre).toBeGreaterThanOrEqual(0);
    expect(pre).toBeLessThan(apply);
    expect(post).toBeGreaterThan(apply);
    expect(steps[pre].run).toContain('scripts/one-coaching-generation-db-preflight.sql');
    expect(steps[post].run).toContain('scripts/one-coaching-generation-db-postflight.sql');
    expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${version}`, targetFile: '20261224230000_one_coaching_generation_per_take' });
});

it('charged coaching day: exact apply needs only the wrapper migration whose counting function it replaces, with its own read-only pre/postflight', () => {
    const version = '20261225100000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toEqual(['20260812002000', '20261114170000']);
    expect(config.excludedMigrations.map(m => m.version)).toEqual(expect.arrayContaining(['20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000']));
    expect(config.appliedFirst).toBeUndefined();
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const steps = workflow.jobs['apply-one-allowlisted-migration'].steps;
    const pre = steps.findIndex(step => step.name === 'Verify the exact coaching allowance predecessor (read-only)');
    const apply = steps.findIndex(step => step.id === 'apply');
    const post = steps.findIndex(step => step.id === `postflight_${version}`);
    expect(pre).toBeGreaterThanOrEqual(0);
    expect(pre).toBeLessThan(apply);
    expect(post).toBeGreaterThan(apply);
    expect(steps[pre].run).toContain('scripts/coaching-charged-day-db-preflight.sql');
    expect(steps[post].run).toContain('scripts/coaching-charged-day-db-postflight.sql');
    expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${version}`, targetFile: '20261225100000_coaching_quota_charged_day' });
});

it('Focus point deciding check: exact apply needs only the partial-coverage migration whose finalize body it replaces, with its own read-only pre/postflight', () => {
    const version = '20261225140000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toEqual(['20260812002000', '20261127210000']);
    expect(config.excludedMigrations.map(m => m.version)).toEqual(expect.arrayContaining(['20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000']));
    expect(config.appliedFirst).toBeUndefined();
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const steps = workflow.jobs['apply-one-allowlisted-migration'].steps;
    const pre = steps.findIndex(step => step.name === 'Verify the exact Focus Points finalize predecessor (read-only)');
    const apply = steps.findIndex(step => step.id === 'apply');
    const post = steps.findIndex(step => step.id === `postflight_${version}`);
    expect(pre).toBeGreaterThanOrEqual(0);
    expect(pre).toBeLessThan(apply);
    expect(post).toBeGreaterThan(apply);
    expect(steps[pre].run).toContain('scripts/focus-point-decided-by-db-preflight.sql');
    expect(steps[post].run).toContain('scripts/focus-point-decided-by-db-postflight.sql');
    expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${version}`, targetFile: '20261225140000_focus_point_decided_by' });
});

it('transcript points: exact apply needs only the privacy choices they check, with its own read-only pre/postflight', () => {
    const version = '20261227180000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toEqual(['20260812002000', '20261117105700']);
    expect(config.excludedMigrations.map(m => m.version)).toEqual(expect.arrayContaining(['20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000']));
    expect(config.appliedFirst).toBeUndefined();
    const workflow = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
    const steps = workflow.jobs['apply-one-allowlisted-migration'].steps;
    const pre = steps.findIndex(step => step.name === 'Verify that transcript points are not installed yet (read-only)');
    const apply = steps.findIndex(step => step.id === 'apply');
    const post = steps.findIndex(step => step.id === `postflight_${version}`);
    expect(pre).toBeGreaterThanOrEqual(0);
    expect(pre).toBeLessThan(apply);
    expect(post).toBeGreaterThan(apply);
    expect(steps[pre].run).toContain('scripts/transcript-points-db-preflight.sql');
    expect(steps[post].run).toContain('scripts/transcript-points-db-postflight.sql');
    expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${version}`, targetFile: '20261227180000_transcript_points' });
});

it('feedback reply address and paying-customer deletion: each has its own exact apply, prerequisites and read-only check', () => {
    const steps = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8')).jobs['apply-one-allowlisted-migration'].steps;
    const apply = steps.findIndex(step => step.id === 'apply');
    const checked = (version, script) => { const post = steps.findIndex(step => step.id === `postflight_${version}`);
        expect(post).toBeGreaterThan(apply); expect(steps[post].run).toContain(script); expect(steps[post].if).toContain(`== '${version}'`); };
    const reply = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20261227181000' });
    expect(reply.requiredAppliedVersions).toEqual(['20260812002000', '20261114100000']);
    const pre = steps.findIndex(step => step.run?.includes('scripts/feedback-reply-email-db-preflight.sql'));
    expect(pre).toBeGreaterThanOrEqual(0); expect(pre).toBeLessThan(apply);
    checked('20261227181000', 'scripts/feedback-reply-email-db-postflight.sql');
    const paid = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20261227190000' });
    const admission = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: '20261223020000' });
    expect(paid.requiredAppliedVersions).toEqual([...admission.requiredAppliedVersions, '20261223020000']);
    expect(paid.requiredAppliedVersions).toContain('20261222160000');
    expect(paid.excludedMigrations.map(m => m.version)).toEqual(expect.arrayContaining(['20261227180000', '20261227181000']));
    checked('20261227190000', 'scripts/account-deletion-db-postflight.sql');
});

it('refund follow-up signal: out of order after the other four, before later ACL reconciliation, with read-only checks', () => {
    const [refund, admission, points, reply, paid] = ['20261112130000', '20261223020000', '20261227180000', '20261227181000', '20261227190000'];
    const configFor = version => resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    // Production before this release: everything applied except these five.
    const rows = pending => [matched, '20260812002000 | 20260812002000 |',
        ...EXACT_MIGRATION_ALLOWLIST.map(({ version }) => `${version} | ${pending.includes(version) ? '' : version} |`)].join('\n');
    const order = [admission, points, reply, paid, refund, '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000'];
    order.forEach((version, i) => {
        const config = configFor(version);
        const before = rows(order.slice(i));
        expect(assertBeforeApply(before, config).pending.sort()).toEqual(order.slice(i).sort());
        expect(assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}`, config).files).toEqual([config.targetFile]);
        expect(assertAfterApply(before, rows(order.slice(i + 1)), config).appliedDelta).toBe(`${version}:pending->applied`);
        // An update older than what Production already holds is pushed only with the isolated, disclosed --include-all.
        const newestApplied = EXACT_MIGRATION_ALLOWLIST.map(row => row.version).filter(row => !order.slice(i).includes(row)).sort().at(-1);
        expect(config.requiresIncludeAll).toBe(version < newestApplied);
        expect(expectedAuthorizationPhrase('a'.repeat(40), config).includes(' USING ISOLATED --include-all AT ')).toBe(version < newestApplied);
    });
    // The two pushed with --include-all: the push may hold that one file and nothing else, and every other ledger row must read back
    // unchanged, whether it was still waiting or already applied.
    for (const [version, i] of [[admission, 0], [refund, 4]]) {
        const config = configFor(version);
        const before = rows(order.slice(i)), after = rows(order.slice(i + 1));
        for (const extra of [EXACT_MIGRATION_ALLOWLIST.find(row => row.version === (i === 0 ? refund : admission)).file, '20261225140000_focus_point_decided_by.sql']) {
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${config.targetFile}\n • ${extra}`, config)).toThrow(/target-only/);
        }
        const unapplied = after.replace('20261225140000 | 20261225140000 |', '20261225140000 |  |');
        expect(unapplied).not.toBe(after);
        expect(() => assertAfterApply(before, unapplied, config)).toThrow();
        expect(() => assertAfterApply(before, before, config)).toThrow();
    }
    expect(() => assertAfterApply(rows(order), rows(order.slice(2)), configFor(admission))).toThrow();
    // The refund signal cannot go before any of the four, and none of the four can go after it.
    for (const missing of [admission, points, reply, paid]) {
        expect(() => assertBeforeApply(rows([missing, refund]), configFor(refund))).toThrow();
        expect(() => assertBeforeApply(rows(order.slice(order.indexOf(missing)).filter(v => v !== refund)), configFor(missing))).toThrow(/must remain pending/);
    }
    const steps = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8')).jobs['apply-one-allowlisted-migration'].steps;
    const apply = steps.findIndex(step => step.id === 'apply');
    const pre = steps.findIndex(step => step.run?.includes('scripts/stripe-refund-followups-db-preflight.sql'));
    const post = steps.findIndex(step => step.id === `postflight_${refund}`);
    expect(pre).toBeGreaterThanOrEqual(0); expect(pre).toBeLessThan(apply); expect(steps[pre].if).toContain(`== '${refund}'`);
    expect(post).toBeGreaterThan(apply); expect(steps[post].if).toContain(`== '${refund}'`);
    expect(steps[post].run).toContain('scripts/stripe-refund-followups-db-postflight.sql');
    expect(steps.find(step => step.id === 'connectivity_preflight').if).toContain(`target_version == '${refund}'`);
    expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${refund}`, targetFile: '20261112130000_stripe_refund_followups' });
});

it('every target postflight outcome reaches the terminal gate: no line of its command is cut off', () => {
    const steps = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8')).jobs['apply-one-allowlisted-migration'].steps;
    const outcome = id => `"${id}=\${{ steps.${id}.outcome }}"`;
    const commands = steps.map(step => step.run ?? '').filter(run => run.includes('steps.postflight_20261227180000.outcome'))
        .map(run => run.replace(/\\\n\s*/g, ' ').split('\n').find(line => line.includes('steps.postflight_20261224230000.outcome')));
    expect(commands).toHaveLength(1);
    expect(TARGET_POSTFLIGHT_GATES.map(({ id }) => id).filter(id => !commands[0].includes(outcome(id)))).toEqual([]);
});


it('service-only ACL reconciliation requires the reviewed baseline and both read-only checks, with no terminal waiver', () => {
    const version = '20261229210000';
    const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
    expect(config.requiredAppliedVersions).toContain('20261112130000');
    expect(config.requiredAppliedVersions).toContain('20261227190000');
    expect(config.requiresIncludeAll).toBe(false);
    const steps = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8')).jobs['apply-one-allowlisted-migration'].steps;
    const apply = steps.findIndex(step => step.id === 'apply');
    const checks = steps.map((step, index) => ({ step, index })).filter(({ step }) => step.run?.includes('scripts/service-only-rpc-grants-db-verify.sql'));
    expect(checks).toHaveLength(2);
    expect(checks[0].index).toBeLessThan(apply);
    expect(checks[1].index).toBeGreaterThan(apply);
    expect(checks[1].step.id).toBe(`postflight_${version}`);
    expect(checks.every(({ step }) => step['continue-on-error'] !== true)).toBe(true);
    const result = { apply: 'success', verify: 'success', lint: 'success', targetFile: config.targetFile };
    expect(() => assertTerminalOutcome({ ...result, postflights: {} })).toThrow();
    expect(() => assertTerminalOutcome({ ...result, postflights: { [`postflight_${version}`]: 'success' } })).not.toThrow();
});
