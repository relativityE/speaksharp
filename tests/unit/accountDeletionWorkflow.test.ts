// @vitest-environment node
/**
 * The J1.f / J7.d deletion workflow (.github/workflows/account-deletion-local-stack.yml): protected, main-only, one run for both
 * legs, deletion enabled on the disposable stack only (owner proposal, then the served worker's confirmation with payments off;
 * never a configuration or coverage write), the grant seeded last, and each leg scored by deletionReceipt.mjs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const wf = readFileSync('product_release/evidence/retained/workflow-contracts/account-deletion-local-stack.yml', 'utf8');
const billing = readFileSync('product_release/evidence/retained/workflow-contracts/billing-local-stack-journey.yml', 'utf8');
const at = (needle: string) => { const i = wf.indexOf(needle); if (i < 0) throw new Error(`missing in the workflow: ${needle}`); return i; };

describe('account deletion local-stack workflow', () => {
    it('is dispatch-only on the protected billing-local-stack environment, main only, in the shared Stripe concurrency group', () => {
        expect(wf).toMatch(/^on:\n {2}workflow_dispatch:/m);
        expect(wf).not.toMatch(/^ {2}(push|pull_request|schedule):/m);
        expect(wf).toContain('    environment: billing-local-stack\n');
        expect(wf).toContain("[ \"$REF\" = 'refs/heads/main' ] || { echo '::error::Account deletion runs from main only.'; exit 1; }");
        expect(wf).toContain('  group: stripe-commercial-lifecycle\n  cancel-in-progress: false');
        expect(wf).toContain('permissions:\n  contents: read\n');
    });
    it('checks the approved test account and the checkout-session headroom before anything is created, and never writes to Stripe', () => {
        expect(at('Stripe account check and checkout-session headroom')).toBeLessThan(at('actions/checkout@v6'));
        expect(wf).toContain("echo 'headroom=false' >> \"$GITHUB_OUTPUT\"");
        expect(wf).not.toMatch(/stripe listen|curl[^\n]*-X POST|-d [a-z_]+=/);
    });
    it('proposes last, serves the functions with payments OFF, then the served worker confirms before the journeys', () => {
        const order = ['Build and serve this commit\'s app', 'Install Chromium', 'Propose deletion on THIS stack only',
            'Serve this commit\'s Edge functions locally', 'Confirm deletion through THIS stack\'s served worker', 'Run both deletion journeys'].map(at);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(wf).toContain('node tests/billing/user-journey/accountDeletionLocalStack.mjs prepare --project "$LOCAL_STACK_PROJECT"');
        expect(wf).toContain('--release-ref "$RELEASE_REF"');
        expect(wf).toContain('RELEASE_REF: ${{ github.run_id }}-${{ github.run_attempt }}');
        expect(wf).toContain('node tests/billing/user-journey/accountDeletionLocalStack.mjs propose --sql-file "$RUNNER_TEMP/deletion-seed.sql"');
        expect(wf).toContain('node tests/billing/user-journey/accountDeletionLocalStack.mjs confirm --api "$LOCAL_API_URL"');
        expect(wf).toContain('node tests/billing/user-journey/accountDeletionLocalStack.mjs live --scope-file "$RUNNER_TEMP/deletion-scope"');
        expect(wf).toContain('cat "$RUNNER_TEMP/deletion-grant.env"');
    });
    it('payments are OFF on the served functions (the confirmation route and completion both require it), with the Stripe test key kept', () => {
        const serve = wf.slice(at('Serve this commit\'s Edge functions locally'), at('Confirm deletion through THIS stack\'s served worker'));
        expect(serve).toContain('echo "PAYMENTS_ENABLED=false"');
        expect(wf).not.toContain('PAYMENTS_ENABLED=true');
        expect(serve).toContain('echo "STRIPE_SECRET_KEY=$STRIPE_TEST_SECRET_KEY"');
    });
    it('never enables completion or writes coverage by hand: no raw psql seed, no configuration or coverage statement in the job', () => {
        const job = wf.slice(at('Propose deletion on THIS stack only'), at('Verify no Stripe test fixture remains'));
        expect(job).not.toMatch(/psql "\$LOCAL_DB_URL"/);
        expect(job).not.toMatch(/account_completion_(configuration|coverage)/);
        expect(job).not.toMatch(/\b(UPDATE|INSERT)\b/);
    });
    it('runs both legs in one job and scores each with deletionReceipt.mjs after a checked teardown and destruction proof', () => {
        expect(wf).toContain('pnpm exec playwright test -c playwright.account-deletion.config.ts');
        const order = ['Verify no Stripe test fixture remains', 'Tear down the local stack', 'Prove the disposable stack was destroyed', 'Score J1.f and J7.d'].map(at);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(wf).toContain('node tests/billing/user-journey/deletionReceipt.mjs --receipt "$receipt"');
        expect(wf).not.toContain('localStackReceipt.mjs');
        // Sam on a718da25: the browser journeys' own step outcome is scored, not just the backend deletion.
        expect(wf).toContain('JOURNEYS: ${{ steps.journeys.outcome }}');
        expect(wf).toContain('--journeys "$JOURNEYS"');
    });
    it('uploads content-free files only and removes the grant and the functions env on teardown', () => {
        const upload = wf.slice(at('actions/upload-artifact@v4'));
        expect(upload).not.toMatch(/functions\.env|deletion-grant|deletion-seed|deletion-challenge|deletion-activation|deletion-scope/);
        expect(wf).toContain('rm -f "$RUNNER_TEMP/functions.env" "$RUNNER_TEMP/deletion-grant.env" "$RUNNER_TEMP/deletion-seed.sql" "$RUNNER_TEMP/deletion-challenge" "$RUNNER_TEMP/deletion-activation" "$RUNNER_TEMP/deletion-scope"');
    });
    it('leaves the billing journey workflow without any deletion wiring', () => {
        // The archived contract only lists the paid-account deletion proof as an option; its steps exist in the active workflow alone.
        expect(billing.split('paid_account_deletion')).toHaveLength(2);
        expect(billing.replace('paid_account_deletion', '')).not.toMatch(/account_deletion|accountDeletionLocalStack|deletionReceipt/);
    });
});


describe('consolidated nightly TEST callers retain the manual boundary', () => {
    it('keeps manual approval and uses the existing main-only credentials for exact, guarded reuse', () => {
        const active = readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8');
        expect(active).toContain("inputs.nightly_sandbox_scope == '' && 'billing-local-stack' || 'trusted-main-credentials'");
        // The workflow_call header only declares the secret NAME (optional, no value); exposure happens in jobs, and
        // no job step may hold the Stripe key before the nightly admission proof.
        expect(active).toMatch(/\n {4}secrets:\n {6}STRIPE_TEST_SECRET_KEY:\n {8}required: false\n/);
        const jobs = active.slice(active.indexOf('\njobs:\n'));
        expect(jobs.indexOf('Prove the exact nightly TEST lane before exposing any Stripe key')).toBeGreaterThan(0);
        expect(jobs.indexOf('Prove the exact nightly TEST lane before exposing any Stripe key')).toBeLessThan(jobs.indexOf('STRIPE_TEST_SECRET_KEY:'));
        expect(active.match(/\(github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.nightly_kickoff_mode == 'full-once' && inputs\.nightly_manual_state_commit != ''\)\) && github\.run_attempt == '1'/g)).toHaveLength(2);
        expect(active).toContain("inputs.nightly_sandbox_scope == '' && inputs.journey == 'paid_value_loop' && secrets.GEMINI_API_KEY");
        expect(active).not.toContain('secrets.STRIPE_SECRET_KEY');
    });
    it('a refused proposal or confirmation stops the journeys but never the teardown, destruction proof or scoring', () => {
        for (const text of [wf, readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8')]) {
            const start = text.indexOf('Propose deletion on THIS stack only');
            expect(start).toBeGreaterThan(0);
            const job = text.slice(start);
            const step = (name: string) => job.slice(job.indexOf(name), job.indexOf('- name:', job.indexOf(name) + name.length));
            // No step of the activation path may run past a failure or swallow one.
            for (const name of ['Propose deletion on THIS stack only', 'Confirm deletion through THIS stack']) {
                expect(step(name)).toContain('set -euo pipefail');
                expect(step(name)).not.toMatch(/if:\s*always\(\)|continue-on-error|\|\|\s*true/);
            }
            // The journeys run only after both succeeded; their nightly-only continue is scored by the journeys' own outcome.
            expect(step('Run both deletion journeys')).not.toMatch(/if:\s*always\(\)|\|\|\s*true/);
            const continues = step('Run both deletion journeys').match(/continue-on-error:[^\n]*/g) ?? [];
            expect(continues.every((line) => line === "continue-on-error: ${{ inputs.nightly_sandbox_scope != '' }}")).toBe(true);
            expect(step('Tear down the local stack')).toContain("if: always() && steps.stack_start.outcome != 'skipped'");
            expect(step('Tear down the local stack')).toContain('"$RUNNER_TEMP/deletion-challenge" "$RUNNER_TEMP/deletion-activation" "$RUNNER_TEMP/deletion-scope"');
            expect(step('Prove the disposable stack was destroyed')).toContain('if: always()');
            expect(step('Score J1.f and J7.d')).toContain('if: always()');
            expect(step('Score J1.f and J7.d')).toContain('JOURNEYS: ${{ steps.journeys.outcome }}');
        }
    });
    it('can continue after a nightly assertion failure only when all teardown checks passed', () => {
        const active = readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8');
        expect(active.match(/continue-on-error: \$\{\{ inputs\.nightly_sandbox_scope != '' \}\}/g)).toHaveLength(2);
        expect(active.match(/\.stackStopped == "PASSED" and \.stackDestroyed == "PASSED" and \.stripeFixturesRemoved == "PASSED"/g)).toHaveLength(2);
        expect(active.match(/\[ "\$status" != '0' \] && \[ "\$NIGHTLY_SANDBOX_SCOPE" != '' \]/g)).toHaveLength(2);
    });
});
