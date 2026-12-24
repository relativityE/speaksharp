-- #2079 exact preflight. Read-only catalog and ledger, no customer data or save call.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  save oid := to_regprocedure('public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)');
  claim oid := to_regprocedure('public._ss_take_admitted_in_trial_1900(uuid,uuid)');
  receipt oid := to_regclass('public.trial_expiry_save_admissions');
BEGIN
  IF (SELECT array_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261219210000','20261219235500')) IS DISTINCT FROM ARRAY['20261219210000','20261219235500']
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261224154000')
  THEN RAISE EXCEPTION 'TRIAL_RETRY_SAVE_LEDGER_MISMATCH'; END IF;
  IF save IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=save AND prosecdef
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='3505ceaa997c22ee164eebdfb425916c21e6f1ccd933f3381f0bc5d93b7e1abc')
    OR has_function_privilege('anon',save,'EXECUTE') OR NOT has_function_privilege('authenticated',save,'EXECUTE')
    OR claim IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=claim AND prosecdef AND provolatile='s'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2c3c93bdae1355dc24f42149c69f12742ebdc53128ee8279a87a51c47c2704b4')
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role)
      WHERE has_function_privilege(r.role,claim,'EXECUTE'))
    OR receipt IS NOT NULL
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'TRIAL_RETRY_SAVE_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'trial retry save preflight: exact catalog and retention verified';
COMMIT;
