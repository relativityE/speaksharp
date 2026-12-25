-- CR-3: a coaching request charged just before 00:00 UTC could save after it, naming a day its unit was never charged to.
-- The save's ledger check then refused an answer that was already paid for. The charge now returns its own UTC day, which
-- the coaching service passes back to the save. The day is always UTC, whatever time zone the caller's connection asks for.
-- The product-access wrapper, its grants, the limit, the counting and the ledger check are unchanged. Forward only.
-- Order: an older coaching service ignores the new field, so this can be applied first. A newer service without it refuses
-- before paying a model.
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.consume_ai_suggestion_quota__unguarded(integer)')
      AND prosecdef AND md5(prosrc) = '7c262a32aad5764011faaaccc19071aa') THEN
    RAISE EXCEPTION 'exact coaching quota predecessor required';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.consume_ai_suggestion_quota__unguarded(p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_count integer;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'limit', p_limit,
      'error', 'AUTH_REQUIRED'
    );
  END IF;

  INSERT INTO public.ai_suggestion_usage_daily (
    user_id,
    usage_date,
    request_count,
    created_at,
    updated_at
  )
  VALUES (v_user_id, v_today, 1, now(), now())
  ON CONFLICT (user_id, usage_date)
  DO UPDATE SET
    request_count = public.ai_suggestion_usage_daily.request_count + 1,
    updated_at = now()
  WHERE public.ai_suggestion_usage_daily.request_count < p_limit
  RETURNING request_count INTO v_count;

  IF v_count IS NULL THEN
    SELECT request_count
    INTO v_count
    FROM public.ai_suggestion_usage_daily
    WHERE user_id = v_user_id
      AND usage_date = v_today;

    RETURN jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'limit', p_limit,
      'used', COALESCE(v_count, p_limit),
      'usage_date', v_today
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'remaining', GREATEST(p_limit - v_count, 0),
    'limit', p_limit,
    'used', v_count,
    'usage_date', v_today
  );
END;
$$;

-- The wrapper stays the only way in: no caller role may run the counting function itself.
REVOKE ALL ON FUNCTION public.consume_ai_suggestion_quota__unguarded(integer) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
