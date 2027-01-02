-- The all-session average pace, measured one way: exact preflight. Read-only catalog and ledger, no session is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  body oid := to_regprocedure('public.get_analytics_summary__unguarded(uuid)');
  wrapper oid := to_regprocedure('public.get_analytics_summary(uuid)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261231213500')
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20270102140000')
  THEN RAISE EXCEPTION 'ONE_PACE_METHOD_LEDGER_MISMATCH'; END IF;
  -- The exact body being replaced is installed, closed to every API role behind the payment-wall wrapper.
  IF body IS NULL OR wrapper IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=body AND prosecdef AND proconfig=ARRAY['search_path=public, pg_temp']
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='dc7f251bb31611bc9ad2f2313eb550df8c15996c7d83dbfdeb1123ae1a990d02')
    OR has_function_privilege('anon',body,'EXECUTE') OR has_function_privilege('authenticated',body,'EXECUTE')
    OR has_function_privilege('service_role',body,'EXECUTE')
    OR has_function_privilege('anon',wrapper,'EXECUTE') OR NOT has_function_privilege('authenticated',wrapper,'EXECUTE')
  THEN RAISE EXCEPTION 'ONE_PACE_METHOD_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'one pace method preflight: exact catalog verified';
COMMIT;
