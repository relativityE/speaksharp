-- Live, Dec 31 (nightly J3.a): the daily coaching charge gave no answer in time, and the review was refused. The charge was a plain
-- add-one, so nobody could ask again: the first call might have landed, and a second would use another daily unit.
-- Now the charge belongs to the coaching operation that admission already recorded. The first call charges one unit through the
-- existing guarded function and keeps its receipt on the operation; every later call with the same id returns that receipt.
-- A charge that arrives after its operation was settled is refused whole, so a request that was given up costs no unit.
-- Order of locks: the operation, then the daily count, as in the save. Content-free: the receipt holds counts and a UTC day.
-- Order: an older coaching service keeps calling the existing charge, which is unchanged, so this can be applied first. A newer
-- service without it refuses before paying a model. Forward only.
BEGIN;
SET LOCAL lock_timeout='3s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.consume_ai_suggestion_quota(integer)') AND prosecdef)
    OR to_regclass('public.account_coaching_operations') IS NULL THEN
    RAISE EXCEPTION 'exact coaching charge predecessor required';
  END IF;
END $$;

ALTER TABLE public.account_coaching_operations ADD COLUMN quota_receipt jsonb;

CREATE FUNCTION public.consume_ai_suggestion_quota_once_v1(p_operation_id uuid, p_session_id uuid, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE op public.account_coaching_operations; receipt jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_operation_id IS NULL OR p_session_id IS NULL OR p_limit IS NULL THEN
    RAISE EXCEPTION 'coaching identity required' USING ERRCODE='22023';
  END IF;
  -- Two calls with one id wait here for each other, so the second one reads the first one's receipt.
  SELECT * INTO op FROM public.account_coaching_operations
    WHERE operation_id=p_operation_id AND user_id=auth.uid() AND session_id=p_session_id FOR UPDATE;
  IF NOT FOUND OR op.phase<>'admitted' THEN
    RAISE EXCEPTION 'coaching operation not admitted' USING ERRCODE='55000';
  END IF;
  receipt:=op.quota_receipt;
  IF receipt IS NULL THEN
    -- The existing charge, with its own product-access check, limit and UTC day.
    receipt:=public.consume_ai_suggestion_quota(p_limit);
  END IF;
  -- One rule for a stored receipt and a new one: this limit, whole counts that agree with the decision, and a real UTC day. Anything else
  -- raises, which also takes back a charge made just above.
  IF (jsonb_typeof(receipt->'allowed')='boolean' AND receipt->'limit'=to_jsonb(p_limit)
      AND jsonb_typeof(receipt->'used')='number' AND receipt->>'used' ~ '^(0|[1-9][0-9]{0,8})$'
      AND jsonb_typeof(receipt->'remaining')='number' AND receipt->>'remaining' ~ '^(0|[1-9][0-9]{0,8})$'
      AND jsonb_typeof(receipt->'usage_date')='string' AND receipt->>'usage_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'coaching charge unconfirmed' USING ERRCODE='55000';
  END IF;
  IF (to_char((receipt->>'usage_date')::date,'YYYY-MM-DD')=receipt->>'usage_date'
      AND CASE WHEN (receipt->>'allowed')::boolean
        THEN (receipt->>'used')::integer BETWEEN 1 AND p_limit AND (receipt->>'remaining')::integer=p_limit-(receipt->>'used')::integer
        ELSE (receipt->>'used')::integer>=p_limit AND (receipt->>'remaining')::integer=0 END) IS NOT TRUE THEN
    RAISE EXCEPTION 'coaching charge unconfirmed' USING ERRCODE='55000';
  END IF;
  IF op.quota_receipt IS NULL THEN
    UPDATE public.account_coaching_operations SET quota_receipt=receipt WHERE operation_id=op.operation_id;
  END IF;
  RETURN receipt;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_suggestion_quota_once_v1(uuid,uuid,integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.consume_ai_suggestion_quota_once_v1(uuid,uuid,integer) TO authenticated;

COMMIT;
