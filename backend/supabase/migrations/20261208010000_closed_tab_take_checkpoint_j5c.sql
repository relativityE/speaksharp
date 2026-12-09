-- J5.c (Sam, ledger Dec 7 21:01Z): "The lost original take gates J5.c … A reproduced loss is a launch blocker."
-- PO decision (Dec 7 22:59Z): "show a recovered take in History as interrupted, exclude it from Progress and coaching, and
-- never upload audio or transcript to recover it"; "they don't count toward Progress, comparisons, or coaching".
--
-- ROOT CAUSE. A take whose tab closes mid-recording is lost because nothing of it survives the page. The server row holds
-- only the billed duration (heartbeat_session); the take's numbers are computed from the transcript at Stop, in the page.
-- At pagehide the page keeps only a content-free `active_interrupted` draft, which by contract is never saved.
--
-- FIX. While the take records, and only while the person has saving on (#1835 "Save my practice", consent v1), its page
-- writes a CONTENT-FREE checkpoint onto the take's own row every 5 s: six numbers measured so far, never text, never audio,
-- never a next action (checkpoint_session). When the take stops recording without being saved, the account's next page
-- recovers it once from that checkpoint (settle_closed_tab_takes): the numbers go into the take's own interrupted_metrics.
--
-- THIS MIGRATION NEVER ENDS, SAVES OR CHANGES A TAKE (Sam, Dec 8: "J5.c can't ship by breaking J4.a. The cleanup must not
-- turn a normal Stop or an ambiguous Stop into an interrupted take that blocks Retry Save. For ambiguous cases, delete the
-- expired checkpoint without changing the take's existing save eligibility"). The server cannot tell a closed tab from a
-- page whose Stop never landed (neither its release nor its save) and that still holds the exact save, or from a page that
-- is offline and may come back (#1360) or be admitted again later (one-instance). So nothing here writes a take's status,
-- reason, lease, billing, duration, metric columns, next action, transcript or save obligation. Whatever the take's own
-- page can do with it today (save it, Retry Save it, replay a save whose answer was lost, end it), it still can, once:
--   * its own save or discard replaces any recovery: the interrupted numbers go with it (a late Retry Save saves the take
--     exactly, never twice, never as interrupted);
--   * main's own end by expiry (the next Start's sweep, #1360) keeps a recovered take as interrupted, and saves one not yet
--     recovered from its checkpoint the same way;
--   * otherwise the take stays as main leaves a closed tab's take today, recovered or not.
--
-- AN OFFLINE TAB IS NEVER REPORTED SAVED (Sam, Dec 8: "an offline or still-live tab must never be displaced, charged again,
-- or reported saved when it isn't"). A take is recovered only when its own page can no longer be recording it:
--   * enforcement ON: the caller is the account's one admitted instance and the take was measured by another instance,
--     whose writes are refused while the caller is admitted (_ss_admitted_app_write). The caller's own takes are never
--     recovered by the caller, whatever its page sends.
--   * enforcement OFF (no instance fence): only once the take is past its server expiry (5 minutes after its last billed
--     beat or lease beat, the point the next Start already ends it). Until then it is reported `pending` with reason
--     `may_resume` and when that is.
-- A take whose own lease is live is `pending` with reason `recording` in both modes, as before.
--
-- BOUNDED, WITHOUT THE PERSON COMING BACK (Sam, Dec 8: "a checkpoint that survives indefinitely if the user never returns:
-- add a bounded cleanup path independent of reopen"; PO, Dec 8: "the checkpoint expires even if the user never comes back,
-- without deleting it while recovery is still allowed"). A checkpoint is kept until one hour after the take's server expiry
-- (_ss_take_checkpoint_kept_until_j5c). An owner-only job (expire_take_checkpoints_j5c, scheduled every 5 minutes through
-- Supabase Cron when installed) then deletes every checkpoint whose keep has passed, whether or not anyone signs in. It
-- deletes the checkpoint and nothing else. No checkpoint outlives its keep by more than one job period.
--
-- INTERRUPTED, NOT COMPLETED. The partial numbers live only in their own column, interrupted_metrics, which only History
-- reads (as interrupted, numbers marked partial). The row's own metric columns, duration and next action are never
-- written here, so every reader of those columns (the analytics summary reads every row of the account whatever its
-- status; Progress, baselines, comparisons, coaching, streak, repeat, export and transcript retention read completed rows)
-- sees exactly what it saw before the recovery. interrupted_metrics can never sit on a completed take.
--
-- WHAT THIS NEVER DOES. It never ends, ages or releases a live lease (Sam, Dec 7 14:02 ET). It never bills: the recovered
-- length is the checkpoint's, never more than the take was already billed for. It stores no transcript and saves none.
-- Without saving on, nothing is kept: no checkpoint is written, and one kept earlier is dropped at the take's next
-- checkpoint, the account's next settle, the take's end or its keep, whichever comes first. A take with no checkpoint
-- (below the 5 s minimum, or no speech yet) is reported `unsaved` and left as it was.
--
-- CLEANUP. A checkpoint lives only while its take is open and records, and never past its keep: the recovery moves it into
-- the take's interrupted numbers, the write that ends the take (by any path) clears it (zz_take_checkpoint_ends_with_take_j5c),
-- the write that marks it displaced settles it (zz_take_checkpoint_on_displacement_j5c), and the expiry job deletes any
-- left at the keep. A recovered take is an ordinary sessions row with no transcript and is
-- removed with the account. Only the functions below write these columns: clients hold no UPDATE grant on them, and an
-- INSERT carrying any is refused.

ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS take_checkpoint jsonb;
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS interrupted_metrics jsonb;
-- The app instance (one-instance rule) of the page that wrote the take's checkpoint: under enforcement ON, the page that
-- may still save the take itself. NULL when no instance was sent (enforcement OFF).
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS take_checkpoint_instance uuid;

-- The checkpoint's exact shape: six keys, numbers only. No next action: a recovered take is never coached. Mirrors
-- validate_filler_counts_1306 and the client's MIN_SESSION_DURATION_SECONDS (5).
CREATE OR REPLACE FUNCTION public._ss_take_checkpoint_ok_j5c(c jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    r record;
    v_keys constant text[] := ARRAY['duration_seconds','total_words','wpm','clarity_score','filler_counts','pause_metrics'];
BEGIN
    IF c IS NULL OR jsonb_typeof(c) <> 'object' OR NOT (c ?& v_keys) OR (c - v_keys) <> '{}'::jsonb THEN RETURN false; END IF;
    IF jsonb_typeof(c->'duration_seconds') <> 'number' OR jsonb_typeof(c->'total_words') <> 'number'
       OR jsonb_typeof(c->'wpm') <> 'number' OR jsonb_typeof(c->'clarity_score') <> 'number'
       OR jsonb_typeof(c->'filler_counts') <> 'object' OR jsonb_typeof(c->'pause_metrics') <> 'object' THEN
        RETURN false;
    END IF;
    IF (c->>'duration_seconds')::numeric <> trunc((c->>'duration_seconds')::numeric)
       OR (c->>'duration_seconds')::numeric < 5 OR (c->>'duration_seconds')::numeric > 600
       OR (c->>'total_words')::numeric <> trunc((c->>'total_words')::numeric)
       OR (c->>'total_words')::numeric < 1 OR (c->>'total_words')::numeric > 1000000
       OR (c->>'wpm')::numeric < 0 OR (c->>'wpm')::numeric > 10000
       OR (c->>'clarity_score')::numeric < 0 OR (c->>'clarity_score')::numeric > 100 THEN
        RETURN false;
    END IF;
    FOR r IN SELECT key, value FROM jsonb_each(c->'filler_counts') LOOP
        IF r.key <> ALL (ARRAY['um','uh','ah','like','you_know','so','actually','oh','i_mean','basically','literally','kind_of','sort_of'])
           OR jsonb_typeof(r.value) <> 'number'
           OR (r.value#>>'{}')::numeric < 0 OR (r.value#>>'{}')::numeric <> trunc((r.value#>>'{}')::numeric)
           OR (r.value#>>'{}')::numeric > 1000000 THEN
            RETURN false;
        END IF;
    END LOOP;
    FOR r IN SELECT key, value FROM jsonb_each(c->'pause_metrics') LOOP
        IF r.key <> ALL (ARRAY['totalPauses','averagePauseDuration','longestPause','pausesPerMinute','silencePercentage','transitionPauses','extendedPauses'])
           OR jsonb_typeof(r.value) <> 'number'
           OR (r.value#>>'{}')::numeric < 0 OR (r.value#>>'{}')::numeric > 1000000 THEN
            RETURN false;
        END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN OTHERS THEN
    RETURN false;
END;
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_take_checkpoint_shape_j5c') THEN
        -- NOT VALID, then VALIDATE: the new column is NULL on every existing row, and validating separately takes a lock
        -- that lets writes continue, so adding the shape check never blocks recording on the sessions table.
        ALTER TABLE public.sessions ADD CONSTRAINT sessions_take_checkpoint_shape_j5c
            CHECK (take_checkpoint IS NULL OR public._ss_take_checkpoint_ok_j5c(take_checkpoint)) NOT VALID;
    END IF;
    -- Interrupted numbers: the same numbers-only shape, and only on a take that was never saved: one still open (its own
    -- page may yet save it, and its exact save replaces them) or one ended as interrupted. Never on a completed take, a
    -- legacy row with no status (read as completed), or one ended without the label: a NULL status or reason fails the
    -- check rather than passing it.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_interrupted_metrics_j5c') THEN
        ALTER TABLE public.sessions ADD CONSTRAINT sessions_interrupted_metrics_j5c
            CHECK (interrupted_metrics IS NULL
                   OR (COALESCE(status = 'active' OR (status = 'failed' AND status_reason = 'tab_closed_saved_from_checkpoint'), false)
                       AND public._ss_take_checkpoint_ok_j5c(interrupted_metrics))) NOT VALID;
    END IF;
END;
$$;
ALTER TABLE public.sessions VALIDATE CONSTRAINT sessions_take_checkpoint_shape_j5c;
ALTER TABLE public.sessions VALIDATE CONSTRAINT sessions_interrupted_metrics_j5c;

-- The recording page's checkpoint. Only the take that holds the account's live lease measures: a lapsed, displaced,
-- released or ended take cannot write one (it may only END). Only with saving on. Never moves backwards; never touches
-- billing or expiry.
CREATE OR REPLACE FUNCTION public.checkpoint_session(p_session_id uuid, p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_row public.sessions%ROWTYPE;
    v_lease public.active_recording_lease%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'unauthenticated'); END IF;
    -- Generic refusal: the rejected value is never echoed.
    IF NOT public._ss_take_checkpoint_ok_j5c(p_checkpoint) THEN
        RETURN jsonb_build_object('success', false, 'error', 'invalid_checkpoint');
    END IF;
    SELECT * INTO v_row FROM public.sessions WHERE id = p_session_id AND user_id = v_uid FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'session_not_found'); END IF;
    IF v_row.status IS DISTINCT FROM 'active' THEN
        RETURN jsonb_build_object('success', false, 'error', 'session_not_active');
    END IF;
    IF v_row.lease_id IS NULL OR v_row.recording_fenced_at IS NOT NULL OR v_row.lease_released_at IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'not_recording');
    END IF;
    -- The same liveness rule every lease reader uses (#1476): the holder's last beat within 15 s.
    SELECT * INTO v_lease FROM public.active_recording_lease WHERE user_id = v_uid;
    IF NOT FOUND OR v_lease.lease_id IS DISTINCT FROM v_row.lease_id
       OR v_lease.heartbeat_at < now() - interval '15 seconds' THEN
        RETURN jsonb_build_object('success', false, 'error', 'lease_not_live');
    END IF;
    -- PERMISSION (#1835): numbers are kept for recovery only while the person has saving on. Without it nothing is
    -- written, and a checkpoint kept while it was on is dropped now.
    IF NOT EXISTS (SELECT 1 FROM public.practice_privacy_choices c
                   WHERE c.user_id = v_uid AND c.transcript_save AND c.consent_version = 1) THEN
        IF v_row.take_checkpoint IS NOT NULL THEN
            UPDATE public.sessions SET take_checkpoint = NULL, take_checkpoint_instance = NULL, updated_at = now()
            WHERE id = p_session_id AND user_id = v_uid;
        END IF;
        RETURN jsonb_build_object('success', false, 'error', 'saving_not_opted_in');
    END IF;
    IF v_row.take_checkpoint IS NOT NULL
       AND (p_checkpoint->>'duration_seconds')::int < (v_row.take_checkpoint->>'duration_seconds')::int THEN
        RETURN jsonb_build_object('success', true, 'kept', 'newer');
    END IF;
    -- A take recorded on again (its page back online) is no longer interrupted: any earlier recovery gives way to it.
    UPDATE public.sessions
    SET take_checkpoint = p_checkpoint, take_checkpoint_instance = public._ss_app_instance_request_id(),
        interrupted_metrics = NULL, updated_at = now()
    WHERE id = p_session_id AND user_id = v_uid;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- How long a left take's checkpoint is kept: one hour after the take's server expiry, the later of its expires_at (5
-- minutes after its last billed beat) and 5 minutes after its own lease's last beat. A take still beating its lease is
-- therefore never past its keep. The one place the bound is set (settle reads its server expiry as this minus the hour).
CREATE OR REPLACE FUNCTION public._ss_take_checkpoint_kept_until_j5c(
    p_expires_at timestamptz, p_lease_beat timestamptz, p_updated_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT COALESCE(GREATEST(p_expires_at, p_lease_beat + interval '5 minutes'), p_updated_at + interval '5 minutes')
           + interval '1 hour'
$$;

-- Recovers, once, each of the caller's takes that stopped recording without being saved, from its last checkpoint, as an
-- INTERRUPTED take: the checkpoint's numbers move into the take's own interrupted_metrics (never more than was billed),
-- and nothing else about the take changes. It is not ended, saved or charged: its status, lease, billing, save obligation
-- and every other column stay as they were, so its own page can still do whatever it could before (see THIS MIGRATION
-- NEVER ENDS, SAVES OR CHANGES A TAKE). p_except: takes this page saves itself (its own finalized recovery draft holds the
-- exact Stop save) and the take it is recording now. Only takes whose own page can no longer be recording them are
-- recovered (see AN OFFLINE TAB IS NEVER REPORTED SAVED). The same owner, one-instance and trial (#1900) rules as Stop's
-- save path (complete_session_v2) apply.
CREATE OR REPLACE FUNCTION public.settle_closed_tab_takes(p_except uuid[] DEFAULT '{}'::uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_tier text;
    v_lease public.active_recording_lease%ROWTYPE;
    v_found boolean;
    v_save_on boolean;
    v_enforced boolean := public._ss_app_instance_enforced();
    v_instance uuid := public._ss_app_instance_request_id();
    v_expiry timestamptz;
    r record;
    v_ckpt jsonb;
    v_duration int;
    v_saved jsonb := '[]'::jsonb;
    v_pending jsonb := '[]'::jsonb;
    v_unsaved jsonb := '[]'::jsonb;
BEGIN
    IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'unauthenticated'); END IF;
    -- complete_session_v2's lock order: the caller's profile first, then the session rows. Concurrent settles of one
    -- account queue here, so each left take is decided once.
    SELECT public.effective_subscription_tier(
        subscription_status, trial_expires_at, stripe_subscription_id, subscription_id, commercial_trial_granted_at
    ) INTO v_tier FROM public.user_profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
    -- ONE INSTANCE (ON): only the account's admitted instance decides; any other page could be the one still recording.
    IF v_enforced AND NOT public._ss_app_instance_holds(v_instance, true) THEN
        RETURN jsonb_build_object('success', false, 'error', 'app_instance_not_admitted');
    END IF;
    SELECT * INTO v_lease FROM public.active_recording_lease WHERE user_id = v_uid;
    v_found := FOUND;
    -- PERMISSION (#1835), read now: saving may have been turned off since the take's last checkpoint.
    v_save_on := EXISTS (SELECT 1 FROM public.practice_privacy_choices c
                         WHERE c.user_id = v_uid AND c.transcript_save AND c.consent_version = 1);

    FOR r IN
        SELECT s.id, s.lease_id, s.duration, s.take_checkpoint, s.recording_fenced_reason, s.take_checkpoint_instance,
               s.expires_at, s.updated_at
        FROM public.sessions AS s
        WHERE s.user_id = v_uid AND s.status = 'active' AND s.lease_id IS NOT NULL
          AND s.lease_released_at IS NULL
          AND (s.recording_fenced_at IS NULL OR s.recording_fenced_reason = 'displaced')
          -- Recovered already (its checkpoint moved into its interrupted numbers): never again, unless it records again.
          AND NOT (s.interrupted_metrics IS NOT NULL AND s.take_checkpoint IS NULL)
          AND NOT (s.id = ANY (COALESCE(p_except, '{}'::uuid[])))
        ORDER BY s.created_at, s.id
        FOR UPDATE OF s
    LOOP
        -- Still recording somewhere: its own lease is live. Never ended early; the caller may ask again once it lapses.
        IF r.recording_fenced_reason IS NULL AND v_found AND v_lease.lease_id = r.lease_id
           AND v_lease.heartbeat_at >= now() - interval '15 seconds' THEN
            v_pending := v_pending || jsonb_build_object('session_id', r.id, 'retry_after_ms',
                GREATEST(0, ceil(extract(epoch FROM (v_lease.heartbeat_at + interval '15 seconds' - now())) * 1000))::int + 250,
                'reason', 'recording');
            CONTINUE;
        END IF;
        -- Its own page may still be recording it (offline, not closed): never recovered here, so never reported saved
        -- while that page may still save it itself. ON: the caller's own take. OFF: until its server expiry, the point the
        -- next Start already ends it. Reported with when that is.
        v_expiry := public._ss_take_checkpoint_kept_until_j5c(r.expires_at,
            CASE WHEN v_found AND v_lease.lease_id = r.lease_id THEN v_lease.heartbeat_at END, r.updated_at) - interval '1 hour';
        IF (v_enforced AND v_instance IS NOT NULL AND r.take_checkpoint_instance = v_instance)
           OR (NOT v_enforced AND v_expiry > now()) THEN
            -- PERMISSION (#1835): with saving off nothing is kept, even for a take its own page may still save (that
            -- page's next checkpoint is refused the same way). Only the checkpoint goes.
            IF NOT v_save_on AND r.take_checkpoint IS NOT NULL THEN
                BEGIN
                    UPDATE public.sessions SET take_checkpoint = NULL, take_checkpoint_instance = NULL
                    WHERE id = r.id AND user_id = v_uid;
                EXCEPTION WHEN OTHERS THEN
                    NULL; -- refused for now (another writer's rule): the next settle, its end or its keep drops it
                END;
            END IF;
            v_pending := v_pending || jsonb_build_object('session_id', r.id, 'reason', 'may_resume', 'retry_after_ms',
                GREATEST(0, ceil(extract(epoch FROM (v_expiry - now())) * 1000))::bigint + 250);
            CONTINUE;
        END IF;
        IF r.take_checkpoint IS NULL THEN
            v_unsaved := v_unsaved || jsonb_build_object('session_id', r.id, 'reason', 'no_checkpoint');
            CONTINUE;
        END IF;
        IF NOT v_save_on THEN
            -- Saving is off: nothing is recovered, and the kept numbers go now. The take itself is left as it was.
            BEGIN
                UPDATE public.sessions SET take_checkpoint = NULL, take_checkpoint_instance = NULL
                WHERE id = r.id AND user_id = v_uid;
            EXCEPTION WHEN OTHERS THEN
                NULL; -- refused for now (another writer's rule): the next settle, its end or its keep drops it
            END;
            v_unsaved := v_unsaved || jsonb_build_object('session_id', r.id, 'reason', 'saving_not_opted_in');
            CONTINUE;
        END IF;
        v_ckpt := r.take_checkpoint;
        -- Never more than the take was billed for, and nothing is billed here.
        v_duration := LEAST((v_ckpt->>'duration_seconds')::int, COALESCE(r.duration, 0));
        IF v_duration < 5 THEN
            -- Billed below the 5 s minimum (its billing heartbeat never landed): not recovered, and left as it was.
            v_unsaved := v_unsaved || jsonb_build_object('session_id', r.id, 'reason', 'not_billed');
            CONTINUE;
        END IF;
        -- #1900 (J1.e), as Stop's save applies it: a take admitted while the trial was live may be kept after it expires.
        IF COALESCE(v_tier, 'free') <> 'pro' AND NOT public._ss_take_admitted_in_trial_1900(v_uid, r.id) THEN
            v_unsaved := v_unsaved || jsonb_build_object('session_id', r.id, 'reason', 'trial_expired');
            CONTINUE;
        END IF;
        BEGIN
            -- The numbers move into the take's own interrupted_metrics; nothing any other reader counts changes.
            UPDATE public.sessions
            SET interrupted_metrics = jsonb_set(v_ckpt, '{duration_seconds}', to_jsonb(v_duration)),
                take_checkpoint = NULL, take_checkpoint_instance = NULL
            WHERE id = r.id AND user_id = v_uid AND status = 'active';
            v_saved := v_saved || jsonb_build_object('session_id', r.id, 'duration_seconds', v_duration);
        EXCEPTION WHEN OTHERS THEN
            -- One take's refusal never blocks the others; nothing of this take was written.
            v_unsaved := v_unsaved || jsonb_build_object('session_id', r.id, 'reason', 'save_refused');
        END;
    END LOOP;
    RETURN jsonb_build_object('success', true, 'saved', v_saved, 'pending', v_pending, 'unsaved', v_unsaved);
END;
$$;

-- CLEANUP, and the take's own end. A checkpoint lives only while its take is open: whatever write ends the take (its own
-- save or discard, the next Start's expiry sweep, any privileged writer) leaves none behind. The end is never this
-- migration's; this only keeps the recovery consistent with it:
--   * an end that carries its own outcome (Stop's save, a Retry Save or its replay, a discard): that exact outcome
--     replaces any recovery, so the interrupted numbers go too. A recovered take saved late is saved once, exactly.
--   * an END BY EXPIRY (failed, no reason of its own: the next Start's sweep, #1360, or another privileged end): a take
--     recovered earlier stays interrupted (its reason is set); one not recovered yet, past its server expiry, is saved
--     from its checkpoint as interrupted exactly as settle would (saving on, never more than was billed, never below the
--     5 s minimum). Otherwise its numbers are dropped. Nothing is billed.
CREATE OR REPLACE FUNCTION public._ss_take_checkpoint_ends_with_take_j5c()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_duration int;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = 'active' THEN
        IF NEW.status = 'failed' AND NEW.status_reason IS NULL THEN
            IF NEW.interrupted_metrics IS NOT NULL THEN
                NEW.status_reason := 'tab_closed_saved_from_checkpoint';
            ELSIF OLD.expires_at IS NOT NULL AND OLD.expires_at <= now()
               AND public._ss_take_checkpoint_ok_j5c(NEW.take_checkpoint)
               AND EXISTS (SELECT 1 FROM public.practice_privacy_choices c
                           WHERE c.user_id = NEW.user_id AND c.transcript_save AND c.consent_version = 1) THEN
                v_duration := LEAST((NEW.take_checkpoint->>'duration_seconds')::int, COALESCE(NEW.duration, 0));
                IF v_duration >= 5 THEN
                    NEW.status_reason := 'tab_closed_saved_from_checkpoint';
                    NEW.interrupted_metrics := jsonb_set(NEW.take_checkpoint, '{duration_seconds}', to_jsonb(v_duration));
                END IF;
            END IF;
        ELSIF NEW.status_reason IS DISTINCT FROM 'tab_closed_saved_from_checkpoint' THEN
            -- Its own exact outcome: the recovery gives way.
            NEW.interrupted_metrics := NULL;
        END IF;
    END IF;
    NEW.take_checkpoint := NULL;
    NEW.take_checkpoint_instance := NULL;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS zz_take_checkpoint_ends_with_take_j5c ON public.sessions;
CREATE TRIGGER zz_take_checkpoint_ends_with_take_j5c
    BEFORE INSERT OR UPDATE ON public.sessions
    FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM 'active'
                       AND (NEW.take_checkpoint IS NOT NULL OR NEW.interrupted_metrics IS NOT NULL))
    EXECUTE FUNCTION public._ss_take_checkpoint_ends_with_take_j5c();

-- DISPLACED. Main's own act (the next Start took over the take's lapsed lease, #1476) fences the take: from then on it may
-- only END (be saved or discarded by its own page, or swept at expiry), and every other write to it is refused
-- (_ss_fence_session_writes_1476), so neither settle nor the expiry job could touch its checkpoint again. The checkpoint
-- is therefore settled in that same write: recovered into the take's interrupted numbers exactly as settle would (saving
-- on, never more than was billed, never below the 5 s minimum, #1900), and otherwise dropped. Nothing else changes: its
-- own page may still save or discard it, and that exact outcome replaces the recovery.
CREATE OR REPLACE FUNCTION public._ss_take_checkpoint_on_displacement_j5c()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_duration int;
    v_tier text;
BEGIN
    IF NEW.status = 'active' AND public._ss_take_checkpoint_ok_j5c(NEW.take_checkpoint)
       AND EXISTS (SELECT 1 FROM public.practice_privacy_choices c
                   WHERE c.user_id = NEW.user_id AND c.transcript_save AND c.consent_version = 1) THEN
        v_duration := LEAST((NEW.take_checkpoint->>'duration_seconds')::int, COALESCE(NEW.duration, 0));
        SELECT public.effective_subscription_tier(
            subscription_status, trial_expires_at, stripe_subscription_id, subscription_id, commercial_trial_granted_at
        ) INTO v_tier FROM public.user_profiles WHERE id = NEW.user_id;
        IF v_duration >= 5
           AND (COALESCE(v_tier, 'free') = 'pro' OR public._ss_take_admitted_in_trial_1900(NEW.user_id, NEW.id)) THEN
            NEW.interrupted_metrics := jsonb_set(NEW.take_checkpoint, '{duration_seconds}', to_jsonb(v_duration));
        END IF;
    END IF;
    NEW.take_checkpoint := NULL;
    NEW.take_checkpoint_instance := NULL;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS zz_take_checkpoint_on_displacement_j5c ON public.sessions;
CREATE TRIGGER zz_take_checkpoint_on_displacement_j5c
    BEFORE UPDATE OF recording_fenced_at ON public.sessions
    FOR EACH ROW WHEN (OLD.recording_fenced_at IS NULL AND NEW.recording_fenced_at IS NOT NULL
                       AND NEW.take_checkpoint IS NOT NULL)
    EXECUTE FUNCTION public._ss_take_checkpoint_on_displacement_j5c();

-- PERMISSION and CLEANUP at the door: a new row never carries either column. Clients may INSERT sessions rows directly
-- (table grant), so without this a row could arrive with numbers kept without saving on, or with interrupted numbers.
CREATE OR REPLACE FUNCTION public._ss_take_checkpoint_not_inserted_j5c()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RAISE EXCEPTION 'J5.c: a take checkpoint or interrupted numbers are written only by checkpoint_session and settle_closed_tab_takes'
        USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS take_checkpoint_not_inserted_j5c ON public.sessions;
CREATE TRIGGER take_checkpoint_not_inserted_j5c
    BEFORE INSERT ON public.sessions
    FOR EACH ROW WHEN (NEW.take_checkpoint IS NOT NULL OR NEW.interrupted_metrics IS NOT NULL
                       OR NEW.take_checkpoint_instance IS NOT NULL)
    EXECUTE FUNCTION public._ss_take_checkpoint_not_inserted_j5c();

-- EXPIRY, WITHOUT THE PERSON COMING BACK. Deletes every take checkpoint whose keep has passed, for every account, whether
-- or not anyone signs in. It deletes the checkpoint and nothing else: it never ends, saves or changes a take. A take its
-- page stopped (J4.a: its Retry Save; J4.b: that save's replay), one whose Stop never landed (neither its release nor its
-- save: an ambiguous Stop) and one its page abandoned all keep exactly the save eligibility they have today; an abandoned
-- take that was never recovered is then left with no numbers anywhere, as main leaves it. No caller-supplied clock or
-- account; never a checkpoint inside its keep, so never a live lease's. A row another writer holds is never waited for:
-- it is left to the next run. Returns how many checkpoints it deleted.
CREATE OR REPLACE FUNCTION public.expire_take_checkpoints_j5c()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    r record;
    v_deleted integer := 0;
BEGIN
    FOR r IN
        SELECT s.id
        FROM public.sessions AS s
        LEFT JOIN public.active_recording_lease AS l ON l.user_id = s.user_id AND l.lease_id = s.lease_id
        WHERE s.status = 'active' AND s.take_checkpoint IS NOT NULL
          AND public._ss_take_checkpoint_kept_until_j5c(s.expires_at, l.heartbeat_at, s.updated_at) <= now()
        ORDER BY s.user_id, s.created_at, s.id
    LOOP
        BEGIN
            -- Rechecked on the locked row: a checkpoint or a beat since the scan wins.
            UPDATE public.sessions AS s SET take_checkpoint = NULL, take_checkpoint_instance = NULL
            WHERE s.id = (SELECT x.id FROM public.sessions AS x WHERE x.id = r.id FOR UPDATE SKIP LOCKED)
              AND s.status = 'active' AND s.take_checkpoint IS NOT NULL
              AND public._ss_take_checkpoint_kept_until_j5c(s.expires_at,
                    (SELECT l.heartbeat_at FROM public.active_recording_lease AS l
                     WHERE l.user_id = s.user_id AND l.lease_id = s.lease_id), s.updated_at) <= now();
            IF FOUND THEN v_deleted := v_deleted + 1; END IF;
        EXCEPTION WHEN OTHERS THEN
            -- One row's refusal never blocks the others; it is retried next run. No identifier is logged.
            RAISE WARNING 'J5.c: a take checkpoint past its keep could not be deleted this run';
        END;
    END LOOP;
    RETURN v_deleted;
END;
$$;

-- _ss_take_checkpoint_ok_j5c reads no data. The CHECK above evaluates it as the writing role on every insert or update
-- of a sessions row, so every role that writes sessions keeps EXECUTE (the owner always has it); nobody else does.
-- Every REVOKE names service_role too: Supabase's default privileges grant EXECUTE on a new public function to anon,
-- authenticated and service_role, and the two client RPCs act only for the signed-in caller.
REVOKE ALL ON FUNCTION public._ss_take_checkpoint_ok_j5c(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._ss_take_checkpoint_ok_j5c(jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.checkpoint_session(uuid, jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.settle_closed_tab_takes(uuid[]) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public._ss_take_checkpoint_ends_with_take_j5c() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._ss_take_checkpoint_on_displacement_j5c() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._ss_take_checkpoint_not_inserted_j5c() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._ss_take_checkpoint_kept_until_j5c(timestamptz, timestamptz, timestamptz)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.expire_take_checkpoints_j5c() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkpoint_session(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.settle_closed_tab_takes(uuid[]) TO authenticated;

-- Supabase Cron is installed separately by the operator if absent. Register the fixed, owner-only job when available;
-- activation requires scheduler readback (exactly this one job, this schedule and command). Replay systems without the
-- optional extension exercise the exact SQL expiry directly.
DO $schedule$
BEGIN
    IF pg_catalog.to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
        PERFORM cron.schedule('j5c-take-checkpoint-expiry-v1', '*/5 * * * *',
                              'SELECT public.expire_take_checkpoints_j5c()');
    END IF;
END;
$schedule$;
