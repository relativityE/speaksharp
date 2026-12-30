import { projectReviewedActionPins } from '../../scripts/lib/workflowConsolidationSourceEvidence.mjs';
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
const FRESH_STACK_29 = 'Replay the chain on a fresh-stack fixture; #29 refused unnormalized, applied unchanged on the test baseline';
// PO 2026-12-27: the transcript score's race on native PostgreSQL, one step beside the other native races.
const SCORE_RACE = 'Transcript score write races on native PostgreSQL';
const FRESH_STACK_29_PROOF = ['Fresh-stack #29 proof: held start, preflight, up and postflight on the repository migrations',
    'Fresh-stack #29 proof: teardown, proven against the captured identity (always)'];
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
const reviewedPins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const read = (path) => {
    const parsed = parse(readFileSync(path, 'utf8'));
    return path.startsWith('product_release/evidence/') ? projectReviewedActionPins(parsed, reviewedPins) : parsed;
};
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
                if (id === 'account_closure') {
                    job.steps = job.steps.filter(step => step.name !== FRESH_STACK_29 && step.name !== SCORE_RACE && !FRESH_STACK_29_PROOF.includes(step.name));
                    // The run-owned-auth job's 35-minute bound is asserted in the fresh-stack #29 test below; compared here as it was.
                    if (jobId === 'run-owned-auth') job['timeout-minutes'] = source['timeout-minutes'];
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

    it('adds exactly one bounded fresh-stack #29 replay directly before the closure chain replay', () => {
        const original = read('product_release/evidence/retained/workflow-contracts/account-closure-full-chain-proof.yml').jobs[Object.keys(jobMap.account_closure)[0]];
        const all = consolidated.jobs[Object.values(jobMap.account_closure)[0]].steps;
        const steps = all.filter(step => step.name !== SCORE_RACE);
        expect(all.filter(step => step.name === SCORE_RACE)).toEqual([{ name: SCORE_RACE, if: "matrix.profile == 'main-at-cap-first-completion-140'",
            run: 'node --test tests/db/transcript-points-race-realpg.test.mjs' }]);
        const extension = steps.findIndex(step => step.name === FRESH_STACK_29);
        expect(steps.length).toBe(original.steps.length + 1);
        expect(extension).toBeGreaterThan(0);
        expect(steps[extension - 1]).toEqual(original.steps[extension - 1]);
        expect(steps[extension + 1]).toEqual(original.steps[extension]);
        expect(steps[extension]).toEqual({ name: FRESH_STACK_29, if: "matrix.profile == 'main-at-cap-first-completion-140'",
            run: 'node --test tests/db/goal-sync-fresh-stack-replay-realpg.test.mjs' });
        // Exactly one profile runs it, and that profile is one the matrix already has.
        expect(consolidated.jobs[Object.values(jobMap.account_closure)[0]].strategy.matrix.profile).toContain('main-at-cap-first-completion-140');
    });

    it('adds exactly the two fresh-stack #29 proof steps after the disposable Auth stack stops, bounded, loopback, no credentials', () => {
        const original = read('product_release/evidence/retained/workflow-contracts/account-closure-full-chain-proof.yml').jobs['run-owned-auth'];
        const job = consolidated.jobs[jobMap.account_closure['run-owned-auth']];
        expect(job.steps.length).toBe(original.steps.length + 2);
        expect(original['timeout-minutes']).toBe(20);
        expect(job['timeout-minutes']).toBe(35);
        const [start, stop] = job.steps.slice(-2);
        expect([start.name, stop.name]).toEqual(FRESH_STACK_29_PROOF);
        expect(job.steps.at(-3)).toEqual(original.steps.at(-1));
        expect(original.steps.at(-1).name).toBe('Stop the disposable stack (always)');
        expect([start['timeout-minutes'], stop['timeout-minutes']]).toEqual([10, 3]);
        expect(stop.if).toBe("${{ always() && steps.goal29_stack.outcome != 'skipped' }}");
        const CLEAR = 'unset LOCAL_SUPABASE_URL LOCAL_SUPABASE_SERVICE_ROLE_KEY';
        for (const step of [start, stop]) {
            // Review, 25 Dec: the stopped Auth stack's URL and key are cleared for both steps by the shell's first command.
            // CI run 51712571341: not in the step env too, because this workflow must name no Supabase URL key at all.
            expect(step.env).toEqual({ LOCAL_STACK_PROJECT: 'billing-local-stack-${{ github.run_id }}-${{ github.run_attempt }}' });
            expect(step.run.split('\n').slice(0, 2)).toEqual(['set -euo pipefail', CLEAR]);
            expect(JSON.stringify({ ...step, env: undefined, run: step.run.replace(CLEAR, '') })).not.toMatch(/secrets\.|SERVICE_ROLE|STRIPE|production|--linked|db push/);
        }
        // Review, 25 Dec: the ledger is compared with the exact versions the file names give, not only their count.
        expect(start.run).toContain("sed -n 's/^\\([0-9][0-9]*\\)_.*\\.sql$/\\1/p' | LC_ALL=C sort > \"$RUNNER_TEMP/goal29-expected-versions\"");
        expect(start.run).toContain("-c 'select version from supabase_migrations.schema_migrations'");
        expect(start.run).toContain('diff -u "$RUNNER_TEMP/goal29-expected-versions" "$RUNNER_TEMP/goal29-applied-versions"');
        expect(start.run).not.toContain('select count(*) from supabase_migrations.schema_migrations');
        expect(start.run).toContain('cp -R backend/supabase "$workdir/supabase"');
        expect(start.run).toContain('SUPABASE_WORKDIR="$workdir" bash scripts/ci/local-stack-start.sh -x studio,imgproxy,vector,logflare');
        expect(start.run).toContain('scripts/goal-sync-db-postflight.sql');
        expect(stop.run).toContain('supabase stop --no-backup --workdir "$RUNNER_TEMP/goal29-stack"');
        expect(stop.run).toContain('localStackResources.mjs verify "$LOCAL_STACK_PROJECT" "$RUNNER_TEMP/goal29-identity.json"');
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
            if (id === 'account_closure') {
                originalPaths.push('scripts/goal-sync-test-baseline.sql', 'tests/db/goal-sync-fresh-stack-replay-realpg.test.mjs',
                    'scripts/ci/local-stack-start.sh', 'tests/billing/user-journey/localStackResources.mjs',
                    'tests/db/transcript-points-race-realpg.test.mjs');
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
