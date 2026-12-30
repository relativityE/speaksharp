import { projectReviewedActionPins } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const reviewedPins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const read = (path) => {
    const parsed = parse(readFileSync(path, 'utf8'));
    return path.startsWith('product_release/evidence/') ? projectReviewedActionPins(parsed, reviewedPins) : parsed;
};
const active = read('.github/workflows/ops-health.yml');
const original = read('product_release/evidence/retained/workflow-contracts/observability-api-smoke.yml');

describe('on-demand observability ingest proofs within Ops Health', () => {
    it('keeps the original three provider proof stages inaccessible to the schedule', () => {
        expect(existsSync('.github/workflows/observability-api-smoke.yml')).toBe(false);
        expect(active.on.workflow_dispatch.inputs.mode.default).toBe('dashboard');
        expect(active.jobs['ops-health'].if).toContain("github.event_name == 'schedule'");
        expect(active.jobs['ops-health'].if).toContain("inputs.mode == 'dashboard'");
        const admission = active.jobs['ingest-proof-admission'];
        expect(admission.if).toBe("${{ github.event_name == 'workflow_dispatch' && inputs.mode == 'ingest-proof' }}");
        expect(admission.steps[0].run).toBe('test "$GITHUB_REF" = \'refs/heads/main\'');
        expect(JSON.stringify(admission)).not.toContain('secrets.');
        for (const [id, expected] of Object.entries(original.jobs)) {
            const { needs, permissions, ...job } = active.jobs[id];
            expect(needs).toBe('ingest-proof-admission');
            expect(permissions).toEqual(original.permissions);
            expect(job).toEqual(expected);
        }
    });
});
