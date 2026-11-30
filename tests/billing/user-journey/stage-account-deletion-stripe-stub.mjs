// Test-only runner transform, never a production runtime branch.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const index = new URL('../../../backend/supabase/functions/account-closure/index.ts', import.meta.url);
const target = 'Stripe.createFetchHttpClient()';
export function withLocalStripeTransport(source) {
    if (source.split(target).length !== 3) throw new Error('Stripe transport binding changed; review before running');
    const local = `Stripe.createFetchHttpClient(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if ((init?.method ?? 'GET').toUpperCase() !== 'GET' || url.origin !== 'https://api.stripe.com'
        || url.pathname !== '/v1/checkout/sessions' || url.searchParams.get('limit') !== '100'
        || [...url.searchParams.keys()].some((key) => key !== 'limit')) {
        throw new Error('unmodeled Stripe operation; no request sent');
      }
      console.info('[draft-deletion-proof] local Stripe checkout-list stub used');
      return new Response(JSON.stringify({ object: 'list', data: [], has_more: false, url: '/v1/checkout/sessions' }),
        { headers: { 'content-type': 'application/json' } });
    })`;
    return source.replaceAll(target, local);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.env.GITHUB_ACTIONS !== 'true'
        || process.env.GITHUB_REF !== 'refs/heads/fix/account-closure-email-minimization') {
        throw new Error('test transport is restricted to the draft-proof runner');
    }
    writeFileSync(index, withLocalStripeTransport(readFileSync(index, 'utf8')));
}
