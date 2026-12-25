-- #29 disposable test stacks only: give a fresh local Supabase stack production's reviewed user_goals baseline.
-- Production's read-only preflight (scripts/goal-sync-db-preflight.sql) found no anon or authenticated rights on
-- public.user_goals. A fresh local stack's default public-schema API grants give both roles full table rights, so the
-- unchanged #29 guard refuses (GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT). This removes exactly those two roles' rights on
-- that one table, nothing else. The unchanged preflight must then pass before the unchanged #29 runs.
-- It refuses on any database where #29 is already recorded (production) or with no Supabase migration ledger.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
SET LOCAL search_path=public,pg_temp;
DO $$
BEGIN
  -- Two checks in order: an expression naming a missing ledger fails to plan, so the ledger is read only once it exists.
  IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN RAISE EXCEPTION 'GOAL_SYNC_TEST_BASELINE_REFUSED'; END IF;
  IF EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261224025117')
    THEN RAISE EXCEPTION 'GOAL_SYNC_TEST_BASELINE_REFUSED'; END IF;
END $$;
REVOKE ALL ON TABLE public.user_goals FROM anon, authenticated;
COMMIT;
