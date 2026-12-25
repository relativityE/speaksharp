-- Focus Points: a reopened take keeps the results shown after Stop.
--
-- The saved rows held each point's verdict but not what decided it, so every reopened take had to say its meaning was unverified,
-- even when the on-device meaning model had judged every point. This adds ONE optional, content-free field beside the existing
-- verdict: which check decided this point. The verdict enum, its derivation, coverage, every existing reader (coaching, analytics,
-- cleanup, retention), row security, grants and every old row are unchanged.
--
-- `decided_by` is NULL unless the client states it. NULL means "not known": rows saved before this change, older clients and points
-- that were never judged stay NULL, and nothing is filled in afterwards. Allowed values: 'nli' (a completed on-device meaning check)
-- and 'keyword'. Only 'nli' may be shown as checked by meaning. Nothing the user said is stored here.
-- Forward only. An older app keeps working with this in place, and a newer app keeps working without it.
BEGIN;
-- Adding the checked column locks the table: give up quickly instead of queueing saves behind it. Nothing is applied on a timeout.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.objective_finalize_evidence_v1__unguarded(uuid,jsonb)')
      AND prosecdef AND md5(prosrc) = 'd60bc56ba4d566c797bba5e4310a52ed') THEN
    RAISE EXCEPTION 'exact Focus Points finalize predecessor required';
  END IF;
END $$;

ALTER TABLE public.objective_evidence
  ADD COLUMN decided_by text
  CONSTRAINT objective_evidence_decided_by_closed CHECK (decided_by IS NULL OR (decided_by IN ('nli', 'keyword') AND verdict <> 'unavailable'));

-- The guarded wrapper (objective_finalize_evidence_v1 → require_product_access) is untouched; only the unguarded body
-- it calls is replaced, with the same signature, owner, SECURITY DEFINER, search_path and (empty) ACL.
CREATE OR REPLACE FUNCTION public.objective_finalize_evidence_v1__unguarded(
    p_session_id uuid, p_signals jsonb
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_session public.objective_session%ROWTYPE;
    v_approved text := public.objective_approved_predicate_version();
    v_predicate text;
    v_count integer;
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'auth required' USING errcode = '28000'; END IF;
    IF NOT public.has_objective_capability() THEN
        RAISE EXCEPTION 'objective capability required (server-derived; client/PostHog cannot grant)' USING errcode = '42501';
    END IF;
    SELECT * INTO v_session FROM public.objective_session WHERE id = p_session_id AND user_id = v_uid;
    IF NOT FOUND THEN RAISE EXCEPTION 'session not found for owner' USING errcode = '42501'; END IF;
    v_predicate := v_session.detector_version;

    -- ATOMIC payload validation FIRST, before any write (unchanged): every detected offset inside [0, duration].
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_signals, '[]'::jsonb)) s
        WHERE (s->>'detected_at_seconds') IS NOT NULL
          AND ((s->>'detected_at_seconds')::int < 0
               OR (s->>'detected_at_seconds')::int > v_session.actual_duration_seconds)
    ) THEN
        RAISE EXCEPTION 'malformed detector payload: a detected offset is outside the recording window [0, %]',
            v_session.actual_duration_seconds USING errcode = '22023';
    END IF;
    -- Coverage (unchanged), when present, must be one of the closed values, and only with a detection offset. A malformed
    -- value rejects the whole finalize (no partial write), like an out-of-range offset.
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_signals, '[]'::jsonb)) s
        WHERE s ? 'coverage' AND s->'coverage' <> 'null'::jsonb
          AND (jsonb_typeof(s->'coverage') <> 'string'
               OR (s->>'coverage') NOT IN ('covered', 'partial')
               OR (s->>'detected_at_seconds') IS NULL)
    ) THEN
        RAISE EXCEPTION 'malformed detector payload: coverage must be covered or partial, and only with a detection'
            USING errcode = '22023';
    END IF;

    -- NEW: decided_by, when present, must be one of the closed values. A malformed value rejects the whole finalize the same way.
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_signals, '[]'::jsonb)) s
        WHERE s ? 'decided_by' AND s->'decided_by' <> 'null'::jsonb
          AND (jsonb_typeof(s->'decided_by') <> 'string' OR (s->>'decided_by') NOT IN ('nli', 'keyword'))
    ) THEN
        RAISE EXCEPTION 'malformed detector payload: decided_by must be nli or keyword' USING errcode = '22023';
    END IF;

    UPDATE public.objective_session SET finalized_at = now()
        WHERE id = p_session_id AND finalized_at IS NULL;
    IF FOUND THEN
        INSERT INTO public.objective_evidence (session_id, user_id, brief_point_id, verdict, predicate_version, detected_at_seconds, coverage, decided_by)
        SELECT
            p_session_id, v_uid, bp.id,
            CASE
                WHEN sig.detected_at_seconds IS NOT NULL THEN 'detected'::public.objective_evidence_verdict
                WHEN v_predicate = v_approved THEN 'not_detected'::public.objective_evidence_verdict
                ELSE 'unavailable'::public.objective_evidence_verdict
            END,
            v_predicate,
            sig.detected_at_seconds,
            CASE WHEN sig.detected_at_seconds IS NOT NULL THEN sig.coverage END,
            -- Who decided a point that was judged. An unavailable point was not, so it never carries one.
            CASE WHEN sig.detected_at_seconds IS NOT NULL OR v_predicate = v_approved THEN sig.decided_by END
        FROM public.objective_brief_point bp
        LEFT JOIN LATERAL (
            SELECT (s->>'detected_at_seconds')::int AS detected_at_seconds,
                   NULLIF(s->>'coverage', '') AS coverage,
                   s->>'decided_by' AS decided_by
            FROM jsonb_array_elements(COALESCE(p_signals, '[]'::jsonb)) WITH ORDINALITY AS sent(s, position)
            WHERE (s->>'brief_point_id')::uuid = bp.id
            -- The first detection, as before; with none, the first signal, so a missed point keeps who judged it.
            ORDER BY (s->>'detected_at_seconds') IS NULL, position
            LIMIT 1
        ) sig ON true
        WHERE bp.brief_id = v_session.brief_id;
    END IF;

    SELECT count(*) INTO v_count FROM public.objective_evidence WHERE session_id = p_session_id;
    RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION public.objective_finalize_evidence_v1__unguarded(p_session_id uuid, p_signals jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
