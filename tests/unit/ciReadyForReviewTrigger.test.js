import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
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

    it('keeps build and merge qualification main-only while preserving supplemental PR evidence', () => {
        expect(ci.on.pull_request.branches).toBeUndefined();
        const evaluate = (condition, github, inputs = {}) => runInNewContext(
            condition.replace(/^\$\{\{\s*|\s*\}\}$/g, ''), { github, inputs, always: () => true }, { timeout: 100 });
        const pr = base_ref => ({event_name: 'pull_request', base_ref, ref: 'refs/pull/42/merge'});
        for (const id of ['scope', 'sca-osv', 'merge-qualification']) {
            expect(evaluate(ci.jobs[id].if, pr('main'))).toBe(true);
            expect(evaluate(ci.jobs[id].if, pr('another-branch'))).toBe(false);
            expect(evaluate(ci.jobs[id].if, {event_name:'workflow_dispatch'}, {pr:'42', reviewed_sha:'a'.repeat(40)})).toBe(false);
        }
        for (const id of ['domain-zero-reference', 'u3-deps-prep']) {
            expect(evaluate(ci.jobs[id].if, pr('another-branch'))).toBe(true);
            expect(ci.jobs[id].permissions).toEqual({contents:'read'});
            expect(ci.jobs[id].env.VITE_SUPABASE_ANON_KEY).toBe('');
        }
        expect(evaluate(ci.jobs['domain-hosted-config'].if, pr('another-branch'))).toBe(false);
        expect(ci.jobs.report.env.VITE_SUPABASE_ANON_KEY).toBe('');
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
