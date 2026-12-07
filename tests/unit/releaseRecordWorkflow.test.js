// @vitest-environment node
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const read = () => readFileSync(new URL('../../.github/workflows/release-record.yml', import.meta.url), 'utf8');

describe('release record workflow', () => {
    it('runs automatically only after main CI or a production release finishes; read-only token; never deploys', () => {
        const text = read();
        const workflow = load(text);
        expect(Object.keys(workflow.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
        expect(workflow.on.workflow_run).toEqual({
            workflows: ['CI - Test Audit', 'Deliberate production release'], types: ['completed'],
        });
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

    it('publishes the record to the job summary and an artifact, and fails on anything but a record or HOLD', () => {
        const steps = load(read()).jobs.record.steps;
        const write = steps.find((step) => step.name === 'Write the release record');
        expect(write.run).toContain('set -euo pipefail');
        expect(write.run).toContain('node scripts/production-release-record.mjs --phase="$PHASE" --format=json');
        expect(write.run).toContain('if [ "$status" -gt 1 ]; then exit "$status"; fi');
        expect(write.run).toContain('.record.releaseSha == $sha');
        expect(write.run).toContain('--render="$record"');
        expect(write.run).toContain('GITHUB_STEP_SUMMARY');
        const upload = steps.at(-1);
        expect(upload.uses).toBe('actions/upload-artifact@v6');
        expect(upload.with['if-no-files-found']).toBe('error');
    });

    it('every run proves a stale SHA and a missing Edge receipt are held, or the job fails', () => {
        const steps = load(read()).jobs.record.steps;
        const control = steps.find((step) => step.name === 'Prove a stale SHA and a missing Edge receipt are held');
        expect(control.run).toContain('set -euo pipefail');
        expect(control.run).toContain('stale="$(git rev-parse HEAD^)"');
        expect(control.run).toContain('"candidate frontend $stale"');
        expect(control.run).toContain('"live edge-functions $EXPECTED_HEAD_SHA"');
        expect(control.run).toContain('[ "$status" -ne 1 ]');
        expect(control.run).toContain(".state == \"HOLD\" and .record == null");
        expect(control.run).toContain('exit 1');
    });
});
