-- One coaching generation per take: exact postflight. Read-only catalog and ledger, no customer data or coaching call.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  admit oid := to_regprocedure('public.begin_account_coaching_v1(uuid,uuid,uuid)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261019202856')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261224230000')
  THEN RAISE EXCEPTION 'ONE_COACHING_GENERATION_LEDGER_MISMATCH'; END IF;
  IF admit IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=admit AND prosecdef AND provolatile='v'
    AND array_to_string(proconfig,',')='search_path=""'
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='b6623dff09e21eebf2f54f4f0a527b43b2e6a7f586f752225279638793f3ca8d')
    OR has_function_privilege('anon',admit,'EXECUTE') OR has_function_privilege('authenticated',admit,'EXECUTE')
    OR NOT has_function_privilege('service_role',admit,'EXECUTE')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid=to_regclass('public.account_coaching_admitted_by_take')
      AND indisvalid AND indisready AND pg_get_indexdef(indexrelid)='CREATE INDEX account_coaching_admitted_by_take ON public.account_coaching_operations USING btree (user_id, session_id, admitted_at) WHERE (phase = ''admitted''::text)')
  THEN RAISE EXCEPTION 'ONE_COACHING_GENERATION_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'one coaching generation postflight: exact catalog verified';
COMMIT;
