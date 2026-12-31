-- One coaching operation, one daily unit: exact preflight. Read-only catalog and ledger, no operation or count is read.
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
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261231213500')
  THEN RAISE EXCEPTION 'COACHING_CHARGE_ONCE_LEDGER_MISMATCH'; END IF;
  IF charge IS NULL OR operations IS NULL OR once IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=charge AND prosecdef)
    OR has_function_privilege('anon',charge,'EXECUTE') OR NOT has_function_privilege('authenticated',charge,'EXECUTE')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=operations AND attname='quota_receipt')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=operations AND relrowsecurity)
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'COACHING_CHARGE_ONCE_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'coaching charge once preflight: exact catalog and retention verified';
COMMIT;
