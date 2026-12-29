import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const readRepoFile = (...parts: string[]) =>
  readFileSync(resolve(process.cwd(), ...parts), 'utf8');

describe('paid soft-launch billing contract', () => {
  it('deploys the Stripe billing portal edge function with checkout and webhook', () => {
    const workflow = readRepoFile('.github', 'workflows', 'deploy-supabase-migrations.yml');
    const config = readRepoFile('backend', 'supabase', 'config.toml');

    expect(workflow).toMatch(/publish-edge-functions\.mjs [^\n]*\bstripe-checkout\b/);
    expect(workflow).toMatch(/publish-edge-functions\.mjs [^\n]*\bstripe-webhook\b/);
    expect(workflow).toMatch(/publish-edge-functions\.mjs [^\n]*\bstripe-billing-portal\b/);
    expect(config).toMatch(/\[functions\.stripe-billing-portal\]/);
    expect(config).toMatch(/functions\/stripe-billing-portal\/index\.ts/);
  });

  it('parameterizes Edge deployment by explicit use case without coupling migrations', () => {
    const reusable = readRepoFile('.github', 'workflows', 'deploy-supabase-migrations.yml');
    const releaseCaller = readRepoFile('.github', 'workflows', 'deploy-supabase-edge-release.yml');
    const scopeValidator = readRepoFile('scripts', 'validate-edge-deploy-scope.sh');

    expect(reusable).toMatch(/workflow_call:[\s\S]*deploy_edge_functions:[\s\S]*type: boolean[\s\S]*required: true/);
    expect(reusable).not.toMatch(/deploy_edge_functions:[\s\S]{0,120}default:/);
    expect(reusable).not.toMatch(/edge_changes_present:\s*[\s\S]{0,80}type: boolean/);
    expect(scopeValidator).toMatch(/Edge source\/shared configuration changed but deploy_edge_functions=false/);
    expect(reusable).toMatch(/git diff --name-only "\$BEFORE_SHA" "\$HEAD_SHA"/);
    // Backend context changes must revoke deletion authority before deployment, and both the revocation and the
    // deployment wait for the verified T2 database prerequisites.
    expect(reusable).toMatch(/invalidate-account-closure-authority:\n\s+needs: \[validate-edge-configuration, verify-t2-database-prerequisites\]\n\s+if: \$\{\{[^\n]*needs\.verify-t2-database-prerequisites\.result == 'success'/);
    expect(reusable).toMatch(/deploy-edge-functions:[\s\S]*needs: \[validate-edge-configuration, verify-t2-database-prerequisites, invalidate-account-closure-authority, deploy-production-db\][\s\S]*deploy_edge_functions == 'true'/);
    expect(reusable).toMatch(/deploy-edge-functions:\n\s+needs: \[[^\n]*\]\n\s+if: \$\{\{[^\n]*needs\.verify-t2-database-prerequisites\.result == 'success'[^\n]*needs\.invalidate-account-closure-authority\.result == 'success'/);
    expect(reusable).toMatch(/needs\.invalidate-account-closure-authority\.result == 'success'/);
    expect(reusable).toMatch(/needs\.deploy-production-db\.result == 'success'/);
    expect(reusable).toMatch(/verify-edge-functions:[\s\S]*deploy_edge_functions == 'true'/);
    expect(releaseCaller).toMatch(/uses: \.\/\.github\/workflows\/deploy-supabase-migrations\.yml/);
    expect(releaseCaller).toMatch(/deploy_edge_functions: true/);
    expect(releaseCaller).toContain('if: ${{ false }}');
    expect(releaseCaller).toMatch(/backend\/supabase\/functions\/\*\*/);
    expect(releaseCaller).not.toMatch(/tests\/|docs\/|frontend\//);
    expect(releaseCaller).not.toMatch(/- ['"]\.github\/workflows\//);
    expect(releaseCaller).not.toMatch(/- ['"]scripts\/validate-edge-deploy-scope\.sh/);

    // Migration/secrets decisions remain tied to the explicit operation, not the Edge Boolean.
    expect(reusable).toMatch(/inputs\.operation == 'migrations'/);
    expect(reusable).toMatch(/inputs\.operation == 'secrets'/);
    expect(reusable).toMatch(/inputs\.confirm/);

    const validate = (paths: string[], deployEdge: boolean) => spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts', 'validate-edge-deploy-scope.sh'), String(deployEdge)],
      { input: `${paths.join('\n')}\n`, encoding: 'utf8' },
    );
    expect(validate(['backend/supabase/functions/get-ai-suggestions/index.ts'], false).status).toBe(1);
    expect(validate(['backend/supabase/config.toml'], false).status).toBe(1);
    expect(validate(['backend/supabase/import_map.json'], false).status).toBe(1);
    expect(validate([
      'tests/unit/example.test.ts',
      'docs/release.md',
      'frontend/src/App.tsx',
      '.github/workflows/deploy-supabase-migrations.yml',
      '.github/workflows/deploy-supabase-edge-release.yml',
      'scripts/validate-edge-deploy-scope.sh',
    ], false).status).toBe(0);
    expect(validate(['backend/supabase/functions/get-ai-suggestions/index.ts'], true).status).toBe(0);

    expect(reusable.match(/publish-edge-functions\.mjs [^\n]*\battest-session-engine\b/g)).toHaveLength(1);
    expect(reusable.match(/for function_name in[^\n]*attest-session-engine/g)).toHaveLength(1);
  });

  it('persists Stripe customer ids through the webhook RPC contract', () => {
    const migration = readRepoFile(
      'backend',
      'supabase',
      'migrations',
      '20260608190000_store_stripe_customer_id_in_webhook.sql'
    );

    expect(migration).toMatch(/p_stripe_customer_id text DEFAULT NULL/);
    expect(migration).toMatch(/stripe_customer_id = COALESCE\(v_customer_id, stripe_customer_id\)/);
    expect(migration).toMatch(/process_stripe_webhook_event\(text, text, text, uuid, text, text\)/);
    expect(migration).toMatch(/GRANT EXECUTE[\s\S]*TO service_role/);
  });
});
