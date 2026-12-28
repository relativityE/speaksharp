-- Share Feedback reply address: exact preflight. Read-only catalog and ledger, no report is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  reports oid := to_regclass('public.user_issue_reports');
  owner_check oid := to_regprocedure('public.enforce_report_session_ownership()');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261114100000')
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261227181000')
  THEN RAISE EXCEPTION 'FEEDBACK_REPLY_EMAIL_LEDGER_MISMATCH'; END IF;
  -- The function it replaces must be exactly the reviewed one, and the column must not exist.
  IF reports IS NULL OR owner_check IS NULL
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=reports AND attname='reply_email' AND NOT attisdropped)
    OR (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_catalog.pg_proc WHERE oid=owner_check)
      <> '0c3e59eb3b6f441119aee4af546d67cac9065de4d44ce1a5f1dd2c96c2e21d55'
  THEN RAISE EXCEPTION 'FEEDBACK_REPLY_EMAIL_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'feedback reply address preflight: exact catalog verified';
COMMIT;
