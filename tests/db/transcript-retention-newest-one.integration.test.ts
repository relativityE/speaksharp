// @vitest-environment node
//
// NEWEST-ONE TRANSCRIPT RETENTION — the corrected contract, executed against the REAL migrations.
//
// The product requirement is that a user keeps the transcript of their newest completed session only.
// The shipped implementation retained the newest TWO. This drives the forward-only correction the same
// way `retention-contract-shipped` drives the shipped one: real migration files, real functions, nothing
// simulated. A stub here would prove a rule nobody runs, which is the failure that let the newest-two
// contract ship untested through nine production-proof attempts.
//
// The correction moves five objects together, because the policy is encoded in five places and the
// coordinator hard-raises on an unexpected version. That is deliberate design — a partial change fails
// loudly rather than half-applying — and it is asserted here rather than assumed.
import { describe, it, expect, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const M = (f: string) => readFileSync(resolve(process.cwd(), 'backend', 'supabase', 'migrations', f), 'utf8');
const PHASE2 = M('20260309000000_phase2_integration.sql');
const TRANSCRIPT_STATE = M('20260801000000_sessions_transcript_state.sql');
const NEWEST_TWO = M('20260803000000_transcript_retention_newest_two.sql');
const PROGRESS_EVALS = M('20260731120000_session_progress_evaluations.sql');
const CONVERGE = M('20260804000000_transcript_retention_converge_on_save.sql');
const PREFLIGHT = M('20260805000000_transcript_retention_preflight.sql');
const COMPLETE_V2 = M('20260819120000_complete_session_v2_atomic_retention_1314.sql');
/** The correction under test. Applied AFTER the shipped ones, exactly as Production would run it. */
const NEWEST_ONE = M('20260908120000_transcript_retention_newest_one.sql');
/** #1258 P0 — the forward-only correction that replaced the superuser-only trigger bypass. */
const NO_SUPERUSER_EXPIRY = M('20261013120000_retention_expiry_without_superuser_1258.sql');

// Execute the exact sessions-column ALTER from the historical migration in the legacy-row casualty.
// The rest of phase2 owns unrelated tables/functions whose dependencies are outside this focused DB.
const PHASE2_SESSION_COLUMNS = PHASE2.match(
    /ALTER TABLE public\.sessions\s+ADD COLUMN IF NOT EXISTS idempotency_key[\s\S]*?status TEXT DEFAULT 'active';/,
)?.[0];
if (!PHASE2_SESSION_COLUMNS) throw new Error('phase2 sessions-column migration block not found');

const U = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const BOOTSTRAP = `
  DO $r$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  END $r$;
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  INSERT INTO auth.users (id) VALUES ('${U}'), ('${OTHER}');
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT '${U}'::uuid $fn$;
  CREATE TABLE public.user_profiles (
    id uuid PRIMARY KEY, subscription_status text, trial_expires_at timestamptz,
    stripe_subscription_id text, subscription_id text, commercial_trial_granted_at timestamptz,
    trial_started_at timestamptz, updated_at timestamptz);
  INSERT INTO public.user_profiles (id, subscription_status) VALUES ('${U}', 'pro'), ('${OTHER}', 'pro');
  CREATE OR REPLACE FUNCTION public.effective_subscription_tier(text, timestamptz, text, text, timestamptz)
    RETURNS text LANGUAGE sql IMMUTABLE AS $fn$ SELECT 'pro'::text $fn$;
  CREATE TABLE public.sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES auth.users(id),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz,
    transcript text,
    total_words int, duration int, filler_counts jsonb,
    idempotency_key uuid, expires_at timestamptz, engine_version text, model_name text, device_type text,
    status text,
    next_action_signal jsonb, status_reason text, clarity_score double precision,
    wpm double precision, pause_metrics jsonb
  );
`;

async function seedSession(
    db: PGlite, userId: string, createdAt: string, transcript: string | null, words: number,
    status: string = 'completed',
) {
    const res = await db.query<{ id: string }>(
        `INSERT INTO public.sessions (user_id, created_at, transcript, total_words, duration, filler_counts, status)
         VALUES ($1, $2::timestamptz, $3, $4, 60, '{"um": 2}'::jsonb, $5) RETURNING id`,
        [userId, createdAt, transcript, words, status],
    );
    return res.rows[0].id;
}

async function freshDb(): Promise<PGlite> {
    const db = new PGlite();
    await db.exec(BOOTSTRAP);
    await db.exec(TRANSCRIPT_STATE);
    await db.exec(NEWEST_TWO);
    await db.exec(PROGRESS_EVALS);
    await db.exec(CONVERGE);
    await db.exec(PREFLIGHT);
    await db.exec(COMPLETE_V2);
    // ...and then the correction, in migration order.
    await db.exec(NEWEST_ONE);
    await db.exec(NO_SUPERUSER_EXPIRY);
    // Policy mechanics in this suite run only after the explicit post-test activation boundary.
    await db.query('SELECT public.activate_transcript_retention_newest_one()');
    return db;
}

/**
 * Durable terminal evidence, which the coordinator requires before it will expire anything.
 *
 * `eligible = false` deliberately. The coordinator's gate is only that `attribution_status` is not
 * `'pending'` — it asks whether the evaluation SETTLED, not whether the session qualified for comparison.
 * An eligible row would additionally have to carry a full engine identity and verified attribution under
 * `spe_eligible_payload`, which is a different subject and would make this helper assert things the
 * retention contract does not depend on.
 */
async function giveTerminalEvidence(db: PGlite, sessionIds: string[], userId: string) {
    for (const id of sessionIds) {
        await db.query(
            `INSERT INTO public.session_progress_evaluations
               (session_id, user_id, formula_version, attribution_status,
                duration_seconds, word_count, clarity_evidence_available, eligible, exclusion_reasons)
             VALUES ($1, $2, 'clarity_v1', 'attributed', 60, 100, true, false,
                     ARRAY['unverified_attribution'])`,
            [id, userId],
        );
    }
}

/**
 * #1436 — STAGE THE ARMING SIGNAL THIS SUITE'S SUBJECT PRESUPPOSES.
 *
 * Newest-one applies to a user only once a completed post-rollout save has ARMED them, so an unarmed
 * user's convergence is a no-op that reports `deferred`. This suite's subject is the coordinator —
 * ranking, expiry, idempotence, the evidence gate — all of which begin after that point, so the
 * arming is staged here rather than derived.
 *
 * It calls the same function the two save paths call. It does NOT fabricate a save: arming used to
 * come from a row-shape trigger, which is precisely why every fixture in this file armed itself
 * merely by being seeded, and why none of them ever exercised the boundary. That boundary is proven
 * on its own terms in `transcript-retention-writer-atomicity.integration.test.ts` — casualties A–D
 * (only a completed post-rollout save arms) and F/G (a save arms iff it retained its text).
 */
const armRetention = (db: PGlite, userId: string) =>
    db.query('SELECT public.arm_transcript_retention_for_save($1, NULL)', [userId]);

type Row = { id: string; transcript_state: string; has_text: boolean; total_words: number | null; filler_counts: unknown };
const readAll = async (db: PGlite, userId: string) => (await db.query<Row>(
    `SELECT id, transcript_state, (transcript IS NOT NULL) AS has_text, total_words, filler_counts
     FROM public.sessions WHERE user_id = $1 ORDER BY created_at ASC`, [userId],
)).rows;

describe('newest-ONE transcript retention, executed against the real migrations', () => {
    let db: PGlite;
    let oldest: string; let middle: string; let newest: string;

    beforeEach(async () => {
        db = await freshDb();
        oldest = await seedSession(db, U, '2026-08-01T10:00:00Z', 'the first session transcript', 100);
        middle = await seedSession(db, U, '2026-08-02T10:00:00Z', 'the second session transcript', 200);
        newest = await seedSession(db, U, '2026-08-03T10:00:00Z', 'the third session transcript', 300);
        // Before any evidence lands: persisting an evaluation converges through
        // `trg_spe_converge_retention`, so a user armed afterwards would be armed too late to matter.
        await armRetention(db, U);
    });

    it('the policy marker moved, and every pinning check moved with it', async () => {
        // The marker is pinned by two independent fail-closed checks. If only the threshold had changed,
        // the coordinator and the preflight would RAISE — which is the design working, and is why the
        // correction cannot be a one-line edit.
        const v = await db.query<{ v: string }>('SELECT public.transcript_retention_policy_version() AS v');
        expect(v.rows[0].v).toBe('newest_one_v1');

        // Neither pinning caller raises on the new version.
        await expect(db.query('SELECT public.converge_transcript_retention($1)', [U])).resolves.toBeTruthy();
        await expect(db.query(`SELECT public.transcript_retention_preflight('single_user', $1)`, [U]))
            .resolves.toBeTruthy();
    });

    it('CASUALTY: the read helper selects the second-newest AND the oldest', async () => {
        // Under newest-two this returned the oldest alone. The second-newest joining it IS the change.
        const res = await db.query<{ session_id: string }>(
            'SELECT session_id FROM public.transcript_sessions_to_expire($1)', [U],
        );
        expect(new Set(res.rows.map((r) => r.session_id))).toEqual(new Set([oldest, middle]));
    });

    it('CASUALTY: after convergence only the NEWEST transcript remains readable', async () => {
        await giveTerminalEvidence(db, [oldest, middle], U);
        await db.query('SELECT public.converge_transcript_retention($1)', [U]);

        const rows = await readAll(db, U);
        expect(rows.map((r) => ({ state: r.transcript_state, text: r.has_text }))).toEqual([
            { state: 'expired', text: false },   // oldest
            { state: 'expired', text: false },   // second-newest — the behaviour change
            { state: 'available', text: true },  // newest
        ]);

        const tombstones = (await db.query<{ session_id: string; transcript: string }>(
            `SELECT session_id, transcript FROM public.transcript_retention_tombstones
             WHERE user_id = $1 ORDER BY session_id`, [U],
        )).rows;
        expect(new Set(tombstones.map((r) => r.session_id)), 'every removal has a reversible tombstone')
            .toEqual(new Set([oldest, middle]));
        expect(tombstones.every((r) => r.transcript.trim().length > 0), 'the tombstone preserves exact text')
            .toBe(true);
    });

    it('CASUALTY: a delayed evaluation cannot let an active recovery outrank and expire the saved take', async () => {
        // The active row is newer and carries text, but it is not yet a completed save. The evaluation
        // insert below exercises the REAL trigger path: without the completed-status predicate, the
        // active row ranks first and this legitimate completed save is selected for expiry as rank 2.
        const completed = await seedSession(
            db, OTHER, '2026-08-01T10:00:00Z', 'the take the user already saved', 100, 'completed',
        );
        const activeRecovery = await seedSession(
            db, OTHER, '2026-08-02T10:00:00Z', 'a recovery that has not completed', 120, 'active',
        );
        await armRetention(db, OTHER);

        await giveTerminalEvidence(db, [completed], OTHER);

        const rows = (await db.query<{ id: string; transcript: string | null; transcript_state: string }>(
            `SELECT id, transcript, transcript_state FROM public.sessions
             WHERE id = ANY($1) ORDER BY created_at ASC`, [[completed, activeRecovery]],
        )).rows;
        expect(rows.map((row) => ({ id: row.id, hasText: row.transcript !== null, state: row.transcript_state })))
            .toEqual([
                { id: completed, hasText: true, state: 'available' },
                { id: activeRecovery, hasText: true, state: 'available' },
            ]);
    });

    it('CASUALTY: the mutation ranks completed saves only when an active recovery is newest', async () => {
        // This calls the destructive mutation directly. The read helper has its own completed-only
        // predicate, so a coordinator-path test cannot prove that the mutation's three independent
        // rankings preserve the same eligibility rule.
        const olderCompleted = await seedSession(
            db, OTHER, '2026-08-01T10:00:00Z', 'the older completed save', 100, 'completed',
        );
        const newerCompleted = await seedSession(
            db, OTHER, '2026-08-02T10:00:00Z', 'the newest completed save', 120, 'completed',
        );
        const activeRecovery = await seedSession(
            db, OTHER, '2026-08-03T10:00:00Z', 'an active recovery is not a save', 140, 'active',
        );

        const result = (await db.query<{ r: { expired_count: number; has_more: boolean } }>(
            'SELECT public.expire_transcripts_newest_one($1, 10) AS r', [OTHER],
        )).rows[0].r;

        expect(result).toEqual(expect.objectContaining({ expired_count: 1, has_more: false }));
        const rows = (await db.query<{ id: string; transcript: string | null; transcript_state: string }>(
            `SELECT id, transcript, transcript_state FROM public.sessions
             WHERE id = ANY($1) ORDER BY created_at ASC`,
            [[olderCompleted, newerCompleted, activeRecovery]],
        )).rows;
        expect(rows.map((row) => ({ id: row.id, hasText: row.transcript !== null, state: row.transcript_state })))
            .toEqual([
                { id: olderCompleted, hasText: false, state: 'expired' },
                { id: newerCompleted, hasText: true, state: 'available' },
                { id: activeRecovery, hasText: true, state: 'available' },
            ]);
    });

    it('CASUALTY: a transcript saved before the status column is classified and participates in newest-one', async () => {
        const legacyDb = new PGlite();
        // Start with the same focused schema minus `status`: this is the shape that existed when the
        // 20251219000000 writer persisted transcripts. The row is inserted before executing the exact
        // status-column ALTER from 20260309000000, so the casualty covers migration history, not a
        // post-migration fixture pretending to be old.
        await legacyDb.exec(BOOTSTRAP.replace(
            `idempotency_key uuid, expires_at timestamptz, engine_version text, model_name text, device_type text,
    status text,`,
            '',
        ));
        const legacyRows = (await legacyDb.query<{ id: string; total_words: number | null }>(
            `INSERT INTO public.sessions
               (user_id, created_at, transcript, total_words, duration, filler_counts)
             VALUES
               ($1, '2026-04-18T10:00:00Z', 'a pre-status save with a measured count', 90, 60, '{}'::jsonb),
               ($1, '2026-04-19T10:00:00Z', 'a pre-status save with a zero count', 0, 60, '{}'::jsonb),
               ($1, '2026-04-20T10:00:00Z', 'a pre-status save with no count', NULL, 60, '{}'::jsonb)
             RETURNING id, total_words`,
            [U],
        )).rows;
        const [legacyMeasured, legacyZero, legacyNull] = legacyRows.map((row) => row.id);
        expect(legacyRows.map((row) => row.total_words)).toEqual([90, 0, null]);

        await legacyDb.exec(PHASE2_SESSION_COLUMNS);
        const defaulted = (await legacyDb.query<{
            status: string; idempotency_key: string | null; expires_at: string | null;
        }>(`SELECT status, idempotency_key, expires_at FROM public.sessions
            WHERE id = ANY($1) ORDER BY created_at ASC`, [legacyRows.map((row) => row.id)])).rows;
        expect(defaulted).toEqual([
            { status: 'active', idempotency_key: null, expires_at: null },
            { status: 'active', idempotency_key: null, expires_at: null },
            { status: 'active', idempotency_key: null, expires_at: null },
        ]);

        // Control: a real post-status active row carries the lifecycle metadata introduced with the
        // column. The historical classifier must not turn an in-progress recovery into a completed save.
        const active = (await legacyDb.query<{ id: string }>(
            `INSERT INTO public.sessions
               (user_id, created_at, transcript, total_words, duration, filler_counts,
                idempotency_key, expires_at, status)
             VALUES ($1, '2026-08-02T10:00:00Z', 'an active recovery', 30, 20, '{}'::jsonb,
                     gen_random_uuid(), '2026-08-02T11:00:00Z', 'active')
             RETURNING id`,
            [U],
        )).rows[0].id;

        // Discriminating control: a post-status direct insert can look exactly like a historical row
        // (both lifecycle markers omitted), and its caller-writable created_at can be backdated. Only
        // the explicit service-role classification may distinguish it from the legacy cohort.
        const postStatusLookalike = (await legacyDb.query<{ id: string }>(
            `INSERT INTO public.sessions
               (user_id, created_at, transcript, total_words, duration, filler_counts, status)
             VALUES ($1, '2026-02-02T11:00:00Z', 'a post-status active lookalike', 30, 20, '{}'::jsonb, 'active')
             RETURNING id`,
            [U],
        )).rows[0].id;

        await legacyDb.exec(TRANSCRIPT_STATE);
        await legacyDb.exec(NEWEST_TWO);
        await legacyDb.exec(PROGRESS_EVALS);
        await legacyDb.exec(CONVERGE);
        await legacyDb.exec(PREFLIGHT);
        await legacyDb.exec(COMPLETE_V2);

        // Apply the real correction after both indistinguishable shapes exist. It must not infer
        // provenance from either created_at value.
        await legacyDb.exec(NEWEST_ONE);
        await expect(legacyDb.query('SELECT public.activate_transcript_retention_newest_one()'))
            .rejects.toThrow(/4 ambiguous legacy session\(s\) require explicit classification/);

        for (const legacyId of [legacyMeasured, legacyZero, legacyNull]) {
            await legacyDb.query(
                `SELECT public.classify_transcript_retention_legacy_session($1, 'completed', $2)`,
                [legacyId, `audit://pre-status-writer/${legacyId}`],
            );
        }
        await legacyDb.query(
            `SELECT public.classify_transcript_retention_legacy_session($1, 'active', $2)`,
            [postStatusLookalike, `audit://post-status-direct-insert/${postStatusLookalike}`],
        );

        const classified = (await legacyDb.query<{ id: string; status: string }>(
            `SELECT id, status FROM public.sessions
             WHERE id = ANY($1) ORDER BY created_at ASC`,
            [[...legacyRows.map((row) => row.id), active, postStatusLookalike]],
        )).rows;
        expect(classified.map((row) => row.status)).toEqual([
            'active', 'completed', 'completed', 'completed', 'active',
        ]);

        const decisions = (await legacyDb.query<{ session_id: string; classification: string }>(
            `SELECT session_id, classification
             FROM public.transcript_retention_legacy_classifications
             ORDER BY session_id`,
        )).rows;
        expect(new Map(decisions.map((row) => [row.session_id, row.classification]))).toEqual(new Map([
            [legacyMeasured, 'completed'], [legacyZero, 'completed'], [legacyNull, 'completed'],
            [postStatusLookalike, 'active'],
        ]));

        const current = await seedSession(
            legacyDb, U, '2026-08-03T10:00:00Z', 'the current completed save', 120, 'completed',
        );
        await giveTerminalEvidence(legacyDb, [legacyMeasured, legacyZero, legacyNull], U);
        await armRetention(legacyDb, U);
        const preflight = (await legacyDb.query<{ result: {
            status: string; counts: { legacy_classification_pending: number; pending_evidence_backlog: number };
        } }>(`SELECT public.transcript_retention_preflight('single_user', $1) AS result`, [U])).rows[0].result;
        expect(preflight).toEqual(expect.objectContaining({
            status: 'ready',
            counts: expect.objectContaining({ legacy_classification_pending: 0, pending_evidence_backlog: 0 }),
        }));
        await legacyDb.query('SELECT public.activate_transcript_retention_newest_one()');
        await legacyDb.query('SELECT public.converge_transcript_retention($1)', [U]);

        const rows = (await legacyDb.query<{ id: string; transcript: string | null; transcript_state: string }>(
            `SELECT id, transcript, transcript_state FROM public.sessions
             WHERE id = ANY($1) ORDER BY created_at ASC`,
            [[legacyMeasured, legacyZero, legacyNull, active, postStatusLookalike, current]],
        )).rows;
        expect(rows.map((row) => ({ id: row.id, hasText: row.transcript !== null, state: row.transcript_state })))
            .toEqual([
                { id: postStatusLookalike, hasText: true, state: 'available' },
                { id: legacyMeasured, hasText: false, state: 'expired' },
                { id: legacyZero, hasText: false, state: 'expired' },
                { id: legacyNull, hasText: false, state: 'expired' },
                { id: active, hasText: true, state: 'available' },
                { id: current, hasText: true, state: 'available' },
            ]);
    });

    it('CASUALTY: tombstones and activation are unavailable to clients but auditable by service_role', async () => {
        const privileges = (await db.query<{
            anon_read: boolean; authenticated_read: boolean; service_read: boolean;
            anon_activate: boolean; authenticated_activate: boolean; service_activate: boolean;
            anon_classify: boolean; authenticated_classify: boolean; service_classify: boolean;
            anon_classification_read: boolean; authenticated_classification_read: boolean;
            service_classification_read: boolean;
        }>(`
          SELECT
            has_table_privilege('anon', 'public.transcript_retention_tombstones', 'SELECT') AS anon_read,
            has_table_privilege('authenticated', 'public.transcript_retention_tombstones', 'SELECT') AS authenticated_read,
            has_table_privilege('service_role', 'public.transcript_retention_tombstones', 'SELECT') AS service_read,
            has_function_privilege('anon', 'public.activate_transcript_retention_newest_one()', 'EXECUTE') AS anon_activate,
            has_function_privilege('authenticated', 'public.activate_transcript_retention_newest_one()', 'EXECUTE') AS authenticated_activate,
            has_function_privilege('service_role', 'public.activate_transcript_retention_newest_one()', 'EXECUTE') AS service_activate,
            has_function_privilege('anon', 'public.classify_transcript_retention_legacy_session(uuid,text,text)', 'EXECUTE') AS anon_classify,
            has_function_privilege('authenticated', 'public.classify_transcript_retention_legacy_session(uuid,text,text)', 'EXECUTE') AS authenticated_classify,
            has_function_privilege('service_role', 'public.classify_transcript_retention_legacy_session(uuid,text,text)', 'EXECUTE') AS service_classify,
            has_table_privilege('anon', 'public.transcript_retention_legacy_classifications', 'SELECT') AS anon_classification_read,
            has_table_privilege('authenticated', 'public.transcript_retention_legacy_classifications', 'SELECT') AS authenticated_classification_read,
            has_table_privilege('service_role', 'public.transcript_retention_legacy_classifications', 'SELECT') AS service_classification_read
        `)).rows[0];

        expect(privileges).toEqual({
            anon_read: false,
            authenticated_read: false,
            service_read: true,
            anon_activate: false,
            authenticated_activate: false,
            service_activate: true,
            anon_classify: false,
            authenticated_classify: false,
            service_classify: true,
            anon_classification_read: false,
            authenticated_classification_read: false,
            service_classification_read: true,
        });
    });

    it('CASUALTY: history and derived metrics survive the expiry', async () => {
        await giveTerminalEvidence(db, [oldest, middle], U);
        await db.query('SELECT public.converge_transcript_retention($1)', [U]);

        const rows = await readAll(db, U);
        // Three session rows still exist, and each keeps the numbers the product shows in Analytics.
        expect(rows).toHaveLength(3);
        expect(rows.map((r) => r.total_words)).toEqual([100, 200, 300]);
        expect(rows.every((r) => r.filler_counts !== null)).toBe(true);
    });

    it('CASUALTY: an expired session exposes no transcript to open or export', async () => {
        await giveTerminalEvidence(db, [oldest, middle], U);
        await db.query('SELECT public.converge_transcript_retention($1)', [U]);

        // The schema is the enforcement, not the UI: expired rows carry NULL, and the sticky CHECK from
        // #1131 refuses to put text back. An Open/PDF action has nothing to read by construction.
        const res = await db.query<{ transcript: string | null }>(
            'SELECT transcript FROM public.sessions WHERE id = ANY($1)', [[oldest, middle]],
        );
        expect(res.rows.every((r) => r.transcript === null)).toBe(true);

        // Resurrection is prevented by COERCION, not rejection: the #1131 trigger forces an expired row's
        // transcript back to NULL on any later write. An ordinary re-save therefore cannot reintroduce
        // retention-removed text, and it does not need to fail loudly to be safe.
        await db.query(`UPDATE public.sessions SET transcript = 'put it back' WHERE id = $1`, [middle]);
        const after = await db.query<{ transcript: string | null; transcript_state: string }>(
            'SELECT transcript, transcript_state FROM public.sessions WHERE id = $1', [middle],
        );
        expect({ text: after.rows[0].transcript, state: after.rows[0].transcript_state })
            .toEqual({ text: null, state: 'expired' });
    });

    it('CASUALTY: per-user isolation — one user converging does not touch another', async () => {
        const otherOld = await seedSession(db, OTHER, '2026-08-01T09:00:00Z', 'other user oldest', 10);
        const otherNew = await seedSession(db, OTHER, '2026-08-04T09:00:00Z', 'other user newest', 20);

        await giveTerminalEvidence(db, [oldest, middle], U);
        await db.query('SELECT public.converge_transcript_retention($1)', [U]);

        const other = await readAll(db, OTHER);
        expect(other.map((r) => ({ state: r.transcript_state, text: r.has_text }))).toEqual([
            { state: 'available', text: true },   // otherOld — untouched, still readable
            { state: 'available', text: true },   // otherNew
        ]);
        expect([otherOld, otherNew]).toHaveLength(2);
    });

    it('CASUALTY: convergence is idempotent, and it is EVIDENCE that triggers it', async () => {
        // Worth stating because it surprised this test: persisting the evaluation rows is itself what
        // converges. `trg_spe_converge_retention` fires on insert into `session_progress_evaluations`, so
        // by the time anything calls the coordinator explicitly the work is already done. That is how
        // production behaves — retention follows the evidence that licenses it — and a test that assumed
        // its own explicit call did the expiring would have been describing a path nobody takes.
        await giveTerminalEvidence(db, [oldest, middle], U);

        // Already converged by the trigger.
        const afterEvidence = await readAll(db, U);
        expect(afterEvidence.map((r) => r.transcript_state)).toEqual(['expired', 'expired', 'available']);

        // An explicit run afterwards is a no-op: no candidates, nothing expired, no backlog. Running it
        // twice more changes nothing either.
        const first = await db.query<{ r: { expired_count: number; has_more: boolean; status: string } }>(
            'SELECT public.converge_transcript_retention($1) AS r', [U],
        );
        const second = await db.query<{ r: { expired_count: number; has_more: boolean; status: string } }>(
            'SELECT public.converge_transcript_retention($1) AS r', [U],
        );

        expect({
            first: { expired: first.rows[0].r.expired_count, more: first.rows[0].r.has_more, status: first.rows[0].r.status },
            second: { expired: second.rows[0].r.expired_count, more: second.rows[0].r.has_more, status: second.rows[0].r.status },
        }).toEqual({
            first: { expired: 0, more: false, status: 'converged' },
            second: { expired: 0, more: false, status: 'converged' },
        });

        // ...and the surviving state is unchanged by those extra runs.
        expect((await readAll(db, U)).map((r) => r.transcript_state)).toEqual(['expired', 'expired', 'available']);
    });

    it('CASUALTY: a NEW completion re-ranks — yesterday\'s newest expires when today\'s arrives', async () => {
        // The determinism question for overlapping completions: whichever row is newest by
        // (created_at DESC, id DESC) is the one kept, and the previous holder loses its text.
        await giveTerminalEvidence(db, [oldest, middle], U);
        await db.query('SELECT public.converge_transcript_retention($1)', [U]);

        const newer = await seedSession(db, U, '2026-08-04T10:00:00Z', 'a fourth, newer transcript', 400);
        await giveTerminalEvidence(db, [newest], U);
        await db.query('SELECT public.converge_transcript_retention($1)', [U]);

        const rows = await readAll(db, U);
        const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
        expect({
            previousNewest: byId[newest].transcript_state,
            currentNewest: byId[newer].transcript_state,
            currentHasText: byId[newer].has_text,
        }).toEqual({ previousNewest: 'expired', currentNewest: 'available', currentHasText: true });
    });

    it('CONTROL: the coordinator still DEFERS while evidence is pending', async () => {
        // The evidence gate is not part of this change and must not be weakened by it: a candidate
        // without a durable terminal evaluation is never expired, whatever the rank threshold says.
        //
        // `pending` AND NOT `deferred` is the whole point. The user is armed (see `beforeEach`), so the
        // arming gate is not what is holding this back — the missing terminal evaluation is. Asserting
        // only "it did not expire anything" would pass for either reason, and would keep passing if the
        // evidence gate were deleted outright and the arming gate were doing all the work.
        const res = await db.query<{ r: { status: string; expired_count: number } }>(
            'SELECT public.converge_transcript_retention($1) AS r', [U],
        );
        expect(res.rows[0].r.status).toBe('pending');
        expect(res.rows[0].r.expired_count).toBe(0);

        const rows = await readAll(db, U);
        expect(rows.every((r) => r.has_text)).toBe(true);
    });

    it('the superseded newest-two mutation is gone, not merely unused', async () => {
        // Left in place it would keep the old rule reachable under its own name.
        const res = await db.query<{ exists: boolean }>(
            `SELECT to_regprocedure('public.expire_transcripts_newest_two(uuid, integer)') IS NOT NULL AS exists`,
        );
        expect(res.rows[0].exists).toBe(false);
    });

    // ---------------------------------------------------------------------------------------------
    // #1436 Codex P1/P2 — the fail-closed guards the correction had dropped. This function NULLs user
    // transcripts, so an unbounded batch and a missing contradiction check are data-safety defects,
    // not style. Each casualty proves the guard REJECTS and that the rejection is byte-for-byte inert.
    // ---------------------------------------------------------------------------------------------

    it('CASUALTY: a contradictory cohort is REFUSED, and every transcript survives untouched', async () => {
        const older = await seedSession(db, U, '2026-01-01T00:00:00Z', 'oldest take transcript', 100);
        await seedSession(db, U, '2026-01-02T00:00:00Z', 'newest take transcript', 200);
        // A contradiction the invariant validator recognises: 'not_captured' while real transcript text
        // remains. Established with the derivation trigger suppressed, which is the only way such a row
        // can exist. Note it is NOT 'expired'-with-text: `sessions_expired_transcript_null_check` makes
        // that state unreachable even under the bypass, so a fixture built that way never reaches the
        // mutation and proves nothing about the guard.
        await db.exec(`SET session_replication_role = 'replica'`);
        await db.query(`UPDATE public.sessions SET transcript_state = 'not_captured' WHERE id = $1`, [older]);
        await db.exec(`SET session_replication_role = 'origin'`);

        // The fixture really is contradictory as far as the shipped validator is concerned — without
        // this the rejection below could be caused by anything.
        const violations = (await db.query<{ not_captured_with_text: number }>(
            `SELECT * FROM public.transcript_retention_invariant_violations($1::uuid)`, [U],
        )).rows[0];
        expect(Number(violations.not_captured_with_text), 'the fixture is genuinely contradictory').toBe(1);

        const before = await readAll(db, U);

        await expect(db.query(`SELECT public.expire_transcripts_newest_one($1::uuid, 500)`, [U]))
            .rejects.toThrow(/invariant violations in scope/i);

        // The whole point of failing closed: a rejected cohort is not partially scrubbed. Comparing the
        // full rows, not just a count, is what makes this a data-safety assertion rather than a smoke test.
        expect(await readAll(db, U)).toEqual(before);
    });

    it('CASUALTY: the batch bound accepts 1 and 5000 and rejects 0, 5001 and NULL without writing', async () => {
        await seedSession(db, U, '2026-01-01T00:00:00Z', 'oldest take transcript', 100);
        await seedSession(db, U, '2026-01-02T00:00:00Z', 'newest take transcript', 200);
        const before = await readAll(db, U);

        for (const bad of [0, -1, 5001]) {
            await expect(
                db.query(`SELECT public.expire_transcripts_newest_one($1::uuid, $2::integer)`, [U, bad]),
                `batch size ${bad} must be refused`,
            ).rejects.toThrow(/out of bounds \(1\.\.5000\)/i);
        }
        await expect(db.query(`SELECT public.expire_transcripts_newest_one($1::uuid, NULL::integer)`, [U]))
            .rejects.toThrow(/out of bounds \(1\.\.5000\)/i);

        // Every rejection left the data alone — a guard that raised AFTER mutating would pass a
        // rejects-toThrow assertion while having already destroyed transcripts.
        expect(await readAll(db, U)).toEqual(before);

        // ...and the exact boundary values are ACCEPTED, so the bound is a range and not a ban.
        await expect(db.query(`SELECT public.expire_transcripts_newest_one($1::uuid, 5000)`, [U]))
            .resolves.toBeDefined();
        await expect(db.query(`SELECT public.expire_transcripts_newest_one($1::uuid, 1)`, [U]))
            .resolves.toBeDefined();
    });

    it('the guards run BEFORE the trigger bypass, not after it', async () => {
        // Ordering is the whole contract: both checks must precede `session_replication_role = replica`.
        // A guard placed after the bypass would already have opened the window it exists to prevent.
        const body = NEWEST_ONE.slice(
            NEWEST_ONE.indexOf('CREATE OR REPLACE FUNCTION public.expire_transcripts_newest_one'),
        );
        const batchGuard = body.indexOf('out of bounds (1..5000)');
        const invariantGuard = body.indexOf('transcript_retention_invariant_violations');
        const bypass = body.indexOf("SET LOCAL session_replication_role = 'replica'");
        expect(batchGuard, 'batch bound present').toBeGreaterThan(-1);
        expect(invariantGuard, 'invariant gate present').toBeGreaterThan(-1);
        expect(batchGuard, 'batch bound precedes the trigger bypass').toBeLessThan(bypass);
        expect(invariantGuard, 'invariant gate precedes the trigger bypass').toBeLessThan(bypass);
    });

    it('the operational workflows pin the identity of the definition this migration actually produces', async () => {
        const { readFileSync } = await import('node:fs');
        const derived = (await db.query<{ digest: string }>(
            `SELECT md5(pg_get_functiondef('public.transcript_retention_preflight(text,uuid,text)'::regprocedure)) AS digest`,
        )).rows[0].digest;
        expect(derived).toMatch(/^[0-9a-f]{32}$/);
        // It must NOT still be the superseded newest-two identity.
        expect(derived, 'the preflight definition changed with the policy').not.toBe('029a72bf14bfd2ab18260c6477c56493');

        // Both operational proof paths must pin THIS digest. A workflow left on the old value would
        // fail closed in Production against a definition the product no longer runs; a workflow that
        // read the digest from the tree would pin nothing at all.
        for (const wf of [
            'product_release/evidence/retained/workflow-contracts/transcript-retention-preflight.yml',
            '.github/workflows/db-contract-matrix.yml',
        ]) {
            const text = readFileSync(wf, 'utf8');
            const pinned = text.match(/EXPECTED_PREFLIGHT_FUNCTION_MD5:\s*([0-9a-f]{32})/)?.[1];
            expect(pinned, `${wf} pins the derived identity`).toBe(derived);
            expect(text, `${wf} asserts the newest-one policy`).toContain('newest_one_v1');
            expect(text, `${wf} loads the forward-only correction`)
                .toContain('20260908120000_transcript_retention_newest_one');
        }
    });

    it('the R3 workflow reads newest-one aggregate names and enforces a retained maximum of one', async () => {
        const { readFileSync } = await import('node:fs');
        const wf = readFileSync('product_release/evidence/retained/workflow-contracts/transcript-retention-preflight.yml', 'utf8');
        expect(wf, 'reads the newest-one candidate aggregate').toContain('rank_gt1_eligible');
        expect(wf, 'the newest-two aggregate name is gone').not.toContain('rank_gt2_eligible');
        expect(wf, 'retained ceiling is one').toMatch(/simulated_max_retained_per_user"\]\) <= 1/);
        expect(wf, 'the newest-two ceiling is gone').not.toContain('users_over_two_after');
    });
});
