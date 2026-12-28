-- Read-only verification after the 20261227190000 exact apply (account deletion for paying customers), and before and after deletion
-- is switched on (scripts/lib/accountCompletionActivePostflight.mjs): the three ledger rows, every routine of the deletion path exactly
-- as reviewed with its grants, the replaced signatures absent, its tables closed to the API roles, and deletion still OFF.
-- Applying the migration switches nothing on; activation is a separate operator step.
DO $$
DECLARE r record;
BEGIN
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version IN ('20261222160000','20261223020000','20261227190000')) <> 3
  THEN RAISE EXCEPTION 'account deletion ledger rows absent'; END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public._account_closure_admission_v1(uuid,text)', 'aff8bf5ce982d9f77bc5f3a095f38a00457595abb8fb36868a590c611962de6d', false),
      ('public._account_completion_activation_refusal_v1()', '568c4b0e55db4f2587c846e75117654ec843e0a343ed3174b1793e350a3647f7', false),
      ('public._account_completion_carried_verified_v1(uuid,uuid,text)', '54099452d4aa2b7caa2b29ada3faddd65ad581d7f9b885f2bd30f1e23be95e42', false),
      ('public._account_completion_general_live_v1(text)', '156a9db13a10c7c3c32cee3fae4eb282de8077b5bc1b1f82a7e2dff18ad17399', false),
      ('public._account_completion_lock_v1(uuid,uuid,uuid,text)', 'f2b214f4da67511ac160099f54c2ecab2454d2cafdf8d2055e3a41c5ef25195c', false),
      ('public._account_completion_stage_evidence_v1(uuid,text,text)', 'e82e293e228074f82a6207a9d17d1ace99f44d56d73bd6825e271031c2490205', false),
      ('public._account_completion_superseded_immutable_v1()', 'b5802a3d7f40b0ba768ce28846f98252bed4e16a92babb92f4225c6c98464b6c', false),
      ('public._account_completion_unbegun_v1(uuid,uuid)', '60cdc882b53bbbead56c0aed38c479cdf18586bba235a93dc76d5ad1193cf6e0', false),
      ('public._account_deletion_eligible_v1(uuid,uuid)', 'ba7e77a6279c8f5d7c231e1916f5d55badfb36ca852a9b8d9ae4cef367a3b213', false),
      ('public._account_workers_settled_v1(jsonb)', '4885e7307cabbe541e2e139f6560111dbad1fb03a2c8bca311b52c472bfe9166', false),
      ('public.acknowledge_account_completion_status_v1(uuid,uuid,text,text)', '71ba07ba37d1cb9fd942eda245d3e863c48ad0a0c4d4d2aa235df395b409e658', true),
      ('public.begin_account_checkout(uuid)', 'be3df658eaff6917419435adf098a6e3a34d71c4588d974e4cf28eb77d70a9ce', true),
      ('public.begin_account_closure_pending(uuid,text,boolean,text)', 'a6f573fad1bba3ef8b30d90c070c176ebe8bf1c121214f610cd1ac7601cdf243', true),
      ('public.begin_account_completion_stage_v1(uuid,uuid,uuid,text,text)', 'cf579a35ac0382b80ccf175c2e607f7e21ab76e06b646f8e16db1fa1c45154d1', true),
      ('public.begin_account_portal_v1(uuid,jsonb)', '7454af51009b8b500e454d11801f0859c50fe89dd36884d5c52b7046d579fb31', true),
      ('public.claim_account_pending_completion_v1(uuid,uuid,text)', '1d7c61ea528b67510bc31cef11a3a38b2da7ff76d427227b4c7e344bbed24f05', true),
      ('public.confirm_account_completion_activation_v1(uuid,text,text)', 'd0ddf61f7272bae47a2b510dff0c0379e1431a64245c028b83516b0b79aebd96', true),
      ('public.deactivate_account_completion_activation_v1(text,uuid)', 'fe024fd4ef2b355c3eb5ce264c9eff896cc9354d531919c9181732c9c870b504', false),
      ('public.deactivate_account_completion_v1(text)', '341bafab12044d058ab06d8dc8bf4991aca724bf43ccd66bd402870c1d8abcd5', false),
      ('public.finish_account_portal_v1(uuid,uuid)', '9159c36c7f0d4f76609629a31e658def70da3a5333ff7f8d46cf52bb3c3c3b82', true),
      ('public.inspect_account_portal_v1(uuid)', '0c103300413469afa989ecd0059718fcc127b96f3010db0e8db98160e163e7b7', true),
      ('public.issue_account_closure_pending_token(uuid,text,text)', '65c149380b943dfccb0c37cccde74fb1bc3d7c7fb8e87c33dda2fb6a08776679', true),
      ('public.propose_account_completion_activation_v2(text,text,text,jsonb)', 'fb8539d1b2ff018dc109aa8aa6e57aeefb055f263c0412206ba9b6876039c7c8', false),
      ('public.read_account_completion_status_v1(uuid,text,text)', '10fce3a3b1aa6dc8110ababd73369e6cd89a4d02a7d0c563de04e443dab1d3b6', true),
      ('public.reconcile_interrupted_account_completion_v2(uuid,text)', '4e04c73f89b24f43ea8b1d447bcf4b12f07022065ae1082000a119be0c3768bb', false),
      ('public.release_unstarted_account_completion_v2(uuid,text)', 'b2c1bfe2a528abd6d000afadb5f2cb03cf9945240cfb4e4f78d721d618032f1f', false),
      ('public.resume_interrupted_account_completion_v2(uuid,text)', 'b0f63cd21dbc72cea36b6758cec1674d6328829cb5699806fadc8ae24907369b', false),
      ('public.retire_disabled_account_completion_coverage_v2(uuid,text)', '8969bb233ae2821f7da68270b68cecc1cea5ce1d9720fb1ec1868a22f0f4d023', false)
    ) AS v(sig, src, service) LOOP
    IF to_regprocedure(r.sig) IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc WHERE oid = to_regprocedure(r.sig) AND prosecdef AND proconfig = ARRAY['search_path=""']
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') = r.src)
    THEN RAISE EXCEPTION 'deletion routine differs: %', r.sig; END IF;
    IF has_function_privilege('anon',to_regprocedure(r.sig),'EXECUTE')
      OR has_function_privilege('authenticated',to_regprocedure(r.sig),'EXECUTE')
      OR (r.service IS NOT NULL AND has_function_privilege('service_role',to_regprocedure(r.sig),'EXECUTE') IS DISTINCT FROM r.service)
    THEN RAISE EXCEPTION 'deletion routine grants differ: %', r.sig; END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES ('public._account_never_billed_v1(uuid,uuid)'),
      ('public.propose_account_completion_activation_v1(text,text,text,uuid,bigint,text,jsonb)'),
      ('public.reconcile_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)'),
      ('public.release_unstarted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)'),
      ('public.resume_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb)'),
      ('public.retire_disabled_account_completion_coverage_v1(uuid,text,uuid,bigint,text,jsonb)')) AS v(sig) LOOP
    IF to_regprocedure(r.sig) IS NOT NULL THEN RAISE EXCEPTION 'a replaced deletion routine is still present: %', r.sig; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.account_portal_operations'::regclass AND relrowsecurity)
    OR has_table_privilege('anon','public.account_portal_operations','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('authenticated','public.account_portal_operations','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('service_role','public.account_portal_operations','SELECT,INSERT,UPDATE,DELETE')
  THEN RAISE EXCEPTION 'portal openings are not closed to the API roles'; END IF;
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
SELECT 'account deletion installed and dormant; nothing was proposed, activated or changed';
