-- Disposable fully migrated Supabase only (main-completion-qualification-137). Single use, no clock. Sequential, not a race proof: the native
-- two-session race is tests/db/account-completion-qualification-realpg.test.mjs. Every identity, grant and coverage row below
-- is synthetic and the whole transaction rolls back.
BEGIN;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='5s';

DO $$
DECLARE g regprocedure:='public.grant_account_completion_qualification_v1(text,uuid,uuid,text,text,text)'::regprocedure;
  r regprocedure:='public.revoke_account_completion_qualification_v1(text,uuid)'::regprocedure; role_name text;
BEGIN
  IF (SELECT enabled FROM public.account_completion_configuration) IS DISTINCT FROM false
    OR (SELECT scope_digest FROM public.account_completion_configuration) IS NOT NULL THEN
    RAISE EXCEPTION 'qualification proof requires disabled unbound configuration';
  END IF;
  -- Coverage is single use: a nullable consumed_at, and no time column decides anything.
  IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.account_completion_coverage'::regclass AND attname='consumed_at'
      AND NOT attnotnull AND atttypid='timestamptz'::regtype AND NOT attisdropped)
    OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid IN ('public.account_completion_coverage'::regclass,
      'public.account_completion_qualification_grants'::regclass) AND attname='expires_at' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'single-use coverage column mismatch';
  END IF;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(role_name,g,'EXECUTE') OR has_function_privilege(role_name,r,'EXECUTE')
      OR has_table_privilege(role_name,'public.account_completion_qualification_grants','SELECT') THEN
      RAISE EXCEPTION 'qualification grant/revoke reachable by %', role_name;
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid IN (g,r) AND a.grantee=0 AND a.privilege_type='EXECUTE')
    OR NOT (SELECT bool_and(prosecdef AND 'search_path=""'=ANY(coalesce(proconfig,ARRAY[]::text[]))) FROM pg_proc WHERE oid IN (g,r)) THEN
    RAISE EXCEPTION 'qualification function ACL or definer mismatch';
  END IF;
END $$;

-- The real Auth/signup trigger path: this proof's own marked disposable address, and one unmarked account.
INSERT INTO auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
  VALUES('b9290000-0000-4000-8000-000000000001','acq-46000000000-1-chain@example.test',now(),'{}','{}'),
        ('b9290000-0000-4000-8000-000000000002','unmarked-chain@example.test',now(),'{}','{}');

DO $$
DECLARE actor uuid:='b9290000-0000-4000-8000-000000000001'; other uuid:='b9290000-0000-4000-8000-000000000002';
  run text:='46000000000-1'; v_request uuid; v_other uuid; v_exec uuid; scope text:=repeat('d',64); granted jsonb; receipt jsonb;
  revoked jsonb; k text;
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM public.issue_account_closure_pending_token(actor,repeat('7',64));
  PERFORM public.begin_account_closure_pending(actor,repeat('7',64),true);
  PERFORM public.issue_account_closure_pending_token(other,repeat('5',64));
  PERFORM public.begin_account_closure_pending(other,repeat('5',64),true);
  RESET ROLE;
  SELECT a.request_id INTO STRICT v_request FROM public.account_closure_attempts a WHERE a.user_id=actor AND a.phase='pending';
  SELECT a.request_id INTO STRICT v_other FROM public.account_closure_attempts a WHERE a.user_id=other AND a.phase='pending';
  -- Only this run's marked disposable account can be granted.
  IF public.grant_account_completion_qualification_v1(run,other,v_other,scope,'chain legacy ref','chain portal ref')->>'reason'
      IS DISTINCT FROM 'account_not_marked_disposable' OR (SELECT enabled FROM public.account_completion_configuration) THEN
    RAISE EXCEPTION 'an unmarked account was granted';
  END IF;
  granted:=public.grant_account_completion_qualification_v1(run,actor,v_request,scope,'chain legacy ref','chain portal ref');
  IF granted->>'outcome' IS DISTINCT FROM 'granted' THEN RAISE EXCEPTION 'real-schema grant failed: %', granted; END IF;
  SET LOCAL ROLE service_role;
  IF public.issue_account_completion_status_v1(actor,v_request,scope,repeat('6',64)) IS NULL
    OR public.acknowledge_account_completion_status_v1(actor,v_request,scope,repeat('6',64)) IS DISTINCT FROM true
    OR public.issue_account_completion_status_v1(other,v_other,scope,repeat('4',64)) IS NULL
    OR public.acknowledge_account_completion_status_v1(other,v_other,scope,repeat('4',64)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'real-schema status acknowledgment failed';
  END IF;
  -- The grant reaches only its own request.
  IF public.claim_account_pending_completion_v1(other,v_other,scope)->>'outcome' IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'another account claimed under the grant';
  END IF;
  v_exec:=(public.claim_account_pending_completion_v1(actor,v_request,scope)->>'executionId')::uuid;
  IF v_exec IS NULL THEN RAISE EXCEPTION 'real-schema claim under a live grant failed'; END IF;
  RESET ROLE;
  -- The real free-account effects, then actual Auth deletion, then the one completion.
  FOREACH k IN ARRAY ARRAY['retain_trial','remove_storage','delete_auth'] LOOP
    SET LOCAL ROLE service_role;
    receipt:=public.begin_account_completion_stage_v1(actor,v_request,v_exec,scope,k);
    RESET ROLE;
    IF receipt->>'phase' IS DISTINCT FROM 'dispatch' THEN RAISE EXCEPTION 'stage % did not dispatch', k; END IF;
    IF k='retain_trial' THEN PERFORM public.preserve_account_trial_email(actor); END IF;
    IF k='delete_auth' THEN DELETE FROM auth.users WHERE id=actor; END IF;
    SET LOCAL ROLE service_role;
    receipt:=public.finish_account_completion_stage_v1(actor,v_request,v_exec,scope,k,'completed');
    RESET ROLE;
    IF receipt->>'phase' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'stage % did not complete', k; END IF;
  END LOOP;
  SET LOCAL ROLE service_role;
  receipt:=public.complete_account_pending_completion_v1(actor,v_request,v_exec,scope);
  RESET ROLE;
  IF receipt->>'phase' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'single completion failed: %', receipt; END IF;
  -- Single use: consumed in the same transaction, and completion is off again.
  IF NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=actor AND consumed_at IS NOT NULL)
    OR (SELECT end_reason FROM public.account_completion_qualification_grants WHERE grant_id=(granted->>'grantId')::uuid) IS DISTINCT FROM 'consumed'
    OR (SELECT enabled OR scope_digest IS NOT NULL FROM public.account_completion_configuration) THEN
    RAISE EXCEPTION 'completion did not consume the single-use grant';
  END IF;
  IF public._account_completion_lock_v1(actor,v_request,v_exec,scope) IS DISTINCT FROM false THEN RAISE EXCEPTION 'consumed lock admitted'; END IF;
  SET LOCAL ROLE service_role;
  IF public.claim_account_pending_completion_v1(other,v_other,scope) IS NOT NULL THEN RAISE EXCEPTION 'a second claim was admitted'; END IF;
  RESET ROLE;
  -- Revoke is bound to the exact run and grant; a late revoke of the consumed grant changes nothing.
  revoked:=public.revoke_account_completion_qualification_v1('46000000000-2',(granted->>'grantId')::uuid);
  IF revoked->>'outcome' IS DISTINCT FROM 'not_found' THEN RAISE EXCEPTION 'wrong-run revoke accepted'; END IF;
  revoked:=public.revoke_account_completion_qualification_v1(run,(granted->>'grantId')::uuid);
  IF revoked->>'outcome' IS DISTINCT FROM 'already_ended' OR (revoked->>'completionEnabled')::boolean THEN
    RAISE EXCEPTION 'exact-run revoke readback mismatch: %', revoked;
  END IF;
END $$;

SELECT 'ACCOUNT COMPLETION QUALIFICATION REAL-SCHEMA INVARIANTS PASSED';
ROLLBACK;
