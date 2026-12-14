// @vitest-environment jsdom
// J5.b LOCAL-STACK RECEIPT: leaving the session page after recording has actually started saves THAT take exactly once,
// the return does not resume it, and the person's next take saves only itself. Sam (Dec 14, ledger): "Jay, next J5.b:
// leave after recording actually starts. Use the existing client/database harness to verify the abandoned-Start path isn't
// used for an in-progress take: Leave saves that exact take once, and coming back and starting a new take keeps the two
// separate. Label prompts and other browser-only behavior NOT RUN. No new PR or hosted run." and "Include the build SHA and
// a control that fails as expected."
//
// WHAT RUNS: the J5.a local-stack harness (tests/db/j5b-local-stack-receipt.realpg.ts), on a take that is RECORDING.
//   CLIENT CODE  the session page's own hook (useSessionLifecycle: Start/Stop, unmount retirement), MicCard wired as
//                SessionPage wires it, the controller (retireEngineForUnmount: a recording goes through the normal
//                stop-and-save), TranscriptionService, lib/storage's save and completion, the REAL account lease module
//                (recordingLease.ts) and the REAL page admission (appInstance.ts ownAppInstance and appInstanceFetch). jsdom.
//   DATABASE     an owned, disposable native PostgreSQL cluster (initdb for this run, removed after) with the product
//                migration chain replayed, one-instance enforcement turned ON by the operator switch and read back. Every
//                supabase.rpc the client code makes runs there as the signed-in person, with the app-instance header the
//                real fetch wrapper would attach.
//   FAKED        the engine at the registry seam (AHT-04's ControlledEngine), Auth (an auth.users and auth.sessions row),
//                the account hooks AHT-04 fakes, supabase.from() reads (answered empty) and Edge functions (answered inert),
//                except attest-session-engine, whose own steps run against the database (fixture F5).
//   BROWSER      nothing. The leave prompt (#1258), the microphone, route navigation and the recovery notice are NOT RUN:
//                leaving is the session page unmounting after the person has chosen Leave.
// CONTROLS that must FAIL: K1 (lost save) the leave's stop-and-save is skipped (the controller's stopRecording answers at
// once without stopping), so the take is cut, not saved; K2 (merged takes) the next take's create reaches the database
// carrying the left take's idempotency key, as a client that reused the left take's identity would send it.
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
type Call = { name: string; args: Record<string, unknown>; phase: string; answer?: Answer; done: boolean; rewritten?: boolean };
const pg = vi.hoisted(() => ({
    rpc: null as null | ((name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>),
    phase: 'setup',
    calls: [] as Array<{ name: string; args: Record<string, unknown>; phase: string; answer?: { data: unknown; error: unknown }; done: boolean; rewritten?: boolean }>,
    reads: [] as string[],
    invokes: [] as string[],
    /** J5.b fixture F5: the attest-session-engine Edge function's own steps, run against the disposable database. */
    invoke: null as null | ((name: string, opts: { body?: unknown; headers?: Record<string, string> }) => Promise<{ data: unknown; error: unknown }>),
    /** J5.b: holds one request at the client-to-database seam until the test lets it through (S2). */
    gate: null as null | ((name: string, args: Record<string, unknown>) => Promise<void> | null),
    /** J5.b control K2 only: changes a request's arguments at the client-to-database seam. */
    rewrite: null as null | ((name: string, args: Record<string, unknown>) => Record<string, unknown>),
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
        functions: { invoke: async (name: string, opts?: { body?: unknown; headers?: Record<string, string> }) => {
            const op = (opts?.body as { op?: unknown } | undefined)?.op;
            pg.invokes.push(`${name}${typeof op === 'string' ? ` ${op}` : name === 'attest-session-engine' ? ' attest' : ''}`);
            if (name === 'attest-session-engine' && pg.invoke) return pg.invoke(name, opts ?? {});
            return { data: { attributed: false }, error: null };
        } },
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
    public stopCalls = 0;
    async stop() { this.stopCalls += 1; }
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
const GENERATOR = ['tests/db/j5b-local-stack-receipt.realpg.ts', 'tests/db/j5b-local-stack-receipt.vitest.config.mjs'];
const BOUND = [
    'frontend/src/hooks/useSessionLifecycle.ts',
    'frontend/src/services/SpeechRuntimeController.ts',
    'frontend/src/services/recordingLease.ts',
    'frontend/src/services/recordingIntent.ts',
    'frontend/src/services/appInstance.ts',
    'frontend/src/lib/storage.ts',
    'frontend/src/lib/forensicAnchors.ts',
    'frontend/src/hooks/useUnresolvedRecovery.ts',
    'frontend/src/hooks/useClosedTabSettlement.ts',
    'frontend/src/components/session/MicCard.tsx',
    'frontend/src/services/progress/progressStartGate.ts',
    'frontend/src/services/progress/serverProgressObligations.ts',
    'backend/supabase/functions/attest-session-engine/index.ts',
    'frontend/src/services/__tests__/pendingColdStartReturn.aht04.test.ts',
    'tests/live/rwt-abandon-and-two-tabs.live.spec.ts',
    'tests/e2e/rwt-leave-recording-guard-1258.e2e.spec.ts',
    'tests/db/trial-read-access-current-chain.integration.test.ts',
    'tests/helpers/productReplayMigrations.mjs',
];
const MID_TAKE_MS = 8_000; // the hosted AHT-09 records this long before leaving (rwt-abandon-and-two-tabs.live.spec.ts)
const OUT = process.env.J5B_RECEIPT_DIR;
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
type FnInfo = { n: number; retset: boolean; void: boolean; arrays: string[] | null };
const fnInfo = new Map<string, FnInfo>();
/** PostgREST turns a JSON array into a PostgreSQL array for an array-typed parameter; this does the same. */
const pgArray = (v: unknown[]): string => lit(`{${v.map((e) => (e === null ? 'NULL'
    : `"${String(typeof e === 'object' ? JSON.stringify(e) : e).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)).join(',')}}`);
/** One supabase.rpc as PostgREST would run it for this person: named arguments, the database's own answer or error. */
const rpcAs = async (who: Person, name: string, a: Record<string, unknown>, header: string | null): Promise<Answer> => {
    if (!IDENT.test(name)) return { data: null, error: { code: 'PGRST202', message: 'not a function name' } };
    let info = fnInfo.get(name);
    if (!info) {
        info = admin<FnInfo>(`(SELECT jsonb_build_object('n', count(*), 'retset', coalesce(bool_or(proretset), false), 'void', coalesce(bool_or(prorettype = 'void'::regtype), false),
            'arrays', (SELECT jsonb_agg(DISTINCT a.argname) FROM pg_proc q CROSS JOIN LATERAL unnest(q.proargnames, coalesce(q.proallargtypes, q.proargtypes::oid[]), q.proargmodes) AS a(argname, argtype, argmode)
                       WHERE q.proname = ${lit(name)} AND q.pronamespace = 'public'::regnamespace AND coalesce(a.argmode, 'i') IN ('i', 'b', 'v')
                         AND (SELECT typcategory FROM pg_type WHERE oid = a.argtype) = 'A')) FROM pg_proc WHERE proname = ${lit(name)} AND pronamespace = 'public'::regnamespace)`);
        fnInfo.set(name, info);
    }
    if (info.n === 0) return { data: null, error: { code: 'PGRST202', message: `no function ${name}` } };
    const named = Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => {
        if (!IDENT.test(k)) throw new Error('not an argument name');
        return `${k} => ${Array.isArray(v) && info!.arrays?.includes(k) ? pgArray(v) : sqlArg(v)}`;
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

/** One call as the Edge function's service client makes it: the service role, named arguments, the database's answer. */
const serviceRpc = async (name: string, a: Record<string, string>): Promise<Answer> => {
    const named = Object.entries(a).map(([k, v]) => `${k} => ${v}`).join(', ');
    const { out, err, code } = await psqlAsync(`SET "request.jwt.claim.role" = 'service_role';\nSET ROLE service_role;\nSELECT 'R:' || coalesce(to_jsonb(public.${name}(${named}))::text, 'null');`);
    if (code === 0) return { data: result<unknown>(out), error: null };
    const m = /ERROR:\s+(?:[0-9A-Z]{5}:\s+)?([^\n]*)/.exec(err);
    return { data: null, error: { message: (m?.[1] ?? 'psql failed').trim() } };
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What supabase-js hands the caller for a non-2xx Edge answer: an error whose context carries the HTTP status. */
const edgeStatus = (status: number, body: Record<string, unknown>): Answer => (status >= 200 && status < 300
    ? { data: body, error: null }
    : { data: null, error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status }, body } });
/**
 * Fixture F5. backend/supabase/functions/attest-session-engine/index.ts, step for step, for the signed-in person: the op
 * dispatch, the same payload checks, the engine class from the request header only, ownership read through the person's
 * own row-level security, and the same four service-role database functions it calls. The Deno function itself, its
 * CORS guard and the JWT verification are NOT RUN: the caller is the signed-in person by construction.
 */
const attestEdgeAs = async (who: Person, opts: { body?: unknown; headers?: Record<string, string> }): Promise<Answer> => {
    const payload = (opts.body ?? {}) as { op?: unknown; sessionId?: unknown; recordingKey?: unknown; runtimeEvidence?: unknown; engineClass?: unknown; expectedModel?: unknown };
    const op = payload.op === 'register' ? 'register' : payload.op === 'bind' ? 'bind' : payload.op === 'resolve_unattributed' ? 'resolve_unattributed' : 'attest';
    const keyOk = (k: unknown): k is string => typeof k === 'string' && k.trim() !== '' && k.length <= 200;
    if (op === 'register') {
        if (!keyOk(payload.recordingKey)) return edgeStatus(400, { error: 'recordingKey must be a non-blank string' });
        if (payload.engineClass !== undefined) return edgeStatus(400, { error: 'engine type must come from the header' });
        const header = Object.entries(opts.headers ?? {}).find(([k]) => k.toLowerCase() === 'x-speaksharp-engine-type')?.[1] ?? null;
        if (header !== 'private' && header !== 'browser') return edgeStatus(400, { error: 'engine type header must be private or browser' });
        const model = typeof payload.expectedModel === 'string' ? lit(payload.expectedModel) : 'NULL';
        const r = await serviceRpc('issue_attribution_intent_v1', { p_user_id: uuid(who.uid), p_recording_key: lit(payload.recordingKey), p_engine_class: lit(header), p_expected_model: model });
        if (r.error || !r.data) return edgeStatus(422, { error: 'Registration rejected', registered: false });
        return edgeStatus(200, { registered: true });
    }
    const sessionId = payload.sessionId;
    if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) return edgeStatus(400, { error: 'sessionId must be a UUID' });
    const own = await psqlAsync(`${claims(who, null)}\n${R(`(SELECT id FROM public.sessions WHERE id = ${uuid(sessionId.toLowerCase())})`)}`);
    if (own.code !== 0) return edgeStatus(500, { error: 'Ownership check failed' });
    if (result<unknown>(own.out) === null) return edgeStatus(403, { error: 'Not your session' });
    if (op === 'bind') {
        if (!keyOk(payload.recordingKey)) return edgeStatus(400, { error: 'recordingKey must be a non-blank string' });
        const r = await serviceRpc('bind_attribution_intent_v1', { p_session_id: uuid(sessionId.toLowerCase()), p_recording_key: lit(payload.recordingKey) });
        if (r.error) return edgeStatus(422, { error: 'Bind rejected', bound: false });
        return edgeStatus(200, { bound: Boolean(r.data) });
    }
    if (op === 'resolve_unattributed') {
        const r = await serviceRpc('resolve_session_unattributed_v1', { p_session_id: uuid(sessionId.toLowerCase()), p_reason: lit('missing_runtime_evidence') });
        if (r.error) return edgeStatus(503, { error: 'Resolution deferred', attributed: false, resolved: false });
        return edgeStatus(200, { attributed: false, resolved: true });
    }
    const ev = payload.runtimeEvidence;
    if (ev === null || typeof ev !== 'object' || Array.isArray(ev)) return edgeStatus(400, { error: 'runtimeEvidence must be an object' });
    const r = await serviceRpc('attest_session_engine_v1', { p_session_id: uuid(sessionId.toLowerCase()), p_runtime_evidence: `${lit(JSON.stringify(ev))}::jsonb` });
    if (r.error) return edgeStatus(503, { error: 'Attestation deferred', attributed: false, resolved: false });
    if (r.data === 'unattributed') return edgeStatus(200, { attributed: false, resolved: true });
    return edgeStatus(200, { attributed: true, resolved: true, authority_version: r.data });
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
    root = mkdtempSync(join(process.env.J5B_PG_PARENT ?? tmpdir(), 'j5b-local-receipt-'));
    data = join(root, 'data');
    const socket = join(root, 'socket');
    mkdirSync(socket);
    if (process.getuid?.() === 0) {
        execFileSync('chown', ['-R', 'postgres:postgres', root]);
        chmodSync(root, 0o711);
    }
    env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
        PGHOST: socket, PGPORT: '5432', PGUSER: 'j5b_fixture_admin', PGDATABASE: 'postgres' } as NodeJS.ProcessEnv;
    args = ['-h', socket, '-p', '5432', '-U', 'j5b_fixture_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
    const [i0, i1] = server([bin.initdb, '-D', data, '-U', 'j5b_fixture_admin', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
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
    psql(`INSERT INTO auth.users(id,email) VALUES(${uuid(who.uid)},${lit(`j5b-rcpt-${tag}-${who.uid}@example.test`)});`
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
    pg.gate = null; pg.rewrite = null;
    pg.rpc = async (name, original) => {
        const a = pg.rewrite ? pg.rewrite(name, original) : original;
        const c: Call = { name, args: a, phase: pg.phase, done: false, rewritten: a !== original };
        pg.calls.push(c);
        const held = pg.gate?.(name, a);
        if (held) await held;
        const h = await headerFor(ai, name);
        c.answer = h.sent ? await rpcAs(who, name, a, h.header)
            : { data: null, error: { code: 'app_instance_unconfirmed', message: 'the client would not send this request' } };
        c.done = true;
        return c.answer;
    };
    pg.invoke = async (name, opts) => {
        const op = (opts.body as { op?: unknown } | undefined)?.op;
        const c: Call = { name: `edge:${name}:${typeof op === 'string' ? op : 'attest'}`, args: (opts.body ?? {}) as Record<string, unknown>, phase: pg.phase, done: false };
        pg.calls.push(c);
        c.answer = await attestEdgeAs(who, opts);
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

/** SessionPage's recorder as SessionPage wires it: the lifecycle hook, MicCard, and its recovery hook (useUnresolvedRecovery,
 *  which runs the J5.c closed-tab settlement on entry). Every recovery notice the page would show is kept. */
const mountSessionPage = async () => {
    const { useSessionLifecycle } = await import('@/hooks/useSessionLifecycle');
    const { useUnresolvedRecovery } = await import('@/hooks/useUnresolvedRecovery');
    const { MicCard } = await import('@/components/session/MicCard');
    const handler: { startStop: () => Promise<void>; notices: string[] } = { startStop: async () => undefined, notices: [] };
    const Page = () => {
        const lifecycle = useSessionLifecycle();
        const sessionSaved = useSessionStore((st) => st.sessionSaved);
        const recovery = useUnresolvedRecovery({ authUserId: account.user.id, isListening: lifecycle.isListening, sessionSaved,
            transcriptContent: String(lifecycle.transcriptContent ?? '') });
        if (recovery.recoveryDraft) handler.notices.push(`recovery draft ${recovery.recoveryDraft.recoveryState}`);
        if (recovery.closedTabSaved) handler.notices.push(`closed-tab take recovered x${recovery.closedTabSaved.count}`);
        handler.startStop = () => lifecycle.handleStartStop();
        const starting = useSessionStore((st) => st.startupWaitStartedAt !== null && !st.captureLive);
        return React.createElement(MicCard, {
            onStart: () => { void lifecycle.handleStartStop(); }, starting,
            privateModelStatus: lifecycle.privateModelStatus, disabled: lifecycle.isButtonDisabled,
        });
    };
    const view = render(React.createElement(Page));
    await act(async () => { await settle(30); });
    return Object.assign(view, { stop: async () => { await act(async () => { await handler.startStop(); await settle(30); }); },
        notices: () => [...new Set(handler.notices)] });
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
const sessionRows = (uid: string) => admin<Array<Record<string, unknown>>>(`(SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'status', status, 'lease_id', lease_id, 'idempotency_key', idempotency_key, 'has_words', coalesce(transcript ~ 'quarterly review', false), 'duration', duration, 'engine', engine, 'updated', updated_at::text, 'interrupted', interrupted_metrics IS NOT NULL, 'checkpoint', take_checkpoint IS NOT NULL) ORDER BY created_at), '[]'::jsonb) FROM public.sessions WHERE user_id = ${uuid(uid)})`) ?? [];
const leaseRows = (uid: string) => admin<number>(`(SELECT count(*)::int FROM public.active_recording_lease WHERE user_id = ${uuid(uid)})`);
const obligation = (uid: string, lease: string) => admin<{ phase: string | null; bound: boolean; abandoned: boolean }>(`(SELECT jsonb_build_object(
    'phase', (SELECT phase FROM public.account_save_obligations WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)}),
    'bound', (SELECT session_id IS NOT NULL FROM public.account_save_obligations WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)}),
    'abandoned', EXISTS (SELECT 1 FROM public.recording_start_abandonments WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)})))`);
const openObligations = (uid: string) => admin<number>(`(SELECT count(*)::int FROM public.account_save_obligations WHERE user_id = ${uuid(uid)} AND phase <> 'completed')`);
const usage = (uid: string) => admin<Record<string, unknown>>(`(SELECT jsonb_object_agg(k, v) FROM jsonb_each((SELECT to_jsonb(p) FROM public.user_profiles p WHERE id = ${uuid(uid)})) AS e(k, v) WHERE k LIKE '%usage%' AND k NOT LIKE '%date%' AND k NOT LIKE '%_at')`);



// ---- J5.b: one take, left while it records; the return; the next take
const leaseHeld = (uid: string, lease: string | null) => (lease === null ? 0 : admin<number>(`(SELECT count(*)::int FROM public.active_recording_lease WHERE user_id = ${uuid(uid)} AND lease_id = ${uuid(lease)})`));
type Take = { lease: string | null; key: string | null; rowId: string | null; created: string };
const createdOf = (c: Call | undefined) => {
    const d = answered(c);
    if (!c) return 'no create';
    if (d?.new_session) return d.is_duplicate === true ? 'duplicate' : 'new';
    const e = (c.answer?.error ?? null) as { code?: string } | null;
    return `refused ${String(e?.code ?? d?.error ?? 'without an answer')}`;
};
const takeOf = (c: Call | undefined, lease: string | null): Take => ({
    lease, key: c ? String(c.args.p_idempotency_key) : null,
    rowId: ((answered(c)?.new_session as { id?: string } | undefined)?.id) ?? null, created: createdOf(c),
});
const rowOf = (uid: string, id: string | null) => (id ? sessionRows(uid).find((r) => r.id === id) : undefined) ?? null;
const completionsOf = (rowId: string | null) => callsOf('complete_session_v2').filter((c) => rowId !== null && c.args.p_session_id === rowId);
const releasesOf = (lease: string | null) => callsOf('release_recording_lease').filter((c) => lease !== null && c.args.p_lease_id === lease);
const leftSaved = (t: Take) => completionsOf(t.rowId).some((c) => c.done);
const leftReleased = (t: Take) => releasesOf(t.lease).some((c) => c.done);
const sttStatus = () => (useSessionStore.getState() as unknown as { sttStatus?: { message?: string } }).sttStatus?.message ?? null;
const persistedIdNow = () => document.documentElement.getAttribute('data-session-persisted-id');
const SNAP = ['status', 'duration', 'updated', 'lease_id', 'idempotency_key', 'has_words', 'interrupted', 'checkpoint'] as const;
const snapOf = (r: Record<string, unknown> | null) => (r ? JSON.stringify(SNAP.map((k) => r[k])) : 'no row');

/** The first visit: the person presses Start and the take records (engine started, its row created), for MID_TAKE_MS. */
const startTake = async (v: Visit, cold: boolean) => {
    v.engine.modelCached = !cold;
    const first = await mountSessionPage();
    const offered = cold ? 'mic-download' : 'mic-start';
    const warmed = await waitUntil(() => primary(first)?.dataset.testid === offered, 10_000);
    const control = controlOf(first);
    await press(first);
    const recording = await waitUntil(() => v.controller.getState() === 'RECORDING'
        && callsOf('create_session_and_update_usage', 'first visit').some((c) => c.done), 30_000);
    const take = takeOf(callsOf('create_session_and_update_usage', 'first visit')[0], acquiredLeases()[0] ?? null);
    await act(async () => { await sleep(MID_TAKE_MS); });
    const before = rowOf(v.who.uid, take.rowId);
    return {
        first, warmed, control, recording, take,
        stillRecording: v.controller.getState() === 'RECORDING' && v.engine.startCalls === 1 && v.engine.stopCalls === 0,
        rowBeforeLeave: before ? String(before.status) : 'no row',
    };
};

/** Leaving: the person answered Leave (NOT RUN here: the prompt is the browser's) and the session page unmounts. */
const leaveTake = async (first: View) => {
    pg.phase = 'away';
    await act(async () => { first.unmount(); await settle(30); });
};

type Check = { layer: Layer; name: string; ok: boolean; got: string };
/** What the client and the database show the moment the left take has settled (saved and its lease released). */
const settledLeave = (v: Visit, t: Take) => ({
    stops: v.engine.stopCalls, terminates: v.engine.terminateCalls, state: v.controller.getState(),
    persistedId: persistedIdNow(), rowsOnAccount: sessionRows(v.who.uid).length, leasesOnAccount: leaseRows(v.who.uid),
    openOnAccount: openObligations(v.who.uid), snapshot: snapOf(rowOf(v.who.uid, t.rowId)),
});
type Settled = ReturnType<typeof settledLeave>;

/** The leave's promise ("Leave is Stop and save"), read from the client, the requests it sent and the database. */
const leaveChecks = (v: Visit, t: Take, at: Settled, usage: { beforeTake: Record<string, unknown>; afterLeave: Record<string, unknown> }, aloneOnAccount: boolean): Check[] => {
    const all = sessionRows(v.who.uid);
    const left = rowOf(v.who.uid, t.rowId) ?? {};
    const withKey = all.filter((r) => r.idempotency_key === t.key).length;
    const creates = callsOf('create_session_and_update_usage').filter((c) => c.args.p_idempotency_key === t.key);
    const completes = completionsOf(t.rowId);
    const releases = releasesOf(t.lease);
    const releaseAt = releases[0] ? pg.calls.indexOf(releases[0]) : -1;
    const completeAt = completes[0] ? pg.calls.indexOf(completes[0]) : -1;
    const releaseOk = releases.length === 1 && releases[0].done && !releases[0].answer?.error;
    const beatsAfter = releaseAt < 0 ? 0 : pg.calls.slice(releaseAt + 1).filter((c) => c.name === 'heartbeat_recording_lease' && c.args.p_lease_id === t.lease).length;
    const awayStarts = pg.calls.filter((c) => c.phase === 'away' && ['create_session_and_update_usage', 'acquire_recording_lease'].includes(c.name)).length;
    const ob = t.lease ? obligation(v.who.uid, t.lease) : null;
    const abandonsLeft = callsOf('abandon_recording_start_v1').filter((c) => t.lease !== null && c.args.p_lease_id === t.lease).length;
    const abandonsAway = callsOf('abandon_recording_start_v1', 'away').length;
    const checks: Check[] = [
        { layer: 'client code', name: 'precondition: the take was created as a new row on its own lease', ok: t.created === 'new' && t.lease !== null && t.rowId !== null, got: `${t.created}, lease ${t.lease ? 'held' : 'none'}` },
        { layer: 'client code', name: 'leaving stopped the take through the normal Stop (one engine stop) and left the runtime at rest', ok: at.stops === 1 && !['RECORDING', 'STOPPING', 'INITIATING', 'ENGINE_INITIALIZING'].includes(at.state), got: `${at.stops} stop, ${at.terminates} terminate, ${at.state}` },
        { layer: 'client to database', name: 'the left take sent exactly one create (before leaving) and exactly one completion', ok: creates.length === 1 && creates[0].phase === 'first visit' && completes.length === 1, got: `${creates.length} create, ${completes.length} completion` },
        { layer: 'client to database', name: 'the leave never used the abandoned-Start path (no abandon_recording_start_v1 for the left take\'s lease, none while away)', ok: abandonsLeft === 0 && abandonsAway === 0, got: `${abandonsLeft} for the left lease, ${abandonsAway} while away` },
        { layer: 'client to database', name: 'the leave released the take\'s lease once, after its completion', ok: releaseOk && completeAt >= 0 && releaseAt > completeAt, got: `${releases.length} release${releaseOk ? ' answered' : ''}, ${releaseAt > completeAt && completeAt >= 0 ? 'after' : 'not after'} the completion` },
        { layer: 'client to database', name: 'nothing was started while away, and no heartbeat followed the release', ok: awayStarts === 0 && beatsAfter === 0, got: `${awayStarts} start request, ${beatsAfter} heartbeat` },
        { layer: 'database', name: 'exactly one row carries the left take\'s key, and it is the row its create made', ok: withKey === 1 && left.id === t.rowId && t.rowId !== null, got: `${withKey} row, ${left.id === t.rowId ? 'same' : 'different'}` },
        { layer: 'database', name: 'the left row is completed with the take\'s words', ok: left.status === 'completed' && left.has_words === true, got: `${String(left.status)}, words ${String(left.has_words)}` },
        { layer: 'database', name: 'the left row keeps the time recorded before leaving', ok: Number(left.duration) >= (MID_TAKE_MS / 1000) - 0.5, got: `${String(left.duration)} s` },
        { layer: 'database', name: 'the left row carries its own lease and the key the client sent', ok: left.lease_id === t.lease && left.idempotency_key === t.key, got: `${left.lease_id === t.lease ? 'own lease' : 'other lease'}, ${left.idempotency_key === t.key ? 'same key' : 'other key'}` },
        { layer: 'database', name: 'the left row was saved by the leave, not recovered as interrupted (no interrupted metrics, no checkpoint left)', ok: left.interrupted === false && left.checkpoint === false, got: `interrupted ${String(left.interrupted)}, checkpoint ${String(left.checkpoint)}` },
        { layer: 'database', name: 'the left take\'s save obligation is completed and bound to that row, never abandoned', ok: ob?.phase === 'completed' && ob.bound === true && ob.abandoned === false, got: JSON.stringify(ob) },
        { layer: 'database', name: 'the left take\'s lease is no longer held', ok: leaseHeld(v.who.uid, t.lease) === 0, got: String(leaseHeld(v.who.uid, t.lease)) },
        { layer: 'database', name: 'the left take was billed (usage moved from before it)', ok: JSON.stringify(usage.afterLeave) !== JSON.stringify(usage.beforeTake), got: JSON.stringify(usage.afterLeave) === JSON.stringify(usage.beforeTake) ? 'unchanged' : 'moved' },
    ];
    if (aloneOnAccount) {
        checks.push({ layer: 'database', name: 'after the leave the account holds exactly one row, no lease and no open save obligation', ok: at.rowsOnAccount === 1 && at.leasesOnAccount === 0 && at.openOnAccount === 0, got: `${at.rowsOnAccount} row, ${at.leasesOnAccount} lease, ${at.openOnAccount} open` });
        checks.push({ layer: 'client code', name: 'the leave\'s save reported the left row (data-session-persisted-id)', ok: at.persistedId === t.rowId && t.rowId !== null, got: at.persistedId === t.rowId ? 'same' : (at.persistedId ? 'different' : 'not set') });
    }
    return checks;
};

type Returned = Awaited<ReturnType<typeof returnAndRecord>>;
/** Back on the session page: what it shows, then the next take (pressed once; once more only after the page said why and
 *  the left take settled, as the hosted row allows), recorded briefly and saved by the page's own Stop. */
const returnAndRecord = async (v: Visit, left: Take, onLeftSettled: () => void, whileLeftSaving?: { release: () => void }) => {
    pg.phase = 'return';
    const startsBefore = v.engine.startCalls;
    const back = await mountSessionPage();
    await act(async () => { await sleep(whileLeftSaving ? 1_000 : 2_000); });
    const atReturn = {
        state: v.controller.getState(), startCalls: v.engine.startCalls - startsBefore,
        createsBeforePress: callsOf('create_session_and_update_usage', 'return').length, control: controlOf(back),
        leftStillSaving: !leftSaved(left), status: sttStatus(),
    };
    const usageBeforeNext = usage(v.who.uid);
    const leasesBefore = acquiredLeases().length;
    const recordingNow = () => v.controller.getState() === 'RECORDING' && callsOf('create_session_and_update_usage', 'return').some((c) => c.done);
    let firstPress: 'recorded' | 'not recorded' | 'control disabled' = 'control disabled';
    if (primary(back)?.disabled === false) {
        await press(back);
        firstPress = await waitUntil(recordingNow, whileLeftSaving ? 2_500 : 20_000) ? 'recorded' : 'not recorded';
    }
    const afterFirstPress = { control: controlOf(back), status: sttStatus() };
    if (whileLeftSaving) {
        whileLeftSaving.release();
        await waitUntil(() => leftSaved(left) && leftReleased(left), 15_000);
        await act(async () => { await settle(30); });
        onLeftSettled();
    }
    let saidWhy: string | null = null;
    let boundedPress: 'recorded' | 'not recorded' | null = null;
    if (firstPress !== 'recorded') {
        saidWhy = afterFirstPress.status;
        if (primary(back)?.disabled === false) {
            await press(back);
            boundedPress = await waitUntil(recordingNow, 20_000) ? 'recorded' : 'not recorded';
        } else boundedPress = 'not recorded';
    }
    const recording = firstPress === 'recorded' || boundedPress === 'recorded';
    const lease = acquiredLeases()[leasesBefore] ?? null;
    const nextCreate = callsOf('create_session_and_update_usage', 'return').find((c) => c.done && answered(c)?.new_session);
    const next = takeOf(nextCreate ?? callsOf('create_session_and_update_usage', 'return')[0], lease);
    if (recording) {
        await act(async () => { await sleep(1_000); });
        // F2 (G5, #1861): a take under the five-second minimum is discarded at the page's Stop; its live clock moves past it.
        const liveStart = useSessionStore.getState().startTime;
        if (typeof liveStart === 'number') useSessionStore.getState().setStartTime(liveStart - 6_000);
        await back.stop();
    }
    const saved = recording && await waitUntil(() => v.controller.getState() === 'READY' && completionsOf(next.rowId).some((c) => c.done)
        && persistedIdNow() !== null, 20_000);
    const persistedId = persistedIdNow();
    const notices = back.notices();
    back.unmount();
    await act(async () => { await settle(10); });
    return { atReturn, afterFirstPress, firstPress, saidWhy, boundedPress, recording, saved, next, persistedId, notices, usageBeforeNext };
};

const returnChecks = (v: Visit, left: Take, leftAtSettle: string, r: Returned, strictFirstPress: boolean): Check[] => {
    const all = sessionRows(v.who.uid);
    const leftNow = rowOf(v.who.uid, left.rowId);
    const nextRow = rowOf(v.who.uid, r.next.rowId) ?? {};
    const nextCreates = callsOf('create_session_and_update_usage', 'return');
    const nextCompletes = completionsOf(r.next.rowId);
    const obLeft = left.lease ? obligation(v.who.uid, left.lease) : null;
    const obNext = r.next.lease ? obligation(v.who.uid, r.next.lease) : null;
    const usageNow = usage(v.who.uid);
    const engines = callsOf('create_session_and_update_usage').filter((c) => c.done && answered(c)?.new_session).map((c) => String(c.args.p_engine_type));
    const cloudInvokes = pg.invokes.filter((n) => /cloud|assembly|deepgram|stt-token|transcri/i.test(n));
    // No press may be lost: either the first press records, or Start is not offered while the left take still saves, or a
    // refused press says why; and then the first press after the left take settles records.
    const truthful = r.firstPress === 'recorded'
        || (r.firstPress === 'control disabled' && r.boundedPress === 'recorded')
        || (r.firstPress === 'not recorded' && r.saidWhy !== null && r.saidWhy !== '' && r.boundedPress === 'recorded');
    return [
        { layer: 'client code', name: 'the return did not resume the left take (not recording, no engine start, no create before the press)', ok: r.atReturn.state !== 'RECORDING' && r.atReturn.startCalls === 0 && r.atReturn.createsBeforePress === 0, got: `${r.atReturn.state}, ${r.atReturn.startCalls} start, ${r.atReturn.createsBeforePress} create` },
        { layer: 'client code', name: 'the returned page never showed a recovery notice for the saved take (no recovery draft, no closed-tab recovery)', ok: r.notices.length === 0, got: r.notices.length ? r.notices.join('; ') : 'none' },
        strictFirstPress
            ? { layer: 'client code', name: 'return Start is truthful: the first press records (the left take had already saved and released)', ok: r.firstPress === 'recorded', got: `${r.firstPress}; ${r.atReturn.control}` }
            : { layer: 'client code', name: 'return Start is truthful: the first press records; or, while the left take still saves, Start is not offered (disabled) or a refused press says why, and one press after the left take settles records', ok: truthful,
                got: `${r.firstPress}${r.firstPress === 'not recorded' && r.saidWhy !== null ? `, said "${r.saidWhy}"` : ''}${r.firstPress === 'control disabled' ? ` (status line "${String(r.afterFirstPress.status)}")` : ''}${r.boundedPress ? `, then ${r.boundedPress}` : ''}` },
        { layer: 'client to database', name: 'the next take made exactly one row-creating create, under a key of its own, and one completion', ok: nextCreates.filter((c) => answered(c)?.new_session).length === 1 && r.next.key !== null && r.next.key !== left.key && nextCompletes.length === 1, got: `${nextCreates.length} create sent (${nextCreates.filter((c) => answered(c)?.new_session).length} answered a row; ${r.next.key === left.key ? 'left take\'s key' : 'own key'}), ${nextCompletes.length} completion` },
        { layer: 'database', name: 'the next take\'s create made a new row, not a replay of the left take', ok: r.next.created === 'new' && r.next.rowId !== null && r.next.rowId !== left.rowId, got: `${r.next.created}, ${r.next.rowId === left.rowId ? 'the left row' : 'another row'}` },
        { layer: 'database', name: 'exactly two session rows exist: the left take and the next take', ok: all.length === 2 && leftNow !== null && r.next.rowId !== null && all.some((x) => x.id === r.next.rowId), got: String(all.length) },
        { layer: 'database', name: 'the left row is unchanged by the return and the next take', ok: leftAtSettle !== 'no row' && snapOf(leftNow) === leftAtSettle, got: snapOf(leftNow) === leftAtSettle ? 'unchanged' : 'changed' },
        { layer: 'database', name: 'the next row is the take the page reported saved (row id equals data-session-persisted-id)', ok: r.saved === true && r.persistedId !== null && r.persistedId === r.next.rowId, got: r.persistedId === null ? 'no persisted id' : (r.persistedId === r.next.rowId ? 'same' : (r.persistedId === left.rowId ? 'the left row' : 'different')) },
        { layer: 'database', name: 'the next row is completed with its own words, its own lease and its own key', ok: nextRow.status === 'completed' && nextRow.has_words === true && r.next.lease !== null && nextRow.lease_id === r.next.lease && r.next.lease !== left.lease && nextRow.idempotency_key === r.next.key, got: `${String(nextRow.status)}, words ${String(nextRow.has_words)}, ${nextRow.lease_id === r.next.lease && r.next.lease !== left.lease ? 'own lease' : 'other lease'}, ${nextRow.idempotency_key === r.next.key ? 'own key' : 'other key'}` },
        { layer: 'database', name: 'both takes\' save obligations are completed and bound; no lease or open obligation remains', ok: obLeft?.phase === 'completed' && obLeft.bound && !obLeft.abandoned && obNext?.phase === 'completed' && obNext.bound && !obNext.abandoned && leaseRows(v.who.uid) === 0 && openObligations(v.who.uid) === 0, got: `left ${JSON.stringify(obLeft)}, next ${JSON.stringify(obNext)}, ${leaseRows(v.who.uid)} lease, ${openObligations(v.who.uid)} open` },
        { layer: 'database', name: 'the next take was billed on its own (usage moved from before its press)', ok: JSON.stringify(usageNow) !== JSON.stringify(r.usageBeforeNext), got: JSON.stringify(usageNow) === JSON.stringify(r.usageBeforeNext) ? 'unchanged' : 'moved' },
        { layer: 'client code', name: 'no Cloud STT: both takes ran on the local engine (two engine starts, local engine type sent, no cloud request)', ok: v.engine.startCalls === 2 && engines.length === 2 && engines.every((e) => !/cloud|assembly|deepgram/i.test(e)) && cloudInvokes.length === 0, got: `${v.engine.startCalls} start, engines ${[...new Set(engines)].join('/')}, ${cloudInvokes.length} cloud` },
    ];
};

const record = (scenario: string, checks: Check[]) => {
    for (const c of checks) row(scenario, c.layer, c.name, 'true', String(c.ok));
};
const refusedCalls = () => pg.calls.map((c) => {
    const e = (c.answer?.error ?? null) as { code?: string; message?: string; context?: { status?: number } } | null;
    const d = (c.answer?.data && typeof c.answer.data === 'object' ? (c.answer.data as { error?: unknown; reason?: unknown; acquired?: unknown }) : null);
    const refusedData = d && (d.error ?? (d.acquired === false ? `not acquired: ${String(d.reason ?? '')}` : null));
    if (!e && !refusedData) return null;
    return `${c.phase}: ${c.name} ${e ? `${String(e.code ?? e.context?.status)} ${String(e.message ?? '')}` : `answered ${String(refusedData)}`}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').slice(0, 200);
}).filter(Boolean);
/** Fixture F5 calls (emulated with the database) apart from any other Edge function (answered inert), by name and op. */
const edgeSummary = () => ({
    attestSessionEngineEmulated: pg.calls.filter((c) => c.name.startsWith('edge:')).map((c) => `${c.phase}: ${c.name.slice(5)} ${(c.answer?.error as { context?: { status?: number } } | null)?.context?.status ?? 200}`),
    answeredInert: [...new Set(pg.invokes.filter((n) => !n.startsWith('attest-session-engine')))],
});
/** The take's Progress evaluation as the client asked for it: how many requests, and whether one recorded an evaluation. */
const progressOf = (rowId: string | null) => {
    const asks = callsOf('record_progress_evaluation').filter((c) => rowId !== null && c.args.p_session_id === rowId);
    return { requests: asks.length, recorded: asks.some((c) => c.done && !c.answer?.error && c.answer?.data !== null) };
};
const phaseCalls = (phase: string) => pg.calls.filter((c) => c.phase === phase).map((c) => c.name);
const failedOf = (checks: Check[]) => checks.filter((c) => !c.ok).map((c) => `${c.layer}: ${c.name} (got ${c.got})`);

const goodbye = async (v: Visit) => {
    pg.gate = null; pg.rewrite = null;
    v.admission.stop();
    v.lease.__resetTakeLeaseForTests();
    await act(async () => { await settle(10); });
};

const SCENARIOS = [
    { key: 'S1', name: 'warm take left mid-recording; the person returns after the save', cold: false, holdLeftSave: false },
    { key: 'S2', name: 'warm take left mid-recording; the person returns while the left take is still saving', cold: false, holdLeftSave: true },
    { key: 'S3', name: 'cold first take (download, then recording) left mid-recording', cold: true, holdLeftSave: false },
] as const;

describe('J5.b local-stack receipt: leaving after recording starts saves that take once; the next take stays separate', () => {
    /** S1, after both takes: each take's own requests replayed answer its own row; nothing more is saved or billed. */
    const replays = async (v: Visit, left: Take, next: Take, leftAtSettle: string) => {
        pg.phase = 'replay';
        const header = async (n: string) => (await headerFor(v.ai, n)).header;
        const leftCreate = callsOf('create_session_and_update_usage').find((c) => c.args.p_idempotency_key === left.key);
        const nextCreate = callsOf('create_session_and_update_usage').find((c) => c.done && c.args.p_idempotency_key === next.key && next.key !== left.key);
        const leftCompletion = completionsOf(left.rowId)[0];
        if (!leftCreate || !nextCreate || !leftCompletion) {
            // Nothing to replay without both takes' own requests: each replay row reads false, with the reason in the report.
            const missing = [!leftCreate && 'the left create', !nextCreate && 'the next take\'s own create', !leftCompletion && 'the left completion'].filter(Boolean).join(', ');
            for (const n of ['RL1 the left take\'s create replayed after release (no lease, same key) answers the left row', 'RN1 the next take\'s create replayed (same request) answers the next row',
                'RL2 the left completion replayed: still two rows, the left row unchanged', 'RL1, RL2 and RN1 billed nothing more (usage unchanged)']) row('S1', 'database', n, 'true', 'false');
            return { notReplayed: `missing ${missing}` };
        }
        const usageBefore = usage(v.who.uid);
        // RL1: after its lease was released, lib/storage sends the left take's create without lease_id (currentTakeLeaseId() is null).
        const { lease_id: _dropped, ...withoutLease } = leftCreate.args.p_session_data as Record<string, unknown>;
        const rl1 = await rpcAs(v.who, 'create_session_and_update_usage', { ...leftCreate.args, p_session_data: withoutLease }, await header('create_session_and_update_usage'));
        const rl1d = (rl1.data ?? {}) as { new_session?: { id?: string }; is_duplicate?: boolean };
        row('S1', 'database', 'RL1 the left take\'s create replayed after release (no lease, same key) answers the left row', 'true', String(rl1d.is_duplicate === true && rl1d.new_session?.id === left.rowId));
        const rl2 = await rpcAs(v.who, 'complete_session_v2', leftCompletion.args, await header('complete_session_v2'));
        const rn1 = await rpcAs(v.who, 'create_session_and_update_usage', nextCreate.args, await header('create_session_and_update_usage'));
        const rn1d = (rn1.data ?? {}) as { new_session?: { id?: string }; is_duplicate?: boolean };
        row('S1', 'database', 'RN1 the next take\'s create replayed (same request) answers the next row', 'true', String(rn1d.is_duplicate === true && rn1d.new_session?.id === next.rowId));
        const rowsNow = sessionRows(v.who.uid);
        row('S1', 'database', 'RL2 the left completion replayed: still two rows, the left row unchanged', 'true', String(rowsNow.length === 2 && snapOf(rowOf(v.who.uid, left.rowId)) === leftAtSettle));
        row('S1', 'database', 'RL1, RL2 and RN1 billed nothing more (usage unchanged)', 'true', String(JSON.stringify(usage(v.who.uid)) === JSON.stringify(usageBefore)));
        const code = (a: Answer) => (a.error ? String((a.error as { code?: string }).code) : null);
        return {
            rl1: { duplicate: rl1d.is_duplicate === true, leftRow: rl1d.new_session?.id === left.rowId, error: code(rl1) },
            rl2: { error: code(rl2), answerKeys: rl2.data && typeof rl2.data === 'object' ? Object.keys(rl2.data as object).sort() : null },
            rn1: { duplicate: rn1d.is_duplicate === true, nextRow: rn1d.new_session?.id === next.rowId, error: code(rn1) },
        };
    };

    for (const s of SCENARIOS) {
        it(`${s.key}: ${s.name}`, async () => {
            const v = await arrive(s.key.toLowerCase());
            const beforeTake = usage(v.who.uid);
            const t = await startTake(v, s.cold);
            row(s.key, 'client code', `the page offered ${s.cold ? 'the cold download control' : 'Start'} and the press recorded`, 'true', String(t.warmed && t.recording));
            row(s.key, 'client code', 'precondition: the take is still recording when the person leaves (8 s in, its row not yet completed)', 'true', String(t.stillRecording && t.rowBeforeLeave !== 'no row' && t.rowBeforeLeave !== 'completed'));
            const left = t.take;
            let release: () => void = () => undefined;
            if (s.holdLeftSave) {
                // S2: the left take's completion is held at the client-to-database seam until the person is back and has pressed.
                const held = new Promise<void>((r) => { release = r; });
                pg.gate = (name, a) => (name === 'complete_session_v2' && a.p_session_id === left.rowId ? held : null);
            }
            await leaveTake(t.first);
            const afterLeave = usage(v.who.uid);
            let settled: Settled | null = null;
            let leftAtSettle = 'no row';
            const onLeftSettled = () => { settled = settledLeave(v, left); leftAtSettle = settled.snapshot; };
            let heldWhileAway: Record<string, unknown> | null = null;
            if (s.holdLeftSave) {
                await waitUntil(() => completionsOf(left.rowId).some((c) => !c.done), 15_000);
                await act(async () => { await sleep(1_000); });
                heldWhileAway = { leftCompletionHeld: completionsOf(left.rowId).some((c) => !c.done), leftLeaseReleased: leftReleased(left) };
            } else {
                await waitUntil(() => leftSaved(left) && leftReleased(left), 15_000);
                await act(async () => { await settle(30); });
                onLeftSettled();
                await act(async () => { await sleep(2_100); });
            }
            const r = await returnAndRecord(v, left, onLeftSettled, s.holdLeftSave ? { release } : undefined);
            pg.gate = null;
            const leave = leaveChecks(v, left, settled ?? settledLeave(v, left), { beforeTake, afterLeave }, !s.holdLeftSave);
            record(s.key, leave);
            const back = returnChecks(v, left, leftAtSettle, r, !s.holdLeftSave);
            record(s.key, back);
            let replayed: Record<string, unknown> | null = null;
            if (s.key === 'S1') replayed = await replays(v, left, r.next, leftAtSettle);
            report[s.key] = {
                name: s.name,
                callsDuringFirstVisit: phaseCalls('first visit'),
                callsWhileAway: phaseCalls('away'),
                callsOnReturn: phaseCalls('return'),
                heldWhileAway,
                firstVisitControl: t.control,
                atReturn: r.atReturn,
                startOnReturn: { firstPress: r.firstPress, afterFirstPress: r.afterFirstPress, boundedPress: r.boundedPress },
                leftRowDurationSeconds: rowOf(v.who.uid, left.rowId)?.duration ?? null,
                engineTypes: [...new Set(callsOf('create_session_and_update_usage').map((c) => String(c.args.p_engine_type)))],
                engine: { starts: v.engine.startCalls, stops: v.engine.stopCalls, terminates: v.engine.terminateCalls, inits: v.engine.initCalls },
                notices: r.notices,
                failed: [...failedOf(leave), ...failedOf(back)],
                replays: replayed,
                refusedCalls: refusedCalls(),
                tableReadsAnsweredEmpty: [...new Set(pg.reads)],
                edgeFunctions: edgeSummary(),
                leftTakeProgress: progressOf(left.rowId),
            };
            await goodbye(v);
        }, 240_000);
    }

    it('K1 (lost save): with the leave\'s stop-and-save skipped, the take is cut, not saved', async () => {
        const v = await arrive('k1');
        const beforeTake = usage(v.who.uid);
        const t = await startTake(v, false);
        row('K1', 'client code', 'control precondition: the take is recording when the person leaves', 'true', String(t.recording && t.stillRecording));
        const left = t.take;
        // The control: the controller's stopRecording answers at once without stopping (once: the leave's own call).
        const spy = vi.spyOn(v.controller, 'stopRecording').mockImplementationOnce(async () => undefined);
        await leaveTake(t.first);
        const afterLeave = usage(v.who.uid);
        await waitUntil(() => leftReleased(left) || leftSaved(left), 15_000);
        await act(async () => { await sleep(2_100); });
        const checks = leaveChecks(v, left, settledLeave(v, left), { beforeTake, afterLeave }, true);
        row('K1', 'client code', 'control: the leave\'s promise ("Leave saved the left take exactly once") holds', 'false', String(checks.every((c) => c.ok)));
        report.K1 = { what: 'the controller\'s stopRecording answers at once without stopping, for the leave\'s own call only', expected: 'FAIL',
            stopRecordingCalls: spy.mock.calls.length, callsWhileAway: phaseCalls('away'),
            leftRow: (() => { const x = rowOf(v.who.uid, left.rowId); return x ? { status: x.status, has_words: x.has_words, interrupted: x.interrupted } : null; })(),
            failed: failedOf(checks) };
        spy.mockRestore();
        pg.phase = 'control cleanup';
        v.controller.reset('manual');
        await goodbye(v);
    }, 240_000);

    it('K2 (merged takes): the next take\'s create reaches the database under the left take\'s key', async () => {
        const v = await arrive('k2');
        const beforeTake = usage(v.who.uid);
        const t = await startTake(v, false);
        const left = t.take;
        await leaveTake(t.first);
        const afterLeave = usage(v.who.uid);
        await waitUntil(() => leftSaved(left) && leftReleased(left), 15_000);
        await act(async () => { await settle(30); });
        const settled = settledLeave(v, left);
        const leave = leaveChecks(v, left, settled, { beforeTake, afterLeave }, true);
        row('K2', 'client code', 'control precondition: the leave saved the left take exactly once', 'true', String(leave.every((c) => c.ok)));
        await act(async () => { await sleep(2_100); });
        // The control: at the client-to-database seam, the next take's create carries the left take's idempotency key.
        pg.rewrite = (name, a) => (name === 'create_session_and_update_usage' && pg.phase === 'return' ? { ...a, p_idempotency_key: left.key } : a);
        const r = await returnAndRecord(v, left, () => undefined);
        pg.rewrite = null;
        const rewritten = callsOf('create_session_and_update_usage', 'return').filter((c) => c.rewritten && c.done);
        row('K2', 'client to database', 'control precondition: the next take\'s create was sent and reached the database carrying the left take\'s key', 'true', String(rewritten.length >= 1));
        const back = returnChecks(v, left, settled.snapshot, r, true);
        const separate = ['exactly two session rows exist: the left take and the next take', 'the left row is unchanged by the return and the next take',
            'the next take\'s create made a new row, not a replay of the left take'];
        row('K2', 'database', 'control: the two takes stay separate (two rows, the left row unchanged, the next row its own)', 'false', String(back.filter((c) => separate.includes(c.name)).every((c) => c.ok)));
        report.K2 = { what: 'the next take\'s create_session_and_update_usage reaches the database carrying the left take\'s idempotency key (rewritten at the client-to-database seam)', expected: 'FAIL',
            rewrittenCreates: callsOf('create_session_and_update_usage').filter((c) => c.rewritten).length,
            nextCreateAnswered: r.next.created, startOnReturn: { firstPress: r.firstPress, saved: r.saved },
            rowsForAccount: sessionRows(v.who.uid).length, failed: failedOf(back), refusedCalls: refusedCalls(), edgeFunctions: edgeSummary() };
        pg.phase = 'control cleanup';
        v.controller.reset('manual');
        await goodbye(v);
    }, 240_000);

    it('writes the receipt; every product row reads as it must and every control fails', () => {
        if (!OUT) throw new Error('set J5B_RECEIPT_DIR to the folder the receipt is written to');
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
            kind: 'J5.b LOCAL-STACK receipt (not hosted proof)',
            check: 'leaving after recording has started saves that exact take once; coming back and starting a new take keeps the two separate',
            distinctFromHosted: 'Local-stack evidence only: the session page\'s client code in jsdom against an owned disposable PostgreSQL cluster replaying the product migration chain. No hosted database, deployed build, browser, microphone, model, Auth server, provider or production account was used or touched. It does not replace the hosted AHT-09 navigate-away journey.',
            build,
            generator: Object.fromEntries(GENERATOR.map((f) => [f, sha256(f)])),
            engine: { kind: 'native PostgreSQL, disposable cluster created for this run and removed after', version: engineVersion, clusterRemoved: removed || 'at teardown' },
            layers: {
                clientCode: 'useSessionLifecycle (Start, Stop, unmount retirement), useUnresolvedRecovery (recovery draft and the J5.c closed-tab settlement on entry), MicCard, SpeechRuntimeController (retireEngineForUnmount, stopRecording), TranscriptionService, lib/storage, recordingLease (real), appInstance ownAppInstance and appInstanceFetch (real) in jsdom',
                clientToDatabase: 'every supabase.rpc the client code made, run as the signed-in person with the app-instance header the real fetch wrapper would attach; counted per phase and per take',
                database: 'session rows, the account recording lease, the #1643 save obligations and Start abandonments, usage columns, read from the database itself',
                browser: 'none observed',
            },
            notObserved: [
                'NOT RUN: the leave prompt (#1258, tests/e2e/rwt-leave-recording-guard-1258.e2e.spec.ts; live row "leave prompt answered Leave"): leaving here is the session page unmounting after the person chose Leave',
                'NOT RUN: the microphone (live row "leaving mid-recording releases the microphone"): getUserMedia and live tracks; the engine is a fake at the registry seam',
                'NOT RUN: route navigation to another page (the hosted journey opens Focus Points from the Products menu) and the App route-exit and beforeunload/pagehide handlers',
                'NOT RUN: the recovery notice as rendered UI (session-recovery-actions); here the notices are the values useUnresolvedRecovery hands the page',
                'NOT RUN: a real browser and the hosted spec tests/live/rwt-abandon-and-two-tabs.live.spec.ts (AHT-09 navigate-away), the real model, Auth itself, and PostgREST/HTTP',
                'NOT RUN: the attest-session-engine Deno function itself, its CORS guard and JWT verification (F5 runs its steps and its database calls); any other Edge function is answered inert',
                'supabase.from() table reads (answered empty); listed per scenario',
            ],
            fixtures: {
                F1: 'the engine is AHT-04\'s ControlledEngine at the registry seam (warm: model cached; S3: the first init discovers the miss and the download lands at once); it records engine starts, stops and terminates',
                F2: 'G5 five-second minimum: the NEXT take\'s live clock is moved 6 s back before the page\'s Stop, as AHT-04 does. The left take records 8 s of real time (MID_TAKE_MS, as the hosted AHT-09) and is not moved',
                F3: 'S2 only: the left take\'s complete_session_v2 is held at the client-to-database seam until the person is back and has pressed Start once (kept under the leave\'s 10 s retirement bound)',
                F4: 'ids never leave the run: the receipt carries counts, names and same/different answers only',
                F5: 'attest-session-engine is emulated step for step (backend/supabase/functions/attest-session-engine/index.ts): the same op dispatch and payload checks, the engine class from the request header only, ownership read through the person\'s own row-level security, and the same service-role database functions (issue_attribution_intent_v1, bind_attribution_intent_v1, attest_session_engine_v1, resolve_session_unattributed_v1). Without it the left take\'s attribution never turns terminal, its Progress obligation stays pending, and the Progress start gate (#1354) holds the next Start, which the deployed function would not do',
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
