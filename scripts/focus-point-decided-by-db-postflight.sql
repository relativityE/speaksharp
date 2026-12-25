-- Focus Points: which check decided each saved point: exact postflight. Read-only catalog and ledger, no saved results read.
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
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261225140000')
  THEN RAISE EXCEPTION 'FOCUS_DECIDED_BY_LEDGER_MISMATCH'; END IF;
  IF finalize IS NULL OR wrapper IS NULL OR evidence IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=finalize AND prosecdef
    AND provolatile='v' AND array_to_string(proconfig,',')='search_path=public, pg_temp'
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='ca25a3c23255bf8136fe861ac521a7386f8839d6e1b69232f123bbddfb39282f')
    OR has_function_privilege('anon',finalize,'EXECUTE') OR has_function_privilege('authenticated',finalize,'EXECUTE')
    OR has_function_privilege('service_role',finalize,'EXECUTE')
    OR has_function_privilege('anon',wrapper,'EXECUTE') OR NOT has_function_privilege('authenticated',wrapper,'EXECUTE')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=evidence AND attname='decided_by' AND NOT attisdropped
      AND atttypid='text'::regtype AND NOT attnotnull AND NOT atthasdef)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=evidence AND conname='objective_evidence_decided_by_closed'
      AND contype='c' AND convalidated AND pg_get_constraintdef(oid)='CHECK (((decided_by IS NULL) OR ((decided_by = ANY (ARRAY[''nli''::text, ''keyword''::text])) AND (verdict <> ''unavailable''::objective_evidence_verdict))))')
    OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid=evidence)
    -- Row security is what stops a signed-in user writing evidence, whatever table grants the platform's defaults gave: read-own only.
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=evidence AND polcmd<>'r')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=evidence AND polcmd='r' AND polname='objective_evidence_select_own')
  THEN RAISE EXCEPTION 'FOCUS_DECIDED_BY_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'focus point decided by postflight: exact catalog verified';
COMMIT;
