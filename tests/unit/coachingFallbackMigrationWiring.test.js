// @vitest-environment node
// PO 2026-12-04 coaching fallback: the allowlisted migration 20261204120000 is wired into the one-target exact-apply gate and
// workflow. These are offline contract checks of the checked-in gate, workflow and source bytes; nothing here touches a database.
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
    COACHING_CHAIN,
    COACHING_FALLBACK_MIGRATION,
    SELECTABLE_MIGRATION_TARGETS, EXACT_MIGRATION_ALLOWLIST,
    expectedAuthorizationPhrase,
    resolveExactMigrationConfig,
    TARGET_POSTFLIGHT_GATES,
} from '../../scripts/lib/exactMigrationGate.mjs';

const FALLBACK = '20261204120000';
const APP_INSTANCE = '20261203180000';
const FALLBACK_FILE = '20261204120000_coaching_fallback.sql';
const CHAIN = ['20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000'];
const CLAUDE = '20261129230000';
const QUALIFICATION = '20261128220000';
const RETENTION = '20261129233000';
const BILLING = '20261027192550';
const ACTIVATION = '20260812042000';
const REFUND = '20261112130000';
const GRANTS = '20261229210000'; // service-only routine grants: requires every earlier migration
const FINISHED_ZERO = '20261231140000'; // a finished zero filler count is Progress evidence: requires every earlier migration
const CHARGE_ONCE = '20261231213500'; // one coaching operation costs one daily unit: requires every earlier migration
const ONE_PACE = '20270102140000'; // the all-session pace averages saved paces measured one way: requires every earlier migration
const REMOVE_TRANSCRIPT = '20270102150000'; // one saved transcript removed by its owner: requires every earlier migration
// #1900 (20261205030000) is allowlisted right after the fallback, requires it, and is left as it is by the fallback's apply.
const TAKE_CROSSES_EXPIRY = '20261205030000';
// #2079 (20261205160000) is allowlisted right after #1900 and requires it (and so the fallback too).
const AT_CAP_LEASE = '20261205160000';
// #2090 (20261207140000) is allowlisted right after #2079 and requires it (and so #1900 and the fallback too).
const AT_CAP_FIRST_COMPLETION = '20261207140000';
// J5.c (20261208010000) is allowlisted right after the app-instance migration, requires it and #2090 (and so the whole chain).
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
const matched = ' 20260810120000 | 20260810120000 | 2026-08-10 12:00:00';

const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: FALLBACK });
// Production as of 2026-12-04 (before this target): the chain through Claude, activation and the 129 settlement applied;
// both privacy migrations and the refund follow-up pending.
const productionInstalled = () => new Set([...config.requiredAppliedVersions, ACTIVATION, BILLING]);
const ledger = (installed, { refundApplied = false } = {}) => [matched, '20260812002000 | 20260812002000 |',
    ...EXACT_MIGRATION_ALLOWLIST.filter(row => row.version !== REFUND).map(row => `${row.version} | ${installed.has(row.version) ? row.version : ''} |`),
    refundApplied ? `${REFUND} | ${REFUND} |` : `${REFUND} | |`,
].filter((row, i, rows) => rows.indexOf(row) === i).join('\n');
const applied = (text, version) => text.replace(`${version} |  |`, `${version} | ${version} |`);

describe('coaching fallback migration in the exact allowlist', () => {
    it('pins the checked-in bytes and sits after the privacy targets and before trial activation', () => {
        const bytes = readFileSync(resolve(process.cwd(), 'backend/supabase/migrations', FALLBACK_FILE));
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(COACHING_FALLBACK_MIGRATION.sha256);
        expect(COACHING_FALLBACK_MIGRATION).toMatchObject({ version: FALLBACK, file: FALLBACK_FILE });
        const order = EXACT_MIGRATION_ALLOWLIST.map(({ version }) => version);
        expect(order.indexOf(FALLBACK)).toBe(order.indexOf(RETENTION) + 1);
        expect(order.indexOf(TAKE_CROSSES_EXPIRY)).toBe(order.indexOf(FALLBACK) + 1);
        expect(order.indexOf(AT_CAP_LEASE)).toBe(order.indexOf(TAKE_CROSSES_EXPIRY) + 1);
        expect(order.indexOf(AT_CAP_FIRST_COMPLETION)).toBe(order.indexOf(AT_CAP_LEASE) + 1);
        expect(order.indexOf(APP_INSTANCE)).toBe(order.indexOf(AT_CAP_FIRST_COMPLETION) + 1);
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
        expect(COACHING_CHAIN.at(-1)).toBe(COACHING_FALLBACK_MIGRATION);
        expect(config).toMatchObject({ targetVersion: FALLBACK, targetFile: FALLBACK_FILE, requiresIncludeAll: false });
        expect(expectedAuthorizationPhrase('a'.repeat(40), config))
            .toBe(`APPLY ${FALLBACK} ${FALLBACK_FILE} SHA256 ${COACHING_FALLBACK_MIGRATION.sha256} AT ${'a'.repeat(40)}`);
    });

    it('requires the whole coaching chain through the Claude provider, and neither the 129 settlement nor any privacy migration', () => {
        for (const version of CHAIN) expect(config.requiredAppliedVersions).toContain(version);
        expect(config.requiredAppliedVersions.at(-1)).toBe(CLAUDE);
        for (const version of [BILLING, QUALIFICATION, RETENTION, ACTIVATION, REFUND]) expect(config.requiredAppliedVersions).not.toContain(version);
        // Billing, activation and both privacy migrations are left as they are; only the refund follow-up must stay pending.
        expect(config.excludedMigrations.map(({ version, mustRemainPending }) => [version, Boolean(mustRemainPending)])).toEqual([
            [TAKE_CROSSES_EXPIRY, false], [AT_CAP_LEASE, false], [AT_CAP_FIRST_COMPLETION, false], [APP_INSTANCE, false], [CLOSED_TAB, false], [CANARY_OBSERVER, false], [J6_HANDOFF, false], [FENCE_OPEN_LOCK, false], [RECOVERY, false], [REPIN, false], [TYPED, false], [CANARY_REFRESH, false], [J1E_RECOVERY, false], [REFUSED_SAVE, false], [NEVER_BILLED, false], [DELETION_ADMISSION, false], [GOAL_SYNC, false], [TRIAL_RETRY_SAVE, false], [ONE_GENERATION, false], [CHARGED_DAY, false], [DECIDED_BY, false], [TRANSCRIPT_POINTS, false], [FEEDBACK_REPLY, false], [PAID_DELETION, false], [REFUND, true], [GRANTS, false], [FINISHED_ZERO, false], [CHARGE_ONCE, false], [ONE_PACE, false], [REMOVE_TRANSCRIPT, false], [ACTIVATION, false], [BILLING, false], [QUALIFICATION, false], [RETENTION, false],
        ]);
    });

    it('accepts the real Production pending set and moves only its own row', () => {
        const before = ledger(productionInstalled());
        expect(assertBeforeApply(before, config).pending).toEqual([QUALIFICATION, RETENTION, FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
        expect(assertExactDryRun(`Would push these migrations:\n • ${FALLBACK_FILE}`, config)).toEqual({ files: [FALLBACK_FILE] });
        const after = applied(before, FALLBACK);
        expect(assertAfterApply(before, after, config)).toEqual({ pending: [QUALIFICATION, RETENTION, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND], appliedDelta: `${FALLBACK}:pending->applied` });
        // Any other row moving with it is refused.
        expect(() => assertAfterApply(before, applied(after, QUALIFICATION), config)).toThrow();
    });

    it('is independent of the privacy rollout: either privacy migration applied or pending is accepted and left as it is', () => {
        for (const privacy of [[QUALIFICATION], [QUALIFICATION, RETENTION]]) {
            const before = ledger(new Set([...productionInstalled(), ...privacy]));
            const left = [QUALIFICATION, RETENTION].filter(version => !privacy.includes(version));
            expect(assertBeforeApply(before, config).pending).toEqual([...left, FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
            expect(assertAfterApply(before, applied(before, FALLBACK), config).appliedDelta).toBe(`${FALLBACK}:pending->applied`);
        }
        // With the 129 settlement still pending too, it is left pending.
        const noBilling = productionInstalled(); noBilling.delete(BILLING);
        expect(assertBeforeApply(ledger(noBilling), config).pending).toEqual([BILLING, QUALIFICATION, RETENTION, FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
    });

    it('refuses to run before the Claude provider, after the refund follow-up, or with any other file in the push set', () => {
        const withoutClaude = productionInstalled(); withoutClaude.delete(CLAUDE);
        expect(() => assertBeforeApply(ledger(withoutClaude), config)).toThrow();
        expect(() => assertBeforeApply(ledger(productionInstalled(), { refundApplied: true }), config)).toThrow(/must remain pending/);
        expect(() => assertBeforeApply(applied(ledger(productionInstalled()), FALLBACK), config)).toThrow();
        for (const other of [QUALIFICATION, RETENTION, ACTIVATION, CLAUDE, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, CLOSED_TAB]) {
            const otherFile = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === other).file;
            expect(() => assertExactDryRun(`Would push these migrations:\n • ${FALLBACK_FILE}\n • ${otherFile}`, config)).toThrow(/target-only/);
        }
        expect(() => assertExactDryRun(`Would push these migrations:\n • ${FALLBACK_FILE}\n • ${REFUND}_stripe_refund_followups.sql`, config)).toThrow();
    });

    it('leaves the privacy rollout applicable after it: both privacy targets sort before it and push from an isolated --include-all', () => {
        // `supabase db push` refuses a pending file that sorts before applied history unless --include-all is given, and the
        // workflow adds that flag only when the target's config requires it. Both privacy versions sort before the fallback.
        for (const version of [QUALIFICATION, RETENTION]) {
            expect(version < FALLBACK).toBe(true);
            const privacy = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version });
            expect(privacy.requiresIncludeAll).toBe(true);
            expect(expectedAuthorizationPhrase('a'.repeat(40), privacy)).toContain(' USING ISOLATED --include-all AT ');
        }
        // Production's pending set, the fallback applied first, then qualification, then retention: each moves only its own row.
        const afterFallback = applied(ledger(productionInstalled()), FALLBACK);
        const q = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: QUALIFICATION });
        expect(assertBeforeApply(afterFallback, q).pending).toEqual([QUALIFICATION, RETENTION, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
        const afterQualification = applied(afterFallback, QUALIFICATION);
        expect(assertAfterApply(afterFallback, afterQualification, q).appliedDelta).toBe(`${QUALIFICATION}:pending->applied`);
        const r = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: RETENTION });
        expect(assertBeforeApply(afterQualification, r).pending).toEqual([RETENTION, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION, APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, GOAL_SYNC, TRIAL_RETRY_SAVE, ONE_GENERATION, CHARGED_DAY, DECIDED_BY, TRANSCRIPT_POINTS, FEEDBACK_REPLY, PAID_DELETION, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT, REFUND]);
        expect(assertAfterApply(afterQualification, applied(afterQualification, RETENTION), r).appliedDelta).toBe(`${RETENTION}:pending->applied`);
    });

    it('every other target leaves the fallback as it is; only #1900, #2079 and #2090 after it, and the separately staged app-instance and closed-tab checkpoint migrations require it', () => {
        // #1900 follows the whole coaching chain, the fallback included (Production holds it); #2079 follows #1900 and #2090 #2079. No other
        // target requires it.
        const take = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: TAKE_CROSSES_EXPIRY });
        for (const version of [...CHAIN, FALLBACK]) expect(take.requiredAppliedVersions).toContain(version);
        expect(take.requiredAppliedVersions.at(-1)).toBe(FALLBACK);
        expect(take.excludedMigrations.map(row => row.version)).not.toContain(FALLBACK);
        const atCap = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: AT_CAP_LEASE });
        for (const version of [...CHAIN, FALLBACK, TAKE_CROSSES_EXPIRY]) expect(atCap.requiredAppliedVersions).toContain(version);
        expect(atCap.requiredAppliedVersions.slice(-2)).toEqual([FALLBACK, TAKE_CROSSES_EXPIRY]);
        expect(atCap.excludedMigrations.map(row => row.version)).not.toContain(FALLBACK);
        const first = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: AT_CAP_FIRST_COMPLETION });
        for (const version of [...CHAIN, FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE]) expect(first.requiredAppliedVersions).toContain(version);
        expect(first.requiredAppliedVersions.slice(-3)).toEqual([FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE]);
        expect(first.excludedMigrations.map(row => row.version)).not.toContain(FALLBACK);
        for (const target of SELECTABLE_MIGRATION_TARGETS.filter(row => ![FALLBACK, TAKE_CROSSES_EXPIRY, AT_CAP_LEASE, AT_CAP_FIRST_COMPLETION].includes(row.version))) {
            const other = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
            expect(other.requiredAppliedVersions.includes(FALLBACK)).toBe([APP_INSTANCE, CLOSED_TAB, CANARY_OBSERVER, J6_HANDOFF, FENCE_OPEN_LOCK, RECOVERY, REPIN, TYPED, CANARY_REFRESH, J1E_RECOVERY, REFUSED_SAVE, NEVER_BILLED, DELETION_ADMISSION, TRIAL_RETRY_SAVE, PAID_DELETION, REFUND, GRANTS, FINISHED_ZERO, CHARGE_ONCE, ONE_PACE, REMOVE_TRANSCRIPT].includes(target.version));
            // Targets from the coaching chain and later exclude it explicitly; none may force it to stay pending.
            const heldPending = other.excludedMigrations.filter(row => row.version === FALLBACK).map(row => row.mustRemainPending === true);
            expect(heldPending).not.toContain(true);
        }
        for (const version of [QUALIFICATION, RETENTION, ACTIVATION, CLAUDE]) {
            expect(resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version }).excludedMigrations.map(row => row.version)).toContain(FALLBACK);
        }
    });
});

describe('coaching fallback migration in the apply workflow', () => {
    const workflow = yaml.load(readFileSync(resolve(process.cwd(), '.github/workflows/apply-exact-allowlisted-migration.yml'), 'utf8'));
    const job = workflow.jobs['apply-one-allowlisted-migration'];
    const step = id => job.steps.find(entry => entry.id === id);

    it('offers the target and runs its own catalog postflight only for it, through the verified pooler', () => {
        const trigger = workflow.on ?? workflow[true];
        expect(trigger.workflow_dispatch.inputs.target_version.options).toContain(FALLBACK);
        const postflight = step(`postflight_${FALLBACK}`);
        expect(postflight.if).toBe(`\${{ always() && steps.apply.outcome == 'success' && steps.contract.outputs.target_version == '${FALLBACK}' }}`);
        expect(postflight.run).toContain('node scripts/t2-migration-postflight.mjs verify coaching-fallback-release');
        expect(postflight.run).toContain('[ -f "$RUNNER_TEMP/pooler.env" ]');
        expect(postflight.run).toContain('unset DB_URL');
        const password = job.steps.find(entry => entry.name === 'Require existing C1 database password before linked CLI setup');
        expect(password.if).toContain(`inputs.target_version == '${FALLBACK}'`);
        expect(job.steps.some(entry => typeof entry.if === 'string' && entry.if.includes(`steps.contract.outputs.target_version == '${FALLBACK}'`)
            && entry.id !== `postflight_${FALLBACK}`)).toBe(true);
        const terminal = job.steps.find(entry => entry.name === 'Require unambiguous exact-operation success');
        expect(terminal.run).toContain(`"postflight_${FALLBACK}=\${{ steps.postflight_${FALLBACK}.outcome }}"`);
    });

    it('cannot finish green unless its own postflight succeeded', () => {
        expect(TARGET_POSTFLIGHT_GATES).toContainEqual({ id: `postflight_${FALLBACK}`, targetFile: '20261204120000_coaching_fallback' });
        const terminal = postflights => assertTerminalOutcome({ apply: 'success', verify: 'success', lint: 'success',
            targetFile: '20261204120000_coaching_fallback', postflights });
        expect(() => terminal({})).toThrow();
        expect(() => terminal({ [`postflight_${FALLBACK}`]: 'skipped' })).toThrow();
        expect(() => terminal({ [`postflight_${FALLBACK}`]: 'failure' })).toThrow();
        expect(() => terminal({ postflight_20261129230000: 'success' })).toThrow();
        expect(terminal({ [`postflight_${FALLBACK}`]: 'success' }).terminal).toBe('success');
    });
});
