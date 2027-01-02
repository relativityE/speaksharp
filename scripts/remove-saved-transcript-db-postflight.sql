-- Removing one saved transcript: exact postflight. Read-only catalog and ledger, no session or transcript is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  removal oid := to_regprocedure('public.remove_saved_transcript_v1(uuid)');
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20270102140000')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20270102150000')
  THEN RAISE EXCEPTION 'REMOVE_SAVED_TRANSCRIPT_LEDGER_MISMATCH'; END IF;
  -- Every table it writes, and the retention rules it relies on, are installed as reviewed.
  SELECT name INTO missing FROM unnest(ARRAY['sessions','user_profiles','transcript_retention_tombstones','coaching_review_evidence',
    'session_progress_content_evidence','transcript_retention_expiry_grants']) AS name WHERE to_regclass('public.'||name) IS NULL LIMIT 1;
  IF missing IS NOT NULL OR removal IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=removal AND prosecdef AND proconfig=ARRAY['search_path=public, pg_temp']
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='8269d166957a9ef432c29a8b38446177727e035a68a5c0f75e28e5d632b8b118')
    OR has_function_privilege('anon',removal,'EXECUTE') OR has_function_privilege('service_role',removal,'EXECUTE')
    OR NOT has_function_privilege('authenticated',removal,'EXECUTE')
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'REMOVE_SAVED_TRANSCRIPT_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'remove saved transcript postflight: exact catalog and retention verified';
COMMIT;
