import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const read = (path) => parse(readFileSync(path, 'utf8'));
const active = read('.github/workflows/billing-local-stack-journey.yml');

describe('disposable test-mode journey consolidation', () => {
    it('dispatches exactly one former workload under its original protected environment and serialization', () => {
        const cases = {
            billing: ['billing-local-stack-journey.yml', 'journey'],
            account_deletion: ['account-deletion-local-stack.yml', 'deletion'],
        };
        expect(Object.keys(active.on)).toEqual(['workflow_dispatch']);
        expect(active.on.workflow_dispatch.inputs.lane).toEqual({
            description: 'Run a billing journey, both deletion journeys, or the commercial lifecycle',
            type: 'choice', required: true, default: 'billing', options: [...Object.keys(cases), 'commercial_lifecycle'],
        });
        expect(Object.keys(active.jobs)).toEqual(['journey', 'deletion', 'qualify']);
        for (const [lane, [file, id]] of Object.entries(cases)) {
            const old = read('product_release/archive/workflows/' + file);
            const { if: guard, ...job } = active.jobs[id];
            expect(guard).toBe("${{ inputs.lane == '" + lane + "' }}");
            expect(active.permissions).toEqual(old.permissions);
            expect(active.concurrency).toEqual(old.concurrency);
            expect(job).toEqual(old.jobs[id]);
            expect(job.environment).toBe('billing-local-stack');
            for (const [input, definition] of Object.entries(old.on.workflow_dispatch.inputs).filter(([key]) => key !== 'acknowledge_test_mode')) {
                expect(active.on.workflow_dispatch.inputs[input]).toEqual(definition);
            }
        }
        expect(existsSync('.github/workflows/account-deletion-local-stack.yml')).toBe(false);
        expect(existsSync('.github/workflows/stripe-commercial-lifecycle.yml')).toBe(false);
        const oldCommercial = read('product_release/archive/workflows/stripe-commercial-lifecycle.yml').jobs.qualify;
        const { if: guard, steps, ...settings } = active.jobs.qualify;
        expect(guard).toBe("${{ inputs.lane == 'commercial_lifecycle' }}");
        const { steps: oldSteps, ...oldSettings } = oldCommercial;
        expect(settings).toEqual(oldSettings);
        expect(steps.slice(1)).toEqual(oldSteps.slice(1));
        expect(steps[0].run).toContain('test "$GITHUB_SHA" = "$EXPECTED_SHA"');
        expect(steps[0].run).toContain('if [ "$ACK"');
        expect(steps[0].run).not.toContain('inputs.');

    });
});
