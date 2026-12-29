// @vitest-environment node
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const read = () => readFileSync(new URL('../../.github/workflows/release-record.yml', import.meta.url), 'utf8');

describe('release record workflow', () => {
    // GitHub's workflow_run filter: a completed run starts this workflow only if its workflow name is listed and its
    // head branch matches `branches`. Model that rule on the parsed trigger, then apply the job's own `if:` to what starts.
    const starts = (trigger, run) => trigger.workflows.includes(run.name)
        && (trigger.branches === undefined || trigger.branches.includes(run.head_branch));
    const records = (run) => run.conclusion === 'success' && run.head_branch === 'main'
        && ((run.name === 'CI - Test Audit' && run.event === 'push')
            || (run.name === 'Deliberate production release' && run.event === 'workflow_dispatch'));
    it('starts for both required main paths and never for a PR branch run', () => {
        const trigger = load(read()).on.workflow_run;
        const mainCi = { name: 'CI - Test Audit', event: 'push', head_branch: 'main', conclusion: 'success' };
        const release = { name: 'Deliberate production release', event: 'workflow_dispatch', head_branch: 'main', conclusion: 'success' };
        const prCi = { name: 'CI - Test Audit', event: 'pull_request', head_branch: 'claude/some-change', conclusion: 'success' };
        for (const run of [mainCi, release]) {
            expect(starts(trigger, run)).toBe(true);
            expect(records(run)).toBe(true);
        }
        expect(starts(trigger, prCi)).toBe(false);
        // Negative control: without the branch filter the same PR run starts and is only skipped by the job, which is
        // the empty-run churn this filter removes; the record decision itself is unchanged.
        const { branches, ...unfiltered } = trigger;
        expect(branches).toEqual(['main']);
        expect(starts(unfiltered, prCi)).toBe(true);
        expect(records(prCi)).toBe(false);
    });
    it('runs automatically only after main CI or a production release finishes; read-only token; never deploys', () => {
        const text = read();
        const workflow = load(text);
        expect(Object.keys(workflow.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
        expect(workflow.on.workflow_run).toEqual({
            workflows: ['CI - Test Audit', 'Deliberate production release'], branches: ['main'], types: ['completed'],
        });
        // The trigger filter matches the job's own head_branch condition: PR CI must not start a skipped run.
        expect(workflow.jobs.record.if).toContain("github.event.workflow_run.head_branch == 'main'");
        expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
        expect(Object.keys(workflow.jobs)).toEqual(['record']);
        const job = workflow.jobs.record;
        expect(job.environment).toBeUndefined();
        expect(job.steps[0].with).toEqual({ ref: '${{ github.sha }}', 'fetch-depth': 2, 'persist-credentials': false });
        expect(text).not.toMatch(/secrets\.|vercel deploy|supabase |workflow_call|gh workflow run|git push|GITHUB_OUTPUT|DEPLOY_PRODUCTION/i);
        expect(text).not.toMatch(/check-docs-currency/);
    });

    it('the triggering workflow names match the real workflows', () => {
        const names = ['ci.yml', 'production-release.yml'].map((file) =>
            load(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8')).name);
        expect(names).toEqual(load(read()).on.workflow_run.workflows);
    });

    it('records only a successful main push CI run or a successful main release dispatch', () => {
        const condition = load(read()).jobs.record.if.replace(/\s+/g, ' ');
        for (const clause of [
            "github.ref == 'refs/heads/main'",
            "github.repository == 'relativityE/speaksharp'",
            "github.event.workflow_run.conclusion == 'success'",
            "github.event.workflow_run.head_branch == 'main'",
            'github.event.workflow_run.head_repository.full_name == github.repository',
            "github.event.workflow_run.name == 'CI - Test Audit' && github.event.workflow_run.event == 'push'",
            "github.event.workflow_run.name == 'Deliberate production release' && github.event.workflow_run.event == 'workflow_dispatch'",
        ]) {
            expect(condition).toContain(clause);
        }
    });

    it('documents the exact SHA the source run tested: candidate after CI, live after a release', () => {
        const env = load(read()).jobs.record.env;
        expect(env.OPERATION).toBe('frontend');
        expect(env.EXPECTED_HEAD_SHA).toBe('${{ github.event.workflow_run.head_sha || inputs.expected_head_sha }}');
        expect(env.PHASE.replace(/\s+/g, ' ')).toContain("github.event.workflow_run.name == 'Deliberate production release' && 'live' || 'candidate'");
        expect(env.GH_TOKEN).toBe('${{ github.token }}');
    });

    it('publishes the complete record (HOLD too) to the job summary and a 1-day artifact the release-docs step saves to Git', () => {
        const steps = load(read()).jobs.record.steps;
        const write = steps.find((step) => step.name === 'Write the release record');
        expect(write.run).toContain('set -euo pipefail');
        expect(write.run).toContain('CONTROL_STALE_SHA="$(git rev-parse HEAD^)"');
        expect(write.run).toContain('node scripts/production-release-record.mjs --phase="$PHASE" --format=json --with-controls');
        expect(write.run).toContain('if [ "$status" -ne 0 ] && [ "$status" -ne 1 ] && [ "$status" -ne 3 ]; then exit "$status"; fi');
        expect(write.run).toContain('.record.schemaVersion == 2');
        expect(write.run).toContain('.record.releaseSha == $sha');
        expect(write.run).toContain('(.state == "HOLD" and (.record.reason | type) == "string")');
        // Every uploaded record passes the same validator its saved copy in Git must pass.
        expect(write.run).toContain('node scripts/save-release-record.mjs --check="$record"');
        expect(write.run).toContain('--render="$record"');
        expect(write.run).toContain('GITHUB_STEP_SUMMARY');
        const upload = steps.find((step) => step.uses === 'actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f');
        expect(upload.uses).toBe('actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f');
        expect(upload.with['if-no-files-found']).toBe('error');
        expect(upload.with['retention-days']).toBe(1);
        expect(read()).toContain('node scripts/save-release-record.mjs --run=<this run id>');
    });

    it('every run proves a stale SHA and a missing Edge receipt are held, inside the saved record, or the job fails', () => {
        const steps = load(read()).jobs.record.steps;
        const control = steps.find((step) => step.name === 'Prove a stale SHA and a missing Edge receipt are held');
        expect(control.run).toContain('set -euo pipefail');
        expect(control.run).toContain('.record.controls == {"staleSha": "HELD", "edgeWithoutReceipt": "HELD"}');
        expect(control.run).toContain('exit 1');
        // The control runs last, after the upload: a HOLD record whose check was not held or not verified is still
        // kept (it says so in its controls), and the job still fails. A non-HOLD record with such a check fails the
        // validator in the write step and is never uploaded.
        expect(steps.at(-1)).toBe(control);
        expect(steps.indexOf(steps.find((step) => step.uses === 'actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f'))).toBe(steps.length - 2);
    });
});
