-- PO 2026-11-29: short-lived review evidence for SYNTHETIC journey runs only.
--
-- When the Focus omission guard rewrites a model's coaching answer, the original (pre-guard) text is otherwise lost: the
-- authority receipt keeps only the digest of the SAVED pair. This table keeps that original for a canary-claimed synthetic
-- run's own session, so the reviewer can see what the model actually said.
--   * Written only by the Edge function (service role) for an owner whose server-issued app_metadata.canary claim is true.
--   * Bound to the owner, the exact take (session), the exact coaching request AND ATTEMPT (the client retries a failed save
--     with the same request id and a new attempt id; each attempt's answer is kept distinctly) and the AUTHORIZED RUN: the run id comes from
--     the owner's server-issued app_metadata.rwt_evidence_run claim, so one run can neither record nor read another's.
--   * No client access: RLS on with no policies; anon/authenticated hold no privileges. Read only with the service role.
--   * Short-lived: removed with the session or the account (ON DELETE CASCADE) and never valid past 24 hours.
-- Never copied to PostHog or to a coaching response.

CREATE TABLE IF NOT EXISTS public.coaching_review_evidence (
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  run_id text NOT NULL CHECK (run_id ~ '^[0-9]{1,20}-[0-9]{1,4}$'),
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{0,63}$'),
  model text NOT NULL CHECK (model ~ '^[A-Za-z0-9._:-]{1,128}$'),
  guard_decision text NOT NULL CHECK (guard_decision IN ('kept', 'replaced_omission_claim', 'not_applicable')),
  -- IS TRUE: a missing key makes jsonb_typeof NULL, and a NULL CHECK would otherwise pass.
  pre_guard jsonb NOT NULL CHECK ((
    jsonb_typeof(pre_guard) = 'object'
    AND jsonb_typeof(pre_guard -> 'what_worked') = 'string'
    AND jsonb_typeof(pre_guard -> 'what_to_try_next') = 'string'
    AND octet_length(pre_guard::text) <= 4096
  ) IS TRUE),
  pre_guard_sha256 text NOT NULL CHECK (pre_guard_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (session_id, request_id, attempt_id, run_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
);

CREATE INDEX IF NOT EXISTS coaching_review_evidence_expires_at_idx ON public.coaching_review_evidence (expires_at);

ALTER TABLE public.coaching_review_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coaching_review_evidence FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.coaching_review_evidence TO service_role;

COMMENT ON TABLE public.coaching_review_evidence IS
  'Synthetic-run only: pre-guard AI Suggestions text for a canary-claimed owner''s exact take and request. Service role only; expires within 24 hours.';

-- Expired rows are removed on every sanctioned read and write (crash cleanup also cascades when the run-owned account sweep
-- deletes an orphaned account).
CREATE OR REPLACE FUNCTION public.purge_expired_coaching_review_evidence_v1()
RETURNS integer
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH gone AS (DELETE FROM public.coaching_review_evidence WHERE expires_at <= now() RETURNING 1)
  SELECT count(*)::integer FROM gone;
$$;

-- The ONLY sanctioned read: one owner, one take, one run, unexpired. Expired rows are purged first and never returned.
CREATE OR REPLACE FUNCTION public.read_coaching_review_evidence_v1(p_user_id uuid, p_session_id uuid, p_run_id text)
RETURNS TABLE (request_id uuid, attempt_id uuid, provider text, model text, guard_decision text, pre_guard jsonb, pre_guard_sha256 text, created_at timestamptz)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.purge_expired_coaching_review_evidence_v1();
  RETURN QUERY
    SELECT e.request_id, e.attempt_id, e.provider, e.model, e.guard_decision, e.pre_guard, e.pre_guard_sha256, e.created_at
    FROM public.coaching_review_evidence e
    WHERE e.user_id = p_user_id AND e.session_id = p_session_id AND e.run_id = p_run_id AND e.expires_at > now()
    ORDER BY e.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_coaching_review_evidence_v1() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.read_coaching_review_evidence_v1(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_coaching_review_evidence_v1() TO service_role;
GRANT EXECUTE ON FUNCTION public.read_coaching_review_evidence_v1(uuid, uuid, text) TO service_role;
