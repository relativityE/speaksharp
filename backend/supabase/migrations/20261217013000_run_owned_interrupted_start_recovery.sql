-- Run-owned interrupted-Start recovery: one pinned target, fenced and removed in one transaction, with a durable receipt.
--
-- A nightly journey's disposable account can be left with an admitted Start (a lease and its admitted, unbound save
-- obligation) and no take. abandon_recording_start_v1 settles that shape only for the signed-in owner, and the save delete
-- guard refuses the account delete until it is settled, so the run's cleanup cannot remove the account.
--
-- Target: a row of run_owned_start_recovery_targets. Rows are inserted only by reviewed migrations (this one inserts the J7.c
-- target of manual nightly run 49809044924, attempt 1). No client role can read or write the table.
--
-- register_run_owned_start_recovery_pin_v1(target, owner_digest), service_role only, write-once: binds the owner's previously
-- audited account digest (legAccountDigest: SHA-256 over "speaksharp-nightly-leg-account/v1\n<run>\n<attempt>\n<leg>\n<id>")
-- to the target, in a separately authorized protected step. The pin is never in source. The same value again is a no-op;
-- any other value is refused.
--
-- recover_run_owned_interrupted_start_v1(target, owner_digest), service_role only:
--  * Identity, before any change and again under the locks: the target has a registered pin, the caller's digest equals it,
--    exactly one account matches the target's address pattern and run binding, and that account's digest equals the
--    registered pin. Otherwise it changes nothing.
--  * Locks, in the product's order: the profile row, account-billing, the #1476 recording lock, then the Auth row
--    FOR UPDATE. Every lease, session, journal, feedback-fence or claim write for the account either holds one of these
--    or needs FOR KEY SHARE on the Auth row (sessions and active_recording_lease reference auth.users), so it waits for
--    this transaction and then finds no account. The refusal does not depend on any marker surviving the delete.
--  * Shape, under the locks: one admitted unbound obligation, its one lease, no take, no abandonment, no owned feedback or
--    feedback fence, no stored files, and every owner-keyed store with no foreign key empty, except a save-journal
--    cleanup claim made with exactly the target's run binding. Anything else changes nothing.
--  * Transition: abandon_recording_start_v1's (lease and obligation deleted, abandonment recorded), then the claim, the
--    trial row and the Auth account, then a residue readback of every owner-keyed store; any residue raises and rolls back.
--  * Receipt: the target row is stamped found=1, deleted=1, remaining=0 in the same transaction, beside the pin, and
--    outlives the account. A repeated call, or read_run_owned_start_recovery_v1 after a lost response, returns that
--    committed receipt without running again. An account already gone with no receipt is NOTHING_FOUND, never cleared.
--  * Restart: the receipt also keeps the removed account's id, in this closed table only. No result above returns it.
--    read_run_owned_start_recovery_account_v1(target, owner_digest), service_role only, returns it only for a committed
--    receipt and only to a caller presenting the registered pin, so a fresh process that holds just the target key and
--    the protected digest can prove the removal independently (its own digest check and an Auth not-found) without
--    running the recovery again.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.abandon_recording_start_v1(uuid)') IS NULL
    OR to_regclass('public.recording_start_abandonments') IS NULL
    OR to_regclass('public.account_save_journal_cleanup_claims') IS NULL
    OR to_regclass('public.rwt_feedback_fences') IS NULL
    OR to_regprocedure('public.list_account_closure_storage(uuid)') IS NULL
    OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION 'run-owned interrupted-start recovery predecessors required';
  END IF;
  IF to_regclass('public.run_owned_start_recovery_targets') IS NOT NULL THEN
    RAISE EXCEPTION 'run-owned interrupted-start recovery already exists';
  END IF;
END $$;

-- Content-free: the pinned target, and the receipt of its one recovery.
CREATE TABLE public.run_owned_start_recovery_targets (
  target_key text PRIMARY KEY,
  run_id text NOT NULL CHECK (run_id ~ '^[1-9][0-9]{0,19}$'),
  run_attempt integer NOT NULL CHECK (run_attempt BETWEEN 1 AND 9999),
  leg text NOT NULL CHECK (leg ~ '^J[1-9]\.[a-z]$'),
  email_pattern text NOT NULL,
  run_binding jsonb NOT NULL CHECK (jsonb_typeof(run_binding) = 'object'),
  owner_digest text CHECK (owner_digest ~ '^[0-9a-f]{64}$'),
  pinned_at timestamptz,
  found integer, deleted integer, remaining integer,
  completed_at timestamptz,
  recovered_user_id uuid,
  CHECK ((owner_digest IS NULL) = (pinned_at IS NULL)),
  CHECK ((completed_at IS NULL AND found IS NULL AND deleted IS NULL AND remaining IS NULL AND recovered_user_id IS NULL)
    OR (completed_at IS NOT NULL AND owner_digest IS NOT NULL AND found = 1 AND deleted = 1 AND remaining = 0
        AND recovered_user_id IS NOT NULL))
);
ALTER TABLE public.run_owned_start_recovery_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.run_owned_start_recovery_targets FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.run_owned_start_recovery_targets(target_key, run_id, run_attempt, leg, email_pattern, run_binding)
VALUES ('2026-12-16-run-49809044924/J7.c', '49809044924', 1, 'J7.c',
  '^rwt-journey-adverse-offline-mid-download-[0-9]{13}-49809044924@speaksharp\.test$',
  '{"role":"rwt-journey","runId":"49809044924","runAttempt":"1","repository":"relativityE/speaksharp","workflow":"relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main"}');

CREATE FUNCTION public.read_run_owned_start_recovery_v1(p_target text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.run_owned_start_recovery_targets;
BEGIN
  SELECT * INTO r FROM public.run_owned_start_recovery_targets WHERE target_key = p_target;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'HOLD_UNKNOWN_TARGET'); END IF;
  IF r.completed_at IS NULL THEN
    RETURN jsonb_build_object('status', 'NOT_RECOVERED', 'target', r.target_key, 'pinned', r.owner_digest IS NOT NULL);
  END IF;
  RETURN jsonb_build_object('status', 'CLEARED', 'target', r.target_key, 'runId', r.run_id, 'attempt', r.run_attempt,
    'leg', r.leg, 'pinned', true, 'found', r.found, 'deleted', r.deleted, 'remaining', r.remaining,
    'completedAt', r.completed_at);
END $$;

-- The restart read: the removed account's id, only for a committed receipt and only against the registered pin.
CREATE FUNCTION public.read_run_owned_start_recovery_account_v1(p_target text, p_owner_digest text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.run_owned_start_recovery_targets;
BEGIN
  IF p_owner_digest IS NULL OR p_owner_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'HOLD_IDENTITY_UNPINNED');
  END IF;
  SELECT * INTO r FROM public.run_owned_start_recovery_targets WHERE target_key = p_target;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'HOLD_UNKNOWN_TARGET'); END IF;
  IF r.owner_digest IS NULL THEN RETURN jsonb_build_object('status', 'HOLD_IDENTITY_UNPINNED'); END IF;
  IF r.owner_digest IS DISTINCT FROM p_owner_digest THEN RETURN jsonb_build_object('status', 'HOLD_IDENTITY_MISMATCH'); END IF;
  IF r.completed_at IS NULL THEN RETURN jsonb_build_object('status', 'NOT_RECOVERED', 'target', r.target_key); END IF;
  RETURN jsonb_build_object('status', 'CLEARED', 'target', r.target_key, 'runId', r.run_id, 'attempt', r.run_attempt,
    'leg', r.leg, 'accountId', r.recovered_user_id);
END $$;

CREATE FUNCTION public.register_run_owned_start_recovery_pin_v1(p_target text, p_owner_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.run_owned_start_recovery_targets;
BEGIN
  IF p_owner_digest IS NULL OR p_owner_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('pinned', false, 'reason', 'malformed');
  END IF;
  SELECT * INTO r FROM public.run_owned_start_recovery_targets WHERE target_key = p_target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('pinned', false, 'reason', 'unknown_target'); END IF;
  IF r.owner_digest IS NOT NULL THEN
    IF r.owner_digest = p_owner_digest THEN RETURN jsonb_build_object('pinned', true, 'repeated', true); END IF;
    RETURN jsonb_build_object('pinned', false, 'reason', 'already_pinned');
  END IF;
  UPDATE public.run_owned_start_recovery_targets SET owner_digest = p_owner_digest, pinned_at = clock_timestamp()
   WHERE target_key = p_target;
  RETURN jsonb_build_object('pinned', true, 'repeated', false);
END $$;

CREATE FUNCTION public.recover_run_owned_interrupted_start_v1(p_target text, p_owner_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.run_owned_start_recovery_targets; v uuid; e text; n integer; o public.account_save_obligations; t text[];
  hold CONSTANT text := 'status';
  account_digest CONSTANT text := 'speaksharp-nightly-leg-account/v1';
BEGIN
  IF p_owner_digest IS NULL OR p_owner_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object(hold, 'HOLD_IDENTITY_UNPINNED');
  END IF;
  -- The target row is the single-flight lock: a second caller waits here, then reads the committed receipt.
  SELECT * INTO r FROM public.run_owned_start_recovery_targets WHERE target_key = p_target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object(hold, 'HOLD_UNKNOWN_TARGET'); END IF;
  -- The registered pin decides; the caller's digest can only confirm it.
  IF r.owner_digest IS NULL THEN RETURN jsonb_build_object(hold, 'HOLD_IDENTITY_UNPINNED'); END IF;
  IF r.owner_digest IS DISTINCT FROM p_owner_digest THEN RETURN jsonb_build_object(hold, 'HOLD_IDENTITY_MISMATCH'); END IF;
  IF r.completed_at IS NOT NULL THEN
    RETURN public.read_run_owned_start_recovery_v1(p_target) || jsonb_build_object('repeated', true);
  END IF;

  -- 1. Exactly one account under the pinned selector, and it is the audited one.
  SELECT count(*) INTO n FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF n = 0 THEN
    -- An account at the target's address whose binding is not exactly the target's (a second marker, an extra or a
    -- changed field) is not this run's account and is never reported as already gone.
    IF EXISTS (SELECT 1 FROM auth.users u WHERE u.email ~ r.email_pattern) THEN
      RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'binding_not_exact');
    END IF;
    RETURN jsonb_build_object(hold, 'NOTHING_FOUND', 'found', 0);
  END IF;
  IF n > 1 THEN RETURN jsonb_build_object(hold, 'HOLD_AMBIGUOUS', 'found', n); END IF;
  SELECT u.id, lower(u.email) INTO v, e FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF encode(sha256(convert_to(account_digest || chr(10) || r.run_id || chr(10) || r.run_attempt::text
      || chr(10) || r.leg || chr(10) || lower(v::text), 'UTF8')), 'hex') IS DISTINCT FROM r.owner_digest THEN
    RETURN jsonb_build_object(hold, 'HOLD_IDENTITY_MISMATCH');
  END IF;

  -- 2. The product's lock order (acquire_recording_lease, abandon_recording_start_v1), then the Auth row itself.
  PERFORM 1 FROM public.user_profiles WHERE id = v FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'profile_missing'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-billing:' || v::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ss_recording_lease_1476:' || v::text, 0));
  PERFORM 1 FROM auth.users u WHERE u.id = v AND lower(u.email) = e AND u.email ~ r.email_pattern
    AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run') FOR UPDATE OF u;
  IF NOT FOUND THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'owner_drift'); END IF;
  -- Again under the locks: still exactly one account under the selector, and it is the pinned one.
  SELECT count(*) INTO n FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF n <> 1 OR encode(sha256(convert_to(account_digest || chr(10) || r.run_id || chr(10) || r.run_attempt::text
      || chr(10) || r.leg || chr(10) || lower(v::text), 'UTF8')), 'hex') IS DISTINCT FROM r.owner_digest THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'owner_drift');
  END IF;

  -- 3. The exact stuck shape: one admitted, unbound obligation; its one lease; no take; no abandonment.
  SELECT count(*) INTO n FROM public.account_save_obligations WHERE user_id = v;
  IF n <> 1 THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'obligations', 'count', n); END IF;
  SELECT * INTO o FROM public.account_save_obligations WHERE user_id = v FOR UPDATE;
  IF o.phase <> 'admitted' OR o.session_id IS NOT NULL THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'obligation_not_admitted');
  END IF;
  SELECT count(*) INTO n FROM public.active_recording_lease WHERE user_id = v;
  IF n <> 1 OR NOT EXISTS (SELECT 1 FROM public.active_recording_lease WHERE user_id = v AND lease_id = o.lease_id) THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'leases', 'count', n);
  END IF;
  SELECT count(*) INTO n FROM public.sessions WHERE user_id = v OR lease_id = o.lease_id OR id = o.lease_id;
  IF n <> 0 THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'takes', 'count', n); END IF;
  IF EXISTS (SELECT 1 FROM public.recording_start_abandonments WHERE user_id = v) THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'abandonments');
  END IF;

  -- 4. Nothing this recovery must not remove: owned feedback (SET NULL would orphan it), feedback fences (no FK), stored
  --    files (Storage API only), and owner-keyed stores with no FK to the account. The only allowed exception is the
  --    run's own save-journal cleanup claim, made with exactly this target's binding.
  IF EXISTS (SELECT 1 FROM public.user_issue_reports WHERE user_id = v) THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'feedback_owned');
  END IF;
  IF EXISTS (SELECT 1 FROM public.rwt_feedback_fences WHERE owner_uid = v) THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'feedback_fence');
  END IF;
  IF EXISTS (SELECT 1 FROM public.list_account_closure_storage(v))
    OR EXISTS (SELECT 1 FROM storage.objects WHERE name LIKE v::text || '/%') THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'storage_owned');
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_save_journal_cleanup_claims c
      WHERE c.user_id = v AND c.run_binding IS DISTINCT FROM r.run_binding) THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'foreign_journal_claim');
  END IF;
  FOREACH t SLICE 1 IN ARRAY ARRAY[['account_billing_fences','user_id'],['account_checkout_operations','user_id'],
    ['account_checkout_snapshot_permits','user_id'],['account_closure_attempts','user_id'],
    ['account_closure_billing_permits','user_id'],['account_completion_coverage','user_id'],
    ['account_completion_executions','user_id'],['account_completion_qualification_grants','user_id'],
    ['account_completion_status_capabilities','user_id'],['provider_spend_attempts','user_id'],
    ['provider_spend_grant_runs','user_id']]
  LOOP
    IF to_regclass('public.' || t[1]) IS NULL THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'unreadable_store'); END IF;
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = $1', t[1], t[2]) INTO n USING v;
    IF n <> 0 THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'unlinked_store'); END IF;
  END LOOP;

  -- 5. abandon_recording_start_v1's transition (abandoned, not recorded), then the claim, the trial row and the account.
  DELETE FROM public.active_recording_lease WHERE user_id = v AND lease_id = o.lease_id;
  DELETE FROM public.account_save_obligations WHERE user_id = v AND lease_id = o.lease_id;
  INSERT INTO public.recording_start_abandonments(user_id, lease_id) VALUES (v, o.lease_id);
  DELETE FROM public.account_save_journal_cleanup_claims WHERE user_id = v;
  DELETE FROM public.trial_entitlements WHERE user_id = v;
  DELETE FROM auth.users WHERE id = v;

  -- 6. Residue readback in this transaction; any residue raises, so nothing above commits.
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v) THEN RAISE EXCEPTION 'run-owned recovery residue: auth.users'; END IF;
  FOREACH t SLICE 1 IN ARRAY ARRAY[
    ['sessions','user_id'],['user_profiles','id'],['user_goals','user_id'],['user_filler_words','user_id'],
    ['usage_checkpoints','user_id'],['active_recording_lease','user_id'],['session_attribution_authority','user_id'],
    ['session_attribution_challenge','user_id'],['session_attribution_unattributed','user_id'],
    ['session_progress_evaluations','user_id'],['progress_recommendations','user_id'],
    ['progress_recommendation_attempts','user_id'],['ai_suggestion_authority_receipts','user_id'],
    ['objective_project','user_id'],['objective_brief','user_id'],['objective_brief_point','user_id'],
    ['objective_session','user_id'],['objective_source_recording','user_id'],['objective_evidence','user_id'],
    ['objective_action','user_id'],['transcript_retention_arming','user_id'],['transcript_retention_tombstones','user_id'],
    ['practice_privacy_choices','user_id'],['account_save_obligations','user_id'],['recording_start_abandonments','user_id'],
    ['user_issue_reports','user_id'],['rwt_feedback_fences','owner_uid'],['trial_entitlements','user_id'],
    ['account_billing_fences','user_id'],['account_checkout_operations','user_id'],['account_checkout_snapshot_permits','user_id'],
    ['account_closure_attempts','user_id'],['account_closure_billing_permits','user_id'],['account_completion_coverage','user_id'],
    ['account_completion_executions','user_id'],['account_completion_qualification_grants','user_id'],
    ['account_completion_status_capabilities','user_id'],['account_save_journal_cleanup_claims','user_id'],
    ['provider_spend_attempts','user_id'],['provider_spend_grant_runs','user_id']]
  LOOP
    IF to_regclass('public.' || t[1]) IS NULL THEN RAISE EXCEPTION 'run-owned recovery residue unreadable: %', t[1]; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = $1', t[1], t[2]) INTO n USING v;
    IF n <> 0 THEN RAISE EXCEPTION 'run-owned recovery residue: %', t[1]; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.trial_entitlements WHERE lower(email) = e) THEN
    RAISE EXCEPTION 'run-owned recovery residue: trial_entitlements by address';
  END IF;
  IF EXISTS (SELECT 1 FROM public.list_account_closure_storage(v))
    OR EXISTS (SELECT 1 FROM storage.objects WHERE name LIKE v::text || '/%') THEN
    RAISE EXCEPTION 'run-owned recovery residue: storage';
  END IF;

  -- 7. The receipt, committed with the deletion.
  UPDATE public.run_owned_start_recovery_targets
     SET found = 1, deleted = 1, remaining = 0, completed_at = clock_timestamp(), recovered_user_id = v
   WHERE target_key = p_target;
  RETURN public.read_run_owned_start_recovery_v1(p_target) || jsonb_build_object('repeated', false);
END $$;

REVOKE ALL ON FUNCTION public.read_run_owned_start_recovery_v1(text), public.read_run_owned_start_recovery_account_v1(text, text),
  public.register_run_owned_start_recovery_pin_v1(text, text),
  public.recover_run_owned_interrupted_start_v1(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_run_owned_start_recovery_v1(text), public.read_run_owned_start_recovery_account_v1(text, text),
  public.register_run_owned_start_recovery_pin_v1(text, text),
  public.recover_run_owned_interrupted_start_v1(text, text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
