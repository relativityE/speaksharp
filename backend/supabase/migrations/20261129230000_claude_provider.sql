-- PO 2026-11-29: Claude (Anthropic Messages) as an approved AI Suggestions provider — persistence, the serving pin and the
-- one-time spend grant. Gemini stays the default: with no pin row, nothing here changes which provider serves.
--
-- 1. The authority receipt accepts `anthropic_claude` as well as `google_gemini` (table CHECK and the inner writer). The
--    writer's body is otherwise byte-for-byte the 20260910193000 one (tests/db/claude-provider.test.ts diffs them); its owner,
--    ACL and the later revokes from 20261024083000 are kept by CREATE OR REPLACE.
-- 2. coaching_model_pin: at most one row naming an APPROVED (provider, model) pair. No row = the reviewed default (Gemini).
--    Service-role only. Writing it is a separately approved production action.
-- 3. provider_spend_grants + provider_spend_attempts: a one-time allowance (amount + expiry, never renewed) and one ledger row
--    per OUTBOUND attempt. A reservation (worst case for the whole billed attempt) is taken before the request is sent and is
--    idempotent per attempt id; settlement records the provider's actual usage and request id. An attempt whose usage is unknown
--    stays `unsettled` and keeps counting at its reserved amount. Amounts are nano-USD (1e-9 USD). Counts only, never text.

-- ── 1. Persistable providers ─────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.ai_suggestion_authority_receipts
  DROP CONSTRAINT IF EXISTS ai_suggestion_authority_receipts_provider_check;
ALTER TABLE public.ai_suggestion_authority_receipts
  ADD CONSTRAINT ai_suggestion_authority_receipts_provider_check CHECK (provider IN ('google_gemini', 'anthropic_claude'));

CREATE OR REPLACE FUNCTION public.persist_ai_suggestion_with_authority_v1(
  p_session_id uuid,
  p_user_id uuid,
  p_suggestions jsonb,
  p_provider text,
  p_model text,
  p_quota_scope text,
  p_quota_utc_date date,
  p_quota_limit integer,
  p_quota_request_number integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_saved jsonb;
  v_digest text;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('google_gemini', 'anthropic_claude')
     OR p_quota_scope <> 'user_utc_day'
     OR p_model IS NULL
     OR p_model !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR p_quota_limit <= 0
     OR p_quota_request_number <= 0
     OR p_quota_request_number > p_quota_limit THEN
    RAISE EXCEPTION 'invalid AI suggestion authority receipt' USING ERRCODE = '23514';
  END IF;

  -- Do not let even a service-role caller invent a quota ordinal. The authenticated quota RPC must
  -- already have persisted this user's UTC-day counter at or beyond the claimed request number.
  IF NOT EXISTS (
    SELECT 1
      FROM public.ai_suggestion_usage_daily
     WHERE user_id = p_user_id
       AND usage_date = p_quota_utc_date
       AND request_count >= p_quota_request_number
  ) THEN
    RAISE EXCEPTION 'AI suggestion quota receipt is not backed by the usage ledger'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.sessions
     SET ai_suggestions = p_suggestions
   WHERE id = p_session_id
     AND user_id = p_user_id
  RETURNING ai_suggestions INTO v_saved;

  IF v_saved IS NULL THEN
    RAISE EXCEPTION 'session is missing or unowned' USING ERRCODE = 'P0002';
  END IF;

  v_digest := encode(sha256(convert_to(v_saved::text, 'UTF8')), 'hex');

  INSERT INTO public.ai_suggestion_authority_receipts (
    session_id, user_id, provider, model, provider_request_made,
    quota_scope, quota_utc_date, quota_limit, quota_request_number, suggestion_sha256
  ) VALUES (
    p_session_id, p_user_id, p_provider, p_model, true,
    p_quota_scope, p_quota_utc_date, p_quota_limit, p_quota_request_number, v_digest
  )
  ON CONFLICT (session_id) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    provider = EXCLUDED.provider,
    model = EXCLUDED.model,
    provider_request_made = true,
    quota_scope = EXCLUDED.quota_scope,
    quota_utc_date = EXCLUDED.quota_utc_date,
    quota_limit = EXCLUDED.quota_limit,
    quota_request_number = EXCLUDED.quota_request_number,
    suggestion_sha256 = EXCLUDED.suggestion_sha256,
    cache_read_count = 0,
    updated_at = now();

  RETURN v_saved;
END;
$$;

-- ── 2. The serving pin ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.coaching_model_pin (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  provider text NOT NULL,
  model text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coaching_model_pin_approved_pair CHECK ((provider, model) IN (
    ('anthropic_claude', 'claude-sonnet-5-5'),
    ('anthropic_claude', 'claude-haiku-5-5')
  ))
);
ALTER TABLE public.coaching_model_pin ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coaching_model_pin FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coaching_model_pin FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.coaching_model_pin TO service_role;

-- ── 3. One-time spend grants and the per-attempt ledger ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.provider_spend_grants (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider = 'anthropic_claude'),
  -- At most 100 USD per grant; the first grant is the PO's one-time 1 USD measuring allowance.
  amount_nano_usd bigint NOT NULL CHECK (amount_nano_usd > 0 AND amount_nano_usd <= 100000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days')
);
ALTER TABLE public.provider_spend_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_spend_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.provider_spend_grants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.provider_spend_grants TO service_role;

CREATE TABLE IF NOT EXISTS public.provider_spend_attempts (
  attempt_id uuid PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES public.provider_spend_grants(grant_id),
  provider text NOT NULL CHECK (provider = 'anthropic_claude'),
  model text NOT NULL CHECK (model ~ '^[A-Za-z0-9._:-]{1,128}$'),
  -- The coaching request this attempt belongs to (diagnostic request id); several attempts share it.
  request_id uuid NOT NULL,
  reserved_nano_usd bigint NOT NULL CHECK (reserved_nano_usd > 0),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'settled', 'unsettled')),
  -- Anthropic's request id, kept as soon as headers arrive (billing reconciliation).
  provider_request_id text CHECK (provider_request_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  cause text CHECK (cause IN ('answered', 'refusal', 'max_tokens', 'no_answer', 'spend_cap', 'rate_limit', 'overloaded',
    'server_error', 'client_error', 'unreadable', 'transport', 'timeout', 'cancelled')),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  cache_creation_input_tokens integer CHECK (cache_creation_input_tokens >= 0),
  cache_read_input_tokens integer CHECK (cache_read_input_tokens >= 0),
  settled_nano_usd bigint CHECK (settled_nano_usd >= 0),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CHECK ((state = 'settled') = (settled_nano_usd IS NOT NULL AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL)),
  CHECK ((state = 'reserved') = (settled_at IS NULL))
);
CREATE INDEX IF NOT EXISTS provider_spend_attempts_grant_idx ON public.provider_spend_attempts (grant_id);
ALTER TABLE public.provider_spend_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_spend_attempts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.provider_spend_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.provider_spend_attempts TO service_role;

-- What a grant has used: settled attempts at their actual cost, every other attempt at its reserved (worst-case) amount.
CREATE OR REPLACE FUNCTION public.provider_spend_used_v1(p_grant_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(sum(CASE WHEN a.state = 'settled' THEN a.settled_nano_usd ELSE a.reserved_nano_usd END), 0)::bigint
    FROM public.provider_spend_attempts a
   WHERE a.grant_id = p_grant_id;
$$;

-- Reserve before an outbound attempt. Idempotent per attempt id (a repeated call returns the first outcome and never double
-- counts). Concurrent callers serialize on the grant row. No unexpired grant with room for the whole reservation → refused.
CREATE OR REPLACE FUNCTION public.reserve_provider_spend_v1(
  p_attempt_id uuid, p_provider text, p_model text, p_request_id uuid, p_reserve_nano_usd bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.provider_spend_attempts%ROWTYPE;
  v_grant public.provider_spend_grants%ROWTYPE;
  v_used bigint;
  v_any_active boolean := false;
BEGIN
  IF p_attempt_id IS NULL OR p_request_id IS NULL OR p_provider IS DISTINCT FROM 'anthropic_claude'
     OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR p_reserve_nano_usd IS NULL OR p_reserve_nano_usd <= 0 THEN
    RAISE EXCEPTION 'invalid spend reservation' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_existing FROM public.provider_spend_attempts WHERE attempt_id = p_attempt_id;
  IF FOUND THEN
    RETURN jsonb_build_object('reserved', true, 'grant_id', v_existing.grant_id, 'replayed', true);
  END IF;
  FOR v_grant IN
    SELECT * FROM public.provider_spend_grants
     WHERE provider = p_provider AND expires_at > now()
     ORDER BY created_at, grant_id
     FOR UPDATE
  LOOP
    v_any_active := true;
    v_used := public.provider_spend_used_v1(v_grant.grant_id);
    IF v_used + p_reserve_nano_usd <= v_grant.amount_nano_usd THEN
      INSERT INTO public.provider_spend_attempts (attempt_id, grant_id, provider, model, request_id, reserved_nano_usd)
      VALUES (p_attempt_id, v_grant.grant_id, p_provider, p_model, p_request_id, p_reserve_nano_usd);
      RETURN jsonb_build_object('reserved', true, 'grant_id', v_grant.grant_id,
        'remaining_nano_usd', v_grant.amount_nano_usd - v_used - p_reserve_nano_usd);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('reserved', false, 'reason', CASE WHEN v_any_active THEN 'exhausted' ELSE 'no_grant' END);
END;
$$;

-- Record what happened. Only a reserved attempt changes, once. Known usage → `settled` at the priced cost; unknown usage →
-- `unsettled` (the reservation keeps counting). The provider request id and the closed cause are kept either way.
CREATE OR REPLACE FUNCTION public.settle_provider_spend_v1(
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
  UPDATE public.provider_spend_attempts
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

-- The cost report for one grant (per attempt, content-free), for the measured repricing after the first runs.
CREATE OR REPLACE FUNCTION public.read_provider_spend_v1(p_grant_id uuid)
RETURNS TABLE (attempt_id uuid, request_id uuid, model text, state text, cause text, provider_request_id text,
  reserved_nano_usd bigint, settled_nano_usd bigint, input_tokens integer, output_tokens integer,
  cache_creation_input_tokens integer, cache_read_input_tokens integer, reserved_at timestamptz, settled_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT a.attempt_id, a.request_id, a.model, a.state, a.cause, a.provider_request_id, a.reserved_nano_usd, a.settled_nano_usd,
         a.input_tokens, a.output_tokens, a.cache_creation_input_tokens, a.cache_read_input_tokens, a.reserved_at, a.settled_at
    FROM public.provider_spend_attempts a
   WHERE a.grant_id = p_grant_id
   ORDER BY a.reserved_at, a.attempt_id;
$$;

REVOKE ALL ON FUNCTION public.provider_spend_used_v1(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_provider_spend_v1(uuid, text, text, uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_provider_spend_v1(uuid, text, text, integer, integer, integer, integer, bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.read_provider_spend_v1(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provider_spend_used_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_provider_spend_v1(uuid, text, text, uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_provider_spend_v1(uuid, text, text, integer, integer, integer, integer, bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.read_provider_spend_v1(uuid) TO service_role;
