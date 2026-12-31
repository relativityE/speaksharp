-- Finished zero filler count (#1472): exact postflight. Read-only catalog, ledger and retention pin, no session is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  evaluate oid := to_regprocedure('public.record_progress_evaluation(uuid)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261229210000')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261231140000')
  THEN RAISE EXCEPTION 'FINISHED_ZERO_FILLER_LEDGER_MISMATCH'; END IF;
  IF evaluate IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=evaluate AND prosecdef
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2f79990fdfebf38c520fa690c2ce39ef8e3d18a0ef79c05f0efc4056dbe677f5')
    OR has_function_privilege('anon',evaluate,'EXECUTE') OR NOT has_function_privilege('authenticated',evaluate,'EXECUTE')
    OR (SELECT count(*) FROM public.transcript_retention_function_pins WHERE signature='public.record_progress_evaluation(uuid)'
      AND definition_md5=md5(pg_get_functiondef(evaluate)))<>1
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'FINISHED_ZERO_FILLER_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'finished zero filler postflight: exact catalog and retention verified';
COMMIT;
