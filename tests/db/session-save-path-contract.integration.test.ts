// @vitest-environment node
// #1846 — SESSION SAVE PATH CONTRACT, at the real client and database boundaries.
//
// What runs for real: `frontend/src/lib/storage.ts` (saveSession, completeSession, getSessionById, updateSession) and
// `frontend/src/services/recordingLease.ts` (the take lease a save must carry), the real `@supabase/supabase-js`
// client, and PostgreSQL (PGlite) with EVERY shipped migration applied in order — so the newest bodies of
// `create_session_and_update_usage` and `complete_session_v2`, the signup trial trigger, RLS, the column grants and
// the retention pins are the production ones, not restated or sliced. Supabase's own pieces outside our migrations
// are reproduced: its `auth.uid()`/`auth.jwt()` (reading `request.jwt.claims`), its platform default privileges, and
// production ownership (every object owned by a NON-superuser, so SECURITY DEFINER bodies run without superuser
// rights). The HTTP hop is an inline PostgREST-shaped fetch that runs each request as its JWT
// role in its own transaction; what that emulator does not model is listed in its header.
//
// What it proves: a save writes every metric to the column it belongs in and reads back intact; a refused or failed
// write reaches the caller as a failure and leaves no partial completion; an identical retry recovers and a
// conflicting retry is refused; ownership holds across users. Negative controls show each check goes red on the
// regression it guards: the server dropping a metric, the client dropping one, and a transcript-write failure being
// swallowed into a "successful" partial completion.
//
// Synthetic PGlite only. No hosted URL, credential, provider or production database is reachable from here.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const holder = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock('@/lib/supabaseClient', () => ({
  getSupabaseClient: () => {
    if (!holder.client) throw new Error('save-path contract: no client bound for this call');
    return holder.client;
  },
}));

import { completeSession, getSessionById, saveSession, updateSession, type CompleteSessionOptions } from '@/lib/storage';
import { __resetTakeLeaseForTests, acquireTakeLease, currentTakeLeaseId, releaseTakeLease } from '@/services/recordingLease';
import logger from '@/lib/logger';
import { grantPracticePrivacy, resetPracticePrivacyForTests } from '../../frontend/tests/test-utils/practicePrivacy';
import type { UserProfile } from '@/types/user';

// Keep the single-consumer fixture in the test that exercises it.
// #1846 — a PostgREST-shaped `fetch` over PGlite, so the REAL `@supabase/supabase-js` client and the REAL
// `frontend/src/lib/storage.ts` functions can run against real PostgreSQL executing the checked-in migrations.
//
// WHY. A fake client that records calls proves only what the client SENDS. It cannot show that the database
// accepts the request, that the metric lands in the column it was meant for, or that a refusal reaches the
// caller as a failure. Here every request becomes real SQL, run the way PostgREST runs it: one transaction per
// request, `SET LOCAL ROLE` to the JWT's role, and the JWT claims exposed ONLY through `request.jwt.claims` (as
// PostgREST v12 does), so `auth.uid()`, RLS policies and column grants see the caller the way production does. The
// database must therefore carry Supabase's own `auth.uid()`/`auth.role()`/`auth.jwt()`, which read that setting.
//
// SCOPE IS DELIBERATELY NARROW. Only the request shapes the session save path uses are implemented:
//   - POST  /rest/v1/rpc/<fn>          named-argument function calls
//   - PATCH /rest/v1/<table>?col=eq.v  updates with `eq` filters
//   - GET   /rest/v1/<table>?select=…&col=eq.v  reads with `eq` filters (object or array response)
// Anything else is refused with a 501 and recorded in `unsupported`, so a test can assert that nothing it relied on
// went through an unimplemented path. It never guesses at semantics it does not model.
//
// NOT MODELLED (stated so nobody over-reads the result): JWT signatures and expiry are not verified (the token is
// decoded, not trusted from a network peer); the JWT carries only `sub` and `role`; HTTP statuses follow PostgREST's
// SQLSTATE table (httpStatusFor) but supabase-js does not branch on them on this path; embedded resources, ordering,
// ranges, non-`eq` filters and `Prefer: return=representation` are refused. Who OWNS the SECURITY DEFINER functions is
// the database fixture's job, not this transport's.

const FAKE_SUPABASE_URL = 'http://postgrest-pglite.invalid';
const FAKE_ANON_KEY = 'postgrest-pglite-anon-key';

/** One request as the emulator answered it. `response` is the decoded JSON body (null for 204). */
type RecordedRequest = { method: string; path: string; query: Record<string, string>; status: number; response: unknown };

type Claims = { sub?: string; role?: string };

const b64url = (value: string) => Buffer.from(value, 'utf8').toString('base64url');

/** An UNSIGNED JWT-shaped token carrying `sub` and `role`. The emulator decodes it; nothing verifies it. */
function testAccessToken(sub: string, role = 'authenticated'): string {
  return `${b64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64url(JSON.stringify({ sub, role }))}.unsigned`;
}

function decodeClaims(authorization: string | null): Claims {
  const token = authorization?.replace(/^Bearer\s+/i, '') ?? '';
  const parts = token.split('.');
  if (parts.length !== 3) return { role: 'anon' };
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Claims;
    return { sub: typeof claims.sub === 'string' ? claims.sub : undefined, role: claims.role === 'authenticated' ? 'authenticated' : 'anon' };
  } catch {
    return { role: 'anon' };
  }
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quoteIdent = (name: string) => {
  if (!IDENT.test(name)) throw new UnsupportedRequest(`identifier not supported: ${name}`);
  return `"${name}"`;
};

class UnsupportedRequest extends Error {}
class PostgrestError extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) { super(String(body.message)); }
}

/** PostgREST's documented SQLSTATE → HTTP table. Anything it does not list is a 400, as in PostgREST. */
function httpStatusFor(sqlstate: string | undefined, role: string): number {
  if (!sqlstate) return 500;
  if (sqlstate === '42501') return role === 'anon' ? 401 : 403;
  if (sqlstate === '23503' || sqlstate === '23505') return 409;
  if (sqlstate === '42883' || sqlstate === '42P01') return 404;
  if (sqlstate === '25006') return 405;
  if (sqlstate === 'P0001') return 400;
  if (/^(08|53)/.test(sqlstate)) return 503;
  if (/^(0L|0P|28)/.test(sqlstate)) return 403;
  if (/^(09|25|2D|38|39|3B|40|54|55|57|58|F0|HV|P0|XX)/.test(sqlstate) || sqlstate === '42P17') return 500;
  return 400;
}

function pgErrorBody(error: unknown): { sqlstate?: string; body: Record<string, unknown> } {
  const e = error as { code?: string; message?: string; detail?: string; hint?: string };
  return {
    sqlstate: e.code,
    body: { code: e.code ?? 'XX000', message: e.message ?? 'unknown error', details: e.detail ?? null, hint: e.hint ?? null },
  };
}

type ColumnTypes = Map<string, string>;

async function columnTypes(tx: Transaction, table: string): Promise<ColumnTypes> {
  const r = await tx.query<{ column_name: string; t: string }>(
    `SELECT a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS t
       FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped`,
    [`public.${table}`]);
  if (r.rows.length === 0) {
    throw new PostgrestError(404, { code: '42P01', message: `relation "public.${table}" does not exist`, details: null, hint: null });
  }
  return new Map(r.rows.map(row => [row.column_name, row.t]));
}

/** Encode a JSON value as a text parameter for `$n::type`, the way PostgREST hands JSON scalars to PostgreSQL. */
function encodeParam(value: unknown, type: string): string | null {
  if (value === null || value === undefined) return null;
  if (type === 'jsonb' || type === 'json') return JSON.stringify(value);
  if (typeof value === 'object') throw new UnsupportedRequest(`a JSON ${Array.isArray(value) ? 'array' : 'object'} for a ${type} value`);
  return String(value);
}

function eqFilters(table: string, query: Record<string, string>, types: ColumnTypes, params: (string | null)[]): string {
  const clauses: string[] = [];
  for (const [key, raw] of Object.entries(query)) {
    if (key === 'select') continue;
    if (!raw.startsWith('eq.')) throw new UnsupportedRequest(`filter operator not supported: ${key}=${raw}`);
    const type = types.get(key);
    if (!type) {
      throw new PostgrestError(400, { code: '42703', message: `column ${table}.${key} does not exist`, details: null, hint: null });
    }
    params.push(raw.slice(3));
    clauses.push(`${quoteIdent(key)} = $${params.length}::${type}`);
  }
  return clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
}

async function asRequestRole(db: PGlite, claims: Claims, body: (tx: Transaction) => Promise<unknown>): Promise<unknown> {
  return db.transaction(async tx => {
    await tx.query(
      `SELECT set_config('request.jwt.claims', $1, true)`,
      [JSON.stringify(claims.sub ? { sub: claims.sub, role: claims.role ?? 'anon' } : { role: claims.role ?? 'anon' })]);
    await tx.exec(`SET LOCAL ROLE ${claims.role === 'authenticated' ? 'authenticated' : 'anon'}`);
    return body(tx);
  });
}

async function rpc(tx: Transaction, fn: string, args: Record<string, unknown>): Promise<unknown> {
  // Overload resolution by argument NAMES, as PostgREST does: the supplied names must all exist, and every
  // argument without a default must be supplied. Zero matches is PGRST202, more than one is PGRST203.
  const r = await tx.query<{ oid: number; names: string[] | null; types: string[]; nargs: number; ndefaults: number }>(
    `SELECT p.oid, p.proargnames AS names, p.pronargs AS nargs, p.pronargdefaults AS ndefaults,
            ARRAY(SELECT format_type(t, NULL) FROM unnest(p.proargtypes) AS t) AS types
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = $1`, [quoteIdent(fn).slice(1, -1)]);
  const supplied = Object.keys(args);
  const candidates = r.rows.filter(row => {
    const names = (row.names ?? []).slice(0, row.nargs);
    if (!supplied.every(k => names.includes(k))) return false;
    const required = names.slice(0, row.nargs - row.ndefaults);
    return required.every(k => supplied.includes(k));
  });
  if (candidates.length === 0) {
    throw new PostgrestError(404, {
      code: 'PGRST202', message: `Could not find the function public.${fn}(${supplied.sort().join(', ')}) in the schema cache`,
      details: null, hint: null,
    });
  }
  if (candidates.length > 1) {
    throw new PostgrestError(300, { code: 'PGRST203', message: `Could not choose the best candidate function for public.${fn}`, details: null, hint: null });
  }
  const chosen = candidates[0];
  const names = (chosen.names ?? []).slice(0, chosen.nargs);
  const params: (string | null)[] = [];
  const named = supplied.map(k => {
    const type = chosen.types[names.indexOf(k)];
    params.push(encodeParam(args[k], type));
    return `${quoteIdent(k)} => $${params.length}::${type}`;
  });
  const result = await tx.query<{ r: unknown }>(`SELECT to_jsonb(public.${quoteIdent(fn)}(${named.join(', ')})) AS r`, params);
  return result.rows[0]?.r ?? null;
}

async function patch(tx: Transaction, table: string, query: Record<string, string>, body: Record<string, unknown>): Promise<void> {
  const types = await columnTypes(tx, table);
  const params: (string | null)[] = [];
  const sets = Object.entries(body).map(([col, value]) => {
    const type = types.get(col);
    if (!type) {
      throw new PostgrestError(400, {
        code: 'PGRST204', message: `Could not find the '${col}' column of '${table}' in the schema cache`, details: null, hint: null,
      });
    }
    params.push(encodeParam(value, type));
    return `${quoteIdent(col)} = $${params.length}::${type}`;
  });
  if (sets.length === 0) return;
  const where = eqFilters(table, query, types, params);
  await tx.query(`UPDATE public.${quoteIdent(table)} SET ${sets.join(', ')} ${where}`, params);
}

async function select(tx: Transaction, table: string, query: Record<string, string>): Promise<unknown[]> {
  const types = await columnTypes(tx, table);
  const columns = (query.select ?? '*').split(',').map(c => c.trim()).filter(Boolean);
  for (const c of columns) {
    if (c !== '*' && !types.has(c)) {
      throw new PostgrestError(400, { code: '42703', message: `column ${table}.${c} does not exist`, details: null, hint: null });
    }
  }
  const list = columns.includes('*') ? '*' : columns.map(quoteIdent).join(', ');
  const params: (string | null)[] = [];
  const where = eqFilters(table, query, types, params);
  const r = await tx.query<{ j: unknown }>(`SELECT to_jsonb(t) AS j FROM (SELECT ${list} FROM public.${quoteIdent(table)} ${where}) t`, params);
  return r.rows.map(row => row.j);
}

type PostgrestPglite = {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  unsupported: string[];
};

/**
 * Build the `fetch` to hand to `createClient(..., { global: { fetch } })`. `intercept` lets a test rewrite or fail a
 * request BEFORE it reaches the database — used only by negative controls and transport-failure cases.
 */
function postgrestPglite(
  db: PGlite,
  intercept?: (req: { method: string; path: string; body: unknown }) => { body?: unknown; networkError?: Error } | undefined,
): PostgrestPglite {
  const requests: RecordedRequest[] = [];
  const unsupported: string[] = [];

  const respond = (status: number, payload: unknown, record: Omit<RecordedRequest, 'status' | 'response'>) => {
    requests.push({ ...record, status, response: status === 204 ? null : payload });
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
  };

  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const query = Object.fromEntries(url.searchParams.entries());
    const record = { method, path: url.pathname, query };
    const text = method === 'GET' || method === 'HEAD' ? '' : await request.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      return respond(400, { code: 'PGRST102', message: 'Empty or invalid json', details: null, hint: null }, record);
    }

    const override = intercept?.({ method, path: url.pathname, body });
    if (override?.networkError) throw override.networkError;
    if (override && 'body' in override) body = override.body;

    const claims = decodeClaims(request.headers.get('authorization'));
    const accept = request.headers.get('accept') ?? '';
    try {
      if (url.origin !== new URL(FAKE_SUPABASE_URL).origin || !url.pathname.startsWith('/rest/v1/')) {
        throw new UnsupportedRequest(`${method} ${url.pathname}`);
      }
      const resource = url.pathname.slice('/rest/v1/'.length);
      if (method === 'POST' && resource.startsWith('rpc/')) {
        const data = await asRequestRole(db, claims, tx => rpc(tx, resource.slice(4), (body ?? {}) as Record<string, unknown>));
        return respond(200, data, record);
      }
      if (resource.includes('/') || !IDENT.test(resource)) throw new UnsupportedRequest(`${method} ${url.pathname}`);
      if (method === 'PATCH') {
        if ((request.headers.get('prefer') ?? '').includes('return=representation')) {
          throw new UnsupportedRequest('PATCH with return=representation');
        }
        await asRequestRole(db, claims, tx => patch(tx, resource, query, (body ?? {}) as Record<string, unknown>));
        return respond(204, null, record);
      }
      if (method === 'GET') {
        const rows = (await asRequestRole(db, claims, tx => select(tx, resource, query))) as unknown[];
        if (accept.includes('application/vnd.pgrst.object+json')) {
          if (rows.length !== 1) {
            return respond(406, {
              code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned',
              details: `The result contains ${rows.length} rows`, hint: null,
            }, record);
          }
          return respond(200, rows[0], record);
        }
        return respond(200, rows, record);
      }
      throw new UnsupportedRequest(`${method} ${url.pathname}`);
    } catch (error) {
      if (error instanceof UnsupportedRequest) {
        unsupported.push(error.message);
        return respond(501, { code: 'EMULATOR_UNSUPPORTED', message: error.message, details: null, hint: null }, record);
      }
      if (error instanceof PostgrestError) return respond(error.status, error.body, record);
      const { sqlstate, body: errBody } = pgErrorBody(error);
      return respond(httpStatusFor(sqlstate, claims.role ?? 'anon'), errBody, record);
    }
  };

  return { fetch: handler as typeof fetch, requests, unsupported };
}

const MIGRATIONS = 'backend/supabase/migrations';
const SHIPPED = readdirSync(MIGRATIONS).filter(isProductReplayMigration).sort();
const migration = (name: string) => readFileSync(join(MIGRATIONS, name), 'utf8');
const V2_SIGNATURE = 'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)';

// Only what Supabase provides outside the migrations. Read from the existing shipped-chain suite rather than copied,
// so the two current-chain proofs cannot drift apart.
const SUPABASE_BOOTSTRAP = (() => {
  const m = readFileSync('tests/db/trial-session-v2-current-chain.integration.test.ts', 'utf8').match(/const SUPABASE_BOOTSTRAP = `([\s\S]*?)`;/);
  if (!m) throw new Error('shipped-chain Supabase bootstrap moved: tests/db/trial-session-v2-current-chain.integration.test.ts');
  return m[1];
})();

// Supabase's PLATFORM default privileges on the public schema (set by the platform, not by a migration of ours): every
// table, sequence and function the migrations create is granted to anon, authenticated and service_role, and the
// migrations then REVOKE what must be locked. Without this the entitled-write RLS policies cannot even read the
// caller's own profile row, which production can, so an UPDATE that succeeds in production would fail here.
const PLATFORM_DEFAULT_PRIVILEGES = `
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
`;

// Supabase's own auth helpers (supabase/auth `auth.uid()`, `auth.role()`, `auth.jwt()`): they prefer the legacy
// per-claim setting and fall back to `request.jwt.claims`, which is all PostgREST v12 sets. The bootstrap's stand-ins
// read only the legacy setting; replacing them means the emulator can set exactly what PostgREST sets.
const SUPABASE_AUTH_HELPERS = `
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $f$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $f$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                  nullif(current_setting('request.jwt.claims', true), ''))::jsonb $f$;
`;

// Production ownership. On Supabase the migrations run as \`postgres\`, which is NOT a superuser, so every SECURITY
// DEFINER function runs without superuser rights. PGlite's default user is a superuser, under which a missing grant
// inside a definer body would pass here and fail in production. Hand everything the migrations made to a NOSUPERUSER
// owner (the pattern of retention-expiry-no-superuser-1258), after they ran, before any test.
const OWNER = 'save_path_owner';
const PRODUCTION_OWNERSHIP = `
CREATE ROLE ${OWNER} NOSUPERUSER NOCREATEROLE NOCREATEDB BYPASSRLS; -- Supabase's postgres: not superuser, bypasses RLS
GRANT USAGE, CREATE ON SCHEMA public TO ${OWNER};
GRANT USAGE ON SCHEMA auth TO ${OWNER};
DO $o$ DECLARE r record; BEGIN
  FOR r IN SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('public', 'auth') AND c.relkind IN ('r', 'p', 'v', 'm') LOOP
    EXECUTE format(CASE r.relkind WHEN 'v' THEN 'ALTER VIEW %I.%I OWNER TO ${OWNER}'
                                  WHEN 'm' THEN 'ALTER MATERIALIZED VIEW %I.%I OWNER TO ${OWNER}'
                                  ELSE 'ALTER TABLE %I.%I OWNER TO ${OWNER}' END, r.nspname, r.relname);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p') LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO ${OWNER}', r.sig);
  END LOOP;
END $o$;
`;

async function shippedChain(): Promise<PGlite> {
  const db = new PGlite();
  try {
    await db.exec(SUPABASE_BOOTSTRAP);
    await db.exec(SUPABASE_AUTH_HELPERS);
    await db.exec(PLATFORM_DEFAULT_PRIVILEGES);
    for (const f of SHIPPED) await db.exec(migration(f));
    await db.exec(PRODUCTION_OWNERSHIP);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/**
 * Install a one-line mutant of the installed complete_session_v2 (or, with `from` null, restore the original) and re-pin
 * it, exactly as the shipped-chain trial suite does, so the retention compatibility guard admits this one intentional
 * change in this isolated database only.
 */
async function installV2Mutant(db: PGlite, original: string, from: string | null, to: string | null): Promise<void> {
  if (from !== null && original.split(from).length !== 2) throw new Error(`mutant target does not occur exactly once: ${from}`);
  await db.exec(from === null || to === null ? original : original.replace(from, to));
  const repinned = await db.query(`UPDATE public.transcript_retention_function_pins SET definition_md5 = md5(pg_get_functiondef($1::regprocedure))
     WHERE signature = $1 RETURNING signature`, [V2_SIGNATURE]);
  if (repinned.rows.length !== 1) throw new Error('could not re-pin the mutant');
}

// ── Synthetic users and clients ─────────────────────────────────────────────────────────────────────────────────
/** A new account through the shipped signup trigger: a live 30-day trial, the same tier a new customer has. */
async function newUser(db: PGlite, optIn = true): Promise<string> {
  const id = randomUUID();
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [id, `save-path-${id}@example.test`]);
  if (optIn) await asRequestRole(db, { sub: id, role: 'authenticated' }, tx =>
    tx.query('SELECT public.set_practice_privacy_choices_v1(true, false, NULL)'));
  return id;
}

function bindClient(transport: PostgrestPglite, userId: string): void {
  __resetTakeLeaseForTests();
  holder.client = createClient(FAKE_SUPABASE_URL, FAKE_ANON_KEY, {
    accessToken: async () => testAccessToken(userId),
    global: { fetch: transport.fetch },
  });
}

const PROFILE = {} as UserProfile; // saveSession's signature requires it; the save path never reads it.
const NEXT_ACTION = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'wpm', value: 128, comparator: 'within_target', templateVersion: 'rec_v1' } as const;
const METRICS = {
  totalWords: 131,
  clarityScore: 87.5,
  wpm: 128.25,
  fillerCounts: { um: 3, like: 2, you_know: 1 },
  pauseMetrics: { totalPauses: 6, averagePauseDuration: 0.7, longestPause: 1.9, pausesPerMinute: 5.5, silencePercentage: 12, transitionPauses: 2, extendedPauses: 1 },
};
const TRANSCRIPT = 'synthetic contract take words for the save path';

const completion = (over: Partial<CompleteSessionOptions> = {}): CompleteSessionOptions & { status: 'completed' } => ({
  status: 'completed', duration: 61, nextActionSignal: NEXT_ACTION, metrics: METRICS, finalTranscript: TRANSCRIPT, ...over,
} as CompleteSessionOptions & { status: 'completed' });

/** The app's own start: take the account lease, then create the row carrying it. */
async function startTake(product = 'open_mic'): Promise<string> {
  const lease = await acquireTakeLease({ holderLabel: 'save-path-contract' });
  if (lease.action !== 'start' || currentTakeLeaseId() === null) throw new Error(`lease not acquired: ${JSON.stringify(lease)}`);
  const saved = await saveSession({ user_id: 'ignored-by-server', title: 'Save-path contract take', duration: 0, product } as never,
    PROFILE, 'private', undefined, { engineVersion: 'v2', modelName: 'base', deviceType: 'desktop' });
  if (saved.status !== 'saved') throw new Error(`saveSession did not save: ${JSON.stringify(saved)}`);
  return saved.session.id;
}

type Row = {
  status: string | null; duration: number | null; total_words: number | null; clarity_score: number | null; wpm: number | null;
  filler_counts: unknown; pause_metrics: unknown; next_action_signal: unknown; transcript: string | null; transcript_state: string | null;
  user_id: string; title: string | null;
};
const rowOf = async (db: PGlite, id: string): Promise<Row | undefined> => (await db.query<Row>(
  `SELECT status, duration, total_words, clarity_score, wpm, filler_counts, pause_metrics, next_action_signal, transcript,
          transcript_state, user_id, title FROM public.sessions WHERE id = $1`, [id])).rows[0];

/**
 * THE ROUND-TRIP ASSERTION. Compares what the client asked to persist with what the database actually holds, field by
 * field (JSON compared structurally, so jsonb key order is irrelevant), and returns every field that differs. An empty
 * list is the only pass. Shared by the positive case and every negative control so no control runs a weaker check.
 */
function persistedMismatches(row: Row | undefined, asked: ReturnType<typeof completion>): string[] {
  if (!row) return ['<row missing>'];
  const expected: Record<string, unknown> = {
    status: 'completed',
    duration: asked.duration,
    total_words: asked.metrics?.totalWords,
    clarity_score: asked.metrics?.clarityScore,
    wpm: asked.metrics?.wpm,
    filler_counts: asked.metrics?.fillerCounts,
    pause_metrics: asked.metrics?.pauseMetrics,
    next_action_signal: asked.nextActionSignal,
    transcript: asked.finalTranscript,
    transcript_state: 'available',
  };
  return Object.entries(expected)
    .filter(([key, value]) => !isDeepStrictEqual((row as Record<string, unknown>)[key] ?? null, value ?? null))
    .map(([key]) => key);
}

/** The SQLSTATE the synthetic fault raises: unique, so a test can prove the failure it saw was this fault. */
const FAULT_CODE = 'SP846';
/** Which write a fault hits. complete_session_v2 writes the metrics first, then (separately) the transcript. */
const metricsWrite = (id: string) => `WHEN (OLD.id = '${id}'::uuid AND NEW.status IS DISTINCT FROM OLD.status)`;
const transcriptWrite = (id: string) => `WHEN (OLD.id = '${id}'::uuid AND NEW.transcript IS DISTINCT FROM OLD.transcript)`;

async function withFault<T>(db: PGlite, event: 'INSERT' | 'UPDATE', when: string, body: () => Promise<T>): Promise<T> {
  await db.exec(`
    CREATE FUNCTION public.save_path_fixture_fault() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN RAISE EXCEPTION 'synthetic_save_fault ${TRANSCRIPT}' USING ERRCODE = '${FAULT_CODE}'; END $f$;
    CREATE TRIGGER save_path_fixture_fault BEFORE ${event} ON public.sessions
      FOR EACH ROW ${when} EXECUTE FUNCTION public.save_path_fixture_fault();`);
  try { return await body(); }
  finally { await db.exec('DROP TRIGGER save_path_fixture_fault ON public.sessions; DROP FUNCTION public.save_path_fixture_fault();'); }
}

/**
 * THE PARTIAL-COMPLETION CHECK. Completes a fresh take while the TRANSCRIPT write (the second write, after the
 * metrics) fails, and reports what the caller was told and whether the row was left exactly as it was. The only pass
 * is { success: false, rowUnchanged: true, failedOnFault: true }: anything else is a completion that kept part of a
 * failed save, or failed for some reason other than the fault.
 */
async function completionUnderTranscriptFault(database: PGlite, t: PostgrestPglite) {
  bindClient(t, await newUser(database));
  const id = await startTake();
  const before = await rowOf(database, id);
  vi.mocked(logger.error).mockClear();
  const result = await withFault(database, 'UPDATE', transcriptWrite(id), () => completeSession(id, completion()));
  return {
    success: result.success,
    rowUnchanged: isDeepStrictEqual(await rowOf(database, id), before),
    failedOnFault: JSON.stringify(vi.mocked(logger.error).mock.calls).includes(FAULT_CODE),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
let db: PGlite;
let transport: PostgrestPglite;
/** Every transport a test makes, so afterEach can prove no test leaned on an unimplemented PostgREST path. */
const transports: PostgrestPglite[] = [];
const transportFor = (database: PGlite, intercept?: Parameters<typeof postgrestPglite>[1]) => {
  const t = postgrestPglite(database, intercept);
  transports.push(t);
  return t;
};

beforeAll(async () => {
  db = await shippedChain();
  transport = transportFor(db);
  // #1835: these cases are about saving a take whose owner has opted in to saving, so they record that yes. The
  // metrics-only case below takes it away.
  grantPracticePrivacy();
}, 180_000);
afterEach(async () => {
  await releaseTakeLease();
  __resetTakeLeaseForTests();
  const unsupported = transports.flatMap(t => t.unsupported.splice(0));
  if (unsupported.length) throw new Error(`a test went through an unimplemented PostgREST path: ${unsupported.join('; ')}`);
});
afterAll(async () => { holder.client = null; await db?.close(); });

describe('the database under test runs the CURRENT save-path code and access layer', () => {
  const COLUMN_GRANT = /REVOKE UPDATE ON public\.sessions FROM authenticated;\s*GRANT UPDATE \(([^)]*)\) ON public\.sessions TO authenticated;/g;

  it('storage.ts still saves through exactly these two RPCs', () => {
    const source = readFileSync('frontend/src/lib/storage.ts', 'utf8');
    expect(source).toMatch(/supabase\.rpc\('create_session_and_update_usage'/);
    expect(source).toMatch(/supabase\.rpc\('complete_session_v2'/);
  });

  for (const fn of ['create_session_and_update_usage', 'complete_session_v2']) {
    it(`${fn}: the installed body is byte-identical to the newest migration that defines it`, async () => {
      const re = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?\\bAS \\$\\$([\\s\\S]*?)\\$\\$;`, 'g');
      const bodies = SHIPPED.flatMap(file => [...migration(file).matchAll(re)].map(m => ({ file, body: m[1] })));
      expect(bodies.length).toBeGreaterThan(0);
      const installed = (await db.query<{ src: string }>(
        `SELECT p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1`,
        [fn])).rows.map(r => r.src);
      expect(installed).toEqual([bodies.at(-1)!.body]);
    });
  }

  it('the authenticated UPDATE whitelist on sessions is exactly the newest migration grant, without filler_counts', async () => {
    const grants = SHIPPED.flatMap(file => [...migration(file).matchAll(COLUMN_GRANT)].map(m => m[1].split(',').map(c => c.trim()).sort()));
    const effective = (await db.query<{ c: string }>(
      `SELECT attname AS c FROM pg_attribute WHERE attrelid = 'public.sessions'::regclass AND attnum > 0 AND NOT attisdropped
         AND has_column_privilege('authenticated', 'public.sessions', attname, 'UPDATE') ORDER BY attname`)).rows.map(r => r.c);
    expect(effective).toEqual(grants.at(-1));
    expect(effective).not.toContain('filler_counts');
    expect((await db.query<{ rls: boolean }>("SELECT relrowsecurity AS rls FROM pg_class WHERE oid = 'public.sessions'::regclass")).rows[0].rls).toBe(true);
  });

  it('both save RPCs, and every other public SECURITY DEFINER function, are owned by a non-superuser, as on Supabase', async () => {
    const owners = (await db.query<{ fn: string; definer: boolean; owner: string; superuser: boolean }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, r.rolname AS owner, r.rolsuper AS superuser
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'public' AND p.proname IN ('create_session_and_update_usage', 'complete_session_v2') ORDER BY 1`)).rows;
    expect(owners).toEqual([
      { fn: 'complete_session_v2', definer: true, owner: OWNER, superuser: false },
      { fn: 'create_session_and_update_usage', definer: true, owner: OWNER, superuser: false },
    ]);
    const superuserDefiners = (await db.query<{ fn: string }>(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         JOIN pg_roles r ON r.oid = p.proowner WHERE n.nspname = 'public' AND p.prosecdef AND r.rolsuper`)).rows;
    expect(superuserDefiners).toEqual([]); // no SECURITY DEFINER function anywhere in public runs as a superuser
  });
});

describe('ordinary successful save', () => {
  it('saveSession → completeSession writes every metric to its column, and getSessionById reads it back', async () => {
    const user = await newUser(db);
    bindClient(transport, user);
    const before = transport.requests.length;

    const id = await startTake();
    expect((await rowOf(db, id))?.status).toBe('active');
    expect((await rowOf(db, id))?.user_id).toBe(user);

    const asked = completion();
    const result = await completeSession(id, asked);
    expect(result).toMatchObject({ success: true, transcriptOutcome: 'retained', transcriptState: 'available', idempotent: false, finalStatus: 'completed' });
    expect(persistedMismatches(await rowOf(db, id), asked)).toEqual([]);

    const read = await getSessionById(id);
    expect(read).toMatchObject({
      id, user_id: user, status: 'completed', duration: 61, total_words: METRICS.totalWords, wpm: METRICS.wpm,
      clarity_score: METRICS.clarityScore, filler_counts: METRICS.fillerCounts, pause_metrics: METRICS.pauseMetrics,
      next_action_signal: NEXT_ACTION, transcript: TRANSCRIPT, transcript_state: 'available', product: 'open_mic',
    });

    expect(transport.requests.slice(before).map(r => `${r.method} ${r.path} ${r.status}`)).toEqual([
      'POST /rest/v1/rpc/acquire_recording_lease 200',
      'POST /rest/v1/rpc/create_session_and_update_usage 200',
      'POST /rest/v1/rpc/complete_session_v2 200',
      'GET /rest/v1/sessions 200',
    ]);
    expect(transport.unsupported).toEqual([]);
  });

  it('#1818: the filler-pass mark survives a failed save and its retry, reads back exactly, and cannot be changed by a replay', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const asked = completion({ metrics: { ...METRICS, pauseMetrics: { ...METRICS.pauseMetrics, fillerPass: 1 } } });
    expect(await withFault(db, 'UPDATE', metricsWrite(id), () => completeSession(id, asked))).toEqual({ success: false });
    expect(await completeSession(id, asked)).toMatchObject({ success: true, idempotent: false });
    const read = await getSessionById(id);
    expect(read?.pause_metrics).toEqual({ ...METRICS.pauseMetrics, fillerPass: 1 });
    expect(await completeSession(id, asked)).toMatchObject({ success: true, idempotent: true });
    // The same take, now claiming a plain decode: a conflict, and the saved mark stays.
    expect(await completeSession(id, completion())).toEqual({ success: false });
    expect((await getSessionById(id))?.pause_metrics).toEqual({ ...METRICS.pauseMetrics, fillerPass: 1 });
  });

  it('#1818: a take without pauses keeps the mark alone', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    expect((await completeSession(id, completion({ metrics: { ...METRICS, pauseMetrics: { fillerPass: 1 } } }))).success).toBe(true);
    expect((await getSessionById(id))?.pause_metrics).toEqual({ fillerPass: 1 });
  });

  it('a measured zero ({}) is kept as zero, never read back as "not measured"', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const asked = completion({ metrics: { ...METRICS, fillerCounts: {} } });
    expect((await completeSession(id, asked)).success).toBe(true);
    expect((await rowOf(db, id))?.filler_counts).toEqual({});
    expect(persistedMismatches(await rowOf(db, id), asked)).toEqual([]);
  });
});

describe('#1835: no recorded yes to saving', () => {
  it('the take completes metrics-only: every metric is kept and no transcript text is written', async () => {
    resetPracticePrivacyForTests();
    try {
      bindClient(transport, await newUser(db, false));
      const id = await startTake();
      const asked = completion();
      expect((await completeSession(id, asked)).success).toBe(true);
      const row = await rowOf(db, id);
      expect(row?.status).toBe('completed');
      expect(persistedMismatches(row, asked)).toEqual(['transcript', 'transcript_state']);
      expect(row?.transcript ?? null).toBeNull();
    } finally {
      grantPracticePrivacy();
    }
  });
});

describe('failures reach the caller and leave no partial completion', () => {
  /** The freshly created row, exactly as the create RPC left it. A failed completion must leave it byte-for-byte so. */
  const activeRow = async (id: string) => {
    const row = await rowOf(db, id);
    expect(row).toMatchObject({ status: 'active', wpm: null, clarity_score: null, filler_counts: null, next_action_signal: null, transcript: null });
    return row;
  };

  it('unmeasured fillers (null) are refused by the server: success=false, and nothing was written', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const before = await activeRow(id);
    const result = await completeSession(id, completion({ metrics: { ...METRICS, fillerCounts: null } }));
    expect(result).toEqual({ success: false });
    expect(await rowOf(db, id)).toEqual(before);
  });

  it('a database failure on the metrics write fails the completion, writes nothing, and is logged content-free', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const before = await activeRow(id);
    vi.mocked(logger.error).mockClear();

    const result = await withFault(db, 'UPDATE', metricsWrite(id), () => completeSession(id, completion()));
    expect(result).toEqual({ success: false });
    expect(await rowOf(db, id)).toEqual(before);

    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(logged).toContain(FAULT_CODE); // it failed because of THIS fault, not some other guard
    expect(logged).not.toContain(TRANSCRIPT); // the fault message quotes the transcript; the log must not
  });

  it('PARTIAL COMPLETION: a failure on the transcript write, after the metrics write, rolls the metrics back too', async () => {
    expect(await completionUnderTranscriptFault(db, transport)).toEqual({ success: false, rowUnchanged: true, failedOnFault: true });
  });

  it('recovery: the identical retry succeeds, a replay is idempotent, a conflicting replay is refused', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const asked = completion();

    expect(await withFault(db, 'UPDATE', metricsWrite(id), () => completeSession(id, asked))).toEqual({ success: false });
    const retried = await completeSession(id, asked);
    expect(retried).toMatchObject({ success: true, idempotent: false });
    expect(persistedMismatches(await rowOf(db, id), asked)).toEqual([]);

    expect(await completeSession(id, asked)).toMatchObject({ success: true, idempotent: true, transcriptOutcome: 'retained' });

    const saved = await rowOf(db, id);
    expect(await completeSession(id, completion({ metrics: { ...METRICS, wpm: 200 } }))).toEqual({ success: false });
    expect(await rowOf(db, id)).toEqual(saved);
  });

  it('a replay that changes only total words reaches the server and is refused as a conflict', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const asked = completion();
    expect(await completeSession(id, asked)).toMatchObject({ success: true, idempotent: false });
    const saved = await rowOf(db, id);
    expect(saved).toMatchObject({ status: 'completed', total_words: METRICS.totalWords });

    const start = transport.requests.length;
    const changed = completion({ metrics: { ...METRICS, totalWords: METRICS.totalWords + 1 } });
    expect(await completeSession(id, changed)).toEqual({ success: false });
    expect(transport.requests.slice(start)).toMatchObject([
      { method: 'POST', path: '/rest/v1/rpc/complete_session_v2', status: 500, response: { code: '40003' } },
    ]);
    expect(await rowOf(db, id)).toEqual(saved);
  });

  it('a request lost before the server (network failure) is a failure, and the retry recovers', async () => {
    const user = await newUser(db);
    let dropped = 0;
    const flaky = transportFor(db, req => (req.path.endsWith('/rpc/complete_session_v2') && !dropped++
      ? { networkError: new TypeError('fetch failed') } : undefined));
    bindClient(flaky, user);
    const id = await startTake();
    const before = await activeRow(id);
    const asked = completion();
    expect(await completeSession(id, asked)).toEqual({ success: false });
    expect(await rowOf(db, id)).toEqual(before);
    expect(await completeSession(id, asked)).toMatchObject({ success: true, idempotent: false });
    expect(persistedMismatches(await rowOf(db, id), asked)).toEqual([]);
  });

  it('a response lost AFTER the server committed is a failure to the caller, and the retry is an idempotent replay', async () => {
    const user = await newUser(db);
    let lost = 0;
    const lossy: PostgrestPglite = {
      ...transport,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await transport.fetch(input, init);
        if (new Request(input, init).url.endsWith('/rpc/complete_session_v2') && !lost++) throw new TypeError('fetch failed');
        return response;
      }) as typeof fetch,
    };
    bindClient(lossy, user);
    const id = await startTake();
    const asked = completion();
    expect(await completeSession(id, asked)).toEqual({ success: false });
    expect(persistedMismatches(await rowOf(db, id), asked)).toEqual([]); // it DID land
    expect(await completeSession(id, asked)).toMatchObject({ success: true, idempotent: true, transcriptOutcome: 'retained' });
    expect(persistedMismatches(await rowOf(db, id), asked)).toEqual([]);
  });

  it('#1835: a committed save with a lost reply is reconciled after consent is revoked, without sending text again', async () => {
    const user = await newUser(db);
    let lost = false;
    const rpcBodies: string[] = [];
    const lossy: PostgrestPglite = {
      ...transport,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const completionRpc = request.url.endsWith('/rpc/complete_session_v2');
        if (completionRpc) rpcBodies.push(await request.clone().text());
        const response = await transport.fetch(input, init);
        if (completionRpc && !lost) {
          lost = true;
          throw new TypeError('fetch failed');
        }
        return response;
      }) as typeof fetch,
    };
    bindClient(lossy, user);
    const id = await startTake();
    const asked = completion();
    expect(await completeSession(id, asked)).toEqual({ success: false });
    const committed = await rowOf(db, id);
    expect(persistedMismatches(committed, asked)).toEqual([]);
    await asRequestRole(db, { sub: user, role: 'authenticated' }, tx =>
      tx.query('SELECT public.set_practice_privacy_choices_v1(false, false, 1)'));
    resetPracticePrivacyForTests();
    const start = rpcBodies.length;
    try {
      const retried = await completeSession(id, asked);
      expect(await rowOf(db, id)).toEqual(committed);
      const replay = rpcBodies.slice(start);
      expect(replay).toHaveLength(1);
      expect(JSON.parse(replay[0])).toMatchObject({ p_session_id: id, p_final_transcript: null });
      expect(replay[0]).not.toContain(TRANSCRIPT);
      expect(retried).toMatchObject({ success: true, idempotent: true });
    } finally {
      grantPracticePrivacy();
    }
  });

  it('saveSession (leased take): a database error is rpc_error and creates no row', async () => {
    const user = await newUser(db);
    bindClient(transport, user);
    expect((await acquireTakeLease({ holderLabel: 'save-path-contract' })).action).toBe('start');
    vi.mocked(logger.error).mockClear();
    const result = await withFault(db, 'INSERT', '', () => saveSession({ user_id: user, title: 't', duration: 0, product: 'open_mic' } as never,
      PROFILE, 'private', undefined, { engineVersion: 'v2', modelName: 'base', deviceType: 'desktop' }));
    expect(result).toEqual({ status: 'failed', reason: 'rpc_error', rpcCode: 'SP846' });
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).toContain(FAULT_CODE);
    expect((await db.query('SELECT 1 FROM public.sessions WHERE user_id = $1', [user])).rows).toHaveLength(0);
  });

  it('saveSession: a server refusal in the envelope (invalid_product) is server_rejected and creates no row', async () => {
    const user = await newUser(db);
    bindClient(transport, user);
    const before = transport.requests.length;
    const result = await saveSession({ user_id: user, title: 't', duration: 0, product: 'not_a_product' } as never, PROFILE, 'private');
    expect(result).toEqual({ status: 'failed', reason: 'server_rejected' });
    const create = transport.requests.slice(before).filter(r => r.path.endsWith('/rpc/create_session_and_update_usage'));
    expect(create).toHaveLength(1);
    expect(create[0]).toMatchObject({ status: 200, response: { new_session: null, error: 'invalid_product' } });
    expect((await db.query('SELECT 1 FROM public.sessions WHERE user_id = $1', [user])).rows).toHaveLength(0);
  });
});

describe('ownership across users', () => {
  it("another user can neither complete nor read someone else's session", async () => {
    const owner = await newUser(db);
    bindClient(transport, owner);
    const id = await startTake();
    const before = await rowOf(db, id);

    bindClient(transport, await newUser(db));
    const start = transport.requests.length;
    expect(await completeSession(id, completion())).toEqual({ success: false, sessionNotFound: true });
    expect(await completeSession(randomUUID(), completion())).toEqual({ success: false, sessionNotFound: true });
    const refusal = {
      method: 'POST', path: '/rest/v1/rpc/complete_session_v2', status: 200,
      response: { success: false, error: 'session_not_found' },
    };
    expect(transport.requests.slice(start)).toEqual([
      { ...refusal, query: {} },
      { ...refusal, query: {} },
    ]);
    expect(await rowOf(db, id)).toEqual(before);
    expect(await getSessionById(id)).toBeNull();
  });

  it('getSessionById: a transport error throws the user-facing load error, a missing row is null', async () => {
    const user = await newUser(db);
    const down = transportFor(db, req => (req.method === 'GET' ? { networkError: new TypeError('fetch failed') } : undefined));
    bindClient(down, user);
    await expect(getSessionById(randomUUID())).rejects.toThrow('Unable to load this session');
    bindClient(transport, user);
    expect(await getSessionById(randomUUID())).toBeNull();
  });
});

describe('updateSession against the real column grants', () => {
  it('a granted column persists', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    expect(await updateSession(id, { title: 'Renamed take' })).toEqual({ success: true });
    expect((await rowOf(db, id))?.title).toBe('Renamed take');
  });

  it('a metrics write it was once used for (filler_counts) is refused: success=false and the row is unchanged', async () => {
    bindClient(transport, await newUser(db));
    const id = await startTake();
    const before = await rowOf(db, id);
    const result = await updateSession(id, { filler_counts: { um: 1 } } as never);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/permission denied/i);
    expect(await rowOf(db, id)).toEqual(before);
  });

  it("KNOWN GAP (characterised, not endorsed): an update that RLS filters to zero rows reports success", async () => {
    const owner = await newUser(db);
    bindClient(transport, owner);
    const id = await startTake();
    const before = await rowOf(db, id);
    bindClient(transport, await newUser(db));
    // updateSession has no row-count check, so "nothing matched" is indistinguishable from "saved". It has no
    // production caller today; this pins the behaviour so a future caller cannot assume otherwise unnoticed.
    expect(await updateSession(id, { title: 'not yours' })).toEqual({ success: true });
    expect(await rowOf(db, id)).toEqual(before);
  });
});

describe('negative controls: the round-trip assertion goes red on real regressions', () => {
  const runOrdinary = async (database: PGlite, t: PostgrestPglite) => {
    bindClient(t, await newUser(database));
    const id = await startTake();
    const asked = completion();
    const result = await completeSession(id, asked);
    return { result, mismatches: persistedMismatches(await rowOf(database, id), asked) };
  };

  const serverMutants = [
    { name: 'complete_session_v2 stops writing wpm', from: 'wpm           = COALESCE(p_wpm, wpm),', to: 'wpm           = wpm,', expected: ['wpm'] },
    { name: 'complete_session_v2 stops writing filler_counts', from: 'filler_counts = COALESCE(p_filler_counts, filler_counts),', to: 'filler_counts = filler_counts,', expected: ['filler_counts'] },
    { name: 'complete_session_v2 stops writing pause_metrics', from: 'pause_metrics = COALESCE(p_pause_metrics, pause_metrics),', to: 'pause_metrics = pause_metrics,', expected: ['pause_metrics'] },
    { name: 'complete_session_v2 stops writing total_words', from: 'total_words   = COALESCE(p_total_words, total_words),', to: 'total_words   = total_words,', expected: ['total_words'] },
    { name: 'complete_session_v2 stops writing the next action', from: "next_action_signal = CASE WHEN p_status = 'completed' THEN p_next_action ELSE next_action_signal END,", to: 'next_action_signal = next_action_signal,', expected: ['next_action_signal'] },
  ];
  // One isolated shipped chain for the server mutants; the original definition is restored (and re-pinned) before
  // each, so every mutant differs from the shipped v2 by exactly its one line.
  let mutantDb: PGlite;
  let originalV2: string;
  beforeAll(async () => {
    mutantDb = await shippedChain();
    originalV2 = (await mutantDb.query<{ d: string }>('SELECT pg_get_functiondef($1::regprocedure) AS d', [V2_SIGNATURE])).rows[0].d;
  }, 180_000);
  afterAll(async () => { await mutantDb?.close(); });

  for (const mutant of serverMutants) {
    it(`server: ${mutant.name}`, async () => {
      await installV2Mutant(mutantDb, originalV2, mutant.from, mutant.to);
      try {
        const { result, mismatches } = await runOrdinary(mutantDb, transportFor(mutantDb));
        expect(result.success).toBe(true); // the server still REPORTS success…
        expect(mismatches).toEqual(mutant.expected); // …and the round-trip check names exactly the lost metric
      } finally {
        await installV2Mutant(mutantDb, originalV2, null, null);
      }
    }, 60_000);
  }

  it('server: a transcript-write failure swallowed into success is caught by the partial-completion check', async () => {
    const transcriptUpdate = [
      '                UPDATE public.sessions',
      '                SET transcript = p_final_transcript, updated_at = now()',
      '                WHERE id = p_session_id AND user_id = auth.uid();',
    ].join('\n');
    await installV2Mutant(mutantDb, originalV2, transcriptUpdate,
      `                BEGIN\n${transcriptUpdate}\n                EXCEPTION WHEN OTHERS THEN NULL; END;`);
    try {
      // The fault still fires, but the completion now REPORTS success with the metrics kept and no transcript.
      expect(await completionUnderTranscriptFault(mutantDb, transportFor(mutantDb))).toEqual({ success: true, rowUnchanged: false, failedOnFault: false });
    } finally {
      await installV2Mutant(mutantDb, originalV2, null, null);
    }
  }, 60_000);

  it('client: a request that stops carrying p_clarity_score is caught', async () => {
    const dropping = transportFor(db, req => {
      if (!req.path.endsWith('/rpc/complete_session_v2')) return undefined;
      const rest = { ...(req.body as Record<string, unknown>) };
      delete rest.p_clarity_score;
      return { body: rest };
    });
    const { result, mismatches } = await runOrdinary(db, dropping);
    expect(result.success).toBe(true);
    expect(mismatches).toEqual(['clarity_score']);
  });

  it('restored: the database the mutants ran on is back to the shipped code, and passes every check', async () => {
    expect((await mutantDb.query<{ d: string }>('SELECT pg_get_functiondef($1::regprocedure) AS d', [V2_SIGNATURE])).rows[0].d).toBe(originalV2);
    const { result, mismatches } = await runOrdinary(mutantDb, transportFor(mutantDb));
    expect(result.success).toBe(true);
    expect(mismatches).toEqual([]);
    expect(await completionUnderTranscriptFault(mutantDb, transportFor(mutantDb))).toEqual({ success: false, rowUnchanged: true, failedOnFault: true });
  });
});
