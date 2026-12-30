import { projectReviewedActionPins } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const reviewedPins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const read = (path) => {
    const parsed = parse(readFileSync(path, 'utf8'));
    return path.startsWith('product_release/evidence/') ? projectReviewedActionPins(parsed, reviewedPins) : parsed;
};
const active = read('.github/workflows/diagnostics.yml');

describe('protected two-mode tester audit', () => {
    it('keeps exact original jobs and restricted credentials/outputs while choosing one lane', () => {
        expect(Object.keys(active.on)).toEqual(['workflow_dispatch']);
        expect(active.on.workflow_dispatch.inputs.check.options).toEqual(expect.arrayContaining(['tester-evidence-audit', 'tester-cohort-audit']));
        expect(existsSync('.github/workflows/tester-cohort-audit.yml')).toBe(false);
        for (const id of ['tester-evidence-audit', 'tester-cohort-audit']) {
            const old = read('product_release/evidence/retained/workflow-contracts/' + id + '.yml');
            const { if: guard, needs, ...job } = active.jobs[id];
            expect(needs).toBe('verify-selection');
            expect(guard).toBe("${{ inputs.check == '" + id + "' && github.ref == 'refs/heads/main' }}");
            expect(job).toEqual(old.jobs.audit);
            expect(job.environment).toBe('trusted-main-credentials');
            expect(active.permissions).toEqual(old.permissions);
            for (const [input, definition] of Object.entries(old.on.workflow_dispatch.inputs)) {
                expect(active.on.workflow_dispatch.inputs[input]).toEqual(definition);
            }
        }
    });
});
