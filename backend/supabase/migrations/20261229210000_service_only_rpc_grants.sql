-- Keep internal routines service-only on every database built from migrations.
-- Explicit least-privilege grants; no function body, table or row changes.
REVOKE EXECUTE ON FUNCTION public.process_stripe_webhook_event(text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.process_stripe_webhook_event(text, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.issue_attribution_intent_v1(uuid, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.bind_attribution_intent_v1(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.resolve_session_unattributed_v1(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.attest_session_engine_v1(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.transcript_retention_preflight(text, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.process_stripe_webhook_event(text, text, text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.process_stripe_webhook_event(text, text, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_attribution_intent_v1(uuid, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.bind_attribution_intent_v1(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_session_unattributed_v1(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.attest_session_engine_v1(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.transcript_retention_preflight(text, uuid, text) TO service_role;
