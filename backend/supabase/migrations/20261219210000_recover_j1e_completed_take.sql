-- Exact J1.e completed-take recovery; installing this migration deletes nothing.
-- No caller supplies an account, run, email, or leg. Register the independently audited digest
-- via the existing write-once protected pin step, only after separate owner approval.
-- The transaction uses the existing per-owner product lock order and Auth row lock,
-- requires an already-completed take and obligations, and leaves the Auth delete guard enabled.
-- No changes to the J7.c interrupted-Start recovery or unattributed reports.
BEGIN;
INSERT INTO public.run_owned_start_recovery_targets
  (target_key, run_id, run_attempt, leg, email_pattern, run_binding)
VALUES ('2026-12-19-run-50509789181/J1.e','50509789181',1,'J1.e',
  '^rwt-journey-trial-crossing-[0-9]{13}-50509789181@speaksharp[.]test$',
  '{"role":"rwt-journey","runId":"50509789181","runAttempt":"1","repository":"relativityE/speaksharp","workflow":"relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main"}');

CREATE FUNCTION public.recover_run_owned_j1e_completed_take_v1(p_owner_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.run_owned_start_recovery_targets; v uuid; e text; n integer; t text[];
  p_target CONSTANT text := '2026-12-19-run-50509789181/J1.e';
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
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND (u.raw_app_meta_data->'canary') = 'true'::jsonb AND NOT (u.raw_app_meta_data ? 'canary_run');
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
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND (u.raw_app_meta_data->'canary') = 'true'::jsonb AND NOT (u.raw_app_meta_data ? 'canary_run');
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
    AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND (u.raw_app_meta_data->'canary') = 'true'::jsonb AND NOT (u.raw_app_meta_data ? 'canary_run') FOR UPDATE OF u;
  IF NOT FOUND THEN RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'owner_drift'); END IF;
  -- Again under the locks: still exactly one account under the selector, and it is the pinned one.
  SELECT count(*) INTO n FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND (u.raw_app_meta_data->'canary') = 'true'::jsonb AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF n <> 1 OR encode(sha256(convert_to(account_digest || chr(10) || r.run_id || chr(10) || r.run_attempt::text
      || chr(10) || r.leg || chr(10) || lower(v::text), 'UTF8')), 'hex') IS DISTINCT FROM r.owner_digest THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'owner_drift');
  END IF;

  -- 3. J1.e reached a completed saved take. Preserve the ordinary Auth delete guard:
  -- no conversion from active or unsettled to failed/completed, and no synthetic abandonment.
  -- The product's write order: the app instance, then the lease, then the take and its save record.
  PERFORM 1 FROM public.active_app_instance WHERE user_id = v FOR UPDATE;
  PERFORM 1 FROM public.active_recording_lease WHERE user_id = v FOR UPDATE;
  PERFORM 1 FROM public.sessions WHERE user_id = v FOR UPDATE;
  PERFORM 1 FROM public.account_save_obligations WHERE user_id = v FOR UPDATE;
  IF (SELECT count(*) FROM public.sessions WHERE user_id = v) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.sessions WHERE user_id = v AND status = 'completed')
    -- Only the browser releases a lease, so a finished take can leave its own behind. Any other lease, or a beating one, refuses.
    OR EXISTS (SELECT 1 FROM public.active_recording_lease l WHERE l.user_id = v
                AND (l.heartbeat_at IS NULL OR l.heartbeat_at > clock_timestamp() - interval '90 seconds'
                  OR NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.user_id = v AND s.status = 'completed' AND s.lease_id = l.lease_id)))
    OR (SELECT count(*) FROM public.account_save_obligations WHERE user_id = v) <> 1
    OR EXISTS (SELECT 1 FROM public.active_app_instance WHERE user_id = v AND deadline > clock_timestamp())
    OR EXISTS (SELECT 1 FROM public.account_save_obligations WHERE user_id = v AND phase <> 'completed')
    OR NOT EXISTS (SELECT 1 FROM public.account_save_obligations o
                    JOIN public.sessions s ON s.id = o.session_id AND s.user_id = o.user_id
                   WHERE s.user_id = v AND o.phase = 'completed') THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'writer_not_settled');
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_coaching_operations WHERE user_id = v AND phase NOT IN ('completed', 'refused')) THEN
    RETURN jsonb_build_object(hold, 'HOLD_SHAPE', 'reason', 'coaching_unsettled');
  END IF;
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

  -- 5. Keep unattributed feedback as-is. Only the exact account's rows may be removed.
  -- Any Auth guard, foreign-key or residue failure aborts the transaction and leaves no receipt.
  DELETE FROM public.account_save_journal_cleanup_claims WHERE user_id = v AND run_binding = r.run_binding;
  DELETE FROM public.trial_entitlements WHERE user_id = v;
  DELETE FROM auth.users WHERE id = v;
  -- The completed save journal deliberately outlives Auth. The Auth trigger just checked it;
  -- remove only the already-terminal entries of this one locked synthetic account.
  DELETE FROM public.account_save_obligations WHERE user_id = v AND phase = 'completed';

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
    ['provider_spend_attempts','user_id'],['provider_spend_grant_runs','user_id'],['active_app_instance','user_id']]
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

REVOKE ALL ON FUNCTION public.recover_run_owned_j1e_completed_take_v1(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recover_run_owned_j1e_completed_take_v1(text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
