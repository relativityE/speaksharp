-- Read-only verification after the 20261223020000 exact apply: the ledger row, the two scope-carrying entry points and the private
-- admission helper exactly as reviewed with their grants, the two dropped signatures absent, and deletion still OFF with nothing
-- proposed. Applying the migration switches nothing on.
DO $$
DECLARE r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261223020000')
  THEN RAISE EXCEPTION 'deletion admission ledger row absent'; END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public._account_closure_admission_v1(uuid,text)', 'f1abc84c8113eacb56a95638fcbcec64d4208a67a5e3829dc34b6dd6fcbe04e6', false),
      ('public.issue_account_closure_pending_token(uuid,text,text)', 'b8523c119b3dc2a422c882b9207e70460feeba6b344389b4e5e626209e40ba0f', true),
      ('public.begin_account_closure_pending(uuid,text,boolean,text)', 'ee0e9488a61d5ed647d81645a9c083587279bf4d1a842c7ffe9730e7d30ed359', true)
    ) AS v(sig, src, service) LOOP
    IF to_regprocedure(r.sig) IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc WHERE oid = to_regprocedure(r.sig) AND prosecdef AND proconfig = ARRAY['search_path=""']
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') = r.src)
    THEN RAISE EXCEPTION 'deletion admission routine differs: %', r.sig; END IF;
    IF has_function_privilege('anon',to_regprocedure(r.sig),'EXECUTE')
      OR has_function_privilege('authenticated',to_regprocedure(r.sig),'EXECUTE')
      OR has_function_privilege('service_role',to_regprocedure(r.sig),'EXECUTE') IS DISTINCT FROM r.service
    THEN RAISE EXCEPTION 'deletion admission routine grants differ: %', r.sig; END IF;
  END LOOP;
  IF to_regprocedure('public.issue_account_closure_pending_token(uuid,text)') IS NOT NULL
    OR to_regprocedure('public.begin_account_closure_pending(uuid,text,boolean)') IS NOT NULL
  THEN RAISE EXCEPTION 'an unadmitted deletion entry point remains'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE enabled)
    OR EXISTS (SELECT 1 FROM public.account_completion_activations WHERE deactivated_at IS NULL)
  THEN RAISE EXCEPTION 'deletion is not dormant after apply'; END IF;
END $$;
SELECT 'deletion admission installed; new deletion requests need live completion; nothing was proposed, activated or changed';
