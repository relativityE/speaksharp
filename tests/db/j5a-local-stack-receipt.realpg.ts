// @vitest-environment jsdom
// J5.a LOCAL-STACK RECEIPT: leaving during a cold Start saves nothing, and the person's next deliberate take saves exactly
// once. Sam (Dec 14): "When a user leaves during a cold Start, nothing must be saved, and their next deliberate take must
// save exactly once. Work locally on current main, with no new PR and no hosted run. Test below the browser where you can
// ... and label each limit clearly. Report the first failing assertion or the local proof, along with a control for each
// that would catch a stray save or a double save."
//
// WHAT RUNS: the AHT-04 harness (pendingColdStartReturn.aht04.test.ts) with its in-memory database replaced by a real one.
//   CLIENT CODE  the session page's own hook (useSessionLifecycle: mode sync, warm-up, Start/Stop, unmount retirement),
//                MicCard wired as SessionPage wires it, the controller, TranscriptionService, lib/storage's save and
//                completion, the REAL account lease module (recordingLease.ts: acquire, confirm, heartbeat, release, the
//                #1643 abandon) and the REAL page admission (appInstance.ts ownAppInstance on its own 15 s timer). jsdom.
//   DATABASE     an owned, disposable native PostgreSQL cluster (initdb for this run, removed after) with the product
//                migration chain replayed as the PGlite chain suites replay it, one-instance enforcement at its default
//                (ON). Every supabase.rpc the client code makes is run there as the signed-in person: their Auth session
//                claim, and the app-instance header the real client's own fetch wrapper (appInstanceFetch) would attach.
//   FAKED        the engine at the registry seam (ControlledEngine, as AHT-04: a cold model whose download the test holds or
//                lets land), Auth (an auth.users and auth.sessions row stand in for sign-in), the account hooks AHT-04 fakes,
//                supabase.from() table reads (answered empty, recorded) and Edge functions (answered inert, recorded).
//   BROWSER      nothing. No microphone, no real model, no route navigation: leaving is the page unmounting.
// CONTROLS that must FAIL: K1 (stray save) the leave's retirement is removed (retireEngineForUnmount answers "unconfirmed"
// and does nothing), so the held Start resumes when the model lands while the person is away; K2 (double save) the
// server's key guard on create_session_and_update_usage (the idempotency-key lookup and the key's uniqueness) is removed
// and the client's own after-release retry of the take's create is replayed after the server's 90 s hold on lease-less
// creates (K2a records what that hold does within 90 s). Each changed object is restored and read back.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import React from 'react';
import { act, render } from '@testing-library/react';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import type { Result } from '@/services/transcription/modes/types';

type Answer = { data: unknown; error: unknown };
type Call = { name: string; args: Record<string, unknown>; phase: string; answer?: Answer; done: boolean };
const pg = vi.hoisted(() => ({
    rpc: null as null | ((name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>),
    phase: 'setup',
    calls: [] as Array<{ name: string; args: Record<string, unknown>; phase: string; answer?: { data: unknown; error: unknown }; done: boolean }>,
    reads: [] as string[],
    invokes: [] as string[],
}));
const account = vi.hoisted(() => ({
    user: { id: '00000000-0000-4000-8000-000000000000' },
    profile: { id: '00000000-0000-4000-8000-000000000000', subscription_status: 'trial' },
}));

vi.mock('@/lib/supabaseClient', () => {
    const rows = () => Promise.resolve({ data: [], error: null, count: 0 });
    const chain: Record<string, unknown> = new Proxy({}, {
        get: (_t, key) => (key === 'then' ? (r: (v: unknown) => void) => rows().then(r) : () => chain),
    });
    const client = {
        auth: { getSession: async () => ({ data: { session: { user: account.user } }, error: null }) },
        rpc: async (name: string, args?: Record<string, unknown>) => {
            if (!pg.rpc) throw new Error('no database attached');
            return pg.rpc(name, args ?? {});
        },
        from: (table: string) => { pg.reads.push(table); return chain; },
        functions: { invoke: async (name: string) => { pg.invokes.push(name); return { data: { attributed: false }, error: null }; } },
    };
    return { getSupabaseClient: () => client };
});
vi.mock('@/services/transcription/runtimeCandidateTakeGate', () => ({
    evaluateRuntimeCandidateTakeGate: () => ({ enabled: false, allowed: true }),
}));
type Store = typeof import('@/stores/useSessionStore').useSessionStore;
let useSessionStore: Store;
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ session: { user: account.user }, user: account.user }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: account.profile, isVerified: true }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn(), getQueriesData: () => [] }) }));
vi.mock('@/hooks/useUsageLimit', () => ({ useUsageLimit: () => ({ data: { can_start: true, subscription_status: 'free' } }) }));
vi.mock('@/hooks/useStreak', () => ({ useStreak: () => ({ updateStreak: vi.fn() }) }));
vi.mock('@/hooks/useUserFillerWords', () => ({ useUserFillerWords: () => ({ userFillerWords: [] }) }));
vi.mock('@/providers/useTranscriptionContext', () => ({ useTranscriptionContext: () => ({ runtimeState: useSessionStore((s) => s.runtimeState) }) }));
vi.mock('@/hooks/useSpeechRecognition', () => ({ useSpeechRecognition: () => ({
    transcript: { transcript: '', partial: '', total_words: 0, duration: 0, accuracy: 100 }, chunks: [], fillerData: {},
    isReady: false, modelLoadingProgress: null, mode: 'private', pauseMetrics: null, micLevel: 0, hasSpeechActivity: false,
}) }));

/** AHT-04's engine at the registry seam: a cold model whose one-time download the test holds open or lets land. */
class ControlledEngine {
    public modelCached = false;
    public initCalls = 0;
    public startCalls = 0;
    public downloadEnabled = true;
    public initGate: Promise<void> | null = null;
    updateOptions() { /* no-op */ }
    async checkAvailability() {
        return this.modelCached ? { isAvailable: true } : { isAvailable: false, reason: 'CACHE_MISS' as const, message: 'model not cached' };
    }
    async init(): Promise<Result<void, Error>> {
        this.initCalls += 1;
        if (this.initGate) await this.initGate;
        if (!this.modelCached) {
            if (this.downloadEnabled) this.modelCached = true;
            return { isOk: false, error: Object.assign(new Error('CACHE_MISS'), { code: 'CACHE_MISS' }) } as unknown as Result<void, Error>;
        }
        return { isOk: true, value: undefined } as unknown as Result<void, Error>;
    }
    async start() { this.startCalls += 1; }
    async stop() { /* no-op */ }
    async resume() { /* no-op */ }
    async pause() { /* no-op */ }
    public terminateCalls = 0;
    async terminate() { this.terminateCalls += 1; }
    public spoken = 'Today I want to walk through the plan for our quarterly review meeting.';
    async getTranscript() { return this.startCalls > 0 ? this.spoken : ''; }
    getLastHeartbeatTimestamp() { return Date.now(); }
    getEngineType() { return 'transformers-js'; }
}

const ROOT = process.cwd();
const DIR = 'backend/supabase/migrations';
const GENERATOR = ['tests/db/j5a-local-stack-receipt.realpg.ts', 'tests/db/j5a-local-stack-receipt.vitest.config.mjs'];
const BOUND = [
    'frontend/src/hooks/useSessionLifecycle.ts',
    'frontend/src/services/SpeechRuntimeController.ts',
    'frontend/src/services/recordingLease.ts',
    'frontend/src/services/recordingIntent.ts',
    'frontend/src/services/appInstance.ts',
    'frontend/src/lib/storage.ts',
    'frontend/src/components/session/MicCard.tsx',
    'frontend/src/services/__tests__/pendingColdStartReturn.aht04.test.ts',
    'tests/live/rwt-pending-start-navigation.live.spec.ts',
    'tests/db/trial-read-access-current-chain.integration.test.ts',
    'tests/helpers/productReplayMigrations.mjs',
];
const CREATE = 'public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)';
const KEY_LOOKUP = 'WHERE idempotency_key = p_idempotency_key AND user_id = auth.uid();';
const OUT = process.env.J5A_RECEIPT_DIR;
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

const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');
const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const uuid = (s: string) => {
    if (!/^[0-9a-f-]{36}$/.test(s)) throw new Error('not a uuid');
    return `'${s}'::uuid`;
};
const IDENT = /^[a-z_][a-z0-9_]*$/;
/** A PostgREST-style argument: an untyped literal the function's own parameter type resolves. */
const sqlArg = (v: unknown): string => {
    if (v === null) return 'NULL';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number' || typeof v === 'string') return lit(String(v));
    return lit(JSON.stringify(v));
};
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const settle = async (turns = 12) => {
    for (let i = 0; i < turns; i += 1) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }
};

type Layer = 'database' | 'client code' | 'client to database';
type Row = { scenario: string; layer: Layer; name: string; expected: string; got: string };
const rows: Row[] = [];
const report: Record<string, unknown> = {};
const firstFailures: string[] = [];
const row = (scenario: string, layer: Layer, name: string, expected: string, got: string) => {
    rows.push({ scenario, layer, name, expected, got });
    if (expected !== got) firstFailures.push(`${scenario} | ${layer} | ${name}: expected ${expected}, got ${got}`);
};

// ---- the disposable database, shared by every scenario (each scenario is its own account)
let bin: Record<string, string> | undefined;
let root = '';
let data = '';
let started = false;
let removed = false;
let engineVersion = '';
let env: NodeJS.ProcessEnv = {};
let args: string[] = [];
const server = (a: string[]) => (process.getuid?.() === 0 ? ['runuser', ['-u', 'postgres', '--', ...a]] as const : [a[0], a.slice(1)] as const);
const psql = (text: string, timeout = 60_000) => execFileSync(bin!.psql, args,
    { env, input: text, encoding: 'utf8', timeout, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const R = (expr: string) => `SELECT 'R:' || coalesce(to_jsonb((${expr}))::text, 'null');`;
const result = <T>(out: string): T => {
    const lines = out.split('\n').filter((l) => l.startsWith('R:'));
    if (lines.length !== 1) throw new Error(`expected one result line, got ${lines.length}`);
    return JSON.parse(lines[0].slice(2)) as T;
};
const admin = <T = unknown>(expr: string) => result<T>(psql(R(expr)));
/** One psql run, without blocking the page's own timers and promises (the client code keeps running meanwhile). */
const psqlAsync = (text: string, timeout = 60_000) => new Promise<{ out: string; err: string; code: number | null }>((done) => {
    const p = spawn(bin!.psql, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.on('close', (code) => { clearTimeout(timer); done({ out, err, code }); });
    p.stdin.end(text);
});

type Person = { uid: string; session: string };
const claims = (who: Person, header: string | null) => [
    `SET "request.jwt.claim.sub" = ${lit(who.uid)};`,
    'SET "request.jwt.claim.role" = \'authenticated\';',
    `SET "request.jwt.claim.session_id" = ${lit(who.session)};`,
    `SET "request.headers" = ${lit(JSON.stringify(header ? { 'x-speaksharp-app-instance': header } : {}))};`,
    'SET ROLE authenticated;'].join('\n');
const fnInfo = new Map<string, { n: number; retset: boolean; void: boolean }>();
/** One supabase.rpc as PostgREST would run it for this person: named arguments, the database's own answer or error. */
const rpcAs = async (who: Person, name: string, a: Record<string, unknown>, header: string | null): Promise<Answer> => {
    if (!IDENT.test(name)) return { data: null, error: { code: 'PGRST202', message: 'not a function name' } };
    let info = fnInfo.get(name);
    if (!info) {
        info = admin<{ n: number; retset: boolean; void: boolean }>(`(SELECT jsonb_build_object('n', count(*), 'retset', coalesce(bool_or(proretset), false), 'void', coalesce(bool_or(prorettype = 'void'::regtype), false)) FROM pg_proc WHERE proname = ${lit(name)} AND pronamespace = 'public'::regnamespace)`);
        fnInfo.set(name, info);
    }
    if (info.n === 0) return { data: null, error: { code: 'PGRST202', message: `no function ${name}` } };
    const named = Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => {
        if (!IDENT.test(k)) throw new Error('not an argument name');
        return `${k} => ${sqlArg(v)}`;
    }).join(', ');
    const call = `public.${name}(${named})`;
    const select = info.retset
        ? `SELECT 'R:' || coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)::text FROM ${call} t;`
        : info.void ? `SELECT ${call}; SELECT 'R:null';` : `SELECT 'R:' || coalesce(to_jsonb(${call})::text, 'null');`;
    const { out, err, code } = await psqlAsync(`\\set VERBOSITY verbose\n${claims(who, header)}\n${select}`);
    if (code === 0) {
        try { return { data: result<unknown>(out), error: null }; } catch (e) { return { data: null, error: { code: 'XX000', message: String(e) } }; }
    }
    const m = /ERROR:\s+([0-9A-Z]{5}):\s+([^\n]*)/.exec(err);
    return { data: null, error: { code: m?.[1] ?? 'XX000', message: (m?.[2] ?? err.trim().split('\n')[0] ?? 'psql failed').trim() } };
};

type AppInstanceModule = typeof import('@/services/appInstance');
/** The header the real client's fetch wrapper would put on this RPC now, or null when it would not send it at all. */
const headerFor = async (ai: AppInstanceModule, name: string): Promise<{ sent: boolean; header: string | null }> => {
    let sent = false;
    let header: string | null = null;
    const send = (async (_input: unknown, init?: RequestInit) => {
        sent = true;
        header = new Headers(init?.headers).get('x-speaksharp-app-instance');
        return new Response('{}', { status: 200 });
    }) as typeof fetch;
    await ai.appInstanceFetch('https://local.test', send)(`https://local.test/rest/v1/rpc/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    return { sent, header };
};

beforeAll(() => {
    const names = ['initdb', 'pg_ctl', 'psql'];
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
    root = mkdtempSync(join(process.env.J5A_PG_PARENT ?? tmpdir(), 'j5a-local-receipt-'));
    data = join(root, 'data');
    const socket = join(root, 'socket');
    mkdirSync(socket);
    if (process.getuid?.() === 0) {
        execFileSync('chown', ['-R', 'postgres:postgres', root]);
        chmodSync(root, 0o711);
    }
    env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
        PGHOST: socket, PGPORT: '5432', PGUSER: 'j5a_fixture_admin', PGDATABASE: 'postgres' } as NodeJS.ProcessEnv;
    args = ['-h', socket, '-p', '5432', '-U', 'j5a_fixture_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
    const [i0, i1] = server([bin.initdb, '-D', data, '-U', 'j5a_fixture_admin', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
    execFileSync(i0, [...i1], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const [st0, st1] = server([bin.pg_ctl, '-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
        `-F -k ${socket} -h '' -p 5432 -c max_connections=40 -c shared_buffers=16MB`]);
    execFileSync(st0, [...st1], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    started = true;
    if (admin<string>("current_setting('data_directory')") !== data) throw new Error('not the disposable cluster');
    engineVersion = admin<string>('version()');
    psql(BOOTSTRAP, 120_000);
    psql(SIGN_IN);
    const migrations = readdirSync(resolve(ROOT, DIR)).filter(isProductReplayMigration).sort();
    for (const m of migrations) psql(readFileSync(resolve(ROOT, DIR, m), 'utf8'), 300_000);
    psql('GRANT SELECT ON public.user_profiles TO authenticated; ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;');
    // The chain ships one-instance enforcement OFF; the operator switch turns it ON (the launch posture), read back here.
    const shipped = admin<boolean>('(SELECT enforced FROM public.app_instance_rollout WHERE singleton)');
    psql('SELECT public.set_app_instance_enforcement(true);');
    report.enforcement = { shippedByChain: shipped ? 'ON' : 'OFF', setByOperatorSwitch: 'ON', readBack: admin<boolean>('(SELECT enforced FROM public.app_instance_rollout WHERE singleton)') ? 'ON' : 'OFF' };
    if ((report.enforcement as { readBack: string }).readBack !== 'ON') throw new Error('enforcement did not read back ON');
}, 900_000);

afterAll(() => {
    if (started && bin) {
        const [p0, p1] = server([bin.pg_ctl, '-D', data, '-m', 'immediate', '-w', 'stop']);
        try { execFileSync(p0, [...p1], { stdio: 'ignore' }); } catch { /* stopped already */ }
    }
    if (root) rmSync(root, { recursive: true, force: true });
    removed = true;
});

// ---- one visit to the app by one signed-in person
type Visit = Awaited<ReturnType<typeof arrive>>;
const arrive = async (tag: string) => {
    const who: Person = { uid: randomUUID(), session: randomUUID() };
    psql(`INSERT INTO auth.users(id,email) VALUES(${uuid(who.uid)},${lit(`j5a-rcpt-${tag}-${who.uid}@example.test`)});`
        + `INSERT INTO auth.sessions(id,user_id) VALUES(${uuid(who.session)},${uuid(who.uid)});`);
    // #1835: the owner's recorded choice: save transcripts, no AI coaching (so no coaching request is involved).
    result(psql(`${claims(who, null)}\n${R('(SELECT count(*)::int FROM public.set_practice_privacy_choices_v1(true,false,NULL))')}`));
    account.user = { id: who.uid };
    account.profile = { id: who.uid, subscription_status: 'trial' };
    pg.calls.length = 0; pg.reads.length = 0; pg.invokes.length = 0; pg.phase = 'first visit';

    const engine = new ControlledEngine();
    vi.resetModules();
    (await import('../../frontend/tests/test-utils/practicePrivacy')).grantPracticePrivacy({ ownerId: who.uid, aiCoaching: false });
    (await import('@/services/loginSessionLog')).setCurrentLogin(who.uid, Date.now());
    const { sttRegistry } = await import('@/services/transcription/STTRegistry');
    sttRegistry.register('transformers-js', () => engine as never);
    sttRegistry.register('private', () => engine as never);
    useSessionStore = (await import('@/stores/useSessionStore')).useSessionStore;
    (await import('@/services/recordingIntent')).__resetRecordingIntentForTests();
    const lease = await import('@/services/recordingLease');
    lease.__resetTakeLeaseForTests();
    (await import('@/hooks/useSessionLifecycle')).resetLeaseRecordingHistoryForTests();
    const controller = (await import('@/services/SpeechRuntimeController')).speechRuntimeController;
    const priv = controller as unknown as Record<string, unknown>;
    priv.state = 'IDLE'; priv.service = null; priv.isEngineReady = false; priv.recordingStartedUnresolved = false;
    priv.pendingAttributionRetry = null; priv.pendingFullSaveRetry = null;
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setRuntimeState('IDLE');
    useSessionStore.setState({ sttMode: null });
    for (const a of ['data-model-status', 'data-session-persisted', 'data-session-persisted-id', 'data-session-persist-status']) document.documentElement.removeAttribute(a);

    // the page's admission, on the real client logic, against this database
    const ai = await import('@/services/appInstance');
    pg.rpc = async (name, a) => {
        const c: Call = { name, args: a, phase: pg.phase, done: false };
        pg.calls.push(c);
        const h = await headerFor(ai, name);
        c.answer = h.sent ? await rpcAs(who, name, a, h.header)
            : { data: null, error: { code: 'app_instance_unconfirmed', message: 'the client would not send this request' } };
        c.done = true;
        return c.answer;
    };
    const statuses: string[] = [];
    const { getSupabaseClient } = await import('@/lib/supabaseClient');
    const instanceRpc = (op: string, instance: string) => getSupabaseClient().rpc(op, { p_instance_id: instance }) as Promise<Answer>;
    const admission = ai.ownAppInstance(instanceRpc as never, randomUUID(), (s) => { statuses.push(s); });
    const end = Date.now() + 15_000;
    while (statuses[statuses.length - 1] !== 'active' && Date.now() < end) await sleep(50);
    if (statuses[statuses.length - 1] !== 'active') throw new Error(`the page was not admitted: ${statuses.join(',')}`);
    return { who, engine, controller, lease, admission, ai };
};

const mountSessionPage = async () => {
    const { useSessionLifecycle } = await import('@/hooks/useSessionLifecycle');
    const { MicCard } = await import('@/components/session/MicCard');
    const handler: { startStop: () => Promise<void> } = { startStop: async () => undefined };
    const Page = () => {
        const lifecycle = useSessionLifecycle();
        handler.startStop = () => lifecycle.handleStartStop();
        const starting = useSessionStore((st) => st.startupWaitStartedAt !== null && !st.captureLive);
        return React.createElement(MicCard, {
            onStart: () => { void lifecycle.handleStartStop(); }, starting,
            privateModelStatus: lifecycle.privateModelStatus, disabled: lifecycle.isButtonDisabled,
        });
    };
    const view = render(React.createElement(Page));
    await act(async () => { await settle(30); });
    return Object.assign(view, { stop: async () => { await act(async () => { await handler.startStop(); await settle(30); }); } });
};
type View = Awaited<ReturnType<typeof mountSessionPage>>;
const primary = (view: View) => view.container.querySelector('button[data-testid^="mic-"]') as HTMLButtonElement | null;
const controlOf = (view: View) => { const b = primary(view); return b ? `${b.dataset.testid} "${b.getAttribute('aria-label')}" ${b.disabled ? 'disabled' : 'enabled'}` : 'no control'; };
const press = async (view: View) => { await act(async () => { primary(view)!.click(); await settle(30); }); };
const waitUntil = async (done: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end) await act(async () => { await sleep(50); });
    return done();
};
const callsOf = (name: string, phase?: string) => pg.calls.filter((c) => c.name === name && (phase === undefined || c.phase === phase));
const answered = (c: Call | undefined) => (c?.answer?.data ?? null) as Record<string, unknown> | null;
const acquiredLeases = () => callsOf('acquire_recording_lease')
    .filter((c) => (answered(c) as { acquired?: boolean } | null)?.acquired === true).map((c) => String(c.args.p_lease_id));

// ---- what the database holds for a person, read as the operator
const sessionRows = (uid: string) => admin<Array<Record<string, unknown>>>(`(SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'status', status, 'lease_id', lease_id, 'idempotency_key', idempotency_key, 'has_words', coalesce(transcript ~ 'quarterly review', false)) ORDER BY created_at), '[]'::jsonb) FROM public.sessions WHERE user_id = ${uuid(uid)})`) ?? [];
const leaseRows = (uid: string) => admin<number>(`(SELECT count(*)::int FROM public.active_recording_lease WHERE user_id = ${uuid(uid)})`);
const obligation = (uid: string, lease: string) => admin<{ phase: string | null; bound: boolean; abandoned: boolean }>(`(SELECT jsonb_build_object(
    'phase', (SELECT phase FROM public.account_save_obligations WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)}),
    'bound', (SELECT session_id IS NOT NULL FROM public.account_save_obligations WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)}),
    'abandoned', EXISTS (SELECT 1 FROM public.recording_start_abandonments WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)})))`);
const openObligations = (uid: string) => admin<number>(`(SELECT count(*)::int FROM public.account_save_obligations WHERE user_id = ${uuid(uid)} AND phase <> 'completed')`);
const usage = (uid: string) => admin<Record<string, unknown>>(`(SELECT jsonb_object_agg(k, v) FROM jsonb_each((SELECT to_jsonb(p) FROM public.user_profiles p WHERE id = ${uuid(uid)})) AS e(k, v) WHERE k LIKE '%usage%' AND k NOT LIKE '%date%' AND k NOT LIKE '%_at')`);

/** The first visit: the page warms itself into the cold download control; the person presses it; the download is held. */
const pressColdStart = async (v: Visit, opts: { heldDownload: boolean }) => {
    const first = await mountSessionPage();
    const warmed = await waitUntil(() => primary(first)?.dataset.testid === 'mic-download', 10_000);
    let finishDownload: () => void = () => undefined;
    if (opts.heldDownload) v.engine.initGate = new Promise<void>((r) => { finishDownload = r; });
    else v.engine.downloadEnabled = false;
    const initsBefore = v.engine.initCalls;
    await press(first);
    const preparing = await waitUntil(() => acquiredLeases().length === 1 && v.engine.initCalls > initsBefore, 15_000);
    return { first, finishDownload, warmed, preparing, pendingControl: controlOf(first) };
};

/** Leaving: the session page unmounts (the person navigates away), and stays away. */
const leave = async (v: Visit, first: View, finishDownload: () => void, landsWhileAway: boolean, awayMs: number) => {
    pg.phase = 'away';
    await act(async () => { first.unmount(); await settle(30); });
    if (landsWhileAway) { finishDownload(); await act(async () => { await settle(30); }); }
    await waitUntil(() => [...callsOf('abandon_recording_start_v1', 'away'), ...callsOf('release_recording_lease', 'away')].some((c) => c.done), 12_000);
    await act(async () => { await sleep(awayMs); });
};

type Check = { layer: Layer; name: string; ok: boolean; got: string };
/** The leave's promise, read from the client and from the database. */
const leaveChecks = (v: Visit, startLease: string): Check[] => {
    const rowsNow = sessionRows(v.who.uid);
    const ob = obligation(v.who.uid, startLease);
    const creates = callsOf('create_session_and_update_usage', 'away').length + callsOf('create_session_and_update_usage', 'first visit').length;
    return [
        { layer: 'client code', name: 'the abandoned Start never reached the engine (engine start calls)', ok: v.engine.startCalls === 0, got: String(v.engine.startCalls) },
        { layer: 'client to database', name: 'no session create was sent for the abandoned Start', ok: creates === 0, got: String(creates) },
        { layer: 'database', name: 'no session row exists after the leave', ok: rowsNow.length === 0, got: String(rowsNow.length) },
        { layer: 'database', name: 'the account holds no recording lease after the leave', ok: leaseRows(v.who.uid) === 0, got: String(leaseRows(v.who.uid)) },
        { layer: 'database', name: 'the Start\'s save obligation is settled as abandoned, not recorded', ok: ob.phase === null && ob.abandoned === true, got: JSON.stringify(ob) },
        { layer: 'database', name: 'no open save obligation remains on the account', ok: openObligations(v.who.uid) === 0, got: String(openObligations(v.who.uid)) },
    ];
};

/** Back on the page: an enabled control that records when pressed, and the page's own Stop saves the take. */
const recordAndSave = async (v: Visit, finishDownload: () => void, duringTake?: () => Promise<void>) => {
    pg.phase = 'return';
    const back = await mountSessionPage();
    const returned = { control: controlOf(back), enabled: primary(back)?.disabled === false,
        offered: ['mic-start', 'mic-download'].includes(primary(back)?.dataset.testid ?? ''), notStarting: primary(back)?.getAttribute('aria-label') !== 'Starting…' };
    v.engine.downloadEnabled = true;
    v.engine.initGate = null;
    finishDownload();
    const leasesBefore = acquiredLeases().length;
    await press(back);
    const recording = await waitUntil(() => v.controller.getState() === 'RECORDING' && callsOf('create_session_and_update_usage', 'return').some((c) => c.done), 20_000);
    const takeLease = acquiredLeases()[leasesBefore] ?? null;
    if (recording && duringTake) await duringTake();
    // G5 (#1861): a take under the five-second minimum is discarded; the live clock is moved past it, as AHT-04 does.
    const liveStart = useSessionStore.getState().startTime;
    if (typeof liveStart === 'number') useSessionStore.getState().setStartTime(liveStart - 6_000);
    await back.stop();
    const saved = await waitUntil(() => v.controller.getState() === 'READY' && callsOf('complete_session_v2', 'return').some((c) => c.done)
        && document.documentElement.getAttribute('data-session-persisted-id') !== null, 20_000);
    const persistedId = document.documentElement.getAttribute('data-session-persisted-id');
    back.unmount();
    await act(async () => { await settle(10); });
    return { returned, recording, saved, takeLease, persistedId, startCalls: v.engine.startCalls };
};

const takeChecks = (v: Visit, startLease: string, take: Awaited<ReturnType<typeof recordAndSave>>, usageBefore: Record<string, unknown>): { checks: Check[]; usageAfter: Record<string, unknown> } => {
    const rowsNow = sessionRows(v.who.uid);
    const only = rowsNow[0] ?? {};
    const creates = callsOf('create_session_and_update_usage', 'return');
    const completes = callsOf('complete_session_v2', 'return');
    const createAnswer = answered(creates[0]);
    const createdId = (createAnswer?.new_session as { id?: string } | undefined)?.id ?? null;
    const ob = take.takeLease ? obligation(v.who.uid, take.takeLease) : null;
    const usageAfter = usage(v.who.uid);
    return {
        usageAfter,
        checks: [
            { layer: 'client code', name: 'the returned page offers an enabled Start, not a stale Starting…', ok: take.returned.enabled && take.returned.offered && take.returned.notStarting, got: take.returned.control },
            { layer: 'client code', name: 'pressing it records (one engine start)', ok: take.recording && take.startCalls === 1, got: `${take.recording ? 'RECORDING' : 'not recording'}, ${take.startCalls}` },
            { layer: 'client to database', name: 'the take sent exactly one create and one completion', ok: creates.length === 1 && completes.length === 1, got: `${creates.length} create, ${completes.length} completion` },
            { layer: 'database', name: 'the create made a new row (not a replayed one)', ok: createdId !== null && createAnswer?.is_duplicate !== true, got: createdId ? (createAnswer?.is_duplicate === true ? 'duplicate' : 'new') : JSON.stringify(creates[0]?.answer?.error ?? createAnswer) },
            { layer: 'database', name: 'exactly one session row exists for the account', ok: rowsNow.length === 1, got: String(rowsNow.length) },
            { layer: 'database', name: 'that row is completed with the take\'s words', ok: only.status === 'completed' && only.has_words === true, got: `${String(only.status)}, words ${String(only.has_words)}` },
            { layer: 'database', name: 'that row is the take the page reported saved (row id equals data-session-persisted-id)', ok: take.persistedId !== null && only.id === take.persistedId, got: take.persistedId === null ? 'no persisted id' : (only.id === take.persistedId ? 'same' : 'different') },
            { layer: 'database', name: 'that row carries the deliberate take\'s own lease, never the abandoned Start\'s', ok: take.takeLease !== null && only.lease_id === take.takeLease && only.lease_id !== startLease, got: only.lease_id === take.takeLease ? 'take lease' : (only.lease_id === startLease ? 'abandoned lease' : 'other') },
            { layer: 'database', name: 'that row carries the idempotency key the client sent', ok: only.idempotency_key === creates[0]?.args.p_idempotency_key && typeof only.idempotency_key === 'string', got: only.idempotency_key === creates[0]?.args.p_idempotency_key ? 'same' : 'different' },
            { layer: 'database', name: 'the take\'s save obligation is completed and bound to that row', ok: ob?.phase === 'completed' && ob.bound === true && ob.abandoned === false, got: JSON.stringify(ob) },
            { layer: 'database', name: 'the take was billed (usage moved from before the take)', ok: JSON.stringify(usageAfter) !== JSON.stringify(usageBefore), got: JSON.stringify(usageAfter) === JSON.stringify(usageBefore) ? 'unchanged' : 'moved' },
        ],
    };
};

const record = (scenario: string, checks: Check[], expected: 'PASS' | 'FAIL' = 'PASS') => {
    for (const c of checks) row(scenario, c.layer, c.name, expected === 'PASS' ? 'true' : String(c.ok), String(c.ok));
};

const goodbye = async (v: Visit) => {
    v.admission.stop();
    v.lease.__resetTakeLeaseForTests();
    await act(async () => { await settle(10); });
};

const SCENARIOS = [
    { key: 'S1', name: 'download still in flight when the person returns', heldDownload: true, landsWhileAway: false },
    { key: 'S2', name: 'download lands after the person left', heldDownload: true, landsWhileAway: true },
    { key: 'S3', name: 'download never lands on the first visit', heldDownload: false, landsWhileAway: false },
] as const;

describe('J5.a local-stack receipt: a cold Start left mid-download saves nothing; the next deliberate take saves exactly once', () => {
    /** S1, after the save: the client's own after-release retry and the completion replay leave one row, billed once; then K2. */
    const replaysAndK2 = async (x: { v: Visit; createArgs: Record<string, unknown>; completeArgs: Record<string, unknown>; rowId: string; usageAfter: Record<string, unknown> }) => {
        const { v, createArgs, completeArgs, rowId, usageAfter } = x;
        pg.phase = 'replay';
        // R2: once the take's lease is released, lib/storage sends the same create without lease_id (currentTakeLeaseId() is null).
        const { lease_id: _dropped, ...withoutLease } = createArgs.p_session_data as Record<string, unknown>;
        const r2Args = { ...createArgs, p_session_data: withoutLease };
        const header = async (n: string) => (await headerFor(v.ai, n)).header;
        const r2 = await rpcAs(v.who, 'create_session_and_update_usage', r2Args, await header('create_session_and_update_usage'));
        const r2d = (r2.data ?? {}) as { new_session?: { id?: string }; is_duplicate?: boolean };
        row('S1', 'database', 'R2 the take\'s create replayed after release (no lease, same key) answers the same row', 'true',
            String(r2d.is_duplicate === true && r2d.new_session?.id === rowId));
        const r3 = await rpcAs(v.who, 'complete_session_v2', completeArgs, await header('complete_session_v2'));
        const rowsNow = sessionRows(v.who.uid);
        row('S1', 'database', 'R3 the completion replayed: still exactly one row, completed', 'true', String(rowsNow.length === 1 && rowsNow[0].status === 'completed'));
        const usageNow = usage(v.who.uid);
        row('S1', 'database', 'R2 and R3 billed nothing more (usage unchanged since the take)', 'true', String(JSON.stringify(usageNow) === JSON.stringify(usageAfter)));
        (report.S1 as Record<string, unknown>).replays = {
            r2: { duplicate: r2d.is_duplicate === true, sameRow: r2d.new_session?.id === rowId, error: r2.error ? (r2.error as { code?: string }).code : null },
            r3: { error: r3.error ? (r3.error as { code?: string }).code : null, answerKeys: r3.data && typeof r3.data === 'object' ? Object.keys(r3.data as object).sort() : null },
            usageUnchanged: JSON.stringify(usageNow) === JSON.stringify(usageAfter),
        };

        // ---- K2 (double save): the server's replay guard is removed, then the same after-release retry is replayed.
        const identity = () => admin<string>(`(SELECT md5(pg_get_functiondef(p.oid)) || ':' || coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = '${CREATE}'::regprocedure)`);
        const keyConstraint = () => admin<Array<{ name: string; def: string }>>(`(SELECT coalesce(jsonb_agg(jsonb_build_object('name', conname, 'def', pg_get_constraintdef(oid)) ORDER BY conname), '[]'::jsonb) FROM pg_constraint WHERE conrelid = 'public.sessions'::regclass AND contype = 'u' AND pg_get_constraintdef(oid) = 'UNIQUE (idempotency_key)')`);
        const productCreate = identity();
        const productKey = keyConstraint();
        if (productKey.length !== 1) throw new Error('the sessions idempotency key is not unique by exactly one constraint');
        const def = admin<string>(`pg_get_functiondef('${CREATE}'::regprocedure)`);
        if (def.split(KEY_LOOKUP).length !== 2) throw new Error('control anchor is not unique');
        // The content-free retention contract pins this function's definition (transcript_retention_function_pins); a
        // completion refuses with 55000 while the definition differs from its pin. A real migration that changed the
        // function re-pins it (as 20261205160000 does), so the control re-pins too; K2b records what happens without that.
        const PIN = `SELECT definition_md5 FROM public.transcript_retention_function_pins WHERE signature = '${CREATE}'`;
        const pinOf = () => admin<string | null>(`(${PIN})`);
        const productPin = pinOf();
        if (productPin !== identity().split(':')[0]) throw new Error('the product function is not at its retention pin');
        const install = (repin: boolean) => psql([
            `ALTER TABLE public.sessions DROP CONSTRAINT ${productKey[0].name};`,
            `${def.replace(KEY_LOOKUP, 'WHERE false AND idempotency_key = p_idempotency_key AND user_id = auth.uid();')};`,
            ...(repin ? [`UPDATE public.transcript_retention_function_pins SET definition_md5 = md5(pg_get_functiondef('${CREATE}'::regprocedure)) WHERE signature = '${CREATE}';`] : []),
        ].join('\n'));
        const restore = () => psql(['SET session_replication_role = replica;',
            // Harness only (F3): the control's extra row is removed with triggers off before the constraint is put back.
            `DELETE FROM public.sessions WHERE user_id = ${uuid(v.who.uid)} AND id <> ${uuid(rowId)};`,
            'SET session_replication_role = DEFAULT;',
            `${def};`,
            `UPDATE public.transcript_retention_function_pins SET definition_md5 = '${productPin}' WHERE signature = '${CREATE}';`,
            `ALTER TABLE public.sessions ADD CONSTRAINT ${productKey[0].name} ${productKey[0].def};`].join('\n'));
        const replayRetry = async () => {
            const again = await rpcAs(v.who, 'create_session_and_update_usage', r2Args, await header('create_session_and_update_usage'));
            const d = (again.data ?? {}) as { new_session?: { id?: string }; is_duplicate?: boolean; error?: string };
            const after = sessionRows(v.who.uid);
            const e = again.error as { code?: string; message?: string } | null;
            return { answer: d.new_session ? (d.is_duplicate ? (d.new_session.id === rowId ? 'same row' : 'another row') : 'new row') : (d.error ?? (e ? `${String(e.code)} ${String(e.message ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').slice(0, 160)}` : 'no row')),
                rowsForAccount: after.length, rowsWithTheTakesKey: after.filter((r) => r.idempotency_key === createArgs.p_idempotency_key).length };
        };
        const restoredExactly = () => identity() === productCreate && JSON.stringify(keyConstraint()) === JSON.stringify(productKey) && pinOf() === productPin;

        // K2a (observation): the key guard alone removed, the retry arriving within 90 s of the save.
        pg.phase = 'control K2a';
        install(true);
        const changedA = identity() !== productCreate && keyConstraint().length === 0;
        let k2a: Record<string, unknown> = {};
        try { k2a = await replayRetry(); } finally { restore(); }
        const restoredA = restoredExactly();

        // F5: the take's save moves 120 s into the past (harness only, triggers off), past the server's 90 s hold on a
        // lease-less create after a completed take that has no Progress evaluation yet.
        psql(['SET session_replication_role = replica;',
            `UPDATE public.sessions SET created_at = created_at - interval '120 seconds', updated_at = updated_at - interval '120 seconds' WHERE id = ${uuid(rowId)};`,
            'SET session_replication_role = DEFAULT;'].join('\n'));
        pg.phase = 'replay';
        const late = await replayRetry();
        row('S1', 'database', 'R2 again after the 90 s hold: the retry still answers the same row, no second row', 'true', String(late.answer === 'same row' && late.rowsForAccount === 1));

        // K2b (observation): the same change without the re-pin, after the 90 s hold.
        pg.phase = 'control K2b';
        install(false);
        const changedB = identity() !== productCreate && keyConstraint().length === 0 && pinOf() === productPin;
        let k2b: Record<string, unknown> = {};
        try { k2b = await replayRetry(); } finally { restore(); }
        const restoredB = restoredExactly();

        // K2 (control): the key guard removed and re-pinned, the same retry after the 90 s hold.
        pg.phase = 'control K2';
        install(true);
        const changed = identity() !== productCreate && keyConstraint().length === 0 && pinOf() !== productPin;
        let k2: Record<string, unknown> = {};
        try {
            k2 = await replayRetry();
            row('K2', 'database', 'control: with the key guard removed, "exactly one session row" for the account', 'false', String(k2.rowsForAccount === 1));
        } finally { restore(); }
        const restored = restoredExactly();
        row('K2', 'database', 'control: the function and the key constraint were changed for each control and restored exactly', 'true', String(changedA && restoredA && changedB && restoredB && changed && restored));
        report.K2 = {
            what: 'create_session_and_update_usage without its idempotency-key lookup, and sessions without UNIQUE (idempotency_key); the client\'s after-release retry of the take\'s create (same key, no lease) replayed',
            expected: 'FAIL',
            k2aWithin90s: { observation: 'a second server guard refuses a lease-less create for 90 s after a completed take with no Progress evaluation', ...k2a },
            k2bAfterHoldWithoutRepin: { observation: 'the changed function left off its retention pin', ...k2b },
            productAfterHold: late,
            k2AfterHold: k2,
            restoredExactly: restoredA && restoredB && restored,
        };
        await goodbye(v);
    };

    for (const s of SCENARIOS) {
        it(`${s.key}: ${s.name}`, async () => {
            const v = await arrive(s.key.toLowerCase());
            const { first, finishDownload, warmed, preparing, pendingControl } = await pressColdStart(v, { heldDownload: s.heldDownload });
            row(s.key, 'client code', 'the page warmed itself into the cold download control', 'true', String(warmed));
            row(s.key, 'client code', 'the press started the Start: one lease acquired and preparation running', 'true', String(preparing));
            row(s.key, 'client code', 'precondition: the Start is waiting on the download (Starting…)', 'true', String(pendingControl.includes('"Starting…"')));
            const startLease = acquiredLeases()[0];
            await leave(v, first, finishDownload, s.landsWhileAway, 2_100);
            record(s.key, leaveChecks(v, startLease));
            const usageBefore = usage(v.who.uid);

            let duringTake: (() => Promise<void>) | undefined;
            let r1: Record<string, unknown> | null = null;
            if (s.key === 'S1') {
                // R1 (replay during the take): the placeholder create's answer is lost and the same request is sent again.
                duringTake = async () => {
                    const c = callsOf('create_session_and_update_usage', 'return')[0];
                    const again = await rpcAs(v.who, 'create_session_and_update_usage', c.args, (await headerFor(v.ai, 'create_session_and_update_usage')).header);
                    const d = (again.data ?? {}) as { new_session?: { id?: string }; is_duplicate?: boolean };
                    const firstId = (answered(c)?.new_session as { id?: string } | undefined)?.id;
                    r1 = { duplicate: d.is_duplicate === true, sameRow: d.new_session?.id === firstId && typeof firstId === 'string', rows: sessionRows(v.who.uid).length, error: again.error ? (again.error as { code?: string }).code : null };
                };
            }
            const take = await recordAndSave(v, finishDownload, duringTake);
            const { checks, usageAfter } = takeChecks(v, startLease, take, usageBefore);
            record(s.key, checks);
            if (s.key === 'S1') {
                const x = r1 as Record<string, unknown> | null;
                row('S1', 'database', 'R1 the take\'s own create replayed during the take answers the same row, no second row', 'true',
                    String(x !== null && x.duplicate === true && x.sameRow === true && x.rows === 1));
            }
            report[s.key] = {
                name: s.name,
                callsDuringFirstVisit: pg.calls.filter((c) => c.phase === 'first visit').map((c) => c.name),
                callsWhileAway: pg.calls.filter((c) => c.phase === 'away').map((c) => c.name),
                callsOnReturn: pg.calls.filter((c) => c.phase === 'return').map((c) => c.name),
                refusedCalls: pg.calls.map((c) => {
                    const e = (c.answer?.error ?? null) as { code?: string; message?: string } | null;
                    const d = (c.answer?.data && typeof c.answer.data === 'object' ? (c.answer.data as { error?: unknown }).error : null) ?? null;
                    if (!e && !d) return null;
                    return `${c.phase}: ${c.name} ${e ? `${String(e.code)} ${String(e.message ?? '')}` : `answered error ${String(d)}`}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').slice(0, 200);
                }).filter(Boolean),
                tableReadsAnsweredEmpty: [...new Set(pg.reads)],
                edgeFunctionsAnsweredInert: [...new Set(pg.invokes)],
                abandonAnswer: (answered(callsOf('abandon_recording_start_v1', 'away')[0]) ?? null) && { abandoned: answered(callsOf('abandon_recording_start_v1', 'away')[0])?.abandoned ?? null },
                r1,
            };
            if (s.key === 'S1') {
                const c = callsOf('create_session_and_update_usage', 'return')[0];
                const done = callsOf('complete_session_v2', 'return')[0];
                await replaysAndK2({ v, createArgs: c.args, completeArgs: done.args, rowId: String(sessionRows(v.who.uid)[0]?.id), usageAfter });
            } else await goodbye(v);
        }, 240_000);
    }

    it('K1 (stray save): with the leave\'s retirement removed, the held Start resumes while the person is away', async () => {
        const v = await arrive('k1');
        const { first, finishDownload, preparing } = await pressColdStart(v, { heldDownload: true });
        row('K1', 'client code', 'control precondition: the Start is preparing on its lease', 'true', String(preparing));
        const startLease = acquiredLeases()[0];
        // The control: leaving no longer retires the Start (no intent retirement, no engine destroy, lease kept).
        const spy = vi.spyOn(v.controller, 'retireEngineForUnmount').mockResolvedValue('unconfirmed');
        pg.phase = 'away';
        await act(async () => { first.unmount(); await settle(30); });
        finishDownload();
        await waitUntil(() => callsOf('create_session_and_update_usage', 'away').some((c) => c.done), 15_000);
        await act(async () => { await sleep(2_100); });
        const checks = leaveChecks(v, startLease);
        row('K1', 'client code', 'control: the leave\'s promise ("nothing saved") holds', 'false', String(checks.every((c) => c.ok)));
        report.K1 = { what: 'retireEngineForUnmount answers "unconfirmed" and does nothing (no intent retirement, no engine destroy, lease kept)', expected: 'FAIL',
            retirementCalls: spy.mock.calls.length, callsWhileAway: pg.calls.filter((c) => c.phase === 'away').map((c) => c.name),
            failed: checks.filter((c) => !c.ok).map((c) => `${c.layer}: ${c.name} (got ${c.got})`) };
        spy.mockRestore();
        // Stop the control's stray recording without saving anything more: a hard reset of the runtime and the lease module.
        pg.phase = 'control cleanup';
        v.controller.reset('manual');
        await goodbye(v);
    }, 240_000);

    it('writes the receipt; every product row reads as it must and every control fails', () => {
        if (!OUT) throw new Error('set J5A_RECEIPT_DIR to the folder the receipt is written to');
        const status = git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean);
        const foreign = status.filter((l) => !GENERATOR.some((g) => l.endsWith(g)));
        const migrations = readdirSync(resolve(ROOT, DIR)).filter(isProductReplayMigration).sort();
        const build = {
            commit: git('rev-parse', 'HEAD'),
            tree: git('rev-parse', 'HEAD^{tree}'),
            originMainAtRun: git('rev-parse', 'origin/main'),
            headIsOriginMain: git('rev-parse', 'HEAD') === git('rev-parse', 'origin/main'),
            cleanExceptGenerator: foreign.length === 0,
            migrationChain: { count: migrations.length, sha256: createHash('sha256').update(migrations.map((m) => `${m} ${sha256(`${DIR}/${m}`)}`).join('\n')).digest('hex'), last: migrations[migrations.length - 1] },
            boundFiles: Object.fromEntries(BOUND.map((f) => [f, sha256(f)])),
        };
        const receipt = {
            kind: 'J5.a LOCAL-STACK receipt (not hosted proof)',
            check: 'leaving during a cold Start saves nothing; the next deliberate take saves exactly once',
            distinctFromHosted: 'Local-stack evidence only: the session page\'s client code in jsdom against an owned disposable PostgreSQL cluster replaying the product migration chain. No hosted database, deployed build, browser, microphone, model, Auth server, provider or production account was used or touched. It changes no hosted nightly row and is not a hosted run.',
            build,
            generator: Object.fromEntries(GENERATOR.map((f) => [f, sha256(f)])),
            engine: { kind: 'native PostgreSQL, disposable cluster created for this run and removed after', version: engineVersion, clusterRemoved: removed || 'at teardown' },
            layers: {
                clientCode: 'useSessionLifecycle (Start, Stop, unmount retirement), MicCard, SpeechRuntimeController, TranscriptionService, lib/storage, recordingLease (real), appInstance ownAppInstance and appInstanceFetch (real) in jsdom',
                clientToDatabase: 'every supabase.rpc the client code made, run as the signed-in person with the app-instance header the real fetch wrapper would attach; counted per phase',
                database: 'session rows, the account recording lease, the #1643 save obligations and Start abandonments, usage columns, read from the database itself',
                browser: 'none observed',
            },
            notObserved: [
                'a real browser: the live spec tests/live/rwt-pending-start-navigation.live.spec.ts (AHT-04) was not run here (no Chromium in this session)',
                'the microphone: getUserMedia and live tracks (the live row "leaving pending Start releases microphone"); here the engine is a fake at the registry seam',
                'the real model download (Whisper or transformers.js) and data-model-status in a page; here the download is held or landed by the test',
                'route navigation and the App route-exit effect: leaving is the session page unmounting',
                'Auth itself (sign-in, token refresh): an auth.users and auth.sessions row and the request claims stand in',
                'supabase.from() table reads (answered empty) and Edge functions (answered inert); both are listed per scenario',
                'PostgREST and HTTP: each rpc runs as a SQL call with PostgREST-style named arguments and the same claims and header',
            ],
            fixtures: {
                F1: 'the engine is AHT-04\'s ControlledEngine: the first init on the cold machine discovers the miss, the held gate is the download',
                F2: 'G5 five-second minimum: the take\'s live clock is moved 6 s back before Stop, as AHT-04 does',
                F3: 'K2 restore removes the control\'s extra row under session_replication_role=replica before putting the constraint back (harness only)',
                F4: 'ids never leave the run: the receipt carries counts, names and same/different answers only',
                F5: 'S1 only, before R2 again and K2: the saved take\'s created_at and updated_at move 120 s back under session_replication_role=replica, past the server\'s 90 s hold (harness only)',
            },
            rows,
            firstFailingAssertion: firstFailures[0] ?? null,
            report,
            generatedAt: new Date().toISOString(),
        };
        const text = `${JSON.stringify(receipt, null, 2)}\n`;
        const leaks: string[] = [];
        const walk = (x: unknown, path: string) => {
            if (typeof x === 'string') {
                if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(x) || x.includes('@')) leaks.push(path);
            } else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, `${path}.${k}`);
        };
        walk(receipt, 'receipt');
        if (leaks.length) throw new Error(`the receipt would carry an id or an address at ${leaks.join(', ')}`);
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, 'receipt.json'), text);
        writeFileSync(join(OUT, 'receipt.json.sha256'), `${createHash('sha256').update(text).digest('hex')}  receipt.json\n`);

        expect(build.cleanExceptGenerator, `foreign changes in the worktree: ${foreign.join(', ')}`).toBe(true);
        expect([...new Set(rows.map((r) => r.scenario))].sort(), 'every scenario and control reported rows').toEqual(['K1', 'K2', 'S1', 'S2', 'S3']);
        for (const r of rows) expect(`${r.scenario} | ${r.layer} | ${r.name}: ${r.got}`).toBe(`${r.scenario} | ${r.layer} | ${r.name}: ${r.expected}`);
    });
});
