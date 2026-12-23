BEGIN;

-- Customer account deletion, first scope: NEVER-BILLED accounts only (PO 12-22). Schema and functions only. Applying this
-- migration does not switch deletion on; activation is a separate owner-only call made by the reviewed release operation.
--
-- Invariants:
--   * Deletion and payments are mutually exclusive at the authority boundary. While general activation is live,
--     checkout admission refuses; activation refuses while any checkout is unsettled. Both serialize on the
--     completion configuration row (activation FOR UPDATE, admission FOR SHARE) after the per-user billing lock.
--   * Only accounts with no retained billing link are eligible: no Stripe customer or subscription on the profile,
--     never Pro, and no checkout operation ever recorded for the user. Anything that cannot be attributed is refused.
--   * Coverage for one request is written server-side when its owner acknowledges the status capability, and is
--     re-verified at every irreversible step through the existing single-use lock.
--   * The disposable qualification path is unchanged and cannot be combined with general activation.
DO $guard$
BEGIN
  PERFORM 1 FROM public.account_completion_configuration
    WHERE singleton AND NOT enabled AND scope_digest IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'completion must remain disabled before never-billed activation apply'; END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_qualification_grants WHERE ended_at IS NULL) THEN
    RAISE EXCEPTION 'a qualification grant must not be live during never-billed activation apply'; END IF;
END;
$guard$;

-- 1. One row per general activation. At most one open (proposed or confirmed). Proposed by the reviewed release operation
--    under fresh drain authority; confirmed only by the DEPLOYED account-closure worker presenting the scope it computes from its
--    own runtime identity, with the one-time challenge from the proposal. Ends exactly once, by deactivation or expiry.
CREATE TABLE public.account_completion_activations (
  activation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  release_ref text NOT NULL CHECK (release_ref ~ '^[0-9]{1,20}-[0-9]{1,3}$'),
  challenge_hash text NOT NULL CHECK (challenge_hash ~ '^[a-f0-9]{64}$'),
  drain_attestation_id uuid NOT NULL, drain_generation bigint NOT NULL, drain_binding_digest text NOT NULL, drain_context jsonb NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirm_by timestamptz NOT NULL,
  confirmed_at timestamptz,
  deactivated_at timestamptz,
  deactivation_ref text CHECK (deactivation_ref ~ '^[0-9]{1,20}-[0-9]{1,3}$|^expired$'),
  CHECK ((deactivated_at IS NULL) = (deactivation_ref IS NULL)),
  CHECK (confirm_by > proposed_at AND confirm_by - proposed_at <= interval '10 minutes')
);
CREATE UNIQUE INDEX account_completion_activations_one_open ON public.account_completion_activations ((true))
  WHERE deactivated_at IS NULL;
ALTER TABLE public.account_completion_activations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_completion_activations FROM PUBLIC, anon, authenticated, service_role;

-- 2. Never-billed: true only when nothing retained attributes billing to this user. Uncertain history excludes.
--    The profile must exist, except inside the same verified execution after its own intentional Auth deletion began.
CREATE FUNCTION public._account_never_billed_v1(p_user_id uuid, p_execution_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT (EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.id=p_user_id
        AND p.stripe_customer_id IS NULL AND p.stripe_subscription_id IS NULL AND p.subscription_status IS DISTINCT FROM 'pro')
      OR (p_execution_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.id=p_user_id)
        AND EXISTS(SELECT 1 FROM public.account_completion_executions e JOIN public.account_completion_stages s ON s.execution_id=e.execution_id
          WHERE e.execution_id=p_execution_id AND e.user_id=p_user_id AND s.key='delete_auth' AND s.phase IN ('started','completed','unknown'))))
    -- Checkout history of any phase, settled included, and anything attached to it (rejections cascade from the operation).
    AND NOT EXISTS(SELECT 1 FROM public.account_checkout_operations o WHERE o.user_id=p_user_id)
    AND NOT EXISTS(SELECT 1 FROM public.account_checkout_snapshot_permits sp WHERE sp.user_id=p_user_id)
    AND NOT EXISTS(SELECT 1 FROM public.account_closure_billing_permits bp WHERE bp.user_id=p_user_id)
    AND NOT EXISTS(SELECT 1 FROM public.account_completion_executions e WHERE e.user_id=p_user_id AND e.customer_id IS NOT NULL)
$$;

-- 3. Live general activation for a scope: confirmed, open, enabled for exactly that scope, and no qualification grant.
CREATE FUNCTION public._account_completion_general_live_v1(p_scope_digest text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.account_completion_configuration c
      JOIN public.account_completion_activations a ON a.scope_digest=c.scope_digest AND a.deactivated_at IS NULL AND a.confirmed_at IS NOT NULL
      WHERE c.singleton AND c.enabled AND c.scope_digest=p_scope_digest)
    AND NOT EXISTS(SELECT 1 FROM public.account_completion_qualification_grants WHERE ended_at IS NULL)
$$;

-- Shared refusals for proposal and confirmation (caller holds the qualification lock and the configuration row FOR UPDATE).
CREATE FUNCTION public._account_completion_activation_refusal_v1()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE
    WHEN EXISTS(SELECT 1 FROM public.account_completion_qualification_grants WHERE ended_at IS NULL) THEN 'grant_active'
    WHEN EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE consumed_at IS NULL) THEN 'coverage_active'
    WHEN EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE phase<>'settled') THEN 'checkout_unsettled'
    ELSE NULL END
$$;

-- 4a. Owner-only proposal. Requires current drain authority (live, unexpired, uninvalidated, current generation, payments off
--     in the attested release). Does not enable anything.
CREATE FUNCTION public.propose_account_completion_activation_v1(p_release_ref text, p_scope_digest text, p_challenge_hash text,
  p_attestation_id uuid, p_generation bigint, p_binding_digest text, p_context jsonb)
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
  BEGIN
    PERFORM public.require_account_closure_drain(p_attestation_id,p_generation,p_binding_digest,p_context);
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('outcome','refused','reason','drain_authority_unavailable');
  END;
  -- One clock reading for both bounds, so the window is exactly ten minutes.
  proposed:=clock_timestamp();
  INSERT INTO public.account_completion_activations(scope_digest,release_ref,challenge_hash,drain_attestation_id,drain_generation,
      drain_binding_digest,drain_context,proposed_at,confirm_by)
    VALUES(p_scope_digest,p_release_ref,p_challenge_hash,p_attestation_id,p_generation,p_binding_digest,p_context,
      proposed,proposed+interval '10 minutes')
    RETURNING * INTO a;
  RETURN jsonb_build_object('outcome','proposed','activationId',a.activation_id,'confirmBy',a.confirm_by);
END $$;

-- 4b. Confirmation by the deployed worker (service_role). The worker supplies the scope computed from its own runtime identity;
--     it must equal the proposed scope. The challenge is single-use, the window short, the drain authority re-required now, and
--     every proposal refusal re-checked under the same locks. Only then is deletion enabled.
CREATE FUNCTION public.confirm_account_completion_activation_v1(p_activation_id uuid, p_challenge text, p_scope_digest text)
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
  BEGIN
    PERFORM public.require_account_closure_drain(a.drain_attestation_id,a.drain_generation,a.drain_binding_digest,a.drain_context);
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('outcome','refused','reason','drain_authority_unavailable');
  END;
  UPDATE public.account_completion_activations SET confirmed_at=clock_timestamp() WHERE activation_id=a.activation_id;
  UPDATE public.account_completion_configuration SET enabled=true,scope_digest=a.scope_digest WHERE singleton;
  RETURN jsonb_build_object('outcome','activated','activationId',a.activation_id);
END $$;

CREATE FUNCTION public.deactivate_account_completion_v1(p_release_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.account_completion_activations;
BEGIN
  IF p_release_ref IS NULL OR p_release_ref !~ '^[0-9]{1,20}-[0-9]{1,3}$' THEN RETURN jsonb_build_object('outcome','refused','reason','release_ref_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  SELECT * INTO a FROM public.account_completion_activations WHERE deactivated_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_active'); END IF;
  IF a.confirmed_at IS NOT NULL THEN
    UPDATE public.account_completion_configuration SET enabled=false,scope_digest=NULL WHERE singleton AND scope_digest=a.scope_digest;
  END IF;
  UPDATE public.account_completion_activations SET deactivated_at=clock_timestamp(),deactivation_ref=p_release_ref WHERE activation_id=a.activation_id;
  RETURN jsonb_build_object('outcome','deactivated','activationId',a.activation_id);
END $$;

-- 4d. Operation-scoped rollback. The expected activation identity is enforced by this mutation itself, under the same locks
--     as proposal and confirmation: it closes exactly that activation or changes nothing. An activation that is unknown, or
--     already closed (expired, deactivated, superseded by another operation), is reported and nothing else is touched, so an
--     operation can never disable an activation it did not create. The broad owner deactivation above stays the emergency path.
CREATE FUNCTION public.deactivate_account_completion_activation_v1(p_release_ref text, p_activation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.account_completion_activations;
BEGIN
  IF p_release_ref IS NULL OR p_release_ref !~ '^[0-9]{1,20}-[0-9]{1,3}$' THEN RETURN jsonb_build_object('outcome','refused','reason','release_ref_invalid'); END IF;
  IF p_activation_id IS NULL THEN RETURN jsonb_build_object('outcome','refused','reason','activation_invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  SELECT * INTO a FROM public.account_completion_activations WHERE activation_id=p_activation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  IF a.deactivated_at IS NOT NULL THEN RETURN jsonb_build_object('outcome','already_closed','activationId',a.activation_id); END IF;
  IF a.confirmed_at IS NOT NULL THEN
    UPDATE public.account_completion_configuration SET enabled=false,scope_digest=NULL WHERE singleton AND scope_digest=a.scope_digest;
  END IF;
  UPDATE public.account_completion_activations SET deactivated_at=clock_timestamp(),deactivation_ref=p_release_ref WHERE activation_id=a.activation_id;
  RETURN jsonb_build_object('outcome','deactivated','activationId',a.activation_id,'wasConfirmed',a.confirmed_at IS NOT NULL);
END $$;

-- 5. Acknowledgement also writes this request's single-use coverage when general activation is live and the account is
--    never-billed with no checkout operation. Evidence is derived server-side; no caller supplies it.
CREATE OR REPLACE FUNCTION public.acknowledge_account_completion_status_v1(p_user_id uuid,p_request_id uuid,p_scope_digest text,p_token_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE activation uuid;
BEGIN
  IF NOT public._account_completion_status_owner_v1(p_user_id,p_request_id,p_scope_digest) THEN RETURN false; END IF;
  UPDATE public.account_completion_status_capabilities SET acknowledged_at=coalesce(acknowledged_at,clock_timestamp())
    WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND token_hash=p_token_hash AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;
  IF public._account_completion_general_live_v1(p_scope_digest) AND public._account_never_billed_v1(p_user_id,NULL) THEN
    SELECT activation_id INTO activation FROM public.account_completion_activations WHERE deactivated_at IS NULL AND scope_digest=p_scope_digest;
    INSERT INTO public.account_completion_coverage(user_id,request_id,scope_digest,legacy_producer_evidence,portal_settlement_evidence)
      VALUES(p_user_id,p_request_id,p_scope_digest,'general-activation:'||activation::text,'never-billed:no-checkout')
      ON CONFLICT (user_id,request_id,scope_digest) DO NOTHING;
  END IF;
  RETURN true;
END $$;

-- 6. The single-use lock and the claim additionally require never-billed (re-read at every irreversible step).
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
    AND public._account_never_billed_v1(p_user_id,p_execution_id)
    AND EXISTS(SELECT 1 FROM public.account_completion_executions WHERE execution_id=p_execution_id AND expires_at>clock_timestamp());
END $$;

-- 7. Checkout admission refuses while deletion is active (FOR SHARE on the configuration row after the billing lock).
CREATE OR REPLACE FUNCTION public.begin_account_checkout(p_user_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_operation uuid; v_subscription text; v_deletion boolean;
BEGIN
  SELECT p.stripe_subscription_id INTO v_subscription
    FROM public.user_profiles p WHERE p.id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account profile unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id) THEN RAISE EXCEPTION 'account unavailable'; END IF;
  -- Lock the row whether or not deletion is on: a predicate on `enabled` would lock nothing while deletion is off, and an
  -- activation confirmed during this admission would then not wait for it (found by the native two-session test).
  SELECT c.enabled INTO v_deletion FROM public.account_completion_configuration c WHERE c.singleton FOR SHARE;
  IF v_deletion IS NOT FALSE THEN RAISE EXCEPTION 'payments unavailable while account deletion is active'; END IF;
  IF v_subscription IS NOT NULL
    THEN RAISE EXCEPTION 'existing subscription requires billing management'; END IF;
  INSERT INTO public.account_billing_fences(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  IF EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id AND phase='closing')
    OR EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=p_user_id AND phase<>'failed')
    OR EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase<>'settled')
    THEN RAISE EXCEPTION 'billing operation pending'; END IF;
  INSERT INTO public.account_checkout_operations(user_id) VALUES(p_user_id) RETURNING operation_id INTO v_operation;
  RETURN v_operation;
END;
$$;

CREATE OR REPLACE FUNCTION public.read_account_completion_status_v1(p_request_id uuid,p_token_hash text,p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.account_completion_status_capabilities; a public.account_closure_attempts;
  e public.account_completion_executions; result jsonb; reason text;
BEGIN
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton AND enabled AND scope_digest=p_scope_digest FOR SHARE;
  IF NOT FOUND THEN
    -- The one successful completion turns completion off in its own transaction. Its acknowledged, unexpired status
    -- capability must still read that terminal result, so a grant CONSUMED by this exact request and scope keeps the read
    -- open (review of #2005). Revoked grants and every other request stay closed.
    PERFORM 1 FROM public.account_completion_qualification_grants g
      WHERE g.request_id=p_request_id AND g.scope_digest=p_scope_digest AND g.end_reason='consumed';
    -- Never-billed deletion: a request admitted under general activation keeps its owner's read after deletion is switched
    -- off, so an interrupted request stays visible as held (never as success or retry). Only that exact request and scope.
    IF NOT FOUND THEN
      PERFORM 1 FROM public.account_completion_coverage v
        WHERE v.request_id=p_request_id AND v.scope_digest=p_scope_digest AND v.legacy_producer_evidence LIKE 'general-activation:%';
    END IF;
    -- Completion deletes the request's coverage (data minimization), so a finished general request is recognized by its
    -- completed execution under a confirmed general activation of the same scope.
    IF NOT FOUND THEN
      PERFORM 1 FROM public.account_completion_executions x
        WHERE x.request_id=p_request_id AND x.scope_digest=p_scope_digest AND x.phase='completed'
          AND EXISTS(SELECT 1 FROM public.account_completion_activations v WHERE v.scope_digest=p_scope_digest AND v.confirmed_at IS NOT NULL);
    END IF;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  SELECT * INTO c FROM public.account_completion_status_capabilities WHERE request_id=p_request_id AND token_hash=p_token_hash
    AND scope_digest=p_scope_digest AND acknowledged_at IS NOT NULL AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.account_closure_attempts WHERE user_id=c.user_id AND request_id=c.request_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.account_completion_executions WHERE user_id=c.user_id AND request_id=c.request_id AND scope_digest=c.scope_digest;
  IF a.phase<>'completed' AND EXISTS(SELECT 1 FROM auth.users u WHERE u.id=c.user_id
    AND (u.email_confirmed_at IS NULL OR lower(btrim(u.email)) IS DISTINCT FROM a.claimed_email)) THEN reason:='identity_unverified';
  ELSIF a.phase='completed' AND e.phase='completed' THEN
    IF public.verify_account_closure_residue(c.user_id,public._account_closure_attempt_email_v1(a)) IS TRUE THEN
      result:=jsonb_build_object('outcome','completed','requestId',c.request_id,'accountDeleted',true,'canRetry',false);
    ELSE reason:='completion_unverified'; END IF;
  ELSIF e.phase='processing' THEN
    IF EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=e.execution_id AND key='delete_auth' AND phase IN ('started','unknown'))
      OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=c.user_id) THEN reason:='auth_unknown';
    ELSIF EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=e.execution_id AND phase='unknown') THEN reason:='operation_unknown';
    ELSIF e.expires_at<=clock_timestamp() THEN reason:='execution_expired';
    ELSE result:=jsonb_build_object('outcome','processing','requestId',c.request_id,'canRetry',false); END IF;
  ELSIF a.phase='pending' AND EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=c.user_id AND request_id=c.request_id AND phase='pending')
    AND EXISTS(SELECT 1 FROM auth.users WHERE id=c.user_id AND email_confirmed_at IS NOT NULL AND lower(btrim(email))=a.claimed_email) THEN
    -- Consumed coverage is no coverage.
    IF NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=c.user_id AND request_id=c.request_id AND scope_digest=c.scope_digest
        AND consumed_at IS NULL)
      THEN reason:='coverage_unverified';
    ELSIF EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=c.user_id AND phase<>'settled') THEN reason:='checkout_unsettled';
    ELSIF EXISTS(SELECT 1 FROM public.account_save_obligations WHERE user_id=c.user_id AND phase<>'completed')
      OR EXISTS(SELECT 1 FROM public.active_recording_lease WHERE user_id=c.user_id) THEN reason:='save_unsettled';
    ELSIF EXISTS(SELECT 1 FROM public.account_coaching_operations WHERE user_id=c.user_id AND phase NOT IN ('completed','refused','fenced_unknown','fenced_expired','fenced_local')) THEN reason:='coaching_unsettled';
    ELSE reason:='ready'; END IF;
    result:=jsonb_build_object('outcome','pending','requestId',c.request_id,'reason',reason,'canRetry',false);
  ELSE reason:='completion_unverified'; END IF;
  IF result IS NULL THEN result:=jsonb_build_object('outcome','verification_pending','requestId',c.request_id,'reason',reason,'canRetry',false); END IF;
  IF c.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  -- Internal transport deadline lets the server reject a response that expired
  -- during an RPC wait. The public mapper strips this field from status replies.
  RETURN result||jsonb_build_object('expiresAt',floor(extract(epoch FROM c.expires_at)*1000));
END $$;

-- Superseded execution history. An interrupted execution that recovery sets aside is moved here unchanged instead of being
-- erased, so the single live execution per account (the executions primary key) is preserved and nothing recorded is lost.
-- Rows are request-bound only: no email, no customer, no user id of their own. They cascade from the closure attempt, so the
-- existing terminal retention sweep removes them with the request it already minimizes. No update is ever permitted.
-- The stage table can hold only a COMPLETED retain_trial or remove_storage: a started or unknown stage, and delete_auth in
-- any phase, cannot be recorded as carried at all.
CREATE TABLE public.account_completion_superseded_executions (
  execution_id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES public.account_closure_attempts(request_id) ON DELETE CASCADE,
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  superseded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text NOT NULL CHECK (reason IN ('unstarted','resumed'))
);
CREATE INDEX account_completion_superseded_executions_request ON public.account_completion_superseded_executions (request_id);
CREATE TABLE public.account_completion_superseded_stages (
  execution_id uuid NOT NULL REFERENCES public.account_completion_superseded_executions(execution_id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key IN ('retain_trial','remove_storage')),
  phase text NOT NULL CHECK (phase='completed'),
  PRIMARY KEY (execution_id,key)
);
ALTER TABLE public.account_completion_superseded_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_completion_superseded_stages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_completion_superseded_executions, public.account_completion_superseded_stages
  FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public._account_completion_superseded_immutable_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'superseded completion history is immutable' USING ERRCODE='55000'; END $$;
CREATE TRIGGER account_completion_superseded_executions_immutable BEFORE UPDATE ON public.account_completion_superseded_executions
  FOR EACH ROW EXECUTE FUNCTION public._account_completion_superseded_immutable_v1();
CREATE TRIGGER account_completion_superseded_stages_immutable BEFORE UPDATE ON public.account_completion_superseded_stages
  FOR EACH ROW EXECUTE FUNCTION public._account_completion_superseded_immutable_v1();

-- Current authoritative state for one carried stage. A read that fails is not absence: it answers false, which holds.
CREATE FUNCTION public._account_completion_stage_evidence_v1(p_user_id uuid, p_claimed_email text, p_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_user_id IS NULL OR p_claimed_email IS NULL THEN RETURN false; END IF;
  RETURN coalesce(CASE p_key
    WHEN 'retain_trial' THEN EXISTS(SELECT 1 FROM public.trial_entitlements t WHERE t.email=p_claimed_email
      AND (t.user_id IS NULL OR t.user_id=p_user_id))
    WHEN 'remove_storage' THEN NOT EXISTS(SELECT 1 FROM public.list_account_closure_storage(p_user_id))
      AND NOT EXISTS(SELECT 1 FROM storage.objects WHERE name LIKE p_user_id::text||'/%')
    ELSE false END, false);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

-- Every stage this request carries from superseded history must still hold. Evaluated under the caller's locks at claim
-- and at every stage step. With nothing carried it is true, so an ordinary first execution is unaffected. History recorded
-- under any other activation scope is never carried into this one: it holds.
CREATE FUNCTION public._account_completion_carried_verified_v1(p_user_id uuid, p_request_id uuid, p_scope_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE claimed text; k text;
BEGIN
  -- Released, never-started history carries no stage, so it does not bind the request to its old scope.
  IF EXISTS(SELECT 1 FROM public.account_completion_superseded_executions h
      WHERE h.request_id=p_request_id AND h.scope_digest IS DISTINCT FROM p_scope_digest
        AND (h.reason<>'unstarted' OR EXISTS(SELECT 1 FROM public.account_completion_superseded_stages s WHERE s.execution_id=h.execution_id)))
    THEN RETURN false; END IF;
  SELECT a.claimed_email INTO claimed FROM public.account_closure_attempts a WHERE a.user_id=p_user_id AND a.request_id=p_request_id;
  FOR k IN SELECT DISTINCT s.key FROM public.account_completion_superseded_stages s
      JOIN public.account_completion_superseded_executions h ON h.execution_id=s.execution_id
      WHERE h.request_id=p_request_id ORDER BY s.key LOOP
    IF NOT public._account_completion_stage_evidence_v1(p_user_id,claimed,k) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

-- A stage completed by a superseded execution of the same request is never dispatched again. Its begin re-verifies every
-- carried stage, records it completed on the new execution and answers 'carried'; only a key with no history at all can
-- receive 'dispatch'. Lost or unreadable carried evidence answers NULL at every step, which holds.
CREATE OR REPLACE FUNCTION public.begin_account_completion_stage_v1(p_user_id uuid,p_request_id uuid,p_execution_id uuid,p_scope_digest text,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE observed text;
BEGIN
  IF NOT public._account_completion_lock_v1(p_user_id,p_request_id,p_execution_id,p_scope_digest) THEN RETURN NULL; END IF;
  IF NOT public._account_completion_carried_verified_v1(p_user_id,p_request_id,p_scope_digest) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_superseded_stages s
      JOIN public.account_completion_superseded_executions h ON h.execution_id=s.execution_id
      WHERE h.request_id=p_request_id AND s.key=p_key) THEN
    INSERT INTO public.account_completion_stages(execution_id,key,phase) VALUES(p_execution_id,p_key,'completed') ON CONFLICT DO NOTHING;
    RETURN public._account_completion_receipt_v1(p_user_id,p_request_id,p_execution_id,p_scope_digest,p_key,'carried');
  END IF;
  INSERT INTO public.account_completion_stages(execution_id,key) VALUES(p_execution_id,p_key) ON CONFLICT DO NOTHING;
  IF FOUND THEN observed:='dispatch'; ELSE SELECT phase INTO observed FROM public.account_completion_stages WHERE execution_id=p_execution_id AND key=p_key; END IF;
  RETURN public._account_completion_receipt_v1(p_user_id,p_request_id,p_execution_id,p_scope_digest,p_key,observed);
END $$;

-- Claim is unchanged except for one refusal: a request whose carried stage no longer verifies is not claimed.
CREATE OR REPLACE FUNCTION public.claim_account_pending_completion_v1(p_user_id uuid,p_request_id uuid,p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.account_closure_attempts; t public.account_closure_tokens; e public.account_completion_executions;
  customer text; billing_status text; expiry_ms bigint; execution_deadline timestamptz;
BEGIN
  SELECT stripe_customer_id,subscription_status INTO customer,billing_status FROM public.user_profiles WHERE id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  -- Preserve the existing policy's paid-identity prerequisite; a missing Stripe
  -- customer must never turn a paid closure into the free-account effect path.
  IF (billing_status='pro' AND customer IS NULL) OR (customer IS NOT NULL AND btrim(customer)='') THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton AND enabled AND scope_digest=p_scope_digest FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.account_closure_attempts WHERE user_id=p_user_id AND request_id=p_request_id AND phase='pending' FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_completion_executions WHERE user_id=p_user_id) THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.account_closure_tokens WHERE user_id=p_user_id AND request_id=p_request_id
    AND phase='processing' AND consumed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id AND email_confirmed_at IS NOT NULL
    AND lower(btrim(email))=a.claimed_email AND a.claimed_email=t.email_normalized) THEN RETURN NULL; END IF;
  -- One deadline, captured after every lock, bounds the execution grant and is what the status capability must outlive.
  execution_deadline:=clock_timestamp()+interval '5 minutes';
  -- Single use: consumed coverage cannot issue an execution.
  IF NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND consumed_at IS NULL)
    OR EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase<>'settled')
    OR EXISTS(SELECT 1 FROM public.account_coaching_operations WHERE user_id=p_user_id AND phase NOT IN ('completed','refused','fenced_unknown','fenced_expired','fenced_local'))
    OR EXISTS(SELECT 1 FROM public.account_save_obligations WHERE user_id=p_user_id AND phase<>'completed')
    OR EXISTS(SELECT 1 FROM public.active_recording_lease WHERE user_id=p_user_id)
    OR NOT EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id AND request_id=p_request_id AND phase='pending')
    -- The owner must already hold an ACKNOWLEDGED status capability for exactly this request and scope that outlives the
    -- execution grant. Claiming first would refuse a later acknowledgment (an execution would exist), and a capability
    -- expiring while the grant is live could not read the result after Auth deletion.
    OR NOT EXISTS(SELECT 1 FROM public.account_completion_status_capabilities WHERE user_id=p_user_id AND request_id=p_request_id
      AND scope_digest=p_scope_digest AND acknowledged_at IS NOT NULL AND expires_at>execution_deadline)
    -- A stage carried from a superseded execution must still verify, or the request stays pending and held.
    OR NOT public._account_completion_carried_verified_v1(p_user_id,p_request_id,p_scope_digest)
    THEN RETURN jsonb_build_object('outcome','pending'); END IF;
  INSERT INTO public.account_completion_executions(user_id,request_id,execution_id,scope_digest,expires_at,customer_id)
    VALUES(p_user_id,p_request_id,gen_random_uuid(),p_scope_digest,execution_deadline,customer) RETURNING * INTO e;
  UPDATE public.account_closure_attempts SET phase='processing',updated_at=clock_timestamp() WHERE user_id=p_user_id;
  UPDATE public.account_billing_fences SET phase='closing' WHERE user_id=p_user_id AND request_id=p_request_id;
  expiry_ms:=floor(extract(epoch FROM e.expires_at)*1000);
  RETURN jsonb_build_object('userId',e.user_id,'requestId',e.request_id,'executionId',e.execution_id,'scopeDigest',e.scope_digest,
    'expiresAt',expiry_ms,'proof',jsonb_build_object('userId',e.user_id,'requestId',e.request_id,
      'email',a.claimed_email,'customerId',customer,'expiresAt',expiry_ms),
    'settled',jsonb_build_object('checkout',true,'saves',true,'coaching',true,'portal',true));
END $$;

-- Recovery of an interrupted never-billed completion. Owner-only, under fresh drain authority, and it accepts identifiers only:
-- no operator-entered outcome. Each in-flight stage is resolved solely from authoritative rows in this database. If every
-- required stage is positively evidenced and residue verifies, it performs the same terminal completion as the worker would;
-- otherwise it changes nothing and reports the blocking stage. It never dispatches, re-dispatches or releases a fence.
CREATE FUNCTION public.reconcile_interrupted_account_completion_v1(p_execution_id uuid, p_scope_digest text,
  p_attestation_id uuid, p_generation bigint, p_binding_digest text, p_context jsonb)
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
  IF e.expires_at>clock_timestamp() THEN RETURN jsonb_build_object('outcome','refused','reason','execution_live'); END IF;
  SELECT a.claimed_email INTO claimed_email FROM public.account_closure_attempts a
    WHERE a.user_id=e.user_id AND a.request_id=e.request_id AND a.phase='processing';
  IF NOT FOUND
    OR NOT EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing')
    OR NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=e.user_id AND request_id=e.request_id
      AND scope_digest=e.scope_digest AND consumed_at IS NULL AND legacy_producer_evidence LIKE 'general-activation:%')
    OR NOT public._account_never_billed_v1(e.user_id,e.execution_id)
    THEN RETURN jsonb_build_object('outcome','refused','reason','not_general_never_billed'); END IF;
  BEGIN
    PERFORM public.require_account_closure_drain(p_attestation_id,p_generation,p_binding_digest,p_context);
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('outcome','refused','reason','drain_authority_unavailable');
  END;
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

-- Release of an interrupted completion that never began a stage. Owner-only, under fresh drain authority, identifiers only.
-- A stage's intent row is written in the same transaction that grants its dispatch, so an execution with no stage row
-- dispatched no effect. Only then, and only after its window expired, the claim's own three writes are undone: the
-- execution moves to the superseded history and the attempt and fence return to pending. The account stays fenced and owner-bound, no
-- coverage is consumed, nothing is dispatched, and the owner's ordinary acknowledged request claims afresh. Any stage row,
-- in any phase, refuses: that request belongs to reconciliation.
CREATE FUNCTION public.release_unstarted_account_completion_v1(p_execution_id uuid, p_scope_digest text,
  p_attestation_id uuid, p_generation bigint, p_binding_digest text, p_context jsonb)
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
  IF e.expires_at>clock_timestamp() THEN RETURN jsonb_build_object('outcome','refused','reason','execution_live'); END IF;
  -- Read under the execution row lock that every stage begin also takes: no stage can appear after this check.
  IF EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=e.execution_id) THEN
    RETURN jsonb_build_object('outcome','refused','reason','stage_recorded'); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.account_closure_attempts WHERE user_id=e.user_id AND request_id=e.request_id AND phase='processing')
    OR NOT EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing')
    OR NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=e.user_id AND request_id=e.request_id
      AND scope_digest=e.scope_digest AND consumed_at IS NULL AND legacy_producer_evidence LIKE 'general-activation:%')
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=e.user_id)
    OR NOT public._account_never_billed_v1(e.user_id,NULL)
    THEN RETURN jsonb_build_object('outcome','refused','reason','not_general_never_billed'); END IF;
  BEGIN
    PERFORM public.require_account_closure_drain(p_attestation_id,p_generation,p_binding_digest,p_context);
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('outcome','refused','reason','drain_authority_unavailable');
  END;
  INSERT INTO public.account_completion_superseded_executions(execution_id,request_id,scope_digest,expires_at,reason)
    VALUES(e.execution_id,e.request_id,e.scope_digest,e.expires_at,'unstarted');
  DELETE FROM public.account_completion_executions WHERE execution_id=e.execution_id;
  UPDATE public.account_closure_attempts SET phase='pending',updated_at=clock_timestamp()
   WHERE user_id=e.user_id AND request_id=e.request_id AND phase='processing';
  UPDATE public.account_billing_fences SET phase='pending' WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing';
  RETURN jsonb_build_object('outcome','released','requestId',e.request_id);
END $$;

-- Resume of an interrupted completion between stages. Owner-only, under fresh drain authority, identifiers only: no
-- operator-entered outcome. It dispatches nothing. Every stage the expired execution recorded must be COMPLETED (the receipt
-- its own worker wrote under the stage lock) and still verify from authoritative rows; a started or unknown stage, an
-- unverifiable one, or delete_auth in any phase holds and changes nothing. Then the execution and its completed stages move
-- unchanged into superseded history, and the attempt and fence return to pending. The next ordinary claim carries those
-- stages without dispatching them and dispatches only stages that have no history at all. Repeated resumes only add history.
CREATE FUNCTION public.resume_interrupted_account_completion_v1(p_execution_id uuid, p_scope_digest text,
  p_attestation_id uuid, p_generation bigint, p_binding_digest text, p_context jsonb)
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
  IF e.expires_at>clock_timestamp() THEN RETURN jsonb_build_object('outcome','refused','reason','execution_live'); END IF;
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
    OR NOT public._account_never_billed_v1(e.user_id,NULL)
    THEN RETURN jsonb_build_object('outcome','refused','reason','not_general_never_billed'); END IF;
  BEGIN
    PERFORM public.require_account_closure_drain(p_attestation_id,p_generation,p_binding_digest,p_context);
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('outcome','refused','reason','drain_authority_unavailable');
  END;
  -- Only a durable completed receipt can be carried. Anything else, and delete_auth in any phase, holds.
  FOR s IN SELECT t.key,t.phase FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id ORDER BY t.key LOOP
    IF s.phase<>'completed' OR s.key NOT IN ('retain_trial','remove_storage')
      OR NOT public._account_completion_stage_evidence_v1(e.user_id,claimed_email,s.key)
      THEN RETURN jsonb_build_object('outcome','held','reason','stage_unverified','stage',s.key); END IF;
  END LOOP;
  -- Stages carried from earlier superseded executions of this request must also still hold.
  IF NOT public._account_completion_carried_verified_v1(e.user_id,e.request_id,e.scope_digest) THEN
    RETURN jsonb_build_object('outcome','held','reason','carried_unverified'); END IF;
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
    SELECT t.execution_id,t.key,t.phase FROM public.account_completion_stages t WHERE t.execution_id=e.execution_id;
  DELETE FROM public.account_completion_stages WHERE execution_id=e.execution_id;
  DELETE FROM public.account_completion_executions WHERE execution_id=e.execution_id;
  UPDATE public.account_closure_attempts SET phase='pending',updated_at=clock_timestamp()
   WHERE user_id=e.user_id AND request_id=e.request_id AND phase='processing';
  UPDATE public.account_billing_fences SET phase='pending' WHERE user_id=e.user_id AND request_id=e.request_id AND phase='closing';
  RETURN jsonb_build_object('outcome','resumed','requestId',e.request_id);
END $$;

-- Coverage retired while deletion is disabled. Request-bound only, like the superseded history: no email, no customer, no
-- user id of its own. It cascades from the closure attempt, so the existing terminal retention sweep removes it with the
-- request. One row per request per activation; no update is ever permitted.
CREATE TABLE public.account_completion_retired_coverage (
  request_id uuid NOT NULL REFERENCES public.account_closure_attempts(request_id) ON DELETE CASCADE,
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  activation_id uuid NOT NULL REFERENCES public.account_completion_activations(activation_id),
  retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (request_id, activation_id)
);
ALTER TABLE public.account_completion_retired_coverage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_completion_retired_coverage FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER account_completion_retired_coverage_immutable BEFORE UPDATE ON public.account_completion_retired_coverage
  FOR EACH ROW EXECUTE FUNCTION public._account_completion_superseded_immutable_v1();

-- Request-bound proof that completion never began an effect for this request. NULL means proven; any text is the reason it
-- is not. It needs every one of: no execution for the account or the request; a superseded history holding nothing but
-- executions released before any stage; the request still pending and bound to its consumed closure token; the confirmed
-- Auth identity still present under the claimed email; the billing fence still pending; and the account still never-billed.
-- A stage's intent row is written in the transaction that grants its dispatch and history is immutable, so the journal
-- is the authority for "no stage began"; the identity, token and fence rows are positive evidence that nothing was deleted
-- or released. A read that fails is not absence: it answers a reason, which holds.
CREATE FUNCTION public._account_completion_unbegun_v1(p_user_id uuid, p_request_id uuid)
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
    OR public._account_never_billed_v1(p_user_id,NULL) IS DISTINCT FROM true THEN RETURN 'not_never_billed'; END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN 'evidence_unreadable';
END $$;

-- Retirement of general coverage left outstanding by a disable. Owner-only, under fresh drain authority, identifiers only.
-- Without it, one request acknowledged before an emergency disable would refuse every later proposal (coverage_active) and
-- could never be claimed. It runs only while deletion is disabled with no open activation, only for coverage issued by a
-- confirmed activation that has since ended, and only when _account_completion_unbegun_v1 proves no effect began. It then
-- records the coverage in retired history, removes it, and removes the request's status capability, so the old
-- acknowledgement is not carried forward: the owner must take a new capability and acknowledge again under a later
-- activation before anything can be claimed. The attempt, token and billing fence are not touched: the account stays
-- fenced, pending and owner-bound. Nothing is dispatched. Anything else is refused or held and keeps blocking activation.
CREATE FUNCTION public.retire_disabled_account_completion_coverage_v1(p_request_id uuid, p_scope_digest text,
  p_attestation_id uuid, p_generation bigint, p_binding_digest text, p_context jsonb)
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
      AND confirmed_at IS NOT NULL AND deactivated_at IS NOT NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','held','reason','activation_unverified'); END IF;
  hold:=public._account_completion_unbegun_v1(owner_id,p_request_id);
  IF hold IS NOT NULL THEN RETURN jsonb_build_object('outcome','held','reason',hold); END IF;
  BEGIN
    PERFORM public.require_account_closure_drain(p_attestation_id,p_generation,p_binding_digest,p_context);
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('outcome','refused','reason','drain_authority_unavailable');
  END;
  INSERT INTO public.account_completion_retired_coverage(request_id,scope_digest,activation_id)
    VALUES(p_request_id,c.scope_digest,issued);
  DELETE FROM public.account_completion_coverage WHERE user_id=owner_id AND request_id=p_request_id AND scope_digest=c.scope_digest;
  DELETE FROM public.account_completion_status_capabilities WHERE user_id=owner_id AND request_id=p_request_id;
  RETURN jsonb_build_object('outcome','retired','requestId',p_request_id);
END $$;

REVOKE ALL ON FUNCTION public._account_never_billed_v1(uuid,uuid), public._account_completion_general_live_v1(text),
  public._account_completion_activation_refusal_v1(),
  public.propose_account_completion_activation_v1(text,text,text,uuid,bigint,text,jsonb), public.deactivate_account_completion_v1(text),
  public.deactivate_account_completion_activation_v1(text,uuid),
  public.reconcile_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb),
  public.release_unstarted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb),
  public.resume_interrupted_account_completion_v1(uuid,text,uuid,bigint,text,jsonb),
  public._account_completion_stage_evidence_v1(uuid,text,text), public._account_completion_carried_verified_v1(uuid,uuid,text),
  public._account_completion_superseded_immutable_v1(),
  public._account_completion_unbegun_v1(uuid,uuid),
  public.retire_disabled_account_completion_coverage_v1(uuid,text,uuid,bigint,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.confirm_account_completion_activation_v1(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_account_completion_activation_v1(uuid,text,text) TO service_role;
REVOKE ALL ON FUNCTION public._account_completion_lock_v1(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.begin_account_checkout(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_account_checkout(uuid) TO service_role;
COMMIT;
