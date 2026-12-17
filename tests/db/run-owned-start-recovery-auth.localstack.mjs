// #2225 (Sam's review 3): the real Auth client path for the J7.c recovery's not-found check, proven against the DISPOSABLE
// local Supabase Auth (supabase start), never production. The real supabase-js admin client answers getUserById for a user
// that exists, after a real delete, for an id that never existed, and from a wrong route; authLookupStatus maps each.
//
// This is a registered native helper, not a node:test file: a stack-only test skips wherever no stack runs, and native
// evidence must execute every test it selects. Its callables run against a fake admin in
// tests/db/run-owned-start-recovery-auth-localstack-plan.test.mjs; the account_closure_run-owned-auth job runs the CLI entry
// below on the disposable stack, where any missing input or failed assertion exits non-zero.
//
// Inputs: LOCAL_SUPABASE_URL and LOCAL_SUPABASE_SERVICE_ROLE_KEY from `supabase status` of the disposable stack. The URL
// must be loopback, so this can never reach a hosted project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { authLookupStatus } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
// Every check, in order. The CLI fails unless all of them ran: a partial run is not a pass.
export const REAL_AUTH_CHECKS = Object.freeze(['found', 'not_found_after_delete', 'not_found_never_created', 'wrong_route_error', 'no_residue']);

/** Validated inputs for the disposable stack only; throws on anything missing or non-loopback. */
export function localStackInputs(env) {
    const url = env.LOCAL_SUPABASE_URL ?? '';
    const key = env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? '';
    assert.ok(url && key, 'LOCAL_SUPABASE_URL and LOCAL_SUPABASE_SERVICE_ROLE_KEY are required');
    let host = '';
    try { host = new URL(url).hostname; } catch { /* unparseable is refused below */ }
    assert.ok(LOOPBACK_HOSTS.includes(host), 'LOCAL_SUPABASE_URL must be a loopback address (disposable stack only)');
    return { url: url.replace(/\/$/, ''), key };
}

/**
 * The strict lookup proof against one admin client and one aimed at a route that does not exist. Creates one proof user,
 * deletes it, and asserts the residue is gone. Returns the checks it passed, in order.
 */
export async function proveRealAuthLookup({ admin, wrongRouteAdmin, newId = randomUUID }) {
    const passed = [];
    const email = `run-owned-auth-proof-${newId()}@example.test`;
    const created = await admin.auth.admin.createUser({ email, email_confirm: true });
    assert.equal(created.error, null);
    const id = created.data.user.id;
    let deleted = false;
    try {
        assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(id), id), { status: 'found' });
        // Another existing user is never `found` for this id.
        assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(id), newId()), { status: 'error' });
        passed.push('found');

        const removed = await admin.auth.admin.deleteUser(id);
        assert.equal(removed.error, null);
        deleted = true;
        const gone = await admin.auth.admin.getUserById(id);
        assert.equal(gone.error?.status, 404, 'GoTrue answers 404 for a deleted id');
        assert.deepEqual(authLookupStatus(gone, id), { status: 'not_found' });
        passed.push('not_found_after_delete');

        const never = newId();
        assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(never), never), { status: 'not_found' });
        passed.push('not_found_never_created');

        // A client aimed at a route that does not exist gets the gateway's generic 404, never a user-not-found.
        const generic = await wrongRouteAdmin.auth.admin.getUserById(never);
        assert.ok(generic.error, 'the wrong route answers with an error');
        assert.deepEqual(authLookupStatus(generic, never), { status: 'error' });
        passed.push('wrong_route_error');
    } finally {
        if (!deleted) await admin.auth.admin.deleteUser(id);
    }
    // Residue: the proof user is gone.
    assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(id), id), { status: 'not_found' });
    passed.push('no_residue');
    return passed;
}

async function main() {
    const { url, key } = localStackInputs(process.env);
    const { createClient } = await import('@supabase/supabase-js');
    const opts = { auth: { persistSession: false, autoRefreshToken: false } };
    const passed = await proveRealAuthLookup({
        admin: createClient(url, key, opts),
        wrongRouteAdmin: createClient(`${url}/no-such-route`, key, opts),
    });
    assert.deepEqual(passed, [...REAL_AUTH_CHECKS], 'every real-Auth check must execute, in order');
    passed.forEach((name, index) => console.log(`ok ${index + 1} - ${name}`));
    console.log(`# real Auth lookup proof: ${passed.length} checks passed on the loopback disposable stack`);
}

const invokedDirectly = () => {
    try { return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (invokedDirectly()) {
    main().catch(error => {
        console.error(`::error::real Auth lookup proof failed: ${error?.message ?? error}`);
        process.exit(1);
    });
}
