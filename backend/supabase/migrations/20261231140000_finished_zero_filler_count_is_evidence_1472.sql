-- #1472: a genuine zero-filler take takes part in Progress.
--
-- record_progress_evaluation refused every filler total of 0, because nothing saved said whether the zero was measured.
-- The row now says so: complete_session_v2 keeps sessions.filler_counts and, in sessions.pause_metrics, how the saved
-- text's fillers were found (fillerPass). A zero counts only with a number for every counted word AND the mark that both
-- filler steps finished on the saved text. Every other zero stays 'no_clarity_evidence': no mark, any other mark, an
-- empty or partial map, a malformed one, no words.
--
-- One function body is replaced. Nothing else changes: positive totals, legacy rows, cohorts, gates, grants, owner. No
-- table, column, policy or trigger. Existing evaluations are immutable, so only takes evaluated from now on are affected.
BEGIN;
CREATE OR REPLACE FUNCTION public.record_progress_evaluation(p_session_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid        uuid := auth.uid();
    v_formula    constant text := 'clarity_v1';
    v_min_secs   constant numeric := 30;    -- §4 STRUCTURAL eligibility gate (not product policy)
    v_min_words  constant integer := 75;    -- §4 STRUCTURAL eligibility gate (not product policy)
    s            public.sessions%ROWTYPE;
    v_content public.session_progress_content_evidence%ROWTYPE;
    v_has_transcript boolean;
    v_reasons    text[] := ARRAY[]::text[];
    v_eligible   boolean;
    v_words      integer;
    v_fillers    integer;
    v_errors     integer;                    -- DERIVED from the persisted transcript; never hardcoded
    v_has_filler_evidence boolean;           -- affirmative filler evidence (a positive valid count; NULL/malformed/zero does not)
    v_filler_total bigint;                   -- #1471: _ss_valid_filler_total(filler_counts); NULL = not measured / malformed
    v_legacy_total numeric;                  -- #1471 Codex P2: the legacy count BEFORE it is judged; numeric so a
                                             -- fractional or out-of-range value can be REJECTED rather than cast and lost
    v_wpm        double precision;
    v_has_clarity boolean;
    v_clarity    double precision;
    v_cohort     text;
    v_mode       text;                       -- #1265: 'objective' (Focus Points) or 'freeform' (Open Mic)
    v_baseline   uuid;
    v_previous   uuid;
    v_id         uuid;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
    END IF;

    IF NOT public.retention_content_free_compatible() THEN
        RAISE EXCEPTION 'retention_snapshot_incompatible' USING ERRCODE = '55000';
    END IF;
    PERFORM 1 FROM public.user_profiles WHERE id = v_uid FOR UPDATE;
    -- OWNERSHIP: the session must belong to the caller. This is the check an RLS WITH CHECK cannot make.
    SELECT * INTO s FROM public.sessions WHERE id = p_session_id AND user_id = v_uid FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'session not found for this user' USING ERRCODE = '42501';
    END IF;

    -- #1161 (P1): attribution must be TERMINAL before writing the IMMUTABLE evaluation. If neither an authority
    -- nor a definitive unattributed marker exists yet, attribution is still PENDING — DEFER (write nothing) so a
    -- later successful authority still yields the eligible row (ON CONFLICT DO NOTHING can't freeze a premature
    -- ineligible row). A definitive unattributed marker falls through and records exactly one terminal ineligible.
    IF NOT EXISTS (SELECT 1 FROM public.session_attribution_authority a
                   WHERE a.session_id = p_session_id AND a.user_id = v_uid)
       AND NOT EXISTS (SELECT 1 FROM public.session_attribution_unattributed u
                       WHERE u.session_id = p_session_id AND u.user_id = v_uid) THEN
        RETURN NULL;   -- attribution pending; a later call re-evaluates
    END IF;

    -- Existing terminal evaluations are immutable; no missing snapshot may rewrite their verdict.
    SELECT id INTO v_id FROM public.session_progress_evaluations
      WHERE session_id = p_session_id AND user_id = v_uid AND formula_version = v_formula;
    IF FOUND THEN RETURN v_id; END IF;
    -- Focus mode is not inferred from the absence of an asynchronously registered source.
    IF s.product = 'focus_points' AND NOT EXISTS(SELECT 1 FROM public.objective_source_recording
        WHERE session_id = p_session_id AND user_id = v_uid) THEN
      RETURN NULL;
    END IF;
    v_has_transcript := coalesce(s.transcript IS NOT NULL AND length(btrim(s.transcript)) > 0, false);
    IF s.transcript_state = 'expired' THEN
      SELECT * INTO v_content FROM public.session_progress_content_evidence
        WHERE session_id = p_session_id AND user_id = v_uid AND format_version = 1
          AND formula_version = v_formula AND marker_pattern_version = 'error_tags_v1'
          AND cohort_digest = public._ss_retention_content_cohort(s);
      IF NOT FOUND THEN RETURN NULL; END IF;
      v_has_transcript := v_content.has_nonblank;
    END IF;

    v_words := COALESCE(s.total_words, 0);
    v_wpm := s.wpm;

    -- #1471 FILLER EVIDENCE AUTHORITY (must never be imputed).
    -- Current saves persist filler evidence ONLY in sessions.filler_counts (#1306): a flat map of approved keys. The
    -- save writes {} both when the detector observed zero fillers and when it could not observe at all, so {} alone
    -- proves nothing. The legacy filler_words blob is stripped at the save boundary and stored as '{}' — which the old
    -- predicate evaluated to NULL (three-valued logic), so every current save wrote NULL into NOT NULL
    -- clarity_evidence_available and failed 23502.
    -- CURRENT EVIDENCE ALWAYS WINS: a non-null filler_counts is judged only by the shared validity helper
    -- _ss_valid_filler_total (NULL when malformed; {} -> 0; otherwise the sum). A POSITIVE total within the integer range
    -- is affirmative evidence; NULL, malformed and out-of-range totals are unobservable, and so is a ZERO without the
    -- saved proof that its count was finished (#1471 PM RETURN 5682372478, #1472). Only when filler_counts IS
    -- NULL (a pre-#1306 row) may evidence fall back to legacy filler_words, and only on an AFFIRMATIVE numeric count:
    -- an empty legacy object is never a clean zero.
    IF s.filler_counts IS NOT NULL THEN
        v_filler_total := public._ss_valid_filler_total(s.filler_counts);
        -- A ZERO is evidence only when the row itself shows the count was finished: every counted word carries its own
        -- number, and the saved text is the one both filler steps finished on (fillerPass 2, frontend FILLER_MARKS
        -- agreedAndSettled). The keys alone prove nothing: they are written for any saved text, including a live preview
        -- or a take whose filler step was skipped, failed or covered only part of it.
        v_has_filler_evidence := COALESCE(
            v_filler_total <= 2147483647
            AND (v_filler_total > 0
                 OR (v_filler_total = 0
                     AND s.filler_counts ?& ARRAY['um', 'uh', 'ah', 'you_know']
                     AND s.pause_metrics->'fillerPass' = '2'::jsonb)),
            false);
        v_fillers := CASE WHEN v_has_filler_evidence THEN v_filler_total::int END;
    ELSE
        /*
         * #1471 Codex P2 — THE LEGACY FALLBACK IS JUDGED BY THE SAME RULE AS THE CURRENT PATH.
         *
         * "A number" is not "affirmative evidence". The previous predicate accepted any JSON number, so a
         * legacy `total.count` of 0 was scored as a CLEAN ZERO — precisely the claim this migration exists
         * to refuse on the current path — and a negative, fractional or out-of-range value was accepted and
         * then cast with `::int`, where an oversized value RAISES and recreates the rpc_error Progress debt
         * that holds the next Start. One contract, both paths: POSITIVE, INTEGRAL, within the int range.
         *
         * The total is therefore computed FIRST, as `numeric` (arbitrary precision, so an oversized value
         * survives to be rejected instead of overflowing during the test), and the evidence decision is
         * derived from it. The per-word sum now also requires each `count` to be a number, so one malformed
         * entry can no longer break the cast for the whole row.
         */
        v_legacy_total := CASE
            WHEN s.filler_words IS NULL OR jsonb_typeof(s.filler_words) <> 'object' THEN NULL
            WHEN jsonb_typeof(s.filler_words->'total') = 'object'
                 AND (s.filler_words->'total' ? 'count')
                 AND jsonb_typeof(s.filler_words->'total'->'count') = 'number'
                THEN (s.filler_words->'total'->>'count')::numeric
            /*
             * PM RETURN on the P2 fix — A PARTIAL SUM IS NOT A MEASUREMENT.
             *
             * Filtering the malformed entries OUT and summing the rest looked like resilience and was
             * actually an undercount presented as trustworthy evidence: for
             * `{um:2, uh:1, like:"x"}` the true total is unknown — `like` could be 5 — so reporting 3
             * with `clarity_evidence_available = true` states a number nobody measured. That is the same
             * defect class this migration exists to refuse on the current path, and the one #1472 owns
             * for zeros: absence of a measurement must read as unobservable, never as a tidy figure.
             *
             * So ONE malformed sibling makes the whole legacy map unobservable. The per-word sum is used
             * only when every non-`total` entry is a well-formed numeric count. A map with no usable
             * entries at all sums to NULL, which is also unobservable — an empty legacy object is never a
             * clean zero.
             */
            ELSE (
                SELECT CASE
                    WHEN count(*) FILTER (WHERE NOT v.well_formed) > 0 THEN NULL
                    -- The cast is guarded PER ROW, not by the CASE above: SQL evaluates every aggregate
                    -- over the whole group before CASE chooses a branch, so an unguarded
                    -- SUM(...::numeric) still raises on the malformed sibling it was meant to skip.
                    ELSE SUM(CASE WHEN v.well_formed THEN (v.value->>'count')::numeric END)
                END
                FROM (
                    -- Codex P2 on 669477d9 — EACH SIBLING IS A COUNT, NOT MERELY A NUMBER. Judging only
                    -- "is a JSON number" let malformed siblings SUM to a clean integer: {um:2.5, uh:0.5}
                    -- and {um:5, uh:-2} both became 3 and passed the aggregate checks below. So every
                    -- sibling must itself be non-negative (a word counted zero times is legitimate),
                    -- integral and within the int range. CASE, not AND, orders the evaluation: the cast
                    -- runs only once the value is known to be a JSON number.
                    SELECT e.value,
                           CASE
                               WHEN jsonb_typeof(e.value) = 'object'
                                    AND (e.value ? 'count')
                                    AND jsonb_typeof(e.value->'count') = 'number'
                               THEN (e.value->>'count')::numeric >= 0
                                    AND (e.value->>'count')::numeric = trunc((e.value->>'count')::numeric)
                                    AND (e.value->>'count')::numeric <= 2147483647
                               ELSE false
                           END AS well_formed
                    FROM jsonb_each(s.filler_words) AS e(key, value)
                    WHERE e.key <> 'total'
                ) AS v
            )
        END;
        v_has_filler_evidence := COALESCE(
            v_legacy_total IS NOT NULL
            AND v_legacy_total > 0
            AND v_legacy_total = trunc(v_legacy_total)
            AND v_legacy_total <= 2147483647,
            false);
        v_fillers := CASE WHEN v_has_filler_evidence THEN v_legacy_total::int END;
    END IF;

    -- ERROR MARKERS: DERIVED server-side from the persisted transcript with the SAME pattern as the
    -- frontend ERROR_TAG_REGEX. This is a real clarity input; it is never hardcoded to zero.
    IF s.transcript_state = 'expired' THEN
        v_errors := v_content.error_marker_count;
    ELSE
    v_errors := (
        SELECT count(*)::int FROM regexp_matches(
            COALESCE(s.transcript, ''),
            '\[(inaudible|blank_audio|music|applause|laughter|noise|mumbles)\]',
            'gi') AS m
    );
    END IF;

    -- #1471: explicitly two-valued; no NOT NULL evidence column may ever receive NULL from this predicate.
    v_has_clarity := COALESCE(v_has_transcript
                     AND v_words > 0 AND v_wpm IS NOT NULL AND v_has_filler_evidence, false);

    -- §4 gates, evaluated SERVER-SIDE; deterministic reasons recorded for audit.
    IF s.status IS DISTINCT FROM 'completed'            THEN v_reasons := array_append(v_reasons, 'not_completed'); END IF;
    IF COALESCE(s.duration, 0) < v_min_secs             THEN v_reasons := array_append(v_reasons, 'too_short'); END IF;
    IF v_words < v_min_words                            THEN v_reasons := array_append(v_reasons, 'too_few_words'); END IF;
    IF NOT v_has_transcript
                                                        THEN v_reasons := array_append(v_reasons, 'no_transcript'); END IF;
    -- Missing filler evidence is a MISSING CLARITY INPUT (v_has_clarity depends on it), reported with the
    -- canonical §4 reason 'no_clarity_evidence' — never imputed to zero, and no separate reason token.
    IF NOT v_has_clarity                                THEN v_reasons := array_append(v_reasons, 'no_clarity_evidence'); END IF;
    -- #1161: eligibility gates on the server-RECORDED declaration verdict (version-locked, owner-scoped),
    -- NOT the client-writable sessions.attribution_status. Fail-closed: no attrib_v1 record => unverified.
    IF NOT EXISTS (SELECT 1 FROM public.session_attribution_authority a
        WHERE a.session_id = p_session_id AND a.user_id = v_uid AND a.authority_version = 'attrib_v1')
    THEN v_reasons := array_append(v_reasons, 'unverified_attribution'); END IF;
    -- Engine identity must be COMPLETE and non-blank (null OR empty/whitespace is incomplete); the
    -- canonical §4 reason for an unusable identity is 'engine_not_comparable'.
    IF s.engine IS NULL OR btrim(s.engine) = ''
       OR s.engine_version IS NULL OR btrim(s.engine_version) = ''
       OR s.model_name IS NULL OR btrim(s.model_name) = ''
                                                        THEN v_reasons := array_append(v_reasons, 'engine_not_comparable'); END IF;

    SELECT ARRAY(SELECT DISTINCT unnest(v_reasons) ORDER BY 1) INTO v_reasons;
    v_eligible := cardinality(v_reasons) = 0;

    IF v_eligible THEN
        -- Clear delivery, UNROUNDED, from persisted columns. Mirrors frontend computeClarityRaw();
        -- a SQL↔TS parity test asserts they agree.
        v_clarity := GREATEST(0, LEAST(100,
            100
            - ((v_fillers::double precision / v_words) * 100 * 1.5)
            - (v_errors * 3)
            - CASE
                WHEN v_wpm > 170 THEN LEAST(20, (v_wpm - 170) / 3)
                WHEN v_wpm > 0 AND v_wpm < 90 THEN LEAST(15, (90 - v_wpm) / 3)
                ELSE 0
              END
        ));
        -- #1265: PRACTICE MODE token. 'objective' iff this recording is server-registered as a Focus
        -- Points source (objective_source_recording); otherwise 'freeform' (Open Mic). Owner-scoped read.
        -- The caller awaits registration before evaluating a Focus Points session, so this read is
        -- authoritative; an unregistered session is genuinely freeform.
        v_mode := CASE WHEN EXISTS (
            SELECT 1 FROM public.objective_source_recording o
            WHERE o.session_id = p_session_id AND o.user_id = v_uid
        ) THEN 'objective' ELSE 'freeform' END;
        v_cohort := concat_ws('|', s.engine, s.engine_version, s.model_name, v_formula, v_mode);

        -- Baseline / previous chosen by PERSISTED created_at within the CALLER'S OWN cohort. Cannot
        -- reference another user's session (user_id = v_uid) and cannot be caller-ordered. The moded
        -- cohort_key now also confines the selection to the SAME practice mode.
        SELECT e.session_id INTO v_baseline
        FROM public.session_progress_evaluations e
        JOIN public.sessions cs ON cs.id = e.session_id
        WHERE e.user_id = v_uid AND e.eligible AND e.cohort_key = v_cohort
          AND (cs.created_at, e.session_id) < (s.created_at, p_session_id)
        ORDER BY cs.created_at ASC, e.session_id ASC
        LIMIT 1;

        SELECT e.session_id INTO v_previous
        FROM public.session_progress_evaluations e
        JOIN public.sessions cs ON cs.id = e.session_id
        WHERE e.user_id = v_uid AND e.eligible AND e.cohort_key = v_cohort
          AND (cs.created_at, e.session_id) < (s.created_at, p_session_id)
        ORDER BY cs.created_at DESC, e.session_id DESC
        LIMIT 1;
    END IF;

    INSERT INTO public.session_progress_evaluations (
        user_id, session_id, formula_version, duration_seconds, word_count,
        clarity_evidence_available, engine, engine_version, model_name, attribution_status,
        eligible, exclusion_reasons,
        clarity_raw, filler_count, error_marker_count, wpm, cohort_key,
        baseline_session_id, previous_comparable_session_id
    ) VALUES (
        v_uid, p_session_id, v_formula, COALESCE(s.duration, 0), v_words,
        -- #1161 P1 (terminal-retention): the stored attribution_status is derived SOLELY from the server-recorded
        -- declaration verdict, NEVER from the client-writable s.attribution_status. By the defer guard above, this
        -- INSERT is only reached once attribution is RESOLVED — so a recorded row ⇒ 'verified', and its definitive
        -- absence (an unattributed marker exists) ⇒ a hard 'unverified'. Echoing s.attribution_status here would let
        -- a forged 'verified' survive into the evaluation row; drop that fallback entirely.
        COALESCE(v_has_clarity, false), s.engine, s.engine_version, s.model_name, CASE WHEN EXISTS (SELECT 1 FROM public.session_attribution_authority a
        WHERE a.session_id = p_session_id AND a.user_id = v_uid AND a.authority_version = 'attrib_v1')
          THEN 'verified' ELSE 'unverified' END,
        v_eligible, v_reasons,
        CASE WHEN v_eligible THEN v_clarity END,
        CASE WHEN v_eligible THEN v_fillers END,
        CASE WHEN v_eligible THEN v_errors END,
        CASE WHEN v_eligible THEN v_wpm END,
        CASE WHEN v_eligible THEN v_cohort END,
        v_baseline, v_previous
    )
    ON CONFLICT (session_id, formula_version) DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
        SELECT id INTO v_id FROM public.session_progress_evaluations
        WHERE session_id = p_session_id AND formula_version = v_formula;
    END IF;

    RETURN v_id;
END;
$$;

UPDATE public.transcript_retention_function_pins
SET definition_md5 = md5(pg_get_functiondef(to_regprocedure(signature)))
WHERE signature = 'public.record_progress_evaluation(uuid)';
DO $compatibility_finished_zero$
BEGIN
  IF (SELECT count(*) FROM public.transcript_retention_function_pins
      WHERE signature = 'public.record_progress_evaluation(uuid)'
        AND definition_md5 = md5(pg_get_functiondef(to_regprocedure(signature)))) <> 1
     OR NOT public.retention_content_free_compatible() THEN
    RAISE EXCEPTION 'retention_snapshot_installation_incompatible';
  END IF;
END;
$compatibility_finished_zero$;

COMMIT;
