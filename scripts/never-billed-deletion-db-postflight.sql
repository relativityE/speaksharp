-- Read-only verification after the 20261222160000 exact apply: the ledger row, every new or replaced routine exactly as
-- reviewed with its grants, the activation and superseded-history tables closed to the API roles, and deletion still OFF with nothing proposed.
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
      ('public.deactivate_account_completion_activation_v1(text,uuid)', 'fe024fd4ef2b355c3eb5ce264c9eff896cc9354d531919c9181732c9c870b504', false),
      ('public.reconcile_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)', 'a9b31dc923967560eba432667d2da1710b074f8dab2a808079bf998112b1eb74', false),
      ('public.release_unstarted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)', '6599889bf65344c36c8bba62535544b33e1d3e88a960e388393cea11d8ba9b38', false),
      ('public.resume_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)', 'e9a30096289c684fe783397c5fb26e26cfe307ad2f05dcf0f3bb5b07ecfbb840', false),
      ('public._account_completion_stage_evidence_v1(uuid,text,text)', 'e82e293e228074f82a6207a9d17d1ace99f44d56d73bd6825e271031c2490205', false),
      ('public._account_completion_carried_verified_v1(uuid,uuid,text)', 'b28b69bca25beba63f21e954567a362e797578879e9afa9e82c8eb28c9a67439', false),
      ('public._account_completion_superseded_immutable_v1()', 'b5802a3d7f40b0ba768ce28846f98252bed4e16a92babb92f4225c6c98464b6c', false),
      ('public._account_completion_unbegun_v1(uuid,uuid)', '2c00dcdbc41a86ce5a7c8c309f213c242231ccb59b2113f75deb83f3eeb796fe', false),
      ('public.retire_disabled_account_completion_coverage_v1(uuid,text,uuid,bigint,text,jsonb)', '4575366b0b610b380d11ba4f2f94d3fa02ec914b40adc1792399c40ebc0f5473', false),
      ('public.begin_account_completion_stage_v1(uuid,uuid,uuid,text,text)', 'cf579a35ac0382b80ccf175c2e607f7e21ab76e06b646f8e16db1fa1c45154d1', true),
      ('public.claim_account_pending_completion_v1(uuid,uuid,text)', '1d7c61ea528b67510bc31cef11a3a38b2da7ff76d427227b4c7e344bbed24f05', true)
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
  FOR r IN SELECT * FROM (VALUES ('public.account_completion_superseded_executions'), ('public.account_completion_superseded_stages'),
      ('public.account_completion_retired_coverage')) AS v(tbl) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = r.tbl::regclass AND relrowsecurity)
      OR has_table_privilege('anon',r.tbl,'SELECT,INSERT,UPDATE,DELETE')
      OR has_table_privilege('authenticated',r.tbl,'SELECT,INSERT,UPDATE,DELETE')
      OR has_table_privilege('service_role',r.tbl,'SELECT,INSERT,UPDATE,DELETE')
    THEN RAISE EXCEPTION 'superseded history is not closed to the API roles: %', r.tbl; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = r.tbl::regclass AND NOT tgisinternal AND tgenabled = 'O'
        AND tgfoid = to_regprocedure('public._account_completion_superseded_immutable_v1()') AND tgtype = 19)
    THEN RAISE EXCEPTION 'superseded history is not immutable: %', r.tbl; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.account_completion_superseded_executions)
    OR EXISTS (SELECT 1 FROM public.account_completion_retired_coverage)
  THEN RAISE EXCEPTION 'superseded history is not empty after apply'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE enabled)
    OR EXISTS (SELECT 1 FROM public.account_completion_activations)
  THEN RAISE EXCEPTION 'deletion is not dormant after apply'; END IF;
END $$;
SELECT 'never-billed deletion installed and dormant; nothing was proposed, activated or changed';
