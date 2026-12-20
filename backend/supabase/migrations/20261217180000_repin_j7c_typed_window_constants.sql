-- Lint forward fix for 20261217140000 (the one J7.c recovery-pin repair). Behaviour is unchanged.
--
-- Applying 20261217140000 (run 50096057025) installed the repair and passed its read-only postflight, but failed the
-- exact-apply lint gate: `supabase db lint` (plpgsql_check) reported two new 42804 warnings, "target type is different type
-- than source type", because the CONSTANT timestamptz window bounds were initialised from untyped string literals. This
-- replaces the function with a body byte-identical except for an explicit ::timestamptz on those two literals; the values,
-- header (SECURITY DEFINER, search_path '', jsonb, volatile) and service_role-only EXECUTE are the reviewed ones.
--
-- Refuses unless the installed body is exactly the reviewed 20261217140000 body (md5 of prosrc): this is not a general
-- re-definition path. The target row is not read or changed; its Production state is checked by the read-only postflight.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.repin_run_owned_start_recovery_j7c_v1(text)') IS NULL THEN
    RAISE EXCEPTION 'run-owned start recovery repin (20261217140000) required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
      WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure
        AND md5(prosrc) = '26a6df635370e4040ca10d2332f3ffc9') THEN
    RAISE EXCEPTION 'run-owned start recovery repin is not the reviewed 20261217140000 body';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.repin_run_owned_start_recovery_j7c_v1(p_from text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target CONSTANT text := '2026-12-16-run-49809044924/J7.c';
  window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00'::timestamptz;
  window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00'::timestamptz;
  account_digest CONSTANT text := 'speaksharp-nightly-leg-account/v1';
  r public.run_owned_start_recovery_targets; c public.account_save_journal_cleanup_claims;
  v uuid; claimed uuid; e text; n integer; d text;
BEGIN
  IF p_from IS NULL OR p_from !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('repinned', false, 'reason', 'malformed'); END IF;
  SELECT * INTO r FROM public.run_owned_start_recovery_targets WHERE target_key = target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('repinned', false, 'reason', 'unknown_target'); END IF;
  IF r.completed_at IS NOT NULL THEN RETURN jsonb_build_object('repinned', false, 'reason', 'receipt_exists'); END IF;
  IF r.owner_digest IS NULL THEN RETURN jsonb_build_object('repinned', false, 'reason', 'pin_not_from'); END IF;

  -- 1. Today's account: exactly one under the target's own selector.
  SELECT count(*) INTO n FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');
  IF n <> 1 THEN RETURN jsonb_build_object('repinned', false, 'reason', 'accounts', 'count', n); END IF;
  SELECT u.id, lower(u.email) INTO v, e FROM auth.users u
   WHERE u.email ~ r.email_pattern AND (u.raw_app_meta_data->'ct_run') = r.run_binding AND NOT (u.raw_app_meta_data ? 'canary_run');

  -- 2. The original run's own record, found independently: exactly one cleanup claim of this run binding inside the J7.c
  --    job window, and it is that account's.
  SELECT count(*) INTO n FROM public.account_save_journal_cleanup_claims k
   WHERE k.run_binding = r.run_binding AND k.claimed_at >= window_start AND k.claimed_at <= window_end;
  IF n <> 1 THEN RETURN jsonb_build_object('repinned', false, 'reason', 'claims', 'count', n); END IF;
  SELECT k.user_id INTO claimed FROM public.account_save_journal_cleanup_claims k
   WHERE k.run_binding = r.run_binding AND k.claimed_at >= window_start AND k.claimed_at <= window_end;
  IF claimed IS DISTINCT FROM v THEN RETURN jsonb_build_object('repinned', false, 'reason', 'claim_owner_mismatch'); END IF;

  -- 3. The recovery's lock order, then the same identity again under the locks.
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

  -- 4. That account's claim under its row lock: exact binding, exact address hash, inside the J7.c job window.
  SELECT * INTO c FROM public.account_save_journal_cleanup_claims WHERE user_id = v FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('repinned', false, 'reason', 'claim_missing'); END IF;
  IF c.run_binding IS DISTINCT FROM r.run_binding OR c.email_sha256 IS DISTINCT FROM sha256(convert_to(e, 'UTF8')) THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'claim_drift');
  END IF;
  IF c.claimed_at < window_start OR c.claimed_at > window_end THEN
    RETURN jsonb_build_object('repinned', false, 'reason', 'claim_outside_window');
  END IF;

  -- 5. Only now derive the corrected pin, then compare-and-set from `from`. Already repaired: refuse, no write, no pin.
  d := encode(sha256(convert_to(account_digest || chr(10) || r.run_id || chr(10) || r.run_attempt::text
      || chr(10) || r.leg || chr(10) || lower(v::text), 'UTF8')), 'hex');
  IF r.owner_digest = d THEN RETURN jsonb_build_object('repinned', false, 'reason', 'already_repaired'); END IF;
  IF r.owner_digest IS DISTINCT FROM p_from THEN RETURN jsonb_build_object('repinned', false, 'reason', 'pin_not_from'); END IF;
  UPDATE public.run_owned_start_recovery_targets SET owner_digest = d, pinned_at = clock_timestamp()
   WHERE target_key = target AND owner_digest = p_from AND completed_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'run-owned start recovery repin lost its compare-and-set'; END IF;
  RETURN jsonb_build_object('repinned', true, 'pin', d);
END $$;

REVOKE ALL ON FUNCTION public.repin_run_owned_start_recovery_j7c_v1(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.repin_run_owned_start_recovery_j7c_v1(text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
