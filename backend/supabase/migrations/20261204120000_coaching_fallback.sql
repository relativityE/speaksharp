-- PO 2026-12-04 (coaching fallback plan v2, mvp-dec1/llm-fallback-plan.md): Auto mode's monthly Claude cap and its short-lived
-- override. Additive and service-role-scoped. With the kill switch (COACHING_FALLBACK_ENABLED) off, or with a Fixed selection or
-- a pin, the Edge function never reads or writes anything here. The selection table stays Gemini-only: its ^gemini- CHECK
-- (20261126005433) and the finish RPC (20261127144500) are untouched. Ordinary traffic reaches Claude only through the
-- override row below, whose CHECK admits only the approved Claude pairs and at most 10 minutes.
--
-- 1. coaching_fallback_override: at most one row. An approved Claude pair, the Gemini the request moved from, why, and an
--    expiry at most 10 minutes after it was set. Setting never extends or replaces a live override. Each override has its own
--    id, and a clear must name the id it saw (Sam on #2059): a request or readiness check that saw an EARLIER override can never
--    end a newer one, and readiness ends one only by naming the Gemini that passed, which must be that override's own.
-- 2. coaching_fallback_state: one row. Readiness's last ranked Gemini discovery (read for Auto's third hop) and when the
--    override was last set and cleared, and why (for Ops).
-- 3. coaching_fallback_months + coaching_fallback_attempts: the monthly Claude cap ledger for ordinary traffic, separate from
--    the one-time synthetic grants (20261129230000): neither ever draws on the other. One ledger row per OUTBOUND Claude
--    attempt. The worst case is reserved before the request is sent, atomically against the cap the request names (concurrent
--    callers serialize on the month row, so two reservations cannot overspend), idempotent per attempt id. Settlement records
--    Anthropic's usage and request id; an attempt whose usage is unknown keeps counting at its reservation. Months are UTC
--    calendar months, so the cap resets on the 1st. Amounts are nano-USD (1e-9 USD). Counts only, never text. A reservation
--    whose call was never sent (too little of the 45 s was left once it answered) is released at zero (`not_sent`).
-- 4. The Edge principal (service_role) may only READ the tables and EXECUTE the functions below.

-- ── 1. The override ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.coaching_fallback_override (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  -- New for every override that is set: what a clear must name (a stale clear names an id that is gone).
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  model text NOT NULL,
  -- The Gemini model the request moved from (readiness tests it first and clears the override when it passes).
  preferred_model text NOT NULL CHECK (preferred_model ~ '^gemini-[A-Za-z0-9._-]{1,120}$'),
  reason text NOT NULL CHECK (reason ~ '^[a-z0-9_]{1,40}$'),
  set_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT coaching_fallback_override_approved_pair CHECK ((provider, model) IN (
    ('anthropic_claude', 'claude-sonnet-5-5'),
    ('anthropic_claude', 'claude-haiku-5-5')
  )),
  CONSTRAINT coaching_fallback_override_window CHECK (expires_at > set_at AND expires_at <= set_at + interval '10 minutes')
);
ALTER TABLE public.coaching_fallback_override ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coaching_fallback_override FORCE ROW LEVEL SECURITY;
-- Revoke the service_role privileges inherited from ALTER DEFAULT PRIVILEGES (20251219150000) too: the Edge principal may only
-- READ these tables (writes go through the SECURITY DEFINER functions below).
REVOKE ALL ON TABLE public.coaching_fallback_override FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.coaching_fallback_override TO service_role;

-- ── 2. Readiness ranking and override history ───────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.coaching_fallback_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  ranking text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(ranking) <= 16 AND array_position(ranking, NULL) IS NULL),
  ranking_recorded_at timestamptz,
  last_override_set_at timestamptz,
  last_override_reason text CHECK (last_override_reason ~ '^[a-z0-9_]{1,40}$'),
  last_override_cleared_at timestamptz,
  last_clear_reason text CHECK (last_clear_reason ~ '^[a-z0-9_]{1,40}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.coaching_fallback_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coaching_fallback_state FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coaching_fallback_state FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.coaching_fallback_state TO service_role;

-- ── 3. The monthly Claude cap ledger ────────────────────────────────────────────────────────────────────────────────────
-- One row per UTC calendar month: the lock every reservation of that month takes first.
CREATE TABLE IF NOT EXISTS public.coaching_fallback_months (
  month date PRIMARY KEY CHECK (month = date_trunc('month', month)::date),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.coaching_fallback_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coaching_fallback_months FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coaching_fallback_months FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.coaching_fallback_months TO service_role;

CREATE TABLE IF NOT EXISTS public.coaching_fallback_attempts (
  attempt_id uuid PRIMARY KEY,
  month date NOT NULL REFERENCES public.coaching_fallback_months(month),
  provider text NOT NULL CHECK (provider = 'anthropic_claude'),
  model text NOT NULL CHECK (model IN ('claude-sonnet-5-5', 'claude-haiku-5-5')),
  -- The coaching request this attempt belongs to (diagnostic request id).
  request_id uuid NOT NULL,
  -- The cap the request reserved against (the reviewed config value; at most 100 USD, as in approvedSelections.ts).
  cap_nano_usd bigint NOT NULL CHECK (cap_nano_usd > 0 AND cap_nano_usd <= 100000000000),
  reserved_nano_usd bigint NOT NULL CHECK (reserved_nano_usd > 0),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'settled', 'unsettled')),
  -- Anthropic's request id, kept as soon as headers arrive (billing reconciliation).
  provider_request_id text CHECK (provider_request_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  cause text CHECK (cause IN ('answered', 'refusal', 'max_tokens', 'no_answer', 'spend_cap', 'rate_limit', 'overloaded',
    'server_error', 'client_error', 'unreadable', 'transport', 'timeout', 'cancelled', 'not_sent')),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  cache_creation_input_tokens integer CHECK (cache_creation_input_tokens >= 0),
  cache_read_input_tokens integer CHECK (cache_read_input_tokens >= 0),
  settled_nano_usd bigint CHECK (settled_nano_usd >= 0),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CHECK ((state = 'settled') = (settled_nano_usd IS NOT NULL AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL)),
  CHECK ((state = 'reserved') = (settled_at IS NULL)),
  -- A call that was never sent costs nothing: released at exactly zero, never at a guess.
  CHECK (cause IS DISTINCT FROM 'not_sent' OR (state = 'settled' AND settled_nano_usd = 0 AND input_tokens = 0 AND output_tokens = 0))
);
CREATE INDEX IF NOT EXISTS coaching_fallback_attempts_month_idx ON public.coaching_fallback_attempts (month);
ALTER TABLE public.coaching_fallback_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coaching_fallback_attempts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coaching_fallback_attempts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.coaching_fallback_attempts TO service_role;

-- Reserve before an outbound Claude attempt. The current UTC month's row is created if absent and locked FOR UPDATE, so
-- concurrent callers serialize; the month's use (settled attempts at cost, every other attempt at its reservation) is read
-- AFTER the lock, so two reservations cannot both fit into the last room under the cap. A repeated attempt id is refused
-- (`already_reserved`): a replay never authorizes a send. No room: `cap_reached` (the request skips Claude, nothing is sent).
CREATE OR REPLACE FUNCTION public.reserve_coaching_fallback_spend_v1(
  p_attempt_id uuid, p_request_id uuid, p_provider text, p_model text, p_cap_nano_usd bigint, p_reserve_nano_usd bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_used bigint;
BEGIN
  IF p_attempt_id IS NULL OR p_request_id IS NULL
     OR p_provider IS DISTINCT FROM 'anthropic_claude' OR p_model IS NULL OR p_model NOT IN ('claude-sonnet-5-5', 'claude-haiku-5-5')
     OR p_cap_nano_usd IS NULL OR p_cap_nano_usd <= 0 OR p_cap_nano_usd > 100000000000
     OR p_reserve_nano_usd IS NULL OR p_reserve_nano_usd <= 0 THEN
    RAISE EXCEPTION 'invalid coaching fallback reservation' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.coaching_fallback_months (month) VALUES (v_month) ON CONFLICT (month) DO NOTHING;
  PERFORM 1 FROM public.coaching_fallback_months WHERE month = v_month FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.coaching_fallback_attempts WHERE attempt_id = p_attempt_id) THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'already_reserved');
  END IF;
  SELECT COALESCE(sum(CASE WHEN a.state = 'settled' THEN a.settled_nano_usd ELSE a.reserved_nano_usd END), 0)::bigint
    INTO v_used
    FROM public.coaching_fallback_attempts a
   WHERE a.month = v_month;
  IF v_used + p_reserve_nano_usd > p_cap_nano_usd THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'cap_reached', 'month_used_nano_usd', v_used);
  END IF;
  INSERT INTO public.coaching_fallback_attempts (attempt_id, month, provider, model, request_id, cap_nano_usd, reserved_nano_usd)
  VALUES (p_attempt_id, v_month, p_provider, p_model, p_request_id, p_cap_nano_usd, p_reserve_nano_usd);
  RETURN jsonb_build_object('reserved', true, 'remaining_nano_usd', p_cap_nano_usd - v_used - p_reserve_nano_usd);
END;
$$;

-- Record what happened. Only a reserved attempt changes, once. Known usage → `settled` at the priced cost; unknown usage →
-- `unsettled` (the reservation keeps counting). The provider request id and the closed cause are kept either way. A call that
-- was never sent is released as `not_sent` at zero, which frees its room under the cap at once.
CREATE OR REPLACE FUNCTION public.settle_coaching_fallback_spend_v1(
  p_attempt_id uuid, p_provider_request_id text, p_cause text,
  p_input_tokens integer, p_output_tokens integer, p_cache_creation_input_tokens integer, p_cache_read_input_tokens integer,
  p_settled_nano_usd bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_known boolean := p_input_tokens IS NOT NULL AND p_output_tokens IS NOT NULL AND p_settled_nano_usd IS NOT NULL;
  v_updated integer;
BEGIN
  UPDATE public.coaching_fallback_attempts
     SET state = CASE WHEN v_known THEN 'settled' ELSE 'unsettled' END,
         provider_request_id = p_provider_request_id,
         cause = p_cause,
         input_tokens = CASE WHEN v_known THEN p_input_tokens END,
         output_tokens = CASE WHEN v_known THEN p_output_tokens END,
         cache_creation_input_tokens = CASE WHEN v_known THEN p_cache_creation_input_tokens END,
         cache_read_input_tokens = CASE WHEN v_known THEN p_cache_read_input_tokens END,
         settled_nano_usd = CASE WHEN v_known THEN p_settled_nano_usd END,
         settled_at = now()
   WHERE attempt_id = p_attempt_id AND state = 'reserved';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$$;

-- What a request needs before it starts: the live override with its id (an expired row reads as none), readiness's last
-- ranking and this UTC month's Claude use. Also the last override set/clear, for Ops. Content-free.
CREATE OR REPLACE FUNCTION public.read_coaching_fallback_state_v1()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'override', (SELECT jsonb_build_object('id', o.id, 'provider', o.provider, 'model', o.model, 'preferred_model', o.preferred_model,
        'reason', o.reason, 'set_at', o.set_at, 'expires_at', o.expires_at)
      FROM public.coaching_fallback_override o WHERE o.expires_at > now()),
    'ranking', COALESCE((SELECT to_jsonb(s.ranking) FROM public.coaching_fallback_state s), '[]'::jsonb),
    'month', date_trunc('month', now() AT TIME ZONE 'UTC')::date,
    'month_used_nano_usd', (SELECT COALESCE(sum(CASE WHEN a.state = 'settled' THEN a.settled_nano_usd ELSE a.reserved_nano_usd END), 0)::bigint
      FROM public.coaching_fallback_attempts a WHERE a.month = date_trunc('month', now() AT TIME ZONE 'UTC')::date),
    'last_override_set_at', (SELECT s.last_override_set_at FROM public.coaching_fallback_state s),
    'last_override_reason', (SELECT s.last_override_reason FROM public.coaching_fallback_state s),
    'last_override_cleared_at', (SELECT s.last_override_cleared_at FROM public.coaching_fallback_state s),
    'last_clear_reason', (SELECT s.last_clear_reason FROM public.coaching_fallback_state s));
$$;

-- Start the override after a request moved to Claude. An expired row is removed first; a LIVE override is never extended or
-- replaced (returns false), so requests stay on Claude for at most the window the first move set (at most 10 minutes).
CREATE OR REPLACE FUNCTION public.set_coaching_fallback_override_v1(
  p_provider text, p_model text, p_preferred_model text, p_reason text, p_ttl_ms integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
BEGIN
  IF p_ttl_ms IS NULL OR p_ttl_ms < 1 OR p_ttl_ms > 600000 OR p_reason IS NULL OR p_reason !~ '^[a-z0-9_]{1,40}$' THEN
    RAISE EXCEPTION 'invalid coaching fallback override' USING ERRCODE = '23514';
  END IF;
  DELETE FROM public.coaching_fallback_override WHERE expires_at <= v_now;
  INSERT INTO public.coaching_fallback_override (provider, model, preferred_model, reason, set_at, expires_at)
  VALUES (p_provider, p_model, p_preferred_model, p_reason, v_now, v_now + p_ttl_ms * interval '1 millisecond')
  ON CONFLICT (singleton) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO public.coaching_fallback_state (last_override_set_at, last_override_reason, updated_at)
  VALUES (v_now, p_reason, v_now)
  ON CONFLICT (singleton) DO UPDATE SET last_override_set_at = EXCLUDED.last_override_set_at,
    last_override_reason = EXCLUDED.last_override_reason, updated_at = EXCLUDED.updated_at;
  RETURN true;
END;
$$;

-- Leave Claude: a Claude failure, a cap that cannot cover another call, or readiness proving the preferred Gemini again.
-- Bound to the override the caller SAW (Sam on #2059): only the row with that id is removed, so a clear from a request or a
-- check that saw an earlier override ends nothing. A readiness clear (`readiness_*`) must also name the Gemini that passed, and
-- removes the override only when that is the override's own preferred Gemini; no other clear names a model.
-- True only when a live override was removed (an expired row with that id is removed silently).
CREATE OR REPLACE FUNCTION public.clear_coaching_fallback_override_v1(p_override_id uuid, p_reason text, p_recovered_model text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_live boolean;
BEGIN
  IF p_override_id IS NULL OR p_reason IS NULL OR p_reason !~ '^[a-z0-9_]{1,40}$'
     OR (p_reason ~ '^readiness_') IS DISTINCT FROM (p_recovered_model IS NOT NULL)
     OR (p_recovered_model IS NOT NULL AND p_recovered_model !~ '^gemini-[A-Za-z0-9._-]{1,120}$') THEN
    RAISE EXCEPTION 'invalid coaching fallback override clear' USING ERRCODE = '23514';
  END IF;
  DELETE FROM public.coaching_fallback_override
   WHERE id = p_override_id AND (p_recovered_model IS NULL OR preferred_model = p_recovered_model)
  RETURNING expires_at > v_now INTO v_live;
  IF v_live IS NOT TRUE THEN
    RETURN false;
  END IF;
  INSERT INTO public.coaching_fallback_state (last_override_cleared_at, last_clear_reason, updated_at)
  VALUES (v_now, p_reason, v_now)
  ON CONFLICT (singleton) DO UPDATE SET last_override_cleared_at = EXCLUDED.last_override_cleared_at,
    last_clear_reason = EXCLUDED.last_clear_reason, updated_at = EXCLUDED.updated_at;
  RETURN true;
END;
$$;

-- Readiness's own ranked Gemini discovery, kept for the third hop: 1 to 16 distinct Gemini ids, replacing the previous ranking.
CREATE OR REPLACE FUNCTION public.record_coaching_fallback_ranking_v1(p_models text[])
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
BEGIN
  IF p_models IS NULL OR cardinality(p_models) < 1 OR cardinality(p_models) > 16
     OR EXISTS (SELECT 1 FROM unnest(p_models) m(id) WHERE m.id IS NULL OR m.id !~ '^gemini-[A-Za-z0-9._-]{1,120}$')
     OR (SELECT count(DISTINCT m.id) FROM unnest(p_models) m(id)) <> cardinality(p_models) THEN
    RAISE EXCEPTION 'invalid coaching fallback ranking' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.coaching_fallback_state (ranking, ranking_recorded_at, updated_at)
  VALUES (p_models, v_now, v_now)
  ON CONFLICT (singleton) DO UPDATE SET ranking = EXCLUDED.ranking, ranking_recorded_at = EXCLUDED.ranking_recorded_at,
    updated_at = EXCLUDED.updated_at;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_coaching_fallback_spend_v1(uuid, uuid, text, text, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.settle_coaching_fallback_spend_v1(uuid, text, text, integer, integer, integer, integer, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_coaching_fallback_state_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_coaching_fallback_override_v1(text, text, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.clear_coaching_fallback_override_v1(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_coaching_fallback_ranking_v1(text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_coaching_fallback_spend_v1(uuid, uuid, text, text, bigint, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_coaching_fallback_spend_v1(uuid, text, text, integer, integer, integer, integer, bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.read_coaching_fallback_state_v1() TO service_role;
GRANT EXECUTE ON FUNCTION public.set_coaching_fallback_override_v1(text, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.clear_coaching_fallback_override_v1(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_coaching_fallback_ranking_v1(text[]) TO service_role;
