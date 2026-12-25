-- Second review 12-24: two requests for one saved take (a second tab, or a retry while the first still runs) were each
-- admitted under their own operation id, so the same coaching could be generated and paid for twice.
-- Forward-only; replaces admission only. Two rules, each bounded for EVERY serving path (Auto, Off, pinned, Fixed):
-- 1. A take whose generation is still 'admitted' is not admitted again under another id for 15 minutes. Auto ends within its one
--    45 s budget, but Off, pinned and Fixed requests have no bound of their own after the provider answers, so only the platform
--    ends them (a worker lives at most 400 s). 15 minutes is the age this schema already requires before an admitted operation
--    may be retired (fence_account_coaching_expired_v1), so a request is never treated as dead here sooner than there. A request
--    that died without settling stops blocking by itself after that.
-- 2. A take whose review was saved in the last 90 seconds is not admitted again. This covers a request that looked for the
--    saved review just before another request saved it; every call between that lookup and admission is bounded on every path.
--    The time is the take's receipt, written in the same transaction as the review. Showing the saved review again renews it,
--    which only repeats the refusal for a take that already has its review.
-- A failure that saved nothing ('refused' or 'unknown') never blocks: an explicit retry after it still works. Same id, locks,
-- order and grants as before; one index is added, no existing row is changed, and no Edge change is needed (any refusal already
-- sends nothing and is shown as unconfirmed).
BEGIN;
-- Building the index holds coaching writes for a moment; give up instead of queueing behind a long one.
SET LOCAL lock_timeout='3s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.begin_account_coaching_v1(uuid,uuid,uuid)')
      AND prosecdef AND md5(prosrc) = 'c733390608eb9d4bff3f38c18481800b') THEN
    RAISE EXCEPTION 'exact coaching admission predecessor required';
  END IF;
END $$;

-- Rule 1 reads only this take's newest still-admitted row: finished, unknown, expired and other takes' rows are
-- kept for good, so any broader index would let one account make every later request read more.
CREATE INDEX account_coaching_admitted_by_take ON public.account_coaching_operations(user_id,session_id,admitted_at)
  WHERE phase='admitted';

CREATE OR REPLACE FUNCTION public.begin_account_coaching_v1(p_user_id uuid,p_session_id uuid,p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'coaching identity required' USING ERRCODE='22023';
  END IF;
  -- Match the accepted pending/recording/checkout order: profile, account, then operation/session.
  PERFORM 1 FROM public.user_profiles WHERE id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('admitted',false,'reason','account_unavailable'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  IF EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id AND phase<>'open')
    OR EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=p_user_id AND phase<>'failed') THEN
    RETURN jsonb_build_object('admitted',false,'reason','account_closure_pending');
  END IF;
  IF EXISTS(SELECT 1 FROM public.account_coaching_operations WHERE operation_id=p_operation_id) THEN
    RETURN jsonb_build_object('admitted',false,'reason','operation_already_recorded');
  END IF;
  -- The profile lock above serializes two requests for one take, so the second one sees the first one's row.
  -- Still admitted: possibly still running on any path, for as long as the retirement age. Saved: see rule 2 above.
  -- Two exact lookups of one row each, so retained rows are never read: the newest admitted row (the index above, asked for in
  -- order because the planner may otherwise choose to scan the table), and the take's one receipt (primary key).
  IF (SELECT admitted_at FROM public.account_coaching_operations WHERE user_id=p_user_id AND session_id=p_session_id
      AND phase='admitted' ORDER BY admitted_at DESC LIMIT 1)>clock_timestamp()-interval '15 minutes'
    OR EXISTS(SELECT 1 FROM public.ai_suggestion_authority_receipts WHERE session_id=p_session_id AND user_id=p_user_id
      AND updated_at>clock_timestamp()-interval '90 seconds') THEN
    RETURN jsonb_build_object('admitted',false,'reason','coaching_in_progress');
  END IF;
  PERFORM 1 FROM public.sessions WHERE id=p_session_id AND user_id=p_user_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('admitted',false,'reason','session_unavailable'); END IF;
  INSERT INTO public.account_coaching_operations(operation_id,user_id,session_id)
    VALUES(p_operation_id,p_user_id,p_session_id);
  RETURN jsonb_build_object('admitted',true,'operationId',p_operation_id);
END;
$$;

REVOKE ALL ON FUNCTION public.begin_account_coaching_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_account_coaching_v1(uuid,uuid,uuid) TO service_role;

COMMIT;
