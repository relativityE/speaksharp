import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { committedFunctions, functionUpload } from '../../scripts/publish-edge-functions.mjs';

// P0.3 regression guard: the exact-origin CORS policy lives INSIDE each edge function (corsGuard),
// but the Supabase gateway runs BEFORE the function. If a browser-callable function is deployed
// WITHOUT `--no-verify-jwt`, the gateway rejects unauthenticated requests with `401` +
// `Access-Control-Allow-Origin: *` before corsGuard ever runs — so hostile origins are NOT given a
// 403 and a wildcard ACAO leaks on the rejection. Every browser-callable function must therefore be
// deployed with `--no-verify-jwt` (JWT auth then happens in-function + at the PostgREST boundary),
// so corsGuard executes first. Edge publication is centralized in the reusable workflow, so this
// guard requires exactly one canonical deploy block and fails if a rename drops coverage.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(
  resolve(ROOT, '.github/workflows/deploy-supabase-migrations.yml'),
  'utf8',
);

// Functions a browser calls cross-origin — the exact-origin CORS guard must be able to run first.
const BROWSER_CALLABLE = [
  'account-closure',
  'attest-session-engine',
  'check-usage-limit',
  'get-ai-suggestions',
  'objective-register-source',
  'stripe-checkout',
  'stripe-billing-portal',
];

// Server-to-server functions: NOT browser-callable, but intentionally also deployed with
// --no-verify-jwt (they carry no browser JWT — Stripe signature / agent secret / smoke secret).
const SERVER_TO_SERVER = ['stripe-webhook', 'create-user', 'observability-smoke'];

/** The canonical release: one publisher call, whose settings stand in for `--no-verify-jwt`. */
const publications = [...workflow.matchAll(/publish-edge-functions\.mjs ([a-z -]+)$/gm)].map(m => m[1].split(' '));
const source = committedFunctions(ROOT, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim());
const publishedOpen = names => Object.fromEntries(names.map(name => [name, functionUpload(name, source).metadata.verify_jwt === false]));

describe('P0.3 — edge CORS requires gateway JWT pass-through so corsGuard runs first', () => {
  it('centralizes publication in exactly one reusable publisher call', () => {
    expect(publications).toHaveLength(1);
  });

  // Deletion rollout step 5 (plan #1952): one narrow route publishes only account-closure, still through the CLI.
  it('the only other deploy is the narrow account-closure route, with --no-verify-jwt', () => {
    const narrow = workflow.split('\n').filter(line => /functions deploy \S+ --/.test(line) && !line.trim().startsWith('#'));
    expect(narrow).toHaveLength(1);
    expect(narrow[0]).toMatch(/functions deploy account-closure .*--no-verify-jwt/);
  });

  it('every browser-callable function is deployed with --no-verify-jwt in the canonical block', () => {
    const map = publishedOpen(publications[0]);
    for (const fn of BROWSER_CALLABLE) expect(map[fn], `${fn} must be published with verify_jwt off`).toBe(true);
  });

  it('server-to-server functions retain --no-verify-jwt in the canonical block', () => {
    const map = publishedOpen(publications[0]);
    for (const fn of SERVER_TO_SERVER) expect(map[fn], `${fn} must be published with verify_jwt off`).toBe(true);
  });

  it('keeps the retired guided waitlist out of the production deployment manifest', () => {
    expect(publications.flat()).not.toContain('guided-waitlist');
    expect(workflow).not.toMatch(/functions deploy guided-waitlist/);
  });

  it('includes account closure in both deploy and hosted verification inventories', () => {
    const config = readFileSync(resolve(ROOT, 'backend/supabase/config.toml'), 'utf8');
    expect(publishedOpen(publications[0])['account-closure']).toBe(true);
    expect(workflow).toMatch(/for function_name in[^\n]* account-closure; do/);
    expect(config).toMatch(/\[functions\.account-closure\][\s\S]*entrypoint = "\.\/functions\/account-closure\/index\.ts"/);
  });
});
