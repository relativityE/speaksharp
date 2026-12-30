import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { deletionLegsFor } from '../billing/user-journey/deletionReceipt.mjs';

const read = (path) => parse(readFileSync(path, 'utf8'));
const active = read('.github/workflows/billing-local-stack-journey.yml');
const pins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const tagFor = Object.fromEntries(Object.entries(pins).map(([tag, pin]) => [pin, tag]));
const reviewedStep = step => {
    if (typeof step.uses !== 'string' || step.uses.startsWith('./')) return step;
    expect(tagFor[step.uses], `unreviewed action identity ${step.uses}`).toBeTruthy();
    return { ...step, uses: tagFor[step.uses] };
};
const directManual = "(github.event_name == 'workflow_dispatch' && github.workflow_ref == 'relativityE/speaksharp/.github/workflows/billing-local-stack-journey.yml@refs/heads/main' && inputs.nightly_sandbox_scope == '')";
const approvedNightly = "(inputs.nightly_sandbox_scope != '' && github.repository == 'relativityE/speaksharp' && github.workflow_ref == 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' && github.ref == 'refs/heads/main' && github.ref_protected && (github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && inputs.nightly_kickoff_mode == 'full-once' && inputs.nightly_manual_state_commit != '')) && github.run_attempt == '1')";
const exactNightly = "${{ inputs.nightly_sandbox_scope != '' }}";

function manualView(job, archived) {
    expect(job.environment).toBe("${{ inputs.nightly_sandbox_scope == '' && 'billing-local-stack' || 'trusted-main-credentials' }}");
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(job.steps.slice(0, 4).map(s => s.if)).toEqual(Array(4).fill(exactNightly));
    expect(job.steps[3].run).toBe('node tools/cloud-test/nightly/hosted-sandbox-admission-cli.cjs');
    expect(job.steps[3].env).not.toHaveProperty('STRIPE_TEST_SECRET_KEY');
    expect(job.steps[3].env).toMatchObject({
        NIGHTLY_MANUAL_STATE_COMMIT: '${{ inputs.nightly_manual_state_commit }}',
        NIGHTLY_KICKOFF_MODE: '${{ inputs.nightly_kickoff_mode }}',
    });
    // Fifth nightly-only step: the route's Stripe TEST credentials must have arrived non-empty (names only).
    expect(job.steps[4].if).toBe(exactNightly);
    expect(job.steps[4].run).toBe('node tools/cloud-test/nightly/require-credentials-cli.cjs sandbox');
    expect(job.steps[4].env).toEqual({
        STRIPE_TEST_SECRET_KEY: '${{ secrets.STRIPE_TEST_SECRET_KEY }}',
        STRIPE_TEST_PRO_PRICE_ID: '${{ secrets.STRIPE_TEST_PRO_PRICE_ID }}',
    });
    const view = structuredClone(job);
    // Compare the reviewed action identity with the archived tag only after exact immutable-pin validation.
    view.steps = view.steps.map(reviewedStep);
    view.environment = 'billing-local-stack';
    delete view.permissions;
    view.steps = view.steps.slice(5);
    // Nightly-only continuation proof: next_safe, the shared Stripe test account's own proof (stripe_clean, G5: the next
    // Stripe leg gates on it), plus the credentialed step's own outcome so the parent's cleanup writer can rerun legProof on
    // the same receipt, and a final step that runs only in the nightly scope.
    expect(view.outputs).toEqual({ next_safe: '${{ steps.next-safe.outputs.next_safe }}',
        stripe_clean: '${{ steps.next-safe.outputs.stripe_clean }}', test_step: '${{ steps.stack_start.outcome }}' });
    delete view.outputs;
    const nextSafe = view.steps.at(-1);
    expect(nextSafe.id).toBe('next-safe');
    expect(nextSafe.if).toBe("${{ !cancelled() && inputs.nightly_sandbox_scope != '' }}");
    expect(nextSafe.run).toMatch(/^node tools\/cloud-test\/nightly\/next-safe-cli\.cjs sandbox-(billing|deletion) "\$GITHUB_WORKSPACE\/[a-z-]+-combined\.json" "\$\{\{ steps\.stack_start\.outcome \}\}" "\$\{\{ steps\.stripe_account\.outcome \}\}"$/);
    view.steps = view.steps.slice(0, -1);
    // J5.c's isolated checks: nightly J2 scope only, after J2's receipt and before its residue check and teardown. They hold
    // no Stripe or provider credential, are bounded, and can't fail the job.
    const isolated = view.steps.filter(s => /closed-tab retention/.test(s.name ?? ''));
    if (isolated.length) {
        const [run, keep] = isolated;
        const at = view.steps.indexOf(run);
        expect(isolated).toHaveLength(2);
        expect([view.steps[at - 1].name, view.steps[at + 1], view.steps[at + 2].id])
            .toEqual(['Extract the content-free receipt only', keep, 'stripe_residue']);
        expect(run.if).toBe("${{ !cancelled() && inputs.nightly_sandbox_scope == 'conversion' && steps.stripe_account.outcome == 'success' }}");
        expect(keep.if).toBe("${{ !cancelled() && inputs.nightly_sandbox_scope == 'conversion' }}");
        expect([run['continue-on-error'], keep['continue-on-error'], run['timeout-minutes']]).toEqual([true, true, 25]);
        expect(JSON.stringify(run)).not.toMatch(/secrets\.|STRIPE_|GEMINI|ANTHROPIC/);
        expect(keep.with.name).toBe('billing-local-stack-closed-tab-retention-${{ github.run_id }}');
        view.steps = view.steps.filter(s => !isolated.includes(s));
    }
    // The paid-account deletion proof: four steps, dispatched for that one journey only and never by the nightly, plus the one line
    // that hands the served functions its grant. Exactly these; every other journey's job must still equal the contract.
    const proof = view.steps.filter(s => /^Paid deletion proof: /.test(s.name ?? ''));
    const alone = "inputs.nightly_sandbox_scope == '' && inputs.journey == 'paid_account_deletion' }}";
    expect(proof.map(s => s.if)).toEqual(archived.steps.some(s => s.id === 'grant') ? []
        : ['${{ ' + alone, '${{ ' + alone, '${{ ' + alone, '${{ always() && ' + alone]);
    expect(JSON.stringify(view.steps.filter(s => !proof.includes(s)))).not.toMatch(/accountDeletionLocalStack\.mjs prepare --payments on/);
    view.steps = view.steps.filter(s => !proof.includes(s));
    if (proof.length) {
        const serve = view.steps.find(s => s.name === "Serve this commit's Edge functions locally");
        const grant = '    if [ -f "$RUNNER_TEMP/deletion-grant.env" ]; then cat "$RUNNER_TEMP/deletion-grant.env"; fi\n';
        expect(serve.run.split(grant)).toHaveLength(2);
        serve.run = serve.run.replace(grant, '');
    }
    // Nightly cut (d): the exact-commit checkout runs for a dispatch only; the nightly's first checkout is already github.sha and
    // dispatch_check proves commit_sha == github.sha before it. Exactly that condition on exactly that one step.
    const commitCheckouts = view.steps.filter(s => s.uses === 'actions/checkout@v6');
    expect(commitCheckouts.map(s => [s.if, s.with])).toEqual([["${{ inputs.nightly_sandbox_scope == '' }}",
        { ref: '${{ inputs.commit_sha }}', 'persist-credentials': false }]]);
    expect(view.steps.indexOf(commitCheckouts[0])).toBeGreaterThan(view.steps.findIndex(s => s.id === 'dispatch_check'));
    delete commitCheckouts[0].if;
    // Nightly cut (c), #1195: one shared setup step replaces the archived pnpm/action-setup, floating Node '22' and lockfile
    // install, and absorbs the archived `playwright install --with-deps chromium` step. Exactly that step and nothing else of
    // the old setup remains; it is mapped back to the archived steps here, so every other step must still equal the contract.
    const shared = view.steps.filter(s => s.uses === './.github/actions/setup-environment');
    expect(shared).toEqual([{ name: 'Install dependencies, Playwright and Chromium (shared setup)',
        uses: './.github/actions/setup-environment', with: { 'install-playwright': 'true', 'playwright-cache': 'restore' } }]);
    expect(view.steps.filter(s => /^(pnpm\/action-setup|actions\/setup-node)@/.test(s.uses ?? '') || /playwright install/.test(s.run ?? '')))
        .toEqual([]);
    const oldSetup = archived.steps.findIndex(s => s.uses === 'pnpm/action-setup@v6');
    expect(archived.steps.slice(oldSetup, oldSetup + 3)).toEqual([{ uses: 'pnpm/action-setup@v6' },
        { uses: 'actions/setup-node@v6', with: { 'node-version': '22', cache: 'pnpm' } },
        { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' }]);
    view.steps.splice(view.steps.indexOf(shared[0]), 1, ...archived.steps.slice(oldSetup, oldSetup + 3));
    const oldChromium = archived.steps.findIndex(s => s.name === 'Install Chromium');
    expect(archived.steps[oldChromium]).toEqual({ name: 'Install Chromium', run: 'pnpm exec playwright install --with-deps chromium' });
    view.steps.splice(oldChromium, 0, archived.steps[oldChromium]);
    // #29 (nightly 51690450753): the stack starts through the held start (scripts/ci/local-stack-start.sh), and a failed start
    // records what it left before any stop. Exactly these lines differ from the archived start step; mapped back here, so
    // everything else in it must still equal the contract.
    const start = view.steps.find(s => s.id === 'stack_start');
    const held = 'bash scripts/ci/local-stack-start.sh -x studio,imgproxy,vector,logflare || start_status=$?';
    const partial = '# Before any stop: what the partial start left, so teardown can still be proven (no file = unproven).\n'
        + 'node tests/billing/user-journey/localStackResources.mjs capture-partial "$LOCAL_STACK_PROJECT" \\\n'
        + '  > billing-local-stack-identity.json || rm -f billing-local-stack-identity.json\n';
    const once = (text, part) => expect(text.split(part).length).toBe(2);
    once(start.run, held);
    if (start.run.includes('start_status=0\n' + held + '\nif [ "$start_status" != \'0\' ]; then\n  ' + partial.split('\n')[0])) {
        const block = 'start_status=0\n' + held + '\nif [ "$start_status" != \'0\' ]; then\n'
            + partial.split('\n').filter(Boolean).map(line => '  ' + line).join('\n') + '\n'
            + '  echo "::error::The disposable stack did not start (local-stack-start exit $start_status)."\n  exit "$start_status"\nfi\n';
        once(start.run, block);
        start.run = start.run.replace(block, 'supabase start --workdir "$SUPABASE_WORKDIR" -x studio,imgproxy,vector,logflare\n');
    } else {
        const lines = partial.split('\n').filter(Boolean).map(line => '  ' + line).join('\n') + '\n';
        once(start.run, lines);
        start.run = start.run.replace(lines, '').replace(held, 'supabase start --workdir "$SUPABASE_WORKDIR" -x studio,imgproxy,vector,logflare || start_status=$?');
    }
    // Nightly 52797861259: config.toml gained its own [auth] table, so the redirect goes into it through one script instead of a
    // second, invalid [auth] header. Exactly that line for exactly those settings, in the one job that had them; mapped back here.
    const redirect = 'bash scripts/ci/local-stack-auth-redirect.sh "$config" "$LOCAL_APP_URL"\n';
    const seed = '[db.seed]\nenabled = false\n';
    const auth = '\n[auth]\nsite_url = "$LOCAL_APP_URL"\nadditional_redirect_urls = ["$LOCAL_APP_URL", "$LOCAL_APP_URL/**"]\n';
    const hadAuth = archived.steps.find(s => s.name === start.name).run.includes(seed + auth);
    expect([start.run.includes(redirect), start.run.includes('[auth]')]).toEqual([hadAuth, false]);
    if (hadAuth) {
        once(start.run, redirect);
        once(start.run, seed);
        start.run = start.run.replace(redirect, '').replace(seed, () => seed + auth);
    }
    // A selected nightly may run one deletion leg: the runner, the receipt and its summary are told which. Exactly these lines, in the
    // deletion job only; mapped back here, so everything else in those steps must still equal the contract.
    const told = view.steps.filter(s => /DELETION_LEGS|NOT SELECTED/.test(JSON.stringify(s)));
    if (archived.steps.some(s => s.run?.includes('> account-deletion-combined.json'))) {
        const legs = '${{ inputs.nightly_deletion_legs }}';
        const [runner, receipt, summary] = told;
        expect(told).toHaveLength(3);
        expect([runner.env.ACCOUNT_DELETION_LEGS, receipt.env.DELETION_LEGS]).toEqual([legs, legs]);
        delete runner.env.ACCOUNT_DELETION_LEGS;
        delete receipt.env.DELETION_LEGS;
        once(receipt.run, ' --legs "$DELETION_LEGS" >');
        receipt.run = receipt.run.replace(' --legs "$DELETION_LEGS" >', ' >');
        for (const leg of ['J1.f', 'J7.d']) {
            const now = `jq -r '.legs["${leg}"] // "NOT SELECTED"'`;
            once(summary.run, now);
            summary.run = summary.run.replace(now, () => `jq -r '.legs["${leg}"]'`);
        }
        expect(JSON.stringify(view)).not.toMatch(/DELETION_LEGS|nightly_deletion_legs|NOT SELECTED/);
    } else {
        expect(told).toEqual([]);
    }
    // Deletion for paying customers: the grant step also names the TEST price, one of the settings the served worker must match.
    // Exactly that value on exactly that step; everything else in it must still equal the contract.
    const priced = view.steps.filter(s => s.id === 'grant' && s.env?.STRIPE_PRO_PRICE_ID !== undefined);
    expect(priced.map(s => s.env.STRIPE_PRO_PRICE_ID)).toEqual(archived.steps.some(s => s.id === 'grant') ? ['${{ secrets.STRIPE_TEST_PRO_PRICE_ID }}'] : []);
    for (const step of priced) delete step.env.STRIPE_PRO_PRICE_ID;
    // Stripe 2026-12-16.endive: a newer Stripe CLI pinned by its own checksum, a listener that sends that version, and a stop
    // before anything is created at Stripe if it does not. Exactly these lines; everything else must still equal the contract.
    if (archived.env.STRIPE_CLI_VERSION !== undefined) {
        expect([view.env.STRIPE_CLI_VERSION, view.env.STRIPE_CLI_SHA256])
            .toEqual(['1.57.0', '6928521fa1cdffa49948c4aafc56283642b0d8b822ce75db1023686dc6a22458']);
        view.env.STRIPE_CLI_VERSION = '1.21.8';
        delete view.env.STRIPE_CLI_SHA256;
        const mapBack = (find, pairs) => {
            const found = view.steps.filter(s => s.run?.includes(find));
            expect(found).toHaveLength(1);
            for (const [now, then] of pairs) {
                once(found[0].run, now);
                found[0].run = found[0].run.replace(now, () => then);
            }
        };
        mapBack('tar -xzf "$archive" stripe', [['echo "$STRIPE_CLI_SHA256  $archive" | sha256sum -c -\n',
            'curl -fsSL "$base/stripe-linux-checksums.txt" -o checksums.txt\ngrep " $archive\\$" checksums.txt | sha256sum -c -\n']]);
        mapBack('LOCAL_WEBHOOK_SECRET=$secret', [
            ['stripe listen --latest --skip-update --print-secret', 'stripe listen --print-secret'],
            ['stripe listen --latest --skip-update --all-snapshot --forward-to', 'stripe listen --forward-to'],
            [String.raw`# Before anything is created at Stripe: the listener must say it sends the exact version the app speaks. Its log is never printed.
want="$(sed -nE "s/^export const STRIPE_API_VERSION = '([^']+)';$/\1/p" backend/supabase/functions/_shared/stripeApi.ts)"
got=''
for _ in $(seq 1 30); do
  got="$(sed -nE 's/.*Stripe API Version \[([0-9a-z.-]+)\].*/\1/p' "$RUNNER_TEMP/stripe-listen.log" 2>/dev/null | head -1)" || true # the log may not exist yet
  [ -n "$got" ] && break
  sleep 1
done
[ -n "$want" ] && [ "$got" = "$want" ] || { echo "::error::The Stripe listener sends version '${"$"}{got:-none}', not '${"$"}{want:-unread}'."; exit 1; }
`, '']]);
    }
    for (const [index, step] of view.steps.entries()) {
        const previous = archived.steps[index];
        if ('continue-on-error' in step) {
            expect(step['continue-on-error']).toBe(exactNightly);
            delete step['continue-on-error'];
        }
        if (step.env?.GEMINI_API_KEY) {
            expect(step.env.GEMINI_API_KEY).toBe("${{ inputs.nightly_sandbox_scope == '' && inputs.journey == 'paid_value_loop' && secrets.GEMINI_API_KEY || '' }}");
            step.env.GEMINI_API_KEY = previous.env.GEMINI_API_KEY;
        }
        if (step.env?.NIGHTLY_SANDBOX_SCOPE) {
            expect(step.env.NIGHTLY_SANDBOX_SCOPE).toBe('${{ inputs.nightly_sandbox_scope }}');
            expect(step.run).toMatch(/if \[ "\$status" != '0' \] && \[ "\$NIGHTLY_SANDBOX_SCOPE" != '' \]/);
            expect(step.run).toContain('.stackStopped == "PASSED" and .stackDestroyed == "PASSED" and .stripeFixturesRemoved == "PASSED"');
            delete step.env.NIGHTLY_SANDBOX_SCOPE;
            step.run = step.run.replace(/(?:^|\n)if \[ "\$status" != '0' \] && \[ "\$NIGHTLY_SANDBOX_SCOPE" != '' \] &&\n[\s\S]*?\nfi\n/, '\n');
        }
    }
    return view;
}

describe('disposable test-mode journey consolidation', () => {
    it('dispatches exactly one former workload under its original protected environment and serialization', () => {
        const cases = {
            billing: ['billing-local-stack-journey.yml', 'journey'],
            account_deletion: ['account-deletion-local-stack.yml', 'deletion'],
        };
        expect(Object.keys(active.on)).toEqual(['workflow_dispatch', 'workflow_call']);
        const calls = active.on.workflow_call.inputs;
        expect(calls.nightly_manual_state_commit).toEqual({ required: false, type: 'string' });
        expect(calls.nightly_kickoff_mode).toEqual({ required: false, type: 'string' });
        // Optional and nightly only: a run started by hand has no such input, so it reads empty and proves both deletion legs.
        expect(calls.nightly_deletion_legs).toEqual({ required: false, type: 'string' });
        expect(active.on.workflow_dispatch.inputs).not.toHaveProperty('nightly_deletion_legs');
        expect(deletionLegsFor('')).toEqual(['J1.f', 'J7.d']);
        const { nightly_manual_state_commit: manualCommit, nightly_kickoff_mode: kickoffMode, nightly_deletion_legs: deletionLegs,
            ...originalCalls } = calls;
        expect([manualCommit, kickoffMode, deletionLegs]).toHaveLength(3);
        expect(Object.keys(originalCalls)).toEqual(['lane', 'acknowledge_test_mode', 'commit_sha', 'journey',
            'nightly_sandbox_scope', 'nightly_served_sha', 'nightly_scope_digest']);
        expect(Object.values(originalCalls)).toEqual(Array(7).fill({ required: true, type: 'string' }));
        expect(active.on.workflow_dispatch.inputs.lane).toEqual({
            description: 'Run a billing journey, both deletion journeys, or the commercial lifecycle',
            type: 'choice', required: true, default: 'billing', options: [...Object.keys(cases), 'commercial_lifecycle'],
        });
        expect(Object.keys(active.jobs)).toEqual(['journey', 'deletion', 'qualify']);
        for (const [lane, [file, id]] of Object.entries(cases)) {
            const old = read('product_release/evidence/retained/workflow-contracts/' + file);
            const { if: guard, ...job } = active.jobs[id];
            expect(guard).toBe("${{ inputs.lane == '" + lane + "' && (" + directManual + " || " + approvedNightly + ") }}");
            expect(active.permissions).toEqual(old.permissions);
            expect(active.concurrency).toEqual(old.concurrency);
            expect(manualView(job, old.jobs[id])).toEqual(old.jobs[id]);
            for (const [input, definition] of Object.entries(old.on.workflow_dispatch.inputs).filter(([key]) => key !== 'acknowledge_test_mode')) {
                expect(active.on.workflow_dispatch.inputs[input]).toEqual(definition);
            }
        }
        expect(existsSync('.github/workflows/account-deletion-local-stack.yml')).toBe(false);
        expect(existsSync('.github/workflows/stripe-commercial-lifecycle.yml')).toBe(false);
        const oldCommercial = read('product_release/evidence/retained/workflow-contracts/stripe-commercial-lifecycle.yml').jobs.qualify;
        const { if: guard, steps, ...settings } = active.jobs.qualify;
        expect(guard).toBe("${{ inputs.lane == 'commercial_lifecycle' && " + directManual + " }}");
        const { steps: oldSteps, ...oldSettings } = oldCommercial;
        expect(settings).toEqual(oldSettings);
        expect(steps.slice(1).map(reviewedStep)).toEqual(oldSteps.slice(1));
        expect(steps[0].run).toContain('test "$GITHUB_SHA" = "$EXPECTED_SHA"');
        expect(steps[0].run).toContain('if [ "$ACK"');
        expect(steps[0].run).not.toContain('inputs.');

    });
});
