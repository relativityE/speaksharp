-- Open Mic transcript points: exact postflight. Read-only catalog and ledger, no session is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  sessions oid := to_regclass('public.sessions');
  guard oid := to_regprocedure('public.guard_transcript_points_write_v1()');
  saver oid := to_regprocedure('public.save_transcript_points_v1(uuid,uuid,integer,jsonb,jsonb)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261117105700')
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261227180000')
  THEN RAISE EXCEPTION 'TRANSCRIPT_POINTS_LEDGER_MISMATCH'; END IF;
  IF sessions IS NULL OR guard IS NULL OR saver IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=sessions AND attname='transcript_points' AND NOT attisdropped
      AND atttypid='jsonb'::regtype AND NOT attnotnull AND NOT atthasdef)
    -- The guard must see the writer's own role, so it may never become SECURITY DEFINER.
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=guard AND NOT prosecdef AND array_to_string(proconfig,',')='search_path=""'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='1b46146d98d69680440fc170d9c52966d6dcf71442273f19cd8943e61e524ad3')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=saver AND prosecdef AND provolatile='v' AND array_to_string(proconfig,',')='search_path=""'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='6e6a393ba63cb6f90305d125d58552d4de4caf9591553bbcc8dab7890490293e')
    OR has_function_privilege('anon',saver,'EXECUTE') OR has_function_privilege('authenticated',saver,'EXECUTE')
    OR NOT has_function_privilege('service_role',saver,'EXECUTE')
    OR (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgrelid=sessions AND tgfoid=guard AND NOT tgisinternal AND tgenabled='O'
      AND ((tgname='a_guard_transcript_points_insert' AND pg_get_triggerdef(oid) LIKE '% BEFORE INSERT ON public.sessions FOR EACH ROW WHEN ((new.transcript_points IS NOT NULL)) %')
        OR (tgname='a_guard_transcript_points_update' AND pg_get_triggerdef(oid) LIKE '% BEFORE UPDATE OF transcript_points ON public.sessions FOR EACH ROW WHEN ((new.transcript_points IS DISTINCT FROM old.transcript_points)) %')))<>2
  THEN RAISE EXCEPTION 'TRANSCRIPT_POINTS_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'transcript points postflight: exact catalog verified';
COMMIT;
