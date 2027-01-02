// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { assertBeforeApply, assertExactDryRun, assertAfterApply, resolveExactMigrationConfig,
    ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION as qualification,
    ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION as retention } from '../../scripts/lib/exactMigrationGate.mjs';
import { privacyRolloutCatalogQuery } from '../../scripts/account-closure-privacy-rollout-check.mjs';

const config = target => resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: target.version });
const row = (version, applied = true) => `${version} | ${applied ? version : ''} | `;
function history(installed, pending) {
    return [...installed.map(v => row(v)), ...[...pending, '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000'].map(v => row(v, false))].sort().join('\n');
}
const refund = '20261112130000';
const activation = '20260812042000';
// The coaching fallback (PO 2026-12-04) is allowlisted after both privacy entries and stays pending through this rollout.
const fallback = '20261204120000';
// #1900 (20261205030000) is allowlisted after the fallback and stays pending through this rollout too.
const takeCrossesExpiry = '20261205030000';
// #2079 (20261205160000) is allowlisted after #1900 and stays pending through this rollout too.
const atCapLease = '20261205160000';
// #2090 (20261207140000) is allowlisted after #2079 and stays pending through this rollout too.
const atCapFirstCompletion = '20261207140000';

describe('exact account/privacy rollout', () => {
    it('pins both migrations, requires post-Claude state and never applies them together', () => {
        const q = config(qualification);
        const r = config(retention);
        expect(q.requiredAppliedVersions).toContain('20261027192550');
        expect(q.requiredAppliedVersions).toContain('20261129230000');
        expect(q.requiresIncludeAll).toBe(true);
        expect(r.requiredAppliedVersions).toContain(qualification.version);
        // The coaching fallback (20261204120000) may be applied first, after which retention sorts before applied history.
        expect(r.requiresIncludeAll).toBe(true);
        for (const c of [q, r]) {
            expect(c.excludedMigrations.find(x => x.version === refund)?.mustRemainPending).toBe(true);
            expect(createHash('sha256').update(readFileSync(`backend/supabase/migrations/${c.targetFile}`)).digest('hex'))
                .toBe(c.targetSha256);
            expect(() => assertExactDryRun(` • ${qualification.file}\n • ${retention.file}`, c)).toThrow();
        }
        const start = [...q.requiredAppliedVersions, activation];
        const before = history(start, [refund, qualification.version, retention.version, fallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion]);
        const middle = history([...start, qualification.version], [refund, retention.version, fallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion]);
        const after = history([...start, qualification.version, retention.version], [refund, fallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion]);
        expect(() => assertBeforeApply(before, q)).not.toThrow();
        expect(() => assertBeforeApply(before, r)).toThrow();
        expect(() => assertAfterApply(before, middle, q)).not.toThrow();
        expect(() => assertBeforeApply(middle, r)).not.toThrow();
        expect(() => assertAfterApply(middle, after, r)).not.toThrow();
        expect(() => assertAfterApply(before, after, q)).toThrow();
        expect(() => assertBeforeApply(history([...start, retention.version], [refund, qualification.version, fallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion]), q))
            .toThrow(/must remain pending/);
    });

    it('checks privacy before apply and makes the applicable postflight mandatory', () => {
        const w = yaml.load(readFileSync('.github/workflows/apply-exact-allowlisted-migration.yml', 'utf8'));
        const job = Object.values(w.jobs).find(j => j.steps?.some(s => s.id === 'privacy_preflight'));
        const steps = job.steps;
        const pos = id => steps.findIndex(s => s.id === id);
        expect(pos('privacy_preflight')).toBeGreaterThan(pos('connectivity_preflight'));
        expect(pos('privacy_preflight')).toBeLessThan(pos('apply'));
        const dispatch = w.on.workflow_dispatch.inputs.target_version.options;
        for (const target of [qualification, retention]) {
            const id = `postflight_${target.version}`;
            expect(dispatch).toContain(target.version);
            expect(steps[pos('connectivity_preflight')].if).toContain(target.version);
            expect(steps[pos('privacy_preflight')].if).toContain(target.version);
            expect(pos(id)).toBeGreaterThan(pos('apply'));
            expect(steps[pos(id)].run).toContain(`after ${target.version}`);
            expect(steps[pos('terminal')].run).toContain(`${id}=`);
        }
    });

    it('has only the two named, read-only checks and requires Cron before retention apply', () => {
        expect(() => privacyRolloutCatalogQuery('apply', retention.version)).toThrow();
        expect(() => privacyRolloutCatalogQuery('after', 'unapproved')).toThrow();
        const q = privacyRolloutCatalogQuery('before', qualification.version);
        expect(q).toMatch(/READ ONLY/);
        expect(q).toMatch(/NOT enabled AND scope_digest IS NULL/);
        expect(q).not.toMatch(/FROM cron.job/);
        const before = privacyRolloutCatalogQuery('before', retention.version);
        const after = privacyRolloutCatalogQuery('after', retention.version);
        expect(before).toMatch(/FROM cron.job.+ = 0/);
        expect(after).toMatch(/FROM cron.job.+ = 1/);
        expect(after).toMatch(/schedule='\* \* \* \* \*'/);
    });
});
