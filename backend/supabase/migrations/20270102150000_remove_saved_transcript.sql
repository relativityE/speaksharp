-- Acceptance criterion 20: a person can remove the saved transcript of ONE session, without closing the account.
--
-- It ends in the state replacement already produces (transcript_state = 'expired'), through the same one-use grant and the
-- same content-free evidence, so every existing rule holds: the text can never come back, a late AI reply is refused
-- (aa_retention_expired_derived_guard), and the existing triggers clear the AI review and the practised tip made from it.
-- What was measured stays: length, words, pace, pauses, filler counts, the score's transcript rating and Focus Points verdicts.
--
-- No table, column, policy, trigger or existing function changes. A lapsed member may still remove their own text.
BEGIN;
CREATE FUNCTION public.remove_saved_transcript_v1(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.sessions%ROWTYPE;
  v_recovery text;
  v_text text;
  v_evidence public.session_progress_content_evidence%ROWTYPE;
  v_nonblank boolean;
  v_errors integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;
  IF p_session_id IS NULL THEN RAISE EXCEPTION 'session_required' USING ERRCODE = '22004'; END IF;
  -- The same account lock every save, replacement and coaching write takes, before any session row.
  PERFORM 1 FROM public.user_profiles WHERE id = v_uid FOR UPDATE;
  SELECT * INTO v_row FROM public.sessions WHERE id = p_session_id AND user_id = v_uid FOR UPDATE;
  -- Another person's session and one that does not exist give the same answer.
  IF NOT FOUND THEN RAISE EXCEPTION 'session not found for this user' USING ERRCODE = '42501'; END IF;
  IF v_row.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'session_not_saved' USING ERRCODE = '55000';
  END IF;
  SELECT transcript INTO v_recovery FROM public.transcript_retention_tombstones
    WHERE session_id = p_session_id AND user_id = v_uid FOR UPDATE;
  v_text := coalesce(v_row.transcript, v_recovery);
  -- The short-lived check copy of the AI review is derived text too.
  DELETE FROM public.coaching_review_evidence WHERE session_id = p_session_id AND user_id = v_uid;
  -- Safe to repeat: with no text left there is nothing to remove.
  IF v_text IS NULL THEN RETURN jsonb_build_object('session_id', p_session_id, 'removed', false); END IF;
  IF NOT public.retention_content_free_compatible() THEN
    RAISE EXCEPTION 'retention_snapshot_incompatible' USING ERRCODE = '55000';
  END IF;

  v_nonblank := length(btrim(v_text)) > 0;
  SELECT count(*)::integer INTO v_errors FROM regexp_matches(v_text,
    '\[(inaudible|blank_audio|music|applause|laughter|noise|mumbles)\]', 'gi');
  -- replacement_session_id = the session itself: removed by its owner, not replaced by a newer take.
  INSERT INTO public.session_progress_content_evidence
    (session_id,user_id,replacement_session_id,format_version,formula_version,marker_pattern_version,
     cohort_digest,has_nonblank,error_marker_count)
    VALUES(p_session_id,v_uid,p_session_id,1,'clarity_v1','error_tags_v1',
      public._ss_retention_content_cohort(v_row),v_nonblank,v_errors)
    ON CONFLICT(session_id) DO NOTHING;
  SELECT * INTO STRICT v_evidence FROM public.session_progress_content_evidence WHERE session_id = p_session_id;
  INSERT INTO public.transcript_retention_expiry_grants(txid,session_id,capture_id)
    VALUES(pg_catalog.txid_current(),p_session_id,v_evidence.capture_id);
  UPDATE public.sessions SET transcript = NULL, transcript_state = 'expired'
    WHERE id = p_session_id AND user_id = v_uid;
  DELETE FROM public.transcript_retention_tombstones WHERE session_id = p_session_id AND user_id = v_uid;
  DELETE FROM public.transcript_retention_expiry_grants
    WHERE txid = pg_catalog.txid_current() AND session_id = p_session_id;
  -- Never report a removal that did not happen.
  IF EXISTS(SELECT 1 FROM public.sessions WHERE id = p_session_id
      AND (transcript IS NOT NULL OR transcript_state <> 'expired' OR ai_suggestions IS NOT NULL))
    OR EXISTS(SELECT 1 FROM public.transcript_retention_tombstones WHERE session_id = p_session_id) THEN
    RAISE EXCEPTION 'retention_plaintext_removal_incomplete' USING ERRCODE = '55000';
  END IF;
  RETURN jsonb_build_object('session_id', p_session_id, 'removed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.remove_saved_transcript_v1(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.remove_saved_transcript_v1(uuid) TO authenticated;
COMMIT;
