-- Refund follow-up signal: exact preflight. Read-only catalog and ledger. The four updates before it must be recorded, and none of its
-- objects may exist yet.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
BEGIN
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261223020000','20261227180000','20261227181000','20261227190000')) <> 4
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261112130000')
  THEN RAISE EXCEPTION 'REFUND_FOLLOWUPS_LEDGER_MISMATCH'; END IF;
  IF to_regclass('public.stripe_refund_followups') IS NOT NULL
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('record_stripe_refund_followup','reconcile_stripe_refund_followup'))
  THEN RAISE EXCEPTION 'REFUND_FOLLOWUPS_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'refund follow-up signal preflight: exact catalog verified';
COMMIT;
