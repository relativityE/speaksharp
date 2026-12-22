-- Read-only verification after the 20261222160000 exact apply: the ledger row, every new or replaced routine exactly as
-- reviewed with its grants, the activation table closed to the API roles, and deletion still OFF with nothing proposed.
-- Applying the migration switches nothing on; activation is a separate operator step.
DO $$
DECLARE r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261222160000')
  THEN RAISE EXCEPTION 'never-billed deletion ledger row absent'; END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.begin_account_checkout(uuid)', '3c80ce4432b0ad03329651fb44e8d62a23d398783ebfd1a7f18b3f3a35743fc9', true),
      ('public._account_completion_lock_v1(uuid,uuid,uuid,text)', '9ae77117f1133401a7f902e38bb811ec0856a9bc9154f098532b4641fb42f43a', false),
      ('public.acknowledge_account_completion_status_v1(uuid,uuid,text,text)', 'f91238915c63d7ba544bc7c3ab5f9804c512f7dc084c21b2ac370c9d04413621', true),
      ('public.read_account_completion_status_v1(uuid,text,text)', '10fce3a3b1aa6dc8110ababd73369e6cd89a4d02a7d0c563de04e443dab1d3b6', true),
      ('public._account_never_billed_v1(uuid,uuid)', '101293dcaaf466c1b16e23225237b5342f2852b7577058e9db82d9e297c67300', false),
      ('public._account_completion_general_live_v1(text)', '156a9db13a10c7c3c32cee3fae4eb282de8077b5bc1b1f82a7e2dff18ad17399', false),
      ('public._account_completion_activation_refusal_v1()', '02fd73903277a9a697e9c2bdb001b853f2a4e66ecba8b602d3d55f69b4475e38', false),
      ('public.propose_account_completion_activation_v1(text,text,text,uuid,bigint,text,jsonb)', '4fdcfdb484e42ec6159c2873eadc23661a61aee4b59b105293eb09f770f97d7c', false),
      ('public.confirm_account_completion_activation_v1(uuid,text,text)', '08df7804117c29b3e997c0ca41b67c4000041d6c2e48d33be1092b0aa1ad8884', true),
      ('public.deactivate_account_completion_v1(text)', '341bafab12044d058ab06d8dc8bf4991aca724bf43ccd66bd402870c1d8abcd5', false),
      ('public.reconcile_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)', 'a9b31dc923967560eba432667d2da1710b074f8dab2a808079bf998112b1eb74', false),
      ('public.release_unstarted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)', '947a4bc8f28bdc97346880892f4e866ffac7df5b37f11234140da21f8705a0c2', false)
    ) AS v(sig, src, service) LOOP
    IF to_regprocedure(r.sig) IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc WHERE oid = to_regprocedure(r.sig) AND prosecdef AND proconfig = ARRAY['search_path=""']
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') = r.src)
    THEN RAISE EXCEPTION 'never-billed routine differs: %', r.sig; END IF;
    IF has_function_privilege('anon',to_regprocedure(r.sig),'EXECUTE')
      OR has_function_privilege('authenticated',to_regprocedure(r.sig),'EXECUTE')
      OR (r.service IS NOT NULL AND has_function_privilege('service_role',to_regprocedure(r.sig),'EXECUTE') IS DISTINCT FROM r.service)
    THEN RAISE EXCEPTION 'never-billed routine grants differ: %', r.sig; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.account_completion_activations'::regclass AND relrowsecurity)
    OR has_table_privilege('anon','public.account_completion_activations','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('authenticated','public.account_completion_activations','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('service_role','public.account_completion_activations','SELECT,INSERT,UPDATE,DELETE')
  THEN RAISE EXCEPTION 'activation table is not closed to the API roles'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE enabled)
    OR EXISTS (SELECT 1 FROM public.account_completion_activations)
  THEN RAISE EXCEPTION 'deletion is not dormant after apply'; END IF;
END $$;
SELECT 'never-billed deletion installed and dormant; nothing was proposed, activated or changed';
