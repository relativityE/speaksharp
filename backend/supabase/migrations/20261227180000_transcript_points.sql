-- Open Mic: the transcript part of a session's score (up to 20 of 100 points, PO 2026-12-27).
--
-- AI coaching already reads the transcript when the person allowed it. The same request now also answers three closed questions:
-- was there a main idea, was it supported, did the talk have an ending. This keeps those three answers beside the session's other
-- content-free measurements, so the score reads the same whenever the session is opened. The points are worked out in the app.
--
-- What is stored: a format version and three words, each clear | partly | missing. Never anything the person said, the coaching text,
-- a free-form reason or a number chosen by the model.
-- Retention: like pace, pauses and filler counts, it stays when the transcript and its coaching expire. It goes with the session.
-- Privacy choices: nothing is saved unless transcript saving and AI coaching are both on, at the exact choice the request ran under.
-- Turning coaching off later stops new answers; it does not rewrite past scores, exactly as it leaves past coaching in place.
-- Old rows stay NULL ("not scored", a score out of 80) and are never filled in afterwards. Saved once per session, never replaced.
-- Forward only. An older app or coaching function keeps working with this in place. The app that shows these points reads this column,
-- so it does NOT work without it: apply this and read it back first, then the coaching function, then the app.
BEGIN;
-- Adding the column locks the table: give up quickly instead of queueing saves behind it. Nothing is applied on a timeout.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.sessions ADD COLUMN transcript_points jsonb;
COMMENT ON COLUMN public.sessions.transcript_points IS
  'Open Mic transcript score: format version + three closed levels (clear|partly|missing). Content-free; NULL = not scored. Written once, only by save_transcript_points_v1.';

-- SECURITY INVOKER: current_user is the role performing the write. Inside save_transcript_points_v1 that is its owner; any direct
-- API write is refused, also with the service key. Messages are generic: a CHECK would echo the refused row.
CREATE FUNCTION public.guard_transcript_points_write_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'sessions.transcript_points is written only by its save function' USING ERRCODE = '42501';
  END IF;
  -- COALESCE: a JSON null or an absent level makes the comparison NULL, which must refuse, not pass.
  IF NOT COALESCE(
    jsonb_typeof(NEW.transcript_points) = 'object'
    AND NEW.transcript_points->>'version' = 'transcript_points_v1'
    AND NEW.transcript_points->>'main_idea' IN ('clear', 'partly', 'missing')
    AND NEW.transcript_points->>'support' IN ('clear', 'partly', 'missing')
    AND NEW.transcript_points->>'ending' IN ('clear', 'partly', 'missing')
    AND (NEW.transcript_points - ARRAY['version', 'main_idea', 'support', 'ending']) = '{}'::jsonb
    AND NEW.product = 'open_mic', false) THEN
    RAISE EXCEPTION 'invalid transcript points' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.transcript_points IS NOT NULL THEN
    RAISE EXCEPTION 'transcript points are saved once' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_transcript_points_write_v1() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER a_guard_transcript_points_insert BEFORE INSERT ON public.sessions
  FOR EACH ROW WHEN (NEW.transcript_points IS NOT NULL)
  EXECUTE FUNCTION public.guard_transcript_points_write_v1();
CREATE TRIGGER a_guard_transcript_points_update BEFORE UPDATE OF transcript_points ON public.sessions
  FOR EACH ROW WHEN (NEW.transcript_points IS DISTINCT FROM OLD.transcript_points)
  EXECUTE FUNCTION public.guard_transcript_points_write_v1();

-- true: saved. false: not this person's Open Mic session, its transcript is gone, the privacy choice changed, it already has points, or
-- the coaching saved on it is not the coaching these answers came with. Locks in the coaching save's order: profile, choice, session.
CREATE FUNCTION public.save_transcript_points_v1(
  p_session_id uuid, p_user_id uuid, p_choice_revision integer, p_suggestions jsonb, p_points jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_allowed boolean;
BEGIN
  IF p_points IS NULL OR p_suggestions IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM public.user_profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT transcript_save AND ai_coaching AND consent_version = 1 AND choice_revision = p_choice_revision
    INTO v_allowed FROM public.practice_privacy_choices WHERE user_id = p_user_id FOR SHARE;
  IF v_allowed IS DISTINCT FROM true THEN RETURN false; END IF;
  UPDATE public.sessions SET transcript_points = p_points
   WHERE id = p_session_id AND user_id = p_user_id AND product = 'open_mic'
     AND transcript_state = 'available' AND ai_suggestions = p_suggestions AND transcript_points IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.save_transcript_points_v1(uuid, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_transcript_points_v1(uuid, uuid, integer, jsonb, jsonb) TO service_role;

COMMIT;
