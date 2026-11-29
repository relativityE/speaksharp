BEGIN;

-- Account-completion qualification: SINGLE-USE coverage (PO 11-27: nothing time-based) and a grant/revoke pair limited to
-- one marked disposable account and one pending request. Schema and functions only: it must not activate completion, reuse
-- an old scope, or add any stay-on path. Customer-wide activation is a separate, later decision.
DO $guard$
BEGIN
  PERFORM 1 FROM public.account_completion_configuration
    WHERE singleton AND NOT enabled AND scope_digest IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'completion must remain disabled before qualification apply'; END IF;
END;
$guard$;

-- 1. Coverage is single use. The one successful completion consumes it; consumed coverage covers nothing. Any row that
--    already exists is treated as consumed (fail closed): only coverage written after this migration can be used.
ALTER TABLE public.account_completion_coverage ADD COLUMN consumed_at timestamptz;
UPDATE public.account_completion_coverage SET consumed_at = clock_timestamp() WHERE consumed_at IS NULL;

-- 2. One row per qualification grant, bound to the run that made it. At most one live grant (index), and grant and revoke
--    also serialize on one advisory lock, so two concurrent requests cannot both win. A grant ends exactly once: revoked by
--    its own run, or consumed by its one completion.
CREATE TABLE public.account_completion_qualification_grants (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_ref text NOT NULL CHECK (run_ref ~ '^[0-9]{1,20}-[0-9]{1,3}$'),
  user_id uuid NOT NULL, request_id uuid NOT NULL,
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  end_reason text CHECK (end_reason IN ('revoked','consumed')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX account_completion_qualification_one_live ON public.account_completion_qualification_grants ((true))
  WHERE ended_at IS NULL;
ALTER TABLE public.account_completion_qualification_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_completion_qualification_grants FROM PUBLIC, anon, authenticated, service_role;

-- 3. The three coverage readers, unchanged except that consumed coverage counts as no coverage.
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
    -- Single use: re-read at every irreversible step; consumed coverage covers nothing.
    AND EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND consumed_at IS NULL)
    AND EXISTS(SELECT 1 FROM public.account_completion_executions WHERE execution_id=p_execution_id AND expires_at>clock_timestamp());
END $$;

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
    IF public.verify_account_closure_residue(c.user_id,a.claimed_email) IS TRUE THEN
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

-- 4. The completion step consumes its coverage (single use) and ends a qualification grant with it.
CREATE OR REPLACE FUNCTION public.complete_account_pending_completion_v1(p_user_id uuid,p_request_id uuid,p_execution_id uuid,p_scope_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE required text[]:=ARRAY['retain_trial','remove_storage','delete_auth']; claimed_email text;
BEGIN
  IF NOT public._account_completion_lock_v1(p_user_id,p_request_id,p_execution_id,p_scope_digest) THEN RETURN NULL; END IF;
  SELECT a.claimed_email INTO claimed_email FROM public.account_closure_attempts a
    WHERE a.user_id=p_user_id AND a.request_id=p_request_id;
  IF EXISTS(SELECT 1 FROM public.account_completion_executions WHERE execution_id=p_execution_id AND customer_id IS NOT NULL) THEN
    required:=required||ARRAY['settle_billing','delete_customer']; END IF;
  IF EXISTS(SELECT 1 FROM unnest(required) AS r(key) WHERE NOT EXISTS(SELECT 1 FROM public.account_completion_stages s
    WHERE s.execution_id=p_execution_id AND s.key=r.key AND s.phase='completed'))
    OR EXISTS(SELECT 1 FROM public.account_completion_stages WHERE execution_id=p_execution_id AND phase<>'completed')
    OR EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id)
    OR EXISTS(SELECT 1 FROM public.user_profiles WHERE id=p_user_id)
    OR EXISTS(SELECT 1 FROM public.sessions WHERE user_id=p_user_id)
    OR EXISTS(SELECT 1 FROM public.account_save_obligations WHERE user_id=p_user_id AND phase<>'completed')
    OR EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase<>'settled')
    OR NOT EXISTS(SELECT 1 FROM public.trial_entitlements t WHERE t.email=claimed_email AND t.user_id IS NULL)
    OR EXISTS(SELECT 1 FROM public.list_account_closure_storage(p_user_id))
    OR EXISTS(SELECT 1 FROM storage.objects WHERE name LIKE p_user_id::text||'/%')
    THEN RETURN NULL; END IF;
  -- Only terminal, account-bound identity rows may be cleaned up. Keep this in
  -- the same statement as canonical residue verification so any future FK or
  -- unsupported reference aborts and rolls back fence/journal changes together.
  DELETE FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase='settled';
  DELETE FROM public.account_billing_fences WHERE user_id=p_user_id AND request_id=p_request_id;
  DELETE FROM public.account_save_obligations WHERE user_id=p_user_id AND phase='completed';
  IF public.verify_account_closure_residue(p_user_id,claimed_email) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'account completion residue remains' USING ERRCODE='55000';
  END IF;
  UPDATE public.account_completion_executions SET phase='completed' WHERE execution_id=p_execution_id;
  UPDATE public.account_closure_attempts SET phase='completed',updated_at=clock_timestamp() WHERE user_id=p_user_id AND request_id=p_request_id;
  -- Single use: the one successful completion consumes its coverage, and a qualification grant ends with it. Completion
  -- turns back off in the same transaction. No clock: what remains cannot complete anything else.
  UPDATE public.account_completion_coverage SET consumed_at=clock_timestamp()
   WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest AND consumed_at IS NULL;
  UPDATE public.account_completion_qualification_grants SET ended_at=clock_timestamp(),end_reason='consumed'
   WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest AND ended_at IS NULL;
  IF FOUND THEN
    UPDATE public.account_completion_configuration SET enabled=false,scope_digest=NULL WHERE singleton AND scope_digest=p_scope_digest;
  END IF;
  RETURN public._account_completion_receipt_v1(p_user_id,p_request_id,p_execution_id,p_scope_digest,'completion','completed');
END $$;


-- 5. Grant: one marked disposable account (`acq-<run>-…`, confirmed, no billing) and its one pending request.
--    Refused, with nothing changed, when anything else is live: another grant, another enablement, or any unconsumed coverage.
CREATE FUNCTION public.grant_account_completion_qualification_v1(p_run_ref text,p_user_id uuid,p_request_id uuid,p_scope_digest text,
  p_legacy_evidence text,p_portal_evidence text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.account_completion_qualification_grants; cfg public.account_completion_configuration; account_email text;
BEGIN
  IF p_run_ref IS NULL OR p_run_ref !~ '^[0-9]{1,20}-[0-9]{1,3}$' THEN RETURN jsonb_build_object('outcome','refused','reason','run_ref_invalid'); END IF;
  IF p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN RETURN jsonb_build_object('outcome','refused','reason','scope_invalid'); END IF;
  IF p_user_id IS NULL OR p_request_id IS NULL THEN RETURN jsonb_build_object('outcome','refused','reason','target_invalid'); END IF;
  IF p_legacy_evidence IS NULL OR p_legacy_evidence !~ '^[A-Za-z0-9 ._:/#-]{1,200}$'
    OR p_portal_evidence IS NULL OR p_portal_evidence !~ '^[A-Za-z0-9 ._:/#-]{1,200}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','evidence_invalid'); END IF;
  -- Every grant and revoke, project-wide, one at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  IF EXISTS(SELECT 1 FROM public.account_completion_qualification_grants WHERE ended_at IS NULL) THEN
    RETURN jsonb_build_object('outcome','refused','reason','grant_active'); END IF;
  SELECT * INTO cfg FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  -- Never take over, widen or extend an enablement this operation did not make.
  IF NOT FOUND OR cfg.enabled OR cfg.scope_digest IS NOT NULL THEN
    RETURN jsonb_build_object('outcome','refused','reason','completion_not_disabled'); END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE consumed_at IS NULL) THEN
    RETURN jsonb_build_object('outcome','refused','reason','coverage_active'); END IF;
  SELECT lower(btrim(u.email)) INTO account_email FROM auth.users u WHERE u.id=p_user_id AND u.email_confirmed_at IS NOT NULL;
  IF account_email IS NULL OR account_email NOT LIKE 'acq-'||p_run_ref||'-%@%' THEN
    RETURN jsonb_build_object('outcome','refused','reason','account_not_marked_disposable'); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.id=p_user_id AND p.stripe_customer_id IS NULL
      AND p.stripe_subscription_id IS NULL AND p.subscription_status IS DISTINCT FROM 'pro') THEN
    RETURN jsonb_build_object('outcome','refused','reason','account_has_billing'); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.account_closure_attempts a WHERE a.user_id=p_user_id AND a.request_id=p_request_id
      AND a.phase='pending' AND a.claimed_email=account_email) THEN
    RETURN jsonb_build_object('outcome','refused','reason','request_not_pending'); END IF;
  INSERT INTO public.account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest)
    VALUES(p_run_ref,p_user_id,p_request_id,p_scope_digest) RETURNING * INTO g;
  -- A consumed row for this exact key (from an earlier, ended grant) would otherwise collide on the key.
  DELETE FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
    AND consumed_at IS NOT NULL;
  INSERT INTO public.account_completion_coverage(user_id,request_id,scope_digest,legacy_producer_evidence,portal_settlement_evidence)
    VALUES(p_user_id,p_request_id,p_scope_digest,p_legacy_evidence,p_portal_evidence);
  UPDATE public.account_completion_configuration SET enabled=true,scope_digest=p_scope_digest WHERE singleton;
  RETURN jsonb_build_object('outcome','granted','grantId',g.grant_id,'runRef',g.run_ref);
END $$;

-- 6. Revoke: only the exact run's exact grant. A late or repeated cleanup for an ended grant changes nothing (it can never
--    disable or delete a newer grant). Returns a readback of the state it leaves.
CREATE FUNCTION public.revoke_account_completion_qualification_v1(p_run_ref text,p_grant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.account_completion_qualification_grants; outcome text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  -- Lock order matches completion (review of #2005): the configuration row FIRST, before the grant and its coverage. An overlapping
  -- final completion holds this row FOR SHARE until it commits, so revoke waits for it instead of locking coverage the
  -- completion is about to consume, which would deadlock and abort one of them (possibly after Auth deletion).
  PERFORM 1 FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  SELECT * INTO g FROM public.account_completion_qualification_grants WHERE grant_id=p_grant_id AND run_ref=p_run_ref FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  IF g.ended_at IS NULL THEN
    DELETE FROM public.account_completion_coverage WHERE user_id=g.user_id AND request_id=g.request_id AND scope_digest=g.scope_digest
      AND consumed_at IS NULL;
    UPDATE public.account_completion_configuration SET enabled=false,scope_digest=NULL WHERE singleton AND scope_digest=g.scope_digest;
    UPDATE public.account_completion_qualification_grants SET ended_at=clock_timestamp(),end_reason='revoked' WHERE grant_id=g.grant_id;
    outcome:='revoked';
  ELSE outcome:='already_ended'; END IF;
  RETURN jsonb_build_object('outcome',outcome,
    'grantCoverageRows',(SELECT count(*) FROM public.account_completion_coverage WHERE user_id=g.user_id AND request_id=g.request_id
      AND scope_digest=g.scope_digest AND consumed_at IS NULL),
    'liveGrants',(SELECT count(*) FROM public.account_completion_qualification_grants WHERE ended_at IS NULL),
    'completionEnabled',(SELECT enabled FROM public.account_completion_configuration WHERE singleton));
END $$;

REVOKE ALL ON FUNCTION public.grant_account_completion_qualification_v1(text,uuid,uuid,text,text,text),
  public.revoke_account_completion_qualification_v1(text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
-- No grant to service_role or any client role: only the database owner (a protected operator path, part 3) may call these.
COMMIT;
