-- One coaching generation per take: exact preflight. Read-only catalog and ledger, no customer data or coaching call.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  admit oid := to_regprocedure('public.begin_account_coaching_v1(uuid,uuid,uuid)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261019202856')
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261224230000')
  THEN RAISE EXCEPTION 'ONE_COACHING_GENERATION_LEDGER_MISMATCH'; END IF;
  IF admit IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=admit AND prosecdef AND provolatile='v'
    AND array_to_string(proconfig,',')='search_path=""'
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='c646c1f1c2bf9cc69960e9e270a92d1e2fe397a0dc484b81a13f6dd19361f80a')
    OR has_function_privilege('anon',admit,'EXECUTE') OR has_function_privilege('authenticated',admit,'EXECUTE')
    OR NOT has_function_privilege('service_role',admit,'EXECUTE')
    OR to_regclass('public.account_coaching_admitted_by_take') IS NOT NULL
  THEN RAISE EXCEPTION 'ONE_COACHING_GENERATION_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'one coaching generation preflight: exact catalog verified';
COMMIT;
