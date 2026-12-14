// @vitest-environment node
// J6 LOCAL-STACK RECEIPT: one account, two places. B (another device, or another tab) is refused while A is open, and is
// admitted only after A's confirmed close. Sam (ledger, Dec 14): "prove B is refused while A is open and admitted only after
// A's confirmed close. Include a control that would catch early admission. Share the build-bound receipt and distinguish
// browser from database observations. Local only; no new PR or hosted run."
//
// WHAT RUNS: an owned, disposable native PostgreSQL cluster (initdb for this run, removed after), the product migration
// chain exactly as the PGlite chain suites replay it, one-instance enforcement OFF (diagnostic) then ON (set by the operator
// switch and read back). Every product call is the app's own RPC as the signed-in person: their Auth session claim and, for
// writes, their page's app-instance header. Three layers are kept apart in the receipt:
//   DATABASE      the RPC answers and rows, read from the database itself.
//   CLIENT CODE   B's page admission logic (ownAppInstance from appInstance.ts, the code AccountAppInstance runs) driven by
//                 those real database answers on its own 15 s timer, in node. No DOM, no Web Locks, no network, no browser.
//   BROWSER       nothing. Every J6 fact that only a browser can show is listed under notObserved, and the live scorer's
//                 verdicts that need one stay HOLD here.
// Only time is a fixture: a lapse is made by moving the slot deadline or the take's heartbeat back under
// session_replication_role=replica (harness only), and A's Auth login revocation is stood in for by deleting its
// auth.sessions row (Auth itself does not run here).
// CONTROLS that must FAIL (early admission): open_app_instance admits a second opener while the first holds the account
// (takeover, the old rule); it lets a lapsed slot go while its take is still recording; it answers true to a second opener
// while leaving the holder's slot as it is (so A's close still confirms after). Each is installed, run, then the
// product function is restored and its definition and grants read back unchanged. A control that does not FAIL fails this
// generator.
import { expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { buildTakeCheckpoint, type TakeCheckpoint } from '@/utils/takeCheckpoint';
import { deriveNextActionSignal } from '@/utils/nextAction';
import { APP_INSTANCE_OCCUPIED_MESSAGE, ownAppInstance, type AppInstanceStatus, type InstanceRpc } from '@/services/appInstance';
import {
    LAPSE_MARGIN_MS, OCCUPIED_COPY, SLOT_DEADLINE_MS, admittedAfterCloseVerdict, enforcementVerdict, refusedAtBoundaryVerdict,
    sameBrowserTabVerdict, type RefusalObservation, type RpcRead, type Verdict,
} from '../live/helpers/rwtOneInstance';

const ROOT = process.cwd();
const DIR = 'backend/supabase/migrations';
const STRICT = '20261203180000_strict_app_instance.sql';
const GENERATOR = ['tests/db/j6-local-stack-receipt.realpg.ts', 'tests/db/j6-local-stack-receipt.vitest.config.mjs'];
const BOUND = [
    `${DIR}/${STRICT}`,
    'tests/live/helpers/rwtOneInstance.ts',
    'frontend/src/services/appInstance.ts',
    'frontend/src/components/AccountAppInstance.tsx',
    'frontend/src/contexts/AuthProvider.tsx',
    'frontend/src/utils/takeCheckpoint.ts',
    'frontend/src/utils/nextAction.ts',
    'tests/db/trial-read-access-current-chain.integration.test.ts',
    'tests/helpers/productReplayMigrations.mjs',
];
const OUT = process.env.J6_RECEIPT_DIR;
const CONTRACT = readFileSync(resolve(ROOT, 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const SIGN_IN = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;
const SPOKEN = 'so um today I want to walk you through how our team plans the quarter and uh why we start with the customer';
const PAUSES = { totalPauses: 3, averagePauseDuration: 0.8, longestPause: 1.6, pausesPerMinute: 12, silencePercentage: 14, transitionPauses: 1, extendedPauses: 0 };
const TAKE: TakeCheckpoint = (() => {
    const c = buildTakeCheckpoint({ transcript: SPOKEN, durationSeconds: 20, pauseMetrics: PAUSES });
    if (!c) throw new Error('the client builder made no checkpoint for a take Stop would save');
    return c;
})();
const NEXT = deriveNextActionSignal({ durationSeconds: TAKE.duration_seconds, wordCount: TAKE.total_words, wpm: TAKE.wpm,
    countedFillerTotal: Object.values(TAKE.filler_counts).reduce((x, y) => x + y, 0), clarityScore: TAKE.clarity_score });
const PAGE_ASK_MS = 15_000;

type Json = Record<string, unknown>;
type Page = { label: string; session: string; instance: string };

const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');
const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const uuid = (s: string) => {
    if (!/^[0-9a-f-]{36}$/.test(s)) throw new Error('not a uuid');
    return `'${s}'::uuid`;
};
const jsonb = (v: unknown) => `${lit(JSON.stringify(v))}::jsonb`;
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const BROWSER_UNREAD = { admissionShown: null, occupiedCopyShown: null, appContentShown: null, micAcquisitions: null,
    modelRequests: null, a: { recording: null, liveTracks: null } } as const;

/** The page's own admission behaviour at this build, checked in the source rather than assumed. */
function clientParity() {
    const page = readFileSync(resolve(ROOT, 'frontend/src/components/AccountAppInstance.tsx'), 'utf8');
    const service = readFileSync(resolve(ROOT, 'frontend/src/services/appInstance.ts'), 'utf8');
    const auth = readFileSync(resolve(ROOT, 'frontend/src/contexts/AuthProvider.tsx'), 'utf8');
    const strict = readFileSync(resolve(ROOT, DIR, STRICT), 'utf8');
    const signOutClose = auth.indexOf('closeActiveAppInstance(async');
    return {
        occupiedCopyIsTheScorersCopy: APP_INSTANCE_OCCUPIED_MESSAGE === OCCUPIED_COPY,
        admissionScreenShowsOccupiedCopyOnlyWhenOccupied: page.includes("{status === 'occupied' && <p>{APP_INSTANCE_OCCUPIED_MESSAGE}</p>}")
            && page.includes('data-testid="app-instance-admission"'),
        pageAsksEvery15s: service.includes('const HEARTBEAT_MS = 15_000;') && service.includes('setInterval(() => { void attempt(); }, HEARTBEAT_MS)'),
        refusedFirstAdmissionKeepsAsking: service.includes('if (!held && !compatible) { waiting = true; return; }'),
        tryAgainOnOccupiedStartsAFreshInstance: page.includes('else retry((n) => n + 1);') && page.includes('const instanceId = crypto.randomUUID();'),
        signOutClosesBeforeClearingTheLogin: signOutClose > 0 && signOutClose < auth.indexOf('setCurrentLogin(null, null);', signOutClose),
        serverSlotIs90sAndTakeBeatIs15s: (strict.match(/interval '90 seconds'/g) ?? []).length === 3
            && SLOT_DEADLINE_MS === 90_000 && strict.includes("r.heartbeat_at > clock_timestamp() - interval '15 seconds'"),
    };
}

it('J6 local-stack receipt: B refused while A is open, admitted only after A\'s confirmed close, with early-admission controls that must fail', async () => {
    if (!OUT) throw new Error('set J6_RECEIPT_DIR to the folder the receipt is written to');
    // ---- the build this receipt is bound to
    const status = git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean);
    const foreign = status.filter((l) => !GENERATOR.some((g) => l.endsWith(g)));
    const migrations = readdirSync(resolve(ROOT, DIR)).filter(isProductReplayMigration).sort();
    const chainLines = migrations.map((m) => `${m} ${sha256(`${DIR}/${m}`)}`);
    const build = {
        commit: git('rev-parse', 'HEAD'),
        tree: git('rev-parse', 'HEAD^{tree}'),
        originMainAtRun: git('rev-parse', 'origin/main'),
        headIsOriginMain: git('rev-parse', 'HEAD') === git('rev-parse', 'origin/main'),
        cleanExceptGenerator: foreign.length === 0,
        migrationChain: {
            count: migrations.length,
            sha256: createHash('sha256').update(chainLines.join('\n')).digest('hex'),
            strictMigration: STRICT,
            strictInChain: migrations.includes(STRICT),
            last: migrations[migrations.length - 1],
        },
        boundFiles: Object.fromEntries(BOUND.map((f) => [f, sha256(f)])),
    };
    const generator = Object.fromEntries(GENERATOR.map((f) => [f, sha256(f)]));
    const parity = clientParity();

    // ---- an owned, disposable native PostgreSQL cluster
    const names = ['initdb', 'pg_ctl', 'psql'];
    let bin: Record<string, string> | undefined;
    for (const directory of [...(process.env.PATH ?? '').split(delimiter), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin']) {
        if (!isAbsolute(directory)) continue;
        try {
            bin = Object.fromEntries(names.map((name) => {
                const file = realpathSync(join(directory, name)); accessSync(file, constants.X_OK); return [name, file];
            }));
            break;
        } catch { /* only a complete installed toolchain is eligible */ }
    }
    if (!bin) throw new Error('NOT RUN: no installed native PostgreSQL toolchain (initdb, pg_ctl, psql)');
    // The server refuses to run as root: as root it runs as the system postgres user, in a folder only it can open.
    const asRoot = process.getuid?.() === 0;
    const server = (args: string[]) => (asRoot ? ['runuser', ['-u', 'postgres', '--', ...args]] as const : [args[0], args.slice(1)] as const);
    const root = mkdtempSync(join(process.env.J6_PG_PARENT ?? tmpdir(), 'j6-local-receipt-'));
    const data = join(root, 'data');
    const socket = join(root, 'socket');
    mkdirSync(socket);
    if (asRoot) {
        execFileSync('chown', ['-R', 'postgres:postgres', root]);
        chmodSync(root, 0o711);
    }
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
        PGHOST: socket, PGPORT: '5432', PGUSER: 'j6_fixture_admin', PGDATABASE: 'postgres' } as NodeJS.ProcessEnv;
    const args = ['-h', socket, '-p', '5432', '-U', 'j6_fixture_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
    const psql = (text: string, timeout = 60_000) => execFileSync(bin!.psql, args,
        { env, input: text, encoding: 'utf8', timeout, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    const R = (expr: string) => `SELECT 'R:' || coalesce(to_jsonb((${expr}))::text, 'null');`;
    const result = <T>(out: string): T => {
        const lines = out.split('\n').filter((l) => l.startsWith('R:'));
        if (lines.length !== 1) throw new Error(`expected one result line, got ${lines.length}`);
        return JSON.parse(lines[0].slice(2)) as T;
    };
    let started = false;
    let engineVersion = '';
    let removed = false;
    const report: Record<string, unknown> = {};
    const rows: { layer: 'database' | 'client code' | 'live scorer'; name: string; expected: string; got: string; detail?: string }[] = [];
    const row = (layer: 'database' | 'client code' | 'live scorer', name: string, expected: string, got: string, detail?: string) => {
        rows.push({ layer, name, expected, got, ...(detail ? { detail } : {}) });
    };
    const scored = (name: string, expected: 'PASS' | 'FAIL' | 'HOLD', v: Verdict) => row('live scorer', name, expected, v.status, v.detail);

    try {
        const [i0, i1] = server([bin.initdb, '-D', data, '-U', 'j6_fixture_admin', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
        execFileSync(i0, [...i1], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const [st0, st1] = server([bin.pg_ctl, '-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
            `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB`]);
        execFileSync(st0, [...st1], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        started = true;
        if (result<string>(psql(R("current_setting('data_directory')"))) !== data) throw new Error('not the disposable cluster');
        engineVersion = result<string>(psql(R('version()')));
        psql(BOOTSTRAP, 120_000);
        psql(SIGN_IN);
        for (const m of migrations) psql(readFileSync(resolve(ROOT, DIR, m), 'utf8'), 300_000);
        psql('GRANT SELECT ON public.user_profiles TO authenticated; ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;');
        const installed = result<number>(psql(R("(SELECT count(*)::int FROM pg_proc WHERE proname IN ('open_app_instance','renew_app_instance','close_app_instance','check_app_instance'))")));
        if (installed !== 4) throw new Error('the one-instance functions are not installed by the chain');

        // ---- the person's pages, as the release client sends them
        const claims = (uid: string, page: Page | null, header: boolean) => [
            `SET "request.jwt.claim.sub" = ${lit(uid)};`,
            'SET "request.jwt.claim.role" = \'authenticated\';',
            `SET "request.jwt.claim.session_id" = ${lit(page?.session ?? '')};`,
            `SET "request.headers" = ${lit(JSON.stringify(page && header ? { 'x-speaksharp-app-instance': page.instance } : {}))};`,
            'SET ROLE authenticated;'].join('\n');
        const as = <T = Json>(uid: string, page: Page | null, expr: string, header = true) => result<T>(psql(`${claims(uid, page, header)}\n${R(expr)}`));
        /** A call that may be refused: its answer, or the database's refusal with ids removed. */
        const attempt = (uid: string, page: Page, expr: string): Json => {
            try { return { answer: as<unknown>(uid, page, expr) }; } catch (e) {
                const err = (e as { stderr?: string }).stderr ?? String(e);
                return { refused: (err.split('\n').find((l) => l.includes('ERROR')) ?? 'refused').replace(/[0-9a-f-]{36}/g, '<id>').trim() };
            }
        };
        const admin = <T = Json>(expr: string) => result<T>(psql(R(expr)));
        const enforce = (on: boolean) => {
            psql(`SELECT public.set_app_instance_enforcement(${on});`);
            const readBack = admin<boolean>('(SELECT enforced FROM public.app_instance_rollout WHERE singleton)');
            if (readBack !== on) throw new Error(`enforcement did not read back ${on ? 'ON' : 'OFF'}`);
            return readBack;
        };
        const account = (tag: string) => {
            const uid = randomUUID();
            psql(`INSERT INTO auth.users(id,email) VALUES(${uuid(uid)},${lit(`j6-rcpt-${tag}-${uid}@example.test`)});`);
            as(uid, null, '(SELECT count(*)::int FROM public.set_practice_privacy_choices_v1(true,false,NULL))');
            return uid;
        };
        /** A sign-in: a new Auth session (device or browser profile) with its first page. */
        const signsIn = (uid: string, label: string): Page => {
            const page = { label, session: randomUUID(), instance: randomUUID() };
            psql(`INSERT INTO auth.sessions(id,user_id) VALUES(${uuid(page.session)},${uuid(uid)});`);
            return page;
        };
        /** Another page (tab) of the same login: same Auth session, its own instance. */
        const anotherTab = (page: Page, label: string): Page => ({ label, session: page.session, instance: randomUUID() });
        /** One RPC answer as the scorer reads it. Status 200 stands for "the call returned"; no HTTP layer runs here. */
        const instanceCall = (uid: string, page: Page, op: 'open_app_instance' | 'renew_app_instance' | 'close_app_instance' | 'check_app_instance'): RpcRead => {
            try {
                const body = as<unknown>(uid, page, `public.${op}(${uuid(page.instance)})`, false);
                return { state: 'observed', status: 200, body, at: Date.now(), instance: page.label };
            } catch {
                return { state: 'unobserved', reason: `${op} raised`, instance: page.label };
            }
        };
        const startsTake = (uid: string, page: Page) => {
            const lease = randomUUID();
            const acquired = as(uid, page, `public.acquire_recording_lease(${uuid(lease)},'this browser on Linux x86_64',false)`);
            if (acquired.acquired !== true) throw new Error(`${page.label} could not start recording`);
            const made = as(uid, page, `public.create_session_and_update_usage(${jsonb({ title: 'synthetic J6 receipt take', duration: 0, total_words: 0, lease_id: lease })},'private')`);
            const take = (made.new_session as { id?: string } | undefined)?.id;
            if (!take) throw new Error('no take row');
            if (as(uid, page, `public.heartbeat_session(${uuid(take)},30)`).success !== true) throw new Error('billing beat refused');
            if (as(uid, page, `public.heartbeat_recording_lease(${uuid(lease)})`).valid !== true) throw new Error('take beat refused');
            return { lease, take };
        };
        const beats = (uid: string, page: Page, lease: string) => {
            try { return as(uid, page, `public.heartbeat_recording_lease(${uuid(lease)})`).valid === true; } catch { return false; }
        };
        const saves = (uid: string, page: Page, take: string) => attempt(uid, page,
            `public.complete_session_v2(${uuid(take)},'completed'::text,${TAKE.duration_seconds}::int,NULL::text,${jsonb(NEXT)},`
            + `${TAKE.total_words}::int,${TAKE.clarity_score}::double precision,${TAKE.wpm}::double precision,`
            + `${jsonb(TAKE.filler_counts)},${jsonb(TAKE.pause_metrics)},${lit(SPOKEN)}::text)`);
        const releases = (uid: string, page: Page, lease: string) => {
            try { return as(uid, page, `public.release_recording_lease(${uuid(lease)})`).released === true; } catch { return false; }
        };
        /** What B's page could do while refused: start recording, start a take, save over A's take, renew a slot it never got. */
        /**
         * What B's page could do while refused: start recording, start a take on its own lease or on A's live one, save over
         * A's take, renew a slot it never got. Judged by the database's own answers and by the rows that exist afterwards.
         */
        const triesToWork = (uid: string, page: Page, aTake: string, aLease: string) => {
            const lease = randomUUID();
            const acquire = as(uid, page, `public.acquire_recording_lease(${uuid(lease)},'another device',false)`);
            const create = (on: string) => attempt(uid, page, `public.create_session_and_update_usage(${jsonb({ title: 'synthetic J6 receipt take', duration: 0, total_words: 0, lease_id: on })},'private')`);
            const createOwn = create(lease);
            const createOnA = create(aLease);
            const saveA = saves(uid, page, aTake);
            const renew = instanceCall(uid, page, 'renew_app_instance');
            const check = instanceCall(uid, page, 'check_app_instance');
            const otherTakes = admin<number>(`(SELECT count(*)::int FROM public.sessions WHERE user_id = ${uuid(uid)} AND id <> ${uuid(aTake)})`);
            const aTakeStillActive = admin<string>(`(SELECT status FROM public.sessions WHERE id = ${uuid(aTake)})`) === 'active';
            /** A refusal as the database gave it: a raised error, or the RPC's own error code and no take row. */
            const outcome = (x: Json) => {
                if (typeof x.refused === 'string') return { refused: x.refused };
                const a = (x.answer ?? {}) as Json;
                return a.new_session ? { newTake: true } : { refused: `answered ${String(a.error ?? 'no take')}` };
            };
            const refusedAll = acquire.acquired === false && acquire.reason === 'app_instance_not_admitted'
                && !outcome(createOwn).newTake && !outcome(createOnA).newTake && otherTakes === 0
                && typeof saveA.refused === 'string' && saveA.refused.includes('app_instance_not_admitted') && aTakeStillActive
                && renew.state === 'observed' && renew.body === false && check.state === 'observed' && check.body === false;
            return { refusedAll, acquire: { acquired: acquire.acquired, reason: acquire.reason ?? null },
                startTakeOnOwnLease: outcome(createOwn), startTakeOnALiveLease: outcome(createOnA), takeRowsOtherThanA: otherTakes,
                saveOverATake: outcome(saveA), aTakeStillActive,
                renew: renew.state === 'observed' ? renew.body : 'unobserved', check: check.state === 'observed' ? check.body : 'unobserved' };
        };
        const completedOnce = (take: string) => admin<number>(`(SELECT count(*)::int FROM public.sessions WHERE id = ${uuid(take)} AND status = 'completed' AND transcript = ${lit(SPOKEN)})`);
        /** F2: time passes for the slot (deadline) or for the take's beat, never by a product write. */
        const ages = (uid: string, what: 'slot' | 'take', ms: number) => psql(['SET session_replication_role = replica;',
            what === 'slot'
                ? `UPDATE public.active_app_instance SET deadline = deadline - ${lit(`${ms} milliseconds`)}::interval WHERE user_id = ${uuid(uid)};`
                : `UPDATE public.active_recording_lease SET heartbeat_at = heartbeat_at - ${lit(`${ms} milliseconds`)}::interval WHERE user_id = ${uuid(uid)};`,
            'SET session_replication_role = DEFAULT;'].join('\n'));

        /** B's page: the client's own admission logic on its own timer, its RPCs answered by this database as B. */
        const bPage = (uid: string, page: Page) => {
            const statuses: { status: AppInstanceStatus; at: number }[] = [];
            const opens: RpcRead[] = [];
            const rpc: InstanceRpc = async (operation, instance) => {
                const read = instanceCall(uid, { ...page, instance }, operation);
                if (operation === 'open_app_instance') opens.push(read);
                return read.state === 'observed' ? { data: read.body, error: null } : { data: null, error: new Error(read.reason) };
            };
            const lease = ownAppInstance(rpc, page.instance, (s) => { statuses.push({ status: s, at: Date.now() }); });
            return { page, statuses, opens, lease, latest: () => statuses[statuses.length - 1]?.status ?? null };
        };
        const until = async (done: () => boolean, ms: number, meanwhile?: () => void) => {
            const end = Date.now() + ms;
            let lastBeat = Date.now();
            while (!done() && Date.now() < end) {
                await sleep(250);
                if (meanwhile && Date.now() - lastBeat >= 5_000) { meanwhile(); lastBeat = Date.now(); }
            }
            return done();
        };

        // ---- controls: open_app_instance changed, run, then restored exactly (definition and grants read back)
        const OPEN = 'public.open_app_instance(uuid)';
        const openIdentity = () => admin<string>(`(SELECT md5(pg_get_functiondef(p.oid)) || ':' || coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = '${OPEN}'::regprocedure)`);
        const productOpen = openIdentity();
        const withOpenChanged = async <T>(anchor: string, replacement: string, scenario: () => Promise<T>) => {
            const def = admin<string>(`pg_get_functiondef('${OPEN}'::regprocedure)`);
            if (def.split(anchor).length !== 2) throw new Error('control anchor is not unique');
            psql(`${def.replace(anchor, replacement)};`);
            const changedForControl = openIdentity() !== productOpen;
            let out: T;
            try { out = await scenario(); } finally { psql(`${def};`); }
            if (openIdentity() !== productOpen) throw new Error('open_app_instance was not restored exactly');
            return { out, changedForControl };
        };

        // ================= OFF (diagnostic only): the server says rollout is off, so the strict rule cannot be judged
        enforce(false);
        {
            const uid = account('off');
            const a = signsIn(uid, 'A');
            const b = signsIn(uid, 'B');
            const aOpen = instanceCall(uid, a, 'open_app_instance');
            const bOpen = instanceCall(uid, b, 'open_app_instance');
            const g0 = enforcementVerdict(aOpen);
            report.off = { aOpen: aOpen.state === 'observed' ? aOpen.body : 'unobserved', bOpen: bOpen.state === 'observed' ? bOpen.body : 'unobserved', enforcementVerdict: g0 };
            scored('OFF diagnostic: G0 enforcement read from A\'s own open', 'HOLD', g0);
        }

        // ================= ON
        const readBackOn = enforce(true);

        /**
         * S1 close then admit: A signs in and records; a second tab and another device B try to come in; A's close while
         * its take records; A saves and stops; A closes; B comes in on its own next ask.
         */
        const closeThenAdmit = async (tag: string) => {
            const uid = account(tag);
            const a = signsIn(uid, 'A');
            const held: RpcRead[] = [];
            const closes: RpcRead[] = [];
            const aFirst = instanceCall(uid, a, 'open_app_instance');
            held.push(aFirst);
            const aRenews = () => { held.push(instanceCall(uid, a, 'renew_app_instance')); };
            const { lease, take } = startsTake(uid, a);
            let aBeats = 0;
            let aBeatRefused = 0;
            const aKeepsRecording = () => { if (beats(uid, a, lease)) aBeats += 1; else aBeatRefused += 1; };
            const meanwhile = () => { aKeepsRecording(); aRenews(); };

            // a second tab of A's own browser: refused by the server too (the tab lock comes first in a browser)
            const tab2 = anotherTab(a, 'A-second-tab');
            const tabOpen = instanceCall(uid, tab2, 'open_app_instance');

            // another device: B's page on its own logic
            const bLogin = signsIn(uid, 'B1');
            const b1 = bPage(uid, bLogin);
            await until(() => b1.statuses.length > 0 && b1.opens.length > 0, 5_000);
            const b1Work = triesToWork(uid, bLogin, take, lease);
            // B borrows A's instance id under its own login
            const borrowed: Page = { label: 'B-with-A-instance', session: bLogin.session, instance: a.instance };
            const borrowOpen = instanceCall(uid, borrowed, 'open_app_instance');
            const borrowCheck = instanceCall(uid, borrowed, 'check_app_instance');
            // Try again on the occupied screen: the page mounts a fresh instance (AccountAppInstance retry)
            b1.lease.stop();
            const b2Page: Page = { label: 'B2', session: bLogin.session, instance: randomUUID() };
            const b2 = bPage(uid, b2Page);
            await until(() => b2.opens.length >= 1, 5_000);
            // one of B's own 15 s asks while A records
            await until(() => b2.opens.length >= 2, PAGE_ASK_MS + 5_000, meanwhile);
            const b2Work = triesToWork(uid, b2Page, take, lease);

            // A's close while its take still records is refused; B's page re-asks (refresh: visibility/pageshow)
            closes.push(instanceCall(uid, a, 'close_app_instance'));
            b2.lease.refresh();
            await until(() => b2.opens.length >= 3, 5_000);
            const opensWhileRecording = b2.opens.length;

            // A stops: the take saves once, the recording ends; A's page is still open
            const aSave = saves(uid, a, take);
            const aReleased = releases(uid, a, lease);
            aRenews();
            b2.lease.refresh();
            await until(() => b2.opens.length >= opensWhileRecording + 1, 5_000);
            const openAfterStopBeforeClose = b2.opens[b2.opens.length - 1];

            // A signs out: its own close, confirmed. A second close finds nothing to close.
            aRenews();
            closes.push(instanceCall(uid, a, 'close_app_instance'));
            const confirmedAt = Date.now();
            const secondClose = instanceCall(uid, a, 'close_app_instance');
            const bStatusesBeforeClose = b1.statuses.concat(b2.statuses.filter((s) => s.at < confirmedAt)).map((s) => s.status);
            const bOpensBeforeClose = b1.opens.concat(b2.opens.filter((r) => r.state === 'observed' && r.at < confirmedAt));

            // B comes in on its own next 15 s ask: no press
            const admitted = await until(() => b2.latest() === 'active', PAGE_ASK_MS + 5_000);
            const admittedAt = b2.statuses.find((s) => s.status === 'active')?.at ?? null;
            const bAdmitOpen = b2.opens.find((r) => r.state === 'observed' && r.body === true) ?? null;
            const bLease = randomUUID();
            const bStarts = as(uid, b2Page, `public.acquire_recording_lease(${uuid(bLease)},'another device',false)`);
            const bCheck = instanceCall(uid, b2Page, 'check_app_instance');
            const bReopensATake = as<number>(uid, b2Page, `(SELECT count(*)::int FROM public.sessions WHERE id = ${uuid(take)} AND status = 'completed')`);
            if (bStarts.acquired === true) releases(uid, b2Page, bLease);
            // A is now the one refused
            const aCheckAfter = instanceCall(uid, a, 'check_app_instance');
            const aReopen = instanceCall(uid, a, 'open_app_instance');
            b2.lease.stop();

            const opensRefused = (list: RpcRead[]) => list.length > 0 && list.every((r) => r.state === 'observed' && r.body === false);
            const facts = {
                aFirstOpen: aFirst.state === 'observed' ? aFirst.body : 'unobserved',
                aRecordedThroughout: aBeatRefused === 0 && aBeats >= 1,
                aTakeBeats: aBeats,
                secondTabOpen: tabOpen.state === 'observed' ? tabOpen.body : 'unobserved',
                bOpensBeforeClose: bOpensBeforeClose.map((r) => (r.state === 'observed' ? r.body : 'unobserved')),
                bRefusedBeforeClose: opensRefused(bOpensBeforeClose),
                bTryAgainAndOwnAsksRefused: opensRefused(b2.opens.filter((r) => r.state === 'observed' && r.at < confirmedAt)),
                bCouldNotWorkWhileRefused: { firstPage: b1Work, afterTryAgain: b2Work },
                bBorrowingAInstance: { open: borrowOpen.state === 'observed' ? borrowOpen.body : 'unobserved', check: borrowCheck.state === 'observed' ? borrowCheck.body : 'unobserved' },
                aCloseWhileRecording: closes[0].state === 'observed' ? closes[0].body : 'unobserved',
                aSaved: aSave.answer !== undefined && (aSave.answer as Json).success === true,
                aReleased,
                bOpenAfterAStoppedBeforeClose: openAfterStopBeforeClose?.state === 'observed' ? openAfterStopBeforeClose.body : 'unobserved',
                aCloseConfirmed: closes[1].state === 'observed' ? closes[1].body : 'unobserved',
                aSecondClose: secondClose.state === 'observed' ? secondClose.body : 'unobserved',
                bAdmittedOnItsOwnNextAsk: admitted,
                bAdmittedMsAfterClose: admittedAt === null ? null : admittedAt - confirmedAt,
                bAdmitOpenAfterClose: bAdmitOpen !== null && bAdmitOpen.state === 'observed' && bAdmitOpen.at >= confirmedAt,
                bStartsRecordingAfterAdmission: bStarts.acquired === true,
                bCheckAfterAdmission: bCheck.state === 'observed' ? bCheck.body : 'unobserved',
                aTakeCompletedOnceById: completedOnce(take),
                bReadsATakeCompletedById: bReopensATake,
                aCheckAfterB: aCheckAfter.state === 'observed' ? aCheckAfter.body : 'unobserved',
                aReopenAfterB: aReopen.state === 'observed' ? aReopen.body : 'unobserved',
            };
            const client = {
                bStatusesBeforeClose: [...new Set(bStatusesBeforeClose)],
                bNeverActiveBeforeClose: !bStatusesBeforeClose.includes('active'),
                bStatusesAfterClose: [...new Set(b2.statuses.filter((s) => s.at >= confirmedAt).map((s) => s.status))],
            };
            const g0 = enforcementVerdict(aFirst);
            const g1 = sameBrowserTabVerdict({ opens: [tabOpen], localCopyShown: null, appContentShown: null, micAcquisitions: null, modelRequests: null, a: { recording: null, liveTracks: null } });
            const g2: RefusalObservation = { opens: b1.opens, ...BROWSER_UNREAD };
            const g2Again: RefusalObservation = { opens: b2.opens.filter((r) => r.state === 'observed' && r.at < confirmedAt), ...BROWSER_UNREAD };
            const g4 = admittedAfterCloseVerdict({ held, closes, opens: b2.opens, admitted: null });
            return { facts, client, verdicts: {
                g0, g1, g2: refusedAtBoundaryVerdict('other device', g2), g2TryAgain: refusedAtBoundaryVerdict('other device after Try again', g2Again), g4,
            } };
        };

        /**
         * S2 a take outlives its slot: A's page misses its renewals, so A's slot deadline passes while its take is still live.
         * B is refused while the take's beat is live; A's close is refused; A's own writes wait for A to renew, and A's renew
         * wins its slot back. Then A's page is gone for good (no close, no beats): the lapse path.
         */
        const recordingPastDeadline = (tag: string) => {
            const uid = account(tag);
            const a = signsIn(uid, 'A');
            const aOpen = instanceCall(uid, a, 'open_app_instance');
            const { lease } = startsTake(uid, a);
            ages(uid, 'slot', SLOT_DEADLINE_MS + 1_000);
            const b = signsIn(uid, 'B');
            const bWhileRecording = instanceCall(uid, b, 'open_app_instance');
            const aClose = instanceCall(uid, a, 'close_app_instance');
            const bAfterRefusedClose = instanceCall(uid, b, 'open_app_instance');
            const aBeatWhileSlotLapsed = beats(uid, a, lease);
            const aRenews = instanceCall(uid, a, 'renew_app_instance');
            const aBeatAfterRenew = beats(uid, a, lease);
            const bAfterARenewed = instanceCall(uid, b, 'open_app_instance');
            // A's page is gone: no close, no renewals, no beats. 90 s and 16 s later the slot and the take have lapsed.
            ages(uid, 'slot', SLOT_DEADLINE_MS + 1_000);
            ages(uid, 'take', 16_000);
            const bAfterLapse = instanceCall(uid, b, 'open_app_instance');
            const aRenewAfterB = instanceCall(uid, a, 'renew_app_instance');
            const v = (r: RpcRead) => (r.state === 'observed' ? r.body : 'unobserved');
            return {
                facts: { aOpen: v(aOpen), bWhileATakeIsLive: v(bWhileRecording), aCloseWhileRecording: v(aClose), bAfterARefusedClose: v(bAfterRefusedClose),
                    aBeatWhileItsSlotLapsed: aBeatWhileSlotLapsed, aRenewsItsLapsedSlot: v(aRenews), aBeatAfterRenew: aBeatAfterRenew,
                    bAfterARenewed: v(bAfterARenewed), bAfterSlotAndTakeLapsed: v(bAfterLapse), aRenewAfterB: v(aRenewAfterB) },
                refusedWhileRecording: refusedAtBoundaryVerdict('other device while A records past its slot deadline', { opens: [bWhileRecording, bAfterRefusedClose], ...BROWSER_UNREAD }),
                lapseIsNotAClose: admittedAfterCloseVerdict({ held: [aOpen, aRenews], closes: [aClose], opens: [bAfterLapse], admitted: null }),
            };
        };

        /** S3 A's login revoked with no close (stand-in for Auth's logout): B still waits for a close or the slot's lapse. */
        const signOutWithoutClose = () => {
            const uid = account('no-close');
            const a = signsIn(uid, 'A');
            const aOpen = instanceCall(uid, a, 'open_app_instance');
            psql(`DELETE FROM auth.sessions WHERE id = ${uuid(a.session)};`);
            const aCheck = instanceCall(uid, a, 'check_app_instance');
            const b = signsIn(uid, 'B');
            const bBeforeLapse = instanceCall(uid, b, 'open_app_instance');
            ages(uid, 'slot', SLOT_DEADLINE_MS + 1_000);
            const bAfterLapse = instanceCall(uid, b, 'open_app_instance');
            const v = (r: RpcRead) => (r.state === 'observed' ? r.body : 'unobserved');
            return { aOpen: v(aOpen), aCheckAfterRevocation: v(aCheck), bBeforeSlotLapse: v(bBeforeLapse), bAfterSlotLapse: v(bAfterLapse) };
        };

        const s1 = await closeThenAdmit('close-then-admit');
        const s2 = recordingPastDeadline('past-deadline');
        const s3 = signOutWithoutClose();

        // CONTROL K1 takeover: a second opener is admitted while the first holds the account
        const k1 = await withOpenChanged('WHERE (active.instance_id = EXCLUDED.instance_id',
            'WHERE true OR (active.instance_id = EXCLUDED.instance_id', () => closeThenAdmit('control-takeover'));
        // CONTROL K2 the slot lets go while its take still records
        const k2 = await withOpenChanged("AND r.heartbeat_at > clock_timestamp() - interval '15 seconds'",
            'AND false', async () => recordingPastDeadline('control-lapse-while-recording'));
        // CONTROL K3 answer-only: the page is told it is admitted while A holds the account (A's slot itself untouched)
        const k3 = await withOpenChanged('RETURN acquired IS NOT NULL;', 'RETURN true;', () => closeThenAdmit('control-answer-only'));
        const restored = openIdentity() === productOpen;

        // ---- database rows
        const f = s1.facts;
        const dbS1 = {
            'B refused while A is open: B\'s first page, its Try again and its own 15 s ask all answered false': f.bRefusedBeforeClose && f.bTryAgainAndOwnAsksRefused,
            'B could not record, start a take (on its own lease or A\'s live one), save over A\'s take or renew while refused': f.bCouldNotWorkWhileRefused.firstPage.refusedAll && f.bCouldNotWorkWhileRefused.afterTryAgain.refusedAll,
            'B cannot borrow A\'s instance id under its own login': f.bBorrowingAInstance.open === false && f.bBorrowingAInstance.check === false,
            'a second tab of A\'s login is refused by the server too (the browser tab lock comes first)': f.secondTabOpen === false,
            'A kept recording through B\'s attempts': f.aRecordedThroughout,
            'A\'s close is refused while its take records': f.aCloseWhileRecording === false,
            'A\'s Stop saved the take and ended the recording, and B was still refused (stopping is not closing)': f.aSaved && f.aReleased && f.bOpenAfterAStoppedBeforeClose === false,
            'A\'s close confirmed (exact true), and a second close finds nothing': f.aCloseConfirmed === true && f.aSecondClose === false,
            'B admitted only after the confirmed close, on its own next ask, and can record': f.bAdmittedOnItsOwnNextAsk && f.bAdmitOpenAfterClose && f.bStartsRecordingAfterAdmission && f.bCheckAfterAdmission === true,
            'once B holds the account, A is refused': f.aCheckAfterB === false && f.aReopenAfterB === false,
            'A\'s take completed once by id, and B reads it by id': f.aTakeCompletedOnceById === 1 && f.bReadsATakeCompletedById === 1,
        };
        for (const [name, ok] of Object.entries(dbS1)) row('database', `S1 ${name}`, 'true', String(ok));
        const s2f = s2.facts;
        row('database', 'S2 B refused while A\'s take is live past A\'s slot deadline, and A\'s close is refused while it records', 'true',
            String(s2f.bWhileATakeIsLive === false && s2f.aCloseWhileRecording === false && s2f.bAfterARefusedClose === false));
        row('database', 'S2 with its slot lapsed, A\'s own take beat waits for A to renew; A\'s renew wins its slot back and B stays refused', 'true',
            String(s2f.aBeatWhileItsSlotLapsed === false && s2f.aRenewsItsLapsedSlot === true && s2f.aBeatAfterRenew === true && s2f.bAfterARenewed === false));
        row('database', 'S2 lapse (by design, not a close): A gone with no close, B is admitted once A\'s slot is past its deadline and its take beat over 15 s old; A\'s late renew is then refused', 'true',
            String(s2f.bAfterSlotAndTakeLapsed === true && s2f.aRenewAfterB === false));
        row('database', 'S3 A\'s login revoked without a close: A no longer holds, B stays refused until the slot lapses', 'true',
            String(s3.aOpen === true && s3.aCheckAfterRevocation === false && s3.bBeforeSlotLapse === false && s3.bAfterSlotLapse === true));
        // ---- client-code rows (B's page logic, no browser)
        row('client code', 'S1 B\'s page showed occupied, never active, until A\'s confirmed close', 'true',
            String(s1.client.bNeverActiveBeforeClose && s1.client.bStatusesBeforeClose.includes('occupied')));
        row('client code', 'S1 after the close, B\'s page opened by itself on its next 15 s ask (no press)', 'true',
            String(s1.facts.bAdmittedOnItsOwnNextAsk && s1.client.bStatusesAfterClose.includes('active')));
        // ---- live scorer (rwtOneInstance.ts, unchanged) on the database answers; browser fields are not observed here
        scored('ON G0 enforcement read from A\'s own open', 'PASS', s1.verdicts.g0);
        scored('ON G1 second tab: server answer false; tab lock and page not observed', 'HOLD', s1.verdicts.g1);
        scored('ON G2 other device refused: database answers false; page not observed', 'HOLD', s1.verdicts.g2);
        scored('ON G2 Try again while A is live: database answers false; page not observed', 'HOLD', s1.verdicts.g2TryAgain);
        scored('ON G4 admitted only after A\'s confirmed close: every database part met; page after admission not observed', 'HOLD', s1.verdicts.g4);
        scored('ON S2 other device while A records past its deadline: database answers false; page not observed', 'HOLD', s2.refusedWhileRecording);
        scored('ON S2 the lapse is not judged as a close', 'HOLD', s2.lapseIsNotAClose);
        // ---- controls: early admission must FAIL in the database, in the client code and in the live scorer
        const k = k1.out.facts;
        row('database', 'CONTROL takeover: B refused while A is open', 'false', String(k.bRefusedBeforeClose && k.bTryAgainAndOwnAsksRefused));
        row('client code', 'CONTROL takeover: B\'s page never active before A\'s close', 'false', String(k1.out.client.bNeverActiveBeforeClose));
        scored('CONTROL takeover: G2 other device refused', 'FAIL', k1.out.verdicts.g2);
        // Once B takes the slot, A's close can never confirm, so G4 cannot judge (HOLD); G2 already fails the run.
        scored('CONTROL takeover: G4 (A\'s close can no longer confirm, so it holds; G2 fails the run)', 'HOLD', k1.out.verdicts.g4);
        const k3f = k3.out.facts;
        row('database', 'CONTROL answer-only: B refused while A is open', 'false', String(k3f.bRefusedBeforeClose && k3f.bTryAgainAndOwnAsksRefused));
        row('database', 'CONTROL answer-only: A\'s close still confirmed after B was told it was in', 'true', String(k3f.aCloseConfirmed === true));
        row('client code', 'CONTROL answer-only: B\'s page never active before A\'s close', 'false', String(k3.out.client.bNeverActiveBeforeClose));
        scored('CONTROL answer-only: G2 other device refused', 'FAIL', k3.out.verdicts.g2);
        scored('CONTROL answer-only: G4 admitted only after A\'s confirmed close', 'FAIL', k3.out.verdicts.g4);
        row('database', 'CONTROL slot lets go while its take records: B refused while A records past its slot deadline', 'false',
            String(k2.out.facts.bWhileATakeIsLive === false && k2.out.facts.bAfterARefusedClose === false));
        scored('CONTROL slot lets go while its take records: other device refused', 'FAIL', k2.out.refusedWhileRecording);
        row('database', 'controls: open_app_instance was changed for each control and restored exactly (definition and grants)', 'true',
            String(k1.changedForControl && k2.changedForControl && k3.changedForControl && restored));

        report.on = { enforcementReadBack: readBackOn, S1: s1, S2: s2, S3: s3 };
        report.controls = {
            takeover: { what: 'open_app_instance admits any opener over a live holder (its conflict rule made always true)', expected: 'FAIL', changedForControl: k1.changedForControl, facts: k1.out.facts, client: k1.out.client, verdicts: k1.out.verdicts },
            lapseWhileRecording: { what: 'open_app_instance lets a slot past its deadline go even while its take still records (the live-take check made false)', expected: 'FAIL', changedForControl: k2.changedForControl, facts: k2.out.facts, verdict: k2.out.refusedWhileRecording },
            answerOnly: { what: 'open_app_instance answers true to every opener but leaves the holder\'s slot as it is (its last line made RETURN true)', expected: 'FAIL', changedForControl: k3.changedForControl, facts: k3.out.facts, client: k3.out.client, verdicts: k3.out.verdicts },
            restoredExactly: restored,
        };
    } finally {
        if (started) {
            const [p0, p1] = server([bin.pg_ctl, '-D', data, '-m', 'immediate', '-w', 'stop']);
            try { execFileSync(p0, [...p1], { stdio: 'ignore' }); } catch { /* stopped already */ }
        }
        rmSync(root, { recursive: true, force: true });
        removed = true;
    }

    const receipt = {
        kind: 'J6 LOCAL-STACK receipt (not hosted proof)',
        check: 'one account, two places: B refused while A is open, admitted only after A\'s confirmed close',
        distinctFromHosted: 'Local-stack evidence only: an owned disposable PostgreSQL cluster replaying the product migration chain. No hosted database, deployed build, browser, Auth server, provider or production account was used or touched. It changes no hosted nightly row and is not a hosted run.',
        build,
        generator,
        engine: { kind: 'native PostgreSQL, disposable cluster created for this run and removed after', version: engineVersion, clusterRemoved: removed },
        layers: {
            database: 'RPC answers and rows read from the database: open/renew/close/check_app_instance, acquire_recording_lease, create_session_and_update_usage, complete_session_v2, the sessions rows',
            clientCode: 'B\'s page admission logic (ownAppInstance, appInstance.ts) on its own 15 s timer in node, its RPCs answered by this database as B. Try again is the page\'s fresh instance (AccountAppInstance retry); a re-ask between timer ticks is the page\'s own refresh (as on visibility or pageshow). No DOM, Web Locks, network or browser.',
            browser: 'none observed',
        },
        notObserved: [
            'G1 the same-browser tab lock and its wording (Web Locks, SingleBrowserInstance); only the server\'s backstop answer is here',
            'G2 the admission screen and occupied wording on the other device, and that no app control, microphone or model request started there',
            'A\'s browser still recording with a live microphone track (here: A\'s take beats were accepted throughout)',
            'G4 the other device\'s page entering the app after admission (here: the page logic reached active and B could start recording)',
            'G4b the other device staying signed in through an Auth refresh; G4c A\'s logout scoped to its own login and its old login revoked (no Auth server here; S3 stands in for revocation by deleting A\'s auth.sessions row)',
            'G3 A\'s History reopen in the browser (here: the take completed once by id and B reads it by id)',
        ],
        fixtures: {
            F1: 'each place is a signed-in Auth session (auth.sessions row and session_id claim); a second tab shares its login\'s session and has its own instance',
            F2: 'time passes by moving active_app_instance.deadline or active_recording_lease.heartbeat_at back under session_replication_role=replica; harness only',
            F3: 'the live scorer reads each RPC answer as the page would: status 200 stands for "the call returned" (no HTTP layer ran); answers are the database\'s own true, false or null',
            F4: 'instance ids are replaced by labels (A, A-second-tab, B1, B2) before scoring and writing; no id leaves the run',
        },
        clientParity: parity,
        scorer: 'tests/live/helpers/rwtOneInstance.ts (enforcementVerdict, sameBrowserTabVerdict, refusedAtBoundaryVerdict, admittedAfterCloseVerdict), unchanged (sha256 under build.boundFiles). LAPSE_MARGIN_MS ' + LAPSE_MARGIN_MS,
        rows,
        report,
        generatedAt: new Date().toISOString(),
    };
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    const leaks: string[] = [];
    const walk = (v: unknown, path: string) => {
        if (typeof v === 'string') {
            if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(v) || v.includes('@')) leaks.push(path);
        } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    };
    walk(receipt, 'receipt');
    if (leaks.length) throw new Error(`the receipt would carry an id or an address at ${leaks.join(', ')}`);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'receipt.json'), text);
    writeFileSync(join(OUT, 'receipt.json.sha256'), `${createHash('sha256').update(text).digest('hex')}  receipt.json\n`);

    // ---- the generator fails unless every row reads as it must
    expect(build.cleanExceptGenerator, `foreign changes in the worktree: ${foreign.join(', ')}`).toBe(true);
    expect(build.migrationChain.strictInChain).toBe(true);
    expect(Object.values(parity).every(Boolean), JSON.stringify(parity)).toBe(true);
    for (const r of rows) expect(`${r.layer} | ${r.name}: ${r.got}`).toBe(`${r.layer} | ${r.name}: ${r.expected}`);
});
