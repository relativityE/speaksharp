-- Focus Points: which check decided each saved point: exact preflight. Read-only catalog and ledger, no saved results read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  finalize oid := to_regprocedure('public.objective_finalize_evidence_v1__unguarded(uuid,jsonb)');
  wrapper oid := to_regprocedure('public.objective_finalize_evidence_v1(uuid,jsonb)');
  evidence oid := to_regclass('public.objective_evidence');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261127210000')
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261225140000')
  THEN RAISE EXCEPTION 'FOCUS_DECIDED_BY_LEDGER_MISMATCH'; END IF;
  IF finalize IS NULL OR wrapper IS NULL OR evidence IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=finalize AND prosecdef
    AND provolatile='v' AND array_to_string(proconfig,',')='search_path=public, pg_temp'
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2e153907c418ded3d308630bc7332656bdbc3c8f6231401ec64a8d0338bee48a')
    OR has_function_privilege('anon',finalize,'EXECUTE') OR has_function_privilege('authenticated',finalize,'EXECUTE')
    OR has_function_privilege('service_role',finalize,'EXECUTE')
    OR has_function_privilege('anon',wrapper,'EXECUTE') OR NOT has_function_privilege('authenticated',wrapper,'EXECUTE')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=evidence AND attname='decided_by' AND NOT attisdropped)
  THEN RAISE EXCEPTION 'FOCUS_DECIDED_BY_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'focus point decided by preflight: exact catalog verified';
COMMIT;
