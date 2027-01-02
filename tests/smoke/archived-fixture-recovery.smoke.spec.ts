/**
 * Archived-fixture recovery REHEARSAL against a DISPOSABLE local Supabase stack only (scripts/j1d-smoke/stack.sh): the real
 * Auth service, the real Storage service and Postgres with every migration.
 *
 * A recovery of one finished test account cannot be one transaction: the account is deleted by an HTTP call to the Auth admin
 * API, which runs in the Auth service's own transaction. So the rehearsal is THREE SEPARATE STEPS and says so:
 *
 *   1 check     short reads of the account's open save, recording lease and Storage objects. NOTHING stays locked afterwards.
 *   2 delete    the Auth admin API call. Its answer is only an answer: it is never used as proof of what the database holds.
 *   3 readback  every residue table, Auth and Storage, read independently as the database owner.
 *
 * A clean readback after a delete proves nothing was LEFT. It does not prove nothing was LOST, and it is not a rollback: the
 * cases below show what a writer that arrives between step 1 and step 2 actually experiences.
 *
 *   clean      an idle account: deleted, and every table that was occupied before reads zero after (so the zero means something).
 *   take race  a recording start admitted in an open transaction that step 1 cannot see: the Auth delete WAITS for it, is then
 *              REFUSED by the database guard, and nothing of the account is removed (account, lease, save obligation, profile).
 *   after      once Auth has deleted the account, a late recording start for it is refused and leaves nothing.
 *   non-take   KNOWN GAP, pinned as it is today: a vocabulary row the user commits in the gap is erased by the delete, and the
 *              readback is clean. No guard covers non-take writes. The contrast with the take race is the point.
 *   storage    an object under the account's folder makes step 1 HOLD with no delete attempted. Auth does not own Storage: the
 *              object is removed through the Storage API, and what an Auth delete does to an object left behind is recorded.
 *   trial      the address-keyed trial record after the Auth delete: still there, unowned, with the stamp it had. Removed through
 *              the real data API only by exact address + that stamp + no owner; a wrong stamp or a re-signup removes nothing.
 *   ban        an Auth ban refuses a new sign-in and a token refresh; what a token issued BEFORE the ban can still do is recorded.
 *
 * Every account is created here, on loopback, and dies with the stack. Nothing is read from or written to a hosted project; no
 * production identity, digest or address appears. This is NOT the recovery adapter (scripts/archived-j7c-recovery.mjs is not
 * called and no production caller is wired) and it authorises no cleanup. Output is content-free: closed values and counts.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { RESIDUE_CHECKS } from '../live/helpers/runOwnedCleanup';
import { loopbackTargets, smokeIdentity } from './j1dSmokeChecks';

const API = process.env.J1D_SMOKE_API_URL ?? '';
const ANON = process.env.J1D_SMOKE_ANON_KEY ?? '';
const SERVICE_ROLE = process.env.J1D_SMOKE_SERVICE_ROLE_KEY ?? '';
const STATE = process.env.J1D_SMOKE_STATE ?? '';
const RUN = /^\d+$/.test(process.env.GITHUB_RUN_ID ?? '') ? process.env.GITHUB_RUN_ID! : 'local';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WRITER = 'rehearsal_take_writer';
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const note = (name: string, values: Record<string, string | number | boolean>) =>
    console.log(`ARCHIVED_FIXTURE_REHEARSAL ${name} ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' ')}`);

// ── the stack's own database, on loopback (scratch stack only) ──────────────────────────────────────────────────────────
let pgEnv: NodeJS.ProcessEnv | null = null;
function databaseEnv(): NodeJS.ProcessEnv {
    if (pgEnv) return pgEnv;
    expect(STATE.length > 0, 'the stack state directory comes from scripts/j1d-smoke/stack.sh').toBe(true);
    const status = JSON.parse(execFileSync('supabase', ['status', '--workdir', `${STATE}/workdir`, '-o', 'json'],
        { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] })) as { DB_URL?: string };
    const url = new URL(status.DB_URL ?? '');
    expect(['postgresql:', 'postgres:'].includes(url.protocol) && ['127.0.0.1', 'localhost'].includes(url.hostname), 'the database must be the loopback stack').toBe(true);
    pgEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))), PGHOST: url.hostname, PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1) || 'postgres', PGCONNECT_TIMEOUT: '10' };
    return pgEnv;
}
const PSQL = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const sql = (text: string): string => execFileSync('psql', [...PSQL, '-c', text], { env: databaseEnv(), encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const count = (text: string): number => Number(sql(text));
/** A second connection whose transaction stays open until `finish`: the writer an earlier read cannot see. */
function held(text: string) {
    const child = spawn('psql', PSQL, { env: { ...databaseEnv(), PGAPPNAME: WRITER }, stdio: ['pipe', 'pipe', 'ignore'] });
    const state = { stdout: '', exited: false };
    child.stdout.on('data', (x) => { state.stdout += x; });
    const done = new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
        child.on('error', reject); child.on('close', (code) => { state.exited = true; resolve({ code, stdout: state.stdout }); });
    });
    child.stdin.write(`${text}\n`);
    return { exited: () => state.exited, finish: (last: string) => { child.stdin.end(`${last}\n`); return done; } };
}
async function waitFor(what: string, check: () => boolean, ms = 30_000): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (check()) return; await delay(100); }
    throw new Error(`rehearsal barrier absent: ${what}`);
}
/** PostgREST's own request settings for a signed-in user, so the product's functions and policies see that user. */
function userSettings(uid: string, local: boolean): string {
    if (!UUID.test(uid)) throw new Error('malformed account id');
    const set = (k: string, v: string) => `SELECT set_config('${k}','${v}',${local}) IS NOT NULL;`;
    return `SET ${local ? 'LOCAL ' : ''}ROLE authenticated; ${set('request.jwt.claims', `{"sub":"${uid}","role":"authenticated"}`)} ${set('request.jwt.claim.sub', uid)} ${set('request.jwt.claim.role', 'authenticated')}`;
}
/** The product's recording start, answered as `<acquired>:<reason>` (closed values). */
const startRecording = (lease: string) =>
    `SELECT coalesce(r->>'acquired','')||':'||coalesce(r->>'reason','') FROM (SELECT public.acquire_recording_lease('${lease}'::uuid,'rehearsal',false) AS r) q;`;

// ── accounts and independent reads ──────────────────────────────────────────────────────────────────────────────────────
function stackAdmin(): SupabaseClient {
    expect(loopbackTargets({ api: API }), 'the API must be loopback before anything is created').toEqual({ status: 'PASS', reason: 'loopback_only' });
    expect(SERVICE_ROLE.length > 20 && ANON.length > 20, 'the disposable stack keys come from scripts/j1d-smoke/stack.sh').toBe(true);
    return createClient(API, SERVICE_ROLE, { auth: { persistSession: false, autoRefreshToken: false } });
}
type Account = { uid: string; email: string; password: string };
async function account(admin: SupabaseClient, label: string, reuse?: string): Promise<Account> {
    const email = reuse ?? smokeIdentity(Date.now(), RUN, label);
    const password = randomBytes(18).toString('base64url');
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user || !UUID.test(data.user.id)) throw new Error('rehearsal account not created');
    return { uid: data.user.id, email, password };
}
async function signedIn(a: Account): Promise<SupabaseClient> {
    const client = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await client.auth.signInWithPassword({ email: a.email, password: a.password });
    if (error) throw new Error('rehearsal sign-in refused');
    return client;
}
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
type Counts = Record<string, number>;
const storageObjects = (a: Account) => count(`SELECT count(*) FROM storage.objects WHERE owner_id='${a.uid}' OR owner='${a.uid}' OR name LIKE '${a.uid}/%'`);
/** Step 3. One count per table as the database owner; never derived from the Auth answer or from the helper under rehearsal. */
function readback(a: Account): Counts {
    const out: Counts = {};
    for (const { table, column } of RESIDUE_CHECKS) out[table] = count(`SELECT count(*) FROM public.${table} WHERE ${column}='${a.uid}'`);
    out.account_save_obligations = count(`SELECT count(*) FROM public.account_save_obligations WHERE user_id='${a.uid}'`);
    out['auth.users'] = count(`SELECT count(*) FROM auth.users WHERE id='${a.uid}'`);
    out['auth.identities'] = count(`SELECT count(*) FROM auth.identities WHERE user_id='${a.uid}'`);
    out['auth.sessions'] = count(`SELECT count(*) FROM auth.sessions WHERE user_id='${a.uid}'`);
    out['auth.refresh_tokens'] = count(`SELECT count(*) FROM auth.refresh_tokens WHERE user_id='${a.uid}'`);
    out['storage.objects'] = storageObjects(a);
    return out;
}
const nonZero = (r: Counts) => Object.entries(r).filter(([, n]) => n !== 0).map(([k]) => k).sort();
const removed = (before: Counts, after: Counts) => Object.keys(before).filter((k) => after[k] < before[k]).sort();
/** The trial record is keyed by address and outlives the account by design. */
type Trial = 'absent' | 'owned' | 'unowned' | 'other';
function trialRecord(a: Account): Trial {
    const row = sql(`SELECT coalesce(user_id::text,'null') FROM public.trial_entitlements WHERE lower(email)=lower(${lit(a.email)})`);
    return row === '' ? 'absent' : row === a.uid ? 'owned' : row === 'null' ? 'unowned' : 'other';
}
const openSaves = (a: Account) => count(`SELECT count(*) FROM public.account_save_obligations WHERE user_id='${a.uid}' AND phase<>'completed'`);
const leases = (a: Account) => count(`SELECT count(*) FROM public.active_recording_lease WHERE user_id='${a.uid}'`);
const vocabulary = (a: Account) => count(`SELECT count(*) FROM public.user_filler_words WHERE user_id='${a.uid}'`);

// ── the three separate steps ────────────────────────────────────────────────────────────────────────────────────────────
type Verdict = 'hold_no_delete' | 'deleted_zero_residue' | 'deleted_with_residue' | 'refused_nothing_removed' | 'refused_but_removed' | 'answer_disagrees_with_read';
type Split = { held: string[]; deletion: 'not_attempted' | 'deleted' | 'refused'; status: number; before: Counts; after: Counts; trial: [Trial, Trial]; verdict: Verdict };
type Hooks = { afterCheck?: () => Promise<void>; whileDeleting?: (settled: () => boolean) => Promise<void> };
/** Step 1's reads. Nothing is locked when this returns: whatever happens next can happen before step 2. */
const check = (a: Account) => Object.entries({ open_saves: openSaves(a), leases: leases(a), storage_objects: storageObjects(a) }).filter(([, n]) => n !== 0).map(([k]) => k);
async function splitRecovery(admin: SupabaseClient, a: Account, hooks: Hooks = {}): Promise<Split> {
    const held = check(a);                                                          // 1 check
    const before = readback(a);
    const trialBefore = trialRecord(a);
    if (held.length > 0) return { held, deletion: 'not_attempted', status: 0, before, after: readback(a), trial: [trialBefore, trialRecord(a)], verdict: 'hold_no_delete' };
    await hooks.afterCheck?.();                                                     //   the gap
    let settled = false;
    const call = admin.auth.admin.deleteUser(a.uid).finally(() => { settled = true; });   // 2 delete: the Auth service's own transaction
    await hooks.whileDeleting?.(() => settled);
    const { error } = await call;
    const after = readback(a);                                                      // 3 readback: independent of step 2's answer
    const present = after['auth.users'] === 1;
    const deletion = error ? 'refused' : 'deleted';
    const verdict: Verdict = (deletion === 'deleted') === present ? 'answer_disagrees_with_read'
        : deletion === 'deleted' ? (nonZero(after).length === 0 ? 'deleted_zero_residue' : 'deleted_with_residue')
            : removed(before, after).length === 0 ? 'refused_nothing_removed' : 'refused_but_removed';
    return { held, deletion, status: error?.status ?? 0, before, after, trial: [trialBefore, trialRecord(a)], verdict };
}

test.describe.configure({ mode: 'serial' });

test('clean: an idle account is deleted through Auth and every table it occupied reads zero afterwards', async () => {
    const admin = stackAdmin();
    const a = await account(admin, 'recovery-clean');
    const client = await signedIn(a);
    expect((await client.from('user_filler_words').insert({ user_id: a.uid, word: 'rehearsal' })).error, 'the signed-in user writes one vocabulary row').toBeNull();

    const r = await splitRecovery(admin, a);
    // Negative control: the tables this account really occupied were non-zero before, so the zero afterwards is not vacuous.
    expect(nonZero(r.before)).toEqual(expect.arrayContaining(['auth.identities', 'auth.sessions', 'auth.users', 'user_filler_words', 'user_profiles']));
    expect(r.verdict, `non-zero after: ${nonZero(r.after).join(',')}`).toBe('deleted_zero_residue');
    // The address-keyed trial record is not the account's row: it survives unowned (or was never written). Recorded for the recovery.
    expect(r.trial[0] === 'owned' ? r.trial[1] === 'unowned' : ['absent', 'unowned'].includes(r.trial[1]), `trial ${r.trial.join('->')}`).toBe(true);
    note('clean', { verdict: r.verdict, tables_read: Object.keys(r.after).length, occupied_before: nonZero(r.before).length, trial_before: r.trial[0], trial_after: r.trial[1] });
});

test('take race: a recording start admitted in the gap makes the Auth delete wait, then refuse; nothing is removed', async () => {
    const admin = stackAdmin();
    const a = await account(admin, 'recovery-take-race');
    let writer: ReturnType<typeof held> | null = null;
    let waited = false;
    let answer = '';
    const r = await splitRecovery(admin, a, {
        afterCheck: async () => {
            // After the check saw an idle account: the user presses Start. The transaction is admitted but not yet committed.
            const w = held(`BEGIN; ${userSettings(a.uid, true)} ${startRecording(randomUUID())}`);
            writer = w;
            await waitFor('the writer holds its transaction open', () => {
                if (w.exited()) throw new Error('the writer ended before the delete');
                return sql(`SELECT count(*) FROM pg_stat_activity WHERE application_name='${WRITER}' AND state='idle in transaction'`) === '1';
            });
            expect(check(a), 'a second check still cannot see the uncommitted start').toEqual([]);
        },
        whileDeleting: async (settled) => {
            const blocked = () => sql(`SELECT count(*) FROM pg_stat_activity w WHERE (SELECT pid FROM pg_stat_activity WHERE application_name='${WRITER}' LIMIT 1) = ANY(pg_blocking_pids(w.pid))`) !== '0';
            await waitFor('the Auth delete waits on the writer, or settles', () => { waited = waited || blocked(); return waited || settled(); });
            const committed = await writer!.finish('COMMIT;');
            answer = committed.code === 0 ? (committed.stdout.trim().split('\n').at(-1) ?? '') : `exit_${committed.code}`;
        },
    });
    expect(answer, 'the recording start was admitted and committed').toBe('true:');
    expect(waited, 'the Auth delete WAITED for the in-flight recording start instead of overtaking it').toBe(true);
    expect(r.verdict, `removed: ${removed(r.before, r.after).join(',')}`).toBe('refused_nothing_removed');
    expect([openSaves(a), leases(a), r.after.user_profiles, r.trial[1]], 'the take, its save obligation, the profile and the trial record are all there')
        .toEqual([1, 1, r.before.user_profiles, r.trial[0]]);
    note('take_race', { verdict: r.verdict, delete_waited: waited, http_status: r.status, open_saves: openSaves(a), leases: leases(a), trial_after: r.trial[1] });
});

test('after: once Auth has deleted the account, a late recording start is refused and leaves nothing', async () => {
    const admin = stackAdmin();
    const a = await account(admin, 'recovery-after');
    expect((await splitRecovery(admin, a)).verdict).toBe('deleted_zero_residue');
    let answer: string;
    try { answer = sql(`${userSettings(a.uid, false)} ${startRecording(randomUUID())}`).split('\n').at(-1) ?? ''; } catch { answer = 'error'; }
    expect(answer.startsWith('true'), `a start for a deleted account is never admitted (${answer})`).toBe(false);
    expect(nonZero(readback(a)), 'and it leaves no save, lease or account').toEqual([]);
    note('after', { late_start: answer, residue: 0 });
});

test('non-take (KNOWN GAP, pinned): a vocabulary row committed in the gap is erased by the delete, with a clean readback', async () => {
    const admin = stackAdmin();
    const a = await account(admin, 'recovery-non-take');
    const client = await signedIn(a);
    let committed = 0;
    const r = await splitRecovery(admin, a, {
        afterCheck: async () => {
            // After the check, before the delete: the still-signed-in user saves a custom filler word. A committed product write.
            expect((await client.from('user_filler_words').insert({ user_id: a.uid, word: 'latewrite' })).error).toBeNull();
            committed = vocabulary(a);
        },
    });
    expect(committed, 'the late write was really there before the delete').toBe(1);
    // Pinned as it is today: no guard refuses the delete, the late row is gone and the readback is clean. Zero after the delete
    // therefore does NOT show that nothing was lost. If non-take writes are ever fenced, this expectation is the one that changes.
    expect([r.verdict, r.before.user_filler_words, vocabulary(a)]).toEqual(['deleted_zero_residue', 0, 0]);
    note('non_take', { verdict: r.verdict, late_write_committed: committed, late_row_after: vocabulary(a), lost_without_trace: true });
});

test('storage: an object under the account folder holds the check; it leaves only through the Storage API', async () => {
    const admin = stackAdmin();
    const bucket = `rehearsal-${RUN}-${randomBytes(4).toString('hex')}`;
    expect((await admin.storage.createBucket(bucket, { public: false })).error, 'a private scratch bucket on the disposable stack').toBeNull();
    const put = async (a: Account) => expect((await admin.storage.from(bucket).upload(`${a.uid}/note.txt`, Buffer.from('rehearsal'), { contentType: 'text/plain' })).error).toBeNull();

    // The intended order: the check holds, Storage is emptied through its own API, then the three steps run clean.
    const a = await account(admin, 'recovery-storage');
    await put(a);
    const heldRun = await splitRecovery(admin, a);
    expect([heldRun.verdict, heldRun.held, heldRun.after['auth.users'], removed(heldRun.before, heldRun.after)], 'the check holds and no delete is attempted')
        .toEqual(['hold_no_delete', ['storage_objects'], 1, []]);
    expect((await admin.storage.from(bucket).remove([`${a.uid}/note.txt`])).error, 'the Storage API removes the object').toBeNull();
    expect(storageObjects(a), 'independent read: Storage holds nothing for the account').toBe(0);
    expect((await splitRecovery(admin, a)).verdict).toBe('deleted_zero_residue');

    // Recorded, not assumed: what the Auth delete does to an object that is still there (Auth does not own Storage).
    const b = await account(admin, 'recovery-storage-orphan');
    await put(b);
    const { error } = await admin.auth.admin.deleteUser(b.uid);
    const left = storageObjects(b);
    const authGone = count(`SELECT count(*) FROM auth.users WHERE id='${b.uid}'`) === 0;
    expect(authGone, 'the answer and the read agree').toBe(!error);
    if (left > 0) {
        expect((await admin.storage.from(bucket).remove([`${b.uid}/note.txt`])).error).toBeNull();
        expect(storageObjects(b), 'the orphan leaves through the Storage API').toBe(0);
    }
    note('storage', { held_on: heldRun.held.join('+'), after_storage_api: 'deleted_zero_residue', auth_delete_with_object: error ? 'refused' : 'deleted', objects_left_by_auth_delete: left });
    expect((await admin.storage.emptyBucket(bucket)).error).toBeNull();
    expect((await admin.storage.deleteBucket(bucket)).error, 'the scratch bucket is removed').toBeNull();
});

test('trial: the record outlives the Auth delete unowned, and leaves only by exact address, stamp and no owner', async () => {
    const admin = stackAdmin();
    type Row = { email: string; user_id: string | null; updated_at: string };
    const read = async (a: Account): Promise<Row[]> => {
        const { data, error } = await admin.from('trial_entitlements').select('email,user_id,updated_at').eq('email', a.email.toLowerCase());
        if (error || !Array.isArray(data)) throw new Error('trial record read failed');
        return data as Row[];
    };
    /** The exact conditional delete a recovery makes AFTER the Auth delete, through the real data API. Rows removed. */
    const removeUnowned = async (a: Account, stamp: string): Promise<number> => {
        const { data, error } = await admin.from('trial_entitlements').delete().eq('email', a.email.toLowerCase()).eq('updated_at', stamp).is('user_id', null).select('email');
        if (error || !Array.isArray(data)) throw new Error('trial record delete failed');
        return data.length;
    };

    // The intended order: read the owned record and its stamp, Auth delete, then the conditional delete, then the readback.
    const a = await account(admin, 'recovery-trial');
    const owned = await read(a);
    expect(owned.map((r) => r.user_id), 'before: exactly one record, owned by the account').toEqual([a.uid]);
    const stamp = owned[0].updated_at;
    expect((await splitRecovery(admin, a)).verdict).toBe('deleted_zero_residue');
    const orphan = await read(a);
    expect(orphan.map((r) => [r.user_id, r.updated_at === stamp]), 'after the Auth delete: still there, unowned, stamp unchanged').toEqual([[null, true]]);
    // Negative controls: a stamp that is not the one read removes nothing, and the record is still there afterwards.
    expect(await removeUnowned(a, new Date(Date.parse(stamp) + 1000).toISOString()), 'a different stamp removes nothing').toBe(0);
    expect((await read(a)).length).toBe(1);
    expect(await removeUnowned(a, stamp), 'the stamp exactly as read removes exactly this record').toBe(1);
    expect((await read(a)).length, 'independent read by address: gone').toBe(0);
    expect(await removeUnowned(a, stamp), 'a repeat removes nothing').toBe(0);

    // A person signs up again with the same address between the Auth delete and the conditional delete: nothing of theirs goes.
    const b = await account(admin, 'recovery-trial-resignup');
    const first = (await read(b))[0];
    expect((await splitRecovery(admin, b)).verdict).toBe('deleted_zero_residue');
    const again = await account(admin, 'recovery-trial-resignup', b.email);
    const rebound = await read(b);
    expect(rebound.map((r) => r.user_id), 'the record now belongs to the new account').toEqual([again.uid]);
    expect(await removeUnowned(b, first.updated_at), 'the earlier stamp removes nothing from the new owner').toBe(0);
    expect(await removeUnowned(b, rebound[0].updated_at), 'nor does the current stamp, while it has an owner').toBe(0);
    expect((await read(b)).map((r) => r.user_id)).toEqual([again.uid]);
    note('trial', { after_auth_delete: 'unowned_same_stamp', wrong_stamp_removed: 0, exact_removed: 1, resignup_restamped: rebound[0].updated_at !== first.updated_at, resignup_removed: 0 });
    expect((await admin.auth.admin.deleteUser(again.uid)).error, 'the re-signup account is removed').toBeNull();
});

test('ban: an Auth ban refuses a new sign-in and a token refresh; an earlier token is recorded for what it can still do', async () => {
    const admin = stackAdmin();
    const a = await account(admin, 'recovery-ban');
    const client = await signedIn(a);
    expect((await admin.auth.admin.updateUserById(a.uid, { ban_duration: '24h' })).error, 'the Auth admin API bans the account').toBeNull();
    const fresh = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
    expect((await fresh.auth.signInWithPassword({ email: a.email, password: a.password })).error, 'a banned account cannot sign in again').not.toBeNull();
    // The token issued BEFORE the ban, used before any refresh. Recorded, not assumed: a ban is not a fence for writes already possible.
    const write = (await client.from('user_filler_words').insert({ user_id: a.uid, word: 'afterban' })).error ? 'refused' : 'accepted';
    expect(vocabulary(a), 'the database agrees with what the client was told').toBe(write === 'accepted' ? 1 : 0);
    expect((await client.auth.refreshSession()).error, 'a banned account cannot refresh its session').not.toBeNull();
    note('ban', { new_sign_in: 'refused', refresh: 'refused', write_with_earlier_token: write });
    expect((await admin.auth.admin.deleteUser(a.uid)).error, 'the rehearsal account is removed').toBeNull();
});
