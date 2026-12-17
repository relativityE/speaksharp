import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const source = (path) => parse(readFileSync(path, 'utf8'));
const ci = source('.github/workflows/ci.yml');
const files = ['sca.yml', 'no-unaffiliated-domain.yml', '1047-u3-cross-page.yml'];

describe('formerly standalone PR/push evidence jobs', () => {
    it('keeps protected branch check producers and refuses failed moved proof', () => {
        for (const job of ['report', 'exact-head-review-qualification', 'merge-qualification']) {
            expect(Object.entries(ci.jobs).filter(([id, source]) => (source.name ?? id) === job)).toHaveLength(1);
        }
        expect(ci.on.pull_request.branches).toBeUndefined();
        expect(ci.jobs.scope.if).toContain("github.base_ref == 'main'");
        expect(ci.jobs['sca-osv'].if).toContain("github.base_ref == 'main'");
        expect(ci.jobs['domain-zero-reference'].if).not.toContain('github.base_ref');
        expect(ci.jobs['u3-deps-prep'].if).not.toContain('github.base_ref');
        const report = ci.jobs.report;
        const guard = report.steps.find((step) => step.name === 'Enforce Selected Lane');
        for (const id of ['sca-osv', 'domain-zero-reference', 'domain-hosted-config', 'u3-deps-prep', 'cross-page-evidence']) {
            expect(report.needs).toContain(id);
            expect(Object.values(guard.env)).toContain('${{ needs.' + id + '.result }}');
        }
        for (const filename of files) {
            expect(existsSync('.github/workflows/' + filename)).toBe(false);
            expect(existsSync('product_release/evidence/retained/workflow-contracts/' + filename)).toBe(true);
        }
    });

    it('waits for the supplemental jobs audited on a Ready retry before qualifying a merge', () => {
        const merge = ci.jobs['merge-qualification'];
        for (const id of ['sca-osv', 'domain-zero-reference', 'u3-deps-prep', 'cross-page-evidence']) {
            expect(merge.needs).toContain(id);
        }
    });

    it('keeps the SCA and domain proof steps and least privileges', () => {
        const sca = source('product_release/evidence/retained/workflow-contracts/sca.yml');
        const domain = source('product_release/evidence/retained/workflow-contracts/no-unaffiliated-domain.yml');
        const { jobs } = ci;
        expect(jobs['sca-osv'].steps).toEqual(sca.jobs['sca-osv'].steps);
        expect(jobs['domain-zero-reference'].steps).toEqual(domain.jobs.scan.steps);
        expect(jobs['domain-hosted-config'].steps).toEqual(domain.jobs['hosted-config'].steps);
        for (const id of ['sca-osv', 'domain-zero-reference', 'domain-hosted-config', 'u3-deps-prep', 'cross-page-evidence']) {
            expect(jobs[id].permissions).toEqual({ contents: 'read' });
        }
        expect(jobs['domain-hosted-config'].if).toContain("github.ref == 'refs/heads/main'");
        expect(jobs['domain-hosted-config'].if).not.toContain('pull_request');
    });
    it('does not start the review consumer for supplemental-only CI evidence', () => {
        const wf = source('.github/workflows/review-qualification.yml');
        const job = wf.jobs['review-lane-qualification'];
        const condition = job.if.slice(3,-2);
        const qualify = (name, base) => Boolean(runInNewContext(condition, {
            github: { event_name: 'workflow_run', event: { workflow_run: {
                name, pull_requests: [{ number: 12, base: { ref: base } }],
            } } },
        }, { timeout: 100 }));
        expect(qualify('CI - Test Audit','main')).toBe(true);
        expect(qualify('CI - Test Audit','topic')).toBe(false);
        expect(qualify('Review Event','topic')).toBe(true);
        expect(qualify('Unrelated','main')).toBe(false);
        expect(ci.jobs['cross-page-evidence'].env.VITE_SUPABASE_ANON_KEY).toBe('');
        expect(ci.jobs['cross-page-evidence'].steps.filter(step => step.env?.VITE_SUPABASE_ANON_KEY)).toHaveLength(2);
    });

});
