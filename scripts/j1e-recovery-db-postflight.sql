-- Read-only verification of the exact state after the 20261219210000 + 20261219235500 dispatch, before any protected pin
-- or deletion: both ledger entries, both corrected functions, the retention pins, and a dormant recovery target.
DO $$
DECLARE fn oid := to_regprocedure('public.recover_run_owned_j1e_completed_take_v1(text)');
  save oid := to_regprocedure('public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)');
BEGIN
  IF (SELECT array_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261219210000', '20261219235500')) IS DISTINCT FROM ARRAY['20261219210000', '20261219235500']
  THEN RAISE EXCEPTION 'J1.e recovery ledger is not exactly both migrations'; END IF;
  IF save IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc WHERE oid = save AND prosecdef
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') = '3505ceaa997c22ee164eebdfb425916c21e6f1ccd933f3381f0bc5d93b7e1abc'
  ) THEN RAISE EXCEPTION 'refused-save routine differs'; END IF;
  IF has_function_privilege('anon',save,'EXECUTE') OR NOT has_function_privilege('authenticated',save,'EXECUTE')
  THEN RAISE EXCEPTION 'refused-save grants differ'; END IF;
  IF NOT (public.read_run_owned_j1e_recovery_install_v1()->>'installed')::boolean
    OR has_function_privilege('anon','public.read_run_owned_j1e_recovery_install_v1()','EXECUTE')
    OR has_function_privilege('authenticated','public.read_run_owned_j1e_recovery_install_v1()','EXECUTE')
    OR NOT has_function_privilege('service_role','public.read_run_owned_j1e_recovery_install_v1()','EXECUTE')
  THEN RAISE EXCEPTION 'J1.e recovery install check differs'; END IF;
  IF NOT public.retention_content_free_compatible() THEN RAISE EXCEPTION 'retention pins differ'; END IF;
  IF fn IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc WHERE oid = fn AND prosecdef AND proconfig = ARRAY['search_path=""']
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') = '70e874e831cb9dd62fd912028155c50f32d8abbbc111a5e560a76d9df2dce184'
  ) THEN RAISE EXCEPTION 'J1.e recovery routine differs'; END IF;
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
     OR NOT has_function_privilege('service_role',fn,'EXECUTE')
     OR has_table_privilege('service_role','public.run_owned_start_recovery_targets','SELECT,INSERT,UPDATE,DELETE')
  THEN RAISE EXCEPTION 'J1.e recovery grants differ'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.run_owned_start_recovery_targets
      WHERE target_key = '2026-12-19-run-50509789181/J1.e' AND run_id = '50509789181' AND run_attempt = 1 AND leg = 'J1.e'
        AND email_pattern = '^rwt-journey-trial-crossing-[0-9]{13}-50509789181@speaksharp[.]test$'
        AND run_binding = '{"role":"rwt-journey","runId":"50509789181","runAttempt":"1","repository":"relativityE/speaksharp","workflow":"relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main"}'::jsonb
        AND owner_digest IS NULL AND completed_at IS NULL)
  THEN RAISE EXCEPTION 'J1.e recovery target not exact and dormant'; END IF;
END $$;
SELECT 'refused-save fix and J1.e recovery installed; no account was pinned or changed';
