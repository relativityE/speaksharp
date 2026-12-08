import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

// Marking a draft Ready must start the full merge-candidate lane by itself. GitHub's default pull_request
// activity types are opened, synchronize and reopened only, so before this trigger a Ready flip ran nothing:
// the PR kept its draft-lane result until an empty commit or a draft→Ready cycle forced a new run.
// The scope job already sends any non-draft pull_request to the full lane, so this trigger is all that's needed.
const ci = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));

describe('ci.yml runs the full lane when a draft is marked Ready', () => {
    it('subscribes to ready_for_review and keeps the default pull_request activity types', () => {
        expect(ci.on.pull_request.types).toEqual(['opened', 'synchronize', 'reopened', 'ready_for_review']);
    });

    it('still targets main only', () => {
        expect(ci.on.pull_request.branches).toEqual(['main']);
    });

    it('classifies the run from the live draft flag, so a Ready PR takes the full lane', () => {
        const steps = ci.jobs.scope.steps;
        for (const id of ['candidate', 'classify']) {
            expect(steps.find((s) => s.id === id).env.IS_DRAFT).toBe('${{ github.event.pull_request.draft || false }}');
        }
    });

    it('a Ready flip shares the PR concurrency group, so it supersedes the draft run instead of running beside it', () => {
        expect(ci.concurrency.group).toMatch(/^ci-\$\{\{ github\.event\.pull_request\.number \|\|/);
        expect(ci.concurrency['cancel-in-progress']).toBe(true);
    });
});
