-- Read-only verification of the exact post-migration state, before any protected pin or deletion.
DO $$
DECLARE fn oid := to_regprocedure('public.recover_run_owned_j1e_completed_take_v1(text)');
BEGIN
  IF fn IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc WHERE oid = fn AND prosecdef AND proconfig = ARRAY['search_path=""']
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') = 'f12c750fd10c4c0fb39c4587ad0f68f83a146b746c941736d424cece0d4afeb4'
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
SELECT 'J1.e recovery installed; no account was pinned or changed';
