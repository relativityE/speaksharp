import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { SHARED_PATHS, SUITE_PATHS, selectSuites, selectedSuites } from '../../scripts/db-contract-matrix-scope.mjs';

const names = {
    "analytics": "analytics-rpc-security-matrix",
    "contention": "atomic-completion-concurrency-matrix",
    "progress_mode": "progress-mode-separation-matrix",
    "security_acl": "security-definer-acl-matrix",
    "commercial_trial": "trial-commercial-db-matrix",
    "webhook_snapshot": "webhook-snapshot-db-matrix",
    "account_closure": "account-closure-full-chain-proof",
    "partial_apply": "db-push-partial-apply-matrix",
    "feedback_postgrest": "feedback-postgrest-proof",
    "practice_streak": "practice-streak-matrix",
    "progress": "progress-matrix",
    "postgrest": "postgrest-contract-matrix",
    "retention_current": "retention-current-contract-matrix",
    "retention_lint": "retention-expiry-lint-proof",
    "session_policy": "session-policy-replay-proof",
    "session_acl": "session-v2-acl-replay-proof",
    "retention_identity": "transcript-retention-function-identity-proof"
};
const jobMap = {
    "analytics": {
        "matrix": "analytics"
    },
    "contention": {
        "contention": "contention"
    },
    "progress_mode": {
        "matrix": "progress_mode"
    },
    "security_acl": {
        "matrix": "security_acl"
    },
    "commercial_trial": {
        "matrix": "commercial_trial"
    },
    "webhook_snapshot": {
        "matrix": "webhook_snapshot"
    },
    "account_closure": {
        "proof": "account_closure_proof",
        "save-journal-cleanup": "account_closure_save-journal-cleanup",
        "run-owned-auth": "account_closure_run-owned-auth"
    },
    "partial_apply": {
        "proof": "partial_apply"
    },
    "feedback_postgrest": {
        "proof": "feedback_postgrest"
    },
    "practice_streak": {
        "matrix": "practice_streak"
    },
    "progress": {
        "matrix": "progress"
    },
    "postgrest": {
        "contract": "postgrest"
    },
    "retention_current": {
        "native-owner": "retention_current"
    },
    "retention_lint": {
        "lint-proof": "retention_lint"
    },
    "session_policy": {
        "policy": "session_policy"
    },
    "session_acl": {
        "acl": "session_acl"
    },
    "retention_identity": {
        "postgres-17-function-identity": "retention_identity"
    }
};
const read = (path) => parse(readFileSync(path, 'utf8'));
const consolidated = read('.github/workflows/db-contract-matrix.yml');
const ids = Object.keys(names);
const active = (selection) => Object.entries(selection).filter(([, enabled]) => enabled).map(([id]) => id);

describe('all seventeen disposable database suites in one workflow', () => {
    it('preserves every original job body, check name, runner, permission, and artifact', () => {
        expect(consolidated.permissions).toEqual({ contents: 'read' });
        expect(Object.keys(consolidated.jobs)).toEqual(['scope', ...Object.values(jobMap).flatMap(Object.values)]);
        for (const [id, name] of Object.entries(names)) {
            const originalPath = name + '.yml';
            expect(existsSync('.github/workflows/' + originalPath)).toBe(false);
            const original = read('product_release/evidence/retained/workflow-contracts/' + originalPath);
            expect(original.permissions).toEqual(consolidated.permissions);
            expect(Object.keys(original.jobs)).toEqual(Object.keys(jobMap[id]));
            for (const [jobId, source] of Object.entries(original.jobs)) {
                const { if: guard, needs, ...job } = consolidated.jobs[jobMap[id][jobId]];
                if (id === 'feedback_postgrest') {
                    job.steps = job.steps.filter(step => step.name !== 'Weekly-only goal sync through the same disposable PostgREST');
                }
                expect(job).toEqual(source.name === undefined ? { name: jobId, ...source } : source);
                expect(needs).toBe('scope');
                const pr = "(github.event_name == 'pull_request' && (needs.scope.result != 'success' || needs.scope.outputs." + id + " != 'false'))";
                const manual = "(github.event_name == 'workflow_dispatch' && inputs.suite == '" + id + "')";
                expect(guard).toBe("${{ !cancelled() && " + (Object.hasOwn(original.on, 'workflow_dispatch') ? "(" + pr + " || " + manual + ")" : pr) + " }}");
            }
        }
    });

    it('adds exactly one bounded goal-sync proof directly after the existing feedback proof', () => {
        const original = read('product_release/evidence/retained/workflow-contracts/feedback-postgrest-proof.yml').jobs.proof;
        const steps = consolidated.jobs.feedback_postgrest.steps;
        const extension = steps.findIndex(step => step.name === 'Weekly-only goal sync through the same disposable PostgREST');
        expect(steps.length).toBe(original.steps.length+1);
        expect(extension).toBeGreaterThan(0);
        expect(steps[extension - 1]).toEqual(original.steps[extension - 1]);
        expect(steps[extension + 1].name).toBe('PostgREST logs on failure');
        expect(steps[extension]).toEqual({
            name: 'Weekly-only goal sync through the same disposable PostgREST',
            env: { FEEDBACK_PGRST_URL: 'http://127.0.0.1:3999', GOAL_SYNC_DISPOSABLE_ONLY: '1' },
            run: [
                'set -o pipefail',
                'node scripts/goal-sync-postgrest-proof.mjs --bootstrap | tee -a feedback-pgrst-${{ matrix.pg }}.txt',
                '# The earlier feedback proof is complete; restart only the disposable service so the new table is in its startup cache.',
                'docker restart pgrst >/dev/null',
                'for attempt in $(seq 1 30); do',
                '  if curl --fail --silent --max-time 2 http://127.0.0.1:3999/ >/dev/null; then break; fi',
                '  sleep 1',
                'done',
                'curl --fail --silent --max-time 2 http://127.0.0.1:3999/ >/dev/null',
                'node scripts/goal-sync-postgrest-proof.mjs | tee -a feedback-pgrst-${{ matrix.pg }}.txt',
                '',
            ].join('\n'),
        });
    });

    it('preserves the path union and allows only suites formerly available for manual runs', () => {
        expect(Object.keys(consolidated.on)).toEqual(['pull_request', 'workflow_dispatch']);
        expect(consolidated.on.workflow_dispatch.inputs.suite.required).toBe(true);
        const dispatch = [];
        for (const [id, name] of Object.entries(names)) {
            const path = name + '.yml';
            const original = read('product_release/evidence/retained/workflow-contracts/' + path);
            const originalPaths = original.on.pull_request.paths.filter((value) => value !== '.github/workflows/' + path);
            if (id === 'feedback_postgrest') {
                originalPaths.splice(originalPaths.indexOf('tests/http/**'), 0,
                    'scripts/goal-sync-postgrest-bootstrap.py',
                    'scripts/goal-sync-postgrest-proof.mjs',
                    'scripts/goal-sync-db-preflight.sql',
                    'scripts/goal-sync-db-postflight.sql',
                    'backend/supabase/migrations/*goal_sync_weekly_column_grant_29.sql',
                    'backend/supabase/rollbacks/*goal_sync_weekly_column_grant_29.rollback.sql');
            }
            expect(SUITE_PATHS[id]).toEqual(originalPaths);
            if (Object.hasOwn(original.on, 'workflow_dispatch')) dispatch.push(id);
        }
        expect(consolidated.on.workflow_dispatch.inputs.suite.options).toEqual(dispatch);
        expect(consolidated.on.pull_request.paths).toEqual([...new Set(Object.values(SUITE_PATHS).flat().concat(SHARED_PATHS))]);
    });

    it('matches original path patterns and runs all on a shared edit or unverified diff', () => {
        expect(active(selectSuites(['frontend/src/services/issueReportService.ts']))).toEqual(['feedback_postgrest']);
        expect(active(selectSuites(['tests/http/share-feedback-postgrest.http.ts']))).toEqual(['feedback_postgrest']);
        expect(active(selectSuites(['scripts/goal-sync-postgrest-proof.mjs']))).toEqual(['feedback_postgrest']);
        expect(active(selectSuites(['backend/supabase/migrations/20261224025117_goal_sync_weekly_column_grant_29.sql']))).toContain('feedback_postgrest');
        expect(active(selectSuites(['backend/supabase/migrations/20260819120000_complete_session_v2_atomic_retention_1314.sql'])))
            .toEqual(['contention', 'account_closure', 'partial_apply', 'postgrest', 'retention_current', 'session_acl']);
        expect(active(selectSuites(SHARED_PATHS))).toEqual(ids);
        expect(active(selectSuites(['unknown']))).toEqual(ids);
        expect(active(selectedSuites({ BASE_SHA: '0'.repeat(40), HEAD_SHA: '1'.repeat(40) }, () => {
            throw new Error('diff unavailable');
        }))).toEqual(ids);
    });
});
