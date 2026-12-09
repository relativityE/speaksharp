import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { SHARED_PATHS, SUITE_PATHS, selectSuites, selectedSuites } from '../../scripts/postgres-disposable-contracts-scope.mjs';

const names = {
    "analytics": "analytics-rpc-security-matrix",
    "contention": "atomic-completion-concurrency-matrix",
    "progress_mode": "progress-mode-separation-matrix",
    "security_acl": "security-definer-acl-matrix",
    "commercial_trial": "trial-commercial-db-matrix",
    "webhook_snapshot": "webhook-snapshot-db-matrix"
};
const read = (path) => parse(readFileSync(path, 'utf8'));
const consolidated = read('.github/workflows/postgres-disposable-contracts.yml');
const sorted = (values) => [...values].sort();
const active = (selection) => Object.entries(selection).filter(([, enabled]) => enabled).map(([id]) => id);
const ids = Object.keys(names);

describe('six independent disposable PostgreSQL contracts in one workflow', () => {
    it('keeps original permissions, all steps and artifact/check names intact', () => {
        expect(consolidated.permissions).toEqual({ contents: 'read' });
        expect(Object.keys(consolidated.jobs)).toEqual(['scope', ...ids]);
        for (const [id, name] of Object.entries(names)) {
            expect(existsSync('.github/workflows/' + name + '.yml')).toBe(false);
            const original = read('product_release/archive/workflows/' + name + '.yml');
            const [source] = Object.values(original.jobs);
            const { if: guard, needs, ...job } = consolidated.jobs[id];
            expect(job).toEqual(source);
            expect(needs).toBe('scope');
            expect(guard).toBe("${{ !cancelled() && ((github.event_name == 'workflow_dispatch' && inputs.suite == '" + id
                + "') || (github.event_name == 'pull_request' && (needs.scope.result != 'success' || needs.scope.outputs."
                + id + " != 'false'))) }}");
            expect(original.permissions).toEqual(consolidated.permissions);
            expect(original.concurrency['cancel-in-progress']).toBe(true);
        }
        expect(consolidated.concurrency['cancel-in-progress']).toBe(true);
        expect(consolidated.concurrency.group).toContain("github.event.pull_request.number || format('{0}-{1}', github.ref, inputs.suite)");
    });

    it('exposes only exact original PR path coverage and named manual selection', () => {
        expect(sorted(Object.keys(consolidated.on))).toEqual(['pull_request', 'workflow_dispatch']);
        expect(Object.keys(consolidated.on.pull_request)).toEqual(['paths']);
        expect(consolidated.on.workflow_dispatch.inputs.suite.options).toEqual(ids);
        expect(consolidated.on.workflow_dispatch.inputs.suite.required).toBe(true);
        expect(sorted(consolidated.on.pull_request.paths)).toEqual(sorted(new Set(Object.values(SUITE_PATHS).flat().concat(SHARED_PATHS))));
        for (const [id, name] of Object.entries(names)) {
            const path = name + '.yml';
            expect(SUITE_PATHS[id]).toEqual(read('product_release/archive/workflows/' + path).on.pull_request.paths
                .filter((value) => value !== '.github/workflows/' + path));
            expect(SUITE_PATHS[id].some((value) => active(selectSuites([value])).join() === id)).toBe(true);
        }
    });

    it('runs only matching suites or all when the path or diff is not trustworthy', () => {
        expect(active(selectSuites(['tests/db/progress-mode-sample.sql']))).toEqual(['progress_mode']);
        expect(active(selectSuites(['backend/supabase/migrations/20260812040000_1282.sql']))).toEqual(['commercial_trial']);
        expect(active(selectSuites(['tests/db/trial-smoke.sql']))).toEqual(['commercial_trial']);
        expect(active(selectSuites(['scripts/postgres-disposable-contracts-scope.mjs']))).toEqual(ids);
        expect(active(selectSuites(['unknown']))).toEqual(ids);
        expect(active(selectedSuites({ BASE_SHA: '0'.repeat(40), HEAD_SHA: '1'.repeat(40) }, () => {
            throw new Error('diff unavailable');
        }))).toEqual(ids);
    });
});
