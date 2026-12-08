-- Account-closure replay retention: unresolved report (READ ONLY, counts and reasons only).
--
-- purge_expired_account_closure_replay_v1() (migration 20261129233000) purges a completed closure's replay rows in
-- account_closure_attempts, account_completion_executions and account_completion_status_capabilities once every status
-- capability has expired (or updated_at + 15 minutes passed), nothing else is open for that user, and the unlinked trial
-- record its completed_trial_ref names verifies the account's residue. A row that fails any of those is skipped, every
-- sweep, with nothing recorded. This report counts those skipped rows by reason, using the sweep's own predicates:
--   trial_reference_missing   no trial_entitlements row carries the attempt's completed_trial_ref
--   trial_reference_relinked  that row exists but is linked to a user again (user_id IS NOT NULL)
--   residue_not_verified      that row is unlinked, but verify_account_closure_residue() is not true
--   execution_open             the trial reference verifies, but the user's execution row is for another request or
--                              not completed (the sweep's sibling-execution predicate)
--   grant_open                 ... a qualification grant for this user has not ended, for this request or another
--   grant_other_request_ended  ... a grant for a DIFFERENT request has ended. The sweep still refuses it and only detaches
--                              ended grants for the completed request itself, so this row is skipped on every sweep
-- The first matching reason wins. Rows that are still inside their window, or that the next sweep will purge, are not
-- counted. It selects no user id, request id, email, token or reference: only `reason` and a count. Run it in a
-- READ ONLY transaction with an owner-level role that can read those tables (the sweep's own owner); it writes nothing.
BEGIN READ ONLY;
WITH expired AS (
  SELECT a.user_id, a.request_id, a.completed_trial_ref
    FROM public.account_closure_attempts a
   WHERE a.phase = 'completed' AND a.claimed_email IS NULL
     AND coalesce((SELECT max(c.expires_at) FROM public.account_completion_status_capabilities c
                    WHERE c.user_id = a.user_id AND c.request_id = a.request_id),
                  a.updated_at + interval '15 minutes') <= clock_timestamp()
), classified AS (
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.trial_entitlements t WHERE t.closure_receipt_ref = x.completed_trial_ref)
      THEN 'trial_reference_missing'
    WHEN NOT EXISTS (SELECT 1 FROM public.trial_entitlements t
                      WHERE t.closure_receipt_ref = x.completed_trial_ref AND t.user_id IS NULL)
      THEN 'trial_reference_relinked'
    WHEN NOT EXISTS (SELECT 1 FROM public.trial_entitlements t
                      WHERE t.closure_receipt_ref = x.completed_trial_ref AND t.user_id IS NULL
                        AND public.verify_account_closure_residue(x.user_id, t.email) IS TRUE)
      THEN 'residue_not_verified'
    WHEN EXISTS (SELECT 1 FROM public.account_completion_executions e
                  WHERE e.user_id = x.user_id AND (e.request_id <> x.request_id OR e.phase <> 'completed'))
      THEN 'execution_open'
    WHEN EXISTS (SELECT 1 FROM public.account_completion_qualification_grants g
                  WHERE g.user_id = x.user_id AND g.ended_at IS NULL)
      THEN 'grant_open'
    WHEN EXISTS (SELECT 1 FROM public.account_completion_qualification_grants g
                  WHERE g.user_id = x.user_id AND g.request_id <> x.request_id)
      THEN 'grant_other_request_ended'
    END AS reason
    FROM expired x
)
SELECT reason, count(*)::int AS n FROM classified WHERE reason IS NOT NULL GROUP BY reason ORDER BY reason;
ROLLBACK;
