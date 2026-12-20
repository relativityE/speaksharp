// #2225: the real-Auth proof's own callables, executed against a fake GoTrue admin so they run wherever node:test runs.
// The disposable-stack run itself (real supabase-js against `supabase start`) is the account_closure_run-owned-auth job;
// here real Auth is NOT RUN. Negative controls: the proof must fail when the fake answers the way a broken Auth would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { localStackInputs, proveRealAuthLookup, REAL_AUTH_CHECKS } from './run-owned-start-recovery-auth.localstack.mjs';

const ids = () => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; };
const userNotFound = { status: 404, code: 'user_not_found', message: 'User not found' };
const genericNotFound = { status: 404, message: 'no Route matched with those values' };

// GoTrue's admin answers for one users table. `faults` swaps a single answer to model a broken service.
function fakeAdmin(users = new Map(), faults = {}) {
    return { auth: { admin: {
        createUser: async ({ email }) => {
            const id = `11111111-1111-4111-8111-${String(users.size + 1).padStart(12, '0')}`;
            users.set(id, { id, email });
            return { data: { user: users.get(id) }, error: null };
        },
        getUserById: async id => {
            if (faults.lookup) return faults.lookup(id, users);
            return users.has(id) ? { data: { user: users.get(id) }, error: null } : { data: { user: null }, error: userNotFound };
        },
        deleteUser: async id => {
            if (faults.keepOnDelete) return { data: {}, error: null };
            users.delete(id);
            return { data: {}, error: null };
        },
    } } };
}
const wrongRoute = (answer = { data: { user: null }, error: genericNotFound }) =>
    ({ auth: { admin: { getUserById: async () => answer } } });

test('harness inputs: loopback disposable stack only, both values required', () => {
    assert.deepEqual(localStackInputs({ LOCAL_SUPABASE_URL: 'http://127.0.0.1:54321/', LOCAL_SUPABASE_SERVICE_ROLE_KEY: 'k' }),
        { url: 'http://127.0.0.1:54321', key: 'k' });
    assert.equal(localStackInputs({ LOCAL_SUPABASE_URL: 'http://localhost:54321', LOCAL_SUPABASE_SERVICE_ROLE_KEY: 'k' }).url,
        'http://localhost:54321');
    assert.throws(() => localStackInputs({ LOCAL_SUPABASE_SERVICE_ROLE_KEY: 'k' }), /are required/);
    assert.throws(() => localStackInputs({ LOCAL_SUPABASE_URL: 'http://127.0.0.1:54321' }), /are required/);
    assert.throws(() => localStackInputs({ LOCAL_SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', LOCAL_SUPABASE_SERVICE_ROLE_KEY: 'k' }),
        /loopback/, 'a hosted project is refused');
    assert.throws(() => localStackInputs({ LOCAL_SUPABASE_URL: 'not a url', LOCAL_SUPABASE_SERVICE_ROLE_KEY: 'k' }), /loopback/);
});

test('harness only (fake GoTrue, real Auth NOT RUN): a strict fake passes every check and leaves no residue', async () => {
    const users = new Map();
    const passed = await proveRealAuthLookup({ admin: fakeAdmin(users), wrongRouteAdmin: wrongRoute(), newId: ids() });
    assert.deepEqual(passed, [...REAL_AUTH_CHECKS]);
    assert.equal(users.size, 0);
});

test('harness control: a wrong route that answers user-not-found fails the proof', async () => {
    await assert.rejects(proveRealAuthLookup({ admin: fakeAdmin(), newId: ids(),
        wrongRouteAdmin: wrongRoute({ data: { user: null }, error: userNotFound }) }));
});

test('harness control: an Auth that answers a generic 404 for a deleted id fails the proof', async () => {
    await assert.rejects(proveRealAuthLookup({ wrongRouteAdmin: wrongRoute(), newId: ids(),
        admin: fakeAdmin(new Map(), { lookup: (id, users) => users.has(id)
            ? { data: { user: users.get(id) }, error: null } : { data: { user: null }, error: genericNotFound } }) }));
});

test('harness control: a delete that leaves the user behind fails the proof, and the user is not reported cleared', async () => {
    const users = new Map();
    await assert.rejects(proveRealAuthLookup({ admin: fakeAdmin(users, { keepOnDelete: true }), wrongRouteAdmin: wrongRoute(), newId: ids() }),
        /404/);
});
