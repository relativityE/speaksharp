-- #2079 exact postflight. Read-only catalog and ledger, no customer data or save call.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE save oid := to_regprocedure('public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)');
BEGIN
  IF (SELECT array_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261219210000','20261219235500')) IS DISTINCT FROM ARRAY['20261219210000','20261219235500']
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261224154000')
  THEN RAISE EXCEPTION 'TRIAL_RETRY_SAVE_LEDGER_MISMATCH'; END IF;
  IF save IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=save AND prosecdef
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='4ce98a698c6230db07a311a5e888dc75a4ae536e7052b9cf7735e95abf28e82b')
    OR has_function_privilege('anon',save,'EXECUTE') OR NOT has_function_privilege('authenticated',save,'EXECUTE')
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'TRIAL_RETRY_SAVE_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'trial retry save postflight: exact catalog and retention verified';
COMMIT;
