-- The all-session average pace, measured one way: exact postflight. Read-only catalog and ledger, no session is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  body oid := to_regprocedure('public.get_analytics_summary__unguarded(uuid)');
  wrapper oid := to_regprocedure('public.get_analytics_summary(uuid)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261231213500')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20270102140000')
  THEN RAISE EXCEPTION 'ONE_PACE_METHOD_LEDGER_MISMATCH'; END IF;
  -- The reviewed body is installed, closed to every API role behind the payment-wall wrapper.
  IF body IS NULL OR wrapper IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=body AND prosecdef AND proconfig=ARRAY['search_path=public, pg_temp']
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='c41d43443c3c291a47846d6f3722c87c8fc9aec6c18ad55e08e2342f16e57ffa')
    OR has_function_privilege('anon',body,'EXECUTE') OR has_function_privilege('authenticated',body,'EXECUTE')
    OR has_function_privilege('service_role',body,'EXECUTE')
    OR has_function_privilege('anon',wrapper,'EXECUTE') OR NOT has_function_privilege('authenticated',wrapper,'EXECUTE')
  THEN RAISE EXCEPTION 'ONE_PACE_METHOD_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'one pace method postflight: exact catalog verified';
COMMIT;
