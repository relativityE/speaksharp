-- One repair of one unfinished target: the J7.c recovery pin of nightly run 49809044924 (attempt 1).
--
-- The write-once pin (20261217013000) was registered with a digest scoped to another leg's account, so the recovery refuses
-- (HOLD_IDENTITY_MISMATCH) and nothing can clear the target. This replaces that pin, once, by compare-and-set, and only after
-- the corrected digest is proved to name the account the original run itself claimed during its J7.c job.
--
-- repin_run_owned_start_recovery_j7c_v1(from, to), service_role only. The target key is fixed here, not an input; there is no
-- general re-pin path. In one transaction, before any write:
--  * Inputs: both digests are 64 lowercase hex and differ.
--  * Target (row lock): the J7.c row exists, has no receipt, and its pin equals `from` (or already equals `to`: the repeat).
--  * Account: exactly one account under the target's own selector (the recovery's query), whose legAccountDigest v1 equals
--    `to`; again under the product's locks (profile row, account-billing, the #1476 recording lock, the Auth row).
--  * Independent owner evidence: that account's save-journal cleanup claim, written by the original run's own cleanup
--    (claim_account_save_journal_cleanup_v1, server time), still names exactly the target's run binding and the account's
--    lowercase address hash, and was made inside the J7.c job window of that run, 2026-12-16 14:52:46Z to 14:54:44Z (the
--    ordinary-j7-c job of run 49809044924, attempt 1). A missing, drifted, earlier or later claim (the writer can refresh
--    claimed_at) refuses. The repeated call re-checks all of this and writes nothing.
-- Only then is the pin set to `to`. Nothing else changes; the recovery itself is unchanged and still runs separately.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.run_owned_start_recovery_targets') IS NULL
    OR to_regprocedure('public.recover_run_owned_interrupted_start_v1(text, text)') IS NULL
    OR to_regclass('public.account_save_journal_cleanup_claims') IS NULL THEN
    RAISE EXCEPTION 'run-owned start recovery repin predecessors required';
  END IF;
  IF to_regprocedure('public.repin_run_owned_start_recovery_j7c_v1(text, text)') IS NOT NULL THEN
    RAISE EXCEPTION 'run-owned start recovery repin already exists';
  END IF;
END $$;

CREATE FUNCTION public.repin_run_owned_start_recovery_j7c_v1(p_from text, p_to text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target CONSTANT text := '2026-12-16-run-49809044924/J7.c';
  window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00';
  window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00';
  account_digest CONSTANT text := 'speaksharp-nightly-leg-account/v1';
  r public.run_owned_start_recovery_targets; c public.account_save_journal_cleanup_claims;
  v uuid; e text; n integer;
BEGIN
  IF p_from IS NULL OR p_from !~ '^[0-9a-f]{64}$' OR p_to IS NULL OR p_to !~ '^[0-9a-f]{64}$' OR p_from = p_to THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'malformed');
  END IF;
  SELECT * INTO r FROM public.run_owned_start_recovery_targets WHERE target_key = target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('repinned', false, 'reason', 'unknown_target'); END IF;
  IF r.completed_at IS NOT NULL THEN RETURN jsonb_build_object('repinned', false, 'reason', 'receipt_exists'); END IF;
  IF r.owner_digest IS DISTINCT FROM p_from AND r.owner_digest IS DISTINCT FROM p_to THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'pin_not_from');
  END IF;

  -- 1. Exactly one account under the target's own selector, and `to` is its digest.
  SELECT count(*) INTO n FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF n <> 1 THEN RETURN jsonb_build_object('repinned', false, 'reason', 'accounts', 'count', n); END IF;
  SELECT u.id, lower(u.email) INTO v, e FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF encode(sha256(convert_to(account_digest || chr(10) || r.run_id || chr(10) || r.run_attempt::text
      || chr(10) || r.leg || chr(10) || lower(v::text), 'UTF8')), 'hex') IS DISTINCT FROM p_to THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'identity_mismatch');
  END IF;

  -- 2. The recovery's lock order, then the same identity again under the locks.
  PERFORM 1 FROM public.user_profiles WHERE id = v FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('repinned', false, 'reason', 'profile_missing'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-billing:' || v::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ss_recording_lease_1476:' || v::text, 0));
  PERFORM 1 FROM auth.users u WHERE u.id = v AND lower(u.email) = e AND u.email ~ r.email_pattern
    AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run') FOR UPDATE OF u;
  IF NOT FOUND THEN RETURN jsonb_build_object('repinned', false, 'reason', 'owner_drift'); END IF;
  SELECT count(*) INTO n FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF n <> 1 THEN RETURN jsonb_build_object('repinned', false, 'reason', 'owner_drift'); END IF;

  -- 3. The original run's own claim on that account: exact binding, exact address hash, inside the J7.c job window.
  SELECT * INTO c FROM public.account_save_journal_cleanup_claims WHERE user_id = v FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('repinned', false, 'reason', 'claim_missing'); END IF;
  IF c.run_binding IS DISTINCT FROM r.run_binding OR c.email_sha256 IS DISTINCT FROM sha256(convert_to(e, 'UTF8')) THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'claim_drift');
  END IF;
  IF c.claimed_at < window_start OR c.claimed_at > window_end THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'claim_outside_window');
  END IF;

  -- 4. The compare-and-set. The repeat (already `to`) writes nothing.
  IF r.owner_digest = p_to THEN RETURN jsonb_build_object('repinned', true, 'repeated', true); END IF;
  UPDATE public.run_owned_start_recovery_targets SET owner_digest = p_to, pinned_at = clock_timestamp()
   WHERE target_key = target AND owner_digest = p_from AND completed_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'run-owned start recovery repin lost its compare-and-set'; END IF;
  RETURN jsonb_build_object('repinned', true, 'repeated', false);
END $$;

REVOKE ALL ON FUNCTION public.repin_run_owned_start_recovery_j7c_v1(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.repin_run_owned_start_recovery_j7c_v1(text, text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
