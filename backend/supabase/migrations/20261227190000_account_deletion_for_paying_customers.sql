BEGIN;

-- Account deletion for paying customers, with payments on.
--
-- Before this, deletion served only accounts that were never billed, refused every checkout while it was on, and could not be
-- switched on at all: its activation required drain evidence that no part of the system can produce. This migration changes
-- schema and functions only. Applying it does not switch deletion on, enroll anyone or change any account.
--
--   * Checkout and deletion exclude each other PER ACCOUNT, through the locks and fence both already take.
--   * An account with a bound Stripe customer is eligible. Its worker cancels, settles and deletes the customer before the
--     account itself; those stages already existed and were unreachable.
--   * Activation requires all four billing and deletion workers to run one released commit, deployed at least 15 minutes ago,
--     and recovery of an interrupted deletion waits 15 minutes past that execution's own deadline. The per-account fence, not
--     the clock, is what stops a new payment. The wait is only a minimum: an effect whose result is unknown stays held until
--     its own record and Stripe settle it.
DO $guard$
BEGIN
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton AND NOT enabled AND scope_digest IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'completion must remain disabled before paid deletion apply'; END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_activations) OR EXISTS(SELECT 1 FROM public.account_completion_executions)
    THEN RAISE EXCEPTION 'no activation or execution may exist before paid deletion apply'; END IF;
END;
$guard$;

-- Billing-portal openings whose result is not known: one row from just before the Stripe call until Stripe has answered it. The
-- row keeps exactly what was asked, so the same question can be put to Stripe again under the same idempotency key (the
-- operation id), and a one-way mark (SHA-256) of the Stripe key that asked, because only that key can ask it again. It names the
-- account's own customer and subscription, as its profile does, and never holds a portal link.
CREATE TABLE public.account_portal_operations (
  operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  request jsonb NOT NULL CHECK (coalesce(jsonb_typeof(request)='object'
    AND request-ARRAY['customer','flow','subscription','returnUrl','credential']='{}'::jsonb
    AND jsonb_typeof(request->'customer')='string' AND jsonb_typeof(request->'returnUrl')='string'
    AND jsonb_typeof(request->'credential')='string' AND request->>'credential' ~ '^[0-9a-f]{64}$'
    AND CASE request->>'flow' WHEN 'manage' THEN request->'subscription'='null'::jsonb
      WHEN 'cancel' THEN jsonb_typeof(request->'subscription')='string' ELSE false END, false)),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX account_portal_operations_user ON public.account_portal_operations(user_id);
ALTER TABLE public.account_portal_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_portal_operations FROM PUBLIC, anon, authenticated, service_role;

-- 1. Eligible: the account's billing identity is unambiguous. Either nothing was ever billed, or exactly one Stripe customer is
--    bound to this profile and to no other. Paid status without a customer, a customer another profile also claims, or a
--    checkout completed for a different customer is refused.
CREATE FUNCTION public._account_deletion_eligible_v1(p_user_id uuid, p_execution_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT (EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.id=p_user_id
        AND ((p.stripe_customer_id IS NULL AND p.stripe_subscription_id IS NULL AND p.subscription_status IS DISTINCT FROM 'pro')
          OR (btrim(p.stripe_customer_id)<>'' AND NOT EXISTS(SELECT 1 FROM public.user_profiles x
            WHERE x.id<>p.id AND x.stripe_customer_id=p.stripe_customer_id)))
        AND NOT EXISTS(SELECT 1 FROM public.account_checkout_operations o WHERE o.user_id=p.id
          AND o.completed_customer_id IS NOT NULL AND o.completed_customer_id IS DISTINCT FROM p.stripe_customer_id)
        AND NOT EXISTS(SELECT 1 FROM public.account_completion_executions e WHERE e.user_id=p.id
          AND e.customer_id IS DISTINCT FROM p.stripe_customer_id))
      OR (p_execution_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.id=p_user_id)
        AND EXISTS(SELECT 1 FROM public.account_completion_executions e JOIN public.account_completion_stages s ON s.execution_id=e.execution_id
          WHERE e.execution_id=p_execution_id AND e.user_id=p_user_id AND s.key='delete_auth' AND s.phase IN ('started','completed','unknown'))))
    AND (p_execution_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.account_checkout_operations o
      WHERE o.user_id=p_user_id AND o.phase<>'settled'))
    AND NOT EXISTS(SELECT 1 FROM public.account_checkout_snapshot_permits sp WHERE sp.user_id=p_user_id)
    AND NOT EXISTS(SELECT 1 FROM public.account_closure_billing_permits bp WHERE bp.user_id=p_user_id)
    AND NOT EXISTS(SELECT 1 FROM public.account_portal_operations po WHERE po.user_id=p_user_id)
$$;

-- 2. The cutoff that rejects old admission paths: all four workers that can write billing or deletion state run ONE released
--    commit, which the activation tool has shown to contain the per-account checkout and portal reservations, and each has been
--    deployed for at least 15 minutes. The wait is a minimum, never evidence that an earlier effect did not happen: anything
--    unresolved stays held by its own account's fence. A missing, extra, malformed or future entry answers false.
CREATE FUNCTION public._account_workers_settled_v1(p_workers jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE names text[]:=ARRAY['account-closure','stripe-billing-portal','stripe-checkout','stripe-webhook']; n text;
BEGIN
  IF jsonb_typeof(p_workers) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_workers) k) IS DISTINCT FROM names THEN RETURN false; END IF;
  FOREACH n IN ARRAY names LOOP
    IF coalesce(p_workers->n->>'version','') !~ '^[1-9][0-9]{0,8}$'
      OR coalesce(p_workers->n->>'release','') !~ '^[a-f0-9]{40}$'
      OR p_workers->n->>'release' IS DISTINCT FROM p_workers->names[1]->>'release'
      OR coalesce(p_workers->n->>'deployedAt','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,12}Z$'
      OR (p_workers->n->>'deployedAt')::timestamptz>clock_timestamp()-interval '15 minutes' THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

ALTER TABLE public.account_completion_activations DROP COLUMN drain_attestation_id, DROP COLUMN drain_generation,
  DROP COLUMN drain_binding_digest, DROP COLUMN drain_context, ADD COLUMN worker_evidence jsonb NOT NULL;

-- 3. Activation. An unsettled checkout belongs to its own account and no longer blocks everyone else's deletion.
CREATE OR REPLACE FUNCTION public._account_completion_activation_refusal_v1()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE
    WHEN EXISTS(SELECT 1 FROM public.account_completion_qualification_grants WHERE ended_at IS NULL) THEN 'grant_active'
    WHEN EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE consumed_at IS NULL) THEN 'coverage_active'
    ELSE NULL END
$$;

DROP FUNCTION public.propose_account_completion_activation_v1(text,text,text,uuid,bigint,text,jsonb);
CREATE OR REPLACE FUNCTION public.propose_account_completion_activation_v2(p_release_ref text, p_scope_digest text, p_challenge_hash text, p_workers jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg public.account_completion_configuration; a public.account_completion_activations; refusal text; proposed timestamptz;
BEGIN
  IF p_release_ref IS NULL OR p_release_ref !~ '^[0-9]{1,20}-[0-9]{1,3}$' THEN RETURN jsonb_build_object('outcome','refused','reason','release_ref_invalid'); END IF;
  IF p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN RETURN jsonb_build_object('outcome','refused','reason','scope_invalid'); END IF;
  IF p_challenge_hash IS NULL OR p_challenge_hash !~ '^[a-f0-9]{64}$' THEN RETURN jsonb_build_object('outcome','refused','reason','challenge_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT * INTO cfg FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  IF NOT FOUND OR cfg.enabled OR cfg.scope_digest IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','reason','completion_not_disabled'); END IF;
  -- An unconfirmed proposal past its window ends here, so it can never be confirmed late.
  UPDATE public.account_completion_activations SET deactivated_at=clock_timestamp(),deactivation_ref='expired'
    WHERE deactivated_at IS NULL AND confirmed_at IS NULL AND confirm_by<=clock_timestamp();
  IF EXISTS(SELECT 1 FROM public.account_completion_activations WHERE deactivated_at IS NULL) THEN
    RETURN jsonb_build_object('outcome','refused','reason','activation_open'); END IF;
  refusal:=public._account_completion_activation_refusal_v1();
  IF refusal IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','reason',refusal); END IF;
  IF NOT public._account_workers_settled_v1(p_workers) THEN RETURN jsonb_build_object('outcome','refused','reason','workers_not_settled'); END IF;
  -- One clock reading for both bounds, so the window is exactly ten minutes.
  proposed:=clock_timestamp();
  INSERT INTO public.account_completion_activations(scope_digest,release_ref,challenge_hash,worker_evidence,proposed_at,confirm_by)
    VALUES(p_scope_digest,p_release_ref,p_challenge_hash,p_workers,proposed,proposed+interval '10 minutes')
    RETURNING * INTO a;
  RETURN jsonb_build_object('outcome','proposed','activationId',a.activation_id,'confirmBy',a.confirm_by);
END $$;

CREATE OR REPLACE FUNCTION public.confirm_account_completion_activation_v1(p_activation_id uuid, p_challenge text, p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg public.account_completion_configuration; a public.account_completion_activations; refusal text;
BEGIN
  IF p_activation_id IS NULL OR p_challenge IS NULL OR p_challenge !~ '^[a-f0-9]{64}$'
    OR p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN RETURN jsonb_build_object('outcome','refused','reason','invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT * INTO cfg FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  SELECT * INTO a FROM public.account_completion_activations WHERE activation_id=p_activation_id FOR UPDATE;
  -- One indistinguishable refusal for every mismatch, so the endpoint answers nothing about a proposal to a guesser.
  IF NOT FOUND OR a.deactivated_at IS NOT NULL OR a.confirmed_at IS NOT NULL OR a.confirm_by<=clock_timestamp()
    OR a.challenge_hash IS DISTINCT FROM encode(sha256(convert_to(p_challenge,'UTF8')),'hex')
    OR a.scope_digest IS DISTINCT FROM p_scope_digest THEN RETURN jsonb_build_object('outcome','refused','reason','not_confirmable'); END IF;
  IF cfg.enabled OR cfg.scope_digest IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','reason','completion_not_disabled'); END IF;
  refusal:=public._account_completion_activation_refusal_v1();
  IF refusal IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','reason',refusal); END IF;
  IF NOT public._account_workers_settled_v1(a.worker_evidence) THEN RETURN jsonb_build_object('outcome','refused','reason','workers_not_settled'); END IF;
  UPDATE public.account_completion_activations SET confirmed_at=clock_timestamp() WHERE activation_id=a.activation_id;
  UPDATE public.account_completion_configuration SET enabled=true,scope_digest=a.scope_digest WHERE singleton;
  RETURN jsonb_build_object('outcome','activated','activationId',a.activation_id);
END $$;

-- 4. The same request, lock and admission rules as before, asking the eligibility question above.
CREATE OR REPLACE FUNCTION public.acknowledge_account_completion_status_v1(p_user_id uuid,p_request_id uuid,p_scope_digest text,p_token_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE activation uuid;
BEGIN
  IF NOT public._account_completion_status_owner_v1(p_user_id,p_request_id,p_scope_digest) THEN RETURN false; END IF;
  UPDATE public.account_completion_status_capabilities SET acknowledged_at=coalesce(acknowledged_at,clock_timestamp())
    WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND token_hash=p_token_hash AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;
  IF public._account_completion_general_live_v1(p_scope_digest) AND public._account_deletion_eligible_v1(p_user_id,NULL) THEN
    SELECT activation_id INTO activation FROM public.account_completion_activations WHERE deactivated_at IS NULL AND scope_digest=p_scope_digest;
    INSERT INTO public.account_completion_coverage(user_id,request_id,scope_digest,legacy_producer_evidence,portal_settlement_evidence)
      VALUES(p_user_id,p_request_id,p_scope_digest,'general-activation:'||activation::text,'account-billing:eligible')
      ON CONFLICT (user_id,request_id,scope_digest) DO NOTHING;
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public._account_completion_lock_v1(p_user_id uuid,p_request_id uuid,p_execution_id uuid,p_scope_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- Profile can be absent after exact Auth deletion; retain executor identity independently.
  PERFORM 1 FROM public.user_profiles WHERE id=p_user_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton AND enabled AND scope_digest=p_scope_digest FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.account_completion_executions WHERE user_id=p_user_id AND request_id=p_request_id
    AND execution_id=p_execution_id AND scope_digest=p_scope_digest AND phase='processing' AND expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=p_user_id AND request_id=p_request_id AND phase='processing')
    AND NOT EXISTS(SELECT 1 FROM auth.users u JOIN public.account_closure_attempts a ON a.user_id=u.id
      WHERE u.id=p_user_id AND (u.email_confirmed_at IS NULL OR lower(btrim(u.email)) IS DISTINCT FROM a.claimed_email))
    AND (EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id)
      OR EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=p_execution_id AND key='delete_auth' AND phase IN ('started','completed')))
    AND EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id AND request_id=p_request_id AND phase='closing')
    AND EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND consumed_at IS NULL)
    -- Every irreversible step: deletion still authorized for this exact scope (the confirmed general activation, or the live
    -- qualification grant for exactly this request), and no retained billing link.
    AND (public._account_completion_general_live_v1(p_scope_digest)
      OR EXISTS(SELECT 1 FROM public.account_completion_qualification_grants g WHERE g.ended_at IS NULL AND g.user_id=p_user_id
        AND g.request_id=p_request_id AND g.scope_digest=p_scope_digest))
    AND public._account_deletion_eligible_v1(p_user_id,p_execution_id)
    AND EXISTS(SELECT 1 FROM public.account_completion_executions WHERE execution_id=p_execution_id AND expires_at>clock_timestamp());
END $$;

CREATE OR REPLACE FUNCTION public._account_closure_admission_v1(p_user_id uuid, p_scope_digest text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_user_id IS NOT NULL AND p_scope_digest IS NOT NULL AND p_scope_digest ~ '^[a-f0-9]{64}$'
    AND public._account_completion_general_live_v1(p_scope_digest) IS TRUE
    AND public._account_deletion_eligible_v1(p_user_id,NULL) IS TRUE
$$;

CREATE OR REPLACE FUNCTION public._account_completion_unbegun_v1(p_user_id uuid, p_request_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE claimed text;
BEGIN
  IF p_user_id IS NULL OR p_request_id IS NULL THEN RETURN 'evidence_unreadable'; END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_executions WHERE user_id=p_user_id OR request_id=p_request_id) THEN
    RETURN 'execution_present'; END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_superseded_executions h WHERE h.request_id=p_request_id AND h.reason<>'unstarted')
    OR EXISTS(SELECT 1 FROM public.account_completion_superseded_stages s
      JOIN public.account_completion_superseded_executions h ON h.execution_id=s.execution_id WHERE h.request_id=p_request_id) THEN
    RETURN 'effect_recorded'; END IF;
  SELECT a.claimed_email INTO claimed FROM public.account_closure_attempts a
    WHERE a.user_id=p_user_id AND a.request_id=p_request_id AND a.phase='pending';
  IF NOT FOUND OR claimed IS NULL THEN RETURN 'request_not_pending'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.account_closure_tokens t WHERE t.user_id=p_user_id AND t.request_id=p_request_id
      AND t.phase='processing' AND t.consumed_at IS NOT NULL AND t.email_normalized=claimed) THEN RETURN 'request_unbound'; END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=p_user_id AND u.email_confirmed_at IS NOT NULL
      AND lower(btrim(u.email))=claimed) THEN RETURN 'identity_unverified'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.account_billing_fences f WHERE f.user_id=p_user_id AND f.request_id=p_request_id
      AND f.phase='pending') THEN RETURN 'fence_not_pending'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.id=p_user_id)
    OR public._account_deletion_eligible_v1(p_user_id,NULL) IS DISTINCT FROM true THEN RETURN 'not_eligible'; END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN 'evidence_unreadable';
END $$;

-- 5. Recovery of an interrupted deletion. Unchanged except for eligibility, billing stages and the wait above in place of the drain.
DROP FUNCTION public.reconcile_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb);
DROP FUNCTION public.release_unstarted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb);
DROP FUNCTION public.resume_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb);
DROP FUNCTION public.retire_disabled_account_completion_coverage_v1(uuid,text,uuid,bigint,text,jsonb);
CREATE OR REPLACE FUNCTION public.reconcile_interrupted_account_completion_v2(p_execution_id uuid, p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.account_completion_executions; claimed_email text; s record;
  required text[]:=ARRAY['retain_trial','remove_storage','delete_auth'];
BEGIN
  IF p_execution_id IS NULL OR p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','input_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT * INTO e FROM public.account_completion_executions WHERE execution_id=p_execution_id AND scope_digest=p_scope_digest;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','refused','reason','execution_unknown'); END IF;
  -- Same lock order as the worker: profile, billing lock, then the execution.
  PERFORM 1 FROM public.user_profiles WHERE id=e.user_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||e.user_id::text,0));
  SELECT * INTO e FROM public.account_completion_executions WHERE execution_id=p_execution_id FOR UPDATE;
  -- Only an interrupted execution: a live worker still owns its window, and a finished one has nothing to recover.
  IF e.phase<>'processing' THEN RETURN jsonb_build_object('outcome','refused','reason','not_interrupted'); END IF;
  IF e.expires_at>clock_timestamp()-interval '15 minutes' THEN RETURN jsonb_build_object('outcome','refused','reason','execution_live'); END IF;
  SELECT a.claimed_email INTO claimed_email FROM public.account_closure_attempts a
    WHERE a.user_id=e.user_id AND a.request_id=e.request_id AND a.phase='processing';
  IF NOT FOUND
    OR NOT EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing')
    OR NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=e.user_id AND request_id=e.request_id
      AND scope_digest=e.scope_digest AND consumed_at IS NULL AND legacy_producer_evidence LIKE 'general-activation:%')
    OR NOT public._account_deletion_eligible_v1(e.user_id,e.execution_id)
    THEN RETURN jsonb_build_object('outcome','refused','reason','not_eligible'); END IF;
  -- Billing comes first in the worker's order, and only Stripe can prove it, so nothing here stands in for a missing receipt.
  IF e.customer_id IS NOT NULL THEN required:=ARRAY['settle_billing','delete_customer']||required; END IF;
  -- A required stage that never started cannot be finished here: that would dispatch a new effect.
  FOR s IN SELECT r.key FROM unnest(required) WITH ORDINALITY AS r(key,ord) WHERE NOT EXISTS(
      SELECT 1 FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id AND t.key=r.key) ORDER BY r.ord LOOP
    RETURN jsonb_build_object('outcome','held','reason','stage_not_started','stage',s.key);
  END LOOP;
  -- Positive evidence for each in-flight stage, from authoritative rows only. Anything without it stays held.
  FOR s IN SELECT t.key FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id AND t.phase<>'completed'
      ORDER BY t.key LOOP
    IF NOT (CASE s.key
        WHEN 'retain_trial' THEN EXISTS(SELECT 1 FROM public.trial_entitlements t WHERE t.email=claimed_email
          AND (t.user_id IS NULL OR t.user_id=e.user_id))
        WHEN 'remove_storage' THEN NOT EXISTS(SELECT 1 FROM public.list_account_closure_storage(e.user_id))
          AND NOT EXISTS(SELECT 1 FROM storage.objects WHERE name LIKE e.user_id::text||'/%')
        WHEN 'delete_auth' THEN NOT EXISTS(SELECT 1 FROM auth.users WHERE id=e.user_id)
        ELSE false END)
    THEN RETURN jsonb_build_object('outcome','held','reason','stage_unverified','stage',s.key); END IF;
  END LOOP;
  -- The worker's terminal preconditions, evaluated before any write.
  IF EXISTS(SELECT 1 FROM auth.users WHERE id=e.user_id)
    OR EXISTS(SELECT 1 FROM public.user_profiles WHERE id=e.user_id)
    OR EXISTS(SELECT 1 FROM public.sessions WHERE user_id=e.user_id)
    OR EXISTS(SELECT 1 FROM public.account_save_obligations WHERE user_id=e.user_id AND phase<>'completed')
    OR EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=e.user_id AND phase<>'settled')
    OR NOT EXISTS(SELECT 1 FROM public.trial_entitlements t WHERE t.email=claimed_email AND t.user_id IS NULL)
    OR EXISTS(SELECT 1 FROM public.list_account_closure_storage(e.user_id))
    OR EXISTS(SELECT 1 FROM storage.objects WHERE name LIKE e.user_id::text||'/%')
    THEN RETURN jsonb_build_object('outcome','held','reason','residue_unverified'); END IF;
  UPDATE public.account_completion_stages SET phase='completed' WHERE execution_id=e.execution_id AND phase<>'completed';
  DELETE FROM public.account_checkout_operations WHERE user_id=e.user_id AND phase='settled';
  DELETE FROM public.account_billing_fences WHERE user_id=e.user_id AND request_id=e.request_id;
  DELETE FROM public.account_save_obligations WHERE user_id=e.user_id AND phase='completed';
  IF public.verify_account_closure_residue(e.user_id,claimed_email) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'account completion residue remains' USING ERRCODE='55000';
  END IF;
  UPDATE public.account_completion_executions SET phase='completed' WHERE execution_id=e.execution_id;
  UPDATE public.account_closure_attempts SET phase='completed',updated_at=clock_timestamp() WHERE user_id=e.user_id AND request_id=e.request_id;
  UPDATE public.account_completion_coverage SET consumed_at=clock_timestamp()
   WHERE user_id=e.user_id AND request_id=e.request_id AND scope_digest=e.scope_digest AND consumed_at IS NULL;
  RETURN jsonb_build_object('outcome','completed','requestId',e.request_id);
END $$;

CREATE OR REPLACE FUNCTION public.release_unstarted_account_completion_v2(p_execution_id uuid, p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.account_completion_executions;
BEGIN
  IF p_execution_id IS NULL OR p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','input_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT * INTO e FROM public.account_completion_executions WHERE execution_id=p_execution_id AND scope_digest=p_scope_digest;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','refused','reason','execution_unknown'); END IF;
  -- Same lock order as the worker: profile, billing lock, then the execution.
  PERFORM 1 FROM public.user_profiles WHERE id=e.user_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||e.user_id::text,0));
  SELECT * INTO e FROM public.account_completion_executions WHERE execution_id=p_execution_id AND scope_digest=p_scope_digest FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','refused','reason','execution_unknown'); END IF;
  IF e.phase<>'processing' THEN RETURN jsonb_build_object('outcome','refused','reason','not_interrupted'); END IF;
  -- A live worker still owns its window; the stage lock refuses every step once the window has expired.
  IF e.expires_at>clock_timestamp()-interval '15 minutes' THEN RETURN jsonb_build_object('outcome','refused','reason','execution_live'); END IF;
  -- Read under the execution row lock that every stage begin also takes: no stage can appear after this check.
  IF EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=e.execution_id) THEN
    RETURN jsonb_build_object('outcome','refused','reason','stage_recorded'); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=e.user_id AND request_id=e.request_id AND phase='processing')
    OR NOT EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing')
    OR NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=e.user_id AND request_id=e.request_id
      AND scope_digest=e.scope_digest AND consumed_at IS NULL AND legacy_producer_evidence LIKE 'general-activation:%')
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=e.user_id)
    OR NOT public._account_deletion_eligible_v1(e.user_id,NULL)
    THEN RETURN jsonb_build_object('outcome','refused','reason','not_eligible'); END IF;
  INSERT INTO public.account_completion_superseded_executions(execution_id,request_id,scope_digest,expires_at,reason)
    VALUES(e.execution_id,e.request_id,e.scope_digest,e.expires_at,'unstarted');
  DELETE FROM public.account_completion_executions WHERE execution_id=e.execution_id;
  UPDATE public.account_closure_attempts SET phase='pending',updated_at=clock_timestamp()
   WHERE user_id=e.user_id AND request_id=e.request_id AND phase='processing';
  UPDATE public.account_billing_fences SET phase='pending' WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing';
  RETURN jsonb_build_object('outcome','released','requestId',e.request_id);
END $$;

CREATE OR REPLACE FUNCTION public.resume_interrupted_account_completion_v2(p_execution_id uuid, p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.account_completion_executions; claimed_email text; s record;
  required text[]:=ARRAY['retain_trial','remove_storage','delete_auth'];
BEGIN
  IF p_execution_id IS NULL OR p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','input_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT * INTO e FROM public.account_completion_executions WHERE execution_id=p_execution_id AND scope_digest=p_scope_digest;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','refused','reason','execution_unknown'); END IF;
  -- Same lock order as the worker: profile, billing lock, then the execution.
  PERFORM 1 FROM public.user_profiles WHERE id=e.user_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||e.user_id::text,0));
  SELECT * INTO e FROM public.account_completion_executions WHERE execution_id=p_execution_id AND scope_digest=p_scope_digest FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','refused','reason','execution_unknown'); END IF;
  IF e.phase<>'processing' THEN RETURN jsonb_build_object('outcome','refused','reason','not_interrupted'); END IF;
  IF e.expires_at>clock_timestamp()-interval '15 minutes' THEN RETURN jsonb_build_object('outcome','refused','reason','execution_live'); END IF;
  -- Read under the execution row lock that every stage step also takes: no stage row can appear or change after this.
  IF NOT EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=e.execution_id) THEN
    RETURN jsonb_build_object('outcome','refused','reason','stage_not_recorded'); END IF;
  SELECT a.claimed_email INTO claimed_email FROM public.account_closure_attempts a
    WHERE a.user_id=e.user_id AND a.request_id=e.request_id AND a.phase='processing';
  IF NOT FOUND
    OR NOT EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing')
    OR NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=e.user_id AND request_id=e.request_id
      AND scope_digest=e.scope_digest AND consumed_at IS NULL AND legacy_producer_evidence LIKE 'general-activation:%')
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=e.user_id)
    OR NOT public._account_deletion_eligible_v1(e.user_id,NULL)
    THEN RETURN jsonb_build_object('outcome','refused','reason','not_eligible'); END IF;
  -- Only a durable completed receipt can be carried. Anything else, and delete_auth in any phase, holds.
  FOR s IN SELECT t.key,t.phase FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id
      -- Billing stages are never carried: the next execution reads Stripe again, skips what is already cancelled or deleted,
      -- and repeats the rest under the same request's idempotency key.
      AND t.key NOT LIKE 'cancel:%' AND t.key NOT IN ('settle_billing','delete_customer') ORDER BY t.key LOOP
    IF s.phase<>'completed' OR s.key NOT IN ('retain_trial','remove_storage')
      OR NOT public._account_completion_stage_evidence_v1(e.user_id,claimed_email,s.key)
      THEN RETURN jsonb_build_object('outcome','held','reason','stage_unverified','stage',s.key); END IF;
  END LOOP;
  -- Stages carried from earlier superseded executions of this request must also still hold.
  IF NOT public._account_completion_carried_verified_v1(e.user_id,e.request_id,e.scope_digest) THEN
    RETURN jsonb_build_object('outcome','held','reason','carried_unverified'); END IF;
  IF e.customer_id IS NOT NULL THEN required:=required||ARRAY['settle_billing','delete_customer']; END IF;
  -- Something must remain that has no record anywhere in this request's history; otherwise reconciliation owns it.
  IF NOT EXISTS(SELECT 1 FROM unnest(required) AS r(key) WHERE NOT EXISTS(
        SELECT 1 FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id AND t.key=r.key)
      AND NOT EXISTS(SELECT 1 FROM public.account_completion_superseded_stages h
        JOIN public.account_completion_superseded_executions x ON x.execution_id=h.execution_id
        WHERE x.request_id=e.request_id AND h.key=r.key)) THEN
    RETURN jsonb_build_object('outcome','refused','reason','nothing_to_resume'); END IF;
  INSERT INTO public.account_completion_superseded_executions(execution_id,request_id,scope_digest,expires_at,reason)
    VALUES(e.execution_id,e.request_id,e.scope_digest,e.expires_at,'resumed');
  INSERT INTO public.account_completion_superseded_stages(execution_id,key,phase)
    SELECT t.execution_id,t.key,t.phase FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id AND t.key IN ('retain_trial','remove_storage');
  DELETE FROM public.account_completion_stages WHERE execution_id=e.execution_id;
  DELETE FROM public.account_completion_executions WHERE execution_id=e.execution_id;
  UPDATE public.account_closure_attempts SET phase='pending',updated_at=clock_timestamp()
   WHERE user_id=e.user_id AND request_id=e.request_id AND phase='processing';
  UPDATE public.account_billing_fences SET phase='pending' WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing';
  RETURN jsonb_build_object('outcome','resumed','requestId',e.request_id);
END $$;

CREATE OR REPLACE FUNCTION public.retire_disabled_account_completion_coverage_v2(p_request_id uuid, p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE owner_id uuid; c public.account_completion_coverage; issued uuid; hold text;
BEGIN
  IF p_request_id IS NULL OR p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','input_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT user_id INTO owner_id FROM public.account_completion_coverage WHERE request_id=p_request_id AND scope_digest=p_scope_digest;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','refused','reason','coverage_unknown'); END IF;
  -- Same lock order as the worker: profile, billing lock, then the request's own rows.
  PERFORM 1 FROM public.user_profiles WHERE id=owner_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||owner_id::text,0));
  -- Disabled, and nothing open: an unconfirmed proposal past its window can no longer be confirmed and does not count.
  IF NOT EXISTS(SELECT 1 FROM public.account_completion_configuration WHERE singleton AND NOT enabled AND scope_digest IS NULL)
    OR EXISTS(SELECT 1 FROM public.account_completion_activations WHERE deactivated_at IS NULL
      AND NOT (confirmed_at IS NULL AND confirm_by<=clock_timestamp())) THEN
    RETURN jsonb_build_object('outcome','refused','reason','completion_not_disabled'); END IF;
  PERFORM 1 FROM public.account_closure_attempts WHERE user_id=owner_id AND request_id=p_request_id FOR UPDATE;
  SELECT * INTO c FROM public.account_completion_coverage
    WHERE user_id=owner_id AND request_id=p_request_id AND scope_digest=p_scope_digest FOR UPDATE;
  IF NOT FOUND OR c.consumed_at IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','reason','coverage_unknown'); END IF;
  IF c.legacy_producer_evidence !~ '^general-activation:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','not_general_coverage'); END IF;
  SELECT activation_id INTO issued FROM public.account_completion_activations
    WHERE activation_id=substr(c.legacy_producer_evidence,20)::uuid AND scope_digest=c.scope_digest
      AND confirmed_at IS NOT NULL AND deactivated_at<=clock_timestamp()-interval '15 minutes';
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','held','reason','activation_unverified'); END IF;
  hold:=public._account_completion_unbegun_v1(owner_id,p_request_id);
  IF hold IS NOT NULL THEN RETURN jsonb_build_object('outcome','held','reason',hold); END IF;
  INSERT INTO public.account_completion_retired_coverage(request_id,scope_digest,activation_id)
    VALUES(p_request_id,c.scope_digest,issued);
  DELETE FROM public.account_completion_coverage WHERE user_id=owner_id AND request_id=p_request_id AND scope_digest=c.scope_digest;
  DELETE FROM public.account_completion_status_capabilities WHERE user_id=owner_id AND request_id=p_request_id;
  RETURN jsonb_build_object('outcome','retired','requestId',p_request_id);
END $$;

-- 6. Checkout no longer refuses everyone while deletion is on.
CREATE OR REPLACE FUNCTION public.begin_account_checkout(p_user_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_operation uuid; v_subscription text;
BEGIN
  SELECT p.stripe_subscription_id INTO v_subscription
    FROM public.user_profiles p WHERE p.id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account profile unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id) THEN RAISE EXCEPTION 'account unavailable'; END IF;
  IF v_subscription IS NOT NULL
    THEN RAISE EXCEPTION 'existing subscription requires billing management'; END IF;
  -- Deletion and payment exclude each other per account: a deletion request takes the same profile and billing locks, then
  -- leaves a pending or closing fence and attempt, so whichever commits second sees the first and refuses.
  INSERT INTO public.account_billing_fences(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  IF EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id AND phase IN ('pending','closing'))
    OR EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=p_user_id AND phase<>'failed')
    OR EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase<>'settled')
    THEN RAISE EXCEPTION 'billing operation pending'; END IF;
  INSERT INTO public.account_checkout_operations(user_id) VALUES(p_user_id) RETURNING operation_id INTO v_operation;
  RETURN v_operation;
END;
$$;

-- 7. Opening the billing portal is recorded BEFORE Stripe is called, under the account's billing lock. A deletion that is being
--    requested or running refuses it; a deletion cannot be admitted while an opening is unfinished (see eligibility). Time
--    never finishes one: a lost answer holds the deletion until the deletion worker has asked Stripe the same question again
--    under the same key and got a definite answer. Stripe may forget a key after 24 hours, and the same question would then open
--    a second page, so an opening stops being answerable that way after 20 hours and stays held for an operator to reconcile.
--    It never holds the owner's next visit to their billing page.
CREATE FUNCTION public.begin_account_portal_v1(p_user_id uuid, p_request jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE op uuid; v_customer text;
BEGIN
  SELECT stripe_customer_id INTO v_customer FROM public.user_profiles WHERE id=p_user_id FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  IF EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id AND phase IN ('pending','closing'))
    OR EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=p_user_id AND phase<>'failed') THEN RETURN NULL; END IF;
  IF v_customer IS NULL OR p_request->>'customer' IS DISTINCT FROM v_customer THEN RAISE EXCEPTION 'portal customer mismatch'; END IF;
  INSERT INTO public.account_portal_operations(user_id,request) VALUES(p_user_id,p_request) RETURNING operation_id INTO op;
  RETURN op;
END $$;
CREATE FUNCTION public.inspect_account_portal_v1(p_user_id uuid)
RETURNS TABLE(operation_id uuid, request jsonb, answerable boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT o.operation_id,o.request,o.opened_at>now()-interval '20 hours' FROM public.account_portal_operations o
    WHERE o.user_id=p_user_id ORDER BY o.opened_at,o.operation_id
$$;
CREATE FUNCTION public.finish_account_portal_v1(p_user_id uuid, p_operation_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  DELETE FROM public.account_portal_operations WHERE operation_id=p_operation_id AND user_id=p_user_id;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.begin_account_portal_v1(uuid,jsonb), public.inspect_account_portal_v1(uuid),
  public.finish_account_portal_v1(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_account_portal_v1(uuid,jsonb), public.inspect_account_portal_v1(uuid),
  public.finish_account_portal_v1(uuid,uuid) TO service_role;

DROP FUNCTION public._account_never_billed_v1(uuid,uuid);

REVOKE ALL ON FUNCTION public._account_deletion_eligible_v1(uuid,uuid), public._account_workers_settled_v1(jsonb),
  public.propose_account_completion_activation_v2(text,text,text,jsonb),
  public.reconcile_interrupted_account_completion_v2(uuid,text), public.release_unstarted_account_completion_v2(uuid,text),
  public.resume_interrupted_account_completion_v2(uuid,text), public.retire_disabled_account_completion_coverage_v2(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
