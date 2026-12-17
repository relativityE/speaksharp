#!/usr/bin/env node
'use strict';
// Runtime credential presence check for a protected nightly child job. The workflow-contract test proves each leg is
// MAPPED its secrets; this proves they actually arrived non-empty before any browser, account or Stripe work starts.
// Output is fixed reason codes and secret NAMES only: never a value, a length, a prefix or a hash.

const ROUTES = Object.freeze({
    ordinary: ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'POSTHOG_PERSONAL_API_KEY', 'POSTHOG_PROJECT_ID'],
    'coaching-gemini': ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'POSTHOG_PERSONAL_API_KEY', 'POSTHOG_PROJECT_ID'],
    'coaching-claude': ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'POSTHOG_PERSONAL_API_KEY', 'POSTHOG_PROJECT_ID',
        'NIGHTLY_COACHING_PROVIDER_GRANT'],
    sandbox: ['STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PRO_PRICE_ID'],
});

/** @returns {{ok: boolean, codes: string[]}} codes are fixed strings built only from the route table. */
function checkCredentials(route, env) {
    const names = Object.hasOwn(ROUTES, route) ? ROUTES[route] : null;
    if (!names) return { ok: false, codes: ['credential-route-unknown'] };
    const missing = names.filter(name => typeof env[name] !== 'string' || env[name].trim() === '');
    return missing.length
        ? { ok: false, codes: missing.map(name => `credential-missing:${name}`) }
        : { ok: true, codes: [`credentials-present:${route}`] };
}

if (require.main === module) {
    const { ok, codes } = checkCredentials(process.argv[2], process.env);
    for (const code of codes) process.stdout.write(`${code}\n`);
    process.exitCode = ok ? 0 : 1;
}

module.exports = { ROUTES, checkCredentials };
