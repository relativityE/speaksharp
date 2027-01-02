-- Criterion 6 (PO 2027-01-02): the all-session average pace uses only saved, readable paces and never mixes the two ways pace was measured.
--
-- Before: every take's words over its whole recording, so quiet before and after the talk lowered the average, and a take whose pace
-- could not be measured still counted. Now: the newest readable pace says which way counts, takes measured that way are averaged, and
-- `wpmContributorCount` is how many they are. One key is added, `paceMethod`.
--
-- The body is 20261018090000's VERBATIM except that pace block. Since 20261114170000 it is `get_analytics_summary__unguarded`, which only
-- its guarded wrapper calls; the wrapper, every grant, table, row and other aggregate stay as they are.
-- Rollback: CREATE OR REPLACE with the 20261018090000 body under this name; there is no data to undo.
BEGIN;
CREATE OR REPLACE FUNCTION public.get_analytics_summary__unguarded(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_overall_stats JSONB;
    v_top_filler_words JSONB;
    v_chart_data JSONB;
    v_filler_word_trends JSONB;
    v_weekly_activity JSONB;
    v_weekly_sessions_count INT;
    v_total_sessions INT;
    v_total_duration_seconds INT;
    v_pace_method TEXT;
    v_pace_seconds FLOAT8;
    v_filler_duration_seconds INT;
    v_total_words INT;
    v_sum_clarity FLOAT8;
    v_clarity_contributors INT;
    v_wpm_contributors INT;
    v_filler_contributors INT;
    v_total_filler_words BIGINT;
    v_eligible_filler_count INT;
    v_trend_current_count INT;
    v_avg_clarity TEXT;
    v_avg_wpm NUMERIC;
    v_avg_filler_per_min TEXT;
    c_min_reliable_scoring_words CONSTANT INT := 3;
BEGIN
    -- Authorization + search_path controls reproduced VERBATIM from #1096 (20260729120000).
    IF auth.uid() IS NULL OR p_user_id IS NULL OR p_user_id <> auth.uid() THEN
        RAISE EXCEPTION 'Unauthorized: You can only access your own analytics.';
    END IF;

    -- Overall stats. Totals span every row; each rate's denominator is METRIC-SPECIFIC (a row enters a rate
    -- only when it actually persists that metric). Provenance = metric presence (no transcript_state gate).
    SELECT
        count(*),
        coalesce(sum(duration), 0),
        coalesce(sum(duration) FILTER (WHERE public._ss_valid_filler_total(filler_counts) > 0), 0),
        coalesce(sum(clarity_score) FILTER (
            WHERE clarity_score IS NOT NULL AND coalesce(total_words, 0) >= c_min_reliable_scoring_words), 0),
        count(*) FILTER (
            WHERE clarity_score IS NOT NULL AND coalesce(total_words, 0) >= c_min_reliable_scoring_words),
        count(*) FILTER (
            WHERE coalesce(duration, 0) > 0 AND public._ss_valid_filler_total(filler_counts) > 0)
    INTO
        v_total_sessions, v_total_duration_seconds, v_filler_duration_seconds,
        v_sum_clarity, v_clarity_contributors, v_filler_contributors
    FROM sessions
    WHERE user_id = p_user_id;

    -- Criterion 6: average pace comes only from paces that were saved, measured one way. The same rule as the app's pauseMethod.ts:
    -- `speechSpanSeconds` in pause_metrics = measured from the first speech to the last; no such key = over the whole recording;
    -- anything else there, or a span more than 5 s longer than the take, can't be read. The newest readable pace says which way counts.
    WITH marked AS (
        SELECT s.id, s.created_at, s.total_words, s.wpm, s.duration,
            CASE
                WHEN s.pause_metrics IS NULL OR jsonb_typeof(s.pause_metrics) = 'null' THEN 'whole_recording'
                WHEN jsonb_typeof(s.pause_metrics) <> 'object' THEN NULL
                WHEN NOT s.pause_metrics ? 'speechSpanSeconds' THEN 'whole_recording'
                WHEN jsonb_typeof(s.pause_metrics->'speechSpanSeconds') <> 'number' THEN NULL
                WHEN (s.pause_metrics->>'speechSpanSeconds')::numeric > 0
                    AND (s.pause_metrics->>'speechSpanSeconds')::numeric <= LEAST(3600, s.duration + 5) THEN 'speech_span'
                ELSE NULL
            END AS method
        FROM sessions s
        WHERE s.user_id = p_user_id AND s.total_words > 0 AND s.duration > 0 AND s.wpm > 0 AND s.wpm < 'Infinity'::float8
    ), newest AS (
        SELECT method FROM marked WHERE method IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1
    )
    -- Each take's words over the time its own saved pace was measured over, so a short take can't outweigh a long one.
    SELECT max(n.method), count(*), coalesce(sum(m.total_words), 0), coalesce(sum(m.total_words * 60.0 / m.wpm), 0)
    INTO v_pace_method, v_wpm_contributors, v_total_words, v_pace_seconds
    FROM marked m JOIN newest n ON n.method = m.method;

    -- Filler-rate NUMERATOR: one validated flat total per eligible row (same row set as its denominator).
    SELECT coalesce(sum(public._ss_valid_filler_total(s.filler_counts)), 0)
    INTO v_total_filler_words
    FROM sessions s
    WHERE s.user_id = p_user_id
      AND public._ss_valid_filler_total(s.filler_counts) > 0;

    v_avg_clarity := CASE
        WHEN v_clarity_contributors > 0 THEN (v_sum_clarity / v_clarity_contributors)::numeric(10,1)::text
        ELSE NULL END;

    v_avg_wpm := CASE
        WHEN v_wpm_contributors > 0
            THEN round((v_total_words / (v_pace_seconds / 60.0))::numeric)
        ELSE NULL END;

    v_avg_filler_per_min := CASE
        WHEN v_filler_duration_seconds > 0
            THEN round(v_total_filler_words / (v_filler_duration_seconds / 60.0), 1)::text
        ELSE NULL END;

    v_overall_stats := jsonb_build_object(
        'totalSessions', v_total_sessions,
        'totalPracticeTime', round(v_total_duration_seconds / 60.0),
        'avgWpm', v_avg_wpm,
        'avgFillerWordsPerMin', v_avg_filler_per_min,
        'avgClarity', v_avg_clarity,
        'avgAccuracy', v_avg_clarity,   -- compatibility alias: has ALWAYS held clarity, never STT accuracy
        'clarityContributorCount', v_clarity_contributors,
        'wpmContributorCount', v_wpm_contributors,
        -- Which way those paces were measured; null without one. An app that needs this rule reads the key to know it is installed.
        'paceMethod', v_pace_method,
        'fillerRateContributorCount', v_filler_contributors
    );

    -- Top 2 filler words from the flat counts. Fail closed on a non-object; only standard-key numeric values.
    SELECT coalesce(jsonb_agg(d), '[]'::jsonb) INTO v_top_filler_words
    FROM (
        SELECT v.key as word, sum((v.value#>>'{}')::bigint) as count
        FROM sessions s,
             jsonb_each(CASE WHEN jsonb_typeof(s.filler_counts) = 'object' THEN s.filler_counts ELSE '{}'::jsonb END) AS v(key, value)
        WHERE s.user_id = p_user_id
          -- #1306 fail-closed: ONLY rows whose ENTIRE filler map is valid contribute (a prose/mixed row is
          -- excluded wholesale, matching _ss_valid_filler_total). Within a valid row every key/value is already
          -- an approved standard identifier + non-negative integer, so a prose key can never be a "top word".
          AND public._ss_valid_filler_total(s.filler_counts) IS NOT NULL
        GROUP BY v.key
        ORDER BY count DESC
        LIMIT 2
    ) d;

    -- Chart Data (last 10 sessions). Missing clarity/filler evidence yields NULL (omitted point), never a
    -- fabricated value. Filler eligibility = a genuine flat count on THIS row.
    SELECT coalesce(jsonb_agg(d), '[]'::jsonb) INTO v_chart_data
    FROM (
        SELECT
            to_char(created_at, 'MM/DD/YYYY') as date,
            CASE WHEN filler_eligible AND duration > 0
                 THEN round(fw_count / (duration / 60.0), 2)::text ELSE NULL END as "FW/min",
            CASE WHEN clarity_score IS NOT NULL AND coalesce(total_words, 0) >= c_min_reliable_scoring_words
                 THEN clarity_score ELSE NULL END as clarity
        FROM (
            SELECT
                s.created_at, s.duration, s.clarity_score, s.total_words,
                (coalesce(public._ss_valid_filler_total(s.filler_counts), 0) > 0) as filler_eligible,
                coalesce(public._ss_valid_filler_total(s.filler_counts), 0) as fw_count
            FROM sessions s
            WHERE s.user_id = p_user_id
            ORDER BY s.created_at DESC
            LIMIT 10
        ) sub
        ORDER BY created_at ASC
    ) d;

    -- Weekly Sessions Count (last 7 days)
    SELECT count(*) INTO v_weekly_sessions_count
    FROM sessions
    WHERE user_id = p_user_id AND created_at >= now() - interval '7 days';

    -- Weekly Activity (current week)
    SELECT jsonb_agg(d) INTO v_weekly_activity
    FROM (
        SELECT
            to_char(d, 'Dy') as day,
            (SELECT count(*) FROM sessions WHERE user_id = p_user_id AND created_at::date = d::date) as sessions
        FROM generate_series(
            date_trunc('day', now() - (extract(dow from now()) * interval '1 day')),
            date_trunc('day', now() - (extract(dow from now()) * interval '1 day')) + interval '6 days',
            interval '1 day'
        ) d
    ) d;

    -- Filler Word Trends (recent vs prior FILLER-ELIGIBLE window; >= 2 eligible measurements required).
    SELECT count(*) INTO v_eligible_filler_count
    FROM sessions
    WHERE user_id = p_user_id
      AND public._ss_valid_filler_total(filler_counts) IS NOT NULL;

    IF v_eligible_filler_count >= 2 THEN
        v_trend_current_count := LEAST(v_eligible_filler_count, 10) - (LEAST(v_eligible_filler_count, 10) / 2);

        WITH eligible_filler_sessions AS (
            SELECT id, duration, row_number() OVER (ORDER BY created_at DESC) as rn
            FROM sessions
            WHERE user_id = p_user_id
              AND public._ss_valid_filler_total(filler_counts) IS NOT NULL
        ),
        last_10_sessions AS (
            SELECT id, duration, rn FROM eligible_filler_sessions WHERE rn <= 10
        ),
        window_minutes AS (
            SELECT
                sum(duration) FILTER (WHERE rn <= v_trend_current_count) / 60.0 AS cur_min,
                sum(duration) FILTER (WHERE rn >  v_trend_current_count) / 60.0 AS prev_min
            FROM last_10_sessions
        ),
        filler_counts_cte AS (
            SELECT l.rn, v.key as word, (v.value#>>'{}')::bigint as count
            FROM last_10_sessions l
            JOIN sessions s ON s.id = l.id
            CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(s.filler_counts) = 'object' THEN s.filler_counts ELSE '{}'::jsonb END) AS v(key, value)
            -- #1306 fail-closed: only whole-map-valid rows enter a trend (a prose/mixed row is excluded wholesale).
            WHERE public._ss_valid_filler_total(s.filler_counts) IS NOT NULL
        ),
        sums AS (
            SELECT word,
                sum(count) FILTER (WHERE rn <= v_trend_current_count) as cur_sum,
                sum(count) FILTER (WHERE rn >  v_trend_current_count) as prev_sum
            FROM filler_counts_cte
            GROUP BY word
        )
        SELECT coalesce(jsonb_object_agg(word, jsonb_build_object(
            'current',  CASE WHEN w.cur_min  > 0 THEN round(coalesce(s2.cur_sum, 0)  / w.cur_min, 2)  ELSE 0 END,
            'previous', CASE WHEN w.prev_min > 0 THEN round(coalesce(s2.prev_sum, 0) / w.prev_min, 2) ELSE 0 END
        )), '{}'::jsonb)
        INTO v_filler_word_trends
        FROM sums s2 CROSS JOIN window_minutes w;
    ELSE
        v_filler_word_trends := '{}'::jsonb;
    END IF;

    RETURN jsonb_build_object(
        'overallStats', v_overall_stats || jsonb_build_object('chartData', v_chart_data),
        'topFillerWords', v_top_filler_words,
        'fillerWordTrends', v_filler_word_trends,
        -- STT-accuracy series retired with the `accuracy` column (benchmark-only metric, never a customer row).
        'accuracyData', '[]'::jsonb,
        'weeklySessionsCount', v_weekly_sessions_count,
        'weeklyActivity', v_weekly_activity
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_analytics_summary__unguarded(UUID) FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
