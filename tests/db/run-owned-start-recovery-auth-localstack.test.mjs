// #2225 (Sam's review 3): the real Auth client path for the J7.c recovery's not-found check, proven against the DISPOSABLE
// local Supabase Auth (supabase start), never production. The real supabase-js admin client answers getUserById for a user
// that exists, after a real delete, for an id that never existed, and from a wrong route; authLookupStatus maps each.
//
// Inputs: LOCAL_SUPABASE_URL and LOCAL_SUPABASE_SERVICE_ROLE_KEY from `supabase status` of the disposable stack. The URL
// must be loopback, so this can never reach a hosted project. RUN_OWNED_AUTH_LOCALSTACK=required makes missing inputs a
// failure (the CI job sets it); otherwise the test skips locally where no stack runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { authLookupStatus } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';

const url = process.env.LOCAL_SUPABASE_URL ?? '';
const key = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? '';
const required = process.env.RUN_OWNED_AUTH_LOCALSTACK === 'required';
const loopback = (() => { try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname); } catch { return false; } })();

test('inputs: a loopback disposable stack only', { skip: !required && (!url || !key) && 'no disposable stack (set RUN_OWNED_AUTH_LOCALSTACK=required in CI)' }, () => {
    assert.ok(url && key, 'LOCAL_SUPABASE_URL and LOCAL_SUPABASE_SERVICE_ROLE_KEY are required');
    assert.ok(loopback, 'LOCAL_SUPABASE_URL must be a loopback address (disposable stack only)');
});

test('real Auth admin answers map strictly: found, not_found after a real delete, not_found for a never-created id, error on a wrong route',
    { skip: (!url || !key || !loopback) && 'no loopback disposable stack' }, async () => {
        const opts = { auth: { persistSession: false, autoRefreshToken: false } };
        const admin = createClient(url, key, opts);
        const email = `run-owned-auth-proof-${randomUUID()}@example.test`;
        const created = await admin.auth.admin.createUser({ email, email_confirm: true });
        assert.equal(created.error, null);
        const id = created.data.user.id;
        let deleted = false;
        try {
            assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(id), id), { status: 'found' });
            // Another existing user is never `found` for this id.
            assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(id), randomUUID()), { status: 'error' });

            const removed = await admin.auth.admin.deleteUser(id);
            assert.equal(removed.error, null);
            deleted = true;
            const gone = await admin.auth.admin.getUserById(id);
            assert.equal(gone.error?.status, 404, 'GoTrue answers 404 for a deleted id');
            assert.deepEqual(authLookupStatus(gone, id), { status: 'not_found' });

            const never = randomUUID();
            assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(never), never), { status: 'not_found' });

            // A client aimed at a route that does not exist gets the gateway's generic 404, never a user-not-found.
            const wrong = createClient(`${url.replace(/\/$/, '')}/no-such-route`, key, opts);
            const generic = await wrong.auth.admin.getUserById(never);
            assert.ok(generic.error, 'the wrong route answers with an error');
            assert.deepEqual(authLookupStatus(generic, never), { status: 'error' });
        } finally {
            if (!deleted) await admin.auth.admin.deleteUser(id);
        }
        // Residue: the proof user is gone.
        assert.deepEqual(authLookupStatus(await admin.auth.admin.getUserById(id), id), { status: 'not_found' });
    });
