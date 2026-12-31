-- One coaching operation, one daily unit: exact postflight. Read-only catalog and ledger, no operation or count is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  charge oid := to_regprocedure('public.consume_ai_suggestion_quota(integer)');
  once oid := to_regprocedure('public.consume_ai_suggestion_quota_once_v1(uuid,uuid,integer)');
  operations oid := to_regclass('public.account_coaching_operations');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261231140000')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261231213500')
  THEN RAISE EXCEPTION 'COACHING_CHARGE_ONCE_LEDGER_MISMATCH'; END IF;
  IF charge IS NULL OR operations IS NULL OR once IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=once AND prosecdef AND proconfig=ARRAY['search_path=""']
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='6f3cd160aa6ed349dc9f3910bb0a407d03cc05b2029334b51168e0218d82f58d')
    OR has_function_privilege('anon',once,'EXECUTE') OR has_function_privilege('service_role',once,'EXECUTE')
    OR NOT has_function_privilege('authenticated',once,'EXECUTE')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=operations AND attname='quota_receipt'
      AND atttypid='jsonb'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=operations AND relrowsecurity)
    OR has_table_privilege('anon',operations,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',operations,'SELECT,INSERT,UPDATE,DELETE')
    OR has_any_column_privilege('anon',operations,'SELECT,INSERT,UPDATE') OR has_any_column_privilege('authenticated',operations,'SELECT,INSERT,UPDATE')
    OR has_function_privilege('anon',charge,'EXECUTE') OR NOT has_function_privilege('authenticated',charge,'EXECUTE')
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'COACHING_CHARGE_ONCE_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'coaching charge once postflight: exact catalog and retention verified';
COMMIT;
