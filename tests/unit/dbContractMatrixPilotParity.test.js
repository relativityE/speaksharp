/**
 * Workflow consolidation pilot (two suites). db-contract-matrix.yml replaces progress-matrix.yml and
 * practice-streak-matrix.yml, which are archived verbatim under product_release/archive/workflows/. Consolidation must
 * not change what runs: each new job is the archived `matrix` job carried over exactly (check name, runner, timeout,
 * Postgres 15/16/17 service, version pins, verbatim migration apply and the fail-first SQL falsification), every
 * original trigger path still triggers it, the new file triggers itself, and each suite can still be run manually alone.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

const root = process.cwd();
const read = (p) => yaml.load(readFileSync(resolve(root, p), 'utf8'));
const NEW = '.github/workflows/db-contract-matrix.yml';
const SUITES = [
    { job: 'progress', archived: 'product_release/archive/workflows/progress-matrix.yml', old: '.github/workflows/progress-matrix.yml' },
    { job: 'practice_streak', archived: 'product_release/archive/workflows/practice-streak-matrix.yml', old: '.github/workflows/practice-streak-matrix.yml' },
];
// js-yaml parses the bare `on:` key as boolean true under YAML 1.1 rules.
const triggers = (wf) => wf.on ?? wf[true];
const withoutIf = (job) => Object.fromEntries(Object.entries(job).filter(([key]) => key !== 'if'));

/** The parity rule, kept as a function so the negative control below exercises the same comparison. */
function parityViolations(consolidated, original) {
    const a = JSON.stringify(withoutIf(consolidated));
    const b = JSON.stringify(original);
    return a === b ? [] : ['job differs from the archived original'];
}

describe('DB contract matrix consolidation pilot', () => {
    const wf = read(NEW);

    it('the two originals are archived, not live, and the consolidated workflow exists', () => {
        for (const s of SUITES) {
            expect(existsSync(resolve(root, s.old)), `${s.old} must no longer be a live workflow`).toBe(false);
            expect(existsSync(resolve(root, s.archived)), `${s.archived} must keep the original for provenance`).toBe(true);
        }
    });

    it('each consolidated job is the archived matrix job carried over exactly', () => {
        for (const s of SUITES) {
            const original = read(s.archived).jobs.matrix;
            expect(original, `${s.archived} has a matrix job`).toBeTruthy();
            expect(parityViolations(wf.jobs[s.job], original), `${s.job} parity`).toEqual([]);
        }
    });

    it('negative control: the parity rule catches a single changed step, a changed check name and a changed pin', () => {
        const original = read(SUITES[1].archived).jobs.matrix;
        const step = structuredClone(wf.jobs.practice_streak);
        step.steps[step.steps.length - 1].run = 'true';
        expect(parityViolations(step, original)).not.toEqual([]);
        const label = structuredClone(wf.jobs.progress);
        label.name = 'renamed';
        expect(parityViolations(label, read(SUITES[0].archived).jobs.matrix)).not.toEqual([]);
        const pin = structuredClone(wf.jobs.progress);
        pin.steps[0].uses = 'actions/checkout@v4';
        expect(parityViolations(pin, read(SUITES[0].archived).jobs.matrix)).not.toEqual([]);
    });

    // Exact trigger contract: the same two events as the originals, and the path set is exactly the originals' paths
    // (minus each original's own file) plus the new file, with no duplicates.
    const triggerViolations = (on) => {
        const v = [];
        if (JSON.stringify(Object.keys(on).sort()) !== JSON.stringify(['pull_request', 'workflow_dispatch'])) v.push('events');
        if (JSON.stringify(Object.keys(on.pull_request ?? {})) !== JSON.stringify(['paths'])) v.push('pull_request keys');
        const expected = new Set([NEW]);
        for (const s of SUITES) for (const p of triggers(read(s.archived)).pull_request.paths) if (p !== s.old) expected.add(p);
        const paths = on.pull_request?.paths ?? [];
        if (paths.length !== new Set(paths).size) v.push('duplicate paths');
        if (JSON.stringify([...paths].sort()) !== JSON.stringify([...expected].sort())) v.push('path set');
        return v;
    };

    it('the trigger events and the trigger-path set are exactly the originals (minus their old self-paths) plus the new file', () => {
        for (const s of SUITES) {
            expect(Object.keys(triggers(read(s.archived))).sort(), `${s.archived} events`).toEqual(['pull_request', 'workflow_dispatch']);
        }
        expect(triggerViolations(triggers(wf))).toEqual([]);
    });

    it('negative control: the trigger rule catches a dropped suite path, a dropped self-path, an extra event and a stale old path', () => {
        const base = triggers(wf);
        const dropSuite = structuredClone(base);
        dropSuite.pull_request.paths = dropSuite.pull_request.paths.filter((p) => p !== 'tests/db/practice-streak-matrix.sql');
        expect(triggerViolations(dropSuite)).toEqual(['path set']);
        const dropSelf = structuredClone(base);
        dropSelf.pull_request.paths = dropSelf.pull_request.paths.filter((p) => p !== NEW);
        expect(triggerViolations(dropSelf)).toEqual(['path set']);
        const extraEvent = { ...structuredClone(base), push: { branches: ['main'] } };
        expect(triggerViolations(extraEvent)).toEqual(['events']);
        const stale = structuredClone(base);
        stale.pull_request.paths.push(SUITES[0].old);
        expect(triggerViolations(stale)).toEqual(['path set']);
    });

    // The exact guard each job must carry: always run on pull_request; on manual dispatch run for `both` or its own suite.
    const GUARD = (suite) =>
        `\${{ github.event_name != 'workflow_dispatch' || inputs.suite == 'both' || inputs.suite == '${suite}' }}`;
    const guardViolations = (jobs) =>
        ['progress', 'practice_streak'].filter((job) => jobs[job]?.if !== GUARD(job));

    it('manual dispatch reaches each suite alone or both, through the exact guard on each job', () => {
        const input = triggers(wf).workflow_dispatch.inputs.suite;
        expect(input).toEqual({
            description: 'Which suite to run manually (both, or one of the two former standalone workflows)',
            type: 'choice',
            options: ['both', 'progress', 'practice_streak'],
            default: 'both',
        });
        expect(Object.keys(triggers(wf).workflow_dispatch.inputs)).toEqual(['suite']);
        expect(guardViolations(wf.jobs)).toEqual([]);
        expect(wf.permissions).toEqual({ contents: 'read' });
        expect(Object.keys(wf.jobs).sort()).toEqual(['practice_streak', 'progress']);
    });

    it('negative control: a guard that silently skips a suite, or swaps the suites, is caught', () => {
        const wrapped = structuredClone(wf.jobs);
        wrapped.progress.if = `\${{ false && (github.event_name != 'workflow_dispatch' || inputs.suite == 'both' || inputs.suite == 'progress') }}`;
        expect(guardViolations(wrapped)).toEqual(['progress']);
        const dispatchOnly = structuredClone(wf.jobs);
        dispatchOnly.practice_streak.if = "${{ inputs.suite == 'both' || inputs.suite == 'practice_streak' }}";
        expect(guardViolations(dispatchOnly)).toEqual(['practice_streak']);
        const swapped = structuredClone(wf.jobs);
        [swapped.progress.if, swapped.practice_streak.if] = [swapped.practice_streak.if, swapped.progress.if];
        expect(guardViolations(swapped)).toEqual(['progress', 'practice_streak']);
        const dropped = structuredClone(wf.jobs);
        delete dropped.progress.if;
        expect(guardViolations(dropped)).toEqual(['progress']);
    });
});
