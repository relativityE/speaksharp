-- Coaching allowance reports its charged UTC day: exact postflight. Read-only catalog and ledger, no customer data or allowance use.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  counting oid := to_regprocedure('public.consume_ai_suggestion_quota__unguarded(integer)');
  wrapper oid := to_regprocedure('public.consume_ai_suggestion_quota(integer)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261114170000')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261225100000')
  THEN RAISE EXCEPTION 'COACHING_CHARGED_DAY_LEDGER_MISMATCH'; END IF;
  IF counting IS NULL OR wrapper IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=counting AND prosecdef AND provolatile='v'
    AND array_to_string(proconfig,',')='search_path=public'
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='c061e2a7e458ca16d1256a16bcf746058ad754c75b172f07d016f4079e1d33fb')
    OR has_function_privilege('anon',counting,'EXECUTE') OR has_function_privilege('authenticated',counting,'EXECUTE')
    OR has_function_privilege('service_role',counting,'EXECUTE')
    OR has_function_privilege('anon',wrapper,'EXECUTE') OR NOT has_function_privilege('authenticated',wrapper,'EXECUTE')
  THEN RAISE EXCEPTION 'COACHING_CHARGED_DAY_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'coaching charged day postflight: exact catalog verified';
COMMIT;
