-- Metadata-only check against the exact routine list. No routine is executed or data read.
-- The reported hosted preimage is already closed; any drift needs separate owner review rather than a blind apply.
BEGIN READ ONLY;
DO $$
DECLARE
  signature text;
  routine regprocedure;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.process_stripe_webhook_event(text, text, text, uuid, text)',
    'public.process_stripe_webhook_event(text, text, text, uuid, text, text)',
    'public.issue_attribution_intent_v1(uuid, text, text, text, integer)',
    'public.bind_attribution_intent_v1(uuid, text)',
    'public.resolve_session_unattributed_v1(uuid, text)',
    'public.attest_session_engine_v1(uuid, jsonb)',
    'public.transcript_retention_preflight(text, uuid, text)'
  ] LOOP
    routine := to_regprocedure(signature);
    IF routine IS NULL OR NOT has_function_privilege('service_role', routine, 'EXECUTE')
       OR has_function_privilege('anon', routine, 'EXECUTE')
       OR has_function_privilege('authenticated', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'service-only routine privilege verification failed';
    END IF;
  END LOOP;
END $$;
SELECT 'service-only-routine-grants=pass';
ROLLBACK;
