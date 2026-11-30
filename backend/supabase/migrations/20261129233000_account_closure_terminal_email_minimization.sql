-- Keep the disclosed trial-prevention address in its existing ledger only.
-- In-flight journals still need the verified address for exact identity and
-- Auth-unknown recovery. On verified terminal completion, replace the separate
-- address with an opaque reference to the existing, unlinked trial record.
-- All changes, including terminal evidence and grant consumption, are atomic.

BEGIN;

ALTER TABLE public.trial_entitlements
  ADD COLUMN closure_receipt_ref uuid UNIQUE;

ALTER TABLE public.account_closure_attempts
  ALTER COLUMN claimed_email DROP NOT NULL,
  ADD COLUMN completed_trial_ref uuid;

-- An opaque reference is a proof only while it cannot be moved to some other
-- address. Deleting the original ledger row remains possible, but then a
-- replay is unverified. No new copy of that address or reversible hash is kept.
CREATE FUNCTION public._keep_closure_trial_binding_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.closure_receipt_ref IS NOT NULL AND
     (NEW.email IS DISTINCT FROM OLD.email OR NEW.closure_receipt_ref IS DISTINCT FROM OLD.closure_receipt_ref)
  THEN
    RAISE EXCEPTION 'terminal trial binding cannot change' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public._keep_closure_trial_binding_v1() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER keep_closure_trial_binding_v1
BEFORE UPDATE OF email, closure_receipt_ref ON public.trial_entitlements
FOR EACH ROW EXECUTE FUNCTION public._keep_closure_trial_binding_v1();

CREATE FUNCTION public._account_closure_attempt_email_v1(p_attempt public.account_closure_attempts)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE WHEN p_attempt.phase = 'completed' AND p_attempt.claimed_email IS NULL
    THEN (SELECT t.email FROM public.trial_entitlements t
           WHERE t.closure_receipt_ref = p_attempt.completed_trial_ref AND t.user_id IS NULL)
    ELSE p_attempt.claimed_email END;
$$;

CREATE FUNCTION public._minimize_terminal_account_closure_email_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.phase <> 'completed' THEN RETURN NEW; END IF;
  IF OLD.phase = 'completed' AND OLD.claimed_email IS NULL THEN
    IF NEW.claimed_email IS NOT NULL OR NEW.completed_trial_ref IS DISTINCT FROM OLD.completed_trial_ref THEN
      RAISE EXCEPTION 'terminal closure identity cannot change' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.claimed_email IS DISTINCT FROM OLD.claimed_email OR OLD.claimed_email IS NULL
    OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.request_id IS DISTINCT FROM OLD.request_id
    OR public.verify_account_closure_residue(OLD.user_id,OLD.claimed_email) IS DISTINCT FROM true
  THEN
    RAISE EXCEPTION 'account residue remains' USING ERRCODE='55000';
  END IF;
  -- Acquire the exact trial row while requiring its unlinking. Refuse instead
  -- of silently removing the recovery binding when the trial record is gone.
  UPDATE public.trial_entitlements
     SET closure_receipt_ref = coalesce(closure_receipt_ref,pg_catalog.gen_random_uuid())
   WHERE email = OLD.claimed_email AND user_id IS NULL
  RETURNING closure_receipt_ref INTO NEW.completed_trial_ref;
  IF NOT FOUND THEN RAISE EXCEPTION 'account residue remains' USING ERRCODE='55000'; END IF;

  NEW.claimed_email := NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public._account_closure_attempt_email_v1(public.account_closure_attempts),
  public._minimize_terminal_account_closure_email_v1() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER minimize_terminal_account_closure_email_v1
BEFORE UPDATE OF phase, claimed_email, completed_trial_ref ON public.account_closure_attempts
FOR EACH ROW EXECUTE FUNCTION public._minimize_terminal_account_closure_email_v1();

-- Existing completed journals go through the same fresh residue proof. If
-- any claimed completion cannot still be proved, this migration fails closed
-- without deleting recovery evidence. Neither pending nor uncertain rows are scrubbed.
UPDATE public.account_closure_attempts SET phase = phase WHERE phase = 'completed';

ALTER TABLE public.account_closure_attempts ADD CONSTRAINT account_closure_attempts_terminal_email_minimized
  CHECK ((phase = 'completed' AND claimed_email IS NULL AND completed_trial_ref IS NOT NULL)
      OR (phase <> 'completed' AND claimed_email IS NOT NULL AND completed_trial_ref IS NULL));

-- Preserve existing private RPC shape and authority checks: on terminal read
-- the address is resolved only from the ledger that already retains it. A
-- missing or moved trial row remains unverified, not a successful replay.
CREATE OR REPLACE FUNCTION public.record_account_closure_auth_state(p_user_id uuid,p_request_id uuid,p_state text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_email text; v_phase text; v_replay boolean;
BEGIN
  -- Serialize terminal cleanup with checkout/fence changes. This routine never
  -- locks or writes a profile, so it introduces no advisory-to-profile order.
  PERFORM pg_advisory_xact_lock(hashtextextended('account-billing:'||p_user_id::text,0));
  SELECT a.phase,public._account_closure_attempt_email_v1(a) INTO v_phase,v_email FROM public.account_closure_attempts a
    WHERE a.user_id=p_user_id AND a.request_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR p_state IS NULL OR p_state NOT IN ('auth_unknown','auth_deleted','completed')
    OR NOT (v_phase=p_state OR (p_state='auth_unknown' AND v_phase='processing')
      OR (p_state='auth_deleted' AND v_phase='auth_unknown') OR (p_state='completed' AND v_phase='auth_deleted'))
    THEN RAISE EXCEPTION 'invalid closure transition'; END IF;
  v_replay:=v_phase=p_state;
  IF NOT v_replay THEN
    UPDATE public.account_closure_attempts SET phase=p_state,updated_at=statement_timestamp()
      WHERE user_id=p_user_id AND request_id=p_request_id AND phase=v_phase;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid closure transition'; END IF;
  END IF;
  -- A same-state receipt is an acknowledgment of this durable request, never
  -- permission to infer Auth absence, regress an advanced phase or release it.
  IF v_replay AND p_state='auth_unknown' THEN
    PERFORM 1 FROM public.account_billing_fences WHERE user_id=p_user_id
      AND request_id=p_request_id AND phase='closing' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'closure fence ownership missing'; END IF;
    IF EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase<>'settled')
      THEN RAISE EXCEPTION 'checkout reconciliation required'; END IF;
    IF EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id) AND NOT EXISTS(
      SELECT 1 FROM public.account_closure_tokens WHERE user_id=p_user_id AND request_id=p_request_id
        AND phase='processing' AND email_normalized=v_email)
      THEN RAISE EXCEPTION 'closure claim ownership missing'; END IF;
  END IF;
  IF p_state IN ('auth_deleted','completed') THEN
    IF EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id)
      THEN RAISE EXCEPTION 'auth absence unconfirmed'; END IF;
    IF p_state='auth_deleted' AND v_replay THEN
      -- First transition already removed the owned fence/settled checkouts.
      -- Replaying it must not perform cleanup again or adopt newly added work.
      IF EXISTS(SELECT 1 FROM public.account_billing_fences WHERE user_id=p_user_id)
        OR EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id)
        THEN RAISE EXCEPTION 'terminal cleanup unverified'; END IF;
    ELSIF p_state='auth_deleted' THEN
      PERFORM 1 FROM public.account_billing_fences
        WHERE user_id=p_user_id AND request_id=p_request_id AND phase='closing' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'closure fence ownership missing'; END IF;
      IF EXISTS(SELECT 1 FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase<>'settled')
        THEN RAISE EXCEPTION 'checkout reconciliation required'; END IF;
      -- Retain uncertain journal/checkout state. These deletes and the owned
      -- auth_unknown→auth_deleted transition commit or roll back together.
      DELETE FROM public.account_checkout_operations WHERE user_id=p_user_id AND phase='settled';
      DELETE FROM public.account_billing_fences
        WHERE user_id=p_user_id AND request_id=p_request_id AND phase='closing';
    ELSIF v_email IS NULL OR v_email='' OR v_email<>lower(btrim(v_email))
      OR public.verify_account_closure_residue(p_user_id,v_email) IS DISTINCT FROM true
      THEN RAISE EXCEPTION 'account residue remains'; END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.inspect_account_closure_authority(
  p_user_id uuid,p_request_id uuid,p_attestation_id uuid,p_generation bigint,p_binding_digest text,p_context jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.account_closure_attempts; d public.account_closure_drain_attestations;
BEGIN
  a:=public.require_account_closure_request_authority(p_user_id,p_request_id,p_attestation_id,p_generation,p_binding_digest,p_context);
  d:=public.require_account_closure_drain(p_attestation_id,p_generation,p_binding_digest,p_context);
  RETURN jsonb_build_object('attempt',jsonb_build_object('userId',a.user_id,'requestId',a.request_id,'email',public._account_closure_attempt_email_v1(a),'phase',a.phase),
    'authority',jsonb_build_object('userId',a.user_id,'requestId',a.request_id,'generation',d.generation::text,
      'bindingDigest',d.binding_digest,'validFrom',extract(epoch FROM (d.record->>'createdAt')::timestamptz)*1000,
      'expiresAt',extract(epoch FROM d.expires_at)*1000));
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_account_closure_residue_with_drain(
  p_user_id uuid,p_request_id uuid,p_attestation_id uuid,p_generation bigint,p_binding_digest text,p_context jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.account_closure_attempts;
BEGIN
  a:=public.require_account_closure_request_authority(p_user_id,p_request_id,p_attestation_id,p_generation,p_binding_digest,p_context);
  IF a.phase NOT IN ('auth_deleted','completed') THEN RETURN false; END IF;
  RETURN public.verify_account_closure_residue(p_user_id,public._account_closure_attempt_email_v1(a));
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

-- Coverage is an admission proof, never a completed-status input. Delete it at the
-- exact verified terminal transition, not before Auth absence and residue verification.
CREATE FUNCTION public._drop_terminal_account_completion_coverage_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  DELETE FROM public.account_completion_coverage
   WHERE user_id=NEW.user_id AND request_id=NEW.request_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._drop_terminal_account_completion_coverage_v1()
  FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER drop_terminal_account_completion_coverage_v1
AFTER UPDATE OF phase ON public.account_closure_attempts
FOR EACH ROW WHEN (OLD.phase IS DISTINCT FROM NEW.phase AND NEW.phase='completed')
EXECUTE FUNCTION public._drop_terminal_account_completion_coverage_v1();

-- Preserve only non-user-linked qualification history when its replay window ends.
-- The terminated grant remains addressable by the operator's existing grant id/run ref.
ALTER TABLE public.account_completion_qualification_grants
  ALTER COLUMN user_id DROP NOT NULL,
  ALTER COLUMN request_id DROP NOT NULL,
  ADD CONSTRAINT account_completion_qualification_grant_identity_shape
    CHECK ((user_id IS NOT NULL AND request_id IS NOT NULL) OR
           (user_id IS NULL AND request_id IS NULL AND ended_at IS NOT NULL));

CREATE INDEX account_closure_attempts_completed_replay_age
  ON public.account_closure_attempts (updated_at,user_id) WHERE phase='completed';

-- No caller-supplied clock or account target. Never settle processing or unknown work
-- by time. The acknowledged capability expires on its original clock. Legacy
-- completions without a capability retain their retry journal for 15 min from terminal.
CREATE FUNCTION public.purge_expired_account_closure_replay_v1()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  cutoff timestamptz := clock_timestamp();
  candidate record;
  purged integer := 0;
BEGIN
  FOR candidate IN
    SELECT a.user_id,a.request_id,a.completed_trial_ref
      FROM public.account_closure_attempts a
     WHERE a.phase='completed' AND a.claimed_email IS NULL
       AND coalesce((SELECT max(c.expires_at)
                       FROM public.account_completion_status_capabilities c
                      WHERE c.user_id=a.user_id AND c.request_id=a.request_id),
                    a.updated_at+interval '15 minutes') <= cutoff
       AND NOT EXISTS (SELECT 1 FROM public.account_completion_executions e
                        WHERE e.user_id=a.user_id AND (e.request_id<>a.request_id OR e.phase<>'completed'))
       AND NOT EXISTS (SELECT 1 FROM public.account_completion_qualification_grants g
                        WHERE g.user_id=a.user_id AND (g.request_id<>a.request_id OR g.ended_at IS NULL))
       -- Exclude unverifiable records before filling the bounded deletion batch.
       AND EXISTS (SELECT 1 FROM public.trial_entitlements t
                    WHERE t.closure_receipt_ref=a.completed_trial_ref AND t.user_id IS NULL
                      AND public.verify_account_closure_residue(a.user_id,t.email) IS TRUE)
     ORDER BY a.updated_at,a.user_id LIMIT 100 FOR UPDATE OF a SKIP LOCKED
  LOOP
    -- Recheck eligibility after claiming the row, before touching replay data.
    IF NOT EXISTS (
      SELECT 1 FROM public.trial_entitlements t
      WHERE t.closure_receipt_ref=candidate.completed_trial_ref AND t.user_id IS NULL
      AND public.verify_account_closure_residue(candidate.user_id,t.email) IS TRUE
    ) THEN CONTINUE; END IF;
    DELETE FROM public.account_completion_status_capabilities
      WHERE user_id=candidate.user_id AND request_id=candidate.request_id AND expires_at<=cutoff;
    IF EXISTS (SELECT 1 FROM public.account_completion_status_capabilities
               WHERE user_id=candidate.user_id AND request_id=candidate.request_id) THEN CONTINUE; END IF;
    DELETE FROM public.account_completion_coverage WHERE user_id=candidate.user_id AND request_id=candidate.request_id;
    DELETE FROM public.account_completion_stages s USING public.account_completion_executions e
      WHERE s.execution_id=e.execution_id AND e.user_id=candidate.user_id
        AND e.request_id=candidate.request_id AND e.phase='completed';
    DELETE FROM public.account_completion_executions
      WHERE user_id=candidate.user_id AND request_id=candidate.request_id AND phase='completed';
    UPDATE public.account_completion_qualification_grants SET user_id=NULL,request_id=NULL
      WHERE user_id=candidate.user_id AND request_id=candidate.request_id AND ended_at IS NOT NULL;
    DELETE FROM public.account_closure_attempts
      WHERE user_id=candidate.user_id AND request_id=candidate.request_id AND phase='completed';
    purged:=purged+1;
  END LOOP;
  RETURN purged;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_expired_account_closure_replay_v1() FROM PUBLIC,anon,authenticated,service_role;

-- Supabase Cron is installed separately by the operator if absent. Register the
-- fixed, owner-only job when available; activation requires scheduler readback.
-- Replay systems without the optional extension can exercise the exact SQL sweep.
DO $schedule$
BEGIN
  IF pg_catalog.to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('account-closure-replay-retention-v1','* * * * *',
                          'SELECT public.purge_expired_account_closure_replay_v1()');
  END IF;
END;
$schedule$;

COMMIT;
