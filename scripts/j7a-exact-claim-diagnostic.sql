\set ON_ERROR_STOP on
\set ECHO none
\getenv audit_pin NIGHTLY_LEG_ACCOUNT_DIGEST
\getenv fixture_domain LIVE_TEST_EMAIL_DOMAIN

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '2s';
SET LOCAL row_security = off;

WITH inputs AS MATERIALIZED (
  SELECT :'audit_pin'::text AS pin, lower(:'fixture_domain'::text) AS domain,
         '{"repository":"relativityE/speaksharp","workflow":"relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main","runId":"49002004878","runAttempt":"1","role":"rwt-journey"}'::jsonb AS binding
  WHERE :'audit_pin' ~ '^[0-9a-f]{64}$'
    AND lower(:'fixture_domain') ~ '^[a-z0-9]+([.-][a-z0-9]+)+$'
), leg AS MATERIALIZED (
  SELECT u.id, lower(u.email) AS email, u.created_at, u.raw_app_meta_data AS meta, i.*
  FROM auth.users AS u CROSS JOIN inputs AS i
  WHERE split_part(lower(u.email), '@', 1)
        ~ '^rwt-journey-adverse-mic-denied-[0-9]{13}-49002004878$'
), target AS MATERIALIZED (
  SELECT id, binding
  FROM leg
  WHERE (SELECT count(*) FROM leg) = 1
    AND split_part(email, '@', 2) = domain
    AND email = split_part(email, '@', 1) || '@' || domain
    AND meta -> 'ct_run' = binding AND NOT (meta ? 'canary_run')
    AND created_at <= CURRENT_TIMESTAMP - INTERVAL '135 minutes'
    AND encode(sha256(convert_to(
        E'speaksharp-nightly-leg-account/v1\n49002004878\n1\nJ7.a\n'
        || id::text, 'UTF8')), 'hex') = pin
)
SELECT COALESCE((
  SELECT COALESCE((
    SELECT CASE WHEN c.run_binding = target.binding THEN 'claim_same_binding'
                ELSE 'claim_other_or_unbound' END
    FROM public.account_save_journal_cleanup_claims AS c
    WHERE c.user_id = target.id
  ), 'no_claim')
  FROM target
), 'unverified') AS reason_code;

ROLLBACK;
