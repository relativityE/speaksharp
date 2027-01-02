// @vitest-environment node
//
// #1306 — EXECUTED client↔RPC parity + authorization proof for the REPOINTED get_analytics_summary.
//
// Forward-only clean reset: the analytics RPC now reads the strict FLAT filler_counts (no nested filler_words,
// no transcript_state gate, accuracy series retired). This lean file proves ONLY the load-bearing guarantees
// (the schema-level firewall / prose rejection lives in metrics-only-persistence.integration.test.ts):
//   1. client analytics and the server RPC agree on the SAME flat input (overall stats + top fillers);
//   2. NULL is EXCLUDED (not measured) while `{}` is INCLUDED as a measured zero — both sides agree;
//   3. filler-trend parity, including the minimum-TWO-eligible-measurements gate (1 → none, 2 → trend);
//   4. three or more metrics-only sessions remain available;
//   5. a wrong / unauthenticated identity is rejected (#1096 guard preserved by the redefinition);
//   6. PUBLIC/anon hold no EXECUTE (ACL preserved).
// No `expired` / `not_captured` / `transcript_state` / nested filler_words / transcript fixtures remain.
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { calculateOverallStats, calculateTopFillerWords, calculateFillerWordTrends } from '../../frontend/src/lib/analyticsUtils';
import type { PracticeSession } from '../../frontend/src/types/session';

const M = (f: string) => readFileSync(resolve(process.cwd(), 'backend', 'supabase', 'migrations', f), 'utf8');
const STAGE_A = M('20260816223606_metrics_only_additive_1306.sql');
// #1306 cutover: the analytics RPC repoint to flat filler_counts is ADDITIVE and ships with the cutover (Stage B
// enforcement is not required to make the client↔RPC agree — only the repoint is).
const REPOINT = M('20260817140000_repoint_analytics_summary_flat_1306.sql');
// #1472 increment 3: the current get_analytics_summary — the filler RATE counts OBSERVED evidence only.
const OBSERVED_RATE = M('20261018090000_analytics_summary_observed_filler_rate_1472.sql');

// Criterion 6 (PO 2027-01-02): average pace uses only saved, readable paces measured one way.
const ONE_PACE_METHOD = M('20270102140000_analytics_summary_one_pace_method.sql');

const U = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

// Minimal BEFORE state (mirrors metrics-only-persistence): content columns + auth.uid() = U, then Stage A + B
// give the FINAL metrics-only schema and the repointed get_analytics_summary.
const BOOTSTRAP = `
  DO $r$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  END $r$;
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT '${U}'::uuid $fn$;
  CREATE TABLE public.user_profiles (id uuid PRIMARY KEY, subscription_status text, trial_expires_at timestamptz,
    stripe_subscription_id text, subscription_id text, commercial_trial_granted_at timestamptz);
  CREATE OR REPLACE FUNCTION public.effective_subscription_tier(text, timestamptz, text, text, timestamptz)
    RETURNS text LANGUAGE sql IMMUTABLE AS $fn$ SELECT 'pro'::text $fn$;
  CREATE TABLE public.sessions (
    id uuid PRIMARY KEY, user_id uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz,
    transcript text, ai_suggestions jsonb, ground_truth text, accuracy double precision,
    transcript_state text DEFAULT 'not_captured',
    total_words int, duration int, clarity_score double precision, wpm double precision,
    filler_words jsonb, custom_words text, pause_metrics jsonb, status text, status_reason text,
    title text, engine text, engine_version text, model_name text, device_type text, attribution_status text);
  CREATE TABLE public.user_issue_reports (id uuid PRIMARY KEY, user_id uuid, transcript_excerpt text, note text);
  CREATE FUNCTION public.complete_session(p_session_id uuid, p_status text DEFAULT 'completed',
    p_final_transcript text DEFAULT NULL, p_final_duration integer DEFAULT NULL, p_reason text DEFAULT NULL)
    RETURNS jsonb LANGUAGE sql AS $fn$ SELECT jsonb_build_object('overload','old') $fn$;
`;

let seq = 0;
const sid = () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, '0')}`;

interface Summary {
  overallStats: {
    avgFillerWordsPerMin: string | null; fillerRateContributorCount: number; totalSessions: number;
    chartData: { 'FW/min': string | null }[];
  } & Record<string, unknown>;
  topFillerWords: { word: string; count: number }[];
  fillerWordTrends: Record<string, unknown>;
}

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(BOOTSTRAP);
  await db.exec(STAGE_A);
  await db.exec(REPOINT);
  await db.exec(OBSERVED_RATE);
  return db;
}

const summaryFor = async (db: PGlite, forUser: string): Promise<Summary> =>
  (await db.query<{ s: Summary }>(`SELECT public.get_analytics_summary($1) AS s`, [forUser])).rows[0].s;

const insertRow = (db: PGlite, r: { duration: number; total_words: number | null; clarity_score?: number | null; filler_counts?: unknown }) =>
  r.filler_counts === undefined
    ? db.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,clarity_score) VALUES ($1,$2,'active',$3,$4,$5)`,
        [sid(), U, r.duration, r.total_words, r.clarity_score ?? null])
    : db.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,clarity_score,filler_counts) VALUES ($1,$2,'active',$3,$4,$5,$6)`,
        [sid(), U, r.duration, r.total_words, r.clarity_score ?? null, JSON.stringify(r.filler_counts)]);

const mixedChartRows = async (db: PGlite) => {
  for (const [at, counts] of [['2025-01-03', { um: 3 }], ['2025-01-02', {}], ['2025-01-01', { um: 0 }]] as const) {
    await db.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,created_at,filler_counts) VALUES ($1,$2,'active',60,120,$3,$4)`,
      [sid(), U, `${at}T00:00:00Z`, JSON.stringify(counts)]);
  }
};

// The client-side equivalent of a seeded row — a metrics-only PracticeSession with FLAT filler_counts.
const clientSession = (over: Partial<PracticeSession>): PracticeSession => ({
  id: sid(), user_id: U, created_at: '2025-01-01T00:00:00Z', duration: 60, ...over,
} as unknown as PracticeSession);

describe('#1306 get_analytics_summary — client↔RPC parity on flat filler_counts', () => {
  let db: PGlite;
  const seedRows = [
    { duration: 60, total_words: 120, clarity_score: 0.9, filler_counts: { um: 3, uh: 1 } },
    { duration: 60, total_words: 120, clarity_score: 0.8, filler_counts: { um: 2, like: 4 } },
  ];

  beforeAll(async () => {
    db = await freshDb();
    for (const r of seedRows) await insertRow(db, r);
  });

  // #38 (PO 2026-12-23): the app's rate counts um, uh, ah and "you know"; the RPC still sums every tracked key. The two
  // differ by exactly the uncounted words, which is why `useAnalytics` never shows the RPC's average.
  it('1. filler rate: the client counts only the review words, the RPC every tracked word, and they differ by exactly the rest', async () => {
    const rpc = await summaryFor(db, U);
    const client = calculateOverallStats(seedRows.map(r => clientSession(r)));
    // All 10 fillers over 2.0 min → 5.0/min; without the 4 "like" → 6 over 2.0 min → 3.0/min.
    expect(rpc.overallStats.avgFillerWordsPerMin).toBe('5.0');
    expect(client.avgFillerWordsPerMin).toBe('3.0');
    expect(rpc.overallStats.fillerRateContributorCount).toBe(2);
  });

  it('1b. with only the review words saved, the RPC and the client still agree', async () => {
    const counted = await freshDb();
    const rows = [
      { duration: 60, total_words: 120, filler_counts: { um: 3, uh: 1 } },
      { duration: 60, total_words: 120, filler_counts: { ah: 1, you_know: 3 } },
    ];
    for (const r of rows) await insertRow(counted, r);
    const rpc = await summaryFor(counted, U);
    // 8 fillers over 2.0 min → 4.0/min on both sides.
    expect(rpc.overallStats.avgFillerWordsPerMin).toBe('4.0');
    expect(calculateOverallStats(rows.map(r => clientSession(r))).avgFillerWordsPerMin).toBe('4.0');
  });

  it('2. top filler words + trend parity (>=2 eligible → a trend), between the RPC and the client', async () => {
    const rpc = await summaryFor(db, U);
    const clientTop = calculateTopFillerWords(seedRows.map(r => clientSession(r)));
    const clientTrends = calculateFillerWordTrends(seedRows.map(r => clientSession(r)));
    // Summed: um=5, like=4, uh=1 → both surface um first and 'like' as runner-up.
    expect(clientTop[0]).toEqual({ word: 'um', count: 5 });
    expect(rpc.topFillerWords[0].word).toBe('um');
    expect(Number(rpc.topFillerWords[0].count)).toBe(5);
    expect(clientTop.map(t => t.word)).toContain('like');
    expect(rpc.topFillerWords.map(t => t.word)).toContain('like');
    // Two eligible measurements → BOTH produce a non-empty trend.
    expect(Object.keys(clientTrends).length).toBeGreaterThan(0);
    expect(Object.keys(rpc.fillerWordTrends).length).toBeGreaterThan(0);
  });

  it('3. the minimum-two-measurements trend gate: ONE eligible session yields NO trend on both sides', async () => {
    const one = await freshDb();
    await insertRow(one, { duration: 60, total_words: 120, filler_counts: { um: 3 } });
    const rpc = await summaryFor(one, U);
    const client = calculateFillerWordTrends([clientSession({ duration: 60, total_words: 120, filler_counts: { um: 3 } })]);
    expect(Object.keys(client).length).toBe(0);
    expect(Object.keys(rpc.fillerWordTrends).length).toBe(0);
  });

  // #1472 increment 3 (plan 6102829932, Sam 6243872053): the parity casualty, rewritten. {} is NOT a measured zero.
  it('4. only OBSERVED evidence enters the rate: {um:6} + {} + NULL → 6.0/min from ONE contributor, RPC and client agree', async () => {
    const mix = await freshDb();
    await insertRow(mix, { duration: 60, total_words: 120, filler_counts: { um: 6 } }); // observed
    await insertRow(mix, { duration: 60, total_words: 120, filler_counts: {} });         // NOT a measured zero
    await insertRow(mix, { duration: 60, total_words: 120, filler_counts: undefined });  // NULL — not measured
    const rpc = await summaryFor(mix, U);
    const client = calculateOverallStats([
      clientSession({ duration: 60, total_words: 120, filler_counts: { um: 6 } }),
      clientSession({ duration: 60, total_words: 120, filler_counts: {} }),
      clientSession({ duration: 60, total_words: 120 }), // filler_counts absent → NULL
    ]);
    // Denominator = the ONE observed row (1.0 min): 6 / 1.0 = 6.0/min. Under the old gate {} dragged this to 3.0.
    expect(rpc.overallStats.avgFillerWordsPerMin).toBe('6.0');
    expect(client.avgFillerWordsPerMin).toBe('6.0');
    expect(rpc.overallStats.fillerRateContributorCount).toBe(1);
  });

  it('4b. an all-zero map, an empty map and a malformed map are all excluded; with no observed row the rate is absent, never 0.0', async () => {
    const none = await freshDb();
    await insertRow(none, { duration: 60, total_words: 120, filler_counts: { um: 0 } }); // all-zero: unobservable
    await insertRow(none, { duration: 60, total_words: 120, filler_counts: {} });
    // A malformed map cannot be stored (the #1306 filler_counts constraint rejects it), so it is a client-only case.
    const rpc = await summaryFor(none, U);
    const client = calculateOverallStats([
      clientSession({ duration: 60, total_words: 120, filler_counts: { um: 0 } }),
      clientSession({ duration: 60, total_words: 120, filler_counts: {} }),
      clientSession({ duration: 60, total_words: 120, filler_counts: { um: 'two' } as never }),
    ]);
    expect(rpc.overallStats.avgFillerWordsPerMin).toBeNull();
    expect(client.avgFillerWordsPerMin).toBeNull();
    expect(rpc.overallStats.fillerRateContributorCount).toBe(0);
  });

  it('4c. chart: an observed take plots its rate; {} and an all-zero map plot an omitted point (null), RPC and client agree', async () => {
    const chart = await freshDb();
    await mixedChartRows(chart);
    const rpc = await summaryFor(chart, U);
    const client = calculateOverallStats([
      clientSession({ created_at: '2025-01-03T00:00:00Z', duration: 60, total_words: 120, filler_counts: { um: 3 } }),
      clientSession({ created_at: '2025-01-02T00:00:00Z', duration: 60, total_words: 120, filler_counts: {} }),
      clientSession({ created_at: '2025-01-01T00:00:00Z', duration: 60, total_words: 120, filler_counts: { um: 0 } }),
    ]);
    const rpcPoints = rpc.overallStats.chartData.map((d) => (d['FW/min'] === null ? null : Number(d['FW/min'])));
    const clientPoints = client.chartData.map((d) => (d['FW/min'] === null ? null : Number(d['FW/min'])));
    expect(rpcPoints.filter((v) => v !== null)).toEqual([3]);
    expect(rpcPoints.filter((v) => v === null)).toHaveLength(2);
    expect(clientPoints.filter((v) => v !== null)).toEqual([3]);
    expect(clientPoints.filter((v) => v === null)).toHaveLength(2);
  });

  it('4e. chart boundary (Sam 1792314330): observed counts with ZERO duration plot an omitted point on both sides, not 0.00', async () => {
    const zero = await freshDb();
    await zero.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,filler_counts) VALUES ($1,$2,'active',0,120,$3)`,
      [sid(), U, JSON.stringify({ um: 4 })]);
    const rpc = await summaryFor(zero, U);
    const client = calculateOverallStats([clientSession({ duration: 0, total_words: 120, filler_counts: { um: 4 } })]);
    expect(rpc.overallStats.chartData.map((d) => d['FW/min'])).toEqual([null]);
    expect(client.chartData.map((d) => d['FW/min'])).toEqual([null]);
    // Documented residual, NOT claimed as a correction here: the AVERAGE adds such a row's fillers with zero time on
    // BOTH sides alike (same pre-existing behaviour as the previous body), so its parity holds but its meaning is the
    // numerator's; a duration-gated average numerator would be a separate, explicitly selected change.
    expect(rpc.overallStats.avgFillerWordsPerMin).toBe(client.avgFillerWordsPerMin);
  });

  it('4f. chart boundary, NULL duration (Sam 1792315940): observed counts with NO duration plot an omitted point on both sides', async () => {
    const nul = await freshDb();
    await nul.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,filler_counts) VALUES ($1,$2,'active',NULL,120,$3)`,
      [sid(), U, JSON.stringify({ um: 4 })]);
    const rpc = await summaryFor(nul, U);
    const client = calculateOverallStats([clientSession({ duration: null as never, total_words: 120, filler_counts: { um: 4 } })]);
    expect(rpc.overallStats.chartData.map((d) => d['FW/min'])).toEqual([null]);
    expect(client.chartData.map((d) => d['FW/min'])).toEqual([null]);
    expect(rpc.overallStats.avgFillerWordsPerMin).toBe(client.avgFillerWordsPerMin);
  });

  it('4g. DOCUMENTED RESIDUAL (not corrected here): mixed history — a zero-duration observed row still adds its fillers to the average numerator on BOTH sides', async () => {
    const mixed = await freshDb();
    await insertRow(mixed, { duration: 60, total_words: 120, filler_counts: { um: 3 } });
    await insertRow(mixed, { duration: 0, total_words: 120, filler_counts: { um: 3 } });
    const rpc = await summaryFor(mixed, U);
    const client = calculateOverallStats([
      clientSession({ duration: 60, total_words: 120, filler_counts: { um: 3 } }),
      clientSession({ duration: 0, total_words: 120, filler_counts: { um: 3 } }),
    ]);
    // 6 fillers over the ONE timed minute → 6.0, identical on both sides (pre-existing numerator behaviour, kept explicit).
    expect(rpc.overallStats.avgFillerWordsPerMin).toBe('6.0');
    expect(client.avgFillerWordsPerMin).toBe('6.0');
  });

  it('4d. non-filler outputs, top filler words and trend windows are unchanged by the observed-rate gate', async () => {
    const before = new PGlite();
    await before.exec(BOOTSTRAP); await before.exec(STAGE_A); await before.exec(REPOINT);
    const after = await freshDb();
    for (const target of [before, after]) {
      await insertRow(target, { duration: 60, total_words: 120, clarity_score: 0.9, filler_counts: { um: 3, uh: 1 } });
      await insertRow(target, { duration: 90, total_words: 150, clarity_score: 0.8, filler_counts: {} });
      await insertRow(target, { duration: 30, total_words: 40, filler_counts: undefined });
    }
    const [old, cur] = [await summaryFor(before, U), await summaryFor(after, U)];
    const nonFiller = (s: Summary) => Object.fromEntries(Object.entries(s.overallStats)
      .filter(([k]) => !['avgFillerWordsPerMin', 'fillerRateContributorCount', 'chartData'].includes(k)));
    expect(nonFiller(cur)).toEqual(nonFiller(old));
    expect(cur.topFillerWords).toEqual(old.topFillerWords);
    expect(cur.fillerWordTrends).toEqual(old.fillerWordTrends);
    // Only the rate moved: 4 fillers over the ONE observed minute, not over the 2.5 eligible minutes before.
    expect(old.overallStats.avgFillerWordsPerMin).toBe('1.6');
    expect(cur.overallStats.avgFillerWordsPerMin).toBe('4.0');
  });

  it('5. three or more metrics-only sessions remain available (retention regression)', async () => {
    const three = await freshDb();
    await insertRow(three, { duration: 60, total_words: 120, filler_counts: { um: 1 } });
    await insertRow(three, { duration: 60, total_words: 120, filler_counts: { uh: 2 } });
    await insertRow(three, { duration: 60, total_words: 120, filler_counts: {} });
    const rpc = await summaryFor(three, U);
    expect(rpc.overallStats.totalSessions).toBeGreaterThanOrEqual(3);
  });
});

describe('#1306 get_analytics_summary — authorization preserved by the redefined function', () => {
  it('6a. rejects a wrong identity and an unauthenticated caller', async () => {
    const db = await freshDb();
    // auth.uid() = U; requesting OTHER is a foreign read → rejected.
    await expect(summaryFor(db, OTHER)).rejects.toThrow(/Unauthorized/i);
    // Unidentified caller: auth.uid() → NULL.
    await db.exec(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;`);
    await expect(summaryFor(db, U)).rejects.toThrow(/Unauthorized/i);
    await expect(db.query(`SELECT public.get_analytics_summary(NULL)`)).rejects.toThrow(/Unauthorized/i);
  });

  it('6b. EXECUTE ACL: authenticated + service_role granted; anon + PUBLIC revoked', async () => {
    const db = await freshDb();
    const acl = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.role_routine_grants
       WHERE routine_name = 'get_analytics_summary' AND privilege_type = 'EXECUTE'`,
    );
    const grantees = acl.rows.map(r => r.grantee);
    expect(grantees).toContain('authenticated');
    expect(grantees).toContain('service_role');
    expect(grantees).not.toContain('anon');
    expect(grantees).not.toContain('PUBLIC');
  });
});

describe('criterion 6: the all-session average pace, on both sides of the 20/21-session switch', () => {
  type Row = { words: number | null; wpm: number | null; seconds?: number; marks?: unknown };
  const PAUSES = { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 2 };
  const speech = (speechSpanSeconds: unknown) => ({ ...PAUSES, speechSpanSeconds });
  /** 120 words in 60 s of speech inside a 90 s recording: 120 words a minute, not 80. */
  const fresh: Row = { words: 120, wpm: 120, seconds: 90, marks: speech(60) };
  const old: Row = { words: 120, wpm: 80, seconds: 90, marks: PAUSES };
  const noPace: Row = { words: 120, wpm: null, seconds: 90, marks: null };
  const times = (n: number, row: Row) => Array.from({ length: n }, () => row);

  /** As installed since the payment wall: the summary body under its private name, called by its wrapper. One database each way, emptied between cases. */
  const databases = new Map<boolean, Promise<PGlite>>();
  async function installed(migrated = true): Promise<PGlite> {
    const db = await (databases.get(migrated) ?? databases.set(migrated, install(migrated)).get(migrated)!);
    await db.exec('DELETE FROM public.sessions');
    return db;
  }
  async function install(migrated: boolean): Promise<PGlite> {
    const db = await freshDb();
    await db.exec(`ALTER FUNCTION public.get_analytics_summary(uuid) RENAME TO get_analytics_summary__unguarded;
      REVOKE ALL ON FUNCTION public.get_analytics_summary__unguarded(uuid) FROM PUBLIC, anon, authenticated, service_role;
      CREATE FUNCTION public.get_analytics_summary(p_user_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
        AS $w$ BEGIN RETURN public.get_analytics_summary__unguarded(p_user_id); END $w$;`);
    if (migrated) await db.exec(ONE_PACE_METHOD);
    return db;
  }
  /** Rows newest first: the same takes through the database summary and through the app's own average. */
  async function both(rows: Row[], migrated = true) {
    const db = await installed(migrated);
    const at = (i: number) => new Date(Date.UTC(2026, 0, 40 - i)).toISOString();
    for (const [i, r] of rows.entries()) {
      await db.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,wpm,pause_metrics,created_at) VALUES ($1,$2,'completed',$3,$4,$5,$6,$7)`,
        [sid(), U, r.seconds ?? 60, r.words, r.wpm, r.marks === undefined ? null : JSON.stringify(r.marks), at(i)]);
    }
    // Another person's takes never count.
    await db.query(`INSERT INTO public.sessions (id,user_id,status,duration,total_words,wpm,created_at) VALUES ($1,$2,'completed',60,300,300,now())`, [sid(), OTHER]);
    const { overallStats } = await summaryFor(db, U);
    const client = calculateOverallStats(rows.map((r, i) => clientSession({ duration: r.seconds ?? 60, total_words: r.words, wpm: r.wpm, pause_metrics: r.marks, created_at: at(i) } as never)));
    return { server: { pace: overallStats.avgWpm, sessions: overallStats.wpmContributorCount, method: overallStats.paceMethod }, client: { pace: client.averageWPM, sessions: client.paceSessionCount }, overallStats };
  }

  it.each([20, 21])('%i sessions: 120 words in 60 s of speech inside 90 s is 120 words a minute on both sides', async (n) => {
    const { server, client } = await both(times(n, fresh));
    expect(server).toEqual({ pace: 120, sessions: n, method: 'speech_span' });
    expect(client).toEqual({ pace: 120, sessions: n });
  });
  it('CASUALTY: without this migration the same 21 sessions average 80', async () => {
    const { server } = await both(times(21, fresh), false);
    expect(server).toEqual({ pace: 80, sessions: 21, method: undefined });
  });
  it.each<[string, Row[], number | null, number, string | null]>([
    ['a take with words and no pace does not count', [noPace, ...times(20, fresh)], 120, 20, 'speech_span'],
    ['newest measured the new way: older takes are left out', [...times(3, fresh), ...times(18, old)], 120, 3, 'speech_span'],
    ['newest measured the old way: newer-style takes are left out', [old, ...times(20, fresh)], 80, 1, 'whole_recording'],
    ['only older takes: unchanged', times(21, old), 80, 21, 'whole_recording'],
    ['a speech length the take cannot have, or one that is not a number, is not readable', [{ ...fresh, marks: speech(96) }, { ...fresh, marks: speech('60') }, { ...fresh, marks: speech(0) }, { ...fresh, marks: speech(null) }, { ...fresh, marks: [1] }, ...times(16, old)], 80, 16, 'whole_recording'],
    ['a speech length exactly 5 s over is still readable', times(21, { ...fresh, marks: speech(95) }), 120, 21, 'speech_span'],
    ['no readable pace at all: no number', times(21, noPace), null, 0, null],
    ['a short take does not outweigh a long one', [{ words: 40, wpm: 240, seconds: 10 }, { words: 110, wpm: 60, seconds: 110 }], 75, 2, 'whole_recording'],
    ['zero words or a zero pace never counts', [{ ...fresh, words: 0 }, { ...fresh, wpm: 0 }, { ...fresh, words: null }, fresh], 120, 1, 'speech_span'],
  ])('%s', async (_name, rows, pace, sessions, method) => {
    const { server, client } = await both(rows);
    expect(server).toEqual({ pace, sessions, method });
    expect(client).toEqual({ pace, sessions });
  });
  it('changes nothing else in the summary, and keeps the body closed to every API role', async () => {
    const rows = [...times(2, fresh), ...times(19, old)];
    const [before, after] = [await both(rows, false), await both(rows)];
    const kept = Object.fromEntries(Object.entries(before.overallStats).filter(([key]) => !['avgWpm', 'wpmContributorCount'].includes(key)));
    expect(after.overallStats).toMatchObject(kept);
    expect(Object.keys(after.overallStats).filter((key) => !(key in before.overallStats))).toEqual(['paceMethod']);
    const db = await installed();
    const { rows: [acl] } = await db.query(`SELECT bool_or(has_function_privilege(r, 'public.get_analytics_summary__unguarded(uuid)', 'EXECUTE')) AS open FROM unnest(ARRAY['anon','authenticated','service_role']) r`);
    expect(acl).toEqual({ open: false });
    await expect(summaryFor(db, OTHER)).rejects.toThrow(/Unauthorized/);
  });
});
