-- #2090: an at-cap Stop save is reported saved, keeps the take's metrics and is counted once.
--
-- In trial, a take that reaches the 10-minute cap with no row yet is saved by Stop's at-cap create, which writes the row
-- already 'completed' (status_reason 'technical_duration_cap', no final metrics, no next action) and bills its 600 s.
-- Stop then completes that row with the take's metrics and next action, and complete_session_v2 refused it as an
-- idempotency conflict (40003), because a completed row could only be re-completed with identical fields. The person was
-- told the save failed, Retry Save re-sent the same completion and was refused the same way, and the row never got the
-- take's metrics.
--
-- complete_session_v2 is replaced from #1900's definition (20261205030000) with only the lines marked #2090 changed: the
-- FIRST completion of an at-cap row is let through, and only as that take's own completed save at 600 s. The at-cap row is
-- bound to what Stop's at-cap create stored: completed, status_reason 'technical_duration_cap', duration exactly 600 and
-- no next action. A first completion as anything else (failed, or any requested duration other than exactly 600) is
-- refused with 40003 and changes nothing. The requested duration is judged before the usual 0..600 clamp, so 601 is
-- refused, not normalized: the real Stop sends the same rounded measurement to the at-cap create (which accepts exactly
-- 600) and to this completion, and Retry Save replays it unchanged, so an at-cap row is only ever completed with 600. A completed
-- save always stores a next action (#1306), so every later completion meets the strict replay check as before. Usage is
-- not written here, so the 600 s billed by the at-cap create is counted once.
--
-- Forward-only. complete_session_v2's content-free retention pin is re-pinned to its new definition (the one row it owns in
-- transcript_retention_function_pins). No table, column, policy, trigger or grant changes; CREATE OR REPLACE keeps the
-- existing owner and ACL. create_session_and_update_usage, update_user_usage and the trial gate are untouched.
CREATE OR REPLACE FUNCTION public.complete_session_v2(p_session_id uuid, p_status text DEFAULT 'completed'::text, p_final_duration integer DEFAULT NULL::integer, p_reason text DEFAULT NULL::text, p_next_action jsonb DEFAULT NULL::jsonb, p_total_words integer DEFAULT NULL::integer, p_clarity_score double precision DEFAULT NULL::double precision, p_wpm double precision DEFAULT NULL::double precision, p_filler_counts jsonb DEFAULT NULL::jsonb, p_pause_metrics jsonb DEFAULT NULL::jsonb, p_final_transcript text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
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
    v_at_cap_first BOOLEAN;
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

    -- #2090: Stop's at-cap create writes the row 'completed' at the 600 s cap, with no metrics or next action. The take's
    -- own completion is still to come, so its FIRST completion is let through, but only as that take's completed save at
    -- 600 s: anything else would rewrite a saved, billed take. Every later completion meets the strict replay check below.
    v_at_cap_first := v_session.status IS NOT DISTINCT FROM 'completed'
        AND v_session.status_reason IS NOT DISTINCT FROM 'technical_duration_cap'
        AND v_session.duration IS NOT DISTINCT FROM 600   -- the stored cap row, never a shorter completed row
        AND v_session.next_action_signal IS NULL;   -- never NULL: an unknown reason is not the at-cap row
    -- The request as sent, before the clamp above: an explicit 601 is refused, not stored as 600.
    IF v_at_cap_first AND (p_status IS DISTINCT FROM 'completed'
                           OR COALESCE(p_final_duration, v_session.duration) IS DISTINCT FROM 600) THEN
        RAISE EXCEPTION '#2090: a take saved at the 600 s cap can only be completed as completed at 600 s'
            USING ERRCODE = '40003';
    END IF;

    IF v_session.status = 'completed' AND NOT v_at_cap_first THEN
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
DO $compatibility_2090$
BEGIN
  IF (SELECT count(*) FROM public.transcript_retention_function_pins
      WHERE signature = 'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)'
        AND definition_md5 = md5(pg_get_functiondef(to_regprocedure(signature)))) <> 1
     OR NOT public.retention_content_free_compatible() THEN
    RAISE EXCEPTION 'retention_snapshot_installation_incompatible';
  END IF;
END;
$compatibility_2090$;
