-- #1900 / J1.e: the trial's end, inside the transactions that write.
--
-- 1. A take begun while the trial is live finishes and saves (PO rule, Sam's queue 2026-12-05: "Let a take started before
--    expiry finish and save; enforce expiry at the next sign-in"). Today the #1282/#1863 wall closes every write at the
--    expiry instant, the take's own heartbeat and save included, so a take that crosses it is lost. The exception is ONE
--    take per account and nothing else: the take whose recording lease was acquired, or whose row was created, before
--    trial_expires_at and at most an hour before it, carrying a lease no other row carries. It may bill its heartbeats (up to
--    the existing 600 s cap), complete or be discarded after expiry. A new start, a new lease, a second row under the same
--    lease, coaching and every #1863-guarded product read or write stay refused at the expiry instant, and the wall shows on
--    the open page when the take ends and again after the next sign-in. Trial expiry only: a paid account has no exception.
-- 2. #1900: coaching persistence checks product access inside its own transaction, after it holds the profile lock, at the
--    actual wall-clock time (clock_timestamp(), not the transaction start), so a coaching answer whose account lost access
--    before commit is refused and nothing is written. The Edge recheck before the save (#1899) stays as it is.
--
-- Forward-only. 20261117105700 is unchanged; its wrapper is replaced here with the access check added and the rest
-- identical. update_user_usage(integer,text,uuid) and complete_session_v2 are replaced from their installed definitions
-- with only the lines marked #1900 changed; complete_session_v2's content-free retention pin is re-pinned to its new
-- definition (the one row it owns in transcript_retention_function_pins). No table, column, policy, trigger or grant
-- changes; CREATE OR REPLACE keeps every existing owner and ACL. Account deletion, the account read, the usage answer and
-- lease release are untouched.

-- The one take admitted while the trial was live. Server-written facts only: the lease table is not writable by clients
-- (20261019055102), and sessions.created_at is set by the server and guarded by the retention row trigger.
CREATE FUNCTION public._ss_take_admitted_in_trial_1900(p_user_id uuid, p_session_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_profiles AS p
    JOIN public.sessions AS s ON s.user_id = p.id AND s.id = p_session_id
    LEFT JOIN public.active_recording_lease AS l ON l.user_id = p.id AND l.lease_id = s.lease_id
    WHERE p.id = p_user_id
      AND p.commercial_trial_granted_at IS NOT NULL
      AND p.trial_expires_at IS NOT NULL
      AND s.lease_id IS NOT NULL
      AND (
        -- The row was created while the trial was live (the ordinary take: created at Start).
        (s.created_at < p.trial_expires_at AND s.created_at >= p.trial_expires_at - interval '1 hour')
        -- Or its lease was acquired while the trial was live and the row followed within the hour (Start's create
        -- landed just after the instant).
        OR (l.started_at < p.trial_expires_at AND l.started_at >= p.trial_expires_at - interval '1 hour'
            AND s.created_at <= l.started_at + interval '1 hour')
      )
      -- One take per lease: a second row under the same lease is a new start, not this take.
      AND NOT EXISTS (
        SELECT 1 FROM public.sessions AS o
        WHERE o.user_id = p.id AND o.lease_id = s.lease_id AND o.id <> s.id
      )
  );
$$;
REVOKE ALL ON FUNCTION public._ss_take_admitted_in_trial_1900(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public._ss_take_admitted_in_trial_1900(uuid, uuid) IS
  '#1900 J1.e: true for the one take admitted while the account''s trial was live (row or lease before trial_expires_at, '
  'at most an hour before it, its lease on no other row). Owner-only; read by update_user_usage and complete_session_v2.';

-- Product access at the actual wall-clock time: the canonical #1863 rule (account_has_product_access), and, unless the
-- account is paid, a trial window that is still open at clock_timestamp() rather than at the transaction start.
CREATE FUNCTION public._ss_product_access_at_clock_1900(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.account_has_product_access(p_user_id)
    AND EXISTS (
      SELECT 1
      FROM public.user_profiles AS p
      WHERE p.id = p_user_id
        AND (
          -- Paid: time-independent (no trial window passed).
          public.effective_subscription_tier(p.subscription_status, NULL, p.stripe_subscription_id, p.subscription_id,
            p.commercial_trial_granted_at) = 'pro'
          -- Trial: still open at the wall clock.
          OR p.trial_expires_at > clock_timestamp()
        )
    );
$$;
REVOKE ALL ON FUNCTION public._ss_product_access_at_clock_1900(uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public._ss_product_access_at_clock_1900(uuid) IS
  '#1900: account_has_product_access, with a trial window also checked at clock_timestamp(). Owner-only; read by '
  'persist_account_coaching_with_consent_v1 after it locks the profile.';

-- 20261117105700's wrapper with one addition: after the profile lock, refuse an account without product access at the
-- wall clock. Raised before any write, with the same code and detail as require_product_access (#1863).
CREATE OR REPLACE FUNCTION public.persist_account_coaching_with_consent_v1(
  p_operation_id uuid,p_provider_settled boolean,p_session_id uuid,p_user_id uuid,p_suggestions jsonb,
  p_provider text,p_model text,p_quota_scope text,p_quota_utc_date date,p_quota_limit integer,p_quota_request_number integer,
  p_choice_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE allowed boolean;
BEGIN
    PERFORM 1 FROM public.user_profiles WHERE id=p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'account unavailable' USING ERRCODE = '42501'; END IF;
    -- #1900: product access inside the persistence transaction, at the wall clock, once the profile lock is held.
    IF NOT public._ss_product_access_at_clock_1900(p_user_id) THEN
        RAISE EXCEPTION 'payment_required' USING ERRCODE = '42501',
            DETAIL = 'trial_expired: product access needs an active trial or a paid subscription';
    END IF;
    SELECT transcript_save AND ai_coaching AND consent_version = 1 AND choice_revision = p_choice_revision
      INTO allowed FROM public.practice_privacy_choices WHERE user_id = p_user_id FOR SHARE;
    IF allowed IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'coaching_consent_required' USING ERRCODE = '42501';
    END IF;
    RETURN public.persist_account_coaching_v1(
      p_operation_id,p_provider_settled,p_session_id,p_user_id,p_suggestions,
      p_provider,p_model,p_quota_scope,p_quota_utc_date,p_quota_limit,p_quota_request_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user_usage(p_session_duration_seconds integer, p_engine_type text DEFAULT 'private'::text, p_session_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_effective_tier TEXT;
  v_daily_usage INT;
  v_native_usage INT;
  v_cloud_usage INT;
  v_last_daily_reset TIMESTAMPTZ;
  v_last_monthly_reset TIMESTAMPTZ;
  v_allowed_engines TEXT[];
  v_today DATE := now()::DATE;
  v_reset_changed BOOLEAN := false;
  v_engine TEXT := lower(trim(COALESCE(p_engine_type, '')));
BEGIN
  IF p_session_duration_seconds IS NULL OR p_session_duration_seconds < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_duration');
  END IF;
  IF v_engine = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_engine');
  END IF;
  IF p_session_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.sessions
    WHERE id = p_session_id
      AND user_id = auth.uid()
      AND lower(COALESCE(engine, '')) = v_engine
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'session_not_found');
  END IF;

  SELECT
    public.effective_subscription_tier(
      subscription_status,
      trial_expires_at,
      stripe_subscription_id,
      subscription_id,
      commercial_trial_granted_at
    ),
    COALESCE(daily_usage_seconds, 0),
    COALESCE(native_usage_seconds, 0),
    COALESCE(cloud_usage_seconds, 0),
    last_daily_reset,
    usage_reset_date
  INTO
    v_effective_tier,
    v_daily_usage,
    v_native_usage,
    v_cloud_usage,
    v_last_daily_reset,
    v_last_monthly_reset
  FROM public.user_profiles
  WHERE id = auth.uid()
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  -- #1900 (J1.e): the one take admitted while the trial was live keeps billing until it ends, under the tier it started on.
  IF COALESCE(v_effective_tier, 'free') <> 'pro'
     AND NOT (p_session_id IS NOT NULL AND public._ss_take_admitted_in_trial_1900(auth.uid(), p_session_id)) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'trial_expired',
      'subscription_status', v_effective_tier
    );
  END IF;

  -- #1900: past the gate the tier is 'pro', or the take was admitted on 'pro'.
  SELECT allowed_engines INTO v_allowed_engines
  FROM public.tier_configs
  WHERE tier_name = 'pro';
  IF v_allowed_engines IS NULL THEN
    v_allowed_engines := ARRAY['private']::TEXT[];
  END IF;

  IF v_last_daily_reset IS NULL OR v_last_daily_reset::DATE < v_today THEN
    v_daily_usage := 0;
    v_last_daily_reset := now();
    v_reset_changed := true;
  END IF;
  IF v_last_monthly_reset IS NULL OR v_last_monthly_reset <= now() - interval '1 month' THEN
    v_native_usage := 0;
    v_cloud_usage := 0;
    v_last_monthly_reset := now();
    v_reset_changed := true;
  END IF;

  IF v_reset_changed THEN
    UPDATE public.user_profiles
    SET daily_usage_seconds = v_daily_usage,
        native_usage_seconds = v_native_usage,
        cloud_usage_seconds = v_cloud_usage,
        last_daily_reset = v_last_daily_reset,
        usage_reset_date = v_last_monthly_reset,
        usage_seconds = v_native_usage + v_cloud_usage,
        updated_at = now()
    WHERE id = auth.uid();
  END IF;

  IF NOT (v_engine = ANY(v_allowed_engines)) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'engine_not_allowed_for_tier',
      'subscription_status', v_effective_tier
    );
  END IF;

  v_daily_usage := v_daily_usage + p_session_duration_seconds;
  IF v_engine = 'cloud' THEN
    v_cloud_usage := v_cloud_usage + p_session_duration_seconds;
  ELSE
    v_native_usage := v_native_usage + p_session_duration_seconds;
  END IF;

  UPDATE public.user_profiles
  SET daily_usage_seconds = v_daily_usage,
      native_usage_seconds = v_native_usage,
      cloud_usage_seconds = v_cloud_usage,
      last_daily_reset = v_last_daily_reset,
      usage_reset_date = v_last_monthly_reset,
      usage_seconds = v_native_usage + v_cloud_usage,
      updated_at = now()
  WHERE id = auth.uid();

  RETURN jsonb_build_object(
    'success', true,
    'subscription_status', v_effective_tier
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_session_v2(p_session_id uuid, p_status text DEFAULT 'completed'::text, p_final_duration integer DEFAULT NULL::integer, p_reason text DEFAULT NULL::text, p_next_action jsonb DEFAULT NULL::jsonb, p_total_words integer DEFAULT NULL::integer, p_clarity_score double precision DEFAULT NULL::double precision, p_wpm double precision DEFAULT NULL::double precision, p_filler_counts jsonb DEFAULT NULL::jsonb, p_pause_metrics jsonb DEFAULT NULL::jsonb, p_final_transcript text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_session public.sessions%ROWTYPE;
    v_effective_tier TEXT;
    v_final_duration INT;
    v_retention JSONB := NULL;
    v_idempotent BOOLEAN := false;
    v_eligible BOOLEAN := false;
    v_wrote_transcript BOOLEAN := false;
    v_retention_status TEXT := NULL;
    v_effective_status TEXT;
    v_outcome TEXT;
BEGIN
    -- OWNERSHIP + SERIALIZATION. Locking the caller's own profile row is what serializes concurrent completions
    -- for a user, and it is the SAME row converge_transcript_retention locks, so retention inherits the lock
    -- rather than taking a second one and risking a different acquisition order.
    SELECT public.effective_subscription_tier(
        subscription_status, trial_expires_at, stripe_subscription_id, subscription_id, commercial_trial_granted_at
    ) INTO v_effective_tier FROM public.user_profiles WHERE id = auth.uid() FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;

    -- Ownership is enforced by the predicate, not by a client-supplied user id: another user's session id is
    -- indistinguishable from a nonexistent one.
    SELECT * INTO v_session FROM public.sessions
    WHERE id = p_session_id AND user_id = auth.uid() FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'session_not_found'); END IF;

    -- #1900 (J1.e): a take admitted while the trial was live may end (save or discard) after it expires.
    IF COALESCE(v_effective_tier, 'free') <> 'pro'
       AND NOT public._ss_take_admitted_in_trial_1900(auth.uid(), p_session_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'trial_expired');
    END IF;

    -- BOUND THE TRANSCRIPT BEFORE ANYTHING ELSE, on BOTH axes. Rejected, never truncated.
    IF p_final_transcript IS NOT NULL THEN
        IF length(p_final_transcript) > public.max_persisted_transcript_chars() THEN
            RAISE EXCEPTION '#1314: transcript exceeds the persisted character limit'
                USING ERRCODE = '22001';   -- string_data_right_truncation
        END IF;
        IF octet_length(p_final_transcript) > public.max_persisted_transcript_bytes() THEN
            RAISE EXCEPTION '#1314: transcript exceeds the persisted byte limit'
                USING ERRCODE = '54000';   -- program_limit_exceeded
        END IF;
    END IF;

    v_final_duration := LEAST(600, GREATEST(0, COALESCE(p_final_duration, v_session.duration, 0)));

    IF v_session.status = 'completed' THEN
        -- STRICT idempotency: an identical replay is a no-op; ANY mismatch conflicts, never a partial update.
        -- A NULL parameter means "unchanged", so a retry that omits a field never conflicts. The transcript
        -- participates on exactly the same terms as every metric — otherwise a replay carrying different text
        -- would silently overwrite what the user already has.
        IF p_status = v_session.status
           AND v_final_duration IS NOT DISTINCT FROM v_session.duration
           AND COALESCE(p_reason, v_session.status_reason) IS NOT DISTINCT FROM v_session.status_reason
           AND p_next_action IS NOT DISTINCT FROM v_session.next_action_signal
           AND COALESCE(p_total_words, v_session.total_words)      IS NOT DISTINCT FROM v_session.total_words
           AND COALESCE(p_clarity_score, v_session.clarity_score)  IS NOT DISTINCT FROM v_session.clarity_score
           AND COALESCE(p_wpm, v_session.wpm)                      IS NOT DISTINCT FROM v_session.wpm
           AND COALESCE(p_filler_counts, v_session.filler_counts)  IS NOT DISTINCT FROM v_session.filler_counts
           AND COALESCE(p_pause_metrics, v_session.pause_metrics)  IS NOT DISTINCT FROM v_session.pause_metrics
           AND COALESCE(p_final_transcript, v_session.transcript)  IS NOT DISTINCT FROM v_session.transcript
        THEN
            -- Do NOT return here. An early return is what made retention convergence unreachable on replay:
            -- a guarded failure could never be retried because the retry short-circuited before the coordinator.
            -- Flag it and fall through to the ONE common exit that both fresh completions and replays traverse.
            v_idempotent := true;
        ELSE
        RAISE EXCEPTION '#1306: idempotency conflict — a completed session cannot be re-completed with different final metrics/duration/status/reason/next-action/transcript'
            USING ERRCODE = '40003';
        END IF;
    END IF;

    -- Validations apply only to a FRESH completion. A verified-identical replay has already satisfied them.
    IF NOT v_idempotent THEN
        IF p_status = 'completed' AND p_next_action IS NULL THEN
            RAISE EXCEPTION '#1306: a completed session requires exactly one structured next action' USING ERRCODE = '23514';
        END IF;

        -- Zero-vs-missing: `{}` means "measured, zero fillers" and must be sent explicitly. NULL means "not
        -- measured" and is REJECTED for a completion — never coerced to `{}`, which would fabricate a
        -- flattering measured zero.
        IF p_status = 'completed' AND COALESCE(p_filler_counts, v_session.filler_counts) IS NULL THEN
            RAISE EXCEPTION '#1306: a completed session requires a measured filler_counts map (send {} for a genuine zero, never null)'
                USING ERRCODE = '23514';
        END IF;

        -- (1) THE SESSION WRITE — metrics, filler snapshot, the one next action, duration, status.
        -- This is the write that MUST SURVIVE a retention failure, so it deliberately carries NO transcript and
        -- sits OUTSIDE the subtransaction below. "Completed but missing its metrics" stops being reachable.
        UPDATE public.sessions
        SET status = p_status,
            status_reason = COALESCE(p_reason, status_reason),
            duration = v_final_duration,
            total_words   = COALESCE(p_total_words, total_words),
            clarity_score = COALESCE(p_clarity_score, clarity_score),
            wpm           = COALESCE(p_wpm, wpm),
            filler_counts = COALESCE(p_filler_counts, filler_counts),
            pause_metrics = COALESCE(p_pause_metrics, pause_metrics),
            next_action_signal = CASE WHEN p_status = 'completed' THEN p_next_action ELSE next_action_signal END,
            updated_at = now()
        WHERE id = p_session_id AND user_id = auth.uid();
    END IF;

    -- ELIGIBILITY. Retention convergence belongs to COMPLETED saves and their replays only. A `failed`,
    -- cancelled or otherwise non-completed transition must never rotate anybody's transcripts as a side effect
    -- of ending a recording badly.
    v_effective_status := CASE WHEN v_idempotent THEN v_session.status ELSE p_status END;
    v_eligible := (v_effective_status = 'completed');

    -- (2) TRANSCRIPT + RETENTION, TOGETHER, IN ONE SUBTRANSACTION.
    --
    -- The transcript, metrics and retention decision belong to ONE RPC transaction. If active retention cannot
    -- converge, the function raises below and PostgreSQL rolls all of them back. The caller therefore receives a
    -- retryable failure and keeps its recovery draft; it is never told that discarded words were saved.
    IF v_eligible THEN
        BEGIN
            IF p_final_transcript IS NOT NULL AND NOT v_idempotent THEN
                -- transcript_state is NOT set here: trg_sessions_set_transcript_state owns it, derives it from
                -- the text actually persisted, and enforces sticky expiry so a late replay cannot resurrect
                -- retention-removed text.
                UPDATE public.sessions
                SET transcript = p_final_transcript, updated_at = now()
                WHERE id = p_session_id AND user_id = auth.uid();
                v_wrote_transcript := true;
            END IF;
            -- #1436 P1 — THE ARMING SIGNAL, WRITTEN BY THE AUTHORITATIVE COMPLETION ITSELF.
            --
            -- Inside this subtransaction and after the transcript write, so it shares the fate of the
            -- save: a convergence failure below rolls the transcript AND the arming back together, and
            -- a user is never armed by a save that did not land. A client cannot reach this without
            -- going through the RPC, which is what the removed row-shape trigger could not guarantee.
            /*
             * #1436 P1 — DECIDED BY THE STORED ROW, NOT BY THE ARGUMENT.
             *
             * `v_wrote_transcript` means only that a non-NULL argument was supplied and an UPDATE was
             * attempted. A completion carrying blank text ('   ') set it true, the transcript-state
             * trigger classified the row `not_captured` — nothing was retained — and this armed the
             * user anyway. Convergence then SUCCEEDED and expired an unarmed legacy user's older
             * transcript, and because the outcome was `converged` the cleanup below never ran, so the
             * false arming stayed too. A save that kept no words is not the completed save that arms.
             */
            IF v_wrote_transcript AND EXISTS (
                SELECT 1 FROM public.sessions
                WHERE id = p_session_id AND user_id = auth.uid()
                  AND transcript IS NOT NULL
                  AND transcript ~ '[^[:space:]]'
            ) THEN
                PERFORM public.arm_transcript_retention_for_save(auth.uid(), p_session_id);
            END IF;
            v_retention := public.converge_transcript_retention(auth.uid());
            v_retention_status := v_retention->>'status';
        END;

        -- Installing the definition is intentionally inert until PO/Ops activates it after the real-world test.
        -- Once active, anything short of convergence is a SAVE FAILURE and rolls back the whole RPC.
        IF v_wrote_transcript
           AND COALESCE(v_retention_status, 'error') NOT IN ('converged')
           AND NOT (
             v_retention_status = 'deferred'
             AND v_retention->>'reason' IN ('retention_not_activated', 'retention_not_armed', 'no_successful_replacement')
           ) THEN
            RAISE EXCEPTION 'complete_session_v2: transcript retention did not converge (status=%)',
              COALESCE(v_retention_status, 'error') USING ERRCODE = '55000';
        END IF;
    END IF;

    -- RE-READ. The outcome is derived from what the server ACTUALLY holds, never predicted. Rollback does not
    -- always mean `not_captured`: a row with a pre-existing retained transcript still reads `available`, and an
    -- already-expired row still reads `expired`. Hard-coding either would report a state the row does not have.
    SELECT * INTO v_session FROM public.sessions WHERE id = p_session_id AND user_id = auth.uid();

    -- TYPED, MUTUALLY EXCLUSIVE OUTCOME. Not a boolean: "the subtransaction did not throw" is not the same
    -- claim as "this transcript is retained", and a client must be able to switch exhaustively rather than
    -- infer from an absence.
    v_outcome := CASE
        WHEN v_session.transcript_state = 'expired'       THEN 'expired'
        WHEN v_session.transcript_state = 'available'     THEN 'retained'
        WHEN p_final_transcript IS NULL                   THEN 'not_provided'
        ELSE 'not_captured'   -- text was supplied but was blank/unusable; the server says so plainly
    END;

    RETURN jsonb_build_object(
        'success', true,
        'session_saved', true,
        'idempotent', v_idempotent,
        'final_status', v_effective_status,
        'next_action_signal', v_session.next_action_signal,
        'transcript_state', v_session.transcript_state,
        'transcript_outcome', v_outcome,
        'transcript_retained', (v_outcome = 'retained'),
        'retention', COALESCE(
            v_retention,
            jsonb_build_object('status', 'skipped', 'reason', 'not_an_eligible_completion'))
    );
END;
$$;


-- complete_session_v2's definition identity is part of the content-free retention contract (20261025021046): the
-- completion refuses with 55000 while any pinned definition differs from its pin. Re-pin exactly this one signature to the
-- definition installed above, and refuse to finish unless all eight pins match again. No other pin changes.
UPDATE public.transcript_retention_function_pins
SET definition_md5 = md5(pg_get_functiondef(to_regprocedure(signature)))
WHERE signature = 'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)';
DO $compatibility_1900$
BEGIN
  IF (SELECT count(*) FROM public.transcript_retention_function_pins
      WHERE signature = 'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)'
        AND definition_md5 = md5(pg_get_functiondef(to_regprocedure(signature)))) <> 1
     OR NOT public.retention_content_free_compatible() THEN
    RAISE EXCEPTION 'retention_snapshot_installation_incompatible';
  END IF;
END;
$compatibility_1900$;
