// @vitest-environment node
// J5.c LOCAL-STACK RECEIPT for the two separate checks the close-tab journey always records HOLD "no receipt":
//   LATE_RETRY_SAVE_ROW  (BROWSER-CASES C1: Stop's save lost, a late Retry Save long after the checkpoint keep)
//   NEVER_RETURN_ROW     (BROWSER-CASES C3: the tab closes mid-recording and nobody ever comes back)
// Sam (ledger, Dec 14): "Use disposable local fixtures only; bind the receipt to the build, include a wrong-take or
// missing-cleanup control, and keep it distinct from hosted proof." PO (Dec 8 05:57Z): late Retry Save and never-return
// are separate checks; "A missing receipt is HOLD, not PASS"; OFF is diagnostic only, launch needs ON.
//
// WHAT RUNS: an owned, disposable native PostgreSQL cluster (initdb for this run, removed after), the product migration
// chain exactly as the PGlite chain suites replay it, one-instance enforcement OFF then ON (set by the operator switch and
// read back). Every product write is the app's own RPC, as the signed-in person from their page (auth session claim and
// app-instance header), in the client's order, with the client's own checkpoint builder and next-action rule. Only time is
// a fixture: the clocks a lapse moves are aged under session_replication_role=replica (harness only), and the expiry job is
// called as its scheduler calls it. Facts are scored by the live spec's own verdicts (lateRetrySaveVerdict,
// neverReturnVerdict), unchanged.
// WHAT IS NOT OBSERVED: no browser. History's Interrupted items and the closed-tab notice are derived from the exact reads
// the page makes (getInterruptedTakes; useClosedTabSettlement shows the notice iff settle's `saved` list is non-empty),
// and those client reads are checked against the source at this build. This is local-stack evidence, never hosted proof.
// CONTROLS that must FAIL with the same scorer: the late Retry Save lands on the wrong take; the expiry job does not run
// (missing cleanup) for C1 and for C3. A control that PASSes fails this generator.
import { expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { buildTakeCheckpoint, type TakeCheckpoint } from '@/utils/takeCheckpoint';
import { deriveNextActionSignal } from '@/utils/nextAction';
import {
    LATE_RETRY_SAVE_ROW, NEVER_RETURN_ROW, lateRetrySaveVerdict, neverReturnVerdict,
    type LateRetrySaveFacts, type NeverReturnFacts, type RecoveryEnforcement,
} from '../live/helpers/rwtAbandonTakeover';

const ROOT = process.cwd();
const DIR = 'backend/supabase/migrations';
const J5C = '20261208010000_closed_tab_take_checkpoint_j5c.sql';
const GENERATOR = ['tests/db/j5c-local-stack-receipt.realpg.ts', 'tests/db/j5c-local-stack-receipt.vitest.config.mjs'];
const BOUND = [
    `${DIR}/${J5C}`,
    'tests/live/helpers/rwtAbandonTakeover.ts',
    'frontend/src/utils/takeCheckpoint.ts',
    'frontend/src/utils/nextAction.ts',
    'frontend/src/hooks/useClosedTabSettlement.ts',
    'frontend/src/lib/storage.ts',
    'tests/db/trial-read-access-current-chain.integration.test.ts',
    'tests/helpers/productReplayMigrations.mjs',
];
const OUT = process.env.J5C_RECEIPT_DIR;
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
const SPOKEN = [
    'so um today I want to talk about how our team plans the quarter',
    'so um today I want to talk about how our team plans the quarter and uh why we start with the customer',
    'so um today I want to talk about how our team plans the quarter and uh why we start with the customer like every time we review the roadmap',
];
const PAUSES = { totalPauses: 3, averagePauseDuration: 0.8, longestPause: 1.6, pausesPerMinute: 12, silencePercentage: 14, transitionPauses: 1, extendedPauses: 0 };
const checkpointAt = (i: number): TakeCheckpoint => {
    const c = buildTakeCheckpoint({ transcript: SPOKEN[i], durationSeconds: 5 * (i + 1), pauseMetrics: PAUSES });
    if (!c) throw new Error('the client builder made no checkpoint for a take Stop would save');
    return c;
};
const nextOf = (c: TakeCheckpoint) => deriveNextActionSignal({ durationSeconds: c.duration_seconds, wordCount: c.total_words,
    wpm: c.wpm, countedFillerTotal: Object.values(c.filler_counts).reduce((x, y) => x + y, 0), clarityScore: c.clarity_score });
const CHECKPOINT_COLUMNS = ['take_checkpoint', 'take_checkpoint_instance'];
/** The two clocks the harness moves to make time pass (never a product write). */
const AGED_CLOCKS = ['expires_at', 'updated_at'];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Json = Record<string, unknown>;
type Tab = { session: string; instance: string };
type Take = { uid: string; tab: Tab; lease: string; take: string };

const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');
const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const uuid = (s: string) => {
    if (!/^[0-9a-f-]{36}$/.test(s)) throw new Error('not a uuid');
    return `'${s}'::uuid`;
};
const jsonb = (v: unknown) => `${lit(JSON.stringify(v))}::jsonb`;
const num = (v: number | null) => (v === null || v === undefined ? 'NULL' : String(v));
const changed = (before: Json, after: Json) => Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).sort();

/** The client's own History and notice reads at this build, checked rather than assumed. */
function clientReadParity() {
    const storage = readFileSync(resolve(ROOT, 'frontend/src/lib/storage.ts'), 'utf8');
    const body = (fn: string) => {
        const start = storage.indexOf(`export const ${fn} = async`);
        if (start < 0) return '';
        return storage.slice(start, storage.indexOf('\n};', start));
    };
    const interrupted = body('getInterruptedTakes');
    const history = body('getSessionHistory');
    const settle = body('settleClosedTabTakes');
    const hook = readFileSync(resolve(ROOT, 'frontend/src/hooks/useClosedTabSettlement.ts'), 'utf8');
    return {
        interruptedListFilters: [".in('status', ['active', 'failed'])", ".not('interrupted_metrics', 'is', null)",
            ".order('created_at', { ascending: false })", '.limit(2)'].every((f) => interrupted.includes(f)),
        completedListFilter: history.includes(".or('status.is.null,status.eq.completed')"),
        settleCallsServer: settle.includes("rpc('settle_closed_tab_takes', { p_except: except })"),
        noticeOnlyWhenSaved: hook.includes('if (result.saved.length) {') && hook.includes('setClosedTabSaved((prev) => ({'),
    };
}

it('J5.c local-stack receipt: late Retry Save (C1) and never-return (C3), OFF and ON, with controls that must fail', () => {
    if (!OUT) throw new Error('set J5C_RECEIPT_DIR to the folder the receipt is written to');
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
            j5cMigration: J5C,
            j5cInChain: migrations.includes(J5C),
            last: migrations[migrations.length - 1],
        },
        boundFiles: Object.fromEntries(BOUND.map((f) => [f, sha256(f)])),
    };
    const generator = Object.fromEntries(GENERATOR.map((f) => [f, sha256(f)]));
    const parity = clientReadParity();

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
    // The server refuses to run as root: when this runs as root it runs the server as the system postgres user, in a
    // cluster folder only that user can open (the scratch folder of a root session is not reachable by it).
    const asRoot = process.getuid?.() === 0;
    const server = (args: string[]) => (asRoot ? ['runuser', ['-u', 'postgres', '--', ...args]] as const : [args[0], args.slice(1)] as const);
    const root = mkdtempSync(join(process.env.J5C_PG_PARENT ?? tmpdir(), 'j5c-local-receipt-'));
    const data = join(root, 'data');
    const socket = join(root, 'socket');
    mkdirSync(socket);
    if (asRoot) {
        execFileSync('chown', ['-R', 'postgres:postgres', root]);
        chmodSync(root, 0o711);
    }
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
        PGHOST: socket, PGPORT: '5432', PGUSER: 'j5c_fixture_admin', PGDATABASE: 'postgres' } as NodeJS.ProcessEnv;
    const args = ['-h', socket, '-p', '5432', '-U', 'j5c_fixture_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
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
    const modes: Record<string, unknown> = {};
    const verdicts: { mode: RecoveryEnforcement; name: string; expected: 'PASS' | 'FAIL'; status: string; detail: string }[] = [];
    const extra: { mode: RecoveryEnforcement; name: string; ok: boolean }[] = [];

    try {
        const [i0, i1] = server([bin.initdb, '-D', data, '-U', 'j5c_fixture_admin', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
        execFileSync(i0, [...i1], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const [s0, s1] = server([bin.pg_ctl, '-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
            `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB`]);
        execFileSync(s0, [...s1], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        started = true;
        if (result<string>(psql(R("current_setting('data_directory')"))) !== data) throw new Error('not the disposable cluster');
        engineVersion = result<string>(psql(R('version()')));
        psql(BOOTSTRAP, 120_000);
        psql(SIGN_IN);
        for (const m of migrations) psql(readFileSync(resolve(ROOT, DIR, m), 'utf8'), 300_000);
        // The PGlite chain suites' two fixture grants (the chain assumes Supabase's own auth schema and API grants).
        psql('GRANT SELECT ON public.user_profiles TO authenticated; ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;');
        const installed = result<number>(psql(R("(SELECT count(*)::int FROM pg_proc WHERE proname IN ('checkpoint_session','settle_closed_tab_takes','expire_take_checkpoints_j5c'))")));
        if (installed !== 3) throw new Error('the J5.c functions are not installed by the chain');

        for (const enforced of [false, true]) {
            const mode: RecoveryEnforcement = enforced ? 'ON' : 'OFF';
            psql(`SELECT public.set_app_instance_enforcement(${enforced});`);
            const readBack = result<boolean>(psql(R('(SELECT enforced FROM public.app_instance_rollout WHERE singleton)')));
            if (readBack !== enforced) throw new Error(`enforcement did not read back ${mode}`);

            // ---- the person's page, as the release client sends it
            const claims = (uid: string, tab: Tab | null, role = 'authenticated') => [
                `SET "request.jwt.claim.sub" = ${lit(uid)};`,
                `SET "request.jwt.claim.role" = ${lit(role)};`,
                `SET "request.jwt.claim.session_id" = ${lit(tab?.session ?? '')};`,
                `SET "request.headers" = ${lit(JSON.stringify(tab ? { 'x-speaksharp-app-instance': tab.instance } : {}))};`,
                `SET ROLE ${role};`].join('\n');
            const one = <T = Json>(uid: string, tab: Tab | null, expr: string) => result<T>(psql(`${claims(uid, tab)}\n${R(expr)}`));
            const attempt = (uid: string, tab: Tab | null, expr: string): Json => {
                try { return one<Json>(uid, tab, expr); } catch (e) {
                    const err = (e as { stderr?: string }).stderr ?? String(e);
                    return { refused: (err.split('\n').find((l) => l.includes('ERROR')) ?? 'refused').replace(/[0-9a-f-]{36}/g, '<id>') };
                }
            };
            const admin = <T = Json>(expr: string) => result<T>(psql(R(expr)));
            const signIn = (uid: string) => {
                const tab: Tab = { session: randomUUID(), instance: randomUUID() };
                psql(`INSERT INTO auth.sessions(id,user_id) VALUES(${uuid(tab.session)},${uuid(uid)});`);
                const opened = one<boolean | null>(uid, tab, `public.open_app_instance(${uuid(tab.instance)})`);
                return { tab, opened };
            };
            const account = (tag: string, saveOn = true) => {
                const uid = randomUUID();
                psql(`INSERT INTO auth.users(id,email) VALUES(${uuid(uid)},${lit(`j5c-rcpt-${tag}-${uid}@example.test`)});`);
                one(uid, null, `(SELECT count(*)::int FROM public.set_practice_privacy_choices_v1(${saveOn},false,NULL))`);
                const { tab, opened } = signIn(uid);
                if (opened !== (enforced ? true : null)) throw new Error(`the page did not open its instance under ${mode}`);
                return { uid, tab };
            };
            const startsRecording = (uid: string, tab: Tab): Take => {
                const lease = randomUUID();
                const acquired = one(uid, tab, `public.acquire_recording_lease(${uuid(lease)},'this browser on Linux x86_64',false)`);
                if (acquired.acquired !== true) throw new Error('lease not acquired');
                const r = one(uid, tab, `public.create_session_and_update_usage(${jsonb({ title: 'synthetic J5.c receipt take', duration: 0, total_words: 0, lease_id: lease })},'private')`);
                const take = (r.new_session as { id?: string } | undefined)?.id;
                if (!take) throw new Error('no take row');
                if (one(uid, tab, `public.heartbeat_session(${uuid(take)},30)`).success !== true) throw new Error('billing beat refused');
                if (one(uid, tab, `public.heartbeat_recording_lease(${uuid(lease)})`).valid !== true) throw new Error('lease beat refused');
                return { uid, tab, lease, take };
            };
            /** 15 s of recording: three lease beats and three checkpoints from the client's own builder. */
            const speaks = (a: Take) => [0, 1, 2].map((i) => {
                if (one(a.uid, a.tab, `public.heartbeat_recording_lease(${uuid(a.lease)})`).valid !== true) throw new Error('lease beat refused');
                return one(a.uid, a.tab, `public.checkpoint_session(${uuid(a.take)},${jsonb(checkpointAt(i))})`);
            });
            const release = (a: Take) => one(a.uid, a.tab, `public.release_recording_lease(${uuid(a.lease)})`).released === true;
            const closesTab = (a: Take) => one(a.uid, a.tab, `public.close_app_instance(${uuid(a.tab.instance)})`);
            const save = (uid: string, tab: Tab, take: string, c: TakeCheckpoint, said: string) => attempt(uid, tab,
                `public.complete_session_v2(${uuid(take)},'completed'::text,${num(c.duration_seconds)}::int,NULL::text,${jsonb(nextOf(c))},`
                + `${num(c.total_words)}::int,${num(c.clarity_score)}::double precision,${num(c.wpm)}::double precision,`
                + `${jsonb(c.filler_counts)},${jsonb(c.pause_metrics)},${lit(said)}::text)`);
            const settle = (uid: string, tab: Tab) => one(uid, tab, "public.settle_closed_tab_takes('{}'::uuid[])");
            /** History's Interrupted list, as the signed-in person reads it (getInterruptedTakes). */
            const historyInterrupted = (uid: string, tab: Tab) => one<number>(uid, tab, `(SELECT count(*)::int FROM (SELECT id FROM public.sessions
                WHERE user_id = ${uuid(uid)} AND status IN ('active','failed') AND interrupted_metrics IS NOT NULL ORDER BY created_at DESC LIMIT 2) h)`);
            const completedRowsOf = (take: string) => admin<number>(`(SELECT count(*)::int FROM public.sessions WHERE id = ${uuid(take)}
                AND (status IS NULL OR status = 'completed'))`);
            const rowsOfLease = (uid: string, lease: string) => admin<number>(`(SELECT count(*)::int FROM public.sessions WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)})`);
            const fullRow = (take: string) => admin<Json>(`(SELECT to_jsonb(s) FROM public.sessions s WHERE id = ${uuid(take)})`);
            const billing = (uid: string) => admin<Json>(`(SELECT jsonb_build_object('daily', p.daily_usage_seconds, 'native', p.native_usage_seconds,
                'cloud', p.cloud_usage_seconds, 'total', p.usage_seconds,
                'beats', (SELECT count(*) FROM public.usage_checkpoints u WHERE u.user_id = p.id),
                'billed', (SELECT coalesce(sum(u.incremental_seconds), 0) FROM public.usage_checkpoints u WHERE u.user_id = p.id))
                FROM public.user_profiles p WHERE p.id = ${uuid(uid)})`);
            /** F1: the server's own keep for a take, in ms from now. */
            const keepLeft = (take: string) => Number(admin<number>(`(SELECT ceil(extract(epoch FROM (public._ss_take_checkpoint_kept_until_j5c(s.expires_at, l.heartbeat_at, s.updated_at) - now())) * 1000)::bigint
                FROM public.sessions s LEFT JOIN public.active_recording_lease l ON l.user_id = s.user_id AND l.lease_id = s.lease_id WHERE s.id = ${uuid(take)})`));
            /** F2: time passes by `ms` for the account's open takes and their lease; the slot's deadline too when offline. */
            const ages = (uid: string, ms: number, offline: boolean) => {
                const by = lit(`${Math.max(0, Math.ceil(ms))} milliseconds`);
                psql(['SET session_replication_role = replica;',
                    `UPDATE public.active_recording_lease SET heartbeat_at = heartbeat_at - ${by}::interval WHERE user_id = ${uuid(uid)};`,
                    `UPDATE public.sessions SET expires_at = expires_at - ${by}::interval, updated_at = updated_at - ${by}::interval WHERE user_id = ${uuid(uid)} AND status = 'active';`,
                    offline ? `UPDATE public.active_app_instance SET deadline = deadline - ${by}::interval WHERE user_id = ${uuid(uid)};` : '',
                    'SET session_replication_role = DEFAULT;'].join('\n'));
            };
            /** F4: one run of the scheduled expiry job, as its scheduler runs it (the owner, no request claims). */
            const expiryRuns = () => admin<number>('public.expire_take_checkpoints_j5c()');
            const hasCheckpoint = (row: Json) => row.take_checkpoint !== null;

            // ---- C1: Stop's save lost (J4.a request lost), the page kept open, a Retry Save only after the keep
            const c1 = (tag: string, saveTo: 'own' | 'sibling') => {
                const { uid, tab } = account(`c1-${tag}`);
                // Wrong-take control only: the person's earlier take, which its own page saved whole (Start, Stop's save,
                // release). The late Retry Save is then sent to it instead of the take whose save was lost.
                let sibling: Take | null = null;
                if (saveTo === 'sibling') {
                    sibling = startsRecording(uid, tab);
                    const whole = buildTakeCheckpoint({ transcript: SPOKEN[0], durationSeconds: 30, pauseMetrics: PAUSES });
                    if (!whole || save(uid, tab, sibling.take, whole, SPOKEN[0]).success !== true || !release(sibling)) throw new Error('the earlier take did not save');
                }
                const a = startsRecording(uid, tab);
                const answers = speaks(a);
                const c = checkpointAt(2);
                const released = release(a); // Stop: the save request never reaches the server; the lease release does
                const bill = billing(uid);
                const keep = keepLeft(a.take);
                ages(uid, keep - 1000, false);
                const leftAtEarlyRun = keepLeft(a.take);
                expiryRuns();
                const early = fullRow(a.take);
                ages(uid, 1000, false);
                const leftAtKeepRun = keepLeft(a.take);
                const beforeJob = fullRow(a.take);
                expiryRuns();
                const atKeep = fullRow(a.take);
                const jobChanged = changed(beforeJob, atKeep);
                ages(uid, DAY, false);
                expiryRuns();
                const target = saveTo === 'own' ? a.take : sibling!.take;
                const retry = save(uid, tab, target, c, SPOKEN[2]);
                const replay = save(uid, tab, target, c, SPOKEN[2]); // its response lost too (J4.b): sent again
                const saved = fullRow(a.take);
                const entry = settle(uid, tab); // the same page opens History: the notice reads only this answer
                const facts: LateRetrySaveFacts = {
                    enforcement: mode,
                    checkpointKeptBeforeKeep: early.status === 'active' && hasCheckpoint(early),
                    checkpointGoneAfterKeep: atKeep.status === 'active' && !hasCheckpoint(atKeep),
                    rowOtherwiseUnchanged: jobChanged.every((k) => CHECKPOINT_COLUMNS.includes(k)),
                    completedRows: completedRowsOf(a.take),
                    transcriptKept: saved.transcript === SPOKEN[2],
                    recovered: saved.interrupted_metrics !== null,
                    historyInterruptedItems: historyInterrupted(uid, tab),
                    closedTabNoticeShown: ((entry.saved ?? []) as unknown[]).length > 0,
                    chargeUnchanged: JSON.stringify(billing(uid)) === JSON.stringify(bill),
                    rowsAfterReplay: rowsOfLease(uid, a.lease),
                };
                const local = {
                    checkpointsAccepted: answers.filter((x) => x.success === true).length,
                    leaseReleasedAtStop: released,
                    keepMs: keep, keepLeftAtEarlyRunMs: leftAtEarlyRun, keepLeftAtKeepRunMs: leftAtKeepRun,
                    jobChangedOnlyCheckpointColumns: jobChanged.length > 0 && jobChanged.every((k) => CHECKPOINT_COLUMNS.includes(k)),
                    retryAccepted: retry.success === true, replayAccepted: replay.success === true,
                    savedStatus: saved.status, statusReasonNull: saved.status_reason === null, checkpointAfterSave: hasCheckpoint(saved),
                    settleAnswer: { saved: ((entry.saved ?? []) as unknown[]).length, pending: ((entry.pending ?? []) as unknown[]).length, unsaved: ((entry.unsaved ?? []) as unknown[]).length },
                };
                return { facts, local };
            };

            // ---- C1 companion (J4.b response lost): the first save committed; aging and the job change nothing
            const c1ResponseLost = () => {
                const { uid, tab } = account('c1-response-lost');
                const a = startsRecording(uid, tab);
                speaks(a);
                const c = checkpointAt(2);
                const first = save(uid, tab, a.take, c, SPOKEN[2]); // landed; its response never reached the page
                const released = release(a);
                const bill = billing(uid);
                const atStop = fullRow(a.take);
                ages(uid, keepLeft(a.take) - 1000, false);
                expiryRuns();
                ages(uid, 1000, false);
                expiryRuns();
                ages(uid, DAY, false);
                expiryRuns();
                const beforeRetry = fullRow(a.take);
                const retry = save(uid, tab, a.take, c, SPOKEN[2]);
                const replay = save(uid, tab, a.take, c, SPOKEN[2]);
                const after = fullRow(a.take);
                const entry = settle(uid, tab);
                const ok = first.success === true && released && atStop.status === 'completed' && !hasCheckpoint(atStop)
                    && changed(atStop, beforeRetry).length === 0 && retry.success === true && replay.success === true
                    && completedRowsOf(a.take) === 1 && rowsOfLease(uid, a.lease) === 1 && after.transcript === SPOKEN[2]
                    && after.interrupted_metrics === null && !hasCheckpoint(after) && historyInterrupted(uid, tab) === 0
                    && ((entry.saved ?? []) as unknown[]).length === 0 && JSON.stringify(billing(uid)) === JSON.stringify(bill);
                return {
                    ok, completedAtStop: atStop.status === 'completed', checkpointAtStop: hasCheckpoint(atStop),
                    agingAndJobChangedNothing: changed(atStop, beforeRetry).length === 0,
                    retryAccepted: retry.success === true, replayAccepted: replay.success === true,
                    completedRows: completedRowsOf(a.take), rows: rowsOfLease(uid, a.lease), transcriptKept: after.transcript === SPOKEN[2],
                    chargeUnchanged: JSON.stringify(billing(uid)) === JSON.stringify(bill),
                };
            };

            // ---- C3: the tab closes mid-recording and nobody comes back; the owner signs in much later
            const c3 = (tag: string) => {
                const { uid, tab } = account(`c3-${tag}`);
                const a = startsRecording(uid, tab);
                const answers = speaks(a);
                closesTab(a);
                const bill = billing(uid);
                const keep = keepLeft(a.take);
                ages(uid, keep - 1000, true);
                const leftAtEarlyRun = keepLeft(a.take);
                expiryRuns();
                const early = fullRow(a.take);
                ages(uid, 1000, true);
                const leftAtKeepRun = keepLeft(a.take);
                const beforeJob = fullRow(a.take);
                expiryRuns();
                const atKeep = fullRow(a.take);
                const jobChanged = changed(beforeJob, atKeep);
                ages(uid, 30 * DAY, true);
                expiryRuns();
                expiryRuns();
                const monthLater = fullRow(a.take);
                const monthChanged = changed(atKeep, monthLater).filter((k) => !AGED_CLOCKS.includes(k));
                const later = signIn(uid);
                const entry = later.opened === (enforced ? true : null) ? settle(uid, later.tab) : { refused: 'not admitted' };
                const afterSignIn = fullRow(a.take);
                // Saving-off control (same scenario, saving off): no checkpoint is ever written.
                const off = account(`c3-off-${tag}`, false);
                const o = startsRecording(off.uid, off.tab);
                const offAnswers = speaks(o);
                const seen = [fullRow(o.take)];
                closesTab(o);
                seen.push(fullRow(o.take));
                ages(off.uid, keepLeft(o.take), true);
                expiryRuns();
                seen.push(fullRow(o.take));
                const facts: NeverReturnFacts = {
                    enforcement: mode,
                    checkpointKeptBeforeKeep: early.status === 'active' && hasCheckpoint(early),
                    checkpointGoneAfterKeep: atKeep.status === 'active' && !hasCheckpoint(atKeep),
                    onlyCheckpointChanged: jobChanged.every((k) => CHECKPOINT_COLUMNS.includes(k)),
                    recovered: atKeep.interrupted_metrics !== null || afterSignIn.interrupted_metrics !== null,
                    transcript: afterSignIn.transcript !== null,
                    completedRows: completedRowsOf(a.take),
                    chargeUnchanged: JSON.stringify(billing(uid)) === JSON.stringify(bill),
                    laterNoticeShown: ((entry.saved ?? []) as unknown[]).length > 0,
                    laterHistoryInterruptedItems: historyInterrupted(uid, later.tab),
                    savingOffCheckpoints: seen.filter(hasCheckpoint).length,
                };
                const local = {
                    checkpointsAccepted: answers.filter((x) => x.success === true).length,
                    keepMs: keep, keepIsAboutAnHourAfterExpiry: keep > HOUR && keep <= 3_900_000,
                    keepLeftAtEarlyRunMs: leftAtEarlyRun, keepLeftAtKeepRunMs: leftAtKeepRun,
                    jobChangedOnlyCheckpointColumns: jobChanged.length > 0 && jobChanged.every((k) => CHECKPOINT_COLUMNS.includes(k)),
                    monthLaterUnchanged: monthChanged.length === 0, statusMonthLater: monthLater.status,
                    nextActionStored: afterSignIn.next_action_signal !== null,
                    laterSignInAdmitted: later.opened === (enforced ? true : null),
                    settleAnswer: { saved: ((entry.saved ?? []) as unknown[]).length, pending: ((entry.pending ?? []) as unknown[]).length, unsaved: ((entry.unsaved ?? []) as unknown[]).length },
                    savingOffCheckpointAnswers: offAnswers.map((x) => (x.success === true ? 'kept' : String(x.error ?? 'refused'))),
                };
                return { facts, local };
            };

            // ---- missing cleanup: the expiry job neutered, then restored exactly (definition and grants read back)
            const JOB = "public.expire_take_checkpoints_j5c()";
            const jobIdentity = () => admin<string>(`(SELECT md5(pg_get_functiondef(p.oid)) || ':' || coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = '${JOB}'::regprocedure)`);
            const withoutCleanup = <T>(scenario: () => T) => {
                const def = admin<string>(`pg_get_functiondef('${JOB}'::regprocedure)`);
                const anchor = 'WHERE s.id = (SELECT x.id';
                if (def.split(anchor).length !== 2) throw new Error('missing-cleanup anchor is not unique');
                const id0 = jobIdentity();
                psql(`${def.replace(anchor, `WHERE false AND ${anchor.slice('WHERE '.length)}`)};`);
                const neutered = jobIdentity() !== id0;
                let out: T;
                try { out = scenario(); } finally { psql(`${def};`); }
                if (jobIdentity() !== id0) throw new Error('the expiry job was not restored exactly');
                return { out, neutered };
            };

            const late = c1('own', 'own');
            const lateV = lateRetrySaveVerdict(late.facts);
            const never = c3('main');
            const neverV = neverReturnVerdict(never.facts);
            const responseLost = c1ResponseLost();
            const wrongTake = c1('wrong-take', 'sibling');
            const wrongTakeV = lateRetrySaveVerdict(wrongTake.facts);
            const c1NoJob = withoutCleanup(() => c1('no-cleanup', 'own'));
            const c1NoJobV = lateRetrySaveVerdict(c1NoJob.out.facts);
            const c3NoJob = withoutCleanup(() => c3('no-cleanup'));
            const c3NoJobV = neverReturnVerdict(c3NoJob.out.facts);
            const restored = jobIdentity();

            verdicts.push(
                { mode, name: LATE_RETRY_SAVE_ROW, expected: 'PASS', status: lateV.status, detail: lateV.detail },
                { mode, name: NEVER_RETURN_ROW, expected: 'PASS', status: neverV.status, detail: neverV.detail },
                { mode, name: `CONTROL wrong take: ${LATE_RETRY_SAVE_ROW}`, expected: 'FAIL', status: wrongTakeV.status, detail: wrongTakeV.detail },
                { mode, name: `CONTROL missing cleanup: ${LATE_RETRY_SAVE_ROW}`, expected: 'FAIL', status: c1NoJobV.status, detail: c1NoJobV.detail },
                { mode, name: `CONTROL missing cleanup: ${NEVER_RETURN_ROW}`, expected: 'FAIL', status: c3NoJobV.status, detail: c3NoJobV.detail },
            );
            extra.push(
                { mode, name: 'C1 response lost (J4.b companion): completed at Stop, aging and the job change nothing, replay saves once', ok: responseLost.ok },
                { mode, name: 'C1 local: Retry Save and its replay accepted, status completed, status_reason null, no checkpoint after save', ok: late.local.retryAccepted && late.local.replayAccepted && late.local.savedStatus === 'completed' && late.local.statusReasonNull && !late.local.checkpointAfterSave },
                { mode, name: 'C1 local: the early job run was before the keep and the second at or past it', ok: late.local.keepLeftAtEarlyRunMs > 0 && late.local.keepLeftAtKeepRunMs <= 0 },
                { mode, name: 'C3 local: keep about 1 h 5 min, job runs straddle it, month later unchanged, no next action, later sign-in admitted', ok: never.local.keepIsAboutAnHourAfterExpiry && never.local.keepLeftAtEarlyRunMs > 0 && never.local.keepLeftAtKeepRunMs <= 0 && never.local.monthLaterUnchanged && !never.local.nextActionStored && never.local.laterSignInAdmitted },
                { mode, name: 'controls: the job was neutered for the missing-cleanup controls and restored exactly afterwards', ok: c1NoJob.neutered && c3NoJob.neutered && restored === jobIdentity() },
            );
            modes[mode] = {
                enforcementReadBack: readBack,
                launchEvidence: enforced ? 'ON: a PASS here is the server-layer launch evidence for its row' : 'OFF: diagnostic only, never launch evidence',
                rows: {
                    [LATE_RETRY_SAVE_ROW]: { verdict: lateV, facts: late.facts, local: late.local },
                    [NEVER_RETURN_ROW]: { verdict: neverV, facts: never.facts, local: never.local },
                },
                companion: { 'C1 response lost (J4.b)': responseLost },
                controls: {
                    wrongTake: { what: 'the late Retry Save is sent to the account\'s earlier saved take instead of the take whose save was lost; the receipt stays bound to the lost take', expected: 'FAIL', verdict: wrongTakeV, facts: wrongTake.facts },
                    missingCleanupC1: { what: 'the expiry job does not delete (neutered), same C1 scenario', expected: 'FAIL', jobNeutered: c1NoJob.neutered, verdict: c1NoJobV, facts: c1NoJob.out.facts },
                    missingCleanupC3: { what: 'the expiry job does not delete (neutered), same C3 scenario', expected: 'FAIL', jobNeutered: c3NoJob.neutered, verdict: c3NoJobV, facts: c3NoJob.out.facts },
                },
            };
        }
    } finally {
        if (started) {
            const [p0, p1] = server([bin.pg_ctl, '-D', data, '-m', 'immediate', '-w', 'stop']);
            try { execFileSync(p0, [...p1], { stdio: 'ignore' }); } catch { /* stopped already */ }
        }
        rmSync(root, { recursive: true, force: true });
        removed = true;
    }

    const receipt = {
        kind: 'J5.c LOCAL-STACK receipt (not hosted proof)',
        checks: [LATE_RETRY_SAVE_ROW, NEVER_RETURN_ROW],
        distinctFromHosted: 'Local-stack evidence only: an owned disposable PostgreSQL cluster replaying the product migration chain. No hosted database, deployed build, browser, provider or production account was used or touched. It does not change any hosted nightly row and is not a hosted run.',
        build,
        generator,
        engine: { kind: 'native PostgreSQL, disposable cluster created for this run and removed after', version: engineVersion, clusterRemoved: removed },
        fixtures: {
            F1: 'the keep is the server\'s own _ss_take_checkpoint_kept_until_j5c',
            F2: 'time passes by moving the lease beat, the take\'s expiry and last change (and the slot deadline when the page is gone) under session_replication_role=replica; harness only',
            F4: 'expire_take_checkpoints_j5c() called as its scheduler calls it (in production Supabase Cron runs it every 5 minutes)',
            F6: 'request lost: the save is not sent; response lost: the save is sent and its answer discarded, then sent again',
            writes: 'every product write is the app\'s own RPC as the signed-in person from their page (auth session claim, app-instance header), in the client\'s order, with the client\'s checkpoint builder and next-action rule',
        },
        notObserved: 'No browser. History Interrupted items and the closed-tab notice are derived from the page\'s own reads (getInterruptedTakes as the signed-in person; the notice shows only when settle_closed_tab_takes returns saved takes); clientReadParity records that those reads are unchanged at this build.',
        clientReadParity: parity,
        scorer: 'tests/live/helpers/rwtAbandonTakeover.ts lateRetrySaveVerdict / neverReturnVerdict, unchanged (sha256 under build.boundFiles)',
        verdicts,
        localChecks: extra,
        modes,
        generatedAt: new Date().toISOString(),
    };
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'receipt.json'), text);
    writeFileSync(join(OUT, 'receipt.json.sha256'), `${createHash('sha256').update(text).digest('hex')}  receipt.json\n`);

    // ---- the generator fails unless every check reads as it must
    expect(build.cleanExceptGenerator, `foreign changes in the worktree: ${foreign.join(', ')}`).toBe(true);
    expect(build.migrationChain.j5cInChain).toBe(true);
    expect(Object.values(parity).every(Boolean), JSON.stringify(parity)).toBe(true);
    for (const v of verdicts) expect(`${v.mode} ${v.name}: ${v.status}`).toBe(`${v.mode} ${v.name}: ${v.expected}`);
    for (const x of extra) expect(`${x.mode} ${x.name}: ${x.ok}`).toBe(`${x.mode} ${x.name}: true`);
});
