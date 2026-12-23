-- A new account deletion request is admitted only when deletion can actually finish for that account.
--
-- Before this migration, issuing the emailed link and confirming it created a pending closure attempt and a pending billing
-- fence whether or not completion was live, so with deletion off a customer could enter an indefinite pending state with billing
-- fenced and no exit. Now both steps require, under the account's own locks:
--   * the reviewed general-live authority for the worker's own runtime scope: an enabled configuration for exactly that scope,
--     joined to a confirmed, non-deactivated activation, with no open qualification grant (_account_completion_general_live_v1);
--   * a never-billed account (_account_never_billed_v1), the only population general completion serves.
-- Both steps hold the configuration row FOR SHARE, which every availability change locks FOR UPDATE, so a change in availability
-- is serialized with admission and cannot land between the check and the writes. Admission is re-checked at confirmation, so availability that ends between the request and the confirmation refuses there with
-- no attempt, fence or token change. A request already pending keeps its duplicate acknowledgement and every existing recovery
-- path unchanged. The two-argument entry points are dropped, so a stale caller fails closed rather than bypassing admission.
BEGIN;

CREATE FUNCTION public._account_closure_admission_v1(p_user_id uuid, p_scope_digest text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_user_id IS NOT NULL AND p_scope_digest IS NOT NULL AND p_scope_digest ~ '^[a-f0-9]{64}$'
    AND public._account_completion_general_live_v1(p_scope_digest) IS TRUE
    AND public._account_never_billed_v1(p_user_id,NULL) IS TRUE
$$;

DROP FUNCTION public.issue_account_closure_pending_token(uuid,text);
DROP FUNCTION public.begin_account_closure_pending(uuid,text,boolean);

-- 'issued' carries the new request; 'busy' is the existing rate/open-request refusal; 'unavailable' is the business state in
-- which no token is written.
CREATE FUNCTION public.issue_account_closure_pending_token(p_user_id uuid, p_token_hash text, p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record;
BEGIN
  PERFORM 1 FROM public.user_profiles WHERE id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account profile unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  -- Every availability change (confirm, deactivate, proposal expiry, grant) holds this row FOR UPDATE, so admission and the writes
  -- below are serialized with it: an availability change cannot commit between the check and the fence. Same order as the lock.
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton FOR SHARE;
  IF NOT public._account_closure_admission_v1(p_user_id,p_scope_digest) THEN
    RETURN jsonb_build_object('outcome','unavailable'); END IF;
  SELECT * INTO r FROM public.issue_account_closure_token(p_user_id,p_token_hash);
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','busy'); END IF;
  RETURN jsonb_build_object('outcome','issued','requestId',r.request_id,'expiresAt',r.expires_at);
END;
$$;

CREATE FUNCTION public.begin_account_closure_pending(p_user_id uuid,p_token_hash text,p_confirm_irreversible boolean,
  p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.account_closure_tokens; a public.account_closure_attempts;
BEGIN
  IF p_confirm_irreversible IS DISTINCT FROM true THEN RAISE EXCEPTION 'explicit confirmation required'; END IF;
  PERFORM 1 FROM public.user_profiles WHERE id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  -- Every availability change (confirm, deactivate, proposal expiry, grant) holds this row FOR UPDATE, so admission and the writes
  -- below are serialized with it: an availability change cannot commit between the check and the fence. Same order as the lock.
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton FOR SHARE;
  SELECT x.* INTO t FROM public.account_closure_tokens x JOIN auth.users u ON u.id=x.user_id
    WHERE x.user_id=p_user_id AND x.token_hash=p_token_hash
      AND u.email_confirmed_at IS NOT NULL AND lower(btrim(u.email))=x.email_normalized FOR UPDATE OF x;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.account_closure_attempts WHERE user_id=p_user_id FOR UPDATE;
  -- A duplicate can ACK this exact consumed request, never consume again or
  -- adopt another token. Authenticated status recovery needs no token at all.
  IF a.phase='pending' AND a.request_id=t.request_id AND t.phase='processing' AND t.consumed_at IS NOT NULL
    THEN RETURN public.inspect_account_closure_pending(p_user_id); END IF;
  IF (a.user_id IS NOT NULL AND a.phase<>'failed') OR t.phase<>'issued' OR t.consumed_at IS NOT NULL
    OR t.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  -- Availability is decided again here: a request issued while deletion was live does not outlive the end of that availability.
  IF NOT public._account_closure_admission_v1(p_user_id,p_scope_digest) THEN
    RETURN jsonb_build_object('outcome','unavailable'); END IF;
  INSERT INTO public.account_billing_fences(user_id,phase,request_id) VALUES(p_user_id,'pending',t.request_id)
    ON CONFLICT(user_id) DO UPDATE SET phase='pending',request_id=EXCLUDED.request_id;
  INSERT INTO public.account_closure_attempts(user_id,request_id,claimed_email,phase)
    VALUES(p_user_id,t.request_id,t.email_normalized,'pending') ON CONFLICT(user_id) DO UPDATE
    SET request_id=EXCLUDED.request_id,claimed_email=EXCLUDED.claimed_email,phase='pending',updated_at=clock_timestamp(),
      drain_attestation_id=NULL,drain_generation=NULL,drain_binding_digest=NULL,drain_context=NULL
    WHERE account_closure_attempts.phase='failed';
  UPDATE public.account_closure_tokens SET phase='processing',consumed_at=clock_timestamp()
    WHERE user_id=p_user_id AND request_id=t.request_id;
  UPDATE public.account_checkout_operations SET closure_request_id=t.request_id
    WHERE user_id=p_user_id;
  IF t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'closure token expired'; END IF;
  RETURN public.inspect_account_closure_pending(p_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public._account_closure_admission_v1(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text),
  public.begin_account_closure_pending(uuid,text,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text),
  public.begin_account_closure_pending(uuid,text,boolean,text) TO service_role;
COMMIT;
