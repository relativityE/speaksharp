-- Disposable fully migrated Supabase only (main-completion-qualification-137). Sequential, not a race proof: the native
-- two-session race is tests/db/account-completion-qualification-realpg.test.mjs. Every identity, grant and coverage row below
-- is synthetic and the whole transaction rolls back.
BEGIN;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='5s';

DO $$
DECLARE g regprocedure:='public.grant_account_completion_qualification_v1(text,uuid,uuid,text,integer,text,text)'::regprocedure;
  r regprocedure:='public.revoke_account_completion_qualification_v1(text,uuid)'::regprocedure; role_name text;
BEGIN
  IF (SELECT enabled FROM public.account_completion_configuration) IS DISTINCT FROM false
    OR (SELECT scope_digest FROM public.account_completion_configuration) IS NOT NULL THEN
    RAISE EXCEPTION 'qualification proof requires disabled unbound configuration';
  END IF;
  -- Coverage names its own expiry: NOT NULL and no default survives.
  IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.account_completion_coverage'::regclass AND attname='expires_at'
      AND attnotnull AND NOT atthasdef AND atttypid='timestamptz'::regtype) THEN
    RAISE EXCEPTION 'coverage expiry column mismatch';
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

-- The real Auth/signup trigger path, with this proof's own marked disposable address.
INSERT INTO auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
  VALUES('b9290000-0000-4000-8000-000000000001','acq-46000000000-1-chain@example.test',now(),'{}','{}');

DO $$
DECLARE actor uuid:='b9290000-0000-4000-8000-000000000001'; run text:='46000000000-1'; v_request uuid; v_exec uuid;
  scope text:=repeat('d',64); granted jsonb; receipt jsonb; revoked jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM public.issue_account_closure_pending_token(actor,repeat('7',64));
  PERFORM public.begin_account_closure_pending(actor,repeat('7',64),true);
  RESET ROLE;
  SELECT a.request_id INTO STRICT v_request FROM public.account_closure_attempts a WHERE a.user_id=actor AND a.phase='pending';
  -- TTL bounds: missing, zero, negative and over-cap are refused with nothing changed.
  IF public.grant_account_completion_qualification_v1(run,actor,v_request,scope,NULL,'chain legacy ref','chain portal ref')->>'reason' IS DISTINCT FROM 'ttl_invalid'
    OR public.grant_account_completion_qualification_v1(run,actor,v_request,scope,0,'chain legacy ref','chain portal ref')->>'reason' IS DISTINCT FROM 'ttl_invalid'
    OR public.grant_account_completion_qualification_v1(run,actor,v_request,scope,901,'chain legacy ref','chain portal ref')->>'reason' IS DISTINCT FROM 'ttl_invalid'
    OR (SELECT enabled FROM public.account_completion_configuration) THEN
    RAISE EXCEPTION 'TTL bound not enforced';
  END IF;
  granted:=public.grant_account_completion_qualification_v1(run,actor,v_request,scope,600,'chain legacy ref','chain portal ref');
  IF granted->>'outcome' IS DISTINCT FROM 'granted' THEN RAISE EXCEPTION 'real-schema grant failed: %', granted; END IF;
  SET LOCAL ROLE service_role;
  IF public.issue_account_completion_status_v1(actor,v_request,scope,repeat('6',64)) IS NULL
    OR public.acknowledge_account_completion_status_v1(actor,v_request,scope,repeat('6',64)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'real-schema status acknowledgment failed';
  END IF;
  v_exec:=(public.claim_account_pending_completion_v1(actor,v_request,scope)->>'executionId')::uuid;
  IF v_exec IS NULL THEN RAISE EXCEPTION 'real-schema claim under a live grant failed'; END IF;
  receipt:=public.begin_account_completion_stage_v1(actor,v_request,v_exec,scope,'retain_trial');
  IF receipt->>'phase' IS DISTINCT FROM 'dispatch' THEN RAISE EXCEPTION 'stage did not dispatch under a live grant'; END IF;
  RESET ROLE;
  IF public._account_completion_lock_v1(actor,v_request,v_exec,scope) IS DISTINCT FROM true THEN RAISE EXCEPTION 'live lock refused'; END IF;
  -- The already-issued grant crosses its expiry (time is moved on its own rows; nothing else changes).
  UPDATE public.account_completion_qualification_grants SET granted_at=clock_timestamp()-interval '10 minutes',
    expires_at=clock_timestamp()-interval '1 second' WHERE grant_id=(granted->>'grantId')::uuid;
  UPDATE public.account_completion_coverage SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=actor;
  IF public._account_completion_lock_v1(actor,v_request,v_exec,scope) IS DISTINCT FROM false THEN RAISE EXCEPTION 'expired lock admitted'; END IF;
  SET LOCAL ROLE service_role;
  IF public.begin_account_completion_stage_v1(actor,v_request,v_exec,scope,'remove_storage') IS NOT NULL
    OR public.finish_account_completion_stage_v1(actor,v_request,v_exec,scope,'retain_trial','completed') IS NOT NULL
    OR public.complete_account_pending_completion_v1(actor,v_request,v_exec,scope) IS NOT NULL THEN
    RAISE EXCEPTION 'an irreversible step ran after expiry';
  END IF;
  receipt:=public.finish_account_completion_stage_v1(actor,v_request,v_exec,scope,'retain_trial','unknown');
  IF receipt->>'phase' IS DISTINCT FROM 'unknown' THEN RAISE EXCEPTION 'unknown settlement path closed after expiry'; END IF;
  RESET ROLE;
  -- Revoke is bound to the exact run and grant.
  revoked:=public.revoke_account_completion_qualification_v1('46000000000-2',(granted->>'grantId')::uuid);
  IF revoked->>'outcome' IS DISTINCT FROM 'not_found' THEN RAISE EXCEPTION 'wrong-run revoke accepted'; END IF;
  revoked:=public.revoke_account_completion_qualification_v1(run,(granted->>'grantId')::uuid);
  IF revoked->>'outcome' IS DISTINCT FROM 'revoked' OR (revoked->>'completionEnabled')::boolean OR (revoked->>'liveGrants')::int<>0
    OR (revoked->>'grantCoverageRows')::int<>0 THEN
    RAISE EXCEPTION 'exact-run revoke readback mismatch: %', revoked;
  END IF;
  IF (SELECT enabled OR scope_digest IS NOT NULL FROM public.account_completion_configuration) THEN
    RAISE EXCEPTION 'revoke left completion enabled';
  END IF;
END $$;

SELECT 'ACCOUNT COMPLETION QUALIFICATION REAL-SCHEMA INVARIANTS PASSED';
ROLLBACK;
