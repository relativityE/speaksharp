BEGIN;

-- Account-completion qualification: a HARD server-side expiry on completion coverage, plus a grant/revoke pair limited to one
-- marked disposable account and one pending request. Schema and functions only: it must not activate completion, reuse an old
-- scope, or add any stay-on path. Customer-wide activation is a separate, later decision.
DO $guard$
BEGIN
  PERFORM 1 FROM public.account_completion_configuration
    WHERE singleton AND NOT enabled AND scope_digest IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'completion must remain disabled before qualification-expiry apply'; END IF;
END;
$guard$;

-- 1. Coverage expires. Every existing row becomes already-expired (fail closed) and every new row must name its own expiry.
ALTER TABLE public.account_completion_coverage ADD COLUMN expires_at timestamptz NOT NULL DEFAULT '-infinity';
ALTER TABLE public.account_completion_coverage ALTER COLUMN expires_at DROP DEFAULT;

-- 2. One row per qualification grant, bound to the run that made it. At most one unrevoked grant can exist (index), and grant and
--    revoke also serialize on one advisory lock, so two concurrent requests cannot both win.
CREATE TABLE public.account_completion_qualification_grants (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_ref text NOT NULL CHECK (run_ref ~ '^[0-9]{1,20}-[0-9]{1,3}$'),
  user_id uuid NOT NULL, request_id uuid NOT NULL,
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IN ('revoked','expired')),
  CHECK (expires_at > granted_at AND expires_at <= granted_at + interval '900 seconds'),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE UNIQUE INDEX account_completion_qualification_one_live ON public.account_completion_qualification_grants ((true))
  WHERE revoked_at IS NULL;
ALTER TABLE public.account_completion_qualification_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_completion_qualification_grants FROM PUBLIC, anon, authenticated, service_role;

-- 3. The three coverage readers, unchanged except that coverage counts only while unexpired. The claim also requires the
--    coverage to outlive the execution grant it issues, as it already requires of the status capability.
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
    -- Hard server-side expiry: re-read at every irreversible step, so a grant issued before expiry is refused after it.
    AND EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND expires_at>clock_timestamp())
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
  -- Coverage must be unexpired and outlive the execution grant, as the status capability must.
  IF NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
      AND expires_at>execution_deadline)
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
  IF NOT FOUND THEN RETURN NULL; END IF;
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
    -- Expired coverage is no coverage.
    IF NOT EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE user_id=c.user_id AND request_id=c.request_id AND scope_digest=c.scope_digest
        AND expires_at>clock_timestamp())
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

-- 4. Retire expired grants: each one's own coverage and the enablement it made. Never touches an unexpired grant. Caller holds
--    the qualification lock.
CREATE FUNCTION public._account_completion_qualification_retire_expired_v1()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.account_completion_qualification_grants;
BEGIN
  FOR g IN SELECT * FROM public.account_completion_qualification_grants
      WHERE revoked_at IS NULL AND expires_at<=clock_timestamp() FOR UPDATE LOOP
    DELETE FROM public.account_completion_coverage WHERE user_id=g.user_id AND request_id=g.request_id AND scope_digest=g.scope_digest
      AND expires_at=g.expires_at;
    UPDATE public.account_completion_configuration SET enabled=false,scope_digest=NULL WHERE singleton AND scope_digest=g.scope_digest;
    UPDATE public.account_completion_qualification_grants SET revoked_at=clock_timestamp(),revoke_reason='expired' WHERE grant_id=g.grant_id;
  END LOOP;
END $$;

-- 5. Grant: one marked disposable account (`acq-<run>-…`, confirmed, no billing), its one pending request, a TTL of 1..900 s.
--    Refused, with nothing changed, when anything else is live: another grant, another enablement, or any unexpired coverage.
CREATE FUNCTION public.grant_account_completion_qualification_v1(p_run_ref text,p_user_id uuid,p_request_id uuid,p_scope_digest text,
  p_ttl_seconds integer,p_legacy_evidence text,p_portal_evidence text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.account_completion_qualification_grants; cfg public.account_completion_configuration; account_email text;
  deadline timestamptz;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds<=0 OR p_ttl_seconds>900 THEN
    RETURN jsonb_build_object('outcome','refused','reason','ttl_invalid'); END IF;
  IF p_run_ref IS NULL OR p_run_ref !~ '^[0-9]{1,20}-[0-9]{1,3}$' THEN RETURN jsonb_build_object('outcome','refused','reason','run_ref_invalid'); END IF;
  IF p_scope_digest IS NULL OR p_scope_digest !~ '^[a-f0-9]{64}$' THEN RETURN jsonb_build_object('outcome','refused','reason','scope_invalid'); END IF;
  IF p_user_id IS NULL OR p_request_id IS NULL THEN RETURN jsonb_build_object('outcome','refused','reason','target_invalid'); END IF;
  IF p_legacy_evidence IS NULL OR p_legacy_evidence !~ '^[A-Za-z0-9 ._:/#-]{1,200}$'
    OR p_portal_evidence IS NULL OR p_portal_evidence !~ '^[A-Za-z0-9 ._:/#-]{1,200}$' THEN
    RETURN jsonb_build_object('outcome','refused','reason','evidence_invalid'); END IF;
  -- Every grant and revoke, project-wide, one at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  PERFORM public._account_completion_qualification_retire_expired_v1();
  IF EXISTS(SELECT 1 FROM public.account_completion_qualification_grants WHERE revoked_at IS NULL) THEN
    RETURN jsonb_build_object('outcome','refused','reason','grant_active'); END IF;
  SELECT * INTO cfg FROM public.account_completion_configuration WHERE singleton FOR UPDATE;
  -- Never take over, widen or extend an enablement this operation did not make.
  IF NOT FOUND OR cfg.enabled OR cfg.scope_digest IS NOT NULL THEN
    RETURN jsonb_build_object('outcome','refused','reason','completion_not_disabled'); END IF;
  IF EXISTS(SELECT 1 FROM public.account_completion_coverage WHERE expires_at>clock_timestamp()) THEN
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
  deadline:=clock_timestamp()+make_interval(secs=>p_ttl_seconds);
  INSERT INTO public.account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest,granted_at,expires_at)
    VALUES(p_run_ref,p_user_id,p_request_id,p_scope_digest,clock_timestamp(),deadline) RETURNING * INTO g;
  -- An expired row for this exact key (from an earlier, retired grant) would otherwise collide on the key.
  DELETE FROM public.account_completion_coverage WHERE user_id=p_user_id AND request_id=p_request_id AND scope_digest=p_scope_digest
    AND expires_at<=clock_timestamp();
  INSERT INTO public.account_completion_coverage(user_id,request_id,scope_digest,legacy_producer_evidence,portal_settlement_evidence,expires_at)
    VALUES(p_user_id,p_request_id,p_scope_digest,p_legacy_evidence,p_portal_evidence,g.expires_at);
  UPDATE public.account_completion_configuration SET enabled=true,scope_digest=p_scope_digest WHERE singleton;
  RETURN jsonb_build_object('outcome','granted','grantId',g.grant_id,'runRef',g.run_ref,
    'expiresAt',floor(extract(epoch FROM g.expires_at)*1000));
END $$;

-- 6. Revoke: only the exact run's exact grant. A late or repeated cleanup for an older grant changes nothing (it can never disable
--    or delete a newer grant). Returns a readback of the state it leaves.
CREATE FUNCTION public.revoke_account_completion_qualification_v1(p_run_ref text,p_grant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.account_completion_qualification_grants; outcome text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('account-completion-qualification',0));
  SELECT * INTO g FROM public.account_completion_qualification_grants WHERE grant_id=p_grant_id AND run_ref=p_run_ref FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  IF g.revoked_at IS NULL THEN
    DELETE FROM public.account_completion_coverage WHERE user_id=g.user_id AND request_id=g.request_id AND scope_digest=g.scope_digest
      AND expires_at=g.expires_at;
    UPDATE public.account_completion_configuration SET enabled=false,scope_digest=NULL WHERE singleton AND scope_digest=g.scope_digest;
    UPDATE public.account_completion_qualification_grants SET revoked_at=clock_timestamp(),revoke_reason='revoked' WHERE grant_id=g.grant_id;
    outcome:='revoked';
  ELSE outcome:='already_revoked'; END IF;
  RETURN jsonb_build_object('outcome',outcome,
    'grantCoverageRows',(SELECT count(*) FROM public.account_completion_coverage WHERE user_id=g.user_id AND request_id=g.request_id
      AND scope_digest=g.scope_digest AND expires_at=g.expires_at),
    'liveGrants',(SELECT count(*) FROM public.account_completion_qualification_grants WHERE revoked_at IS NULL),
    'completionEnabled',(SELECT enabled FROM public.account_completion_configuration WHERE singleton));
END $$;

REVOKE ALL ON FUNCTION public._account_completion_qualification_retire_expired_v1(),
  public.grant_account_completion_qualification_v1(text,uuid,uuid,text,integer,text,text),
  public.revoke_account_completion_qualification_v1(text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
-- No grant to service_role or any client role: only the database owner (a protected operator path, part 3) may call these.
COMMIT;
